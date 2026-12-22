# =============================================================================
# VELO Backend -- Booking Service (Phase 5.1+5.2+5.3+5.4+6.5+6.7, Backlog)
# =============================================================================
#
# Business logic for booking create, cancel, attendance, finalize,
# and user-facing list/detail endpoints (Frontend Backlog).
#
# STATE MACHINE:
#   pending   -> confirmed, cancelled
#   confirmed -> attended, no_show, cancelled
#   attended  -> (terminal)
#   no_show   -> (terminal)
#   cancelled -> (terminal)
#
# ATTENDANCE + LIFECYCLE (Phase 5.4; Batch 1 -- time-driven, no manual path):
#   join_booking:           sets joined_at (status stays confirmed)
#   leave_booking:          sets left_at (requires joined_at)
#   auto_start_practice:    scheduled -> live once the start time has passed
#                           (system actor; called by the autofinalizer worker)
#   auto_finalize_practice: scheduled/live -> completed once the end has passed
#                           confirmed + (joined_at OR PRE check-in) -> attended
#                           confirmed + neither                     -> no_show
#                           (system actor; shared core _finalize_practice_core)
#
# PURCHASES (Phase 6.4):
#   create_booking:         creates Purchase + double-entry ledger (always, even free)
#   auto_finalize_practice: finalizes Purchases (unfreeze + commission)
#
# PROMO CODES (Phase 6.7 Batch 4):
#   create_booking: optional promo param, passed to create_purchase_for_booking.
#   Promo validation happens in the caller (router or purchase_router).
#
# CANCELLATION POLICY (Phase 6.5):
#   cancel_booking now handles refunds based on deadline:
#     > cancellation_deadline_hours before practice -> 100% refund
#     <= cancellation_deadline_hours before practice -> 0% refund (early finalize)
#   Both paths produce double-entry ledger entries (even for free practices).
#
# PARTICIPANT COUNT (Frontend Backlog A-03):
#   recalculate_participants() updates Practice.current_participants
#   after every booking status change.
#
# CAPACITY:
#   Checked via COUNT of active bookings, not current_participants (TD-034).
#
# WAITLIST (Phase 5.3):
#   After cancelling a booking, process_waitlist is called.
#
# SESSION RULES:
#   No session.commit() here (P-01). Router handles flush + refresh.
#
# B-05: list_user_bookings uses subquery pattern for count (same as
#   list_user_checkins in diary/checkins_service.py). Eliminates parallel
#   count_base query that required manual filter duplication.
# =============================================================================

from datetime import datetime, timedelta, timezone
from typing import TYPE_CHECKING
from uuid import UUID

import structlog
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.comms import comms_request
from app.core.config import settings
from app.core.exceptions import (
    BadRequestError,
    ConflictError,
    NotFoundError,
)
from app.core.instance_settings import read_instance_settings
from app.modules.bookings.models import Booking, BookingStatus
from app.modules.bookings.outcome_models import SessionOutcome
from app.modules.bookings.outcome_service import record_session_outcome
from app.modules.payments.models import Purchase
from app.modules.payments.purchase import (
    create_purchase_for_booking,
    finalize_purchases,
)
from app.modules.payments.refund import (
    early_finalize_booking,
    refund_booking,
)
from app.modules.payments.service import lock_people
from app.modules.practices.audience_service import (
    assert_viewer_can_access_practice,
    lock_school_member_key_share,
)
from app.modules.practices.models import Practice, PracticeStatus, PracticeType
from app.modules.promos.models import Promo
from app.modules.users.models import User

if TYPE_CHECKING:
    # Type-only import: the runtime import lives inside get_attendance to keep
    # the bookings -> diary dependency one-way (diary imports from bookings).
    from app.modules.diary.models import Checkin

logger = structlog.get_logger()

# Statuses that count toward capacity (for overbooking prevention).
_ACTIVE_BOOKING_STATUSES = {
    BookingStatus.PENDING.value,
    BookingStatus.CONFIRMED.value,
}

# Statuses from which cancellation is allowed.
_CANCELLABLE_STATUSES = {
    BookingStatus.PENDING.value,
    BookingStatus.CONFIRMED.value,
}

# Practice statuses that allow user check-in.
_JOINABLE_PRACTICE_STATUSES = {
    PracticeStatus.SCHEDULED.value,
    PracticeStatus.LIVE.value,
}

# Practice statuses that allow finalization.
_FINALIZABLE_PRACTICE_STATUSES = {
    PracticeStatus.SCHEDULED.value,
    PracticeStatus.LIVE.value,
}

# Statuses that count toward current_participants (display count).
# Different from _ACTIVE_BOOKING_STATUSES which includes pending
# for capacity checks. This counts who is actually "in" the practice.
# Consistent with Semaphore 3.4.
_PARTICIPANT_STATUSES = {
    BookingStatus.CONFIRMED.value,
    BookingStatus.ATTENDED.value,
}


async def _get_active_booking_count(
    session: AsyncSession,
    practice_id: UUID,
) -> int:
    """Count active bookings for a practice (TD-034)."""
    stmt = (
        select(func.count(Booking.id))
        .where(
            Booking.practice_id == practice_id,
            Booking.status.in_(_ACTIVE_BOOKING_STATUSES),
        )
    )
    result = await session.execute(stmt)
    return result.scalar_one()


async def recalculate_participants(
    practice_id: UUID,
    session: AsyncSession,
) -> int:
    """Recalculate and update Practice.current_participants.

    Counts bookings with status IN (confirmed, attended).
    Uses FOR UPDATE on Practice to prevent concurrent cached writes.

    This is the ONLY correct way to update current_participants.
    Analogous to balance recalculation in payments/service.py.

    Called after every booking status change, each time after the caller
    has locked this practice's row in the same transaction:
      - create_booking (bookings/service.py)
      - cancel_booking (bookings/service.py)
      - auto_finalize_practice (bookings/service.py, via _finalize_practice_core)
      - confirm_waitlist (waitlist/service.py)
      - refund_all_bookings_for_practice (payments/refund.py)
      - block_student (masters/groups_service.py)
      - _close_school_practices_to (schools/service.py)

    Returns the new participant count.
    """
    count_stmt = (
        select(func.count(Booking.id))
        .where(
            Booking.practice_id == practice_id,
            Booking.status.in_(_PARTICIPANT_STATUSES),
        )
    )
    result = await session.execute(count_stmt)
    count = result.scalar_one()

    # Lock practice row and update cached field.
    # Same pattern as balance recalculation (payments/service.py).
    #
    # populate_existing (BE-363): the object is refreshed from the locked
    # row. Every caller already holds the practice in this session, and
    # SQLAlchemy writes the column only when the new count differs from
    # the object's value -- an object loaded before another transaction
    # moved the count, whose new count happens to equal its old value,
    # would send no UPDATE and leave that other value in the cache. The
    # session autoflushes before the SELECT, so nothing of the object not
    # yet written (the status _finalize_practice_core sets) is lost.
    practice = await session.get(
        Practice, practice_id, with_for_update=True, populate_existing=True,
    )
    if practice is not None:
        practice.current_participants = count
        await session.flush()

    logger.info(
        "participants_recalculated",
        practice_id=str(practice_id),
        current_participants=count,
    )

    return count


async def create_booking(
    user: User,
    practice_id: UUID,
    session: AsyncSession,
    promo: Promo | None = None,
) -> Booking:
    """Book a user into a practice.

    Validates:
    - Practice exists and is in scheduled/live status.
    - User is not the practice owner.
    - Practice is not full.
    - No active booking already exists (IntegrityError -> 409).

    Phase 6.7: optional promo for discount calculation.

    Uses begin_nested() (SAVEPOINT) to catch IntegrityError
    on the partial unique index without killing the outer transaction.

    K2 (BE-79): the viewer's member row in the practice's school is taken
    FOR KEY SHARE before the practice (lock_school_member_key_share), so
    a concurrent school block either sees this booking under its own
    practice lock and cancels it, or commits first and the gate below
    refuses with blocked_in_school.
    """
    await lock_school_member_key_share(user.id, practice_id, session)
    # populate_existing (BE-363): every check below, and the price the
    # purchase takes, read the row as it stands under the lock. With a
    # promo code both routes load the practice into this session before
    # (bookings/router.py, payments/purchase_router.py, for validate_promo),
    # and a locking SELECT of an object the session already holds takes
    # the lock but keeps the attributes as first loaded: a practice
    # cancelled in between would be booked, and a price changed in
    # between (the first booking -- CQ-05) paid at the old one. The lock
    # is the same; the session autoflushes before the SELECT.
    stmt = (
        select(Practice)
        .where(Practice.id == practice_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    result = await session.execute(stmt)
    practice = result.scalar_one_or_none()

    if not practice:
        raise NotFoundError("Practice not found")

    # BE-368: a «Личная» -- whoever it does not exist for gets its 404
    # FIRST, before any answer that would tell its status or its time;
    # whoever sees it and is not its addressee (the holder of its link,
    # before the master's decision) asks, never books: 409 not_addressee.
    if (
        practice.practice_type == PracticeType.ONE_ON_ONE.value
        and practice.master_id != user.id
    ):
        await assert_viewer_can_access_practice(user.id, practice, session)
        if practice.addressee_user_id != user.id:
            raise ConflictError(
                "Only its addressee books a one_on_one practice",
                code="not_addressee",
            )

    if practice.status not in _JOINABLE_PRACTICE_STATUSES:
        raise BadRequestError("Practice is not available for booking")

    # Time guard: a practice that has already started can no longer be booked.
    # The public feed (practices/listing_service.py list_public_practices) hides
    # started/past practices, but the booking endpoints are reachable directly
    # by practice_id (e.g. opening a practice from "my bookings" history or a
    # deep link), so the feed filter is not enough. This is the single choke
    # point both POST /bookings and POST /practices/{id}/purchase go through,
    # so the guard here covers both paths. Threshold is the start
    # (scheduled_at), matching the feed. The status check above does not catch
    # this: a practice can still be `scheduled` past its start time when the
    # master never finalized it and the auto-finalizer has not run yet.
    if practice.scheduled_at <= datetime.now(timezone.utc):
        raise BadRequestError(
            "Cannot book a practice that has already started"
        )

    if practice.master_id == user.id:
        raise BadRequestError("Cannot book your own practice")

    # P5 (PROMPT №594, the carried seam from P1): reject a viewer blocked by
    # this practice's master, or outside its configured audience. Shared
    # with confirm_waitlist (waitlist/service.py, the OTHER booking-creation
    # path) and upsert_checkin (diary/checkins_service.py) -- one predicate,
    # not reimplemented per call site.
    await assert_viewer_can_access_practice(user.id, practice, session)

    active_count = await _get_active_booking_count(session, practice_id)
    # max_participants=None means unlimited capacity -- skip the check.
    if (
        practice.max_participants is not None
        and active_count >= practice.max_participants
    ):
        # F-03: unique code so frontend can switch on e.code instead of
        # string-matching the human-readable message.
        raise BadRequestError("Practice is full", code="practice_full")

    booking = Booking(
        practice_id=practice_id,
        user_id=user.id,
        status=BookingStatus.CONFIRMED.value,
    )
    session.add(booking)

    try:
        async with session.begin_nested():
            await session.flush()
    except IntegrityError:
        raise ConflictError(
            "Already booked for this practice"
        ) from None

    # Double-entry purchase (always, even for free practices).
    # Phase 6.7: pass promo for discount calculation.
    purchase = await create_purchase_for_booking(
        booking=booking,
        practice=practice,
        user=user,
        session=session,
        promo=promo,
    )

    # Update cached participant count (Frontend Backlog A-03).
    await recalculate_participants(practice_id, session)

    logger.info(
        "booking_created",
        booking_id=str(booking.id),
        purchase_id=str(purchase.id),
        practice_id=str(practice_id),
        user_id=str(user.id),
        status=booking.status,
        paid_cents=purchase.paid_cents,
        promo_code=promo.code if promo else None,
    )

    # Everything a confirmed booking owes besides itself -- the diary row,
    # booking.confirmed, the reminder series -- in ONE place, shared with
    # the waitlist path (BE-174).
    await announce_booking_confirmed(
        session, booking=booking, practice=practice, user=user,
        purchase=purchase,
    )

    # E21 step E: create the Zoom registrant for this booking. Best-effort,
    # never raises, never blocks -- if the meeting isn't active yet or the
    # Zoom call fails, the booking above has ALREADY succeeded; the
    # registrant is queued for the retry poller (PROMPT №520 amendment,
    # restated explicitly: not softened into "usually"). Lazy import, same
    # one-way-dependency pattern as diary above.
    from app.modules.zoom.service import create_registrant_for_booking
    await create_registrant_for_booking(booking, user, session)

    return booking


async def announce_booking_confirmed(
    session: AsyncSession,
    *,
    booking: Booking,
    practice: Practice,
    user: User,
    purchase: Purchase,
) -> None:
    """Everything a CONFIRMED booking owes besides its own row (BE-174).

    The diary row on the booker's timeline, booking.confirmed to the
    booker, and the reminder series anchored at practice.scheduled_at --
    all in the caller's transaction, so they exist exactly when the
    booking commits (ID-2). Audience expansion is velo's (ID-4): the
    booker is right here.

    TWO PATHS CONFIRM A BOOKING and both call this: create_booking (a
    plain booking) and waitlist/service.py confirm_waitlist (a held spot
    taken). They used to carry a copy each, and the copies had drifted:
    the waitlist one sent booking.confirmed without {paid_amount}, so
    comms printed the stored text for it (comms 3.10.0), and projected no
    diary row at all. One function is what keeps them one.

    `purchase` is the one create_purchase_for_booking made for this
    booking; {paid_amount} is what it charged, in the instance's currency, as the wallet
    texts write amounts.

    Lazy imports keep the dependency one-way (bookings -> diary, masters,
    events) and avoid an import cycle, the pattern this module already
    used for each of them.
    """
    from app.core.events.notify import emit_notification
    from app.core.events.reminders import (
        BOOKED_ACT,
        booking_correlation,
        format_event_time,
        schedule_booking_reminders,
    )
    from app.modules.diary.projections import project_booking_confirmed
    from app.modules.masters.service import get_master_display_name

    master_name = await get_master_display_name(practice.master_id, session)
    await project_booking_confirmed(
        session,
        booking=booking,
        practice=practice,
        master_name=master_name,
        occurred_at=booking.created_at,
    )

    when_text = format_event_time(practice.scheduled_at, user.timezone)
    await emit_notification(
        session,
        idempotency_key=f"booking-confirmed:{booking.id}",
        type="booking.confirmed",
        target_type="user",
        target_value=str(user.id),
        # BE-171: revocable when the booking ends (revoke_booking_state).
        correlation=booking_correlation(str(booking.id)),
        action_data={
            "action": "open_practice",
            "params": {"practice_id": str(practice.id)},
            "practice_title": practice.title,
            "master_name": master_name,
            "scheduled_at": when_text,
            "paid_amount": f"{purchase.paid_cents / 100:.2f}",
        },
    )
    await schedule_booking_reminders(
        session,
        booking_id=str(booking.id),
        user_id=str(user.id),
        practice_id=str(practice.id),
        practice_title=practice.title,
        master_name=master_name,
        scheduled_at=practice.scheduled_at,
        act=BOOKED_ACT,
        timezone=user.timezone,
    )


async def skip_checkin(
    booking_id: UUID,
    user: User,
    session: AsyncSession,
) -> Booking:
    """Persist the user's choice to skip their PRE check-in for this booking.

    Sets booking.checkin_skipped = True so the dashboard banner / check-in
    prompt stays hidden across sessions and devices (was client-only before).
    Owner-only (P-08: 404 not 403 to avoid revealing booking existence).
    Idempotent: re-skipping an already-skipped booking is a no-op.
    """
    stmt = select(Booking).where(Booking.id == booking_id)
    booking = (await session.execute(stmt)).scalar_one_or_none()

    if not booking:
        raise NotFoundError("Booking not found")

    # P-08: 404 not 403 to avoid revealing booking existence.
    if booking.user_id != user.id:
        raise NotFoundError("Booking not found")

    booking.checkin_skipped = True
    return booking


async def cancel_booking(
    booking_id: UUID,
    user: User,
    session: AsyncSession,
    reason: str | None = None,
) -> Booking:
    """Cancel a booking with refund policy enforcement.

    Only the booking owner can cancel. Only pending/confirmed
    bookings can be cancelled.

    Refund policy (Phase 6.5):
    - Cancel > cancellation_deadline_hours before practice:
      100% refund (Purchase -> REFUNDED).
    - Cancel <= cancellation_deadline_hours before practice:
      0% refund, early finalize (Purchase -> COMPLETED,
      master keeps money minus commission).

    Both paths create double-entry ledger entries, even for
    free practices (zero-amount entries as proof of path).

    After cancellation, triggers waitlist processing to notify
    the next waiting user (Phase 5.3).

    Uses FOR UPDATE to prevent concurrent cancellation (P-12).

    T-13 (PROMPT №727): locks Practice BEFORE Booking -- NOT the reverse.
    This used to lock Booking first and Practice only later (inside
    recalculate_participants), the exact mirror image of the order the Zoom
    report poller uses on the SAME two tables (report_poller.py's
    _process_one locks Practice, then ingest_report_for_meeting/
    apply_legacy_proxy_fallback lock Booking rows). That inversion was a
    genuine deadlock precondition, not a theoretical one: a CONFIRMED
    booking on a COMPLETED practice is a normal, non-transient state
    whenever a real Zoom meeting is involved -- _finalize_practice_core
    defers exactly these bookings, left unflipped, for the poller to decide
    later (see its zoom_tracked branch) -- so cancel_booking and the poller
    could genuinely race the same Practice + Booking rows in opposite lock
    order. Now matches the order already established by create_booking
    (above, in this file) and confirm_waitlist (waitlist/service.py's own
    W1 fix, same peek-then-lock-the-parent-first shape copied here).
    """
    # Peek the practice_id unlocked -- the booking itself is not loaded yet,
    # so nothing is locked prematurely by this. NotFoundError here means the
    # booking id itself does not exist, same case the old code raised on.
    practice_id_stmt = select(Booking.practice_id).where(Booking.id == booking_id)
    practice_id = (await session.execute(practice_id_stmt)).scalar_one_or_none()
    if practice_id is None:
        raise NotFoundError("Booking not found")

    # Lock Practice FIRST. Reused below for the refund/early-finalize
    # deadline check and the T-13 completed-practice guard -- no second,
    # now-redundant unlocked read. recalculate_participants (further down)
    # re-locks the same already-held row later in this same transaction;
    # that is a no-op re-acquisition in Postgres, not a second lock, and
    # create_booking above already does the identical thing.
    practice_stmt = select(Practice).where(Practice.id == practice_id).with_for_update()
    practice = (await session.execute(practice_stmt)).scalar_one_or_none()
    if not practice:
        raise NotFoundError("Practice not found")

    stmt = (
        select(Booking)
        .where(Booking.id == booking_id)
        .with_for_update()
    )
    result = await session.execute(stmt)
    booking = result.scalar_one_or_none()

    if not booking:
        raise NotFoundError("Booking not found")

    # P-08: 404 not 403 to avoid revealing booking existence.
    if booking.user_id != user.id:
        raise NotFoundError("Booking not found")

    if booking.status not in _CANCELLABLE_STATUSES:
        raise BadRequestError(
            f"Cannot cancel booking in status "
            f"{booking.status}"
        )

    # T-13 (PROMPT №727): reachable, not hypothetical -- a Zoom-tracked
    # practice's still-CONFIRMED bookings are left exactly as CONFIRMED at
    # practice completion (bookings/service.py's zoom_tracked branch,
    # _finalize_practice_core), awaiting the report poller's decision.
    # _finalize_practice_core ALSO unconditionally finalizes every purchase
    # for the practice at that same moment (money settlement was never
    # gated on the attendance verdict). So without this guard, cancelling
    # here would flip booking.status to CANCELLED -- silently pre-empting
    # whatever the poller was about to decide -- while refund_booking/
    # early_finalize_booking's own idempotency guard (purchase.status !=
    # PENDING) would silently no-op the money side, since the purchase is
    # already COMPLETED. The booking would end up CANCELLED with no refund
    # and no reversal of the master's already-settled payout: a confusing,
    # incorrect state, not merely a race. The event already happened; it is
    # not the user's to retroactively un-happen.
    if practice.status == PracticeStatus.COMPLETED.value:
        raise BadRequestError(
            "Cannot cancel a booking for a practice that has already completed",
            code="practice_completed",
        )

    booking.status = BookingStatus.CANCELLED.value
    booking.cancelled_at = datetime.now(timezone.utc)
    booking.cancellation_reason = reason

    # Fix 2.3: scheduled_at is NOT NULL in the model, but guard against
    # incomplete ORM objects (e.g. partial loads in tests). Treat missing
    # scheduled_at as early cancel (full refund) -- the safe default.
    if practice.scheduled_at is None:
        logger.warning(
            "cancel_booking_missing_scheduled_at",
            booking_id=str(booking_id),
            practice_id=str(booking.practice_id),
        )
        await refund_booking(
            booking=booking,
            practice=practice,
            session=session,
        )
        await record_session_outcome(
            session, booking, practice, SessionOutcome.NOT_BILLABLE,
        )
    else:
        # The deadline of THIS moment (the instance's settings, BE-360): a
        # booking made under another value is judged by the one standing.
        instance = await read_instance_settings(session)
        deadline = practice.scheduled_at - timedelta(
            hours=instance.cancellation_deadline_hours,
        )
        now = datetime.now(timezone.utc)

        if now < deadline:
            # Early cancel: full refund.
            await refund_booking(
                booking=booking,
                practice=practice,
                session=session,
            )
            # BE-245: the same branch of the same deadline as the money.
            await record_session_outcome(
                session, booking, practice, SessionOutcome.NOT_BILLABLE,
            )
            logger.info(
                "booking_cancelled_with_refund",
                booking_id=str(booking_id),
                user_id=str(user.id),
                reason=reason,
            )
        else:
            # Late cancel: master keeps the money (early finalize).
            await early_finalize_booking(
                booking=booking,
                practice=practice,
                session=session,
            )
            await record_session_outcome(
                session, booking, practice, SessionOutcome.LATE_CANCEL,
            )
            logger.info(
                "booking_cancelled_no_refund",
                booking_id=str(booking_id),
                user_id=str(user.id),
                reason=reason,
            )

    # Update cached participant count (Frontend Backlog A-03).
    await recalculate_participants(booking.practice_id, session)

    # Phase 5.3: Notify next waiting user in the queue.
    from app.modules.waitlist.service import process_waitlist
    await process_waitlist(booking.practice_id, session)

    # Diary feed: project "user cancelled their booking" onto the timeline.
    # occurred_at is the cancellation instant (set above). Lazy import keeps
    # the dependency one-way (bookings -> diary).
    from app.modules.diary.projections import project_booking_cancelled
    from app.modules.masters.service import get_master_display_name
    master_name = await get_master_display_name(practice.master_id, session)
    await project_booking_cancelled(
        session,
        booking=booking,
        practice=practice,
        master_name=master_name,
        occurred_at=booking.cancelled_at,
    )

    # Comms (T1, dictionary §2): booking.cancelled_by_user is
    # addressed to the MASTER (velo expands the audience, ID-4), and
    # the booker's pending reminder series is cancelled by its
    # "booking:<id>" envelope correlation -- both in the cancellation's
    # own transaction. BE-171: FIRST the booking's undelivered state is
    # revoked -- the student's "you're booked", the master's "checked in"
    # -- so the cancellation is the last word the master gets about it.
    from app.core.events.notify import emit_notification
    from app.core.events.reminders import (
        cancel_booking_reminders,
        format_event_time,
        revoke_booking_state,
    )
    await revoke_booking_state(session, booking_id=str(booking.id))
    await emit_notification(
        session,
        idempotency_key=f"booking-cancelled:{booking.id}",
        type="booking.cancelled_by_user",
        target_type="user",
        target_value=str(practice.master_id),
        action_data={
            "action": "open_practice",
            "params": {"practice_id": str(booking.practice_id)},
            "practice_title": practice.title,
            "scheduled_at": (
                format_event_time(practice.scheduled_at, practice.timezone)
                if practice.scheduled_at is not None
                else ""
            ),
        },
    )
    await cancel_booking_reminders(
        session,
        booking_id=str(booking.id),
        user_id=str(booking.user_id),
    )

    # E21 step E: registrant cancel. Our own row's status is the authority
    # regardless of Zoom's outcome; since BE-96 no Zoom HTTP happens here --
    # the Zoom-side cancel is queued and made by the retry poller after
    # commit (see cancel_registrant_for_booking, and its KNOWN CEILING for
    # the one race in which this transaction still waits on a Zoom call).
    from app.modules.zoom.service import cancel_registrant_for_booking
    await cancel_registrant_for_booking(booking, session)

    return booking


# ===================================================================
# Phase 5.4: Attendance
# ===================================================================


async def join_booking(
    booking_id: UUID,
    user: User,
    session: AsyncSession,
) -> Booking:
    """Mark user as joined (check-in).

    Sets joined_at timestamp. Status stays confirmed -- the
    transition to attended happens at finalize.

    Validates:
    - Booking exists and belongs to user (P-08).
    - Status is confirmed.
    - Practice is in joinable state (scheduled/live).
    - Not already joined (409).

    Uses FOR UPDATE (P-12).
    """
    stmt = (
        select(Booking)
        .where(Booking.id == booking_id)
        .with_for_update()
    )
    result = await session.execute(stmt)
    booking = result.scalar_one_or_none()

    if not booking:
        raise NotFoundError("Booking not found")

    if booking.user_id != user.id:
        raise NotFoundError("Booking not found")

    if booking.status != BookingStatus.CONFIRMED.value:
        raise BadRequestError(
            "Can only join a confirmed booking"
        )

    if booking.joined_at is not None:
        raise ConflictError("Already joined")

    # Check practice is in joinable state.
    practice_stmt = (
        select(Practice)
        .where(Practice.id == booking.practice_id)
    )
    practice = (
        await session.execute(practice_stmt)
    ).scalar_one()

    if practice.status not in _JOINABLE_PRACTICE_STATUSES:
        raise BadRequestError("Cannot join this practice")

    booking.joined_at = datetime.now(timezone.utc)

    logger.info(
        "booking_joined",
        booking_id=str(booking_id),
        user_id=str(user.id),
        practice_id=str(booking.practice_id),
    )

    return booking


async def leave_booking(
    booking_id: UUID,
    user: User,
    session: AsyncSession,
) -> Booking:
    """Mark user as left.

    Sets left_at timestamp. Requires joined_at to be set.

    Validates:
    - Booking exists and belongs to user (P-08).
    - joined_at is set (400 if not).
    - left_at is not already set (409).

    Uses FOR UPDATE (P-12).
    """
    stmt = (
        select(Booking)
        .where(Booking.id == booking_id)
        .with_for_update()
    )
    result = await session.execute(stmt)
    booking = result.scalar_one_or_none()

    if not booking:
        raise NotFoundError("Booking not found")

    if booking.user_id != user.id:
        raise NotFoundError("Booking not found")

    if booking.joined_at is None:
        raise BadRequestError(
            "Cannot leave without joining first"
        )

    if booking.left_at is not None:
        raise ConflictError("Already left")

    booking.left_at = datetime.now(timezone.utc)

    logger.info(
        "booking_left",
        booking_id=str(booking_id),
        user_id=str(user.id),
        practice_id=str(booking.practice_id),
    )

    return booking


async def resolve_bookings_via_legacy_proxy(
    bookings: list[Booking],
    practice_id: UUID,
    session: AsyncSession,
) -> list[tuple[UUID, UUID, str]]:
    """Decide a batch of CONFIRMED bookings via the join_at/PRE-checkin
    proxy, tagged attendance_decided_via='legacy_proxy'. THE ONE PLACE that
    knows how the proxy decides -- used both by _finalize_practice_core
    (practices with no active Zoom meeting, decided immediately) and by
    zoom/attendance_service.py's deadline fallback (Zoom-tracked practices
    whose report never arrived in time). Returns (user_id, booking_id,
    status) outcomes for the caller's own diary projection -- this function
    does not project anything itself, since the two callers project at
    different moments (immediately vs. later).

    W-1: presence is proven by a Zoom join OR a PRE check-in. Callers pass
    already FOR-UPDATE-locked, already-CONFIRMED bookings; this does not
    re-check either.
    """
    # Runtime-local import keeps the bookings -> diary dependency one-way.
    from app.modules.diary.models import Checkin, CheckType

    checkin_rows = await session.execute(
        select(Checkin.booking_id).where(
            Checkin.practice_id == practice_id,
            Checkin.check_type == CheckType.PRE.value,
        )
    )
    checked_in_booking_ids = set(checkin_rows.scalars().all())

    outcomes: list[tuple[UUID, UUID, str]] = []
    practice = await session.get(Practice, practice_id) if bookings else None
    for booking in bookings:
        attended = (
            booking.joined_at is not None
            or booking.id in checked_in_booking_ids
        )
        booking.status = (
            BookingStatus.ATTENDED.value if attended else BookingStatus.NO_SHOW.value
        )
        booking.attendance_decided_via = "legacy_proxy"
        # BE-245: the outcome of the session, with its snapshots.
        await record_session_outcome(
            session, booking, practice,
            SessionOutcome.ATTENDED if attended else SessionOutcome.NO_SHOW,
        )
        outcomes.append((booking.user_id, booking.id, booking.status))

    return outcomes


async def _finalize_practice_core(
    practice: Practice,
    session: AsyncSession,
    *,
    actor: str,
) -> Practice:
    """Shared finalization logic -- NO authorization, NO practice loading.

    Caller MUST pass a practice that is already loaded FOR UPDATE and already
    validated to be in a finalizable state (_FINALIZABLE_PRACTICE_STATUSES).
    This is the single source of truth for what "finalizing a practice" means.
    It is reached only through the system auto-close path
    (auto_finalize_practice), invoked by the lifecycle worker once the practice's
    scheduled end has passed (the manual master finalize was removed in Batch 1).
    Keeping one core means attendance, money, and the diary are always settled
    the same way.

    Transitions:
    - NO active Zoom meeting, OR an active meeting created in Zoom STUB mode
      (PROMPT №530, settings.is_zoom_stub -- the test suite's, BE-192):
      confirmed + (joined_at IS NOT NULL OR PRE check-in) -> attended, else
      -> no_show. Decided HERE, immediately, tagged legacy_proxy (unchanged
      from before E21 step F -- covers practices published before Zoom
      shipped, and every stub meeting, since a stub meeting can never
      produce a real report).
    - HAS an active meeting AND real credentials are configured (E21 step
      F): confirmed bookings are DEFERRED -- left exactly as CONFIRMED, NOT
      flipped here, NOT included in this call's diary projection or
      feedback push. They are decided later by zoom/report_poller.py
      (Zoom's report ripens ~15 min after a meeting ends, so deciding at
      THIS moment would almost always just be "not ready yet"), or by that
      module's deadline fallback if Zoom's report never arrives within
      settings.zoom_attendance_decision_deadline_minutes. See
      zoom/attendance_service.py's module docstring for the full mechanism
      this defers to.
    - HAS a meeting of meet that was created (BE-401): DEFERRED the same
      way, decided later by meet's feed (meet/attendance_service.py) after
      the meeting's `closed`, or by the same fallback at the same deadline.
    - Practice status -> completed (UNCONDITIONALLY, regardless of the above)
    - All pending purchases -> completed (unfreeze + commission) --
      UNCONDITIONALLY. Money settlement was never gated on attended/no_show
      in this codebase and E21 does not change that; deferring the
      attendance decision does not defer the money.

    `actor` is logged only (currently always "system") -- it does not change
    behavior. Session rules unchanged (P-01): no commit here.
    """
    practice_id = practice.id

    # Bulk update: confirmed + joined -> attended, else -> no_show.
    bookings_stmt = (
        select(Booking)
        .where(
            Booking.practice_id == practice_id,
            Booking.status == BookingStatus.CONFIRMED.value,
        )
        .with_for_update()
    )
    bookings_result = await session.execute(bookings_stmt)
    bookings = bookings_result.scalars().all()

    # E21 step F: an active Zoom meeting means these bookings' attendance is
    # decided by zoom/report_poller.py, not here. Local import (zoom is a
    # separate bounded context -- one-way dependency, same pattern as the
    # diary/notifications imports elsewhere in this function).
    from app.modules.zoom.models import ZoomMeeting, ZoomMeetingStatus

    zoom_meeting = (
        await session.execute(
            select(ZoomMeeting).where(
                ZoomMeeting.practice_id == practice_id,
                ZoomMeeting.status == ZoomMeetingStatus.ACTIVE.value,
            )
        )
    ).scalar_one_or_none()
    # PROMPT №530: an active meeting created in Zoom STUB mode (the test
    # suite's -- no instance runs the stub, BE-192) can never
    # produce a real attendance report; zoom/report_poller.py would poll
    # forever and the deadline fallback (settings.
    # zoom_attendance_decision_deadline_minutes, 120) would be the ONLY
    # thing that ever decided it -- a two-hour delay on the diary card,
    # accrued hours, practice counts, and feedback eligibility for every
    # single practice, a live regression the deploy battery's green run
    # would not have caught (see test_diary_feed.py's finalize test). A
    # stub meeting still gets created and exercised normally everywhere
    # else (reschedule, retry, registrant creation, report ingestion all
    # stay fully covered by stub mode, per zoom_client.py's own docstring --
    # only THIS decision treats it as untracked). Outside the stub
    # settings.is_zoom_stub is False and the deferral is on.
    zoom_tracked = zoom_meeting is not None and not settings.is_zoom_stub
    # BE-401: a practice on meet whose meeting was created (of any
    # generation -- people may have entered one meet lost since) is decided
    # by meet's feed, or by the fallback at the deadline
    # (meet/attendance_service.py) -- with the option on or off: the decider
    # runs without it. A meeting never created had nobody in it: decided
    # here, as a practice without a meeting.
    from app.modules.meet.service import has_created_meet_meeting

    meet_tracked = await has_created_meet_meeting(practice_id, session)

    attended_count = 0
    no_show_count = 0
    deferred_count = 0
    # Collect (user_id, booking_id, status) for the diary feed projection.
    # We capture the resolved outcome per booking so each booker gets a card
    # showing Done (attended) or "Не состоялась" (no_show). Deferred bookings
    # are NOT added here -- their card is projected later, when decided.
    outcomes: list[tuple[UUID, UUID, str]] = []

    if zoom_tracked or meet_tracked:
        deferred_count = len(bookings)
        logger.info(
            "practice_finalize_attendance_deferred",
            practice_id=str(practice_id),
            platform="meet" if meet_tracked else "zoom",
            deferred_bookings=deferred_count,
        )
    else:
        outcomes = await resolve_bookings_via_legacy_proxy(
            list(bookings), practice_id, session,
        )
        attended_count = sum(
            1 for _, _, status in outcomes if status == BookingStatus.ATTENDED.value
        )
        no_show_count = len(outcomes) - attended_count

    practice.status = PracticeStatus.COMPLETED.value

    # BE-357: the people this transaction writes -- the diary rows of
    # every resolved booking below reference the booker (an FK's KEY
    # SHARE) -- before the ledgers' owners finalize_purchases takes. Taken
    # after the master's profile, that KEY SHARE closed a cycle with a
    # purchase by a participant of another practice of the master (the
    # buyer's row FOR UPDATE, then the profile: purchase.py LOCKS): 40P01.
    # Exactly the outcomes: a booking deferred to Zoom's report is not
    # written here. They are the buyers of the purchases completed below.
    # BE-368: the person of a «Личная»'s request still open -- the worker
    # skipped its start step -- is in the same sorted set: the request
    # expires right below, its hold back to his wallet, before the owners.
    from app.modules.practices import one_on_one_service
    requester_id = await one_on_one_service.open_requester_id(practice, session)
    await lock_people(
        user_ids={
            *(user_id for user_id, _booking_id, _status in outcomes),
            *((requester_id,) if requester_id is not None else ()),
        },
        session=session,
    )
    if requester_id is not None:
        from app.modules.practices.one_on_one_models import (
            OneOnOneRequestStatus,
        )
        await one_on_one_service.end_open_requests(
            practice, OneOnOneRequestStatus.EXPIRED, session,
        )

    # Finalize all purchases: unfreeze + commission (double-entry).
    finalized = await finalize_purchases(
        practice_id=practice_id,
        practice=practice,
        session=session,
    )

    # Update cached participant count (Frontend Backlog A-03).
    # After finalize: attended stays in count, no_show drops out.
    await recalculate_participants(practice_id, session)

    logger.info(
        "practice_finalized",
        practice_id=str(practice_id),
        actor=actor,
        attended=attended_count,
        no_show=no_show_count,
        deferred_to_zoom=deferred_count,
        purchases_finalized=len(finalized),
    )

    # Diary feed: project the finalization outcome onto each booker's
    # timeline (attended -> Done, no_show -> "Не состоялась"). occurred_at is
    # the finalization instant. Lazy import keeps the dependency one-way.
    from app.modules.diary.projections import project_practice_outcome
    from app.modules.masters.service import get_master_display_name
    master_name = await get_master_display_name(practice.master_id, session)
    await project_practice_outcome(
        session,
        practice=practice,
        master_name=master_name,
        outcomes=outcomes,
        occurred_at=datetime.now(timezone.utc),
    )

    # Post-practice feedback nudge (T1, ID-6): practice_outcome
    # schedules prompt.leave_feedback via the comms reminder mechanic
    # (a notification_request with a future scheduled_at), one per
    # just-resolved ATTENDED booking -- velo expands the audience
    # (ID-4; the old engine's target=practice resolver is gone with
    # the module). Deferred (zoom-tracked) bookings never got a nudge
    # on this path before and still do not -- parity kept, noted in
    # the T1 report. prompt.leave_review is deliberately NOT scheduled
    # in v1 (Master-chat 2026-07-28) -- enabling it is one more
    # schedule call right here.
    if attended_count > 0:
        from app.core.events.reminders import schedule_feedback_prompt

        for user_id, _booking_id, status in outcomes:
            if status != BookingStatus.ATTENDED.value:
                continue
            await schedule_feedback_prompt(
                session,
                user_id=str(user_id),
                practice_id=str(practice_id),
                practice_title=practice.title,
            )

    return practice


async def auto_finalize_practice(
    practice_id: UUID,
    session: AsyncSession,
) -> Practice:
    """System path: finalize a practice without a master actor.

    Used by the lifecycle worker for practices whose scheduled end has passed
    (the master no longer closes practices by hand). There is no User and
    no ownership check (the actor is the system: actor_type="system",
    actor_id=None). Authorization is
    intentionally absent -- this function must never be exposed via an
    HTTP route.

    Loads + locks the practice and verifies it is still finalizable (another
    worker tick or a concurrent manual finalize may have closed it first, in
    which case we raise BadRequestError and the caller skips it). Delegates
    settlement to the shared _finalize_practice_core. Session rules unchanged
    (P-01): no commit here -- the worker's session owns the transaction.
    """
    stmt = (
        select(Practice)
        .where(Practice.id == practice_id)
        .with_for_update()
    )
    result = await session.execute(stmt)
    practice = result.scalar_one_or_none()

    if not practice:
        raise NotFoundError("Practice not found")

    if practice.status not in _FINALIZABLE_PRACTICE_STATUSES:
        raise BadRequestError("Practice already finalized")

    return await _finalize_practice_core(practice, session, actor="system")


async def auto_start_practice(
    practice_id: UUID,
    session: AsyncSession,
) -> Practice:
    """System path: move a scheduled practice to live once its start has passed.

    Called by the lifecycle worker (autofinalize.py START phase). There is no
    User and no ownership check -- the actor is the system, mirroring
    auto_finalize_practice (actor_type="system", actor_id=None).
    Authorization is intentionally absent -- this function must
    never be exposed via an HTTP route.

    Loads + locks the practice and verifies it is still `scheduled` and its
    start time has passed (a concurrent tick, cancel or finalize may have moved
    it first, in which case we raise BadRequestError and the caller skips it).
    Only the status changes -- no bookings, money or diary are touched. Session
    rules unchanged (P-01): no commit here -- the worker's session owns the
    transaction.
    """
    stmt = (
        select(Practice)
        .where(Practice.id == practice_id)
        .with_for_update()
    )
    result = await session.execute(stmt)
    practice = result.scalar_one_or_none()

    if not practice:
        raise NotFoundError("Practice not found")

    if practice.status != PracticeStatus.SCHEDULED.value:
        raise BadRequestError("Practice is not in a startable state")

    # Defensive: only go live once the start time has actually passed. The
    # worker's claim query already enforces this, but a direct / test caller
    # might not -- never start a future practice.
    if practice.scheduled_at > datetime.now(timezone.utc):
        raise BadRequestError("Practice start time has not passed yet")

    practice.status = PracticeStatus.LIVE.value
    # BE-368: a «Личная»'s request the master did not decide before the
    # start expires -- the hold back, the person told -- under this lock.
    from app.modules.practices import one_on_one_service
    from app.modules.practices.one_on_one_models import OneOnOneRequestStatus
    await one_on_one_service.end_open_requests(
        practice, OneOnOneRequestStatus.EXPIRED, session,
    )
    return practice


async def get_attendance(
    practice_id: UUID,
    user: User,
    session: AsyncSession,
) -> tuple[
    Practice, list[Booking], dict[UUID, User], dict[UUID, "Checkin"], int,
]:
    """Get attendance list for a practice (master-only), enriched for prep.

    Returns all non-cancelled bookings with attendance data, plus two lookup
    maps the master's prep view needs per participant:
      - users:    user_id -> User, so the router can show a name + avatar
                  instead of a bare user_id.
      - checkins: booking_id -> PRE Checkin, the participant's pre-practice
                  check-in (mood + comment), when they left one.
    ...and unmatched_count: the size of the Zoom unmatched bucket for this
    practice (E21 plan sec 6) -- COUNT only: the bucket's rows are not
    shown to the master, they can be anyone who joined by the link, not a
    participant of his. What he sees of his own participants -- their
    email and companies under the instance's setting -- is BE-397's
    (bookings/client_contacts.py, called by the router). 0 if there's no
    Zoom meeting for this practice at all.

    Both maps are built with one batch query each (id IN (...)), so the
    endpoint stays N+1-free no matter how many participants there are.

    PRIVACY: exposing each participant's PRE check-in to the master is
    intentional and scoped to this practice only. Ownership is enforced
    immediately below (P-08), and the check-in batch is keyed on this
    practice's booking_ids, so no cross-practice data can leak. Global
    check-in privacy (GET /users/me/checkins -- own-only) is untouched.

    Validates:
    - Practice exists and belongs to master (P-08: 404).
    """
    # Local import keeps the bookings -> diary dependency one-way (diary
    # already imports from bookings), same pattern as list_user_bookings.
    from app.modules.diary.checkins_service import get_pre_checkins_for_bookings
    from app.modules.diary.models import Checkin

    practice = await session.get(Practice, practice_id)

    if not practice:
        raise NotFoundError("Practice not found")

    if practice.master_id != user.id:
        raise NotFoundError("Practice not found")

    stmt = (
        select(Booking)
        .where(
            Booking.practice_id == practice_id,
            Booking.status != BookingStatus.CANCELLED.value,
        )
        .order_by(Booking.created_at)
    )
    result = await session.execute(stmt)
    bookings = list(result.scalars().all())

    # Batch-load participants (one query) so the router can render names.
    user_ids = [b.user_id for b in bookings]
    users: dict[UUID, User] = {}
    if user_ids:
        users_result = await session.execute(
            select(User).where(User.id.in_(user_ids))
        )
        users = {u.id: u for u in users_result.scalars().all()}

    # Batch-load PRE check-ins (one query) keyed by booking_id.
    booking_ids = [b.id for b in bookings]
    checkins: dict[UUID, Checkin] = await get_pre_checkins_for_bookings(
        booking_ids, session,
    )

    # E21 step G: unmatched-bucket count for the master's roster (count
    # only, no raw rows -- they can be strangers who joined by the link; see
    # the docstring). Local import keeps
    # the bookings -> zoom dependency one-way, same pattern as diary above.
    from app.modules.zoom.models import ZoomAttendanceSegment, ZoomMeeting

    zoom_meeting = (
        await session.execute(
            select(ZoomMeeting.id).where(ZoomMeeting.practice_id == practice_id)
        )
    ).scalar_one_or_none()
    unmatched_count = 0
    if zoom_meeting is not None:
        unmatched_count = (
            await session.execute(
                select(func.count(ZoomAttendanceSegment.id)).where(
                    ZoomAttendanceSegment.zoom_meeting_id == zoom_meeting,
                    ZoomAttendanceSegment.matched_registrant_row_id.is_(None),
                )
            )
        ).scalar_one()

    return practice, bookings, users, checkins, unmatched_count


# ===================================================================
# Frontend Backlog: list / detail
# ===================================================================


async def companies_of_bookings(
    session: AsyncSession,
    booking_ids: list[UUID],
) -> dict[UUID, UUID | None]:
    """Per booking: the company that pays it -- its purchase's snapshot
    (BE-317, Purchase.company_school_id) -- else None (BE-345).

    One query for the page, none for an empty one. Read through
    Purchase.booking_id, the way the outcome's writer reads the snapshot
    (outcome_service.py _company_of): one road to it in the whole code. A
    booking without a purchase -- written by the seed (scripts/seed.py
    ensure_booking) -- is None, as is one whose buyer pays himself. Shared
    by both lists of the bookings and the booking's detail (bookings/
    router.py), so they cannot disagree; list_user_bookings' row stays as
    it is -- the MCP calendar unpacks it."""
    companies: dict[UUID, UUID | None] = dict.fromkeys(booking_ids)
    if not booking_ids:
        return companies
    rows = await session.execute(
        select(Purchase.booking_id, Purchase.company_school_id).where(
            Purchase.booking_id.in_(booking_ids)
        )
    )
    for booking_id, company_school_id in rows.all():
        companies[booking_id] = company_school_id
    return companies


async def _registrant_link_states(
    booking_ids: list[UUID],
    session: AsyncSession,
) -> dict[UUID, tuple[bool, bool]]:
    """Per booking: (its own registrant has an entry token, True when none
    will come). One query for the page -- the no-N+1 pattern of the diary
    flags in list_user_bookings. Shared by list_user_bookings and
    list_upcoming_bookings so the two dashboard lists cannot disagree.

    Standalone F4: no URL leaves this function any more. The person enters
    through the practice screen's Meeting SDK, and all a list needs is
    whether he CAN -- zoom/service.py's registrant_entry_token, the same
    predicate the resolver's PERSONAL rung and the attendance verdict use.

    role='student' is implicit -- booking_id is NULL for the master's own
    host row (see ZoomRegistrant model docstring).

    PROMPT №563: joined to ZoomMeeting.status == ACTIVE. Without this, a
    registrant row whose token was set while the meeting was active keeps
    reading "ready" after the meeting is deleted outside the normal cancel
    flow (the registrant row is not touched on delete, only the meeting --
    status must be checked here). A booking whose meeting is not active is
    absent from the result and reads (False, False): the meeting's own state
    is on PracticeSummary.zoom_meeting_status, and that is what tells the
    participant why.

    BE-72: the flag is zoom/service.py's link_unavailable_reason, the same
    predicate resolve_zoom_entry answers UNAVAILABLE from, so a list row and
    the practice screen say the same thing about the same registrant.
    """
    # Runtime-local imports keep the bookings -> zoom dependency one-way.
    from app.modules.zoom.models import (
        ZoomMeeting,
        ZoomMeetingStatus,
        ZoomRegistrant,
        ZoomRegistrantStatus,
    )
    from app.modules.zoom.service import (
        link_unavailable_reason,
        registrant_entry_token,
    )

    if not booking_ids:
        return {}
    registrants = (
        await session.execute(
            select(ZoomRegistrant)
            .join(ZoomMeeting, ZoomRegistrant.zoom_meeting_id == ZoomMeeting.id)
            .where(
                ZoomRegistrant.booking_id.in_(booking_ids),
                ZoomRegistrant.status != ZoomRegistrantStatus.CANCELLED.value,
                ZoomMeeting.status == ZoomMeetingStatus.ACTIVE.value,
            )
        )
    ).scalars().all()
    return {
        r.booking_id: (
            registrant_entry_token(r) is not None,
            link_unavailable_reason(r) is not None,
        )
        for r in registrants
    }


async def list_user_bookings(
    user: User,
    session: AsyncSession,
    *,
    status_filter: str | None = None,
    limit: int = 20,
    offset: int = 0,
    scheduled_from: datetime | None = None,
    scheduled_to: datetime | None = None,
) -> tuple[list[tuple[Booking, Practice, bool, bool, bool, bool, bool]], int]:
    """List bookings for a user with practice details (paginated).

    WINDOW (BE-139, the MCP calendar): scheduled_from / scheduled_to bound
    Practice.scheduled_at (inclusive, either may be given alone), and when
    either is given the page is ordered by the practice's time, earliest
    first -- a calendar reads forward in time. Neither given -- which is what
    GET /bookings/me passes -- leaves the query exactly as it was: no bound,
    newest booking first.

    B-05: count derived from base query subquery instead of maintaining
    a parallel count_base with duplicated filter clauses. Same pattern
    as list_user_checkins in diary/checkins_service.py.

    Each row also carries three diary-state flags:
      - has_feedback:   the user already left a feedback for this practice.
      - has_checkin:    the user already did a PRE check-in for this booking.
      - has_reflection: the user already left a no-show reflection for this
                        booking (BE-108).
    They let the screens hide the "оставьте feedback" / "пора на check-in" /
    reflection prompt once done (and stop re-submitting through a stale
    prompt). Computed with set-membership queries over the current page --
    no N+1.

    Returns:
        Tuple of (list of (Booking, Practice, has_feedback, has_checkin,
        zoom_registrant_ready, zoom_registrant_link_unavailable,
        has_reflection) tuples, total count).
    """
    # Local import keeps the bookings -> diary dependency one-way and avoids
    # any import-order surprise (diary.projections imports bookings lazily).
    from app.modules.diary.models import (
        Checkin,
        CheckType,
        Feedback,
        Reflection,
    )
    base = (
        select(Booking, Practice)
        .join(Practice, Booking.practice_id == Practice.id)
        .where(Booking.user_id == user.id)
    )

    if status_filter:
        base = base.where(Booking.status == status_filter)
    if scheduled_from is not None:
        base = base.where(Practice.scheduled_at >= scheduled_from)
    if scheduled_to is not None:
        base = base.where(Practice.scheduled_at <= scheduled_to)
    windowed = scheduled_from is not None or scheduled_to is not None

    # Count via subquery -- filters applied exactly once, no duplication.
    total = (
        await session.execute(
            select(func.count()).select_from(base.subquery())
        )
    ).scalar_one()

    items_stmt = (
        base
        .order_by(
            *(
                (Practice.scheduled_at.asc(), Booking.id.asc())
                if windowed
                else (Booking.created_at.desc(),)
            )
        )
        .limit(limit)
        .offset(offset)
    )
    result = await session.execute(items_stmt)
    page = [(row[0], row[1]) for row in result.all()]

    # Diary-state flags for this page (set membership -- no per-row query).
    practice_ids = [b.practice_id for b, _ in page]
    booking_ids = [b.id for b, _ in page]

    feedback_practice_ids: set[UUID] = set()
    if practice_ids:
        feedback_practice_ids = set(
            (
                await session.execute(
                    select(Feedback.practice_id)
                    .where(
                        Feedback.user_id == user.id,
                        Feedback.practice_id.in_(practice_ids),
                    )
                    .distinct()
                )
            ).scalars().all()
        )

    checkin_booking_ids: set[UUID] = set()
    if booking_ids:
        checkin_booking_ids = set(
            (
                await session.execute(
                    select(Checkin.booking_id)
                    .where(
                        Checkin.booking_id.in_(booking_ids),
                        Checkin.check_type == CheckType.PRE.value,
                    )
                    .distinct()
                )
            ).scalars().all()
        )

    # BE-108: keyed by booking, like has_checkin -- a cancelled earlier
    # booking of the same practice is a row of its own and stays False.
    reflection_booking_ids: set[UUID] = set()
    if booking_ids:
        reflection_booking_ids = set(
            (
                await session.execute(
                    select(Reflection.booking_id)
                    .where(Reflection.booking_id.in_(booking_ids))
                )
            ).scalars().all()
        )

    # T21-1: this user's own registrant entry state per booking (set
    # membership, same no-N+1 pattern as the diary flags above). See
    # _registrant_link_states for the meeting-state join (PROMPT №563) and
    # the BE-72 "nothing to enter with will come" flag.
    link_states = await _registrant_link_states(booking_ids, session)

    items = [
        (
            booking,
            practice,
            booking.practice_id in feedback_practice_ids,
            booking.id in checkin_booking_ids,
            *link_states.get(booking.id, (False, False)),
            booking.id in reflection_booking_ids,
        )
        for booking, practice in page
    ]

    return items, total


async def list_upcoming_bookings(
    user: User,
    session: AsyncSession,
    *,
    limit: int = 10,
) -> list[tuple[Booking, Practice, bool, bool, bool, bool, bool]]:
    """Confirmed bookings that are live-or-upcoming, soonest first.

    Feeds the dashboard «Ближайшая практика» widget. Unlike list_user_bookings
    (paginated by created_at DESC for the full list), this filters to CONFIRMED
    bookings and orders by ``Practice.scheduled_at ASC`` so the client's
    nearest-selection sees the truly-soonest practice -- fixing the >20-bookings
    mis-select, where the nearest widget only saw the newest-BOOKED page.

    "Not ended" is each practice's own end: ``scheduled_at +
    duration_minutes > now`` -- the filter the client applies too
    (nearestBookings.ts: ``now < start + duration_minutes``). Not a bound by
    the longest duration allowed: that one is the instance's setting, an
    admin may lower it on the fly (BE-360), and a practice made under the
    old bound would then drop out of the widget while it is still on.

    Returns the same (Booking, Practice, has_feedback, has_checkin,
    zoom_registrant_ready, zoom_registrant_link_unavailable,
    has_reflection) row shape as list_user_bookings so the router reuses one
    response builder.
    """
    from app.modules.diary.models import Checkin, CheckType, Feedback

    now = datetime.now(timezone.utc)

    stmt = (
        select(Booking, Practice)
        .join(Practice, Booking.practice_id == Practice.id)
        .where(
            Booking.user_id == user.id,
            Booking.status == BookingStatus.CONFIRMED.value,
            Practice.scheduled_at
            + func.make_interval(0, 0, 0, 0, 0, Practice.duration_minutes)
            > now,
        )
        .order_by(Practice.scheduled_at.asc())
        .limit(limit)
    )
    result = await session.execute(stmt)
    page = [(row[0], row[1]) for row in result.all()]

    practice_ids = [b.practice_id for b, _ in page]
    booking_ids = [b.id for b, _ in page]

    feedback_practice_ids: set[UUID] = set()
    if practice_ids:
        feedback_practice_ids = set(
            (
                await session.execute(
                    select(Feedback.practice_id)
                    .where(
                        Feedback.user_id == user.id,
                        Feedback.practice_id.in_(practice_ids),
                    )
                    .distinct()
                )
            ).scalars().all()
        )

    checkin_booking_ids: set[UUID] = set()
    if booking_ids:
        checkin_booking_ids = set(
            (
                await session.execute(
                    select(Checkin.booking_id)
                    .where(
                        Checkin.booking_id.in_(booking_ids),
                        Checkin.check_type == CheckType.PRE.value,
                    )
                    .distinct()
                )
            ).scalars().all()
        )

    link_states = await _registrant_link_states(booking_ids, session)

    return [
        (
            booking,
            practice,
            booking.practice_id in feedback_practice_ids,
            booking.id in checkin_booking_ids,
            *link_states.get(booking.id, (False, False)),
            # has_reflection: this list is CONFIRMED only, and a reflection
            # needs a no_show booking, which never returns to CONFIRMED.
            False,
        )
        for booking, practice in page
    ]


async def get_booking_by_id(
    booking_id: UUID,
    user: User,
    session: AsyncSession,
) -> tuple[Booking, Practice]:
    """Get a single booking with full practice details.

    Access control:
    - Booking owner.
    - Master of the associated practice.

    Returns 404 for non-existent or unauthorized bookings (P-08).
    """
    stmt = (
        select(Booking, Practice)
        .join(Practice, Booking.practice_id == Practice.id)
        .where(Booking.id == booking_id)
    )
    result = await session.execute(stmt)
    row = result.one_or_none()

    if not row:
        raise NotFoundError("Booking not found")

    booking, practice = row[0], row[1]

    # P-08: owner or practice master.
    if booking.user_id != user.id and practice.master_id != user.id:
        raise NotFoundError("Booking not found")

    return booking, practice


# ===================================================================
# REC-1 (PROMPT №618): watch-recording, own booking only
# ===================================================================

# Deliberately NOT practices/service.py's ZOOM_VISIBLE_BOOKING_STATUSES --
# that constant gates the PRE-practice join link and excludes no_show on
# purpose (a no_show never needed to join). This is the opposite side of
# the practice's lifecycle: owner ruling (REC-1) is that entitlement is the
# BOOKING, never attendance, so no_show gets the SAME access as attended.
RECORDING_ELIGIBLE_BOOKING_STATUSES = {
    BookingStatus.CONFIRMED.value,
    BookingStatus.ATTENDED.value,
    BookingStatus.NO_SHOW.value,
}


def is_booking_recording_eligible(booking: Booking, practice: Practice) -> bool:
    """Pure predicate, no DB -- directly unit-testable without a session,
    same shape attendance_service.py's match_report_rows uses for the same
    reason (docstring there explains the pattern)."""
    return (
        booking.status in RECORDING_ELIGIBLE_BOOKING_STATUSES
        and practice.status == PracticeStatus.COMPLETED.value
    )


async def get_booking_recording(
    booking_id: UUID,
    user: User,
    session: AsyncSession,
) -> tuple[str, str | None]:
    """Watch-recording link for a past practice.

    Returns (status, url) -- status is 'available' | 'unavailable' |
    'error', see BookingRecordingResponse's docstring for what each means.

    Raises NotFoundError (P-08) when the booking isn't the caller's own, or
    doesn't yet qualify (still upcoming, or never confirmed/attended/
    no_show) -- an entitlement question, kept OUT of the three-way status:
    the button shouldn't be showing at all in these cases (PracticeDetailView
    gates it client-side too), so there is nothing to render.

    P-08, but narrower than get_booking_by_id above: the practice's MASTER
    is deliberately NOT granted access here (that function's dual
    owner-or-master check does not apply). This is a student-facing "my
    bookings" feature; whether the master needs their own path to the same
    recording is a separate, undecided product question -- the master has
    no independent way to reach it either, since the meeting runs under the
    S2S app's own Zoom user, not the master's own account.
    """
    stmt = (
        select(Booking, Practice)
        .join(Practice, Booking.practice_id == Practice.id)
        .where(Booking.id == booking_id)
    )
    row = (await session.execute(stmt)).one_or_none()
    if not row:
        raise NotFoundError("Booking not found")
    booking, practice = row[0], row[1]

    if booking.user_id != user.id:
        raise NotFoundError("Booking not found")

    if not is_booking_recording_eligible(booking, practice):
        raise NotFoundError("Booking not found")

    from app.modules.zoom.models import ZoomMeeting

    zoom_meeting = (
        await session.execute(
            select(ZoomMeeting).where(ZoomMeeting.practice_id == practice.id)
        )
    ).scalar_one_or_none()
    if zoom_meeting is None or not zoom_meeting.zoom_meeting_id:
        return "unavailable", None

    from app.modules.zoom.service import get_meeting_recording_link
    from app.modules.zoom.zoom_client import ZoomAPIError

    try:
        url = await get_meeting_recording_link(zoom_meeting.zoom_meeting_id)
    except ZoomAPIError as exc:
        logger.warning(
            "booking_recording_zoom_error",
            booking_id=str(booking_id),
            status_code=exc.status_code,
        )
        return "error", None

    if url is None:
        return "unavailable", None
    return "available", url


# ===================================================================
# Profile stats (Screen A: main profile)
# ===================================================================


async def get_user_practice_stats(
    user: User,
    session: AsyncSession,
) -> tuple[int, float]:
    """Aggregate the user's attended-practice stats for the profile screen.

    Returns (practices_attended, hours_attended):
      - practices_attended: count of the user's bookings with status=attended.
      - hours_attended: sum of those practices' duration_minutes / 60,
        rounded to one decimal (mockup shows e.g. "9.5").

    Single ORM query (count + coalesced sum) joined practices<->bookings.
    Only attended bookings count, so the two numbers stay consistent
    (a practice contributes to both the count and the hours, or neither).
    coalesce keeps sum at 0 (not NULL) when the user has no attended
    bookings, so the empty case returns (0, 0.0).
    """
    stmt = (
        select(
            func.count(Booking.id),
            func.coalesce(func.sum(Practice.duration_minutes), 0),
        )
        .join(Practice, Booking.practice_id == Practice.id)
        .where(
            Booking.user_id == user.id,
            Booking.status == BookingStatus.ATTENDED.value,
        )
    )
    result = await session.execute(stmt)
    practices_attended, total_minutes = result.one()

    hours_attended = round(int(total_minutes) / 60, 1)
    return int(practices_attended), hours_attended


async def has_unread_messages(user: User, session: AsyncSession) -> bool:
    """Does this user have any unread chat messages, in ANY of their roles?

    B52 (owner-ruled 2026-08-15, D=C): a COLOUR indicator only (no count)
    for the profile "Сообщения" row, read via THIS stats call so the
    profile screen makes exactly one request -- no new endpoint, no
    per-thread N+1 FROM THE FRONTEND.

    ONE COMMS CALL, not one per thread (T-51). comms aggregates across
    every thread the participant takes part in, so the local pointer
    scan and the parallel fan-out are gone.

    "AS THE STUDENT SIDE" WOULD NOW BE FALSE, and the phrasing is gone
    with the loop that made it true. The old code asked only about
    threads where the caller is the CLIENT; the summary counts all three
    participant roles comms knows -- client, assignee, and DM operator.
    For a student the two are identical (a student cannot be an operator
    of anything), so nothing about this screen changes. For a caller who
    is also a master it is WIDER, and honestly so: the row says "you have
    unread messages", not "your student conversations have unread
    messages".

    Unread state is still not mirrored locally by design (chats/models.py:
    "no unread counters ... those stay in comms and are read through it")
    -- that constraint now costs one round trip instead of N.

    Degrades to False on any comms failure (timeout, 5xx, comms down):
    this endpoint's other two fields (practices/hours attended) are pure
    local aggregates that have never depended on comms, and a chat outage
    must not start breaking the profile's stat cards. An indicator that
    goes dark is honest; one that lies is not.
    """
    try:
        summary = await comms_request(
            "GET",
            f"/api/v1/participants/{user.id}/unread-summary",
        )
        return bool(summary.get("has_unread", False))
    except Exception:
        logger.warning("stats_unread_check_failed", user_id=str(user.id))
        return False
