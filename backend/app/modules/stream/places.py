# =============================================================================
# VELO Backend -- a meeting's place at a stream service (BE-422)
# =============================================================================
#
# THE RULE, one for a creation, a new time and a move. A practice takes a
# place at a service from its start to its end -- from now, when it runs
# already -- and a service with the limit N holds at most N practices at any
# moment. Two that only touch (one ends as the other starts) do not meet.
#
# THE COUNT is of practices scheduled or live, by their own time: the place
# has no copy of it to drift, and a practice cancelled or finished early
# leaves its place by that alone. A practice holds one while its meeting is
# there and not replaced (HOLDS_PLACE), and one at the service it is moving to
# (move_to) until the move is over or its mark is out of date.
#
# ONE WRITER. `connection` and `move_to` are written here and nowhere else,
# each time under one advisory lock, one for all services. The acts on a
# practice -- a publication, a series, a new time -- only leave a row waiting
# and take no place: the worker does, after their commit. So the lock is
# only ever taken in a short transaction of the worker's or of a move, AFTER
# the meeting's row and as its last lock: nobody waits for a row while
# holding it, and there is no cycle to close. No call to a service is made
# under it.
#
# Two workers wanting the last place: the second waits for the lock, and its
# count, a statement of its own, reads what the first committed (READ
# COMMITTED, the engine's level) -- the place is taken.
#
# What this cannot see -- meetings of another instance on the same licence --
# is the connector's to tell.
# =============================================================================

import enum
from datetime import UTC, datetime, timedelta
from uuid import UUID

import structlog
from sqlalchemy import and_, func, or_, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.practices.models import Practice, PracticeStatus
from app.modules.stream.connected import connection, connections
from app.modules.stream.connections import Connection
from app.modules.stream.models import (
    HOLDS_PLACE,
    MeetingStatus,
    PracticeMeeting,
)

logger = structlog.get_logger()

# One key for every service: a second one would need an order between them. The
# other advisory locks of this database name it back: core/events/relay.py
# _RELAY_ADVISORY_LOCK_KEY, core/comms_listener.py
# _LISTENER_ADVISORY_LOCK_KEY, users/service.py ADMIN_ROSTER_LOCK_KEY,
# velpay/reader.py _READER_ADVISORY_LOCK_KEY; and, of the two-int4 key space,
# finance/locks.py FINANCE_COMPANY_LOCK_CLASS, stream/connectors/meet/feed.py
# _FEED_LOCK_CLASS. A new one picks another number and says so in all.
_PLACES_LOCK_KEY = 4_220_422_000_001

# How long a move holds its mark: longer than a service's call can take, so a
# live move is never taken over; short enough that one whose process died
# frees the place soon.
MOVE_HOLD = timedelta(minutes=2)

_RUNS = (PracticeStatus.SCHEDULED.value, PracticeStatus.LIVE.value)


class NoMove(enum.StrEnum):
    """Why a meeting got no place to move to."""

    NO_NEXT = "no_next_service"
    BUSY = "service_busy"
    UNDER_WAY = "move_in_progress"


async def _lock_places(session: AsyncSession) -> None:
    await session.execute(
        text("SELECT pg_advisory_xact_lock(:key)"), {"key": _PLACES_LOCK_KEY}
    )


async def _taken(name: str, practice: Practice, session: AsyncSession) -> int:
    """The other practices holding a place at the service `name` at some
    moment of this one's time."""
    now = datetime.now(UTC)
    starts = max(now, practice.scheduled_at)
    ends = practice.scheduled_at + timedelta(minutes=practice.duration_minutes)
    their_end = Practice.scheduled_at + func.make_interval(
        0, 0, 0, 0, 0, Practice.duration_minutes
    )
    there = (
        select(PracticeMeeting.id)
        .where(
            PracticeMeeting.practice_id == Practice.id,
            or_(
                and_(
                    PracticeMeeting.connection == name,
                    PracticeMeeting.status.in_(HOLDS_PLACE),
                ),
                and_(
                    PracticeMeeting.move_to == name,
                    PracticeMeeting.move_until > now,
                ),
            ),
        )
        .exists()
    )
    return (
        await session.execute(
            select(func.count(Practice.id)).where(
                Practice.id != practice.id,
                Practice.status.in_(_RUNS),
                Practice.scheduled_at < ends,
                their_end > starts,
                there,
            )
        )
    ).scalar_one()


async def running_now(session: AsyncSession) -> dict[str, int]:
    """The practices running now, by the service that holds them."""
    rows = await session.execute(
        select(PracticeMeeting.connection, func.count(Practice.id))
        .join(Practice, Practice.id == PracticeMeeting.practice_id)
        .where(
            PracticeMeeting.status == MeetingStatus.ACTIVE.value,
            Practice.status == PracticeStatus.LIVE.value,
        )
        .group_by(PracticeMeeting.connection)
    )
    return dict(rows.tuples().all())


async def _has_place(
    service: Connection, practice: Practice, session: AsyncSession
) -> bool:
    return (
        service.limit is None
        or await _taken(service.name, practice, session) < service.limit
    )


async def _locked(
    meeting_id: UUID, session: AsyncSession
) -> tuple[PracticeMeeting, Practice] | None:
    """The row FOR UPDATE and its practice as it stands, unlocked."""
    row = (
        await session.execute(
            select(PracticeMeeting)
            .where(PracticeMeeting.id == meeting_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).scalar_one_or_none()
    if row is None:
        return None
    practice = await session.get(Practice, row.practice_id, populate_existing=True)
    return None if practice is None else (row, practice)


async def take_place(
    meeting_id: UUID, session: AsyncSession, *, after: str | None = None
) -> Connection | None:
    """The first service of the list with a place takes the waiting meeting,
    in `session` (the caller commits, soon). `after` -- only the services
    after this one: it was asked and is down; the meeting is then a fallback.

    None: nothing was waiting -- or no service had a place, and the row says
    so (no_place). With `after`, a row nobody else can take is left on the
    service it is on, for its next attempt."""
    found = await _locked(meeting_id, session)
    if found is None:
        return None
    row, practice = found
    waits = row.status in (
        MeetingStatus.PENDING_CREATION.value,
        MeetingStatus.CREATE_FAILED.value,
    )
    if not waits or row.external_id is not None or row.connection != after:
        return None
    if row.move_until is not None and row.move_until > datetime.now(UTC):
        # The master is moving it: where it goes is the move's to say.
        return None
    if practice.status in (
        PracticeStatus.CANCELLED.value,
        PracticeStatus.DELETED.value,
    ):
        row.status = MeetingStatus.CANCELLED.value
        return None
    services = connections()
    if after is not None:
        names = [s.name for s in services]
        services = services[names.index(after) + 1 :] if after in names else ()
    await _lock_places(session)
    for service in services:
        if await _has_place(service, practice, session):
            row.connection = service.name
            row.connector = service.connector
            row.status = MeetingStatus.PENDING_CREATION.value
            row.fallback = row.fallback or after is not None
            logger.info(
                "meeting_place_taken",
                practice_id=str(practice.id),
                connection=service.name,
                fallback=row.fallback,
            )
            await session.flush()
            return service
    if after is None:
        row.status = MeetingStatus.NO_PLACE.value
        logger.info("meeting_no_place", practice_id=str(practice.id))
        await session.flush()
    return None


async def keep_place(meeting_id: UUID, session: AsyncSession) -> bool:
    """The practice's time changed: whether its meeting still has its place.
    If not, the meeting is left -- a made one to be closed -- and the next
    generation waits for a place of its own, from the first service on."""
    found = await _locked(meeting_id, session)
    if found is None:
        return False
    row, practice = found
    if row.status not in HOLDS_PLACE or row.connection is None:
        return False
    service = connection(row.connection)
    if service is None:
        # Not connected any more: there is no limit to hold it to.
        return True
    await _lock_places(session)
    if await _has_place(service, practice, session):
        return True
    row.status = MeetingStatus.REPLACED.value
    row.close_pending = row.external_id is not None and row.closed_at is None
    session.add(
        PracticeMeeting(practice_id=row.practice_id, generation=row.generation + 1)
    )
    logger.info(
        "meeting_place_lost",
        practice_id=str(practice.id),
        connection=row.connection,
    )
    await session.flush()
    return False


async def hold_next_place(
    meeting_id: UUID, session: AsyncSession
) -> Connection | NoMove:
    """A move's first step: a place at the next service of the list, held by
    the row's mark for MOVE_HOLD while the caller calls the service. Forward
    only; a meeting whose service is not connected any more starts from the
    first. Services without a place are passed over."""
    found = await _locked(meeting_id, session)
    if found is None:
        return NoMove.NO_NEXT
    row, practice = found
    now = datetime.now(UTC)
    if row.move_until is not None and row.move_until > now:
        return NoMove.UNDER_WAY
    services = connections()
    names = [s.name for s in services]
    if row.connection in names:
        services = services[names.index(row.connection) + 1 :]
    if not services:
        return NoMove.NO_NEXT
    await _lock_places(session)
    for service in services:
        if await _has_place(service, practice, session):
            row.move_to = service.name
            row.move_until = now + MOVE_HOLD
            await session.flush()
            return service
    return NoMove.BUSY
