# =============================================================================
# VELO Backend -- the platform of a practice's meeting (BE-308)
# =============================================================================
#
# ONE BIRTH POINT. A practice's meeting row is made here and nowhere else:
# at publication (practices/service.py _after_publish) and for a series
# child (series_service.py generate_series_occurrences). The platform is
# chosen once, by the options at that moment (owner decision 14):
#   - `meet` on  -> a row of meet (meet_meetings), created after the commit;
#   - else `zoom` on -> Zoom, as before (BE-182);
#   - else       -> no meeting.
# So a practice has one platform for good, and which one is read back from
# its rows (meeting_platforms) -- there is no column on the practice to
# drift from them. Moving a practice to the other platform is not here
# (BE-407).
# =============================================================================

from collections.abc import Iterable
from typing import Literal
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.modules.meet.models import MeetMeeting
from app.modules.meet.service import new_meeting_row
from app.modules.practices.models import Practice

MeetingPlatform = Literal["zoom", "meet"]


async def create_meeting_for_practice(
    practice: Practice,
    session: AsyncSession,
    *,
    series_child: bool = False,
) -> None:
    """The practice's meeting row, on the platform the options pick.

    meet: a row waiting for its creation -- no HTTP inside the caller's
    transaction (meet/service.py). Zoom, as before: a published practice's
    meeting is created right here (create_meeting_for_practice of
    zoom/service.py, which never raises), a series child's is deferred to
    the retry poller (pending_creation). Never raises on account of the
    platform: the publication goes on whatever meet or Zoom say (owner
    decision 13)."""
    if settings.option_meet:
        session.add(new_meeting_row(practice.id))
        return
    if settings.option_zoom:
        from app.modules.zoom.models import ZoomMeeting, ZoomMeetingStatus

        if series_child:
            session.add(
                ZoomMeeting(
                    practice_id=practice.id,
                    status=ZoomMeetingStatus.PENDING_CREATION.value,
                )
            )
            return
        from app.modules.zoom.service import create_meeting_for_practice as create_zoom

        await create_zoom(practice, session)


async def meeting_platforms(
    practice_ids: Iterable[UUID],
    session: AsyncSession,
) -> dict[UUID, MeetingPlatform]:
    """The platform of each practice that has a meeting row, by one query a
    table -- for the list pages (no query per practice). A practice without
    a row is absent from the answer (no platform)."""
    ids = list(practice_ids)
    if not ids:
        return {}
    from app.modules.zoom.models import ZoomMeeting

    platforms: dict[UUID, MeetingPlatform] = {}
    zoom_ids = (
        (
            await session.execute(
                select(ZoomMeeting.practice_id).where(ZoomMeeting.practice_id.in_(ids))
            )
        )
        .scalars()
        .all()
    )
    for practice_id in zoom_ids:
        platforms[practice_id] = "zoom"
    meet_ids = (
        (
            await session.execute(
                select(MeetMeeting.practice_id)
                .where(MeetMeeting.practice_id.in_(ids))
                .distinct()
            )
        )
        .scalars()
        .all()
    )
    for practice_id in meet_ids:
        platforms[practice_id] = "meet"
    return platforms


async def meeting_platform(
    practice_id: UUID,
    session: AsyncSession,
) -> MeetingPlatform | None:
    """One practice's platform (meeting_platforms of one)."""
    return (await meeting_platforms([practice_id], session)).get(practice_id)
