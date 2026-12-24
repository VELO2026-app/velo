# =============================================================================
# VELO Backend -- writing the outcome of a session (BE-245)
# =============================================================================
#
# record_session_outcome -- the system's write, ONCE per booking
# (INSERT ... ON CONFLICT (booking_id) DO NOTHING): a second writer, a
# re-finalization, a poller after a fallback -- nothing moves, and an admin's
# correction is never overwritten. Called at the six places a booking's fate
# becomes final, each with the outcome its own branch already decided:
#
#   attendance
#     bookings/service.py resolve_bookings_via_legacy_proxy -- the practice
#       finalized without a meeting, and whom no service could tell of:
#       attended/no_show
#     stream/attendance.py -- by the services' reports: attended/no_show
#   cancellation (the booking becomes CANCELLED)
#     bookings/service.py cancel_booking -- in the SAME branch of the deadline
#       as the money: before it an early cancel (refund, not_billable), on or
#       after it a late cancel (the master keeps the money, late_cancel); the
#       deadline is the instance's settings' cancellation_deadline_hours
#       (BE-360), read at the cancellation
#     payments/refund.py refund_all_bookings_for_practice -- the master
#       cancelled the practice: not_billable
#     schools/service.py -- blocked in the school: not_billable
#     masters/groups_service.py -- blocked by the master: not_billable
#
# The snapshots (outcome_models.py header) are taken here, at the outcome.
# The direction and the service kind (BE-318) are the practice's stored
# values, whatever the catalogs say of them now. The segment and the company
# are the booking's purchase's (BE-317): B2B, of that company, when the
# company pays it -- Purchase.company_school_id, decided when the booking was
# made (company_limits/service.py decide_payer) -- else B2C. Not the
# school's membership at the outcome: a company that agreed to pay a
# booking pays it after its employee left it, or after the school was
# opened or deleted; an employee's booking past the limit is B2C although
# he is still the company's.
#
# correct_session_outcome -- an admin's correction: a reason, an audit row
# (from, to, reason) per correction that changes the outcome; the snapshots
# stay. A booking without an outcome yet (its service has not told) is a 409: a
# correction corrects, it does not decide in the system's place.
#
# THE MONEY FOLLOWS THE OUTCOME AIMED AT (BE-336, owner 10.12), whatever the
# outcome was -- a purchase "with money" is one that moved some
# (payments/refund.py purchase_credit > 0; not a purchase the company pays,
# BE-317, nor a free practice):
#   - not_billable, the purchase COMPLETED with money: it is refunded, as an
#     early cancel refunds (refund.py refund_completed_purchase); refused
#     with 409 refund_exceeds_available, nothing written, when the master's
#     or the curator's available balance is below his part. The same
#     not_billable again, on a row corrected before BE-336 without its
#     refund, refunds it: after every correction to not_billable a purchase
#     with money is REFUNDED;
#   - billable (attended, late_cancel, no_show), the purchase REFUNDED with
#     money: refused, 409 outcome_money_refunded -- the money went back to
#     the person; taking it again without his action, or a billable session
#     without money, the owner rejected;
#   - else, the money stays as it is.
# A purchase PENDING never meets an outcome: every writer of an outcome
# writes it with the purchase's completion or refund, in one transaction.
#
# LOCKS: the outcome's row, the purchase, then the refund's (the buyer's
# row, the ledgers' owners -- refund.py D) -- a second correction of the
# booking waits on the outcome's row and finds what the first left.
#
# No back-fill: outcomes begin with the rollout (owner, BE-245) -- a late
# cancel of a free practice in the past cannot be told from an early one.
# =============================================================================
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.audit import record_audit
from app.core.exceptions import ConflictError, NotFoundError
from app.modules.bookings.models import Booking
from app.modules.bookings.outcome_models import (
    DecidedBy,
    Segment,
    SessionOutcome,
    SessionOutcomeRow,
)
from app.modules.payments.models import Purchase, PurchaseStatus
from app.modules.payments.refund import purchase_credit, refund_completed_purchase
from app.modules.practices.models import Practice
from app.modules.users.models import User


async def _company_of(session: AsyncSession, booking: Booking) -> UUID | None:
    """The company that pays the booking -- its purchase's snapshot -- else
    None (module header)."""
    return await session.scalar(
        select(Purchase.company_school_id).where(Purchase.booking_id == booking.id)
    )


def _direction_of(practice: Practice) -> str | None:
    taxonomy = (practice.data or {}).get("taxonomy") or {}
    direction = taxonomy.get("direction")
    return direction if isinstance(direction, str) and direction else None


async def record_session_outcome(
    session: AsyncSession,
    booking: Booking,
    practice: Practice,
    outcome: SessionOutcome,
) -> None:
    """The system's outcome of `booking`, with its snapshots -- once."""
    company = await _company_of(session, booking)
    await session.execute(
        pg_insert(SessionOutcomeRow)
        .values(
            booking_id=booking.id,
            practice_id=practice.id,
            user_id=booking.user_id,
            master_id=practice.master_id,
            school_id=company,
            segment=(Segment.B2B if company else Segment.B2C).value,
            direction=_direction_of(practice),
            service_kind=practice.service_kind,
            session_at=practice.scheduled_at,
            outcome=SessionOutcome(outcome).value,
            decided_by=DecidedBy.SYSTEM.value,
        )
        .on_conflict_do_nothing(index_elements=["booking_id"])
    )


async def correct_session_outcome(
    session: AsyncSession,
    booking_id: UUID,
    outcome: SessionOutcome,
    reason: str,
    admin: User,
) -> SessionOutcomeRow:
    """An admin's correction of an existing outcome, its money following
    the outcome aimed at (module header). The same outcome again writes no
    row and no audit -- it can still refund (module header)."""
    if await session.get(Booking, booking_id) is None:
        raise NotFoundError("Booking not found")
    row = (
        await session.execute(
            select(SessionOutcomeRow)
            .where(SessionOutcomeRow.booking_id == booking_id)
            .with_for_update()
        )
    ).scalar_one_or_none()
    if row is None:
        raise ConflictError(
            "This booking has no outcome yet -- a correction corrects one",
            code="outcome_not_decided",
        )
    target = SessionOutcome(outcome).value
    purchase = (
        await session.execute(
            select(Purchase)
            .where(Purchase.booking_id == booking_id)
            .with_for_update()
        )
    ).scalar_one_or_none()
    with_money = purchase is not None and await purchase_credit(purchase, session) > 0
    if target == SessionOutcome.NOT_BILLABLE.value:
        if with_money and purchase.status == PurchaseStatus.COMPLETED.value:
            await refund_completed_purchase(
                purchase=purchase, admin=admin, session=session,
            )
    elif with_money and purchase.status == PurchaseStatus.REFUNDED.value:
        raise ConflictError(
            "The money of this booking went back to the person: it cannot "
            "be made billable",
            code="outcome_money_refunded",
        )
    if row.outcome == target:
        return row
    before = row.outcome
    row.outcome = target
    row.decided_by = DecidedBy.ADMIN.value
    row.reason = reason
    await session.flush()
    await record_audit(
        event="session_outcome_corrected",
        actor_id=admin.id,
        actor_type="admin",
        target_type="booking",
        target_id=booking_id,
        data={"from": before, "to": row.outcome, "reason": reason},
        session=session,
    )
    return row
