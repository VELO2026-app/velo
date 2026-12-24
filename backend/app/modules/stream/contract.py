# =============================================================================
# VELO Backend -- what the core asks of a connector (BE-422)
# =============================================================================
#
# A connector is a package of connectors/: spec.py (its settings and hosts,
# read without the application) and connector.py, whose CONNECTOR is one of
# the class below. The core reaches a service through it alone, and learns
# nothing of how the service works. A new service is a new package.
#
# EVERY CALL IS MADE WITH NO LOCK HELD AND NO TRANSACTION OPEN: a connector
# may take as long as its service does. The two that take a session (seconds,
# presence) call nobody.
# =============================================================================

import importlib
from collections.abc import Awaitable, Callable, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Any
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.practices.models import Practice
from app.modules.stream import connectors
from app.modules.stream.connections import Connection
from app.modules.stream.models import (
    MeetingParticipant,
    MeetingPresence,
    PracticeMeeting,
)


@dataclass(frozen=True)
class Terms:
    """The meeting as its practice stands now."""

    practice_id: UUID
    generation: int
    title: str
    starts_at: datetime
    duration_minutes: int
    timezone: str
    # Participants, the host not counted.
    places: int

    @property
    def ends_at(self) -> datetime:
        """The end of the practice by its own time."""
        return self.starts_at + timedelta(minutes=self.duration_minutes)


@dataclass(frozen=True)
class Made:
    """A meeting at its service: its id there, and what the connector keeps
    with it."""

    external_id: str
    data: Mapping[str, Any] = field(default_factory=dict)


@dataclass(frozen=True)
class Changed:
    """What a change of the meeting changed beside it: the connector's data
    (None -- the same), and the entry addresses of people by their ids at the
    service."""

    data: Mapping[str, Any] | None = None
    entry_urls: Mapping[str, str] = field(default_factory=dict)


@dataclass(frozen=True)
class Person:
    """Somebody to be registered with the service, or entering a meeting."""

    user_id: UUID | None
    is_host: bool
    first_name: str
    last_name: str
    # How the others in the meeting read him.
    display_name: str
    email: str = ""
    # His registration, for a connector that registers people.
    registration: MeetingParticipant | None = None


@dataclass(frozen=True)
class Registered:
    """A person registered: his id at the service and his way in."""

    external_id: str | None
    entry_url: str | None


@dataclass(frozen=True)
class GuestIn:
    """A guest let in: what the call screen needs, or -- `url` -- where the
    public page sends him; his id, to come back under."""

    data: Mapping[str, Any]
    guest_id: str | None = None
    external_id: str | None = None
    url: str | None = None


class ServiceDownError(Exception):
    """The service did not answer, or answered that it cannot now. A creation
    goes on to the next service of the list. `reason` holds no secret: it is
    kept in the row and shown to the admin."""

    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


class ServiceRefusedError(Exception):
    """The service answered no. Not "down": the creation stays where it is.

    final -- asking again cannot help.
    later -- asked too often: the attempt is not counted.
    gone  -- it is not there any more: nothing to change or close.
    anew  -- this creation is spoilt, the next generation is to be made.
    """

    def __init__(
        self,
        reason: str,
        *,
        final: bool = False,
        later: bool = False,
        gone: bool = False,
        anew: bool = False,
    ) -> None:
        super().__init__(reason)
        self.reason = reason
        self.final = final
        self.later = later
        self.gone = gone
        self.anew = anew


class Connector:
    """One service's code. `service` is the connection to work with: two
    connections may have one connector. What a service has not is left as it
    is here."""

    # People enter under a registration made before: the core queues one for
    # the master and for every live booking, and register/unregister are
    # called by its worker.
    registers_people = False
    # The report of who was there is asked for (report), this long after the
    # practice's end at the earliest. None -- it comes by itself.
    report_after: timedelta | None = None
    # A person its report does not name was not there. False -- nothing is
    # known of him, and the session is judged without it.
    counts_everybody = True
    # Guests come in from our public page, and its form may lead to these
    # sources (CSP form-action). None -- not from the page.
    guest_page: tuple[str, ...] | None = None
    # What is added to a guest's name of one word, for a service that asks for
    # two.
    guest_second_word: str | None = None

    async def create(self, service: Connection, terms: Terms) -> Made:
        """Make the meeting. Never called twice at once for one meeting."""
        raise NotImplementedError

    async def change(self, service: Connection, meeting: Made, terms: Terms) -> Changed:
        """The practice's time, length or places are other now."""
        raise NotImplementedError

    async def close(self, service: Connection, meeting: Made) -> None:
        """End the meeting for everybody; closed before is no error."""
        raise NotImplementedError

    async def enter(
        self, service: Connection, meeting: Made, person: Person
    ) -> dict[str, Any]:
        """What the frontend's screen of this service needs for this person
        to enter, made now and kept nowhere. ServiceRefusedError(gone) -- the
        meeting is lost; a VeloError -- a refusal for the person himself."""
        raise NotImplementedError

    async def enter_guest(
        self,
        service: Connection,
        meeting: Made,
        name: str,
        guest_id: str | None,
    ) -> GuestIn:
        """The same for a person the instance does not know."""
        raise NotImplementedError

    async def occupied(self, service: Connection) -> bool:
        """Whether the service is busy with something the core cannot see, so
        that one more meeting could not run on it now."""
        return False

    async def register(
        self, service: Connection, meeting: Made, person: Person
    ) -> Registered:
        """Register one person. Asked again for one registered already, the
        service gives the same registration."""
        raise NotImplementedError

    async def unregister(
        self, service: Connection, meeting: Made, external_id: str, email: str
    ) -> None:
        """Take a registration back."""
        raise NotImplementedError

    def can_enter(self, registration: MeetingParticipant) -> bool:
        """Whether this registration opens the meeting."""
        return True

    def shared_url(self, meeting: Made) -> str | None:
        """An address any guest may take when there is no other."""
        return None

    async def recording(self, service: Connection, meeting: Made) -> str | None:
        """The address of the meeting's recording; None -- there is none."""
        return None

    async def report(self, service: Connection, meeting: Made) -> list[dict]:
        """The service's rows of who was there, all of them."""
        raise NotImplementedError

    def presence(
        self, rows: list[dict], people: Sequence[MeetingParticipant]
    ) -> list[MeetingPresence]:
        """The report's rows, each with the person recognized in it."""
        raise NotImplementedError

    def report_ready(self, meeting: PracticeMeeting, now: datetime) -> bool:
        """Whether this meeting's report is whole."""
        return meeting.report_ready_at is not None

    async def seconds(
        self,
        meetings: Sequence[PracticeMeeting],
        practice: Practice,
        session: AsyncSession,
    ) -> dict[UUID, int]:
        """The seconds each person was in these meetings of one practice, by
        the service's own count. The host is not in it."""
        raise NotImplementedError

    def background(
        self, service: Connection
    ) -> tuple[Callable[[], Awaitable[None]], ...]:
        """What must run all the time while this service is connected."""
        return ()


def connector_of(name: str) -> Connector:
    """The connector by its name -- the name of its package."""
    module = importlib.import_module(f"{connectors.__name__}.{name}.connector")
    return module.CONNECTOR


def held(row: PracticeMeeting) -> Made:
    """The row's meeting as its connector sees it."""
    return Made(row.external_id, dict(row.connector_data))
