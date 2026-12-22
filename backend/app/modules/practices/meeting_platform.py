# =============================================================================
# VELO Backend -- the platform of a practice's meeting (BE-308, BE-372)
# =============================================================================
#
# ONE BIRTH POINT. A practice's meeting row is made here and nowhere else:
# at publication (practices/service.py _after_publish) and for a series
# child (series_service.py generate_series_occurrences).
#
# THE LIST (BE-372, owner). The platforms stand in one order, "meet, then
# Zoom"; the instance's setting meeting_platform_start says where it
# starts (core/instance_settings.py), and a platform whose option is off is
# not in it. The meeting is born on the first platform of the list from the
# start:
#   - meet -> a row of meet waiting for its creation (meet_meetings); the
#     lifecycle worker creates it after the commit, and if meet is down then
#     (no answer, 503, another 5xx -- plan decision 73) hands it to Zoom, the
#     next platform (meet/lifecycle_poller.py, the creation's round);
#   - Zoom -> as before (BE-182): created right here for a published
#     practice, deferred to the retry poller for a series child;
#   - none on -> no meeting.
# A start of 'zoom' has no platform after it: Zoom down at the creation
# leaves the row create_failed for its retry poller, as before.
#
# THE START IS READ UNDER THE SETTINGS ROW, FOR SHARE (gate, premise 5): an
# admin's move of the start takes the row FOR UPDATE and moves the
# practices scheduled at that moment (admin/settings/meeting_platform.py);
# a publication running meanwhile waits for it and is born where the new
# start says -- else it would be born on the old platform and missed by the
# move. LOCK ORDER: the settings row before the practice row -- the
# publishing acts take it first of all their rows (practices/service.py
# update_practice and create_practice, read_instance_settings with
# lock="share"); the move takes it FOR UPDATE before it reads a practice.
#
# THE PLATFORM of a practice is read back from its rows (meeting_platforms),
# never from a column on the practice to drift from them:
#   - its current row of meet (highest generation) handed to Zoom
#     (fell_back, moved, transferred: meet/models.py HANDED_TO_ZOOM) -> zoom;
#   - any other row of meet -> meet;
#   - else a row of Zoom -> zoom;
#   - else none.
# A practice born on Zoom and moved to meet by an admin keeps its row of
# Zoom as it is (one row of Zoom per practice, zoom_meetings.practice_id is
# unique: a deleted one could never be made again), so a move back to Zoom
# finds its meeting there.
# =============================================================================

from collections.abc import Iterable
from typing import Literal
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import wakeup
from app.core.config import settings
from app.core.instance_settings import read_instance_settings
from app.modules.meet.models import FALLBACK_STATUSES, HANDED_TO_ZOOM, MeetMeeting
from app.modules.meet.service import new_meeting_row
from app.modules.practices.models import Practice

MeetingPlatform = Literal["zoom", "meet"]

# The list, in its one order (owner).
PLATFORM_ORDER: tuple[MeetingPlatform, ...] = ("meet", "zoom")


def platform_on(platform: str) -> bool:
    """Whether the platform's option is on on this instance."""
    return settings.option_meet if platform == "meet" else settings.option_zoom


def platform_list(start: str) -> list[MeetingPlatform]:
    """The platforms a creation tries, in order, from `start`: the list's
    order from the start on, the ones whose option is off left out."""
    return [p for p in PLATFORM_ORDER[PLATFORM_ORDER.index(start) :] if platform_on(p)]


async def create_meeting_for_practice(
    practice: Practice,
    session: AsyncSession,
    *,
    series_child: bool = False,
) -> None:
    """The practice's meeting row, on the first platform of the list
    (module header). The settings row is held FOR SHARE by the caller's
    transaction (module header, LOCK ORDER).

    meet: a row waiting for its creation -- no HTTP inside the caller's
    transaction (meet/service.py); the lifecycle worker is woken at the
    commit (core/wakeup.py). Zoom, as before: a published practice's
    meeting is created right here (create_meeting_for_practice of
    zoom/service.py, which never raises), a series child's is deferred to
    the retry poller (pending_creation), woken at the commit. Never raises
    on account of the platform: the publication goes on whatever meet or
    Zoom say (owner decision 13)."""
    instance = await read_instance_settings(session)
    platforms = platform_list(instance.meeting_platform_start)
    if not platforms:
        return
    if platforms[0] == "meet":
        session.add(new_meeting_row(practice.id))
        wakeup.wake_after_commit(session, wakeup.MEET)
        return
    from app.modules.zoom.models import ZoomMeeting, ZoomMeetingStatus

    if series_child:
        session.add(
            ZoomMeeting(
                practice_id=practice.id,
                status=ZoomMeetingStatus.PENDING_CREATION.value,
            )
        )
        wakeup.wake_after_commit(session, wakeup.ZOOM)
        return
    from app.modules.zoom.service import create_meeting_for_practice as create_zoom

    await create_zoom(practice, session)


async def _current_meet_statuses(
    ids: list[UUID], session: AsyncSession
) -> dict[UUID, str]:
    """The status of each practice's CURRENT row of meet (its highest
    generation), one query."""
    rows = (
        await session.execute(
            select(MeetMeeting.practice_id, MeetMeeting.status)
            .where(MeetMeeting.practice_id.in_(ids))
            .distinct(MeetMeeting.practice_id)
            .order_by(MeetMeeting.practice_id, MeetMeeting.generation.desc())
        )
    ).all()
    return {practice_id: status for practice_id, status in rows}


async def meeting_platforms(
    practice_ids: Iterable[UUID],
    session: AsyncSession,
) -> dict[UUID, MeetingPlatform]:
    """The platform of each practice that has a meeting row (module
    header), by one query a table -- for the list pages (no query per
    practice). A practice without a row is absent from the answer."""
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
    for practice_id, status in (await _current_meet_statuses(ids, session)).items():
        platforms[practice_id] = "zoom" if status in HANDED_TO_ZOOM else "meet"
    return platforms


async def meeting_platform(
    practice_id: UUID,
    session: AsyncSession,
) -> MeetingPlatform | None:
    """One practice's platform (meeting_platforms of one)."""
    return (await meeting_platforms([practice_id], session)).get(practice_id)


async def meeting_fallbacks(
    practice_ids: Iterable[UUID],
    session: AsyncSession,
) -> set[UUID]:
    """The practices whose meeting went to Zoom in place of meet -- meet
    down at the creation, or moved by the psychologist (meeting_fallback of
    the answers, FE-448). An admin's move is not one."""
    ids = list(practice_ids)
    if not ids:
        return set()
    return {
        practice_id
        for practice_id, status in (await _current_meet_statuses(ids, session)).items()
        if status in FALLBACK_STATUSES
    }


async def meeting_fallback(practice_id: UUID, session: AsyncSession) -> bool:
    """One practice's meeting_fallback (meeting_fallbacks of one)."""
    return practice_id in await meeting_fallbacks([practice_id], session)
