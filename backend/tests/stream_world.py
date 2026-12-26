"""Practices with meetings, invented services and an invented connector, for
the tests of app/modules/stream (BE-422). The core knows no service by name,
and neither do these."""

from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import delete, select, update

from app.core.database import get_session_factory
from app.modules.bookings.models import Booking
from app.modules.masters.models import MasterProfile
from app.modules.practices.models import Practice
from app.modules.stream import connected, contract
from app.modules.stream.connections import Connection, Reading
from app.modules.stream.contract import (
    Changed,
    Connector,
    GuestIn,
    Made,
    Person,
    Registered,
    Terms,
)
from app.modules.stream.models import MeetingPresence, PracticeMeeting
from app.modules.users.models import User

HOUR = timedelta(hours=1)


def service(name: str, order: int, limit: int | None) -> Connection:
    return Connection(
        name=name, order=order, connector=f"c-{name}", limit=limit, settings={}
    )


def connect(monkeypatch, **limits: int | None) -> None:
    """These services, in this order, are the ones connected."""
    listed = tuple(
        service(name, number, limit)
        for number, (name, limit) in enumerate(limits.items(), start=1)
    )
    monkeypatch.setattr(connected, "_reading", Reading(connections=listed))


class FakeConnector(Connector):
    """Every service's connector at once. `calls` is what the services were
    asked, in order; `answers[(what, service)]` -- an exception to raise, or
    a coroutine function to await first."""

    def __init__(self) -> None:
        self.calls: list[tuple[str, str, Any]] = []
        self.answers: dict[tuple[str, str], Any] = {}
        self.busy: set[str] = set()
        self.registers_people = False
        # What a meeting is made with; `watch` is called on every call.
        self.data: dict[str, Any] = {}
        self.watch: Callable[[], None] | None = None
        self.counts_everybody = True
        # What report() gives and seconds() answers, by the service.
        self.reports: dict[str, list[dict]] = {}
        self.there: dict[str, dict[UUID, int]] = {}
        self.numbers = 0
        self.changed = Changed()

    async def _answer(self, what: str, connection: Connection, about: Any) -> None:
        self.calls.append((what, connection.name, about))
        if self.watch is not None:
            self.watch()
        answer = self.answers.get((what, connection.name))
        if isinstance(answer, Exception):
            raise answer
        if answer is not None:
            await answer()

    async def create(self, connection: Connection, terms: Terms) -> Made:
        await self._answer("create", connection, terms)
        self.numbers += 1
        return Made(
            f"{connection.name}-{self.numbers}", {"n": self.numbers, **self.data}
        )

    async def change(
        self,
        connection: Connection,
        meeting: Made,
        terms: Terms,
    ) -> Changed:
        await self._answer(
            "change", connection, (meeting.external_id, dict(meeting.data), terms)
        )
        return self.changed

    async def close(self, connection: Connection, meeting: Made) -> None:
        await self._answer("close", connection, meeting.external_id)

    async def occupied(self, connection: Connection) -> bool:
        return connection.name in self.busy

    async def register(
        self, connection: Connection, meeting: Made, person: Person
    ) -> Registered:
        await self._answer("register", connection, person)
        return Registered(f"r-{person.email}", f"in:{person.email}")

    async def unregister(
        self, connection: Connection, meeting: Made, external_id: str, email: str
    ) -> None:
        await self._answer("unregister", connection, external_id)

    def can_enter(self, registration) -> bool:
        return registration.entry_url is not None

    async def enter(
        self, connection: Connection, meeting: Made, person: Person
    ) -> dict[str, Any]:
        await self._answer("enter", connection, (meeting.external_id, person))
        return {"into": meeting.external_id}

    async def enter_guest(
        self, connection: Connection, meeting: Made, name: str, guest_id: str | None
    ) -> GuestIn:
        await self._answer("guest", connection, (name, guest_id))
        return GuestIn(
            data={"into": meeting.external_id},
            guest_id=guest_id or "g-new",
            external_id=f"g-{name}",
            url=f"https://calls.test/{len(self.calls)}",
        )

    def shared_url(self, meeting: Made) -> str | None:
        return meeting.data.get("shared")

    async def report(self, connection: Connection, meeting: Made) -> list[dict]:
        await self._answer("report", connection, meeting.external_id)
        return self.reports[connection.name]

    def presence(self, rows, people) -> list[MeetingPresence]:
        return [MeetingPresence(raw_row=row) for row in rows]

    async def seconds(self, meetings, practice, session) -> dict[UUID, int]:
        assert len({m.connection for m in meetings}) == 1
        return self.there.get(meetings[0].connection, {})

    def asked(self, what: str) -> list[tuple[str, Any]]:
        return [(name, about) for kind, name, about in self.calls if kind == what]


def install(monkeypatch, connector: FakeConnector) -> None:
    monkeypatch.setattr(contract, "connector_of", lambda _name: connector)


class World:
    """One master's practices, each committed."""

    def __init__(self) -> None:
        self.master = uuid4()
        self.people: list[UUID] = []
        self.at = datetime.now(UTC).replace(microsecond=0) + timedelta(days=3)

    async def begin(self) -> None:
        async with get_session_factory()() as session:
            session.add(User(id=self.master, first_name="Майк"))
            await session.flush()
            session.add(
                MasterProfile(
                    user_id=self.master,
                    data={"profile": {"display_name": "Test Master"}},
                )
            )
            await session.commit()

    async def end(self) -> None:
        async with get_session_factory()() as session:
            for stmt in (
                delete(Practice).where(Practice.master_id == self.master),
                delete(MasterProfile).where(MasterProfile.user_id == self.master),
                delete(User).where(User.id.in_([self.master, *self.people])),
            ):
                await session.execute(stmt)
            await session.commit()

    async def practice(
        self,
        *,
        starts: timedelta = timedelta(0),
        minutes: int = 60,
        practice: str = "scheduled",
    ) -> UUID:
        async with get_session_factory()() as session:
            made = Practice(
                master_id=self.master,
                title=f"be422 {uuid4()}",
                practice_type="live",
                scheduled_at=self.at + starts,
                duration_minutes=minutes,
                timezone="Europe/Kyiv",
                status=practice,
            )
            session.add(made)
            await session.commit()
            return made.id

    async def person(self, **columns: object) -> UUID:
        """Somebody of the instance."""
        person = uuid4()
        self.people.append(person)
        async with get_session_factory()() as session:
            session.add(User(id=person, **columns))
            await session.commit()
        return person

    async def booking(
        self, practice: UUID, status: str = "confirmed", person: UUID | None = None
    ) -> Booking:
        """A booking of this practice, somebody's new unless said."""
        person = person or await self.person(first_name="Олена")
        async with get_session_factory()() as session:
            made = Booking(practice_id=practice, user_id=person, status=status)
            session.add(made)
            await session.commit()
            return made

    async def meeting(
        self,
        *,
        starts: timedelta = timedelta(0),
        minutes: int = 60,
        practice: str = "scheduled",
        **row: object,
    ) -> UUID:
        """A practice starting `starts` after the common time and its meeting,
        waiting for a place unless `row` says otherwise."""
        if "connection" in row:
            row.setdefault("connector", f"c-{row['connection']}")
        of = await self.practice(starts=starts, minutes=minutes, practice=practice)
        async with get_session_factory()() as session:
            meeting = PracticeMeeting(practice_id=of, **row)
            session.add(meeting)
            await session.commit()
            return meeting.id

    async def generation(self, practice: UUID, number: int, **row: object) -> UUID:
        """One more meeting of a practice."""
        if "connection" in row:
            row.setdefault("connector", f"c-{row['connection']}")
        async with get_session_factory()() as session:
            made = PracticeMeeting(practice_id=practice, generation=number, **row)
            session.add(made)
            await session.commit()
            return made.id

    async def row(self, meeting: UUID) -> PracticeMeeting:
        async with get_session_factory()() as session:
            return await session.get(PracticeMeeting, meeting)

    async def rows_of(self, meeting: UUID) -> list[PracticeMeeting]:
        practice = (await self.row(meeting)).practice_id
        async with get_session_factory()() as session:
            return list(
                await session.scalars(
                    select(PracticeMeeting)
                    .where(PracticeMeeting.practice_id == practice)
                    .order_by(PracticeMeeting.generation)
                )
            )

    async def set_practice(self, meeting: UUID, **values: object) -> UUID:
        practice = (await self.row(meeting)).practice_id
        async with get_session_factory()() as session:
            await session.execute(
                update(Practice).where(Practice.id == practice).values(**values)
            )
            await session.commit()
        return practice

    async def act(self, meeting: UUID, act: Callable, **values: object) -> Any:
        """An act on the practice as the app makes it: the practice locked,
        changed, its meeting marked, one commit."""
        practice_id = (await self.row(meeting)).practice_id
        async with get_session_factory()() as session:
            practice = await session.get(Practice, practice_id, with_for_update=True)
            for name, value in values.items():
                setattr(practice, name, value)
            done = await act(practice, session)
            await session.commit()
            return done


SHARED = "https://calls.test/shared"


class PageConnector(FakeConnector):
    """A service whose guests come in from the public page; its meetings have
    a shared address."""

    guest_page = ("https://calls.test",)
    guest_second_word = "Гость"

    def __init__(self) -> None:
        super().__init__()
        self.data = {"shared": SHARED}


def page_service(monkeypatch) -> PageConnector:
    """The one service connected."""
    connector = PageConnector()
    connect(monkeypatch, main=None)
    install(monkeypatch, connector)
    return connector
