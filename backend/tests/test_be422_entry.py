# =============================================================================
# BE-422 -- entering a practice (app/modules/stream/entry.py, guests.py)
# =============================================================================
#
# What is pinned here:
#   1. THE MEETING DECIDES, never the option: a practice with a meeting at a
#      connected service is entered with the option `stream` off;
#   2. the ladder, every state for the master, a participant, a stranger and
#      nobody;
#   3. where a service registers people: ready, on its way, never;
#   4. a list says the same as the ladder;
#   5. entering: the connector's answer; a meeting the service lost is made
#      again once; every failure is one answer for the person;
#   6. guests: whom the practice lets in, by which door, under which name.
# =============================================================================

from collections.abc import AsyncGenerator, Callable
from functools import partial
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
from sqlalchemy import select

from app.core.config import settings
from app.core.database import get_session_factory
from app.core.exceptions import ConflictError, VeloError
from app.modules.practices.models import Practice
from app.modules.stream import guests, links
from app.modules.stream.contract import ServiceDownError, ServiceRefusedError
from app.modules.stream.entry import (
    booking_entry_states,
    enter,
    enter_as_guest,
    meeting_facts,
    recording_of,
    resolve_entry,
)
from app.modules.stream.models import MeetingGuestName, MeetingParticipant
from app.modules.users.models import User
from tests.stream_world import FakeConnector, World, connect, install

ACTIVE = {"connection": "main", "status": "active", "external_id": "x-1"}


@pytest.fixture
def services(monkeypatch: pytest.MonkeyPatch) -> Callable[..., None]:
    return partial(connect, monkeypatch)


@pytest.fixture
def asked(monkeypatch: pytest.MonkeyPatch) -> FakeConnector:
    connector = FakeConnector()
    install(monkeypatch, connector)
    return connector


@pytest.fixture
async def world() -> AsyncGenerator[World, None]:
    made = World()
    await made.begin()
    yield made
    await made.end()


async def _ladder(practice: UUID, person: UUID | None):
    async with get_session_factory()() as session:
        user = await session.get(User, person) if person else None
        return await resolve_entry(await session.get(Practice, practice), user, session)


async def _enter(practice: UUID, person: UUID) -> tuple[str, dict]:
    async with get_session_factory()() as session:
        return await enter(
            await session.get(Practice, practice),
            await session.get(User, person),
            session,
        )


# -- 1, 2. The ladder ------------------------------------------------------------


@pytest.mark.parametrize("option", [True, False])
async def test_the_meeting_decides_and_not_the_option(
    option: bool,
    world: World,
    services: Callable[..., None],
    asked: FakeConnector,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    services(main=None)
    monkeypatch.setattr(settings, "option_stream", option)
    practice = (await world.row(await world.meeting(**ACTIVE))).practice_id
    booking = await world.booking(practice)
    assert (await _ladder(practice, world.master)).kind == "host"
    assert (await _ladder(practice, booking.user_id)).kind == "personal"
    assert await _enter(practice, world.master) == ("c-main", {"into": "x-1"})


@pytest.mark.parametrize(
    ("row", "services_on", "master", "booked", "nobody"),
    [
        (ACTIVE, True, "host", "personal", "guest"),
        (ACTIVE, False, "unavailable", "unavailable", "unavailable"),
        ({}, True, "pending", "pending", "pending"),
        ({"connection": "main"}, True, "pending", "pending", "pending"),
        (
            {"connection": "main", "status": "create_failed"},
            True,
            "failed",
            "failed",
            "failed",
        ),
        ({"status": "no_place"}, True, "no_place", "failed", "failed"),
        (None, True, "none", "none", "none"),
        ({"status": "cancelled"}, True, "none", "none", "none"),
    ],
    ids=[
        "made",
        "not connected",
        "waits",
        "being made",
        "failed",
        "no place",
        "no meeting",
        "called off",
    ],
)
async def test_the_ladder(
    row: dict | None,
    services_on: bool,
    master: str,
    booked: str,
    nobody: str,
    world: World,
    services: Callable[..., None],
    asked: FakeConnector,
) -> None:
    services(**({"main": None} if services_on else {}))
    if row is None:
        practice = await world.practice()
    else:
        practice = (await world.row(await world.meeting(**row))).practice_id
    booking = await world.booking(practice)
    assert (await _ladder(practice, world.master)).kind == master
    assert (await _ladder(practice, booking.user_id)).kind == booked
    assert (await _ladder(practice, await world.person())).kind == nobody
    assert (await _ladder(practice, None)).kind == nobody


@pytest.mark.parametrize(
    ("status", "kind"),
    [
        ("pending", "pending"),
        ("confirmed", "personal"),
        ("attended", "personal"),
        ("cancelled", "guest"),
        ("no_show", "guest"),
    ],
)
async def test_what_a_booking_opens(
    status: str,
    kind: str,
    world: World,
    services: Callable[..., None],
    asked: FakeConnector,
) -> None:
    services(main=None)
    practice = (await world.row(await world.meeting(**ACTIVE))).practice_id
    booking = await world.booking(practice, status)
    assert (await _ladder(practice, booking.user_id)).kind == kind


async def test_a_cancelled_practice_is_cancelled_to_everybody(
    world: World, services: Callable[..., None], asked: FakeConnector
) -> None:
    services(main=None)
    mine = await world.meeting(practice="cancelled", **ACTIVE)
    practice = (await world.row(mine)).practice_id
    for person in (world.master, None):
        assert (await _ladder(practice, person)).kind == "cancelled"


async def test_the_current_meeting_decides(
    world: World, services: Callable[..., None], asked: FakeConnector
) -> None:
    """The practice went on elsewhere: what the old meeting was does not
    matter, and the answer says it is another meeting."""
    services(main=None, reserve=1, last=None)
    mine = await world.meeting(**{**ACTIVE, "status": "moved"})
    practice = (await world.row(mine)).practice_id
    await world.generation(
        practice,
        2,
        connection="reserve",
        status="active",
        external_id="y",
        fallback=True,
    )
    entry = await _ladder(practice, world.master)
    assert (entry.kind, entry.facts.row.external_id) == ("host", "y")
    assert (entry.facts.moved, entry.facts.generation) == (True, 2)
    assert entry.facts.can_move is True


@pytest.mark.parametrize(
    ("on", "row", "further"),
    [
        (("main", "reserve"), ACTIVE, True),
        (("main",), ACTIVE, False),
        (("reserve", "main"), ACTIVE, False),
        (("reserve",), ACTIVE, True),
        ((), ACTIVE, False),
        (("main", "reserve"), {"status": "no_place"}, False),
        (("main", "reserve"), {**ACTIVE, "status": "moved"}, False),
    ],
)
async def test_whether_there_is_a_service_to_move_to(
    on: tuple[str, ...],
    row: dict,
    further: bool,
    world: World,
    services: Callable[..., None],
) -> None:
    services(**dict.fromkeys(on))
    practice = (await world.row(await world.meeting(**row))).practice_id
    async with get_session_factory()() as session:
        facts = await meeting_facts([practice], session)
    assert facts[practice].can_move is further


# -- 3, 4. A service that registers people; the lists ----------------------------


@pytest.mark.parametrize(
    ("registration", "state"),
    [
        (None, "pending"),
        ({"status": "pending"}, "pending"),
        ({"status": "create_failed", "retry_count": 1}, "pending"),
        ({"status": "create_failed", "retry_count": 99}, "unavailable"),
        ({"status": "registered", "entry_url": "in"}, "ready"),
        ({"status": "registered"}, "unavailable"),
        ({"status": "cancelled", "entry_url": "in"}, "pending"),
    ],
)
async def test_a_registration_opens_the_meeting(
    registration: dict | None,
    state: str,
    world: World,
    services: Callable[..., None],
    asked: FakeConnector,
) -> None:
    services(main=None)
    asked.registers_people = True
    mine = await world.meeting(**ACTIVE)
    practice = (await world.row(mine)).practice_id
    booking = await world.booking(practice)
    if registration is not None:
        async with get_session_factory()() as session:
            session.add(
                MeetingParticipant(
                    meeting_id=mine,
                    user_id=booking.user_id,
                    booking_id=booking.id,
                    contact_email="a@b.c",
                    **registration,
                )
            )
            await session.commit()
    async with get_session_factory()() as session:
        facts = await meeting_facts([practice], session)
        states = await booking_entry_states([booking], facts, session)
    assert states == {booking.id: state}
    kind = (await _ladder(practice, booking.user_id)).kind
    assert kind == ("personal" if state == "ready" else state)
    # The master needs none: his way in is the host's.
    assert (await _ladder(practice, world.master)).kind == "host"


async def test_a_list_names_each_practice(
    world: World, services: Callable[..., None], asked: FakeConnector
) -> None:
    services(main=None)
    rows = {
        "ready": ACTIVE,
        "pending": {},
        "failed": {"status": "no_place"},
        "unavailable": {**ACTIVE, "connection": "gone", "external_id": "z"},
    }
    bookings, wanted = [], {}
    for state, row in rows.items():
        practice = (await world.row(await world.meeting(**row))).practice_id
        bookings.append(await world.booking(practice))
        wanted[bookings[-1].id] = state
    bookings.append(await world.booking(await world.practice()))
    wanted[bookings[-1].id] = "none"
    practice = await world.row(await world.meeting(**{**ACTIVE, "external_id": "w"}))
    bookings.append(await world.booking(practice.practice_id, "pending"))
    wanted[bookings[-1].id] = "pending"
    async with get_session_factory()() as session:
        facts = await meeting_facts([b.practice_id for b in bookings], session)
        assert await booking_entry_states(bookings, facts, session) == wanted
        assert facts[bookings[2].practice_id].state == "no_place"


# -- 5. Entering -----------------------------------------------------------------


async def test_the_connector_makes_the_entry(
    world: World, services: Callable[..., None], asked: FakeConnector
) -> None:
    services(main=None)
    practice = (await world.row(await world.meeting(**ACTIVE))).practice_id
    booking = await world.booking(practice)
    assert await _enter(practice, booking.user_id) == ("c-main", {"into": "x-1"})
    ((_, (meeting, person)),) = asked.asked("enter")
    assert (meeting, person.user_id) == ("x-1", booking.user_id)
    assert (person.is_host, person.display_name) == (False, "Олена")
    with pytest.raises(ConflictError) as refused:
        await _enter(practice, await world.person())
    assert refused.value.code == "entry_not_joinable"


async def test_a_meeting_lost_is_made_again_once(
    world: World, services: Callable[..., None], asked: FakeConnector
) -> None:
    services(main=None)
    mine = await world.meeting(**ACTIVE)
    practice = (await world.row(mine)).practice_id

    async def lost_once() -> None:
        asked.answers.clear()
        raise ServiceRefusedError("404", gone=True)

    asked.answers["enter", "main"] = lost_once
    assert await _enter(practice, world.master) == ("c-main", {"into": "main-1"})
    old, new = await world.rows_of(mine)
    assert (old.status, old.close_pending) == ("replaced", False)
    assert (new.generation, new.status, new.connection) == (2, "active", "main")

    asked.answers["enter", "main"] = ServiceRefusedError("404", gone=True)
    with pytest.raises(VeloError) as refused:
        await _enter(practice, world.master)
    assert refused.value.code == "meeting_unavailable"
    assert len(await world.rows_of(mine)) == 3


async def test_a_meeting_lost_where_people_register_is_for_the_next_press(
    world: World, services: Callable[..., None], asked: FakeConnector
) -> None:
    services(main=None)
    asked.registers_people = True
    mine = await world.meeting(**ACTIVE)
    practice = (await world.row(mine)).practice_id
    asked.answers["enter", "main"] = ServiceRefusedError("404", gone=True)
    with pytest.raises(VeloError):
        await _enter(practice, world.master)
    asked.answers.clear()
    assert await _enter(practice, world.master) == ("c-main", {"into": "main-1"})
    assert len(await world.rows_of(mine)) == 2


@pytest.mark.parametrize(
    ("error", "code", "status"),
    [
        (ServiceDownError("no answer"), "meeting_unavailable", 503),
        (ServiceRefusedError("400"), "meeting_unavailable", 503),
        (VeloError("full", code="meeting_full", status_code=409), "meeting_full", 409),
    ],
)
async def test_a_service_that_lets_nobody_in(
    error: Exception,
    code: str,
    status: int,
    world: World,
    services: Callable[..., None],
    asked: FakeConnector,
) -> None:
    services(main=None)
    practice = (await world.row(await world.meeting(**ACTIVE))).practice_id
    asked.answers["enter", "main"] = error
    with pytest.raises(VeloError) as refused:
        await _enter(practice, world.master)
    assert (refused.value.code, refused.value.status_code) == (code, status)
    assert "no answer" not in str(refused.value)


async def test_the_recording(
    world: World,
    services: Callable[..., None],
    asked: FakeConnector,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    services(main=None)
    practice = (await world.row(await world.meeting(**ACTIVE))).practice_id

    async def answer(value):
        async def recording(_service, _meeting):
            if isinstance(value, Exception):
                raise value
            return value

        monkeypatch.setattr(asked, "recording", recording)
        async with get_session_factory()() as session:
            return await recording_of(practice, session)

    assert await answer("https://r") == ("available", "https://r")
    assert await answer(None) == ("unavailable", None)
    assert await answer(ServiceDownError("no answer")) == ("error", None)
    services()
    assert await answer("https://r") == ("unavailable", None)


# -- 6. Guests -------------------------------------------------------------------


async def _guest(practice: UUID, name: str = "Гость", guest_id: str | None = None):
    async with get_session_factory()() as session:
        return await enter_as_guest(
            await session.get(Practice, practice),
            name=name,
            guest_id=guest_id,
            session=session,
        )


async def _door(practice: UUID) -> guests.GuestWay:
    async with get_session_factory()() as session:
        row = await session.get(Practice, practice)
        return await guests.guest_way(
            row, await resolve_entry(row, None, session), session
        )


@pytest.mark.parametrize(
    ("kind", "price", "free", "access"),
    [
        ("public", 0, True, "guests"),
        ("public", 500, False, "booked"),
        ("students", 0, True, "own"),
    ],
)
async def test_whom_a_link_lets_in(
    kind: str,
    price: int,
    free: bool,
    access: str,
    world: World,
    services: Callable[..., None],
    asked: FakeConnector,
) -> None:
    services(main=None)
    mine = await world.meeting(**ACTIVE)
    practice = await world.set_practice(
        mine, audience_kind=kind, price_cents=price, is_free=free
    )
    async with get_session_factory()() as session:
        row = await session.get(Practice, practice)
        assert await links.link_access(row, session) == access
        assert await links.link_accesses([row], session) == {practice: access}
    if access == "guests":
        name, entered = await _guest(practice, "Іван", "g-7")
        assert (name, entered.guest_id) == ("c-main", "g-7")
        assert asked.asked("guest") == [("main", ("Іван", "g-7"))]
    else:
        with pytest.raises(ConflictError) as refused:
            await _guest(practice)
        assert refused.value.code == "guest_entry_unavailable"
        assert (await _door(practice)).door is guests.GuestDoor.NONE


@pytest.mark.parametrize(
    ("practice", "row", "page", "door"),
    [
        ("scheduled", ACTIVE, True, "named"),
        ("live", ACTIVE, True, "named"),
        ("completed", ACTIVE, True, "none"),
        (
            "completed",
            {**ACTIVE, "connector_data": {"shared": "https://s"}},
            True,
            "shared",
        ),
        (
            "completed",
            {**ACTIVE, "connector_data": {"shared": "http://s"}},
            True,
            "none",
        ),
        ("cancelled", ACTIVE, True, "none"),
        ("scheduled", {}, True, "none"),
        ("scheduled", ACTIVE, False, "app"),
    ],
)
async def test_the_door_of_the_page(
    practice: str,
    row: dict,
    page: bool,
    door: str,
    world: World,
    services: Callable[..., None],
    asked: FakeConnector,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    services(main=None)
    monkeypatch.setattr(asked, "guest_page", ("https://calls.test",) if page else None)
    mine = await world.meeting(practice=practice, **row)
    practice_id = await world.set_practice(mine, is_free=True, price_cents=0)
    assert (await _door(practice_id)).door.value == door
    if door == "named":
        # That service's guests come from the page, not from the app.
        with pytest.raises(ConflictError):
            await _guest(practice_id)


@pytest.mark.parametrize("over", ["completed", "cancelled"])
async def test_no_guest_comes_to_what_is_over(
    over: str, world: World, services: Callable[..., None], asked: FakeConnector
) -> None:
    services(main=None)
    mine = await world.meeting(practice=over, **ACTIVE)
    practice = await world.set_practice(mine, is_free=True, price_cents=0)
    with pytest.raises(ConflictError):
        await _guest(practice)
    assert asked.calls == []


async def _comes_in(mine: UUID, world: World, **how: object) -> str | None:
    async with get_session_factory()() as session:
        row = await world.row(mine)
        return await guests.guest_comes_in(
            await session.get(Practice, row.practice_id),
            row,
            session,
            **{"typed": None, "name_id": None, "shared_url": "https://s", **how},
        )


async def _names(practice: UUID) -> list[MeetingGuestName]:
    async with get_session_factory()() as session:
        return list(
            await session.scalars(
                select(MeetingGuestName)
                .where(MeetingGuestName.practice_id == practice)
                .order_by(MeetingGuestName.created_at)
            )
        )


async def test_a_guest_comes_in_under_the_name_he_was_shown(
    world: World, services: Callable[..., None], asked: FakeConnector
) -> None:
    services(main=None)
    mine = await world.meeting(**ACTIVE)
    practice = (await world.row(mine)).practice_id
    async with get_session_factory()() as session:
        shown = await guests.claim_guest_name(
            await session.get(Practice, practice), await world.row(mine), session
        )
        await session.commit()
    url = await _comes_in(mine, world, name_id=shown.id)
    (row,) = await _names(practice)
    assert (row.entry_url, row.external_id) == (url, f"g-{shown.display_name}")
    # A second press comes in again; the row keeps the first.
    assert await _comes_in(mine, world, name_id=shown.id) != url
    assert (await _names(practice))[0].entry_url == url


async def test_a_foreign_name_finds_nothing_and_a_typed_one_is_not_written(
    world: World, services: Callable[..., None], asked: FakeConnector
) -> None:
    services(main=None)
    mine, other = await world.meeting(**ACTIVE), await world.practice()
    practice = (await world.row(mine)).practice_id
    async with get_session_factory()() as session:
        foreign = MeetingGuestName(practice_id=other, display_name="Чужой Шива")
        session.add(foreign)
        await session.commit()
    await _comes_in(mine, world, name_id=foreign.id)
    await _comes_in(mine, world, typed="Иван", name_id=foreign.id)
    claimed, typed = [name for _, (name, _id) in asked.asked("guest")]
    assert claimed != "Чужой Шива" and typed == "Иван"
    assert [n.display_name for n in await _names(practice)] == [claimed]
    assert (await _names(other))[0].external_id is None


@pytest.mark.parametrize(
    "error",
    [ServiceDownError("x"), ServiceRefusedError("x"), RuntimeError("a bug")],
)
async def test_a_guest_the_service_refused_takes_the_shared_way(
    error: Exception, world: World, services: Callable[..., None], asked: FakeConnector
) -> None:
    services(main=None)
    mine = await world.meeting(**ACTIVE)
    asked.answers["guest", "main"] = error
    assert await _comes_in(mine, world) == "https://s"
    assert await _comes_in(mine, world, shared_url=None) is None


async def test_the_names_have_a_ceiling(
    world: World,
    services: Callable[..., None],
    asked: FakeConnector,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    services(main=None)
    monkeypatch.setattr(settings, "guest_names_max_per_practice", 1)
    mine = await world.meeting(**ACTIVE)
    await _comes_in(mine, world)
    assert await _comes_in(mine, world) == "https://s"
    assert len(asked.asked("guest")) == 1


@pytest.mark.parametrize(
    ("raw", "name"),
    [
        (None, None),
        ("  \u200b ", None),
        ("  Иван \t Петров ", "Иван Петров"),
        ("я" * 80, "я" * 64),
    ],
)
def test_a_typed_name(raw: str | None, name: str | None) -> None:
    assert guests.typed_name(raw) == name


def test_a_code_and_back() -> None:
    practice = uuid4()
    code = links.encode_practice_code(practice)
    assert links.decode_practice_code(code) == practice
    for wrong in ("", code[:-1], code + "A", "+" * 22, "é" * 22):
        assert links.decode_practice_code(wrong) is None
    for status, there in (("draft", False), ("deleted", False), ("cancelled", True)):
        assert links.is_publicly_resolvable(SimpleNamespace(status=status)) is there
