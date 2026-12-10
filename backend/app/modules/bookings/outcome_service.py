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
#       finalized without Zoom, and Zoom's deadline fallback: attended/no_show
#     zoom/attendance_service.py -- Zoom's report: attended/no_show
#   cancellation (the booking becomes CANCELLED)
#     bookings/service.py cancel_booking -- in the SAME branch of the deadline
#       as the money: before it an early cancel (refund, not_billable), on or
#       after it a late cancel (the master keeps the money, late_cancel); the
#       deadline is settings.cancellation_deadline_hours, the passport's
#       CANCELLATION_DEADLINE_HOURS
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
# (from, to, reason) per correction; the snapshots stay. A booking without an
# outcome yet (Zoom has not decided) is a 409: a correction corrects, it does
# not decide in the system's place.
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
from app.modules.payments.models import Purchase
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
    """An admin's correction of an existing outcome (module header)."""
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
    before = row.outcome
    row.outcome = SessionOutcome(outcome).value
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
