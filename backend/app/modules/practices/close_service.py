# =============================================================================
# VELO Backend -- Closing practices to one person (BE-443)
# =============================================================================
#
# A block closes a set of practices to a person: his future bookings are
# cancelled and refunded, his places in the queues removed, his open requests
# to a «Личная» declined. A master closes his own practices to a student
# (masters/groups_service.py block_student), a school closes its practices to
# a member (schools/service.py _block_member_core). What they share is here,
# once: BE-111 lived in what two copies of it did differently.
#
# WHAT IS NOT HERE: who may block, the row that says he is blocked, and the
# word to him about it. Nothing is sent about a cancelled booking by itself:
# the block tells its own story, or, a master's, none.
#
# LOCK ORDER: app/core/lock_order.py. The caller has taken the rows of the
# pair (the master and the student, the school and its member) before this,
# and takes the school after it.
#
# SESSION RULES: no session.commit() here (P-01).
# =============================================================================

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime
from uuid import UUID

from sqlalchemy import select, union
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.sql.elements import ColumnElement

from app.core.events.reminders import cancel_booking_reminders, revoke_booking_state
from app.modules.bookings.models import Booking, BookingStatus
from app.modules.bookings.outcome_models import SessionOutcome
from app.modules.bookings.outcome_service import record_session_outcome
from app.modules.bookings.service import (
    drop_master_reminder_if_empty,
    recalculate_participants,
)
from app.modules.payments.refund import lock_refund_owners, refund_booking
from app.modules.payments.service import lock_people
from app.modules.practices.models import Practice
from app.modules.practices.one_on_one_service import (
    decline_requests_of,
    open_request_practice_ids,
)
from app.modules.stream.people import person_leaves
from app.modules.waitlist.models import ACTIVE_STATUSES, Waitlist, WaitlistStatus
from app.modules.waitlist.service import process_waitlist

_CANCELLED_STATUSES = (
    BookingStatus.CONFIRMED.value,
    BookingStatus.PENDING.value,
)


@dataclass(frozen=True)
class ClosedPractices:
    """What was taken from the person."""

    cancelled_bookings: int = 0
    removed_places: int = 0


async def close_practices_to(
    user_id: UUID,
    session: AsyncSession,
    *,
    scope: ColumnElement[bool],
    now: datetime,
    reason: str,
    also_hold: Sequence[ColumnElement[bool]] | None = None,
) -> ClosedPractices:
    """Close the practices of `scope` (a condition on Practice) to the person.

    - His live bookings of practices that start after `now`: cancelled at
      `now` with `reason`, not billable, refunded in full (refund_booking,
      cancelled_by_master=True); their reminders and undelivered messages
      dropped, the master's of a practice left with nobody too, his
      registration with the meeting service over. A past session is history
      and stays.
    - His places in the queues: REMOVED -- he may join again if he is let
      back, and a gap in `position` is one a person who left leaves too. A
      place that was offered to him goes to the next one now, not when its
      confirm window runs out.
    - His open requests to a «Личная»: declined, the hold back, he is told.

    `also_hold`: conditions on Practice for more practices of the caller's to
    take in the same statement and leave as they are.

    THE ROWS (order: app/core/lock_order.py). Every practice is read
    unlocked and then taken in ONE statement, by id; the bookings and the
    places are selected again under it with the same conditions, on the
    practices held only. What stopped matching in between -- a booking he
    cancelled, a practice that lost its school -- drops out; a place he
    confirmed in between is a booking by then. A practice he got on to after
    the read is not in the set: what keeps him from it is a row of the
    caller's that a booking takes too, and a caller without one says so.
    """
    future_bookings = (
        scope,
        Practice.scheduled_at > now,
        Booking.user_id == user_id,
        Booking.status.in_(_CANCELLED_STATUSES),
    )
    active_places = (
        scope,
        Waitlist.user_id == user_id,
        Waitlist.status.in_(ACTIVE_STATUSES),
    )
    sets = [
        select(Practice.id)
        .join(Booking, Booking.practice_id == Practice.id)
        .where(*future_bookings),
        select(Practice.id)
        .join(Waitlist, Waitlist.practice_id == Practice.id)
        .where(*active_places),
    ]
    if also_hold is not None:
        sets.append(select(Practice.id).where(*also_hold))
    practice_ids = set((await session.execute(union(*sets))).scalars().all())
    requested = await open_request_practice_ids(user_id, session, scope=scope)
    practice_ids |= requested
    if not practice_ids:
        return ClosedPractices()

    await session.execute(
        select(Practice.id)
        .where(Practice.id.in_(practice_ids))
        .order_by(Practice.id)
        .with_for_update()
    )
    booked = (
        await session.execute(
            select(Booking, Practice)
            .join(Practice, Booking.practice_id == Practice.id)
            .where(Practice.id.in_(practice_ids), *future_bookings)
            .order_by(Practice.id, Booking.id)
            .with_for_update(of=Booking)
            .execution_options(populate_existing=True)
        )
    ).all()
    places = (
        await session.execute(
            select(Waitlist)
            .join(Practice, Waitlist.practice_id == Practice.id)
            .where(Practice.id.in_(practice_ids), *active_places)
            .order_by(Waitlist.id)
            .with_for_update(of=Waitlist)
            .execution_options(populate_existing=True)
        )
    ).scalars().all()

    # His users row at its place when no booking is refunded either
    # (lock_refund_owners then takes nobody): a declined request gives its
    # hold back to his wallet.
    if requested:
        await lock_people(user_ids={user_id}, session=session)
    await lock_refund_owners(
        bookings=[booking for booking, _practice in booked],
        practices=[practice for _booking, practice in booked],
        session=session,
    )

    for booking, practice in booked:
        booking.status = BookingStatus.CANCELLED.value
        booking.cancelled_at = now
        booking.cancellation_reason = reason
        await record_session_outcome(
            session, booking, practice, SessionOutcome.NOT_BILLABLE,
        )
        await refund_booking(
            booking=booking,
            practice=practice,
            session=session,
            cancelled_by_master=True,
        )
        await cancel_booking_reminders(
            session, booking_id=str(booking.id), user_id=str(user_id),
        )
        await revoke_booking_state(session, booking_id=str(booking.id))
        await person_leaves(booking, session)
    await decline_requests_of(user_id, requested, session)
    for practice_id in sorted({practice.id for _booking, practice in booked}):
        await recalculate_participants(practice_id, session)
        await drop_master_reminder_if_empty(practice_id, session)

    offered = sorted(
        {
            place.practice_id
            for place in places
            if place.status == WaitlistStatus.NOTIFIED.value
        }
    )
    for place in places:
        place.status = WaitlistStatus.REMOVED.value
    await session.flush()
    for practice_id in offered:
        await process_waitlist(practice_id, session)
    return ClosedPractices(
        cancelled_bookings=len(booked), removed_places=len(places),
    )
