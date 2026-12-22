# =============================================================================
# VELO Backend -- Admin: the start of the meetings' platforms list (BE-372)
# =============================================================================
#
#   GET /api/v1/admin/settings/meeting-platform -- the start, and how many
#       scheduled practices each platform holds now
#   PUT /api/v1/admin/settings/meeting-platform -- a new start, for the new
#       practices only or for the new and the scheduled ones
#
# Owner: the switch needs no rollout, and what is running is never touched.
# THE ORDER of a change, one transaction:
#   1. the settings row FOR UPDATE -- the first row of the act (LOCK ORDER of
#      practices/meeting_platform.py: the settings row before a practice's);
#      a publication holds it FOR SHARE, so none is born between this read
#      and the commit on the start being replaced;
#   2. the start: one of the list's platforms, its option on (else 422
#      platform_unavailable); the same start as now -> nothing, no audit;
#   3. "new and scheduled": every practice scheduled, not started, on the
#      other platform -- and not moved to Zoom by its psychologist, which
#      has no way back (BE-407) -- gets a row in meeting_transfers (a move
#      before the worker came is written over). The lifecycle worker makes
#      the moves after the commit (meet/lifecycle_poller.py transfer_one),
#      no HTTP here; its commit wakes it (core/wakeup.py);
#   4. the start written, one audit row (from, to, scope, the practices
#      queued).
# A scope left out is "new" when nothing is scheduled on the other platform,
# and a 422 scope_required otherwise: whether the scheduled ones go is the
# admin's to say.
# =============================================================================
from datetime import UTC, datetime
from typing import Any, Literal
from uuid import UUID

import structlog
from sqlalchemy import func, or_, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import wakeup
from app.core.audit import record_audit
from app.core.exceptions import VeloError
from app.core.instance_settings import read_instance_settings
from app.modules.meet.models import MeetingTransfer, MeetMeeting, MeetMeetingStatus
from app.modules.practices.meeting_platform import (
    PLATFORM_ORDER,
    meeting_platforms,
    platform_on,
)
from app.modules.practices.models import Practice, PracticeStatus
from app.modules.users.models import User
from app.modules.zoom.models import ZoomMeeting

logger = structlog.get_logger()


async def _scheduled_by_platform(session: AsyncSession) -> dict[str, list[UUID]]:
    """The practices an admin's move could send to the other platform, by
    the platform they are on: scheduled, not started, with a meeting row --
    the ones moved to Zoom by their psychologist left out (no way back)."""
    now = datetime.now(UTC)
    has_row = or_(
        select(ZoomMeeting.id).where(ZoomMeeting.practice_id == Practice.id).exists(),
        select(MeetMeeting.id).where(MeetMeeting.practice_id == Practice.id).exists(),
    )
    ids = list(
        (
            await session.execute(
                select(Practice.id).where(
                    Practice.status == PracticeStatus.SCHEDULED.value,
                    Practice.scheduled_at > now,
                    has_row,
                )
            )
        ).scalars()
    )
    platforms = await meeting_platforms(ids, session)
    moved = await _moved(ids, session)
    by: dict[str, list[UUID]] = {p: [] for p in PLATFORM_ORDER}
    for practice_id in ids:
        platform = platforms.get(practice_id)
        if platform is not None and practice_id not in moved:
            by[platform].append(practice_id)
    return by


async def _moved(ids: list[UUID], session: AsyncSession) -> set[UUID]:
    """Of `ids`, the practices whose current row of meet is moved."""
    rows = (
        await session.execute(
            select(MeetMeeting.practice_id, MeetMeeting.status)
            .where(MeetMeeting.practice_id.in_(ids))
            .distinct(MeetMeeting.practice_id)
            .order_by(MeetMeeting.practice_id, MeetMeeting.generation.desc())
        )
    ).all()
    return {p for p, status in rows if status == MeetMeetingStatus.MOVED.value}


async def _state(start: str, session: AsyncSession) -> dict[str, Any]:
    by = await _scheduled_by_platform(session)
    transferring = (
        await session.execute(select(func.count()).select_from(MeetingTransfer))
    ).scalar_one()
    return {
        "start": start,
        "scheduled": {platform: len(ids) for platform, ids in by.items()},
        "transferring": transferring,
    }


async def read_meeting_platform(session: AsyncSession) -> dict[str, Any]:
    """GET: the start and the scheduled practices of each platform."""
    instance = await read_instance_settings(session)
    return await _state(instance.meeting_platform_start, session)


def _refuse(message: str, code: str) -> VeloError:
    return VeloError(message, code=code, status_code=422, extra={"names": ["start"]})


async def change_meeting_platform(
    start: str,
    scope: Literal["new", "new_and_scheduled"] | None,
    admin: User,
    session: AsyncSession,
) -> dict[str, Any]:
    """PUT: module header, steps 1-4."""
    row = await read_instance_settings(session, lock="update")
    if not platform_on(start):
        raise _refuse(
            f"The platform {start} is off on this instance", "platform_unavailable"
        )
    before = row.meeting_platform_start
    if start == before:
        return await _state(before, session)
    other = await _scheduled_by_platform(session)
    to_move = [p for platform, ids in other.items() if platform != start for p in ids]
    if scope is None:
        if to_move:
            raise VeloError(
                f"{len(to_move)} scheduled practice(s) are on the other platform: "
                "say whether they go too",
                code="scope_required",
                status_code=422,
                extra={"names": ["scope"], "scheduled": len(to_move)},
            )
        scope = "new"
    queued = 0
    if scope == "new_and_scheduled" and to_move:
        now = datetime.now(UTC)
        stmt = insert(MeetingTransfer).values(
            [{"practice_id": p, "target": start, "requested_at": now} for p in to_move]
        )
        await session.execute(
            stmt.on_conflict_do_update(
                index_elements=[MeetingTransfer.practice_id],
                set_={"target": start, "requested_at": now, "attempts": 0},
            )
        )
        queued = len(to_move)
        wakeup.wake_after_commit(session, wakeup.MEET)
    await record_audit(
        event="meeting_platform_start_set",
        actor_id=admin.id,
        actor_type="admin",
        target_type="instance_settings",
        target_id=row.id,
        data={"from": before, "to": start, "scope": scope, "practices_queued": queued},
        session=session,
    )
    row.meeting_platform_start = start
    row.updated_at = datetime.now(UTC)
    await session.flush()
    logger.info(
        "meeting_platform_start_changed",
        admin_id=str(admin.id),
        start=start,
        scope=scope,
        practices_queued=queued,
    )
    return await _state(start, session)
