# =============================================================================
# VELO Backend -- the people of a meeting (BE-422)
# =============================================================================
#
# A service may let people in only under a registration of their own
# (Connector.registers_people). Then every meeting has a row for its master,
# as the host, and one for every live booking; a service without it has none,
# and everything here does nothing for its meetings.
#
# NO CALL TO THE SERVICE HERE: each function runs in the transaction of the
# act that calls it -- a booking, its cancellation, a block, a meeting made --
# and leaves a mark; the worker registers and takes back after the commit
# (lifecycle.py). A mark is left always: whether the service knows the person
# yet is the worker's to see.
# =============================================================================

import structlog
from sqlalchemy import select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import wakeup
from app.modules.bookings.models import Booking, BookingStatus
from app.modules.practices.models import Practice
from app.modules.stream import contract
from app.modules.stream.contract import Person
from app.modules.stream.meetings import current_meeting
from app.modules.stream.models import (
    MeetingParticipant,
    MeetingStatus,
    ParticipantRole,
    ParticipantStatus,
    PracticeMeeting,
)
from app.modules.users.models import User

logger = structlog.get_logger()

# The address given to a service for a person without one of his own: well
# formed and nobody's (RFC 2606). Never matched against a report's.
NO_ADDRESS = "@users.velo.invalid"

# A part of the name a person has not filled in is a word of his ROLE, never a
# brand's name (BE-234, owner ruling): every instance's meetings carry these.
_ROLE_NAMES = {True: ("Host", "Master"), False: ("Student", "User")}


def names_of(user: User, *, is_host: bool) -> tuple[str, str]:
    """The first and last name a person is registered under. Each part is
    replaced on its own; neither is ever empty."""
    first, last = _ROLE_NAMES[is_host]
    return user.first_name or first, user.last_name or last


def address_of(user: User) -> str:
    """The address a person is registered under."""
    return user.email or f"user-{user.id}{NO_ADDRESS}"


def person_of(registration: MeetingParticipant, user: User) -> Person:
    """The person as he is registered: under the address frozen in his row."""
    is_host = registration.role == ParticipantRole.HOST.value
    first, last = names_of(user, is_host=is_host)
    return Person(
        user_id=user.id,
        is_host=is_host,
        first_name=first,
        last_name=last,
        display_name=f"{first} {last}",
        email=registration.contact_email,
        registration=registration,
    )


def _registers(row: PracticeMeeting) -> bool:
    return (
        row.connector is not None
        and contract.connector_of(row.connector).registers_people
    )


async def _queue(
    row: PracticeMeeting,
    user: User,
    booking: Booking | None,
    session: AsyncSession,
) -> None:
    """One person's row; one he has already is left alone (the unique index of
    the live ones)."""
    await session.execute(
        insert(MeetingParticipant)
        .values(
            meeting_id=row.id,
            user_id=user.id,
            booking_id=booking.id if booking else None,
            role=(ParticipantRole.STUDENT if booking else ParticipantRole.HOST).value,
            contact_email=address_of(user),
        )
        .on_conflict_do_nothing()
    )


async def everybody_comes(
    row: PracticeMeeting, practice: Practice, session: AsyncSession
) -> None:
    """A meeting is made: its master and everybody booked are to be
    registered. The master first: whom he booked himself as, he is the host."""
    if not _registers(row):
        return
    await _queue(row, await session.get(User, practice.master_id), None, session)
    booked = await session.execute(
        select(Booking, User)
        .join(User, User.id == Booking.user_id)
        .where(
            Booking.practice_id == practice.id,
            Booking.status.in_(
                [BookingStatus.PENDING.value, BookingStatus.CONFIRMED.value]
            ),
        )
        .order_by(Booking.created_at)
    )
    for booking, user in booked.all():
        await _queue(row, user, booking, session)
    wakeup.wake_after_commit(session, wakeup.STREAM)


async def person_comes(booking: Booking, user: User, session: AsyncSession) -> None:
    """A booking is made. Before the meeting is, there is nothing to do:
    everybody_comes takes the booking with the others."""
    row = await current_meeting(booking.practice_id, session)
    if row is None or row.status != MeetingStatus.ACTIVE.value or not _registers(row):
        return
    await _queue(row, user, booking, session)
    wakeup.wake_after_commit(session, wakeup.STREAM)


async def person_leaves(booking: Booking, session: AsyncSession) -> None:
    """A booking is over before its session: from this commit on his
    registration opens nothing here, and the service is told after it."""
    done = await session.execute(
        update(MeetingParticipant)
        .where(
            MeetingParticipant.booking_id == booking.id,
            MeetingParticipant.status != ParticipantStatus.CANCELLED.value,
        )
        .values(status=ParticipantStatus.CANCELLED.value, cancel_pending=True)
    )
    if done.rowcount:
        wakeup.wake_after_commit(session, wakeup.STREAM)
        logger.info("meeting_person_left", booking_id=str(booking.id))
