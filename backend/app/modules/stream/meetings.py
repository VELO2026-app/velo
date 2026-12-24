# =============================================================================
# VELO Backend -- a practice's meeting inside the acts on the practice
# (BE-422)
# =============================================================================
#
# NO CALL TO A SERVICE AND NO PLACE TAKEN HERE. Each function runs in the
# transaction of the act that calls it -- a publication, a series' birth, an
# edit, a cancel, the master's "try again" -- which holds the practice FOR
# UPDATE; it leaves a mark on the row and wakes the worker for after the
# commit (lifecycle.py). LOCK ORDER: the practice, then the row.
# =============================================================================

from uuid import UUID

import structlog
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import wakeup
from app.core.config import settings
from app.modules.practices.models import Practice
from app.modules.stream.models import (
    HOLDS_PLACE,
    MeetingStatus,
    PracticeMeeting,
)

logger = structlog.get_logger()


async def current_meeting(
    practice_id: UUID, session: AsyncSession, *, lock: bool = False
) -> PracticeMeeting | None:
    """The practice's row of the highest generation; with `lock`, FOR UPDATE.

    A locked read may wait for a writer that makes the next generation: which
    row is the highest was decided before the wait. So it is made again until
    it returns the row it returned before -- current under its lock."""
    stmt = (
        select(PracticeMeeting)
        .where(PracticeMeeting.practice_id == practice_id)
        .order_by(PracticeMeeting.generation.desc())
        .limit(1)
    )
    if not lock:
        return (await session.execute(stmt)).scalar_one_or_none()
    stmt = stmt.with_for_update().execution_options(populate_existing=True)
    row = (await session.execute(stmt)).scalar_one_or_none()
    while row is not None:
        again = (await session.execute(stmt)).scalar_one_or_none()
        if again is not None and again.id == row.id:
            return again
        row = again
    return row


def want_meeting(practice: Practice, session: AsyncSession) -> None:
    """The practice is published: it gets a meeting, on whichever service has
    a place -- found by the worker of the running app, also when it is another
    process that publishes (the seeds). With the option `stream` off there is
    none to wait for."""
    if not settings.option_stream:
        return
    session.add(PracticeMeeting(practice_id=practice.id, generation=1))
    wakeup.wake_after_commit(session, wakeup.STREAM)


async def meeting_must_follow(practice: Practice, session: AsyncSession) -> None:
    """The practice's time, length or places changed."""
    row = await current_meeting(practice.id, session, lock=True)
    if row is None:
        return
    if row.status == MeetingStatus.NO_PLACE.value:
        # Another time may have a place.
        row.status = MeetingStatus.PENDING_CREATION.value
    elif row.status in HOLDS_PLACE:
        row.patch_seq += 1
    else:
        return
    wakeup.wake_after_commit(session, wakeup.STREAM)


async def meeting_is_off(practice: Practice, session: AsyncSession) -> None:
    """The practice is cancelled: a meeting not made is never made; a made
    one is closed, at once -- also one the practice had moved away from."""
    rows = await session.scalars(
        select(PracticeMeeting)
        .where(PracticeMeeting.practice_id == practice.id)
        .order_by(PracticeMeeting.generation)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    for row in rows:
        if row.external_id is None:
            if row.status in (*HOLDS_PLACE, MeetingStatus.NO_PLACE.value):
                row.status = MeetingStatus.CANCELLED.value
        elif row.closed_at is None and (
            row.status == MeetingStatus.ACTIVE.value or row.close_pending
        ):
            row.close_pending = True
            row.close_after = None
            wakeup.wake_after_commit(session, wakeup.STREAM)


async def ask_again(
    practice: Practice, session: AsyncSession
) -> PracticeMeeting | None:
    """The master's "try again": the row waits anew, from the first service
    on and with its attempts forgotten. None -- there is nothing to try: the
    option `stream` is off, or the meeting is there, on its way or over."""
    if not settings.option_stream:
        return None
    row = await current_meeting(practice.id, session, lock=True)
    if row is None:
        want_meeting(practice, session)
        await session.flush()
        return await current_meeting(practice.id, session)
    if row.status not in (
        MeetingStatus.NO_PLACE.value,
        MeetingStatus.CREATE_FAILED.value,
    ):
        return None
    row.status = MeetingStatus.PENDING_CREATION.value
    row.connection = row.connector = None
    row.fallback = False
    row.retry_count = 0
    row.last_sync_error = None
    wakeup.wake_after_commit(session, wakeup.STREAM)
    logger.info("meeting_asked_again", practice_id=str(practice.id))
    return row
