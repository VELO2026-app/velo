# =============================================================================
# VELO Backend -- attendance by meet's feed (BE-401)
# =============================================================================
#
# A practice on meet whose meeting was created leaves its CONFIRMED bookings
# undecided at finalize (bookings/service.py _finalize_practice_core). They
# are decided here, by the worker run_meet_attendance (main.py) -- WITHOUT
# the option `meet` too: no call to meet is made here, and a session
# finalized while the option was on must still be decided (gate В12).
#
# WHEN (gate В10). By the feed once the practice's CURRENT meeting is
# `closed` and the settle window has passed after it
# (settings.meet_attendance_settle_minutes): meet's feed is in commit order,
# not in the order of `at`, and the `left` of the people a close puts out
# may commit after the `closed`. By the fallback -- the legacy proxy,
# bookings/service.py resolve_bookings_via_legacy_proxy -- when there is no
# `closed` by the practice's end plus
# settings.zoom_attendance_decision_deadline_minutes, the bound Zoom has: an
# empty feed then is no evidence of absence (the reader may be down, or the
# option off).
#
# WHAT (owner decision 16, Zoom's rule). A booking is attended when its
# person was present at least attendance_threshold_seconds(duration) --
# half the practice's length, the function Zoom's decision uses. Presence:
# per participant_id (= the user's id, entry.py), over every generation's
# meeting of the practice, the UNION of the time between `entered` and
# `left` -- two devices of one person at once do not count twice, which is
# the one difference from Zoom's sum (gate Р-е). The master (the host) is
# not counted. Written through record_session_outcome and the diary, as
# Zoom's; minutes_present and attendance_decided_via='meet_feed' on the
# booking.
#
# Interval rules, each event by its `at`, per meeting (generation):
#   - entered: one more connection of the person; left: one fewer (never
#     below none -- a `left` without an `entered` is skipped);
#   - present while at least one connection is open;
#   - still open at the end of the events: closed at that meeting's
#     closed_at; a meeting with no `closed` (meet lost it -- a replaced
#     generation) -> the open tail is not counted and logged: nothing says
#     when it ended.
# =============================================================================

import asyncio
from collections import defaultdict
from datetime import UTC, datetime, timedelta
from uuid import UUID

import structlog
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.database import get_session_factory
from app.modules.bookings.models import Booking, BookingStatus
from app.modules.bookings.outcome_models import SessionOutcome
from app.modules.bookings.outcome_service import record_session_outcome
from app.modules.meet.models import MeetEvent, MeetMeeting
from app.modules.meet.service import current_meeting
from app.modules.practices.models import Practice, PracticeStatus
from app.modules.zoom.attendance_service import attendance_threshold_seconds

logger = structlog.get_logger()

Interval = tuple[datetime, datetime]


def worker_wanted() -> bool:
    """Whether the lifespan starts the decider (main.py): its switch alone."""
    return settings.meet_attendance_enabled


def presence_intervals(
    events: list[MeetEvent],
    closed_at: datetime | None,
) -> tuple[list[Interval], bool]:
    """One person's intervals of presence in ONE meeting (module header),
    and whether an open tail was dropped for want of a closed_at."""
    ordered = sorted(
        (e for e in events if e.at is not None and e.kind in ("entered", "left")),
        key=lambda e: (e.at, 0 if e.kind == "left" else 1),
    )
    intervals: list[Interval] = []
    open_count = 0
    since: datetime | None = None
    for event in ordered:
        if event.kind == "entered":
            if open_count == 0:
                since = event.at
            open_count += 1
        elif open_count > 0:
            open_count -= 1
            if open_count == 0 and since is not None:
                intervals.append((since, event.at))
                since = None
    dropped = False
    if open_count > 0 and since is not None:
        if closed_at is not None and closed_at > since:
            intervals.append((since, closed_at))
        else:
            dropped = closed_at is None
    return intervals, dropped


def union_seconds(intervals: list[Interval]) -> int:
    """The length of the union of the intervals, whole seconds."""
    total = 0.0
    end: datetime | None = None
    start: datetime | None = None
    for a, b in sorted(intervals):
        if end is None or a > end:
            if end is not None and start is not None:
                total += (end - start).total_seconds()
            start, end = a, b
        elif b > end:
            end = b
    if end is not None and start is not None:
        total += (end - start).total_seconds()
    return int(total)


async def presence_seconds(
    practice: Practice,
    session: AsyncSession,
) -> tuple[dict[str, int], int]:
    """Seconds present per participant_id over every meeting of the
    practice, the host excluded; and the number of open tails dropped."""
    meetings = (
        (
            await session.execute(
                select(MeetMeeting).where(
                    MeetMeeting.practice_id == practice.id,
                    MeetMeeting.meet_meeting_id.is_not(None),
                )
            )
        )
        .scalars()
        .all()
    )
    by_id = {m.meet_meeting_id: m for m in meetings}
    if not by_id:
        return {}, 0
    events = (
        (
            await session.execute(
                select(MeetEvent).where(MeetEvent.meeting_id.in_(list(by_id)))
            )
        )
        .scalars()
        .all()
    )
    host = str(practice.master_id)
    grouped: dict[tuple[str, str], list[MeetEvent]] = defaultdict(list)
    for event in events:
        if event.participant_id is None or event.participant_id == host:
            continue
        grouped[(event.participant_id, event.meeting_id)].append(event)
    per_person: dict[str, list[Interval]] = defaultdict(list)
    dropped = 0
    for (person, meeting_id), own in grouped.items():
        intervals, lost = presence_intervals(own, by_id[meeting_id].closed_at)
        per_person[person].extend(intervals)
        dropped += lost
    return {person: union_seconds(iv) for person, iv in per_person.items()}, dropped


async def decide_by_feed(practice: Practice, session: AsyncSession) -> int:
    """Decide every CONFIRMED booking of the practice by the feed. The
    caller holds the practice FOR UPDATE. Returns the number decided."""
    bookings = (
        (
            await session.execute(
                select(Booking)
                .where(
                    Booking.practice_id == practice.id,
                    Booking.status == BookingStatus.CONFIRMED.value,
                )
                .with_for_update()
            )
        )
        .scalars()
        .all()
    )
    if not bookings:
        return 0
    seconds, dropped = await presence_seconds(practice, session)
    if dropped:
        logger.warning(
            "meet_attendance_open_tail_dropped",
            practice_id=str(practice.id),
            tails=dropped,
        )
    threshold = attendance_threshold_seconds(practice.duration_minutes)
    outcomes: list[tuple[UUID, UUID, str]] = []
    for booking in bookings:
        total = seconds.get(str(booking.user_id), 0)
        attended = total >= threshold
        booking.minutes_present = total // 60
        booking.attendance_decided_via = "meet_feed"
        booking.status = (
            BookingStatus.ATTENDED.value if attended else BookingStatus.NO_SHOW.value
        )
        await record_session_outcome(
            session,
            booking,
            practice,
            SessionOutcome.ATTENDED if attended else SessionOutcome.NO_SHOW,
        )
        outcomes.append((booking.user_id, booking.id, booking.status))

    from app.modules.diary.projections import project_practice_outcome
    from app.modules.masters.service import get_master_display_name

    master_name = await get_master_display_name(practice.master_id, session)
    await project_practice_outcome(
        session,
        practice=practice,
        master_name=master_name,
        outcomes=outcomes,
        occurred_at=datetime.now(UTC),
    )
    return len(outcomes)


def _deadline(practice: Practice) -> datetime:
    return practice.scheduled_at + timedelta(
        minutes=practice.duration_minutes
        + settings.zoom_attendance_decision_deadline_minutes,
    )


async def decide_one(practice_id: UUID) -> str | None:
    """Decide one practice, if its time has come. Own transaction; returns
    'feed', 'fallback', or None (nothing done)."""
    from app.modules.zoom.attendance_service import apply_legacy_proxy_fallback

    async with get_session_factory()() as session:
        practice = (
            await session.execute(
                select(Practice).where(Practice.id == practice_id).with_for_update()
            )
        ).scalar_one_or_none()
        if practice is None or practice.status != PracticeStatus.COMPLETED.value:
            await session.rollback()
            return None
        row = await current_meeting(practice.id, session, lock=True)
        if row is None:
            await session.rollback()
            return None
        now = datetime.now(UTC)
        settle = timedelta(minutes=settings.meet_attendance_settle_minutes)
        if row.closed_at is not None and row.closed_at + settle <= now:
            decided = await decide_by_feed(practice, session)
            how = "feed"
        elif now >= _deadline(practice):
            decided = await apply_legacy_proxy_fallback(practice, session)
            how = "fallback"
        else:
            await session.rollback()
            return None
        row.attendance_decided_at = now
        await session.commit()
    logger.info(
        "meet_attendance_decided",
        practice_id=str(practice_id),
        via=how,
        bookings_decided=decided,
    )
    return how


async def _claim() -> list[UUID]:
    """Completed practices with a created meeting of meet and a CONFIRMED
    booking still waiting. Their time is checked by decide_one."""
    has_confirmed = (
        select(Booking.id)
        .where(
            Booking.practice_id == Practice.id,
            Booking.status == BookingStatus.CONFIRMED.value,
        )
        .exists()
    )
    has_meeting = (
        select(MeetMeeting.id)
        .where(
            MeetMeeting.practice_id == Practice.id,
            MeetMeeting.meet_meeting_id.is_not(None),
        )
        .exists()
    )
    async with get_session_factory()() as session:
        ids = list(
            (
                await session.execute(
                    select(Practice.id)
                    .where(
                        Practice.status == PracticeStatus.COMPLETED.value,
                        has_meeting,
                        has_confirmed,
                    )
                    .order_by(Practice.scheduled_at.asc())
                )
            ).scalars()
        )
        await session.rollback()
    return ids


async def poll_cycle() -> bool:
    """One pass over the practices waiting. True if any was decided."""
    decided = 0
    for practice_id in await _claim():
        try:
            if await decide_one(practice_id) is not None:
                decided += 1
        except Exception:
            logger.exception("meet_attendance_failed", practice_id=str(practice_id))
    return decided > 0


async def run_meet_attendance() -> None:
    """The lifespan task: passes until cancelled; backs off while idle."""
    base = settings.meet_attendance_poll_interval_seconds
    ceiling = settings.meet_attendance_max_backoff_seconds
    interval = base
    logger.info("meet_attendance_started", poll_interval=base)
    while True:
        try:
            interval = base if await poll_cycle() else min(interval * 2, ceiling)
        except asyncio.CancelledError:
            logger.info("meet_attendance_stopped")
            return
        except Exception:
            logger.exception("meet_attendance_error")
            interval = ceiling
        try:
            await asyncio.sleep(interval)
        except asyncio.CancelledError:
            logger.info("meet_attendance_stopped")
            return
