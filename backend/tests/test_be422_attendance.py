# =============================================================================
# BE-422 -- who was at a session (app/modules/stream/attendance.py)
# =============================================================================
#
# What is pinned here:
#   1. a practice that had a meeting made is not decided at its end, one that
#      had none is; the money of both is settled at once;
#   2. the report: asked for once ripe, stored once, a refusal asked again;
#   3. half of the practice's own length, at ONE service: two services' times
#      are never added, and one reaching it is enough;
#   4. waiting for every service, the deadline by those that told, by none --
#      by the proxy; with the option off too;
#   5. a person no service can speak of is decided by the proxy, one a service
#      counts everybody of -- by his zero;
#   6. decided once, by two workers at once too; a booking cancelled meanwhile
#      is not written over.
# =============================================================================

import asyncio
from collections.abc import AsyncGenerator
from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest
from sqlalchemy import func, select

from app.core.config import settings
from app.core.database import get_session_factory
from app.modules.bookings.models import Booking
from app.modules.bookings.outcome_models import SessionOutcomeRow
from app.modules.bookings.service import auto_finalize_practice
from app.modules.practices.models import Practice
from app.modules.stream import attendance
from app.modules.stream.attendance import decide_one, poll_cycle, threshold_seconds
from app.modules.stream.contract import ServiceRefusedError
from app.modules.stream.models import MeetingPresence, PracticeMeeting
from tests.stream_world import FakeConnector, World, connect, install

ACTIVE = {"connection": "main", "status": "active", "external_id": "x-1"}
MINUTE = timedelta(minutes=1)


@pytest.fixture
def asked(monkeypatch: pytest.MonkeyPatch) -> FakeConnector:
    connector = FakeConnector()
    connector.report_after = 15 * MINUTE
    connect(monkeypatch, main=None, reserve=1)
    install(monkeypatch, connector)
    return connector


@pytest.fixture
async def world() -> AsyncGenerator[World, None]:
    made = World()
    made.at = datetime.now(UTC)
    await made.begin()
    yield made
    await made.end()


async def _over(world: World, ago: int, **row: object) -> UUID:
    """A finished hour that ended `ago` minutes ago, with a meeting."""
    mine = await world.meeting(
        starts=-(60 + ago) * MINUTE, practice="completed", **{**ACTIVE, **row}
    )
    return (await world.row(mine)).practice_id


async def _told(world: World, practice: UUID) -> None:
    """Its current meeting's report is in."""
    async with get_session_factory()() as session:
        from app.modules.stream.meetings import current_meeting

        row = await current_meeting(practice, session)
        row.report_ready_at = datetime.now(UTC)
        await session.commit()


async def _read(booking: Booking) -> Booking:
    async with get_session_factory()() as session:
        return await session.get(Booking, booking.id)


def test_half_of_its_own_length() -> None:
    """The owner's mapping, literally."""
    halves = {30: 15, 45: 22, 60: 30, 75: 37, 90: 45, 120: 60}
    assert {m: threshold_seconds(m) // 60 for m in halves} == halves


# -- 1. The end of a practice ----------------------------------------------------


@pytest.mark.parametrize(
    ("row", "status"),
    [
        (ACTIVE, "confirmed"),
        ({**ACTIVE, "status": "replaced"}, "confirmed"),
        ({}, "no_show"),
        ({"connection": "main", "status": "create_failed"}, "no_show"),
        ({"status": "no_place"}, "no_show"),
    ],
    ids=["made", "lost since", "waiting", "failed", "no place"],
)
@pytest.mark.parametrize("option", [True, False])
async def test_the_end_waits_only_for_a_meeting_that_was(
    option: bool,
    row: dict,
    status: str,
    world: World,
    asked: FakeConnector,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(settings, "option_stream", option)
    mine = await world.meeting(starts=-61 * MINUTE, practice="live", **row)
    practice = (await world.row(mine)).practice_id
    booking = await world.booking(practice)
    async with get_session_factory()() as session:
        await auto_finalize_practice(practice, session)
        await session.commit()
        assert (await session.get(Practice, practice)).status == "completed"
    booking = await _read(booking)
    assert booking.status == status
    via = None if status == "confirmed" else "legacy_proxy"
    assert booking.attendance_decided_via == via


# -- 2. The report ---------------------------------------------------------------


async def test_the_report_is_asked_for_when_ripe_and_stored_once(
    world: World, asked: FakeConnector
) -> None:
    practice = await _over(world, ago=14)
    booking = await world.booking(practice)
    asked.reports["main"] = [{"who": "a"}, {"who": "b"}]
    assert await decide_one(practice) is None
    assert asked.calls == []

    world.at -= 2 * MINUTE
    ripe = await _over(world, ago=14, external_id="x-2")
    other = await world.booking(ripe)
    asked.there["main"] = {other.user_id: 30 * 60}
    asked.answers["report", "main"] = ServiceRefusedError("404")
    assert await decide_one(ripe) is None
    asked.answers.clear()
    assert await decide_one(ripe) == ["main"]
    assert len(asked.asked("report")) == 2
    assert await decide_one(ripe) == ["main"]
    assert len(asked.asked("report")) == 2
    async with get_session_factory()() as session:
        rows = await session.scalar(
            select(func.count(MeetingPresence.id))
            .join(PracticeMeeting, PracticeMeeting.id == MeetingPresence.meeting_id)
            .where(PracticeMeeting.practice_id == ripe)
        )
    assert rows == 2
    assert (await _read(other)).status == "attended"
    assert (await _read(booking)).status == "confirmed"


# -- 3. The threshold ------------------------------------------------------------


@pytest.mark.parametrize(
    ("here", "there", "status", "minutes"),
    [
        (30, 0, "attended", 30),
        (0, 30, "attended", 30),
        (29, 29, "no_show", 29),
        (0, 0, "no_show", 0),
    ],
)
async def test_two_services_are_never_added(
    here: int,
    there: int,
    status: str,
    minutes: int,
    world: World,
    asked: FakeConnector,
) -> None:
    practice = await _over(
        world, ago=20, status="moved", report_ready_at=datetime.now(UTC)
    )
    await world.generation(
        practice,
        2,
        connection="reserve",
        status="active",
        external_id="y",
        report_ready_at=datetime.now(UTC),
    )
    booking = await world.booking(practice)
    asked.there = {
        "main": {booking.user_id: here * 60},
        "reserve": {booking.user_id: there * 60},
    }
    assert await decide_one(practice) == ["main", "reserve"]
    booking = await _read(booking)
    assert (booking.status, booking.minutes_present) == (status, minutes)
    assert booking.attendance_decided_via == "service_report"
    async with get_session_factory()() as session:
        outcome = await session.scalar(
            select(SessionOutcomeRow.outcome).where(
                SessionOutcomeRow.booking_id == booking.id
            )
        )
    assert outcome == status


async def test_a_second_under_the_half_is_under_it(
    world: World, asked: FakeConnector
) -> None:
    practice = await _over(world, ago=20, report_ready_at=datetime.now(UTC))
    under, over = await world.booking(practice), await world.booking(practice)
    asked.there["main"] = {under.user_id: 1799, over.user_id: 1800}
    await decide_one(practice)
    assert [(await _read(b)).status for b in (under, over)] == ["no_show", "attended"]


# -- 4. Waiting and the deadline -------------------------------------------------


@pytest.mark.parametrize("option", [True, False])
async def test_the_deadline_decides_by_what_was_told(
    option: bool,
    world: World,
    asked: FakeConnector,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(settings, "option_stream", option)
    asked.answers["report", "reserve"] = ServiceRefusedError("404")

    async def moved(ago: int, number: int) -> tuple[UUID, Booking]:
        practice = await _over(
            world,
            ago=ago,
            external_id=f"m-{number}",
            status="moved",
            report_ready_at=datetime.now(UTC),
        )
        await world.generation(
            practice,
            2,
            connection="reserve",
            status="active",
            external_id=f"r-{number}",
        )
        booking = await world.booking(practice)
        asked.there.setdefault("main", {})[booking.user_id] = 1800
        return practice, booking

    before, waits = await moved(119, 1)
    assert await decide_one(before) is None
    assert (await _read(waits)).status == "confirmed"
    after, decided = await moved(121, 2)
    asked.calls.clear()
    assert await decide_one(after) == ["main"]
    assert (await _read(decided)).status == "attended"
    # Past the deadline nobody is asked any more.
    assert asked.calls == []


async def test_nobody_told_and_the_proxy_decides(
    world: World, asked: FakeConnector
) -> None:
    practice = await _over(world, ago=121)
    there = await world.booking(practice)
    absent = await world.booking(practice)
    async with get_session_factory()() as session:
        (await session.get(Booking, there.id)).joined_at = datetime.now(UTC)
        await session.commit()
    assert await decide_one(practice) == []
    there, absent = await _read(there), await _read(absent)
    assert (there.status, absent.status) == ("attended", "no_show")
    assert {b.attendance_decided_via for b in (there, absent)} == {"legacy_proxy"}
    assert absent.minutes_present is None


async def test_a_service_not_connected_any_more_waits_for_the_deadline(
    world: World, asked: FakeConnector, monkeypatch: pytest.MonkeyPatch
) -> None:
    connect(monkeypatch, reserve=1)
    practice = await _over(world, ago=60)
    await world.booking(practice)
    assert await decide_one(practice) is None
    assert asked.calls == []


# -- 5. Whom no service can speak of ---------------------------------------------


@pytest.mark.parametrize(("everybody", "via"), [(True, 0), (False, None)])
async def test_a_person_the_report_does_not_know(
    everybody: bool, via: int | None, world: World, asked: FakeConnector
) -> None:
    asked.counts_everybody = everybody
    practice = await _over(world, ago=20, report_ready_at=datetime.now(UTC))
    booking = await world.booking(practice)
    async with get_session_factory()() as session:
        (await session.get(Booking, booking.id)).joined_at = datetime.now(UTC)
        await session.commit()
    await decide_one(practice)
    booking = await _read(booking)
    # Counted -- his zero is his absence; not -- his press on "enter" speaks.
    assert booking.status == ("no_show" if everybody else "attended")
    assert booking.minutes_present == via


# -- 6. Once ---------------------------------------------------------------------


async def test_two_workers_decide_once(
    world: World, asked: FakeConnector, monkeypatch: pytest.MonkeyPatch
) -> None:
    practice = await _over(world, ago=20, report_ready_at=datetime.now(UTC))
    booking = await world.booking(practice)
    gone = await world.booking(practice, "cancelled")
    asked.there["main"] = {booking.user_id: 1800, gone.user_id: 1800}
    counted: list[int] = []
    decide = attendance._decide

    async def counting(*args) -> int:
        counted.append(await decide(*args))
        return counted[-1]

    monkeypatch.setattr(attendance, "_decide", counting)
    await asyncio.gather(decide_one(practice), decide_one(practice))
    assert sorted(counted) == [0, 1]
    assert (await _read(gone)).status == "cancelled"
    assert await poll_cycle() is False


async def test_one_practice_failing_does_not_stop_the_others(
    world: World, asked: FakeConnector, monkeypatch: pytest.MonkeyPatch
) -> None:
    first = await _over(world, ago=40, report_ready_at=datetime.now(UTC))
    second = await _over(
        world, ago=20, external_id="x-2", report_ready_at=datetime.now(UTC)
    )
    bookings = [await world.booking(p) for p in (first, second)]
    real = asked.seconds

    async def seconds(meetings, practice, session):
        if practice.id == first:
            raise RuntimeError("a bug")
        return await real(meetings, practice, session)

    monkeypatch.setattr(asked, "seconds", seconds)
    assert await poll_cycle() is True
    assert [(await _read(b)).status for b in bookings] == ["confirmed", "no_show"]
