# =============================================================================
# VELO Backend -- Zoom Attendance Decision (E21 step F, PROMPT №521)
# =============================================================================
#
# THIS IS THE MODULE THAT CHANGES PRODUCTION BEHAVIOUR. Everything else in
# E21 so far was inert. This one writes the raw report into
# zoom_attendance_segments (the audit trail -- never filtered), runs the
# matching ladder, sums minutes, excludes the host, and writes the actual
# attended/no_show decision onto Booking rows that
# bookings/service.py:_finalize_practice_core deliberately left undecided
# for Zoom-tracked practices (see that function's docstring for the defer
# mechanism this module resolves).
#
# THE LADDER: registrant_id -> email -> unmatched. VELO users have NO email
# at all (not "no dedicated field" -- Telegram login, email is a documented
# future thing). registration_email is therefore usually a synthetic
# .invalid placeholder (zoom/service.py's _registration_email_for). The
# email rung is built and kept working end-to-end anyway, for two real
# reasons: the owner may add real email collection later and this rung
# must light up on its own without a code change; and a registrant Zoom
# happens to know by a genuine address (if the owner ever does add real
# emails) should not be thrown away just because MOST registrants still
# carry a placeholder. THE HARD RULE: a placeholder address is NEVER used
# as a match key, on either side -- checked BEFORE any comparison, not
# relied on to simply fail to coincide. Two placeholder addresses (e.g.
# two different users, both with no real email) must never match each
# other; PLACEHOLDER_EMAIL_SUFFIX detection guards this explicitly, tested
# explicitly (test_zoom_attendance.py).
#
# HOST EXCLUSION happens BEFORE the ladder, not as a ladder rung: a segment
# matching the meeting's role='host' registrant (by registrant_id OR a
# real, non-placeholder email) is tagged match_method='host' and pointed at
# the host registrant row -- present in the audit trail, excluded from
# every booking's total, and NOT counted as unmatched (matched_registrant_
# row_id is non-NULL, so it never satisfies the "unmatched" query).
# =============================================================================

from collections import defaultdict
from datetime import UTC, datetime
from typing import Any
from uuid import UUID

import structlog
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.bookings.models import Booking, BookingStatus
from app.modules.bookings.outcome_models import SessionOutcome
from app.modules.bookings.outcome_service import record_session_outcome
from app.modules.practices.models import Practice
from app.modules.zoom.models import (
    ZoomAttendanceSegment,
    ZoomMeeting,
    ZoomRegistrant,
    ZoomRegistrantRole,
)
from app.modules.zoom.service import registrant_entry_token
from app.modules.zoom.zoom_client import ZoomAPIError, get_participants_report

logger = structlog.get_logger()

# Must match the domain used in zoom/service.py's _registration_email_for.
# Duplicated as a literal (not imported) to keep this module import-light
# and because the two are tested against each other directly.
PLACEHOLDER_EMAIL_SUFFIX = "@users.velo.invalid"


def _is_placeholder_email(email: str | None) -> bool:
    """True for our own synthetic .invalid addresses -- never a valid match
    key, on either side of a comparison."""
    return bool(email) and email.strip().lower().endswith(PLACEHOLDER_EMAIL_SUFFIX)


def _normalized_matchable_email(email: str | None) -> str | None:
    """Lowercased/trimmed email, or None if blank OR a placeholder -- the
    single choke point every email comparison in this module goes through,
    so "never match on a placeholder" cannot be forgotten at a call site."""
    if not email:
        return None
    normalized = email.strip().lower()
    if not normalized or _is_placeholder_email(normalized):
        return None
    return normalized


def attendance_threshold_seconds(duration_minutes: int) -> int:
    """The attendance bar for a practice: 50% of ITS OWN duration, not a
    fixed global minute count (owner decision, PROMPT №585 -- replaces the
    old fixed 10-minute setting, since deleted, BE-72). Integer floor
    division on minutes, THEN converted to seconds -- matches the owner's
    mapping exactly: 30->15, 45->22, 60->30, 75->37, 90->45, 120->60
    (test_zoom_attendance_ladder.py asserts all six literally). Total over the whole validated
    practice_min/max_duration_minutes range (5..480, config.py) -- no floor,
    no cap, deliberately (that was explicitly deferred by the owner)."""
    return (duration_minutes // 2) * 60


def _parse_report_datetime(value: Any) -> datetime | None:
    if not value:
        return None
    try:
        return datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return None


def match_report_rows(
    rows: list[dict],
    registrants: list[ZoomRegistrant],
) -> list[dict]:
    """Run the matching ladder over raw report rows. Pure function (no DB,
    no session) -- returns a list of dicts describing each row's match, for
    the caller to turn into ZoomAttendanceSegment rows and a per-registrant
    minutes total. Kept separate from ingest_report_for_meeting() so the
    ladder itself is directly unit-testable without a database.

    Each result dict: {row, matched_registrant, match_method}. match_method
    is one of 'host' | 'registrant_id' | 'email' | 'unmatched'.
    """
    by_zoom_registrant_id = {
        r.zoom_registrant_id: r for r in registrants if r.zoom_registrant_id
    }
    by_email: dict[str, ZoomRegistrant] = {}
    for r in registrants:
        key = _normalized_matchable_email(r.registration_email)
        if key is not None and key not in by_email:
            by_email[key] = r
    host = next(
        (r for r in registrants if r.role == ZoomRegistrantRole.HOST.value), None,
    )
    host_email_key = (
        _normalized_matchable_email(host.registration_email) if host else None
    )

    results = []
    for row in rows:
        raw_registrant_id = row.get("registrant_id") or None
        raw_email_key = _normalized_matchable_email(row.get("user_email"))

        matched: ZoomRegistrant | None = None
        method = "unmatched"

        # Host check FIRST -- excluded entirely, not just another rung.
        if host is not None and (
            (raw_registrant_id and raw_registrant_id == host.zoom_registrant_id)
            or (raw_email_key is not None and raw_email_key == host_email_key)
        ):
            matched, method = host, "host"
        elif raw_registrant_id and raw_registrant_id in by_zoom_registrant_id:
            matched = by_zoom_registrant_id[raw_registrant_id]
            method = "registrant_id"
        elif raw_email_key is not None and raw_email_key in by_email:
            matched = by_email[raw_email_key]
            method = "email"

        results.append(
            {"row": row, "matched_registrant": matched, "match_method": method},
        )
    return results


def sum_seconds_by_registrant(
    matches: list[dict],
) -> dict[UUID, int]:
    """Sum duration_seconds per matched STUDENT registrant across ALL their
    segments -- Zoom returns multiple rows on rejoin and does not sum them,
    so this does. Host-matched and unmatched rows contribute nothing to
    anyone's total (by construction: only 'registrant_id'/'email' matches,
    which are never host, reach here as a real ZoomRegistrant to key on)."""
    totals: dict[UUID, int] = defaultdict(int)
    for m in matches:
        matched = m["matched_registrant"]
        if matched is None or matched.role != ZoomRegistrantRole.STUDENT.value:
            continue
        seconds = int(m["row"].get("duration") or 0)
        totals[matched.id] += seconds
    return dict(totals)


async def ingest_report_for_meeting(
    zoom_meeting: ZoomMeeting,
    practice: Practice,
    session: AsyncSession,
    *,
    decide: bool = True,
) -> bool:
    """Pull both report variants, prefer the richer one, write every row to
    zoom_attendance_segments verbatim (the audit trail -- never filtered),
    run the ladder, sum minutes, and decide every still-CONFIRMED booking
    of this practice before setting report_ingested_at.

    Two kinds of decision, in this order:
      1. Via Zoom: every CONFIRMED booking a STUDENT registrant of this
         meeting points at, when that registrant has both a
         zoom_registrant_id and an entry token (registrant_entry_token, the
         `tk` the Meeting SDK enters with) -- including ones with zero
         matched segments, a genuine no-show decided as authoritatively as
         an attended one.
      2. Via the legacy proxy: every CONFIRMED booking still left -- the
         ones no registrant row points at, and (BE-72) the ones whose
         registrant lacks either field: Zoom could not attribute a segment
         to him, or he had no link to enter with, so his zero seconds back
         nothing.

    WHAT THIS DOCSTRING USED TO GET WRONG (BE-41). It said step 1 alone
    decided "every still-CONFIRMED STUDENT booking on this meeting". True
    for zero SEGMENTS, false for zero REGISTRANTS: the loop walks
    registrants, so a booking no registrant points at never entered it, and
    once report_ingested_at was set the poller never looked at the practice
    again -- the booking stayed CONFIRMED forever. The way in found then: a
    master blocked a student (masters/groups_service.py cancelled the
    booking without cancelling its registrant), unblocked him, he booked
    again, and create_registrant_for_booking reused the old registrant row,
    still pointing at the cancelled booking. BE-71 closed that way in:
    block_student now cancels the registrant as cancel_booking does, so the
    rebook gets a registrant of its own. Step 2 is the bound for any way a
    booking ends up without a registrant: nothing CONFIRMED
    outlives a successful ingest. It is not a wider matching ladder -- a
    booking with no registrant gets the same proxy the deadline fallback
    uses, never a Zoom no_show it cannot back.

    Returns True if the Zoom calls themselves succeeded (report_ingested_at
    is set), regardless of whether any/all bookings ended up attended or
    no_show -- a real, possibly-empty answer is success. Returns False on a
    Zoom API failure, including a report whose pagination could not be
    completed (zoom_client.get_participants_report), leaving
    report_ingested_at NULL for the next poll cycle (or, eventually, the
    deadline fallback) to handle. Never raises.

    Zoom answers 404 / code 3001 when the meeting has no past instance
    (nobody ever joined). That is a normal state of the product, not an
    outage, so it is logged calmly -- but still returns False: whether 3001
    can also mean "still running" or "report not ready yet" is unmeasured,
    and closing the practice on it could erase a real verdict.

    decide=False (BE-407): the report is stored -- segments and
    report_ingested_at -- and no booking is decided. For a practice that
    had a meeting of meet too (handed to Zoom after it was made): its
    bookings are decided by meet/attendance_service.py over both
    platforms, each by its own count (zoom_seconds_by_user below).
    """
    try:
        with_registrant_id = await get_participants_report(
            zoom_meeting_id=zoom_meeting.zoom_meeting_id, include_registrant_id=True,
        )
        without_registrant_id = await get_participants_report(
            zoom_meeting_id=zoom_meeting.zoom_meeting_id, include_registrant_id=False,
        )
    except ZoomAPIError as exc:
        if _is_no_past_instance(exc):
            logger.info(
                "zoom_report_no_past_instance",
                practice_id=str(practice.id),
            )
            return False
        logger.warning(
            "zoom_report_fetch_failed",
            practice_id=str(practice.id),
            status_code=exc.status_code,
            # The class, not str(exc): the message embeds Zoom's response
            # body, which can name a person (BE-190).
            error=type(exc).__name__,
        )
        return False

    def _populated(rows: list[dict]) -> int:
        return sum(1 for r in rows if r.get("registrant_id"))

    # Prefer whichever variant has more populated registrant_id values --
    # the parameter's real effect is unconfirmed (E21 research); use ONE
    # dataset, never both (using both would double-write every segment).
    rows = (
        with_registrant_id
        if _populated(with_registrant_id) >= _populated(without_registrant_id)
        else without_registrant_id
    )

    registrants = (
        await session.execute(
            select(ZoomRegistrant).where(
                ZoomRegistrant.zoom_meeting_id == zoom_meeting.id,
            )
        )
    ).scalars().all()

    matches = match_report_rows(rows, list(registrants))

    for m in matches:
        row = m["row"]
        matched = m["matched_registrant"]
        session.add(
            ZoomAttendanceSegment(
                zoom_meeting_id=zoom_meeting.id,
                matched_registrant_row_id=matched.id if matched else None,
                match_method=m["match_method"],
                zoom_registrant_id_raw=row.get("registrant_id") or None,
                join_time=_parse_report_datetime(row.get("join_time")),
                leave_time=_parse_report_datetime(row.get("leave_time")),
                duration_seconds=(
                    int(row["duration"]) if row.get("duration") is not None else None
                ),
                raw_row=row,
                source="report",
            )
        )

    if not decide:
        zoom_meeting.report_ingested_at = datetime.now(UTC)
        logger.info(
            "zoom_report_ingested_undecided",
            practice_id=str(practice.id),
            segments=len(matches),
        )
        return True

    seconds_by_registrant = sum_seconds_by_registrant(matches)
    threshold_seconds = attendance_threshold_seconds(practice.duration_minutes)

    outcomes: list[tuple[UUID, UUID, str]] = []
    without_link_booking_ids: list[UUID] = []
    for r in registrants:
        if r.role != ZoomRegistrantRole.STUDENT.value or r.booking_id is None:
            continue
        booking = (
            await session.execute(
                select(Booking).where(Booking.id == r.booking_id).with_for_update()
            )
        ).scalar_one_or_none()
        if booking is None or booking.status != BookingStatus.CONFIRMED.value:
            # Already decided (or cancelled) by something else -- never
            # overwritten here. FOR UPDATE (same discipline as
            # cancel_booking, bookings/service.py:372) closes the race: a
            # cancel committing between this read and our flush would
            # otherwise be silently reverted by the unconditional status
            # write below.
            continue

        # BE-72 (owner ruling): no Zoom verdict for a registrant Zoom could
        # not have seen. Without zoom_registrant_id the report cannot be
        # attributed to him; without an entry token (registrant_entry_token
        # -- the same predicate the practice screen enters by, Standalone
        # F4) he had nothing to enter with.
        # Either way zero seconds here is not evidence of absence, and a
        # zoom_report no_show would state something the report cannot back.
        # The booking stays CONFIRMED -- locked above, so nothing changes it
        # before our commit -- and step 2 decides it through the same proxy
        # as a booking no registrant points at (BE-41), with no new outcome.
        #
        # KNOWN CEILING -- a person who could not enter is recorded no_show.
        # Mechanics: such a person has no entry token, so PracticeLiveView
        #   never calls /join and joined_at stays NULL; the proxy then rests on the
        #   PRE check-in alone, and without one writes no_show (legacy_proxy).
        # Status: acknowledged by design.
        # Task: none -- the owner chose no new booking outcome for BE-72.
        # Thaw trigger: zoom_report_registrant_without_link_proxied appears
        #   in the stand's logs with a no_show among the bookings it names.
        # Fix: a separate booking outcome for "could not be judged" (not
        #   counted as attended or no_show), with every BookingStatus reader
        #   deciding how to show it.
        # Rejected: ATTENDED without any presence evidence -- the same
        #   "verdict nothing backs" this branch removes, from the other side.
        if not r.zoom_registrant_id or registrant_entry_token(r) is None:
            without_link_booking_ids.append(booking.id)
            continue

        # Raw-seconds comparison, no rounding of our own on top of Zoom's
        # own undocumented one (E21 research). minutes_present is a
        # DISPLAY value (floor division) -- the decision itself compares
        # total_seconds, not the rounded minutes.
        total_seconds = seconds_by_registrant.get(r.id, 0)
        attended = total_seconds >= threshold_seconds

        booking.minutes_present = total_seconds // 60
        booking.attendance_decided_via = "zoom_report"
        booking.status = (
            BookingStatus.ATTENDED.value if attended else BookingStatus.NO_SHOW.value
        )
        # BE-245: the outcome of the session, with its snapshots.
        await record_session_outcome(
            session, booking, practice,
            SessionOutcome.ATTENDED if attended else SessionOutcome.NO_SHOW,
        )
        outcomes.append((booking.user_id, booking.id, booking.status))

    if outcomes:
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

    # Step 2 -- the bound. BEFORE the timestamp: once report_ingested_at is
    # set the poller never selects this practice again. It decides both
    # kinds left CONFIRMED: bookings no registrant points at, and (BE-72)
    # bookings step 1 skipped for want of a link. Counted apart, so neither
    # log names the other kind: the skipped ones are locked by step 1 and
    # cannot leave CONFIRMED before this call.
    proxied = await _decide_remaining_via_proxy(practice, session)
    without_link = len(without_link_booking_ids)
    unregistered = proxied - without_link
    if without_link:
        logger.warning(
            "zoom_report_registrant_without_link_proxied",
            practice_id=str(practice.id),
            bookings_decided=without_link,
            booking_ids=[str(b) for b in without_link_booking_ids],
        )
    if unregistered:
        logger.info(
            "zoom_report_unregistered_bookings_decided",
            practice_id=str(practice.id),
            bookings_decided=unregistered,
        )

    zoom_meeting.report_ingested_at = datetime.now(UTC)
    logger.info(
        "zoom_report_ingested",
        practice_id=str(practice.id),
        segments=len(matches),
        bookings_decided=len(outcomes),
        unregistered_bookings_decided=unregistered,
        without_link_bookings_decided=without_link,
    )
    return True


async def zoom_seconds_by_user(
    zoom_meeting: ZoomMeeting,
    session: AsyncSession,
) -> dict[UUID, int]:
    """Seconds present per user by the STORED report of the meeting
    (ingest_report_for_meeting with decide=False), Zoom's own count: the
    segments of every STUDENT registrant summed (sum_seconds_by_registrant),
    and only of the registrants Zoom could see -- a zoom_registrant_id and
    an entry token (BE-72: without them zero seconds back nothing, so the
    person is absent from the answer, not 0)."""
    registrants = (
        (
            await session.execute(
                select(ZoomRegistrant).where(
                    ZoomRegistrant.zoom_meeting_id == zoom_meeting.id,
                    ZoomRegistrant.role == ZoomRegistrantRole.STUDENT.value,
                )
            )
        )
        .scalars()
        .all()
    )
    seen = {
        r.id: r.user_id
        for r in registrants
        if r.zoom_registrant_id and registrant_entry_token(r) is not None
    }
    totals: dict[UUID, int] = {user_id: 0 for user_id in seen.values()}
    segments = (
        await session.execute(
            select(
                ZoomAttendanceSegment.matched_registrant_row_id,
                ZoomAttendanceSegment.duration_seconds,
            ).where(ZoomAttendanceSegment.zoom_meeting_id == zoom_meeting.id)
        )
    ).all()
    for registrant_id, seconds in segments:
        user_id = seen.get(registrant_id)
        if user_id is not None:
            totals[user_id] += int(seconds or 0)
    return totals


# Zoom's "Meeting does not exist" on the report endpoint: the meeting never
# had a past instance (measured 2026-09-23: 404 / 3001 on a meeting where
# people were registered but nobody joined).
_ZOOM_NO_PAST_INSTANCE_CODE = 3001


def _is_no_past_instance(exc: ZoomAPIError) -> bool:
    """404 whose body carries code 3001. The body is parsed JSON or, when
    Zoom's answer was not JSON, plain text (zoom_client._safe_body) -- only
    a dict can carry the code."""
    body = exc.body
    return (
        exc.status_code == 404
        and isinstance(body, dict)
        and body.get("code") == _ZOOM_NO_PAST_INSTANCE_CODE
    )


async def apply_legacy_proxy_fallback(
    practice: Practice,
    session: AsyncSession,
) -> int:
    """THE BOUND: decide every remaining CONFIRMED booking on this practice
    via the legacy join_at/checkin proxy, tagged legacy_proxy -- for a
    Zoom-tracked practice whose report never successfully ingested within
    settings.zoom_attendance_decision_deadline_minutes. (The same decision,
    through _decide_remaining_via_proxy, also closes a SUCCESSFUL ingest,
    for bookings no registrant points at -- see ingest_report_for_meeting.)
    Closes the trap named in the E21 plan: an empty/failed report is
    indistinguishable at a glance from "not ready yet", so without this
    bound a booking could sit undecided indefinitely, silently blocking
    feedback eligibility and hours.

    Reuses bookings/service.py's resolve_bookings_via_legacy_proxy (the
    SAME logic _finalize_practice_core uses for non-Zoom-tracked practices)
    so there is exactly one place that knows how the proxy decides.
    Projects the diary outcome for these bookings, since they were deferred
    at practice-finalize time and never got one. Returns the number of
    bookings decided.
    """
    decided = await _decide_remaining_via_proxy(practice, session)
    if decided:
        logger.info(
            "zoom_attendance_deadline_fallback_applied",
            practice_id=str(practice.id),
            bookings_decided=decided,
        )
    return decided


async def _decide_remaining_via_proxy(
    practice: Practice,
    session: AsyncSession,
) -> int:
    """Decide every CONFIRMED booking of this practice via the legacy proxy
    and project their diary outcomes. Shared by the deadline fallback and
    the tail of a successful ingest; each caller logs its own reason.
    Returns the number of bookings decided.
    """
    from app.modules.bookings.service import resolve_bookings_via_legacy_proxy

    bookings = (
        await session.execute(
            select(Booking)
            .where(
                Booking.practice_id == practice.id,
                Booking.status == BookingStatus.CONFIRMED.value,
            )
            .with_for_update()
        )
    ).scalars().all()
    if not bookings:
        return 0

    outcomes = await resolve_bookings_via_legacy_proxy(
        list(bookings), practice.id, session,
    )

    if outcomes:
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
