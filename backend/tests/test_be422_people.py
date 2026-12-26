# =============================================================================
# BE-422 -- the people of a meeting (app/modules/stream/people.py and the
# worker's steps for them, lifecycle.py)
# =============================================================================
#
# What is pinned here:
#   1. a meeting made registers its master and everybody booked, once each; a
#      service that registers nobody gets no rows;
#   2. a booking before the meeting, and after it; its end;
#   3. who left during his registration is taken back; who books again is
#      registered only after his old registration is taken back;
#   4. a refusal counts, "too often" does not, the cap; a cancel of somebody
#      the service does not know is done;
#   5. a new time brings new ways in.
# =============================================================================

from collections.abc import AsyncGenerator
from uuid import UUID

import pytest
from sqlalchemy import select

from app.core.config import settings
from app.core.database import get_session_factory
from app.modules.bookings.models import Booking
from app.modules.stream.contract import Changed, ServiceDownError, ServiceRefusedError
from app.modules.stream.lifecycle import poll_cycle, register_one
from app.modules.stream.meetings import meeting_must_follow
from app.modules.stream.models import MeetingParticipant
from app.modules.stream.people import person_comes, person_leaves
from app.modules.users.models import User
from tests.stream_world import FakeConnector, World, connect, install

ACTIVE = {"connection": "main", "status": "active", "external_id": "x-1"}


@pytest.fixture
def asked(monkeypatch: pytest.MonkeyPatch) -> FakeConnector:
    connector = FakeConnector()
    connector.registers_people = True
    connect(monkeypatch, main=None)
    install(monkeypatch, connector)
    return connector


@pytest.fixture
async def world() -> AsyncGenerator[World, None]:
    made = World()
    await made.begin()
    yield made
    await made.end()


async def _people(meeting: UUID) -> list[MeetingParticipant]:
    async with get_session_factory()() as session:
        return list(
            await session.scalars(
                select(MeetingParticipant)
                .where(MeetingParticipant.meeting_id == meeting)
                .order_by(
                    MeetingParticipant.role != "host", MeetingParticipant.created_at
                )
            )
        )


async def _comes(booking: Booking) -> None:
    async with get_session_factory()() as session:
        user = await session.get(User, booking.user_id)
        await person_comes(booking, user, session)
        await session.commit()


async def _leaves(booking: Booking) -> None:
    async with get_session_factory()() as session:
        (await session.get(Booking, booking.id)).status = "cancelled"
        await person_leaves(booking, session)
        await session.commit()


async def _booked(world: World, meeting: UUID, **more: object) -> Booking:
    return await world.booking((await world.row(meeting)).practice_id, **more)


# -- 1. A meeting made -----------------------------------------------------------


async def test_a_meeting_made_registers_its_people(
    world: World, asked: FakeConnector
) -> None:
    mine = await world.meeting(connection="main")
    bare = await world.person()
    known = await world.person(first_name="Олена", last_name="Коваль")
    for status, person in (("confirmed", bare), ("pending", known)):
        await _booked(world, mine, status=status, person=person)
    await _booked(world, mine, status="cancelled")
    await poll_cycle()

    host, *students = await _people(mine)
    assert (host.user_id, host.role, host.booking_id) == (world.master, "host", None)
    assert {s.user_id for s in students} == {bare, known}
    assert {p.status for p in (host, *students)} == {"registered"}
    assert all(p.external_id == f"r-{p.contact_email}" for p in (host, *students))
    names = {p.user_id: (p.is_host, p.display_name) for _, p in asked.asked("register")}
    assert names == {
        world.master: (True, "Test Master"),
        bare: (False, "Student User"),
        known: (False, "Олена Коваль"),
    }
    # A person without an address gets one of ours: well formed, nobody's.
    assert host.contact_email == f"user-{world.master}@users.velo.invalid"
    await poll_cycle()
    assert len(asked.asked("register")) == 3


async def test_a_service_that_registers_nobody_has_no_rows(
    world: World, asked: FakeConnector
) -> None:
    asked.registers_people = False
    mine = await world.meeting(connection="main")
    booking = await _booked(world, mine)
    await poll_cycle()
    await _comes(booking)
    assert (await world.row(mine)).status == "active"
    assert await _people(mine) == []


async def test_a_master_booked_on_his_own_practice_is_its_host(
    world: World, asked: FakeConnector
) -> None:
    mine = await world.meeting(connection="main")
    await _booked(world, mine, person=world.master)
    await poll_cycle()
    (only,) = await _people(mine)
    assert only.role == "host"


# -- 2. A booking and its end ----------------------------------------------------


async def test_a_booking_before_the_meeting_waits_for_it(
    world: World, asked: FakeConnector
) -> None:
    mine = await world.meeting(connection="main")
    booking = await _booked(world, mine)
    await _comes(booking)
    assert await _people(mine) == []
    await poll_cycle()
    assert [p.booking_id for p in await _people(mine)] == [None, booking.id]


async def test_a_booking_after_it_is_registered_and_taken_back(
    world: World, asked: FakeConnector
) -> None:
    mine = await world.meeting(**ACTIVE)
    booking = await _booked(world, mine)
    await _comes(booking)
    await _comes(booking)
    await poll_cycle()
    (person,) = await _people(mine)
    assert (person.status, person.booking_id) == ("registered", booking.id)
    await _leaves(booking)
    (person,) = await _people(mine)
    assert (person.status, person.cancel_pending) == ("cancelled", True)
    await poll_cycle()
    assert asked.asked("unregister") == [("main", person.external_id)]
    (person,) = await _people(mine)
    assert person.cancel_pending is False


# -- 3. Left meanwhile, and back again -------------------------------------------


async def test_who_left_during_his_registration_is_taken_back(
    world: World, asked: FakeConnector
) -> None:
    mine = await world.meeting(**ACTIVE)
    booking = await _booked(world, mine)
    await _comes(booking)

    async def leaves() -> None:
        await _leaves(booking)
        # Another worker meets the cancel before the service answered: there
        # is nobody to take back yet.
        asked.answers.clear()
        await poll_cycle()

    asked.answers["register", "main"] = leaves
    (person,) = await _people(mine)
    await register_one(person.id)
    (person,) = await _people(mine)
    assert (person.status, person.cancel_pending) == ("cancelled", True)
    assert person.external_id is not None
    await poll_cycle()
    assert asked.asked("unregister") == [("main", person.external_id)]


async def test_who_books_again_is_registered_after_the_cancel(
    world: World, asked: FakeConnector
) -> None:
    mine = await world.meeting(**ACTIVE)
    first = await _booked(world, mine)
    await _comes(first)
    await poll_cycle()
    await _leaves(first)
    again = await _booked(world, mine, person=first.user_id)
    await _comes(again)
    asked.calls.clear()
    asked.answers["unregister", "main"] = ServiceDownError("no answer")
    await poll_cycle()
    assert [what for what, *_ in asked.calls] == ["unregister"]
    asked.answers.clear()
    asked.calls.clear()
    await poll_cycle()
    assert [what for what, *_ in asked.calls] == ["unregister", "register"]
    assert [p.status for p in await _people(mine)] == ["cancelled", "registered"]


# -- 4. Refusals -----------------------------------------------------------------


async def test_a_refusal_counts_up_to_the_cap_and_too_often_does_not(
    world: World, asked: FakeConnector
) -> None:
    mine = await world.meeting(**ACTIVE)
    await _comes(await _booked(world, mine))
    asked.answers["register", "main"] = ServiceRefusedError("slow down", later=True)
    await poll_cycle()
    (person,) = await _people(mine)
    assert (person.status, person.retry_count) == ("pending", 0)
    assert person.last_sync_error == "slow down"
    asked.answers["register", "main"] = ServiceRefusedError("no")
    for _ in range(settings.stream_register_max_retries + 2):
        await poll_cycle()
    (person,) = await _people(mine)
    cap = settings.stream_register_max_retries
    assert (person.status, person.retry_count) == ("create_failed", cap)
    assert len(asked.asked("register")) == cap + 1


@pytest.mark.parametrize(
    ("error", "pending", "attempts"),
    [
        (ServiceRefusedError("404", gone=True), False, 0),
        (ServiceRefusedError("429", later=True), True, 0),
        (ServiceRefusedError("400"), True, 1),
        (ServiceDownError("no answer"), True, 1),
        (RuntimeError("a bug"), True, 1),
    ],
)
async def test_a_cancel_the_service_refuses(
    error: Exception,
    pending: bool,
    attempts: int,
    world: World,
    asked: FakeConnector,
) -> None:
    mine = await world.meeting(**ACTIVE)
    booking = await _booked(world, mine)
    await _comes(booking)
    await poll_cycle()
    await _leaves(booking)
    asked.answers["unregister", "main"] = error
    await poll_cycle()
    (person,) = await _people(mine)
    assert (person.cancel_pending, person.cancel_attempts) == (pending, attempts)


async def test_somebody_never_registered_has_nothing_to_take_back(
    world: World, asked: FakeConnector
) -> None:
    mine = await world.meeting(**ACTIVE)
    booking = await _booked(world, mine)
    await _comes(booking)
    await _leaves(booking)
    await poll_cycle()
    (person,) = await _people(mine)
    assert (person.status, person.cancel_pending) == ("cancelled", False)
    assert asked.calls == []


# -- 5. A new time ---------------------------------------------------------------


async def test_a_new_time_brings_new_ways_in(
    world: World, asked: FakeConnector
) -> None:
    mine = await world.meeting(**ACTIVE, connector_data={"shared": "old", "n": 1})
    await _comes(await _booked(world, mine))
    await poll_cycle()
    (person,) = await _people(mine)
    asked.changed = Changed(
        data={"shared": "new", "n": 1}, entry_urls={person.external_id: "in:again"}
    )
    await world.act(mine, meeting_must_follow, duration_minutes=90)
    await poll_cycle()
    assert (await world.row(mine)).connector_data == {"shared": "new", "n": 1}
    assert (await _people(mine))[0].entry_url == "in:again"
