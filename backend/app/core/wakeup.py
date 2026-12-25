# =============================================================================
# VELO Backend -- waking a background worker of this process after a commit
# (BE-372)
# =============================================================================
#
# A worker of the lifespan (main.py) sleeps between its cycles, longer and
# longer while it finds nothing (up to its ceiling, minutes). An act that
# gives it work -- a published practice whose meeting waits for its
# creation, a booking whose person is to be registered with the service --
# would wait that long. So the act marks its session (wake_after_commit),
# and when the session's transaction COMMITS the sleeping workers of that
# name in THIS process wake at once; a rollback wakes nobody (the work is
# not there).
#
# THE SESSION'S TRANSACTION, NOT ITS SAVEPOINTS (BE-430). SQLAlchemy fires
# after_commit at the release of a begin_nested() too. A release is not a
# commit: the worker rung by it reads a database without the work and falls
# asleep again. So a release rings nobody, and the names are dropped at one
# moment alone -- the end of the outer transaction, whatever ended it: a
# commit (they have rung by then), a rollback, a session closed without
# either. The rollback of a savepoint drops nothing, a name given inside that
# savepoint included: after the commit it costs the worker one empty cycle.
# The names are not counted by savepoint for the sake of that cycle.
#
# IN THE PROCESS, NOT ACROSS PROCESSES (gate В4). Every process of velo runs
# its own workers (main.py), so the one next to the act is woken; a worker
# of another process finds the work on its next cycle, as before. Postgres'
# LISTEN/NOTIFY would wake them all at the price of a listening connection
# per process with its reconnection and its liveness -- a mechanism velo has
# nowhere; a short fixed sleep would poll the database from every process
# forever. Both rejected at the gate.
#
# A worker registers its own asyncio.Event while it runs (Alarm): an Event
# belongs to the loop it was made in, and the suite makes a loop per test.
# =============================================================================

import asyncio
from collections import defaultdict

from sqlalchemy import event
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Session, SessionTransaction

_WAKE_KEY = "wake_after_commit"

# The worker names: the one of the meetings' life (stream/lifecycle.py).
STREAM = "meeting_worker"

_alarms: dict[str, set["Alarm"]] = defaultdict(set)


class Alarm:
    """A worker's sleep that a commit can cut short. Registered by `with`,
    for the time the worker runs."""

    def __init__(self, name: str) -> None:
        self.name = name
        self._event: asyncio.Event | None = None

    def __enter__(self) -> "Alarm":
        self._event = asyncio.Event()
        _alarms[self.name].add(self)
        return self

    def __exit__(self, *exc: object) -> None:
        _alarms[self.name].discard(self)
        self._event = None

    def ring(self) -> None:
        if self._event is not None:
            self._event.set()

    async def sleep(self, seconds: float) -> bool:
        """Sleep `seconds`, or less if rung meanwhile. True when rung. A
        ring that came while the worker was busy wakes its next sleep at
        once: the work it announced may have come after the cycle's read."""
        assert self._event is not None, "Alarm.sleep outside its `with`"
        try:
            await asyncio.wait_for(self._event.wait(), timeout=seconds)
            rung = True
        except TimeoutError:
            rung = False
        self._event.clear()
        return rung


def wake_after_commit(session: AsyncSession | Session, *names: str) -> None:
    """Wake the workers `names` of this process when `session` commits."""
    sync = session.sync_session if isinstance(session, AsyncSession) else session
    sync.info.setdefault(_WAKE_KEY, set()).update(names)


def ring(*names: str) -> None:
    """Wake the workers `names` of this process now."""
    for name in names:
        for alarm in list(_alarms.get(name, ())):
            alarm.ring()


@event.listens_for(Session, "after_commit")
def _after_commit(session: Session) -> None:
    if session.in_nested_transaction():
        return
    names = session.info.pop(_WAKE_KEY, None)
    if names:
        ring(*names)


@event.listens_for(Session, "after_transaction_end")
def _after_transaction_end(
    session: Session, transaction: SessionTransaction
) -> None:
    if transaction.parent is None:
        session.info.pop(_WAKE_KEY, None)
