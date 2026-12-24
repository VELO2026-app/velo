# =============================================================================
# VELO Backend -- entering a practice (BE-400, BE-422)
# =============================================================================
#
# THE MEETING DECIDES, not an option of the instance: a practice with a
# meeting at a connected service is entered, whichever service it is.
#
# THE LADDER (resolve_entry), first match wins:
#   cancelled   -- the practice is;
#   none        -- it has no meeting, and none is on its way;
#   no_place    -- no service had a place: the master is told so and may ask
#                  again; to anybody else it is failed;
#   failed      -- the meeting could not be made;
#   pending     -- it is being made;
#   unavailable -- it is at a service not connected any more; the master may
#                  move it;
#   host        -- the practice's own master;
#   personal    -- a live booking whose person can enter; pending while his
#                  registration is on its way; unavailable when none will come;
#   guest       -- nobody of these: inside the app, "book first".
# The service itself says whether the meeting is open at this moment: a
# practice past its end is not refused here, or a person whose call dropped
# while the session runs late could not come back.
#
# THE LISTS (meeting_facts, booking_entry_states) say the same of many
# practices, one query a table, by the same rules.
#
# ENTERING (enter, enter_as_guest): the connector's answer for this person,
# made on this press and stored nowhere. A meeting the service has lost is
# made again under the next generation, once, and entered.
# =============================================================================

import enum
from collections.abc import Iterable
from dataclasses import dataclass
from typing import Any
from uuid import UUID

import structlog
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.database import get_session_factory
from app.core.exceptions import ConflictError, TooManyRequestsError, VeloError
from app.core.ratelimit import count_in_window
from app.core.redis import get_redis
from app.modules.bookings.models import Booking, BookingStatus
from app.modules.practices.models import Practice, PracticeStatus
from app.modules.stream import contract
from app.modules.stream.connected import connection, connections
from app.modules.stream.contract import (
    GuestIn,
    Person,
    ServiceDownError,
    ServiceRefusedError,
    held,
)
from app.modules.stream.lifecycle import create_one
from app.modules.stream.links import lets_guests_in
from app.modules.stream.meetings import current_meeting
from app.modules.stream.models import (
    HOLDS_PLACE,
    MeetingParticipant,
    MeetingStatus,
    ParticipantStatus,
    PracticeMeeting,
)
from app.modules.stream.people import names_of
from app.modules.users.helpers import display_name
from app.modules.users.models import User

logger = structlog.get_logger()

# A booking attendance will judge. A pending one may still be confirmed: its
# person is a participant, not a guest.
_LIVE_BOOKINGS = (
    BookingStatus.PENDING.value,
    BookingStatus.CONFIRMED.value,
    BookingStatus.ATTENDED.value,
)
# A booking its person may enter by.
ENTERING_BOOKINGS = frozenset(
    {BookingStatus.CONFIRMED.value, BookingStatus.ATTENDED.value}
)


class EntryState(enum.StrEnum):
    """Whether a meeting can be entered, for a list's button."""

    READY = "ready"
    PENDING = "pending"
    FAILED = "failed"
    NO_PLACE = "no_place"
    UNAVAILABLE = "unavailable"
    NONE = "none"


class EntryKind(enum.StrEnum):
    """How this person enters this practice now (module header)."""

    PERSONAL = "personal"
    HOST = "host"
    GUEST = "guest"
    PENDING = "pending"
    FAILED = "failed"
    NO_PLACE = "no_place"
    UNAVAILABLE = "unavailable"
    CANCELLED = "cancelled"
    NONE = "none"


@dataclass(frozen=True)
class MeetingFacts:
    """A practice's meeting for whoever looks at the practice."""

    state: EntryState = EntryState.NONE
    # It goes on at a later service than the one it began with.
    moved: bool = False
    # Which meeting it is: sent back with "move it" (move.py).
    generation: int = 0
    # There is a service further down the list for the master to move it to.
    can_move: bool = False
    row: PracticeMeeting | None = None


_STATES = {
    MeetingStatus.PENDING_CREATION.value: EntryState.PENDING,
    MeetingStatus.CREATE_FAILED.value: EntryState.FAILED,
    MeetingStatus.NO_PLACE.value: EntryState.NO_PLACE,
}


def _facts(row: PracticeMeeting | None) -> MeetingFacts:
    if row is None:
        return MeetingFacts()
    if row.status == MeetingStatus.ACTIVE.value:
        state = (
            EntryState.READY if connection(row.connection) else EntryState.UNAVAILABLE
        )
    else:
        state = _STATES.get(row.status, EntryState.NONE)
    names = [service.name for service in connections()]
    if row.status not in HOLDS_PLACE or row.connection is None:
        further = False
    elif row.connection in names:
        further = row.connection != names[-1]
    else:
        further = bool(names)
    return MeetingFacts(
        state=state,
        moved=row.fallback,
        generation=row.generation,
        can_move=further,
        row=row,
    )


async def meeting_facts(
    practice_ids: Iterable[UUID], session: AsyncSession
) -> dict[UUID, MeetingFacts]:
    """The facts of each practice, every one of them in the answer."""
    ids = set(practice_ids)
    facts = dict.fromkeys(ids, MeetingFacts())
    if ids:
        rows = await session.scalars(
            select(PracticeMeeting)
            .where(PracticeMeeting.practice_id.in_(ids))
            .distinct(PracticeMeeting.practice_id)
            .order_by(PracticeMeeting.practice_id, PracticeMeeting.generation.desc())
        )
        facts.update({row.practice_id: _facts(row) for row in rows})
    return facts


async def meeting_facts_of(practice_id: UUID, session: AsyncSession) -> MeetingFacts:
    """meeting_facts of one practice."""
    return (await meeting_facts([practice_id], session))[practice_id]


def _registration_state(
    row: PracticeMeeting, registration: MeetingParticipant | None
) -> EntryState:
    """Of a meeting that is ready: whether THIS person can enter it."""
    connector = contract.connector_of(row.connector)
    if not connector.registers_people:
        return EntryState.READY
    if registration is None:
        return EntryState.PENDING
    if registration.status == ParticipantStatus.REGISTERED.value:
        # Registered without a way in: nothing asks for it again.
        return (
            EntryState.READY
            if connector.can_enter(registration)
            else EntryState.UNAVAILABLE
        )
    if registration.retry_count >= settings.stream_register_max_retries:
        return EntryState.UNAVAILABLE
    return EntryState.PENDING


async def booking_entry_states(
    bookings: Iterable[Booking],
    facts: dict[UUID, MeetingFacts],
    session: AsyncSession,
) -> dict[UUID, EntryState]:
    """Whether each booking's person can enter its practice, by the facts of
    the practices the caller has read already."""
    bookings = list(bookings)
    meetings = {
        f.row.id: f.row for f in facts.values() if f.state == EntryState.READY and f.row
    }
    registrations: dict[UUID, MeetingParticipant] = {}
    if meetings and bookings:
        rows = await session.scalars(
            select(MeetingParticipant).where(
                MeetingParticipant.meeting_id.in_(meetings),
                MeetingParticipant.booking_id.in_([b.id for b in bookings]),
                MeetingParticipant.status != ParticipantStatus.CANCELLED.value,
            )
        )
        registrations = {r.booking_id: r for r in rows}
    states: dict[UUID, EntryState] = {}
    for booking in bookings:
        fact = facts.get(booking.practice_id, MeetingFacts())
        state = fact.state
        if state == EntryState.NO_PLACE:
            state = EntryState.FAILED
        elif state == EntryState.READY:
            state = (
                _registration_state(fact.row, registrations.get(booking.id))
                if booking.status in ENTERING_BOOKINGS
                else EntryState.PENDING
            )
        states[booking.id] = state
    return states


@dataclass(frozen=True)
class Entry:
    """The ladder's answer, and what entering takes."""

    kind: EntryKind
    facts: MeetingFacts
    registration: MeetingParticipant | None = None

    @property
    def enters(self) -> bool:
        """Whether this person has an entry of his own."""
        return self.kind in (EntryKind.HOST, EntryKind.PERSONAL)


async def resolve_entry(
    practice: Practice, user: User | None, session: AsyncSession
) -> Entry:
    """The ladder (module header). ANONYMITY IS STRUCTURAL: user is None on
    the public page, and nothing above `guest` can be answered without one.
    Drafts and deleted practices are the callers' to refuse
    (links.is_publicly_resolvable)."""
    facts = await meeting_facts_of(practice.id, session)
    if practice.status == PracticeStatus.CANCELLED.value:
        return Entry(EntryKind.CANCELLED, facts)
    is_master = user is not None and practice.master_id == user.id
    if facts.state != EntryState.READY:
        kind = EntryKind(facts.state.value)
        if kind is EntryKind.NO_PLACE and not is_master:
            kind = EntryKind.FAILED
        return Entry(kind, facts)
    if is_master:
        registration = await _registration(facts.row, user, session)
        return Entry(EntryKind.HOST, facts, registration)
    if user is not None:
        booking = await session.scalar(
            select(Booking)
            .where(
                Booking.practice_id == practice.id,
                Booking.user_id == user.id,
                Booking.status.in_(_LIVE_BOOKINGS),
            )
            .limit(1)
        )
        if booking is not None:
            state = (
                await booking_entry_states([booking], {practice.id: facts}, session)
            )[booking.id]
            if state != EntryState.READY:
                return Entry(EntryKind(state.value), facts)
            registration = await _registration(facts.row, user, session)
            return Entry(EntryKind.PERSONAL, facts, registration)
    return Entry(EntryKind.GUEST, facts)


async def _registration(
    row: PracticeMeeting, user: User, session: AsyncSession
) -> MeetingParticipant | None:
    return await session.scalar(
        select(MeetingParticipant).where(
            MeetingParticipant.meeting_id == row.id,
            MeetingParticipant.user_id == user.id,
            MeetingParticipant.status != ParticipantStatus.CANCELLED.value,
        )
    )


async def check_entry_rate_limit(user: User) -> None:
    """Per person, a fixed window: every entry is a call to the service. A
    Redis that does not answer refuses the entry -- an entry that cannot be
    counted is not handed out uncounted."""
    count = await count_in_window(
        get_redis(),
        f"meeting_entry_rate:{user.id}",
        settings.stream_entry_rate_limit_window_seconds,
    )
    if count > settings.stream_entry_rate_limit_max_requests:
        raise TooManyRequestsError("Too many entry requests. Please try again later.")


def _unavailable() -> VeloError:
    return VeloError(
        "The meeting is temporarily unavailable",
        code="meeting_unavailable",
        status_code=503,
    )


async def _make_again(lost: PracticeMeeting) -> PracticeMeeting | None:
    """The service has not the meeting any more: the next generation at the
    same service, made now. The meeting another entry made meanwhile is as
    good; None -- the practice has none it can be entered by."""
    async with get_session_factory()() as session:
        row = await current_meeting(lost.practice_id, session, lock=True)
        if row is not None and row.id == lost.id:
            if row.status != MeetingStatus.ACTIVE.value or row.close_pending:
                return None
            row.status = MeetingStatus.REPLACED.value
            row.last_sync_error = "the service has it no more"
            row = PracticeMeeting(
                practice_id=lost.practice_id,
                generation=lost.generation + 1,
                connection=lost.connection,
                connector=lost.connector,
                fallback=lost.fallback,
            )
            session.add(row)
            logger.warning("meeting_made_again", practice_id=str(lost.practice_id))
        await session.commit()
    if row is None:
        return None
    if row.status != MeetingStatus.ACTIVE.value:
        await create_one(row.id)
    async with get_session_factory()() as session:
        row = await session.get(PracticeMeeting, row.id)
    return row if row.status == MeetingStatus.ACTIVE.value else None


async def _ask(row: PracticeMeeting, ask) -> tuple[PracticeMeeting, Any]:
    """`ask(connector, service, meeting)`, made again once for a meeting the
    service has lost. Its own failures are one answer for the person."""
    for attempt in (1, 2):
        service = connection(row.connection)
        if service is None:
            raise _unavailable()
        try:
            return row, await ask(
                contract.connector_of(row.connector), service, held(row)
            )
        except ServiceDownError as error:
            reason = error.reason
        except ServiceRefusedError as error:
            reason = error.reason
            if error.gone and attempt == 1:
                again = await _make_again(row)
                # Where people enter registered, nobody is registered with the
                # new one yet: his next press finds it.
                registers = contract.connector_of(row.connector).registers_people
                if again is not None and not registers:
                    row = again
                    continue
        logger.warning(
            "meeting_not_entered", practice_id=str(row.practice_id), error=reason
        )
        raise _unavailable()
    raise _unavailable()


async def enter(
    practice: Practice, user: User, session: AsyncSession
) -> tuple[str, dict[str, Any]]:
    """The connector's name and its entry for this person. `session` is a
    reader; no lock is held across the call. 409 entry_not_joinable -- the
    ladder gives him none now."""
    entry = await resolve_entry(practice, user, session)
    if not entry.enters:
        raise ConflictError(
            f"No entry for this user right now ({entry.kind.value})",
            code="entry_not_joinable",
        )
    is_host = entry.kind is EntryKind.HOST
    if is_host:
        from app.modules.masters.service import get_master_display_name

        shown = await get_master_display_name(practice.master_id, session)
    else:
        shown = display_name(user.first_name, user.last_name)
    first, last = names_of(user, is_host=is_host)
    person = Person(
        user_id=user.id,
        is_host=is_host,
        first_name=first,
        last_name=last,
        display_name=shown,
        registration=entry.registration,
    )
    row, data = await _ask(
        entry.facts.row, lambda c, service, meeting: c.enter(service, meeting, person)
    )
    return row.connector, data


# ---------------------------------------------------------------------------
# Guests
# ---------------------------------------------------------------------------

# A practice a guest may still come to by his name: a service takes a person
# into a meeting that ended hours ago, so the bound is ours.
_GUESTS_COME = (PracticeStatus.SCHEDULED.value, PracticeStatus.LIVE.value)


def guests_come(practice: Practice) -> bool:
    """Whether the practice still takes guests by name."""
    return practice.status in _GUESTS_COME


def _guest_refused(why: str) -> ConflictError:
    return ConflictError(
        f"No guest entry for this practice now ({why})",
        code="guest_entry_unavailable",
    )


async def enter_as_guest(
    practice: Practice,
    *,
    name: str,
    guest_id: str | None,
    session: AsyncSession,
) -> tuple[str, GuestIn]:
    """The connector's name and its entry for a guest under this name. A
    company event, or a free practice open to everyone (links.py). 409
    guest_entry_unavailable otherwise."""
    if not guests_come(practice):
        raise _guest_refused("over")
    if not await lets_guests_in(practice, session):
        raise _guest_refused("closed")
    facts = await meeting_facts_of(practice.id, session)
    if facts.state != EntryState.READY or facts.row.close_pending:
        raise _guest_refused("not_ready")
    if contract.connector_of(facts.row.connector).guest_page is not None:
        raise _guest_refused("from_the_page")
    row, entered = await _ask(
        facts.row,
        lambda c, service, meeting: c.enter_guest(service, meeting, name, guest_id),
    )
    return row.connector, entered


async def recording_of(
    practice_id: UUID, session: AsyncSession
) -> tuple[str, str | None]:
    """The recording of the practice's meeting: ('available', its address),
    ('unavailable', None) -- there is none, ('error', None) -- the service
    could not be asked."""
    row = await current_meeting(practice_id, session)
    service = connection(row.connection) if row and row.external_id else None
    if service is None:
        return "unavailable", None
    try:
        url = await contract.connector_of(row.connector).recording(service, held(row))
    except (ServiceDownError, ServiceRefusedError) as error:
        logger.warning(
            "meeting_recording_error", practice_id=str(practice_id), error=error.reason
        )
        return "error", None
    return ("available", url) if url else ("unavailable", None)
