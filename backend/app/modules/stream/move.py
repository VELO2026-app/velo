# =============================================================================
# VELO Backend -- a practice goes on at the next stream service (BE-422)
# =============================================================================
#
# TWO THINGS, KEPT APART:
#   - move_meeting: HOW a practice is moved. It asks nobody whether to, and
#     does not know who decided;
#   - master_moves: the SOCKET, the one place that decides WHETHER to. What
#     decides now is the master's button. Whatever decides later goes in here,
#     and move_meeting, the screens and the connectors stay as they are.
#     Nothing else calls move_meeting (tests/test_be422_move.py holds it).
#
# THE STEPS OF A MOVE, no lock and no transaction across a call:
#   1. a place at the next service, held by the row's mark (places.py);
#   2. whether the service is busy with what the core cannot see, then the
#      meeting there;
#   3. one transaction, the practice FOR UPDATE and then its row: the old row
#      `moved`, its meeting to be closed a little later -- the word of the new
#      one reaches people first; the next generation, active; the notices.
# Until step 3 commits, the practice is where it was. A step that fails takes
# the mark off. The practice cancelled meanwhile: the new meeting is written
# only to be closed.
# =============================================================================

from datetime import UTC, datetime, timedelta
from uuid import UUID

import structlog
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import wakeup
from app.core.config import settings
from app.core.database import get_session_factory
from app.core.events.notify import TARGET_GROUP_ADMINS, emit_notification
from app.core.events.reminders import practice_correlation
from app.core.exceptions import (
    ConflictError,
    ForbiddenError,
    NotFoundError,
    VeloError,
)
from app.modules.bookings.models import Booking, BookingStatus
from app.modules.practices.models import Practice, PracticeStatus
from app.modules.stream import contract, people
from app.modules.stream.connections import Connection
from app.modules.stream.contract import Made, ServiceDownError, Terms
from app.modules.stream.lifecycle import GONE, terms_of
from app.modules.stream.meetings import current_meeting
from app.modules.stream.models import (
    HOLDS_PLACE,
    MeetingStatus,
    PracticeMeeting,
)
from app.modules.stream.places import NoMove, hold_next_place
from app.modules.users.models import User

logger = structlog.get_logger()

_WORDS = {
    NoMove.NO_NEXT: "There is no other service to move the session to",
    NoMove.BUSY: "The other service is busy with another session",
    NoMove.UNDER_WAY: "The session is being moved already",
}


def _refuse(why: NoMove) -> ConflictError:
    return ConflictError(_WORDS[why], code=why.value)


def _cancelled() -> ConflictError:
    return ConflictError("The session is cancelled", code="practice_cancelled")


async def _let_go(row_id: UUID, mark: datetime) -> None:
    """The move did not happen: its mark off, if it is still ours."""
    async with get_session_factory()() as session:
        row = await session.get(PracticeMeeting, row_id, with_for_update=True)
        if row is not None and row.move_until == mark:
            row.move_to = row.move_until = None
        await session.commit()


async def _drop(service: Connection, made: Made, practice_id: UUID) -> None:
    """A meeting made for a move that lost its row: ended, best effort."""
    try:
        await contract.connector_of(service.connector).close(service, made)
    except Exception:
        logger.warning("meeting_left_behind", practice_id=str(practice_id))


async def _tell_moved(practice: Practice, generation: int, session) -> None:
    """Everybody booked, and the admins. One notice a move: a practice may be
    moved again, further down the list."""
    from app.modules.masters.service import get_master_display_name

    words = {
        "practice_title": practice.title,
        "master_name": await get_master_display_name(practice.master_id, session),
    }
    action = {
        "action": "open_practice",
        "params": {"practice_id": str(practice.id)},
        **words,
    }
    people = await session.scalars(
        select(Booking.user_id).where(
            Booking.practice_id == practice.id,
            Booking.status.in_(
                [BookingStatus.PENDING.value, BookingStatus.CONFIRMED.value]
            ),
        )
    )
    for user_id in people.all():
        await emit_notification(
            session,
            idempotency_key=(
                f"practice-meeting-moved:{practice.id}:{generation}:{user_id}"
            ),
            type="practice.meeting_moved",
            target_type="user",
            target_value=str(user_id),
            correlation=practice_correlation(str(practice.id)),
            action_data=action,
        )
    target_type, target_value = TARGET_GROUP_ADMINS
    await emit_notification(
        session,
        idempotency_key=f"practice-meeting-moved-admins:{practice.id}:{generation}",
        type="practice.meeting_moved_admins",
        target_type=target_type,
        target_value=target_value,
        action_data=action,
    )


async def _tell_busy(practice_id: UUID) -> None:
    """The admins hear of a move refused for want of a place, once a minute a
    practice: the refusal asks the master to try again in a minute."""
    from app.modules.masters.service import get_master_display_name

    async with get_session_factory()() as session:
        practice = await session.get(Practice, practice_id)
        minute = datetime.now(UTC).strftime("%Y%m%d%H%M")
        target_type, target_value = TARGET_GROUP_ADMINS
        await emit_notification(
            session,
            idempotency_key=f"practice-service-busy:{practice_id}:{minute}",
            type="practice.service_busy_admins",
            target_type=target_type,
            target_value=target_value,
            action_data={
                "action": "open_practice",
                "params": {"practice_id": str(practice_id)},
                "practice_title": practice.title,
                "master_name": await get_master_display_name(
                    practice.master_id, session
                ),
            },
        )
        await session.commit()


async def _make_there(service: Connection, terms: Terms) -> Made | None:
    """The meeting at the next service; None when it is busy. Raises whatever
    the connector does."""
    connector = contract.connector_of(service.connector)
    if await connector.occupied(service):
        return None
    return await connector.create(service, terms)


async def _record(
    row_id: UUID, mark: datetime, service: Connection, made: Made
) -> bool | None:
    """Step 3. True -- moved; False -- the practice was cancelled; None -- the
    row is not this move's any more, nothing is written."""
    async with get_session_factory()() as session:
        practice_id = await session.scalar(
            select(PracticeMeeting.practice_id).where(PracticeMeeting.id == row_id)
        )
        practice = await session.scalar(
            select(Practice).where(Practice.id == practice_id).with_for_update()
        )
        if practice is None:
            return None
        row = await current_meeting(practice.id, session, lock=True)
        if row is None or row.id != row_id or row.move_until != mark:
            return None
        row.move_to = row.move_until = None
        there = PracticeMeeting(
            practice_id=practice.id,
            generation=row.generation + 1,
            connection=service.name,
            connector=service.connector,
            external_id=made.external_id,
            connector_data=dict(made.data),
            fallback=True,
        )
        session.add(there)
        wakeup.wake_after_commit(session, wakeup.STREAM)
        if practice.status in GONE:
            there.status = MeetingStatus.CANCELLED.value
            there.close_pending = True
            await session.commit()
            return False
        there.status = MeetingStatus.ACTIVE.value
        row.status = MeetingStatus.MOVED.value
        if row.external_id is not None and row.closed_at is None:
            row.close_pending = True
            row.close_after = datetime.now(UTC) + timedelta(
                seconds=settings.stream_move_close_delay_seconds
            )
        await session.flush()
        await people.everybody_comes(there, practice, session)
        await _tell_moved(practice, there.generation, session)
        await session.commit()
        logger.info(
            "meeting_moved",
            practice_id=str(practice.id),
            connection=service.name,
            generation=there.generation,
        )
        return True


async def move_meeting(row_id: UUID) -> None:
    """Move the practice of this current meeting to the next service. Returns
    when it is there; raises the refusal otherwise, and then nothing moved."""
    async with get_session_factory()() as session:
        held = await hold_next_place(row_id, session)
        if isinstance(held, Connection):
            row = await session.get(PracticeMeeting, row_id)
            practice = await session.get(Practice, row.practice_id)
            practice_id, mark = practice.id, row.move_until
            terms = await terms_of(row, practice, session)
        else:
            practice_id = await session.scalar(
                select(PracticeMeeting.practice_id).where(PracticeMeeting.id == row_id)
            )
        await session.commit()
    if not isinstance(held, Connection):
        if held is NoMove.BUSY:
            await _tell_busy(practice_id)
        raise _refuse(held)
    try:
        made = await _make_there(held, terms)
    except Exception as error:
        await _let_go(row_id, mark)
        logger.warning(
            "meeting_move_failed",
            practice_id=str(practice_id),
            connection=held.name,
            error=getattr(error, "reason", type(error).__name__),
            down=isinstance(error, ServiceDownError),
        )
        raise VeloError(
            "The other service does not answer now",
            code="service_unreachable",
            status_code=503,
        ) from None
    if made is None:
        await _let_go(row_id, mark)
        await _tell_busy(practice_id)
        raise _refuse(NoMove.BUSY)
    moved = await _record(row_id, mark, held, made)
    if moved is None:
        await _drop(held, made, practice_id)
        raise _refuse(NoMove.UNDER_WAY)
    if not moved:
        raise _cancelled()


async def master_moves(
    practice_id: UUID, user: User, session: AsyncSession, *, seen: int
) -> None:
    """The socket's one plug: the practice's own master pressed the button.

    `seen` -- the generation of the meeting he pressed it on. The practice on
    a later one already: his first press did it, there is nothing to do and
    nothing to refuse -- without it a second press would move the practice one
    service further. `session` is a reader."""
    practice = await session.get(Practice, practice_id)
    if practice is None or practice.status == PracticeStatus.DELETED.value:
        raise NotFoundError("Practice not found")
    if practice.master_id != user.id:
        raise ForbiddenError("Only the session's own master moves it")
    if practice.status == PracticeStatus.CANCELLED.value:
        raise _cancelled()
    ends_at = practice.scheduled_at + timedelta(minutes=practice.duration_minutes)
    if practice.status not in (
        PracticeStatus.SCHEDULED.value,
        PracticeStatus.LIVE.value,
    ) or ends_at <= datetime.now(UTC):
        raise ConflictError("The session has ended", code="practice_over")
    row = await current_meeting(practice_id, session)
    if row is not None and row.generation > seen:
        return
    if row is None or row.status not in HOLDS_PLACE or row.connection is None:
        raise ConflictError("The session has no meeting to move", code="no_meeting")
    await move_meeting(row.id)
