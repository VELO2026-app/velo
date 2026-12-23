# =============================================================================
# VELO Backend -- Zoom Meeting + Registrant Lifecycle (E21 steps D + E)
# =============================================================================
#
# Best-effort glue between the practice/booking lifecycle
# (practices/service.py, practices/cancel_service.py, bookings/service.py)
# and the Zoom API (zoom_client.py). Every function here NEVER RAISES -- a
# Zoom failure is caught, logged, and recorded on the relevant row so it
# stays visible and retryable (create failures) or is simply logged
# (reschedule/delete/cancel failures, which don't block anything downstream
# in this step). This is the whole point: publish/reschedule/cancel/book
# must never be blocked by a third party (E21 plan sec 2/3, confirmed as
# the intended reading in PROMPT №519, restated explicitly for booking in
# PROMPT №520: "do not soften it into 'usually'").
#
# HOST EXCLUSION (step E): ensure_host_registrant registers the practice's
# master through the SAME Zoom flow as a student, role='host', no
# booking_id. This is the ENTIRE mechanism -- Zoom exposes no host flag on
# any surface (E21 research, round 2), so ours is the only fact that
# exists. Called after every successful meeting creation, idempotent (a
# no-op if a host row already exists), so it fires exactly once per meeting
# regardless of whether that meeting was created on the first attempt or a
# later retry.
#
# NO EMAIL ON MOST VELO USERS (real gap, not hidden): the account's
# address is OPTIONAL -- users.email, set only once the person confirms
# one (BE-265) -- so most users likely have none. Zoom's registrant
# API requires email. _registration_email_for falls back to a
# structurally-valid, deliberately-unusable placeholder
# (RFC 2606 .invalid TLD) when the user has no real one. KNOWN CONSEQUENCE:
# the future matching ladder's email-fallback step will not work for any
# VELO user who joins Zoom without going through our personal link (i.e.
# by authenticating with their own real Zoom account under their real
# email) -- that email will never match our placeholder. This narrows the
# ladder's real fallback value toward registrant_id only, which the owner
# should know before sizing the unmatched bucket, not discover after.
#
# SESSION RULES: no session.commit() here (P-01, same convention as every
# other service module) -- callers manage the transaction. Every function
# below add/mutates ORM objects on the session passed in; the caller's
# existing commit picks them up.
# =============================================================================

import base64
import binascii
import enum
import random
from dataclasses import dataclass
from datetime import UTC
from urllib.parse import parse_qs, urlsplit
from uuid import UUID, uuid4

import structlog
from sqlalchemy import func, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.database import get_session_factory
from app.modules.bookings.models import Booking, BookingStatus
from app.modules.finance.events import company_event_clause, company_of_event
from app.modules.practices.models import AudienceKind, Practice, PracticeStatus
from app.modules.users.models import User
from app.modules.zoom.guest_names import generate as generate_guest_name
from app.modules.zoom.models import (
    ZoomAttendanceSegment,
    ZoomGuestName,
    ZoomMeeting,
    ZoomMeetingStatus,
    ZoomRegistrant,
    ZoomRegistrantRole,
    ZoomRegistrantStatus,
)
from app.modules.zoom.zoom_client import (
    ZoomAPIError,
    create_meeting,
    create_registrant,
    get_meeting_recordings,
    list_registrants,
    patch_meeting,
)

logger = structlog.get_logger()


def _registration_email_for(user: User) -> str:
    """The exact email we will send Zoom for this user -- see module
    docstring for why a placeholder is sometimes unavoidable. Frozen into
    ZoomRegistrant.registration_email at the call site, not re-derived
    later."""
    if user.email:
        return user.email
    return f"user-{user.id}@users.velo.invalid"


# ---------------------------------------------------------------------------
# BE-72: "this registrant will not get a link"
# ---------------------------------------------------------------------------
#
# ONE predicate, read by every surface that tells a person whether a link is
# coming: the entry resolver (resolve_zoom_entry, UNAVAILABLE), the booking
# lists (bookings/service.py, zoom_registrant_link_unavailable) and the
# transition log below. Three copies of the condition would drift apart on
# the first edit; this is why there is one.
#
# Nothing retries a registered row: the retry poller claims only pending and
# create_failed rows, and the only other writer of join_url is the reschedule
# re-fetch (sync_meeting_reschedule), which a practice may never have. So a
# registered row without a link stays that way, and so does a create_failed
# row at the cap (owner ruling, BE-72: five attempts, no more -- a link that
# has not arrived by then arrives too late to matter).
#
# "No link" means NO ENTRY TOKEN (Standalone F4). Nobody follows join_url
# any more: the Meeting SDK enters a registered meeting with the registrant's
# token, the `tk` query parameter of that URL (registrant_entry_token below).
# A join_url without a usable tk -- NULL, empty, no tk, an empty or repeated
# tk -- opens nothing, so it is no link. The constant below keeps its name:
# it is a value in the zoom_registrant_link_unavailable log line, and the
# row it names is still "registered, nothing to enter with".

LINK_UNAVAILABLE_RETRY_CAP = "retry_cap"
LINK_UNAVAILABLE_REGISTERED_WITHOUT_JOIN_URL = "registered_without_join_url"


def entry_token_from_join_url(join_url: str | None) -> str | None:
    """The registrant token (`tk`) carried by a registrant join_url, or None.

    Zoom documents the registrant URL as https://.../w/<id>?tk=<token>; the
    Meeting SDK's join() takes that token as `tk`. None for no URL, no `tk`,
    an empty `tk`, and a `tk` given more than once -- two tokens in one URL
    is not a shape Zoom documents, and guessing which one is the person's
    would be a guess about identity.
    """
    if not join_url:
        return None
    values = parse_qs(urlsplit(join_url).query, keep_blank_values=True).get("tk")
    if not values or len(values) != 1:
        return None
    token = values[0].strip()
    return token or None


def registrant_entry_token(row: ZoomRegistrant) -> str | None:
    """This registrant's SDK entry token, or None when it has none.

    THE ONE predicate for "this person has something to enter with": the
    entry resolver (resolve_zoom_entry, PERSONAL), the booking lists
    (bookings/service.py, zoom_registrant_ready) and the attendance verdict
    (attendance_service, BE-72 branch) all ask this and only this, so a list
    row, the practice screen and the verdict cannot disagree about the same
    registrant.
    """
    return entry_token_from_join_url(row.join_url)


def link_unavailable_reason(row: ZoomRegistrant) -> str | None:
    """Why this registrant will not get an entry token, or None if it has
    one or one may still come.

    None for: a row with a token; a pending row (the meeting is not active
    yet, or the first attempt is queued); a create_failed row still under
    settings.zoom_registrant_create_max_retries (the poller will try again);
    a cancelled row (nobody is waiting for its token).
    """
    if registrant_entry_token(row) is not None:
        return None
    if row.status == ZoomRegistrantStatus.REGISTERED.value:
        return LINK_UNAVAILABLE_REGISTERED_WITHOUT_JOIN_URL
    if (
        row.status == ZoomRegistrantStatus.CREATE_FAILED.value
        and row.retry_count >= settings.zoom_registrant_create_max_retries
    ):
        return LINK_UNAVAILABLE_RETRY_CAP
    return None


def log_if_link_unavailable(row: ZoomRegistrant) -> None:
    """Emit zoom_registrant_link_unavailable when `row` has just been left
    without a link -- the countable record of every such registrant.

    Called by the writers of a registrant's creation outcome, right after
    they write it (create_registrant_for_booking, ensure_host_registrant,
    retry_poller._retry_registrant_one), and never by a reader: the resolver
    runs on every screen view, so an event there would count views, not
    registrants. Each writer reaches a row's terminal state once -- a
    registered row is never rewritten by them, and a row at the cap is no
    longer claimed by the poller -- so the event fires once per registrant.

    The two booking/publish-time writers run inside their caller's
    transaction and log before it commits (P-01: no commit here). If that
    transaction rolls back, the event names a row that never landed; the
    poller logs after its own commit and has no such gap.
    """
    reason = link_unavailable_reason(row)
    if reason is None:
        return
    logger.warning(
        "zoom_registrant_link_unavailable",
        registrant_id=str(row.id),
        zoom_meeting_id=str(row.zoom_meeting_id),
        booking_id=str(row.booking_id) if row.booking_id else None,
        role=row.role,
        reason=reason,
        retry_count=row.retry_count,
    )


async def create_meeting_for_practice(
    practice: Practice,
    session: AsyncSession,
) -> ZoomMeeting:
    """Create the Zoom meeting for a practice being published.

    Always returns a ZoomMeeting row (added to `session`, not committed) --
    status=active on success, status=create_failed + last_sync_error on any
    failure. Never raises: the caller (update_practice's publish branch)
    must succeed regardless of Zoom's outcome.

    PROMPT №530: row creation happens UNCONDITIONALLY, stub mode included --
    do not gate this on settings.is_zoom_stub. Stub mode's entire purpose
    (zoom_client.py module docstring) is to exercise this exact control flow
    (meeting/registrant creation, reschedule, retry, report ingestion) with
    deterministic fake data instead of a real Zoom sandbox; skipping row
    creation here would silently strip that coverage from the whole E21 test
    suite. The actual regression this prompt fixes -- a stub "meeting" being
    treated as trackable for the ATTENDANCE-DECISION deferral, which no
    stub report can ever resolve -- is fixed at that decision, in
    _finalize_practice_core (bookings/service.py), not here.
    """
    row = ZoomMeeting(practice_id=practice.id)
    session.add(row)

    try:
        response = await create_meeting(
            topic=practice.title,
            start_time_iso=practice.scheduled_at.astimezone(UTC).isoformat(),
            duration_minutes=practice.duration_minutes,
            timezone=practice.timezone,
        )
        row.zoom_meeting_id = str(response.get("id"))
        row.zoom_meeting_uuid = response.get("uuid")
        row.host_zoom_user_id = response.get("host_id")
        row.status = ZoomMeetingStatus.ACTIVE.value
        logger.info(
            "zoom_meeting_created",
            practice_id=str(practice.id),
            zoom_meeting_id=row.zoom_meeting_id,
        )
        await ensure_host_registrant(row, practice, session)
        # T24-38 (PROMPT №642): best-effort, same call-site shape as the host
        # registrant above -- see ensure_shared_registrant's own docstring.
        await ensure_shared_registrant(row, session)
    except ZoomAPIError as exc:
        row.status = ZoomMeetingStatus.CREATE_FAILED.value
        row.last_sync_error = (
            f"create_meeting failed: status={exc.status_code} body={exc.body}"
        )
        logger.warning(
            "zoom_meeting_create_failed",
            practice_id=str(practice.id),
            status_code=exc.status_code,
        )
    except Exception:
        # PROMPT №525: ensure_host_registrant is now self-contained (its own
        # savepoint absorbs a database-level conflict, see that function),
        # but the module docstring's "NEVER RAISES" is a blanket contract --
        # anything else unforeseen here must not escape either, or publish
        # (or series generation, which calls this per child) can still be
        # aborted by our own code the same way the incident showed it could.
        row.status = ZoomMeetingStatus.CREATE_FAILED.value
        row.last_sync_error = "create_meeting_for_practice: unexpected error"
        logger.exception(
            "zoom_meeting_create_unexpected_error",
            practice_id=str(practice.id),
        )

    return row


async def ensure_host_registrant(
    zoom_meeting: ZoomMeeting,
    practice: Practice,
    session: AsyncSession,
) -> None:
    """Create the practice's master as a role='host' registrant, exactly
    once per meeting.

    Idempotent by design (checks for an existing, non-cancelled host row
    first) so it is safe to call from BOTH the initial successful creation
    (create_meeting_for_practice above) AND a later successful retry
    (retry_poller._attempt_create) without ever double-registering the
    master. See module docstring -- this is the entire host-exclusion
    mechanism.

    PROMPT №525: the existence check above is TOCTOU-safe only up to the
    point of the actual insert -- a concurrent caller (or, as the incident
    that prompted this, a caller that seeded a conflicting row directly)
    can still lose a genuine race to
    uq_zoom_registrant_meeting_user_active. The insert itself runs inside
    session.begin_nested() (a SAVEPOINT) specifically so that a
    unique-violation there can be rolled back to the savepoint and
    swallowed, instead of leaving the CALLER's own transaction unusable
    (PendingRollbackError) -- a plain try/except around the flush is not
    enough by itself: catching the Python exception does not undo the
    database-level abort without something to roll back TO. Best-effort:
    never raises, for exactly this reason ("Zoom never blocks" has to hold
    for our own database, not only Zoom's API).
    """
    existing = (
        await session.execute(
            select(ZoomRegistrant.id).where(
                ZoomRegistrant.zoom_meeting_id == zoom_meeting.id,
                ZoomRegistrant.role == ZoomRegistrantRole.HOST.value,
                ZoomRegistrant.status != ZoomRegistrantStatus.CANCELLED.value,
            ).limit(1)
        )
    ).first()
    if existing is not None:
        return

    master_user = await session.get(User, practice.master_id)
    if master_user is None:
        logger.warning(
            "zoom_host_registrant_skipped_no_master",
            practice_id=str(practice.id),
        )
        return

    email = _registration_email_for(master_user)

    try:
        async with session.begin_nested():
            row = ZoomRegistrant(
                zoom_meeting_id=zoom_meeting.id,
                user_id=master_user.id,
                booking_id=None,
                role=ZoomRegistrantRole.HOST.value,
                registration_email=email,
                status=ZoomRegistrantStatus.PENDING.value,
            )
            session.add(row)
            await session.flush()
    except IntegrityError:
        # Lost the race for this (meeting, user) slot -- someone else (a
        # concurrent call, or a pre-existing non-host row for the same
        # user) already holds it. Nothing left for THIS call to do; the
        # savepoint rollback is what keeps the caller's own transaction
        # alive past this point.
        logger.info(
            "zoom_host_registrant_race_lost", practice_id=str(practice.id),
        )
        return

    try:
        response = await create_registrant(
            zoom_meeting_id=zoom_meeting.zoom_meeting_id,
            email=email,
            **_names_kwargs(master_user, ZoomRegistrantRole.HOST.value),
        )
        row.zoom_registrant_id = response.get("registrant_id") or response.get("id")
        row.join_url = response.get("join_url")
        row.status = ZoomRegistrantStatus.REGISTERED.value
        logger.info(
            "zoom_host_registrant_created",
            practice_id=str(practice.id),
            zoom_registrant_id=row.zoom_registrant_id,
        )
    except ZoomAPIError as exc:
        row.status = ZoomRegistrantStatus.CREATE_FAILED.value
        row.last_sync_error = (
            f"host registrant create failed: "
            f"status={exc.status_code} body={exc.body}"
        )
        logger.warning(
            "zoom_host_registrant_create_failed",
            practice_id=str(practice.id),
            status_code=exc.status_code,
        )
    except Exception:
        row.status = ZoomRegistrantStatus.CREATE_FAILED.value
        row.last_sync_error = "host registrant create failed: unexpected error"
        logger.exception(
            "zoom_host_registrant_unexpected_error",
            practice_id=str(practice.id),
        )

    log_if_link_unavailable(row)


async def queue_registrants_for_handover(
    zoom_meeting: ZoomMeeting,
    practice: Practice,
    session: AsyncSession,
) -> int:
    """A session handed to Zoom from meet (BE-372, BE-407): every person
    who must enter it gets a registrant row, PENDING -- the master as the
    host, every live booking (pending, confirmed) as a student. No HTTP
    here, the caller's transaction holds the practice's lock: the retry
    poller's registrant phase registers them with Zoom after the commit
    (retry_poller.py, the row's role says which names; the poller is woken
    by the caller, core/wakeup.py). A person who already has a live row of
    this meeting (a practice born on Zoom and moved to meet and back --
    its bookings kept their rows) gets none. Returns the rows queued."""
    holders = set(
        (
            await session.execute(
                select(ZoomRegistrant.user_id).where(
                    ZoomRegistrant.zoom_meeting_id == zoom_meeting.id,
                    ZoomRegistrant.status != ZoomRegistrantStatus.CANCELLED.value,
                )
            )
        ).scalars()
    )
    queued = 0
    master = await session.get(User, practice.master_id)
    if master is not None and master.id not in holders:
        session.add(
            ZoomRegistrant(
                zoom_meeting_id=zoom_meeting.id,
                user_id=master.id,
                booking_id=None,
                role=ZoomRegistrantRole.HOST.value,
                registration_email=_registration_email_for(master),
                status=ZoomRegistrantStatus.PENDING.value,
            )
        )
        holders.add(master.id)
        queued += 1
    bookings = (
        await session.execute(
            select(Booking, User)
            .join(User, User.id == Booking.user_id)
            .where(
                Booking.practice_id == practice.id,
                Booking.status.in_(
                    [BookingStatus.PENDING.value, BookingStatus.CONFIRMED.value]
                ),
            )
            .order_by(Booking.created_at.asc())
        )
    ).all()
    for booking, user in bookings:
        if user.id in holders:
            continue
        session.add(
            ZoomRegistrant(
                zoom_meeting_id=zoom_meeting.id,
                user_id=user.id,
                booking_id=booking.id,
                role=ZoomRegistrantRole.STUDENT.value,
                registration_email=_registration_email_for(user),
                status=ZoomRegistrantStatus.PENDING.value,
            )
        )
        holders.add(user.id)
        queued += 1
    await session.flush()
    logger.info(
        "zoom_registrants_queued_for_handover",
        practice_id=str(practice.id),
        queued=queued,
    )
    return queued


def _shared_registration_email_for(zoom_meeting: ZoomMeeting) -> str:
    """The exact email sent to Zoom for the shared (no-human) registrant --
    deterministic per meeting, same shape as _registration_email_for's own
    .invalid placeholder but a DIFFERENT subdomain (@meetings., not
    @users.), on purpose: this address must never accidentally satisfy
    attendance_service.PLACEHOLDER_EMAIL_SUFFIX or any other check written
    against a per-USER placeholder, because this one represents no user at
    all. Deterministic (keyed on zoom_meeting.id, not a random token) so a
    retried mint sends Zoom the SAME email every time -- required for the
    idempotency this function leans on (see its own docstring)."""
    return f"shared-{zoom_meeting.id}@meetings.velo.invalid"


async def ensure_shared_registrant(
    zoom_meeting: ZoomMeeting,
    session: AsyncSession,
) -> None:
    """T24-38 (PROMPT №642): mint the ONE shared, registration-free
    registrant for this meeting, idempotently.

    Writes directly onto ZoomMeeting.shared_registrant_id / shared_join_url
    -- deliberately NOT a ZoomRegistrant row (see those two columns'
    docstring in models.py for the correctness reason: it keeps a guest
    joining through this link structurally unmatchable by the attendance
    ladder, which never queries ZoomMeeting for a "registrant").

    Idempotent by a plain column check (BOTH shared_registrant_id AND
    shared_join_url already set -> no-op) rather than the savepoint/
    IntegrityError dance ensure_host_registrant needs -- there is no unique
    index to race here (this is an UPDATE of one already-identified row,
    not an INSERT contending for a slot).

    PROMPT №645 (audit-found CRITICAL, fixed): the guard checks BOTH
    fields, not just shared_registrant_id, because Zoom's create-registrant
    response can carry a registrant_id with NO join_url --
    ZoomRegistrant.join_url's own docstring (models.py) already documents
    this as REAL, not hypothetical, for the twin per-user registrant path.
    A guard keyed on shared_registrant_id alone would set that field, see
    it truthy on every future call, and permanently skip ever filling in
    the still-missing join_url -- exactly the bug this replaced. A re-call
    that reaches this function again is safe to retry unconditionally: the
    email this function sends Zoom is DETERMINISTIC per meeting
    (_shared_registration_email_for), so even two concurrent callers, or a
    genuine retry after a partial success, land on the SAME Zoom registrant
    (recon, PROMPT №641: Zoom is idempotent on a duplicate registrant email
    -- same email returns the same registrant_id/join_url, no error, no
    duplicate) -- harmless by construction on BOTH sides, ours and Zoom's,
    not merely unlikely.

    Best-effort, same posture as ensure_host_registrant: never raises. No
    retry-poller coverage exists for a failure here (that poller only
    claims ZoomRegistrant rows, which this deliberately is not) -- see the
    PROMPT №642 DONE report for the known, accepted gap this leaves. NOTE
    left for a future reader, not new scope for this prompt: under today's
    call graph (create_meeting_for_practice + attempt_zoom_meeting_create,
    both fire at most once per ZoomMeeting -- neither is reachable once
    status is ACTIVE) this guard fix does not by itself add a NEW recovery
    trigger; it fixes the guard's own logic so that IF this function is
    ever called again for the same meeting (a future manual re-mint action,
    say), it behaves correctly instead of silently locking in a partial
    failure.
    """
    if zoom_meeting.shared_registrant_id and zoom_meeting.shared_join_url:
        return

    email = _shared_registration_email_for(zoom_meeting)

    try:
        response = await create_registrant(
            zoom_meeting_id=zoom_meeting.zoom_meeting_id,
            email=email,
            first_name=SHARED_LINK_FIRST_NAME,
            last_name=SHARED_LINK_LAST_NAME,
        )
        zoom_meeting.shared_registrant_id = (
            response.get("registrant_id") or response.get("id")
        )
        zoom_meeting.shared_join_url = response.get("join_url")
        logger.info(
            "zoom_shared_registrant_created",
            zoom_meeting_id=str(zoom_meeting.id),
            shared_registrant_id=zoom_meeting.shared_registrant_id,
        )
    except ZoomAPIError as exc:
        logger.warning(
            "zoom_shared_registrant_create_failed",
            zoom_meeting_id=str(zoom_meeting.id),
            status_code=exc.status_code,
        )
    except Exception:
        logger.exception(
            "zoom_shared_registrant_unexpected_error",
            zoom_meeting_id=str(zoom_meeting.id),
        )


async def create_registrant_for_booking(
    booking: Booking,
    user: User,
    session: AsyncSession,
) -> ZoomRegistrant | None:
    """Create the Zoom registrant for a student's booking.

    Idempotent by (zoom_meeting_id, user_id) -- looks up an existing,
    non-cancelled registrant for this pair FIRST and reuses it instead of
    inserting a second row (PROMPT №525: this check was missing entirely
    before, the same non-idempotent shape that broke ensure_host_registrant,
    just never triggered here yet -- the bookings table's own
    uq_booking_practice_user_active makes two ACTIVE bookings for the same
    (practice, user) impossible today, so the realistic trigger is a
    retried call for the SAME booking, not a second booking). Insert only
    when none exists (added to `session`, not committed) -- status=registered
    on success, status=pending if the meeting isn't ACTIVE yet (queued for
    the retry poller's registrant phase), status=create_failed if Zoom's
    call itself failed (also retried by the poller). Returns None when
    there is no ZoomMeeting row at all for this practice (pre-E21 data, or
    a series-child edge case), or when the insert lost a race for the slot.

    NEVER RAISES and never blocks booking creation, regardless of Zoom's
    or the meeting's state (PROMPT №519 amendment 2 / PROMPT №520: not
    softened into "usually"). The insert itself runs inside
    session.begin_nested() (a SAVEPOINT) for the same reason as
    ensure_host_registrant: catching the exception alone would not be
    enough to keep the CALLER's transaction (the booking that already
    succeeded) alive past a unique-violation here.
    """
    zoom_meeting = (
        await session.execute(
            select(ZoomMeeting).where(ZoomMeeting.practice_id == booking.practice_id)
        )
    ).scalar_one_or_none()
    if zoom_meeting is None:
        logger.info(
            "zoom_registrant_skipped_no_meeting", booking_id=str(booking.id),
        )
        return None

    existing = (
        await session.execute(
            select(ZoomRegistrant).where(
                ZoomRegistrant.zoom_meeting_id == zoom_meeting.id,
                ZoomRegistrant.user_id == user.id,
                ZoomRegistrant.status != ZoomRegistrantStatus.CANCELLED.value,
            )
        )
    ).scalar_one_or_none()
    if existing is not None:
        logger.info(
            "zoom_registrant_reused_existing", booking_id=str(booking.id),
        )
        return existing

    email = _registration_email_for(user)

    try:
        async with session.begin_nested():
            row = ZoomRegistrant(
                zoom_meeting_id=zoom_meeting.id,
                user_id=user.id,
                booking_id=booking.id,
                role=ZoomRegistrantRole.STUDENT.value,
                registration_email=email,
                status=ZoomRegistrantStatus.PENDING.value,
            )
            session.add(row)
            await session.flush()
    except IntegrityError:
        logger.info("zoom_registrant_race_lost", booking_id=str(booking.id))
        return None

    if zoom_meeting.status != ZoomMeetingStatus.ACTIVE.value:
        # Meeting not ready yet -- leave queued (status stays PENDING) for
        # the retry poller. Booking already succeeded; this is a queue
        # entry, not a failure.
        logger.info(
            "zoom_registrant_queued_meeting_not_active",
            booking_id=str(booking.id),
        )
        return row

    try:
        response = await create_registrant(
            zoom_meeting_id=zoom_meeting.zoom_meeting_id,
            email=email,
            **_names_kwargs(user, ZoomRegistrantRole.STUDENT.value),
        )
        row.zoom_registrant_id = response.get("registrant_id") or response.get("id")
        row.join_url = response.get("join_url")
        row.status = ZoomRegistrantStatus.REGISTERED.value
        logger.info(
            "zoom_registrant_created",
            booking_id=str(booking.id),
            zoom_registrant_id=row.zoom_registrant_id,
        )
    except ZoomAPIError as exc:
        row.status = ZoomRegistrantStatus.CREATE_FAILED.value
        row.last_sync_error = (
            f"create_registrant failed: status={exc.status_code} body={exc.body}"
        )
        logger.warning(
            "zoom_registrant_create_failed",
            booking_id=str(booking.id),
            status_code=exc.status_code,
        )
    except Exception:
        row.status = ZoomRegistrantStatus.CREATE_FAILED.value
        row.last_sync_error = "create_registrant failed: unexpected error"
        logger.exception(
            "zoom_registrant_unexpected_error", booking_id=str(booking.id),
        )

    log_if_link_unavailable(row)
    return row


async def cancel_registrant_for_booking(
    booking: Booking,
    session: AsyncSession,
) -> None:
    """Mark our registrant row cancelled and QUEUE the Zoom-side cancel.

    Our row's status is the sole authority downstream (E21 research: it was
    never confirmed whether Zoom actually invalidates a cancelled
    registrant's join link -- nothing here may depend on Zoom cooperating).
    No-op if there's no registrant row for this booking. Never raises --
    booking cancellation must proceed regardless.

    No HTTP here (BE-96). The Zoom call used to be made right here, inside
    the caller's transaction: block_student held its practices and bookings
    FOR UPDATE through N sequential calls, cancel_booking held its practice
    through one, and a process dying between commit and a call made after
    it would have lost the cancel silently. Now the flag commits with the
    cancel itself and zoom/retry_poller.py makes the call after commit, in
    its own transaction.

    The flag is set ALWAYS, also when no zoom_registrant_id is visible
    here: a retry-poller create may be holding this row FOR UPDATE through
    its own Zoom call right now. Our UPDATE then waits for it and lands on
    the committed row (READ COMMITTED re-reads it), writing only status and
    the flag -- the id the poller just wrote survives, and the flag is what
    gets that freshly created registrant cancelled in Zoom. Setting the
    flag only for an id seen here would leave exactly that one alive.
    """
    row = (
        await session.execute(
            select(ZoomRegistrant).where(ZoomRegistrant.booking_id == booking.id)
        )
    ).scalar_one_or_none()
    if row is None:
        return

    # KNOWN CEILING (BE-96):
    # 1. mechanics: when a retry-poller create holds this row FOR UPDATE
    #    through its own Zoom create call (_attempt_registrant_create:
    #    _request 15 s, OAuth 10 s uncached), the UPDATE below waits for it
    #    -- and the caller is holding its locks meanwhile: block_student its
    #    practices and bookings (BE-99 order), cancel_booking its practice
    #    (T-13), the master's practice cancel (payments/refund.py
    #    refund_all_bookings_for_practice, BE-100) its practice -- every
    #    occurrence of a series scope cancel at once -- and all their
    #    bookings. Every other create_booking / cancel_booking /
    #    confirm_waitlist on those practices waits too. Only in that race:
    #    a pending / create_failed row being created at the very moment its
    #    booking is cancelled. Worst case one create call, ~25 s, per raced
    #    row.
    # 2. status: acknowledged by design.
    # 3. task: none -- the owner accepted this residue at the BE-96 gate in
    #    place of the wide ceiling BE-96 removed; it reopens only on the
    #    trigger below.
    # 4. unfreeze trigger: a cancel_booking, block_student or practice
    #    cancel request observed waiting on a zoom_registrants row lock
    #    (pg_stat_activity wait_event_type = 'Lock' on this UPDATE), or the
    #    poller's create calls observed slower than a few seconds.
    # 5. agreed fix shape: none agreed yet; the direction would be a create
    #    phase that does not hold the row lock through its HTTP call.
    # 6. rejected: NOWAIT / SKIP LOCKED on this row -- a skipped row stays
    #    NOT cancelled under a cancelled booking, a live link our own pages
    #    would keep serving and a registrant the rebook would reuse (the
    #    BE-71 hole); waiting is the lesser cost. Setting the flag only for
    #    an id seen here -- see the docstring: it leaves exactly the raced
    #    registrant alive in Zoom.
    row.status = ZoomRegistrantStatus.CANCELLED.value
    row.zoom_cancel_pending = True
    logger.info("zoom_registrant_cancelled", booking_id=str(booking.id))


async def sync_meeting_reschedule(
    practice: Practice,
    session: AsyncSession,
) -> None:
    """PATCH the Zoom meeting's start time, then re-fetch registrants and
    overwrite our stored join_url with whatever Zoom currently returns.

    This is the self-healing answer to the unresolved question of whether
    registrant links survive a reschedule (E21 research could not confirm
    either way): if links survived, re-fetching is a no-op; if they didn't,
    we pick up the fresh ones without needing to have known which world we
    were in. No-op (logged, not raised) if there's no active ZoomMeeting for
    this practice yet, or if either Zoom call fails.

    PROMPT №645: the shared registrant (ZoomMeeting.shared_registrant_id/
    shared_join_url, T24-38) rides the SAME `list_registrants` call below --
    Zoom returns it in that list like any other registrant on the meeting,
    we simply never stored it as a ZoomRegistrant row (see that pair of
    columns' own docstring for why). Only REFRESHES an already-minted
    shared registrant's join_url; it does not attempt a fresh mint if one
    never succeeded -- that is the separate, already-accepted no-retry-
    coverage gap (PROMPT №642 item A), not this function's job.
    """
    zoom_meeting = (
        await session.execute(
            select(ZoomMeeting).where(ZoomMeeting.practice_id == practice.id)
        )
    ).scalar_one_or_none()

    if zoom_meeting is None or zoom_meeting.status != ZoomMeetingStatus.ACTIVE.value:
        # No active meeting to reschedule -- either creation never
        # succeeded (retry poller owns that) or this practice predates E21.
        return

    try:
        await patch_meeting(
            zoom_meeting_id=zoom_meeting.zoom_meeting_id,
            start_time_iso=practice.scheduled_at.astimezone(UTC).isoformat(),
        )
    except ZoomAPIError as exc:
        zoom_meeting.last_sync_error = (
            f"patch_meeting (reschedule) failed: "
            f"status={exc.status_code} body={exc.body}"
        )
        logger.warning(
            "zoom_meeting_reschedule_failed",
            practice_id=str(practice.id),
            status_code=exc.status_code,
        )
        return

    try:
        registrants = await list_registrants(zoom_meeting_id=zoom_meeting.zoom_meeting_id)
    except ZoomAPIError as exc:
        logger.warning(
            "zoom_registrant_refetch_failed",
            practice_id=str(practice.id),
            status_code=exc.status_code,
            # The class, not str(exc): the message embeds Zoom's response
            # body -- here a list of registrants (BE-190).
            error=type(exc).__name__,
        )
        return

    if not registrants:
        return

    stored = (
        await session.execute(
            select(ZoomRegistrant).where(
                ZoomRegistrant.zoom_meeting_id == zoom_meeting.id,
            )
        )
    ).scalars().all()
    by_zoom_id = {r.zoom_registrant_id: r for r in stored if r.zoom_registrant_id}

    for remote in registrants:
        remote_id = remote.get("registrant_id") or remote.get("id")
        fresh_join_url = remote.get("join_url")
        local = by_zoom_id.get(remote_id)
        if local is not None:
            if fresh_join_url and fresh_join_url != local.join_url:
                local.join_url = fresh_join_url
            continue
        # PROMPT №645: same refresh, for the shared registrant living on
        # ZoomMeeting instead of a ZoomRegistrant row (see docstring above).
        if (
            remote_id
            and remote_id == zoom_meeting.shared_registrant_id
            and fresh_join_url
            and fresh_join_url != zoom_meeting.shared_join_url
        ):
            zoom_meeting.shared_join_url = fresh_join_url

    logger.info(
        "zoom_registrants_refetched",
        practice_id=str(practice.id),
        remote_count=len(registrants),
    )


async def delete_meeting_for_practice(
    practice: Practice,
    session: AsyncSession,
) -> None:
    """Mark a cancelled practice's active Zoom meeting deleted and QUEUE
    the Zoom-side DELETE.

    Our row's status is the authority: from this commit on, every reader
    that serves a link (they all check status == active) treats the
    meeting as gone, whatever Zoom later answers. No HTTP here -- the
    DELETE used to be made right here, inside the practice cancel's
    transaction, with the practice and its bookings held FOR UPDATE, once
    per occurrence of a series scope cancel; and `deleted` was set only
    when Zoom answered, so a refused DELETE left the master's host link
    alive on our pages. Now zoom/retry_poller.py makes the call after
    commit, in its own transaction.

    Only an ACTIVE meeting is marked. A meeting still pending_creation /
    create_failed is left alone, as before -- and the retry poller, which
    checks the meeting's status and not the practice's, can then still
    create a Zoom meeting for the cancelled practice. That hole is known
    and open: marking such a row here races the poller's create, which
    holds the row FOR UPDATE through its HTTP call, and that race was
    measured into 40P01; closing it is a separate delivery.

    Skips meetings that already have attendance segments (the report
    already happened -- nothing to protect by deleting). Never raises.
    """
    zoom_meeting = (
        await session.execute(
            select(ZoomMeeting).where(ZoomMeeting.practice_id == practice.id)
        )
    ).scalar_one_or_none()

    if zoom_meeting is None or zoom_meeting.status != ZoomMeetingStatus.ACTIVE.value:
        return

    has_segments = (
        await session.execute(
            select(ZoomAttendanceSegment.id)
            .where(ZoomAttendanceSegment.zoom_meeting_id == zoom_meeting.id)
            .limit(1)
        )
    ).first() is not None
    if has_segments:
        logger.info(
            "zoom_meeting_delete_skipped_has_segments",
            practice_id=str(practice.id),
        )
        return

    zoom_meeting.status = ZoomMeetingStatus.DELETED.value
    zoom_meeting.zoom_delete_pending = True
    logger.info("zoom_meeting_marked_deleted", practice_id=str(practice.id))


# ---------------------------------------------------------------------------
# A4 V2 (PROMPT №572): read-only ZoomMeetingStatus lookups for
# PracticeResponse.zoom_meeting_status / PracticeSummary.zoom_meeting_status.
# NOT owner-gated -- the status value itself carries no secret material
# (same zero-masking posture as the admin attendance endpoint's own
# zoom_meeting_status field,
# admin/practices/schemas.py), and BOTH the master and a booked participant
# need it to tell "still preparing" (pending_creation) apart from
# "permanently failed" (create_failed) -- utils/zoomLink.ts previously had no
# way to distinguish the two, so both rendered the identical "готовится"
# spinner forever on a permanently-failed meeting.
# ---------------------------------------------------------------------------


async def get_zoom_meeting_status(
    practice_id: UUID,
    session: AsyncSession,
) -> str | None:
    """This practice's ZoomMeeting.status, or None if no ZoomMeeting row was
    ever created (creation never attempted -- pre-E21 data, or a draft never
    published)."""
    return (
        await session.execute(
            select(ZoomMeeting.status).where(ZoomMeeting.practice_id == practice_id)
        )
    ).scalar_one_or_none()


async def get_zoom_meeting_statuses(
    practice_ids: list[UUID],
    session: AsyncSession,
) -> dict[UUID, str]:
    """Batched form of get_zoom_meeting_status for a list endpoint -- one
    query, no N+1."""
    if not practice_ids:
        return {}
    rows = (
        await session.execute(
            select(ZoomMeeting.practice_id, ZoomMeeting.status).where(
                ZoomMeeting.practice_id.in_(practice_ids),
            )
        )
    ).all()
    return {row[0]: row[1] for row in rows}


# ---------------------------------------------------------------------------
# REC-1 (PROMPT №618): watch-recording link for a past practice. Owner
# decisions this reflects: sharing is on and "must authenticate" is off (so
# a VELO user with no Zoom account can open the link), passcode is required
# and NOT embedded by Zoom (that account setting stays off), so WE embed it
# -- the user never sees a raw URL or a passcode, only one ready link.
# Retention is Zoom's own 7-day auto-delete; our side never expires
# anything, it only reacts to the file being gone (a 404 from Zoom).
# ---------------------------------------------------------------------------


async def get_meeting_recording_link(zoom_meeting_id: str) -> str | None:
    """This meeting's current recording link, passcode embedded, fetched
    fresh from Zoom every call -- never stored, same "ask Zoom at request
    time" posture as the Meeting SDK entry (zoom/sdk.py), and for the same
    reason:
    a stored link would go stale the moment Zoom's own 7-day retention
    deletes the file, and re-deriving staleness ourselves would duplicate a
    job Zoom already does.

    Returns None when Zoom has no recording for this meeting right now
    (404 -- never created, still processing, or already deleted). Raises
    ZoomAPIError for any other failure (network/auth/5xx) so the caller can
    tell "confirmed absent" apart from "couldn't check" -- do not catch
    that here and collapse the two.

    Does not log `response` or the constructed link -- the link carries the
    passcode inline once built -- the same "never log the credential" rule
    zoom/sdk.py keeps for the meeting passcode and the host's ZAK.
    """
    try:
        response = await get_meeting_recordings(zoom_meeting_id=zoom_meeting_id)
    except ZoomAPIError as exc:
        if exc.status_code == 404:
            return None
        raise

    share_url = response.get("share_url")
    if not isinstance(share_url, str) or not share_url.startswith("https://"):
        return None

    passcode = response.get("recording_play_passcode") or response.get("password")
    if not passcode:
        # Share URL exists but Zoom didn't return a passcode -- still
        # usable (Zoom will prompt), better than showing nothing. Logged
        # without the URL itself, which carries no secret in this branch.
        logger.warning(
            "zoom_recording_no_passcode", zoom_meeting_id=zoom_meeting_id,
        )
        return share_url

    return f"{share_url}?pwd={passcode}"


# ---------------------------------------------------------------------------
# T-35: the public link wrapper.
#
# WHY THIS EXISTS. Until now three different Zoom URLs left this system: the
# personal registrant link (the only one attendance can be written from), the
# shared guest link on ZoomMeeting, and a hand-typed Practice.zoom_link (now
# gone). A master pasted the SHARED one into a Telegram channel -- where his
# own booked students also sit. Their personal link is two screens away inside
# the app, the shared one is right there in the feed, so they clicked it,
# joined as an unmatchable guest, and the attendance matcher recorded
# NO_SHOW for a person who was demonstrably present.
#
# The wrapper kills that CONSTRUCTIVELY rather than by discipline: if no raw
# Zoom URL exists outside this backend, a student physically cannot enter past
# his own personal entry -- the resolver hands him that one, because it knows
# who he is (since Standalone F4: his registrant's token, used by the Meeting
# SDK inside the app; no Zoom URL reaches the app at all). Nothing here
# waits on a fix to the matcher (T24's territory).
#
# THE CODE IS NOT A SECRET. It is base64url(practice.id.bytes) -- reversible,
# deterministic, 22 characters, no padding. Any authenticated user already
# sees practice ids in the feed, so the wrapper adds exactly zero entropy and
# NOTHING in this feature may be built on the code being unguessable. The one
# security property is that the ANONYMOUS branch never returns a personal
# link, and it rests on the request being anonymous, not on the code.
#
# Practice.id, not ZoomMeeting.id, is what gets encoded: meetings are deleted
# and recreated (reschedule, cancel, retry), practices are stable. That is
# what lets a link posted two weeks ago resolve to the CURRENT meeting at
# click time instead of a stale one baked into the URL.
# ---------------------------------------------------------------------------

# base64url of 16 raw bytes is 24 chars with two "=" of padding; we strip it,
# so every code is exactly this long. The charset is also exactly what
# Telegram permits in a startapp parameter, which is why the same code works
# as the deep link "zoom__<22>" (28 chars against a limit of 64).
PUBLIC_CODE_LENGTH = 22

# base64url's alphabet, character for character what the client copy's
# /^[A-Za-z0-9_-]{22}$/ allows. Used by decode_practice_code to reject a
# wrong charset BEFORE decoding -- see the T-44 note in that function for
# why the decoder alone does not do it.
_PUBLIC_CODE_ALPHABET = (
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
)

# SECOND COPY WARNING: frontend/src/composables/useAuth.ts carries a decoder
# for this same code. Two copies exist because the deep-link route takes a
# UUID path parameter, so the client must decode BEFORE it can build the
# route -- the split is a language boundary, not forgetfulness. Routing the
# decode through yet another endpoint would not remove the copy, it would add
# a network round trip to a pure function. Both sides must agree on GARBAGE,
# not just on valid input: wrong length, wrong charset and empty all mean
# "not a route" on both sides.
#
# T-44: that agreement is no longer held by discipline alone. A shared vector
# -- the same JSON table of inputs and expected outcomes -- is duplicated
# VERBATIM in both test files:
#   backend/tests/test_zoom_public_link.py
#   frontend/src/composables/useAuth.test.ts
# Each side runs its own decoder against its own copy (catching "I changed
# the codec and not the table"), and the CI job codec vector
# (.github/workflows/codec-vector.yml) additionally compares the two copies
# (catching "I changed one side's codec AND its table, leaving the other
# side behind" -- which no single-sided test can see).
# CHANGE THIS DECODER ONLY IN PAIRS: this function, useAuth.ts's
# decodePracticeCode, and BOTH copies of the vector. T-44 was opened because
# this comment used to be the only thing holding them together, and the two
# had already drifted: Python accepted "+" and "/" where the client did not.


def encode_practice_code(practice_id: UUID) -> str:
    """practice.id -> the 22-character code used in /z/{code} and in the
    Telegram deep link. Deterministic: the same practice always yields the
    same code, so no table, no TTL and no collision handling exist (a short
    -link table was considered and rejected -- a migration plus collisions
    plus expiry to save 15 characters, and a dictionary code would be
    enumerable where a reversible one is exactly a UUIDv4)."""
    return base64.urlsafe_b64encode(practice_id.bytes).decode("ascii").rstrip("=")


def decode_practice_code(code: str) -> UUID | None:
    """The code back into a practice id, or None if this is not a code at
    all -- wrong length, wrong charset, empty. Returns None instead of
    raising because every caller's honest answer to garbage is the same
    "no such link" page, and because this must never reach the database on
    input that cannot possibly name a row.

    A code of the RIGHT shape naming a practice that does not exist is NOT
    detectable here and must not be: that is a database question, answered
    by the caller (404).

    KNOWN, HARMLESS: 22 base64url characters carry 132 bits while a UUID is
    128, so the final character has 4 bits nobody reads -- a handful of
    non-canonical codes decode to the same practice as the canonical one and
    resolve normally. Not worth rejecting: the code is not a secret and not a
    capability (see the section header), so "more than one spelling reaches
    the same public page" costs nothing, while a canonicality check would be
    one more rule for the client copy of this function to match exactly.
    """
    if len(code) != PUBLIC_CODE_LENGTH:
        return None
    # T-44: the charset gate this docstring has always promised ("wrong
    # charset" -> None) but did not have. It is NOT redundant with the
    # decoder below: urlsafe_b64decode translates - -> + and _ -> / and then
    # calls the STANDARD decoder, which happily accepts a literal "+" or "/"
    # that was already in the input. So "AAAAAAAAAAAAAAAAAAAA++" decoded to a
    # perfectly good UUID here while the client copy (useAuth.ts, which tests
    # the alphabet with a regex BEFORE atob) rejected it -- Python accepted a
    # strict superset of what the client accepted, which is exactly the
    # silent divergence T-44's shared vector exists to catch. Checked with
    # str.strip(), not a regex, to keep this cheap and dependency-free; the
    # alphabet is base64url's, character for character what the client's
    # /^[A-Za-z0-9_-]{22}$/ allows.
    if code.strip(_PUBLIC_CODE_ALPHABET) != "":
        return None
    try:
        raw = base64.urlsafe_b64decode(code + "==")
    except (binascii.Error, ValueError):
        # binascii.Error for bad padding/charset; ValueError on some inputs.
        # Deliberately NOT a bare `except Exception`: a future bug inside
        # this function, or a MemoryError, must surface rather than be
        # silently answered with "not a link".
        return None
    if len(raw) != 16:
        # UNREACHABLE for input that passed both gates above, and kept
        # deliberately: 22 characters of the alphabet plus "==" always
        # decode to exactly 16 bytes (verified over 200k random codes --
        # it is arithmetic, not luck). This survives as the guard that
        # would catch a future change to PUBLIC_CODE_LENGTH, which is why
        # the shared vector documents the axis instead of carrying a
        # fabricated example for it.
        return None
    return UUID(bytes=raw)


def build_public_practice_link(practice_id: UUID) -> str:
    """The full, shareable link for a practice. Assembled at the edge from
    settings.api_origin (arch decision 13, late binding: the intent lives in
    the data, the domain in the passport, the URL is built at send time) --
    no domain is ever stored on a row."""
    return f"{settings.api_origin}/z/{encode_practice_code(practice_id)}"


class ZoomEntryKind(enum.StrEnum):
    """What the resolver decided about ONE person's entry into ONE practice.

    PERSONAL -- their own registrant's entry token; the only outcome
                attendance can be written from, and the whole point of the
                feature. Entered through the Meeting SDK (zoom/sdk.py).
    HOST     -- the practice's own master; starts the meeting as host
                through the Meeting SDK with a ZAK (zoom/sdk.py).
    GUEST    -- nobody attendance will judge. Inside the app this is "not
                booked -- book first" (Standalone F4, owner decision 12:
                no guest entry from the app). On the anonymous /z/{code}
                page it is only the first condition of a guest entry, not
                the entry: guest_entry decides whether this practice lets
                a guest in at all (BE-396). url is the shared link (None
                when the shared registrant was never minted).
    PENDING  -- honest "being prepared".
    FAILED   -- meeting creation is permanently failed; waiting is pointless
                until someone acts.
    UNAVAILABLE -- the meeting exists and the person holds a live booking,
                but their own registrant will not get an entry token
                (link_unavailable_reason). Not FAILED: there IS a meeting,
                and "ask the master to retry" would be a lie -- nothing
                retries a registrant past this point. Not PENDING: nothing
                is being prepared any more (BE-72).
    CANCELLED -- the practice itself is cancelled.
    """

    PERSONAL = "personal"
    HOST = "host"
    GUEST = "guest"
    PENDING = "pending"
    FAILED = "failed"
    UNAVAILABLE = "unavailable"
    CANCELLED = "cancelled"


@dataclass(frozen=True)
class ZoomEntryResolution:
    """kind + what entering takes, for the two kinds that carry something.

    entry_token is set for PERSONAL and only for it: the registrant's `tk`
    (registrant_entry_token) -- PERSONAL is decided BY its presence, so a
    PERSONAL resolution always carries one. It never leaves the server
    except inside the SDK join parameters of that same person. With it,
    registration_email: the address that registrant was registered under
    (ZoomRegistrant.registration_email, frozen at registration) -- the
    Meeting SDK asks for the registrant's email on a registered meeting.

    url is set for GUEST only, and only the anonymous public page reads it
    (guest_entry below): the shared guest link, None when
    ensure_shared_registrant never succeeded. The authenticated resolve
    endpoint does not return it -- no Zoom URL reaches the app. Callers of
    the public half must still handle a GUEST with no url and never
    collapse it into FAILED: FAILED means there is no meeting, while a guest
    with no link means the meeting exists and only the guest seat in it
    does not. Two different facts.
    """

    kind: ZoomEntryKind
    url: str | None = None
    entry_token: str | None = None
    registration_email: str | None = None


def is_publicly_resolvable(practice: Practice) -> bool:
    """Step 1 of the ladder below, factored out because BOTH entry points
    (the anonymous /z/{code} page and the authenticated resolve endpoint)
    must apply it and must apply the SAME one. A draft or soft-deleted
    practice is answered with 404 -- not a state, an absence: publishing
    the title of an unpublished practice to anyone holding a guessed URL
    would be a leak, and the authenticated side already answers 404 for
    exactly this case (P-08)."""
    return practice.status not in (
        PracticeStatus.DRAFT.value,
        PracticeStatus.DELETED.value,
    )


# Statuses that make a booking LIVE for the purposes of this resolver.
#
# Deliberately WIDER than ZOOM_VISIBLE_BOOKING_STATUSES (practices/service.py),
# and the difference is the whole correctness argument of step 5 below:
# "no booking" here means "no booking attendance will ever judge", NOT "no
# right to a personal link right now". A PENDING booking can become CONFIRMED
# before the practice starts; hand its owner a guest link now and the matcher
# will find zero seconds against his registrant later and write NO_SHOW --
# the exact defect this whole feature exists to kill, recreated by our own
# resolver.
_LIVE_BOOKING_STATUSES = (
    BookingStatus.PENDING.value,
    BookingStatus.CONFIRMED.value,
    BookingStatus.ATTENDED.value,
)


# KNOWN CEILING -- with the option `zoom` off a student is told PENDING.
#   1. Mechanics: with the option off no meeting row is made (BE-182:
#      practices/service.py, practices/series_service.py), so step 3 of the
#      ladder below answers a student PENDING -- "being prepared" -- for a
#      meeting that will never exist on this instance.
#   2. Status: acknowledged by design.
#   3. Task: none -- unreachable while Zoom is on everywhere (owner ruling,
#      BE-182): no passport turns the option off.
#   4. Unfreeze trigger: the first passport of an instance with the option
#      `zoom` off.
#   5. Agreed fix: a step "no online room on this instance" in the API and
#      on the frontend.
#   6. Rejected: making that step now -- code and a frontend change for a
#      state no instance is in.
async def resolve_zoom_entry(
    practice: Practice,
    user: User | None,
    session: AsyncSession,
) -> ZoomEntryResolution:
    """Decide how THIS person enters THIS practice, right now.

    A LADDER, evaluated top to bottom, first match wins. The order is
    load-bearing -- each step exists because the one below it would
    otherwise mask a state and lie to somebody:

      1. draft/deleted -> not resolvable at all. Enforced by callers via
         is_publicly_resolvable above, before this function is reached.
      2. practice cancelled -> CANCELLED. Older than everything, INCLUDING
         the owner: a cancelled practice is not started.
      3. NO ACTIVE MEETING -- and note this is a branch on "not active",
         NOT a check for create_failed. THIS IS THE STEP A FUTURE
         REFACTOR WILL WANT TO "SIMPLIFY" BACK INTO ONE STATUS: don't.
         ZoomMeetingStatus has four values plus "no row at all", and three
         of those five would then fall through to HOST, and the master would
         be handed SDK parameters for a meeting Zoom cannot start (zoom/
         sdk.py asks Zoom for an ACTIVE row only). pending_creation is not
         exotic either --
         series children are born in it (series_service.py).
           create_failed                      -> FAILED (the owner gets an
             action: the retry endpoint is owner-only, so he is the only
             person who CAN act; a student gets "waiting is pointless").
           pending_creation / deleted / none  -> PENDING (honest "being
             prepared" -- for pending_creation it is literally true, the
             retry poller claims those alongside create_failed).
      4. the owner -> HOST. Reached only with an ACTIVE meeting, so the
         "Начать" button cannot land on nothing BY CONSTRUCTION.
      5. a live booking -> PERSONAL when the registrant's entry token
         exists (registrant_entry_token); UNAVAILABLE when
         link_unavailable_reason says none will come (Zoom does not always
         return a tokenized join_url on create -- see ZoomRegistrant.join_url
         -- and the retry poller never revisits a registered row; or the
         poller gave up at its cap); PENDING otherwise, while one may still
         come. PENDING bookings resolve
         to PENDING too, see _LIVE_BOOKING_STATUSES.
      6. no live booking -> GUEST.

    WHO MAY ENTER AS A GUEST IS NOT DECIDED HERE. This ladder answers
    "how does this person enter", and for a person without a live booking
    the answer is GUEST whatever the practice's price or audience. The two
    halves then treat GUEST each by its own rule:

      - inside the app GUEST hands nothing (Standalone F4: it means "book
        first", and the SDK join refuses it). Price and audience are the
        booking's business, and a live booking is what step 5 asks for;
      - the anonymous /z/{code} page asks guest_entry, which lets a guest
        in only to a free public practice or to a company event (owner
        decision 72, BE-396) and gives NONE for every other GUEST.

    Do not move that rule up into this ladder: GUEST is also what the app
    shows a non-booked user of a paid or members-only practice ("book
    first"), and turning it into another kind here would change that
    screen, not the guest path.

    ANONYMITY IS STRUCTURAL, NOT A RULE: user is None for the public page,
    and steps 4 and 5 cannot fire without a user. A link forwarded out of a
    channel therefore CANNOT produce somebody else's entry token, no
    matter what the caller does.
    """
    # -- 2. cancelled --
    if practice.status == PracticeStatus.CANCELLED.value:
        return ZoomEntryResolution(kind=ZoomEntryKind.CANCELLED, url=None)

    # -- 3. no active meeting --
    meeting = (
        await session.execute(
            select(ZoomMeeting).where(ZoomMeeting.practice_id == practice.id)
        )
    ).scalar_one_or_none()
    if meeting is None or meeting.status != ZoomMeetingStatus.ACTIVE.value:
        failed = (
            meeting is not None
            and meeting.status == ZoomMeetingStatus.CREATE_FAILED.value
        )
        if failed:
            return ZoomEntryResolution(kind=ZoomEntryKind.FAILED, url=None)
        return ZoomEntryResolution(kind=ZoomEntryKind.PENDING, url=None)

    # -- 4. the owner --
    if user is not None and practice.master_id == user.id:
        return ZoomEntryResolution(kind=ZoomEntryKind.HOST, url=None)

    # -- 5. a live booking --
    if user is not None:
        booking = (
            await session.execute(
                select(Booking).where(
                    Booking.practice_id == practice.id,
                    Booking.user_id == user.id,
                    Booking.status.in_(_LIVE_BOOKING_STATUSES),
                )
            )
        ).scalars().first()
        if booking is not None:
            # Imported here rather than at module load: practices/service.py
            # reaches back into this module, and every cross-service call in
            # that pair is deliberately lazy.
            from app.modules.practices.service import (
                ZOOM_VISIBLE_BOOKING_STATUSES,
            )
            registrant = None
            if booking.status in ZOOM_VISIBLE_BOOKING_STATUSES:
                registrant = (
                    await session.execute(
                        select(ZoomRegistrant).where(
                            ZoomRegistrant.zoom_meeting_id == meeting.id,
                            ZoomRegistrant.booking_id == booking.id,
                            ZoomRegistrant.status
                            != ZoomRegistrantStatus.CANCELLED.value,
                        )
                    )
                ).scalars().first()
            token = (
                registrant_entry_token(registrant)
                if registrant is not None
                else None
            )
            if token is not None:
                return ZoomEntryResolution(
                    kind=ZoomEntryKind.PERSONAL,
                    entry_token=token,
                    registration_email=registrant.registration_email,
                )
            if registrant is not None and link_unavailable_reason(registrant):
                return ZoomEntryResolution(
                    kind=ZoomEntryKind.UNAVAILABLE, url=None,
                )
            return ZoomEntryResolution(kind=ZoomEntryKind.PENDING, url=None)

    # -- 6. nobody attendance will judge --
    return ZoomEntryResolution(
        kind=ZoomEntryKind.GUEST, url=meeting.shared_join_url,
    )


# ---------------------------------------------------------------------------
# GT-21 step B -- named guests
# ---------------------------------------------------------------------------
#
# A guest on the public page is shown a generated name, may ask for another
# or type his own, and enters Zoom under it. Two moments, deliberately apart
# (owner ruling):
#
#   CLAIM on display -- claim_guest_name writes a ZoomGuestName row, so the
#     name on the screen is guaranteed to be the one this guest gets.
#   MINT on "Войти", once -- enter_as_guest creates the Zoom registrant.
#     Zoom answers x-ratelimit-limit: 3 on registrant creation (measured), so
#     minting on display would burn a registrant per "Другое" click.
#
# A row with zoom_registrant_id NULL means "name issued, entry not made":
# regenerating leaves the earlier names taken, and there is no release path
# (owner ruling -- releasing is more code and a new race).
#
# NEVER A ZoomRegistrant ROW, in any branch: the attendance ingest selects
# every registrant of a meeting, so a guest there would be judged against a
# booking that does not exist. A name the guest TYPES is not written anywhere
# at all -- uniqueness exists for generated names only, and namesakes are
# allowed (owner ruling, 2026-09-23); its join_url lives only in the Location
# header of one response.
#
# THE FALLBACK IS A NORMAL PATH, NOT AN EMERGENCY. With three registrant
# creations per rate-limit window, a crowd will routinely be refused, and
# every refusal hands out the meeting's shared registrant: an unnamed entry
# is better than none.

# Retry budget for losing the insert race on the unique index. Each attempt
# re-reads the names in use, so a loss is only possible against an insert
# that committed after that read.
GUEST_NAME_MAX_ATTEMPTS = 5

# The longest name this system sends Zoom as a guest -- the width of
# ZoomGuestName.display_name, applied to typed names as well so both kinds
# obey one bound.
GUEST_NAME_MAX_LENGTH = 64

# Zoom rejects an empty last_name; a typed one-word name ("Марина") gets
# this, the same convention as "or 'Master'" / "or 'User'" above. Cyrillic
# because the guest's own name is: a Latin tail on a Cyrillic name reads as
# a glitch. The page tells the guest before he submits.
GUEST_LAST_NAME_STUB = "Гость"

# A practice still worth entering. Zoom accepts a registrant on a meeting
# that ended hours ago (probe: HTTP 201 twelve and a half hours after the
# end), so the boundary has to be ours -- without it a long-finished
# practice's public page would claim names and mint registrants forever.
_GUEST_NAMING_STATUSES = frozenset({
    PracticeStatus.SCHEDULED.value,
    PracticeStatus.LIVE.value,
})

# Production randomness for the generator; tests pass a seeded Random.
_GUEST_NAME_RNG = random.SystemRandom()


def guest_naming_open(practice: Practice) -> bool:
    """Whether this practice still hands out named guest entries."""
    return practice.status in _GUEST_NAMING_STATUSES


class GuestEntryKind(enum.Enum):
    """What the public guest path can give, in one place (BE-66)."""

    NAMED = "named"    # the name page: claim a name, mint a personal registrant
    SHARED = "shared"  # the shared registrant, nothing written
    NONE = "none"      # no guest entry in this state


@dataclass(frozen=True)
class GuestEntry:
    kind: GuestEntryKind
    # The shared registrant's URL, already checked to be https:// -- set for
    # SHARED always, and for NAMED when one exists (its fallback).
    shared_url: str | None = None


class LinkAccess(enum.StrEnum):
    """Whom the practice's /z/ link lets in (BE-406): THE rule of the public
    page (practices/router.py), of the guests' entry (lets_guests_in) and of
    the master's own answer (PracticeResponse.link_access). What the
    practice IS, not its state: a cancelled one keeps its kind."""

    # A company event now, or a free practice open to everyone (owner
    # decision 72, BE-396): whoever has the link comes in.
    GUESTS = "guests"
    # A paid practice open to everyone: the page shows it, booking opens it.
    BOOKED = "booked"
    # For the master's students, groups or school: the page says nothing of
    # it (BE-402).
    OWN = "own"


def _link_access(practice: Practice, *, is_company_event: bool) -> LinkAccess:
    if is_company_event:
        return LinkAccess.GUESTS
    if practice.audience_kind != AudienceKind.PUBLIC.value:
        return LinkAccess.OWN
    return LinkAccess.GUESTS if practice.is_free else LinkAccess.BOOKED


async def link_access(practice: Practice, session: AsyncSession) -> LinkAccess:
    """The kind of this practice's link now (LinkAccess)."""
    return _link_access(
        practice,
        is_company_event=await company_of_event(session, practice) is not None,
    )


async def link_accesses(
    practices: list[Practice], session: AsyncSession,
) -> dict[UUID, LinkAccess]:
    """link_access of each practice of a page, one query."""
    if not practices:
        return {}
    events = set(
        (
            await session.execute(
                select(Practice.id).where(
                    Practice.id.in_([p.id for p in practices]),
                    company_event_clause(),
                )
            )
        ).scalars()
    )
    return {p.id: _link_access(p, is_company_event=p.id in events) for p in practices}


async def lets_guests_in(practice: Practice, session: AsyncSession) -> bool:
    """Step 2 of guest_entry (owner decision 72): the link lets guests in.
    The one rule for both platforms: Zoom's guest_entry below, and meet's
    guest entry (meet/entry.py enter_meet_as_guest, BE-410)."""
    return await link_access(practice, session) is LinkAccess.GUESTS


async def guest_entry(
    practice: Practice,
    resolution: ZoomEntryResolution,
    session: AsyncSession,
) -> GuestEntry:
    """THE rule for "is there a guest entry, and which" (BE-66, BE-396).

    The landing's guest button and both /z/{code}/guest handlers ask this
    and only this. They used to hold two copies of the rule, and the copies
    differed: the guest page took the shared URL only if it started with
    https://, the landing only asked that it exist -- a non-https shared
    URL would have shown a button leading to "unavailable". With one
    function there is no such cell to reach.

    Three steps, in this order:

      1. the ladder: anything but GUEST -> NONE. Anonymous by construction:
         `resolution` is resolve_zoom_entry's answer for user=None, so only
         GUEST can lead anywhere.
      2. which practices let a guest in at all (owner decision 72): a
         company event -- guests come by the link, nobody books (PM-33) --
         and a free practice open to everyone. Every other one -> NONE: a
         paid practice, whatever its audience, is entered by buying it,
         and a practice for the master's students, groups or school is
         entered by being one of them. The company-event flag is read now
         (finance/events.py company_of_event, the predicate finance bills
         by), not snapshotted: a practice that stops being a company event
         stops letting guests in on the next request. One rule for every
         instance, no setting.
      3. which entry: the named one while the practice still takes names
         (guest_naming_open), else the shared registrant if it is https://,
         else NONE.

    Step 2 stands before step 3 so that a closed practice gets NONE in
    every status, the finished ones included: the shared-registrant
    redirect of step 3 is an entry too.

    KNOWN CEILING -- Zoom addresses already handed out stay valid.
      1. Mechanics: this rule decides who is GIVEN an address, not who
         holds one. Before BE-396 any practice's shared registrant URL went
         to whoever opened /z/{code}/guest past the naming window, and a
         named guest's personal registrant URL went out in the Location
         header of the POST. Nothing in this system cancels either at
         Zoom (the one cancel call, retry_poller.py, takes booking
         registrants only), so an address taken earlier still opens the
         meeting of a practice this rule now closes. The same holds after
         BE-396 for a practice that let guests in and then stopped (turned
         paid, opened its school): what was handed out while it was open
         stays handed out.
      2. Status: acknowledged by design.
      3. Task: none -- the owner ruled revocation out of BE-396 (decision
         72 closes the path, not the addresses already given out), and no
         card has been opened for it.
      4. Unfreeze trigger: a participant who is neither booked nor the
         host shows up in the Zoom attendance of a practice that was
         created after BE-396 shipped and never let guests in (paid or
         members-only from birth) -- the leak is then not only the past.
      5. Agreed fix: a new shared registrant for the practice, its URL
         replacing the stored one (form agreed at the BE-396 gate).
      6. Rejected: revoking addresses inside BE-396 -- the owner ruled it
         out of the card, and it would touch shared registrant creation
         and retry_poller.py, which must keep their behaviour (BE-396
         gate, bet B7). Not minting the shared registrant for a closed
         practice either: whether a practice lets guests in changes after
         the meeting is created (price, school, service kind), so the
         registrant has to exist for the moment it opens.
    """
    if resolution.kind != ZoomEntryKind.GUEST:
        return GuestEntry(GuestEntryKind.NONE)
    if not await lets_guests_in(practice, session):
        return GuestEntry(GuestEntryKind.NONE)
    shared = _https_or_none(resolution.url)
    if guest_naming_open(practice):
        return GuestEntry(GuestEntryKind.NAMED, shared_url=shared)
    if shared is not None:
        return GuestEntry(GuestEntryKind.SHARED, shared_url=shared)
    return GuestEntry(GuestEntryKind.NONE)


def normalize_typed_guest_name(raw: str | None) -> str | None:
    """A typed guest name as it will be sent, or None for "not given".

    Every whitespace run collapses to one space (a name of "\\t\\n" is not a
    name, and a newline inside one is not a separator Zoom understands),
    then the result is cut to GUEST_NAME_MAX_LENGTH and re-trimmed so the
    cut cannot leave a trailing space. A string with no printable
    non-space character -- a lone zero-width space survives str.split() --
    counts as not given.
    """
    if raw is None:
        return None
    name = " ".join(raw.split())[:GUEST_NAME_MAX_LENGTH].rstrip()
    if not any(ch.isprintable() and not ch.isspace() for ch in name):
        return None
    return name


def split_guest_name(name: str) -> tuple[str, str]:
    """first_name / last_name for Zoom: the first word, then the rest.

    A generated name always has two parts ("Пылающий" / "Шива 12"); a typed
    single word gets GUEST_LAST_NAME_STUB.
    """
    first, _, rest = name.partition(" ")
    return first, (rest or GUEST_LAST_NAME_STUB)


# BE-234 (owner ruling 20.12, variant 1): a part of a registrant's name the
# person has not filled in is a word of their ROLE, never a brand's name --
# every instance's meetings carry these. Each part is replaced on its own,
# so a person with a first name keeps it ("Иван Master"); both parts are
# always non-empty, as Zoom has always been sent. Until BE-234 the first
# part's stand-in was "VELO" (and the shared link "VELO Guest Link").
_FALLBACK_NAMES = {
    ZoomRegistrantRole.HOST.value: ("Host", "Master"),
    ZoomRegistrantRole.STUDENT.value: ("Student", "User"),
}

# The shared guest registrant has no person behind it: always this name.
SHARED_LINK_FIRST_NAME = "Guest"
SHARED_LINK_LAST_NAME = "Link"


def registrant_names(user: User | None, role: str) -> tuple[str, str]:
    """(first_name, last_name) of a registrant of this `role`: the person's
    own parts, a role word for a missing one (an empty string is missing).
    THE ONE RULE: registering the host (ensure_host_registrant) and a
    student (create_registrant_for_booking), the retry poller's re-attempt
    of either (role from the row), and meeting_display_name -- so the name
    sent to Zoom and the name compared against are one name. `user` is
    Optional only because the retry poller passes session.get's result: a
    registrant's person cannot be gone (ZoomRegistrant.user_id is ON DELETE
    CASCADE, and the poller holds the row); None reads as neither part."""
    first_fallback, last_fallback = _FALLBACK_NAMES[role]
    first = user.first_name if user is not None else None
    last = user.last_name if user is not None else None
    return first or first_fallback, last or last_fallback


def _names_kwargs(user: User | None, role: str) -> dict[str, str]:
    """registrant_names as create_registrant's keyword arguments."""
    first, last = registrant_names(user, role)
    return {"first_name": first, "last_name": last}


def meeting_display_name(user: User, role: str) -> str:
    """The name a registrant of this meeting carries in Zoom -- registrant_names,
    the rule every registration sends, so the comparison is against what the
    master actually sees."""
    return " ".join(registrant_names(user, role))


async def _guest_name_exclusions(
    practice: Practice, meeting: ZoomMeeting, session: AsyncSession,
) -> list[str]:
    """Names a generated guest name must not repeat on this practice.

    The guest names already issued here, plus every registrant of the
    meeting -- in any status, which costs nothing and spares a comparison
    rule -- plus the master himself, composed as his host registrant is,
    even when that registrant was never minted. ZoomRegistrant has no name
    column, so the names are rebuilt from users the way minting builds them.
    """
    issued = (
        await session.execute(
            select(ZoomGuestName.display_name).where(
                ZoomGuestName.practice_id == practice.id,
            )
        )
    ).scalars().all()
    registrants = (
        await session.execute(
            select(User, ZoomRegistrant.role)
            .join(ZoomRegistrant, ZoomRegistrant.user_id == User.id)
            .where(ZoomRegistrant.zoom_meeting_id == meeting.id)
        )
    ).all()
    names = list(issued)
    names.extend(meeting_display_name(user, role) for user, role in registrants)
    master = await session.get(User, practice.master_id)
    if master is not None:
        names.append(meeting_display_name(master, ZoomRegistrantRole.HOST.value))
    return names


async def claim_guest_name(
    practice: Practice,
    meeting: ZoomMeeting,
    session: AsyncSession,
    *,
    rng: random.Random | None = None,
    max_attempts: int = GUEST_NAME_MAX_ATTEMPTS,
) -> ZoomGuestName | None:
    """Generate a name and make it this guest's by inserting its row.

    The insert runs in a SAVEPOINT: without it the first IntegrityError
    would doom the caller's whole transaction and the retry could not run.
    Losing the race on uq_zoom_guest_names_practice_name means another guest
    committed the same name after this attempt read the names in use; the
    next attempt reads again and draws again.

    None when every attempt lost, or when the practice already holds
    settings.zoom_guest_names_max_per_practice names (BE-66: regenerating
    keeps names taken, so without a ceiling a GET loop grows the table and
    the cost of each next claim without bound). Either way the caller shows
    the page without a proposed name, and entry still works through a
    typed name or the shared registrant. The ceiling is soft: the count and
    the insert are not atomic, so concurrent guests may overshoot it by
    their number -- the aim is a finite table, not an exact one.
    """
    issued = (
        await session.execute(
            select(func.count()).select_from(ZoomGuestName).where(
                ZoomGuestName.practice_id == practice.id,
            )
        )
    ).scalar_one()
    if issued >= settings.zoom_guest_names_max_per_practice:
        logger.info(
            "guest_name_cap_reached",
            practice_id=str(practice.id),
            issued=issued,
            cap=settings.zoom_guest_names_max_per_practice,
        )
        return None
    rng = rng or _GUEST_NAME_RNG
    for _ in range(max_attempts):
        exclude = await _guest_name_exclusions(practice, meeting, session)
        candidate = generate_guest_name(exclude, rng)
        row = ZoomGuestName(
            practice_id=practice.id, display_name=candidate.display,
        )
        try:
            async with session.begin_nested():
                session.add(row)
                await session.flush()
        except IntegrityError:
            logger.info(
                "zoom_guest_name_race_lost",
                practice_id=str(practice.id),
            )
            continue
        return row
    logger.warning(
        "zoom_guest_name_attempts_exhausted",
        practice_id=str(practice.id),
        attempts=max_attempts,
    )
    return None


def _https_or_none(url: str | None) -> str | None:
    """A stored Zoom URL fit to redirect to -- same guard as the guest route
    and the two URL-handing siblings in this module."""
    if isinstance(url, str) and url.startswith("https://"):
        return url
    return None


async def enter_as_guest(
    practice: Practice,
    meeting: ZoomMeeting,
    session: AsyncSession,
    *,
    typed_name: str | None,
    guest_name_id: UUID | None,
) -> str | None:
    """Mint this guest's registrant and return the URL to send him to.

    The name, in order of precedence:
      1. typed_name (already normalized) -- sent as typed, written nowhere;
      2. the shown name, the ZoomGuestName row guest_name_id names ON THIS
         PRACTICE. The id arrives in a hidden form field and is not a
         secret: a forged or foreign id simply finds no row here;
      3. otherwise a freshly claimed name -- a forged id gains nothing a
         fresh page load would not give.
    With no name at all (every claim lost) the guest takes the shared
    registrant.

    Every mint uses a new address. Zoom is idempotent on a duplicate
    registrant email -- same email, same registrant (recon, PROMPT №641) --
    so a reused address would fold two guests, or two typed names, into one
    registrant under whichever name came first.

    A double submit mints twice. The row keeps the FIRST registrant (the
    UPDATE is guarded on zoom_registrant_id IS NULL); the second one lives
    only in its response's Location header.

    NO DATABASE CONNECTION DURING THE ZOOM CALL (BE-66). The name is settled
    first and the caller's session is COMMITTED before create_registrant --
    so a claimed name is durable, and the pooled connection goes back to
    the pool (pool_size 10 + overflow 20, shared by the whole app) instead
    of being held through a Zoom call of up to 15 seconds while a crowd
    enters. The result is then written by a separate short session. This
    function therefore ends the caller's transaction; everything it read
    stays usable because the session factory sets expire_on_commit=False.
    A failure of that last UPDATE is logged and does not undo the entry:
    the guest still gets his personal link, the row stays "issued, not
    entered".

    Returns the personal join_url; the shared one when Zoom refused, did
    not answer, or answered without a join_url; None when neither exists --
    the one state in which a guest cannot enter.
    """
    row: ZoomGuestName | None = None
    name = typed_name
    if name is None:
        if guest_name_id is not None:
            row = (
                await session.execute(
                    select(ZoomGuestName).where(
                        ZoomGuestName.id == guest_name_id,
                        ZoomGuestName.practice_id == practice.id,
                    )
                )
            ).scalar_one_or_none()
        if row is None:
            row = await claim_guest_name(practice, meeting, session)
        if row is None:
            await session.commit()
            return _https_or_none(meeting.shared_join_url)
        name = row.display_name

    row_id = row.id if row is not None else None
    await session.commit()

    first_name, last_name = split_guest_name(name)
    try:
        response = await create_registrant(
            zoom_meeting_id=meeting.zoom_meeting_id,
            email=f"guest-{uuid4()}@meetings.velo.invalid",
            first_name=first_name,
            last_name=last_name,
        )
    except ZoomAPIError as exc:
        logger.warning(
            "zoom_guest_registrant_create_failed",
            practice_id=str(practice.id),
            status_code=exc.status_code,
        )
        return _https_or_none(meeting.shared_join_url)
    except Exception:
        logger.exception(
            "zoom_guest_registrant_unexpected_error",
            practice_id=str(practice.id),
        )
        return _https_or_none(meeting.shared_join_url)

    registrant_id = response.get("registrant_id") or response.get("id")
    join_url = _https_or_none(response.get("join_url"))
    if row_id is not None and registrant_id:
        await _record_guest_registrant(
            row_id, str(registrant_id), join_url, practice_id=practice.id,
        )
    return join_url or _https_or_none(meeting.shared_join_url)


async def _record_guest_registrant(
    row_id: UUID, registrant_id: str, join_url: str | None, *, practice_id: UUID,
) -> None:
    """Write a minted registrant into its ZoomGuestName row, in its own
    short transaction -- the caller's was committed before the Zoom call.
    Guarded on zoom_registrant_id IS NULL, so a double submit keeps the
    first. Never raises: the entry already happened."""
    try:
        async with get_session_factory()() as session:
            await session.execute(
                update(ZoomGuestName)
                .where(
                    ZoomGuestName.id == row_id,
                    ZoomGuestName.zoom_registrant_id.is_(None),
                )
                .values(zoom_registrant_id=registrant_id, join_url=join_url)
            )
            await session.commit()
    except Exception:
        logger.exception(
            "zoom_guest_registrant_record_failed",
            practice_id=str(practice_id),
        )
