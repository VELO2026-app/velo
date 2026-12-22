# =============================================================================
# VELO Backend -- entering a practice: one ladder for both platforms, and the
# entry into a meeting of meet (BE-400)
# =============================================================================
#
# THE LADDER (resolve_entry) answers how THIS person enters THIS practice
# now, with the same kinds for both platforms (ZoomEntryKind's values) and
# the platform beside them:
#   - cancelled -> CANCELLED, whatever the platform;
#   - a practice whose meeting is of meet:
#       the option `meet` off               -> UNAVAILABLE (gate В12);
#       its current meeting not created yet -> PENDING, FAILED for
#                                              create_failed (as Zoom's);
#       the owner                           -> HOST;
#       a live booking                      -> PERSONAL;
#       anybody else                        -> GUEST (inside the app: "book
#                                              first"; no guests on meet,
#                                              BE-410);
#   - any other practice -> Zoom's own ladder, resolve_zoom_entry, as it
#     stands -- its KNOWN CEILING (the option `zoom` off -> PENDING for a
#     practice without a meeting) included; the marker stays there, once.
#     A practice of meet handed to Zoom (BE-372, BE-407: its current row
#     fell_back, moved or transferred) is one of them: platform zoom, and
#     `fallback` true for fell_back and moved (meeting_fallback, FE-448) --
#     the client in a meeting of meet that closes asks the ladder again and
#     reads "the session went on in Zoom" from these two.
#
# THE ENTRY (enter_meet) -- POST /practices/{id}/meet/entry: a new entry of
# meet on every press and every reconnect, nothing stored (owner decision
# 8); meet's answer goes to the frontend whole, velo holds no literal of it.
# Before it does, the host of service_url is checked against the calls
# domain (decision 9). Order:
#   1. the ladder: HOST or PERSONAL on meet, else 409 entry_not_joinable;
#   2. POST entries to the current meeting, no lock held;
#   3. 404 -> the meeting is gone from meet (compromise Р13): made again
#      under the next generation, once per request, and entered (decision
#      11); a second 404 -> unavailable;
#   4. meet's refusals by their code -- 409 meet_closed, meet_too_early,
#      meet_full with meet's facts beside; role_mismatch, 401, 422 and
#      anything else not of the contract -> logged, 503 meeting_unavailable;
#      503 or no answer -> 503 meeting_unavailable;
#   5. the answer's form and service_url's host -> else logged with both
#      values, 503 meeting_unavailable.
# GET /v1/meetings/{id} is never called (decision 10): a refusal of the
# meet call ('409') is answered by the frontend asking this route again.
# =============================================================================

from dataclasses import dataclass
from typing import Any
from urllib.parse import urlsplit
from uuid import UUID, uuid4

import structlog
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.database import get_session_factory
from app.core.exceptions import ConflictError, TooManyRequestsError, VeloError
from app.core.ratelimit import count_in_window
from app.core.redis import get_redis
from app.modules.bookings.models import Booking, BookingStatus
from app.modules.meet import client as meet
from app.modules.meet.lifecycle_poller import (
    CreationPlan,
    plan_creation,
    record_creation,
    send_creation,
)
from app.modules.meet.models import (
    FALLBACK_STATUSES,
    HANDED_TO_ZOOM,
    MeetMeeting,
    MeetMeetingStatus,
)
from app.modules.meet.service import current_meeting, new_meeting_row
from app.modules.practices.models import Practice, PracticeStatus
from app.modules.users.helpers import display_name
from app.modules.users.models import User
from app.modules.zoom.service import ZoomEntryKind, resolve_zoom_entry

logger = structlog.get_logger()

# A booking attendance will judge -- Zoom's ladder's own set
# (zoom/service.py _LIVE_BOOKING_STATUSES): a PENDING booking may still
# become CONFIRMED, and its person is a participant, not a guest.
_LIVE_BOOKING_STATUSES = (
    BookingStatus.PENDING.value,
    BookingStatus.CONFIRMED.value,
    BookingStatus.ATTENDED.value,
)

# The fields of an entry the frontend needs (contract §4), each a string but
# stun_urls, a list of strings.
_ENTRY_STRINGS = (
    "token",
    "expires_at",
    "room",
    "service_url",
    "xmpp_domain",
    "muc_domain",
)

# meet's refusals of an entry that reach the frontend with their code.
_REFUSALS_SHOWN = {
    "closed": "meet_closed",
    "too_early": "meet_too_early",
    "full": "meet_full",
}


@dataclass(frozen=True)
class EntryResolution:
    """The kind, the platform (None: the practice has no meeting), and for
    an entering kind on meet the current meeting it enters."""

    kind: ZoomEntryKind
    platform: str | None
    meeting: MeetMeeting | None = None
    fallback: bool = False


async def resolve_entry(
    practice: Practice,
    user: User | None,
    session: AsyncSession,
) -> EntryResolution:
    """The ladder (module header). Draft and deleted practices are the
    callers' to refuse (is_publicly_resolvable), as for Zoom's."""
    row = await current_meeting(practice.id, session)
    if row is None or row.status in HANDED_TO_ZOOM:
        zoom = await resolve_zoom_entry(practice, user, session)
        from app.modules.practices.meeting_platform import meeting_platform

        return EntryResolution(
            kind=zoom.kind,
            platform=await meeting_platform(practice.id, session),
            fallback=row is not None and row.status in FALLBACK_STATUSES,
        )
    if practice.status == PracticeStatus.CANCELLED.value:
        return EntryResolution(kind=ZoomEntryKind.CANCELLED, platform="meet")
    if not settings.option_meet:
        return EntryResolution(kind=ZoomEntryKind.UNAVAILABLE, platform="meet")
    if row.status != MeetMeetingStatus.ACTIVE.value:
        kind = (
            ZoomEntryKind.FAILED
            if row.status == MeetMeetingStatus.CREATE_FAILED.value
            else ZoomEntryKind.PENDING
        )
        return EntryResolution(kind=kind, platform="meet")
    if user is not None and practice.master_id == user.id:
        return EntryResolution(kind=ZoomEntryKind.HOST, platform="meet", meeting=row)
    if user is not None:
        booked = (
            await session.execute(
                select(Booking.id)
                .where(
                    Booking.practice_id == practice.id,
                    Booking.user_id == user.id,
                    Booking.status.in_(_LIVE_BOOKING_STATUSES),
                )
                .limit(1)
            )
        ).first()
        if booked is not None:
            return EntryResolution(
                kind=ZoomEntryKind.PERSONAL, platform="meet", meeting=row
            )
    return EntryResolution(kind=ZoomEntryKind.GUEST, platform="meet")


async def check_entry_rate_limit(user: User) -> None:
    """Per-person fixed window (gate Р-ж), as sdk-join's: every call
    reaches meet. Redis errors propagate: the limit fails closed."""
    count = await count_in_window(
        get_redis(),
        f"meet_entry_rate:{user.id}",
        settings.meet_entry_rate_limit_window_seconds,
    )
    if count > settings.meet_entry_rate_limit_max_requests:
        raise TooManyRequestsError("Too many entry requests. Please try again later.")


def _unavailable() -> VeloError:
    return VeloError(
        "The meeting is temporarily unavailable",
        code="meeting_unavailable",
        status_code=503,
    )


def checked_entry(entry: dict[str, Any], practice_id: object) -> dict[str, Any]:
    """meet's entry if it is of the contract's form and its service_url is
    on the instance's calls domain; else logged and 503. Returned whole."""
    missing = [
        name
        for name in _ENTRY_STRINGS
        if not isinstance(entry.get(name), str) or not entry.get(name)
    ]
    stun = entry.get("stun_urls")
    if not isinstance(stun, list) or not all(isinstance(u, str) for u in stun):
        missing.append("stun_urls")
    if missing:
        logger.error(
            "meet_entry_not_of_form", practice_id=str(practice_id), fields=missing
        )
        raise _unavailable()
    url = entry["service_url"]
    try:
        parts = urlsplit(url)
        host = parts.hostname
        port = parts.port
    except ValueError:
        host, port, parts = None, None, None
    expected = settings.meet_calls_domain
    if (
        parts is None
        or parts.scheme != "https"
        or host != expected
        or port is not None
        or parts.username is not None
        or parts.password is not None
        or parts.netloc != expected
    ):
        logger.error(
            "meet_entry_host_mismatch",
            practice_id=str(practice_id),
            service_url_host=parts.netloc if parts is not None else None,
            calls_domain=expected,
        )
        raise _unavailable()
    return entry


def _refusal_to_error(exc: meet.MeetRefusalError, practice_id: object) -> VeloError:
    code = _REFUSALS_SHOWN.get(exc.code) if exc.status == 409 else None
    if code is not None:
        facts = {
            k: v
            for k, v in exc.facts.items()
            if k in ("closed_at", "closed_by", "opens_at", "max_participants")
        }
        return VeloError(
            "meet refused the entry", code=code, status_code=409, extra=facts
        )
    logger.error(
        "meet_entry_refused",
        practice_id=str(practice_id),
        status=exc.status,
        code=exc.code,
    )
    return _unavailable()


async def _display_name(
    practice: Practice, user: User, role: str, session: AsyncSession
) -> str:
    if role == "host":
        from app.modules.masters.service import get_master_display_name

        return await get_master_display_name(practice.master_id, session)
    return display_name(user.first_name, user.last_name)


async def begin_recreation(
    session: AsyncSession,
    practice_id: object,
    gone: MeetMeeting,
) -> CreationPlan | MeetMeeting | None:
    """The first transaction of a re-creation, in `session` (the caller
    commits): under the current row's lock, the gone row replaced by the
    next generation and its plan; or the row another entry made meanwhile,
    already holding meet's id; or None (nothing to create: the practice
    cancelled, or the row not waiting)."""
    row = await current_meeting(gone.practice_id, session, lock=True)
    if row is None:
        return None
    # current_meeting(lock=True) never returns a replaced row: whoever
    # made the next generation meanwhile, it is that one here.
    if row.id == gone.id and row.meet_meeting_id == gone.meet_meeting_id:
        row.status = MeetMeetingStatus.REPLACED.value
        row.last_sync_error = "not_found on entry"
        row = new_meeting_row(gone.practice_id, gone.generation + 1)
        session.add(row)
        await session.flush()
        logger.warning(
            "meet_meeting_recreated",
            practice_id=str(practice_id),
            generation=row.generation,
        )
    elif row.meet_meeting_id is not None:
        # Made again by another entry meanwhile.
        return row if not row.close_pending else None
    if row.status not in (
        MeetMeetingStatus.PENDING_CREATION.value,
        MeetMeetingStatus.CREATE_FAILED.value,
    ):
        return None
    plan = await plan_creation(session, row)
    return plan if isinstance(plan, CreationPlan) else None


async def finish_recreation(plan: CreationPlan) -> MeetMeeting | None:
    """The call and its record, after begin_recreation's commit: the row
    holding meet's id, or None."""
    outcome = await send_creation(plan)
    async with get_session_factory()() as session:
        created = await record_creation(session, plan, outcome)
        await session.commit()
    if created is None or created.close_pending:
        return None
    return created


async def _recreate(practice_id: object, gone: MeetMeeting) -> MeetMeeting | None:
    """The practice's meeting gone from meet: the next generation, created
    now. Returns the current row holding meet's id, or None (the practice
    cancelled meanwhile, or meet did not create it)."""
    async with get_session_factory()() as session:
        begun = await begin_recreation(session, practice_id, gone)
        await session.commit()
    if isinstance(begun, CreationPlan):
        return await finish_recreation(begun)
    return begun


async def enter_meet(
    practice: Practice, user: User, session: AsyncSession
) -> dict[str, Any]:
    """An entry of meet for this person into this practice (module header).
    `session` is a reader: the ladder only; every write is in a short
    transaction of its own, and no lock is held across a call to meet."""
    resolution = await resolve_entry(practice, user, session)
    if (
        resolution.platform != "meet"
        or resolution.kind not in (ZoomEntryKind.HOST, ZoomEntryKind.PERSONAL)
        or resolution.meeting is None
    ):
        raise ConflictError(
            f"No meet entry for this user right now ({resolution.kind.value})",
            code="entry_not_joinable",
        )
    role = "host" if resolution.kind == ZoomEntryKind.HOST else "participant"
    name = await _display_name(practice, user, role, session)
    return await _enter(
        practice, resolution.meeting, participant_id=str(user.id), role=role, name=name
    )


async def _enter(
    practice: Practice,
    meeting: MeetMeeting,
    *,
    participant_id: str,
    role: str,
    name: str,
) -> dict[str, Any]:
    """Steps 2-5 of the module header, for a person or a guest."""
    for attempt in (1, 2):
        try:
            entry = await meet.create_entry(
                meeting.meet_meeting_id,
                participant_id=participant_id,
                role=role,
                display_name=name,
            )
        except meet.MeetUnavailableError:
            raise _unavailable() from None
        except meet.MeetRefusalError as exc:
            if exc.status == 404 and exc.code == "not_found" and attempt == 1:
                recreated = await _recreate(practice.id, meeting)
                if recreated is None:
                    raise _unavailable() from None
                meeting = recreated
                continue
            raise _refusal_to_error(exc, practice.id) from None
        return checked_entry(entry, practice.id)
    raise _unavailable()


# ---------------------------------------------------------------------------
# A guest of meet (BE-410)
# ---------------------------------------------------------------------------
#
# The same circle of practices as Zoom's guests (owner): a company event, or
# a free practice open to everyone (zoom/service.py lets_guests_in), while
# it still takes guests (scheduled or live, guest_naming_open). Into the
# CURRENT meeting of meet, made: as `participant`, never `host`, under the
# name the guest typed (required -- no generated names: zoom_guest_names
# belong to a meeting of Zoom). The participant_id is opaque and the
# guest's own, guest:<uuid4>: issued at the first entry and sent back by the
# guest on every reconnect, so one guest is one person to meet -- one place
# (contract §4: places by participant_id), not one per reconnect. A guest
# is in no booking, so attendance never counts him
# (attendance_service.py: by the user's id). Nothing is stored in velo.

GUEST_ID_PREFIX = "guest:"


def guest_participant_id(given: str | None) -> str:
    """The guest's participant_id: the one he sent, when it is of the form
    guest:<uuid4>; else a new one -- a value of another form is not his
    to choose (it could be a person's id, and take his place in meet)."""
    if given is not None and given.startswith(GUEST_ID_PREFIX):
        try:
            value = UUID(given[len(GUEST_ID_PREFIX) :])
        except ValueError:
            value = None
        if (
            value is not None
            and value.version == 4
            and given == f"{GUEST_ID_PREFIX}{value}"
        ):
            return given
    return f"{GUEST_ID_PREFIX}{uuid4()}"


def _guest_refused(reason: str) -> ConflictError:
    return ConflictError(
        f"No guest entry for this practice now ({reason})",
        code="guest_entry_unavailable",
    )


async def enter_meet_as_guest(
    practice: Practice,
    *,
    typed_name: str | None,
    guest_id: str | None,
    session: AsyncSession,
) -> tuple[dict[str, Any], str]:
    """meet's entry for a guest, and the guest's participant_id (block
    header). `session` is a reader. Raises 422 guest_name_required, 409
    guest_entry_unavailable (not a guests' practice, over, not on meet, its
    meeting not made yet), and enter_meet's refusals of meet."""
    from app.modules.zoom.service import (
        guest_naming_open,
        lets_guests_in,
        normalize_typed_guest_name,
    )

    name = normalize_typed_guest_name(typed_name)
    if name is None:
        raise VeloError(
            "The guest's name is required",
            code="guest_name_required",
            status_code=422,
        )
    if practice.status == PracticeStatus.CANCELLED.value or not guest_naming_open(
        practice
    ):
        raise _guest_refused("over")
    if not await lets_guests_in(practice, session):
        raise _guest_refused("closed")
    row = await current_meeting(practice.id, session)
    if row is None or row.status in HANDED_TO_ZOOM:
        raise _guest_refused("not_on_meet")
    if row.status != MeetMeetingStatus.ACTIVE.value or row.close_pending:
        raise _guest_refused("not_ready")
    participant_id = guest_participant_id(guest_id)
    entry = await _enter(
        practice, row, participant_id=participant_id, role="participant", name=name
    )
    return entry, participant_id
