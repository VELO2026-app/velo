# =============================================================================
# VELO Backend -- a practice on meet handed to Zoom (BE-372, BE-407)
# =============================================================================
#
# Three ways a practice of meet goes to Zoom, one mechanism:
#   - fell_back   -- meet down at the creation (no answer, 503, another 5xx:
#                    plan decision 73): the lifecycle worker's creation
#                    round hands it to the next platform of the list
#                    (meet/lifecycle_poller.py create_one);
#   - transferred -- an admin moved the list's start, "new and scheduled"
#                    (admin/settings/meeting_platform.py): the lifecycle
#                    worker makes the move (meet/lifecycle_poller.py
#                    transfer_one);
#   - moved       -- the session's psychologist pressed "move to Zoom",
#                    before or during the session (move_to_zoom below).
#
# THE STEPS, NO LOCK ACROSS AN HTTP CALL:
#   1. claim (claim_handover): the current row of meet FOR UPDATE, briefly;
#      its mark zoom_handover_until set to now + HANDOVER_HOLD unless
#      another handover holds it. Zoom has no idempotency key: without the
#      mark two handovers at once (two worker processes; two presses) would
#      make two meetings of Zoom. The plan of the call is read here: the
#      practice's title, start, length and zone, and whether its row of
#      Zoom is already a meeting (a practice born on Zoom and moved to meet
#      by an admin keeps it -- practices/meeting_platform.py header).
#   2. the call (send_zoom_creation): POST /users/me/meetings, no lock --
#      or none at all when the meeting of Zoom is there.
#   3. the record (record_handover), one short transaction, LOCK ORDER the
#      acts' own (meet/service.py): the practice FOR UPDATE, then the
#      current row of meet. Written only while the mark is still the one
#      step 1 set and the row is still in a status the handover is for:
#        - the row of Zoom active with the meeting, and its registrants
#          queued PENDING (zoom/service.py queue_registrants_for_handover);
#          the retry poller registers them after the commit, woken by it;
#        - the row of meet in its new status, and a meeting of meet already
#          made marked for its close -- at once for a transfer, after
#          meet_move_close_delay_seconds for a move (BE-407: the link to
#          Zoom first, then the people leave, then the close);
#      the practice cancelled meanwhile -> the meeting of Zoom made by step
#      2 is written as deleted with its DELETE queued (the retry poller
#      sends it), the row of meet left as the cancel made it. The mark not
#      ours any more, or the row moved on (meet created it meanwhile) ->
#      nothing written, and the caller deletes the meeting of Zoom it made.
# =============================================================================

from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Literal
from uuid import UUID

import structlog
from sqlalchemy import func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import wakeup
from app.core.config import settings
from app.core.database import get_session_factory
from app.core.exceptions import ConflictError, ForbiddenError, VeloError
from app.modules.bookings.models import Booking, BookingStatus
from app.modules.meet.models import HANDED_TO_ZOOM, MeetMeeting, MeetMeetingStatus
from app.modules.meet.service import current_meeting
from app.modules.practices.models import Practice, PracticeStatus
from app.modules.users.models import User
from app.modules.zoom.models import ZoomMeeting, ZoomMeetingStatus
from app.modules.zoom.zoom_client import (
    ZoomAPIError,
    create_meeting,
    delete_meeting,
    list_live_meetings,
)

logger = structlog.get_logger()

# How long a handover's mark holds the row: longer than one call of Zoom
# can take (zoom_client.py: 15 s a request, a token fetch before it), so a
# live handover is never taken over; short enough that a handover whose
# process died is retried soon.
HANDOVER_HOLD = timedelta(minutes=2)

Outcome = Literal["done", "zoom_failed", "practice_cancelled", "lost"]

_GONE_STATUSES = (PracticeStatus.CANCELLED.value, PracticeStatus.DELETED.value)


@dataclass(frozen=True)
class HandoverPlan:
    """What one handover sends, read under the row's lock and kept after."""

    row_id: UUID
    practice_id: UUID
    generation: int
    mark: datetime
    topic: str
    start_time_iso: str
    duration_minutes: int
    timezone: str
    # False: the practice's row of Zoom is a meeting already, no call.
    needs_meeting: bool


def mark_is_free():
    """The SQL condition of a row no live handover holds."""
    return or_(
        MeetMeeting.zoom_handover_until.is_(None),
        MeetMeeting.zoom_handover_until <= datetime.now(UTC),
    )


async def _zoom_row(practice_id: UUID, session: AsyncSession) -> ZoomMeeting | None:
    return (
        await session.execute(
            select(ZoomMeeting).where(ZoomMeeting.practice_id == practice_id)
        )
    ).scalar_one_or_none()


async def claim_handover(
    session: AsyncSession,
    practice_id: UUID,
    statuses: tuple[str, ...],
) -> HandoverPlan | Literal["in_progress", "not_waiting", "practice_cancelled"]:
    """Step 1, in `session` (the caller commits): the current row FOR
    UPDATE, the mark set, the plan read. `statuses` -- the statuses of the
    row the handover is for."""
    row = await current_meeting(practice_id, session, lock=True)
    if row is None or row.status not in statuses:
        return "not_waiting"
    now = datetime.now(UTC)
    if row.zoom_handover_until is not None and row.zoom_handover_until > now:
        return "in_progress"
    practice = await session.get(Practice, practice_id, populate_existing=True)
    if practice is None or practice.status in _GONE_STATUSES:
        return "practice_cancelled"
    zoom = await _zoom_row(practice_id, session)
    row.zoom_handover_until = now + HANDOVER_HOLD
    return HandoverPlan(
        row_id=row.id,
        practice_id=practice_id,
        generation=row.generation,
        mark=row.zoom_handover_until,
        topic=practice.title,
        start_time_iso=practice.scheduled_at.astimezone(UTC).isoformat(),
        duration_minutes=practice.duration_minutes,
        timezone=practice.timezone,
        needs_meeting=zoom is None or zoom.status != ZoomMeetingStatus.ACTIVE.value,
    )


async def release_handover(plan: HandoverPlan) -> None:
    """Take step 1's mark off, if it is still ours: the handover did not
    happen (Zoom busy or down), the row is free for the next one."""
    async with get_session_factory()() as session:
        await session.execute(
            update(MeetMeeting)
            .where(
                MeetMeeting.id == plan.row_id,
                MeetMeeting.zoom_handover_until == plan.mark,
            )
            .values(zoom_handover_until=None)
        )
        await session.commit()


async def send_zoom_creation(plan: HandoverPlan) -> dict | Exception:
    """Step 2: Zoom's meeting, no lock held -- its answer, {} when none was
    needed, or the exception. Never raises."""
    if not plan.needs_meeting:
        return {}
    try:
        return await create_meeting(
            topic=plan.topic,
            start_time_iso=plan.start_time_iso,
            duration_minutes=plan.duration_minutes,
            timezone=plan.timezone,
        )
    except ZoomAPIError as exc:
        logger.warning(
            "zoom_handover_create_failed",
            practice_id=str(plan.practice_id),
            status_code=exc.status_code,
        )
        return exc
    except Exception as exc:
        logger.exception(
            "zoom_handover_create_error", practice_id=str(plan.practice_id)
        )
        return exc


def _write_meeting(row: ZoomMeeting, answer: dict) -> None:
    row.zoom_meeting_id = str(answer.get("id"))
    row.zoom_meeting_uuid = answer.get("uuid")
    row.host_zoom_user_id = answer.get("host_id")
    row.last_sync_error = None


async def record_handover(
    session: AsyncSession,
    plan: HandoverPlan,
    outcome: dict | Exception,
    *,
    from_statuses: tuple[str, ...],
    to_status: str,
    close_delay: timedelta | None = None,
) -> Outcome:
    """Step 3, in `session` (the caller commits): module header."""
    practice = (
        await session.execute(
            select(Practice)
            .where(Practice.id == plan.practice_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).scalar_one_or_none()
    row = await current_meeting(plan.practice_id, session, lock=True)
    ours = (
        row is not None
        and row.id == plan.row_id
        and row.zoom_handover_until == plan.mark
    )
    if ours:
        row.zoom_handover_until = None
    if isinstance(outcome, Exception):
        return "zoom_failed"
    zoom = await _zoom_row(plan.practice_id, session)
    if practice is None or practice.status in _GONE_STATUSES:
        if plan.needs_meeting and outcome:
            if zoom is None:
                zoom = ZoomMeeting(practice_id=plan.practice_id)
                session.add(zoom)
            _write_meeting(zoom, outcome)
            zoom.status = ZoomMeetingStatus.DELETED.value
            zoom.zoom_delete_pending = True
            wakeup.wake_after_commit(session, wakeup.ZOOM)
        logger.info(
            "zoom_handover_practice_cancelled", practice_id=str(plan.practice_id)
        )
        return "practice_cancelled"
    if not ours or row.status not in from_statuses:
        return "lost"
    if plan.needs_meeting:
        if zoom is None:
            zoom = ZoomMeeting(practice_id=plan.practice_id)
            session.add(zoom)
        _write_meeting(zoom, outcome)
        zoom.status = ZoomMeetingStatus.ACTIVE.value
        await session.flush()
    from app.modules.zoom.service import queue_registrants_for_handover

    await queue_registrants_for_handover(zoom, practice, session)
    row.status = to_status
    if row.meet_meeting_id is not None and row.closed_at is None:
        row.close_pending = True
        row.close_after = datetime.now(UTC) + close_delay if close_delay else None
    wakeup.wake_after_commit(session, wakeup.ZOOM, wakeup.MEET)
    logger.info(
        "meeting_handed_to_zoom",
        practice_id=str(plan.practice_id),
        how=to_status,
        new_zoom_meeting=plan.needs_meeting,
        meet_close_marked=row.close_pending,
    )
    return "done"


async def discard_zoom_meeting(plan: HandoverPlan, outcome: dict | Exception) -> None:
    """A handover that lost its row after step 2 made a meeting of Zoom:
    nobody's, deleted now, best effort (it would only sit scheduled)."""
    if not plan.needs_meeting or not isinstance(outcome, dict) or not outcome:
        return
    try:
        await delete_meeting(zoom_meeting_id=str(outcome.get("id")))
    except Exception:
        logger.warning("zoom_handover_orphan_left", practice_id=str(plan.practice_id))


async def hand_over(
    practice_id: UUID,
    *,
    from_statuses: tuple[str, ...],
    to_status: str,
    close_delay: timedelta | None = None,
    after_record=None,
) -> Outcome | Literal["in_progress", "not_waiting"]:
    """Steps 1-3 for the worker's two handovers (module header).
    `after_record(session, practice)` runs inside step 3's transaction when
    the handover is done -- the transfer drops its row there."""
    factory = get_session_factory()
    async with factory() as session:
        plan = await claim_handover(session, practice_id, from_statuses)
        await session.commit()
    if not isinstance(plan, HandoverPlan):
        return plan
    outcome = await send_zoom_creation(plan)
    async with factory() as session:
        done = await record_handover(
            session,
            plan,
            outcome,
            from_statuses=from_statuses,
            to_status=to_status,
            close_delay=close_delay,
        )
        if done == "done" and after_record is not None:
            await after_record(session)
        await session.commit()
    if done == "lost":
        await discard_zoom_meeting(plan, outcome)
    return done


# ---------------------------------------------------------------------------
# The licence (BE-407)
# ---------------------------------------------------------------------------


async def _own_running_zoom_practices(
    practice_id: UUID, session: AsyncSession
) -> list[UUID]:
    """This instance's practices on Zoom running now -- by the database,
    the other practice (`practice_id`) left out."""
    from app.modules.practices.meeting_platform import meeting_platforms

    now = datetime.now(UTC)
    running = (
        (
            await session.execute(
                select(Practice.id)
                .join(ZoomMeeting, ZoomMeeting.practice_id == Practice.id)
                .where(
                    Practice.id != practice_id,
                    Practice.status.in_(
                        [PracticeStatus.SCHEDULED.value, PracticeStatus.LIVE.value]
                    ),
                    Practice.scheduled_at <= now,
                    Practice.scheduled_at
                    + func.make_interval(0, 0, 0, 0, 0, Practice.duration_minutes)
                    > now,
                    ZoomMeeting.status == ZoomMeetingStatus.ACTIVE.value,
                )
            )
        )
        .scalars()
        .all()
    )
    platforms = await meeting_platforms(running, session)
    return [p for p in running if platforms.get(p) == "zoom"]


async def zoom_licence_busy(practice_id: UUID, session: AsyncSession) -> bool:
    """Whether the one Zoom licence is taken by another session now (BE-407,
    owner at the gate, В-а): Zoom's list of the user's live meetings, and
    this instance's own practices on Zoom running now by the database.
    Raises ZoomAPIError when Zoom does not answer.

    KNOWN CEILING -- a meeting of GooDo with only its host in it is not
    seen.
    Mechanics: Zoom's live list may leave out a meeting with only its host
      in it, and an instant meeting (zoom_client.list_live_meetings); this
      instance's own running practices cover its own such meetings by the
      database, but GooDo's are in another database. A move then answers
      "free", and the session's meeting of Zoom cannot start while GooDo's
      runs under the same licence.
    Status: acknowledged by design.
    Task: none -- the owner chose one Zoom user for both instances (22.12);
      no velo task can read GooDo's database.
    Thaw trigger: the stand's log shows meeting_moved_to_zoom for a practice
      and, within its time, a refusal of Zoom to start that meeting for a
      licence in use -- i.e. a move answered "free" while it was not.
    Fix: a second check through Zoom's dashboard of live meetings (a
      Business plan's metrics API) or a licence per instance -- an owner's
      decision on the Zoom plan.
    Rejected: GET /meetings/{id} of this instance's own meetings alone --
      it sees none of GooDo's (the owner's В-а named the list for that);
      a second Zoom licence -- BE-68 forbids it."""
    if await _own_running_zoom_practices(practice_id, session):
        return True
    return bool(await list_live_meetings())


# ---------------------------------------------------------------------------
# The psychologist's move (BE-407)
# ---------------------------------------------------------------------------


def _refuse(code: str, message: str) -> ConflictError:
    return ConflictError(message, code=code)


def _zoom_unreachable() -> VeloError:
    return VeloError(
        "Zoom does not answer now", code="zoom_unreachable", status_code=503
    )


async def _master_name(practice: Practice, session: AsyncSession) -> str:
    from app.modules.masters.service import get_master_display_name

    return await get_master_display_name(practice.master_id, session)


async def _tell_zoom_busy(practice_id: UUID) -> None:
    """practice.zoom_busy_admins to group:admins, own transaction: a
    refused move writes nothing else. At most one a minute a practice --
    the refusal asks the psychologist to try again in a minute."""
    from app.core.events.notify import TARGET_GROUP_ADMINS, emit_notification

    async with get_session_factory()() as session:
        practice = await session.get(Practice, practice_id)
        if practice is None:
            return
        minute = datetime.now(UTC).strftime("%Y%m%d%H%M")
        target_type, target_value = TARGET_GROUP_ADMINS
        await emit_notification(
            session,
            idempotency_key=f"practice-zoom-busy:{practice_id}:{minute}",
            type="practice.zoom_busy_admins",
            target_type=target_type,
            target_value=target_value,
            action_data={
                "action": "open_practice",
                "params": {"practice_id": str(practice_id)},
                "practice_title": practice.title,
                "master_name": await _master_name(practice, session),
            },
        )
        await session.commit()


async def _tell_moved(session: AsyncSession, practice: Practice) -> None:
    """The move's two notifications, in its record's transaction: every
    live booking's person (practice.moved_to_zoom) and the admins
    (practice.moved_to_zoom_admins). Once per practice: a move has no
    return, so the practice's id is the fact's identity."""
    from app.core.events.notify import TARGET_GROUP_ADMINS, emit_notification
    from app.core.events.reminders import practice_correlation

    master_name = await _master_name(practice, session)
    people = (
        (
            await session.execute(
                select(Booking.user_id).where(
                    Booking.practice_id == practice.id,
                    Booking.status.in_(
                        [BookingStatus.PENDING.value, BookingStatus.CONFIRMED.value]
                    ),
                )
            )
        )
        .scalars()
        .all()
    )
    variables = {
        "practice_title": practice.title,
        "master_name": master_name,
    }
    for user_id in people:
        await emit_notification(
            session,
            idempotency_key=f"practice-moved-to-zoom:{practice.id}:{user_id}",
            type="practice.moved_to_zoom",
            target_type="user",
            target_value=str(user_id),
            correlation=practice_correlation(str(practice.id)),
            action_data={
                "action": "open_practice",
                "params": {"practice_id": str(practice.id)},
                **variables,
            },
        )
    target_type, target_value = TARGET_GROUP_ADMINS
    await emit_notification(
        session,
        idempotency_key=f"practice-moved-to-zoom-admins:{practice.id}",
        type="practice.moved_to_zoom_admins",
        target_type=target_type,
        target_value=target_value,
        action_data={
            "action": "open_practice",
            "params": {"practice_id": str(practice.id)},
            **variables,
        },
    )


# The statuses of a current row the psychologist may move: on meet, made or
# not yet (a session whose meeting meet has not made is moved as well).
_MOVABLE = (
    MeetMeetingStatus.PENDING_CREATION.value,
    MeetMeetingStatus.CREATE_FAILED.value,
    MeetMeetingStatus.ACTIVE.value,
)


async def move_to_zoom(practice_id: UUID, user: User, session: AsyncSession) -> None:
    """The psychologist's move of his session to Zoom (BE-407). `session` is
    a reader -- the checks; every write is a short transaction of its own,
    no lock held across a call to Zoom. Returns when the practice is on
    Zoom (also when it was already); raises the refusal otherwise:
      403 -- not the session's master;
      409 practice_cancelled -- cancelled (before, or during the move);
      409 practice_over -- the session has ended;
      409 zoom_unavailable -- the option `zoom` off;
      409 move_in_progress -- another move of it is under way;
      409 zoom_busy -- the licence is taken (and the admins are told);
      503 zoom_unreachable -- Zoom did not answer; nothing was moved."""
    practice = await session.get(Practice, practice_id)
    if practice is None or practice.status == PracticeStatus.DELETED.value:
        from app.core.exceptions import NotFoundError

        raise NotFoundError("Practice not found")
    if practice.master_id != user.id:
        raise ForbiddenError("Only the session's psychologist moves it to Zoom")
    if practice.status == PracticeStatus.CANCELLED.value:
        raise _refuse("practice_cancelled", "The session is cancelled")
    ends_at = practice.scheduled_at + timedelta(minutes=practice.duration_minutes)
    if practice.status not in (
        PracticeStatus.SCHEDULED.value,
        PracticeStatus.LIVE.value,
    ) or ends_at <= datetime.now(UTC):
        raise _refuse("practice_over", "The session has ended")
    row = await current_meeting(practice_id, session)
    if row is None or row.status in HANDED_TO_ZOOM:
        # On Zoom already: born there, fallen back, moved, transferred.
        return
    if not settings.option_zoom:
        raise _refuse("zoom_unavailable", "Zoom is off on this instance")
    factory = get_session_factory()
    async with factory() as claim_session:
        plan = await claim_handover(claim_session, practice_id, _MOVABLE)
        await claim_session.commit()
    if plan == "in_progress":
        raise _refuse("move_in_progress", "The session is being moved already")
    if plan == "practice_cancelled":
        raise _refuse("practice_cancelled", "The session is cancelled")
    if plan == "not_waiting":
        # Handed to Zoom between the read above and the claim.
        return
    try:
        busy = await zoom_licence_busy(practice_id, session)
    except ZoomAPIError:
        await release_handover(plan)
        logger.warning("meeting_move_licence_unchecked", practice_id=str(practice_id))
        raise _zoom_unreachable() from None
    if busy:
        await release_handover(plan)
        await _tell_zoom_busy(practice_id)
        logger.info("meeting_move_zoom_busy", practice_id=str(practice_id))
        raise _refuse("zoom_busy", "Zoom is busy with another session")
    outcome = await send_zoom_creation(plan)
    if isinstance(outcome, Exception):
        await release_handover(plan)
        raise _zoom_unreachable()
    async with factory() as record_session:
        done = await record_handover(
            record_session,
            plan,
            outcome,
            from_statuses=_MOVABLE,
            to_status=MeetMeetingStatus.MOVED.value,
            close_delay=timedelta(seconds=settings.meet_move_close_delay_seconds),
        )
        if done == "done":
            moved = await record_session.get(Practice, practice_id)
            await _tell_moved(record_session, moved)
        await record_session.commit()
    if done == "practice_cancelled":
        raise _refuse("practice_cancelled", "The session is cancelled")
    if done == "lost":
        await discard_zoom_meeting(plan, outcome)
        raise _refuse("move_in_progress", "The session is being moved already")
    logger.info("meeting_moved_to_zoom", practice_id=str(practice_id))
