# =============================================================================
# VELO Backend -- every person's snapshot to comms again, at the start (BE-325)
# =============================================================================
#
# A migration that changes what a snapshot carries asks for it: a row of
# comms_resyncs (core/events/models.py CommsResync). be325a1b2c3d asks with
# `be325-roles`: comms 4.6 gives an AI client the rights of the person's
# roles NOW (comms app/oauth/tokens.py), and comms learns the roles of BE-324
# only from a snapshot -- a person who changed nothing since would have none
# there, and no right. The rollout is one button (plan, ruling 25): the app
# sends them itself, with no step of an operator's (backfill-comms stays the
# operator's tool for the cases it names).
#
# HOW. run_resyncs, a task of the app's lifespan (main.py), loops over
# resync_batch until nothing is left. ONE BATCH IS ONE TRANSACTION:
#   1. the request is taken -- the oldest not done, FOR UPDATE SKIP LOCKED;
#   2. the next RESYNC_BATCH people after its cursor, in users.id order,
#      every one of them (an inactive person too: comms revokes their
#      connections on `active: false`);
#   3. a snapshot each, by emit_user_upserted -- the one builder of a
#      snapshot, the one the contract guard of the suite checks;
#   4. the cursor and the count move; a batch shorter than RESYNC_BATCH is
#      the last: done_at.
# A process stopped between batches leaves the cursor at the last committed
# batch, and the next start goes on from there; a batch that failed is
# rolled back whole and its people go again.
#
# ONE PROCESS AT A TIME. Every worker of the app runs the task. The row's
# lock is the exclusion: a second process finds the request locked, SKIPs
# it and finds nothing -- so it stops, while the first goes on. (The gate
# named an advisory lock; the request's own row is the same exclusion and
# needs no connection held between batches.) A second process started
# later takes the request between two batches of the first: the cursor,
# read under the lock, is where the first left it -- the two only take
# turns, nobody's batch goes twice.
#
# A snapshot sent twice is no harm: the same version with the same bytes is
# a repeat for comms, an older version is stale and ignored. A person who
# changes while their batch runs gets their own snapshot by the change;
# comms orders the two by version.
#
# LOCK ORDER: the request's row, then the outbox rows the batch inserts.
# The users rows are read, not locked. Nothing else takes comms_resyncs.
# =============================================================================

from datetime import UTC, datetime

import structlog
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_session_factory
from app.core.events.models import CommsResync
from app.core.events.sync import emit_user_upserted

logger = structlog.get_logger()

RESYNC_BATCH = 500


async def resync_batch(session: AsyncSession, *, batch: int = RESYNC_BATCH) -> bool:
    """One batch of the oldest pending request. True when a batch was sent
    (there may be more), False when no request was free to take. The caller
    commits."""
    request = (
        await session.execute(
            select(CommsResync)
            .where(CommsResync.done_at.is_(None))
            .order_by(CommsResync.requested_at, CommsResync.reason)
            .limit(1)
            .with_for_update(skip_locked=True)
        )
    ).scalar_one_or_none()
    if request is None:
        return False

    # The users module is not imported at the top: core does not depend on
    # the modules (core/events/sync.py says why); here only for the query.
    from app.modules.users.models import User

    query = select(User).order_by(User.id).limit(batch)
    if request.cursor is not None:
        query = query.where(User.id > request.cursor)
    people = list((await session.execute(query)).scalars())

    for person in people:
        await emit_user_upserted(session, person)

    if people:
        request.cursor = people[-1].id
        request.sent += len(people)
    if len(people) < batch:
        request.done_at = datetime.now(UTC)
        logger.info("comms_resync_done", reason=request.reason, sent=request.sent)
    await session.flush()
    return True


async def run_resyncs() -> None:
    """Every pending request to its end, batch by batch (module header).
    A failure is logged and stops the task: the request stays pending and
    the next start goes on from its cursor."""
    try:
        while True:
            async with get_session_factory()() as session:
                more = await resync_batch(session)
                await session.commit()
            if not more:
                return
    except Exception:
        logger.exception("comms_resync_failed")
