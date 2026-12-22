# =============================================================================
# VELO Backend -- a practice's meeting of meet, inside velo's transactions
# (BE-308, BE-400)
# =============================================================================
#
# NO HTTP HERE. Everything below runs inside the transaction of the act that
# calls it -- a publication, a series' birth, an edit, a cancel -- which
# holds the practice (and its bookings) FOR UPDATE. Each act only marks the
# row; meet is called after the commit by the lifecycle worker
# (lifecycle_poller.py) or by the entry route (entry.py), each without a
# lock held across its call (owner decision of BE-308, the rule "no HTTP in
# a transaction holding locks"). Zoom's reschedule calls Zoom from inside
# update_practice -- that path is not copied here.
#
# LOCK ORDER. The acts lock the practice first and the meeting row after;
# the worker, the entry route and the feed reader lock the meeting row alone
# and only read the practice; the decider of attendance locks the practice,
# then the row. No cycle.
# =============================================================================

from datetime import datetime, timedelta
from uuid import UUID

import structlog
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import wakeup
from app.core.instance_settings import read_instance_settings
from app.modules.meet.models import HANDED_TO_ZOOM, MeetMeeting, MeetMeetingStatus
from app.modules.practices.models import Practice

logger = structlog.get_logger()

# Owner decision 15: the meeting lives an hour past the practice's end.
CLOSES_AFTER_END = timedelta(minutes=60)


def creation_key(practice_id: UUID, generation: int) -> str:
    """meet's creation key of a meeting: the practice and the generation
    (gate В5) -- a retry of one generation is the same meeting."""
    return f"{practice_id}:{generation}"


def meeting_closes_at(practice: Practice) -> datetime:
    """The practice's end plus CLOSES_AFTER_END."""
    return (
        practice.scheduled_at
        + timedelta(minutes=practice.duration_minutes)
        + CLOSES_AFTER_END
    )


async def meeting_places(practice: Practice, session: AsyncSession) -> int:
    """The meeting's max_participants. meet's excludes the host, and so does
    the practice's (the master never books his own practice: create_booking).
    A practice without a limit gets the instance's ceiling of places as it
    stands NOW (owner, gate В1): a later change of the setting does not
    reach meetings already made."""
    if practice.max_participants is not None:
        return practice.max_participants
    instance = await read_instance_settings(session)
    return instance.practice_max_participants_limit


def current_meeting_stmt(practice_id: UUID):
    """The practice's current meeting: its row of the highest generation."""
    return (
        select(MeetMeeting)
        .where(MeetMeeting.practice_id == practice_id)
        .order_by(MeetMeeting.generation.desc())
        .limit(1)
    )


async def current_meeting(
    practice_id: UUID,
    session: AsyncSession,
    *,
    lock: bool = False,
) -> MeetMeeting | None:
    """The practice's current meeting; with `lock`, FOR UPDATE.

    A LOCKED read can wait for a writer that made the next generation: the
    ORDER BY ... LIMIT 1 is decided before the wait, and the row it returns
    after it is the one the writer just left behind -- replaced (meet lost
    it), or transferred and followed by a new row (an admin moved the
    practice back to meet, BE-372). Its successor was inserted in the same
    transaction, and is committed by now -- so the read is made again in a
    new statement, until it returns the row it returned before: the row
    current under the lock."""
    stmt = current_meeting_stmt(practice_id)
    if not lock:
        return (await session.execute(stmt)).scalar_one_or_none()
    # populate_existing: a row this session already holds is read again --
    # its status after the wait is what counts.
    stmt = stmt.with_for_update().execution_options(populate_existing=True)
    row = (await session.execute(stmt)).scalar_one_or_none()
    while row is not None:
        again = (await session.execute(stmt)).scalar_one_or_none()
        if again is not None and again.id == row.id:
            return again
        row = again
    return row


def new_meeting_row(practice_id: UUID, generation: int = 1) -> MeetMeeting:
    """A meeting waiting for its creation (the worker or the entry route
    creates it after the commit)."""
    return MeetMeeting(
        practice_id=practice_id,
        generation=generation,
        status=MeetMeetingStatus.PENDING_CREATION.value,
        retry_count=0,
        patch_seq=0,
        patched_seq=0,
        close_pending=False,
        close_attempts=0,
    )


async def mark_meeting_changed(practice: Practice, session: AsyncSession) -> None:
    """The practice's time, length or places changed: the meeting must
    follow. Bumps patch_seq of the current row; the worker sends the PATCH.
    A row not created yet takes the new values at its creation (the worker
    reads the practice then); a cancelled or replaced one needs nothing."""
    row = await current_meeting(practice.id, session, lock=True)
    if row is None or row.status in (
        MeetMeetingStatus.CANCELLED.value,
        MeetMeetingStatus.REPLACED.value,
        *HANDED_TO_ZOOM,
    ):
        # A practice handed to Zoom follows on Zoom (sync_meeting_reschedule
        # of zoom/service.py); its meeting of meet is being closed.
        return
    row.patch_seq += 1
    wakeup.wake_after_commit(session, wakeup.MEET)
    logger.info(
        "meet_meeting_patch_marked",
        practice_id=str(practice.id),
        generation=row.generation,
        patch_seq=row.patch_seq,
    )


async def mark_meeting_cancelled(practice: Practice, session: AsyncSession) -> None:
    """The practice is cancelled: a meeting not created yet is never
    created; a created one is closed by the worker after the commit -- at
    once, also a moved one still waiting for its close_after (BE-407: the
    session is over on every platform). A practice handed to Zoom has its
    meeting of Zoom deleted by the cancel (zoom/service.py
    delete_meeting_for_practice); its row of meet keeps its status."""
    row = await current_meeting(practice.id, session, lock=True)
    if row is None:
        return
    if row.status in (
        MeetMeetingStatus.PENDING_CREATION.value,
        MeetMeetingStatus.CREATE_FAILED.value,
    ):
        row.status = MeetMeetingStatus.CANCELLED.value
        logger.info(
            "meet_meeting_cancelled_before_creation", practice_id=str(practice.id)
        )
    elif (
        row.status
        in (
            MeetMeetingStatus.ACTIVE.value,
            MeetMeetingStatus.MOVED.value,
            MeetMeetingStatus.TRANSFERRED.value,
        )
        and row.meet_meeting_id is not None
        and row.closed_at is None
    ):
        row.close_pending = True
        row.close_after = None
        wakeup.wake_after_commit(session, wakeup.MEET)
        logger.info("meet_meeting_close_marked", practice_id=str(practice.id))


async def has_created_meet_meeting(practice_id: UUID, session: AsyncSession) -> bool:
    """Whether a meeting of meet was ever created for the practice -- of any
    generation: then somebody may have entered it, and the attendance waits
    for the feed (bookings/service.py _finalize_practice_core)."""
    return (
        await session.execute(
            select(func.count(MeetMeeting.id)).where(
                MeetMeeting.practice_id == practice_id,
                MeetMeeting.meet_meeting_id.is_not(None),
            )
        )
    ).scalar_one() > 0
