# =============================================================================
# BE-422 -- the socket and the move behind it (app/modules/stream/move.py)
# =============================================================================
#
# What is pinned here:
#   1. the master's button moves the practice to the NEXT service: the old
#      meeting is closed later, the people booked and the admins are told,
#      no word names a service;
#   2. every refusal leaves the practice where it was, its mark off;
#   3. a second press moves nothing further; two at once move once;
#   4. the practice cancelled during the move, a move overtaken, a creation
#      under way meanwhile;
#   5. THE SOCKET: nothing but master_moves calls move_meeting, by the code.
# =============================================================================

import ast
import asyncio
from collections.abc import AsyncGenerator, Callable
from datetime import UTC, datetime, timedelta
from functools import partial
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from sqlalchemy import delete, select, text

import app as application
from app.core.config import settings
from app.core.database import get_session_factory
from app.core.events.models import OutboxEvent
from app.core.exceptions import VeloError
from app.modules.bookings.models import Booking
from app.modules.stream.contract import ServiceDownError, ServiceRefusedError
from app.modules.stream.lifecycle import create_one, poll_cycle
from app.modules.stream.meetings import meeting_is_off
from app.modules.stream.move import master_moves
from app.modules.users.models import User
from tests.stream_world import HOUR, FakeConnector, World, connect, install

ACTIVE = {"connection": "main", "status": "active", "external_id": "x-1"}
KINDS = (
    "practice.meeting_moved",
    "practice.meeting_moved_admins",
    "practice.service_busy_admins",
)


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
    async with get_session_factory()() as session:
        await session.execute(delete(OutboxEvent))
        await session.commit()
    yield made
    await made.end()


async def _press(world: World, meeting: UUID, *, seen: int = 1, by: UUID | None = None):
    practice = (await world.row(meeting)).practice_id
    async with get_session_factory()() as session:
        user = await session.get(User, by or world.master)
        await master_moves(practice, user, session, seen=seen)


async def _refused(world: World, meeting: UUID, **over) -> tuple[int, str | None]:
    with pytest.raises(VeloError) as refused:
        await _press(world, meeting, **over)
    return refused.value.status_code, refused.value.code


async def _told() -> list[dict]:
    async with get_session_factory()() as session:
        events = await session.scalars(select(OutboxEvent).order_by(OutboxEvent.id))
        return [e.payload for e in events if e.payload.get("type") in KINDS]


async def _where_it_was(world: World, meeting: UUID) -> None:
    (row,) = await world.rows_of(meeting)
    assert (row.connection, row.status, row.close_pending) == ("main", "active", False)
    assert row.move_to is None and row.move_until is None


async def _person(world: World, meeting: UUID, status: str) -> UUID:
    practice = (await world.row(meeting)).practice_id
    person = uuid4()
    world.people.append(person)
    async with get_session_factory()() as session:
        session.add(User(id=person))
        await session.flush()
        session.add(Booking(practice_id=practice, user_id=person, status=status))
        await session.commit()
    return person


# -- 1. The move -----------------------------------------------------------------


async def test_the_button_moves_the_practice_to_the_next_service(
    world: World, services: Callable[..., None], asked: FakeConnector
) -> None:
    services(main=None, reserve=1, third=None)
    mine = await world.meeting(**ACTIVE)
    booked = {await _person(world, mine, s) for s in ("pending", "confirmed")}
    await _person(world, mine, "cancelled")
    before = datetime.now(UTC)
    await _press(world, mine)

    old, new = await world.rows_of(mine)
    assert [n for n, _ in asked.asked("create")] == ["reserve"]
    assert (new.generation, new.connection, new.status) == (2, "reserve", "active")
    assert new.fallback is True and new.connector_data == {"n": 1}
    assert (old.status, old.close_pending, old.move_to) == ("moved", True, None)
    delay = timedelta(seconds=settings.stream_move_close_delay_seconds)
    assert before + delay <= old.close_after <= datetime.now(UTC) + delay

    told = await _told()
    people = {p["target_value"] for p in told if p["type"] == KINDS[0]}
    assert people == {str(p) for p in booked}
    assert [p["type"] for p in told].count(KINDS[1]) == 1 and len(told) == 3
    for payload in told:
        assert "reserve" not in str(payload) and "main" not in str(payload)
        assert payload["action_data"]["params"]["practice_id"] == str(new.practice_id)


async def test_a_meeting_not_made_yet_is_moved_as_well(
    world: World, services: Callable[..., None], asked: FakeConnector
) -> None:
    services(main=None, reserve=None)
    mine = await world.meeting(connection="main", status="create_failed")
    await _press(world, mine)
    old, new = await world.rows_of(mine)
    assert (old.status, old.close_pending) == ("moved", False)
    assert (new.connection, new.status) == ("reserve", "active")


async def test_from_a_service_not_connected_any_more_it_goes_to_the_first(
    world: World, services: Callable[..., None], asked: FakeConnector
) -> None:
    services(main=None, reserve=None)
    mine = await world.meeting(**(ACTIVE | {"connection": "gone"}))
    await _press(world, mine)
    _, new = await world.rows_of(mine)
    assert new.connection == "main"


# -- 2. The refusals -------------------------------------------------------------


@pytest.mark.parametrize(
    ("limits", "code"),
    [({"main": None}, "no_next_service"), ({"main": None, "r": 1}, "service_busy")],
)
async def test_there_is_nowhere_to_go(
    limits: dict,
    code: str,
    world: World,
    services: Callable[..., None],
    asked: FakeConnector,
) -> None:
    services(**limits)
    await world.meeting(connection="r", status="active", external_id="r-0")
    mine = await world.meeting(**ACTIVE)
    assert await _refused(world, mine) == (409, code)
    await _where_it_was(world, mine)
    assert asked.calls == []
    busy = [p["type"] for p in await _told()]
    assert busy == ([KINDS[2]] if code == "service_busy" else [])


async def test_a_service_busy_with_what_the_core_does_not_see(
    world: World, services: Callable[..., None], asked: FakeConnector
) -> None:
    services(main=None, reserve=1)
    asked.busy.add("reserve")
    mine = await world.meeting(**ACTIVE)
    assert await _refused(world, mine) == (409, "service_busy")
    assert await _refused(world, mine) == (409, "service_busy")
    await _where_it_was(world, mine)
    assert asked.asked("create") == []
    # Told once a minute: the two carry one key, or two of two minutes.
    assert len({p["idempotency_key"] for p in await _told()}) <= 2


@pytest.mark.parametrize(
    "error", [ServiceDownError("no"), ServiceRefusedError("401"), RuntimeError("x")]
)
async def test_the_next_service_did_not_make_the_meeting(
    error: Exception,
    world: World,
    services: Callable[..., None],
    asked: FakeConnector,
) -> None:
    services(main=None, reserve=1)
    asked.answers["create", "reserve"] = error
    mine = await world.meeting(**ACTIVE)
    assert await _refused(world, mine) == (503, "service_unreachable")
    await _where_it_was(world, mine)
    assert await _told() == []
    # The place it held is free at once.
    del asked.answers["create", "reserve"]
    await _press(world, mine)
    assert len(await world.rows_of(mine)) == 2


STATES = {
    "cancelled": ({"practice": "cancelled"}, ACTIVE, (409, "practice_cancelled")),
    "completed": ({"practice": "completed"}, ACTIVE, (409, "practice_over")),
    "a draft": ({"practice": "draft"}, ACTIVE, (409, "practice_over")),
    "over by the clock": (
        {"starts": timedelta(days=-4)},
        ACTIVE,
        (409, "practice_over"),
    ),
    "no place yet": ({}, {"status": "no_place"}, (409, "no_meeting")),
    "waiting for a place": ({}, {}, (409, "no_meeting")),
}


@pytest.mark.parametrize("case", STATES)
async def test_which_practices_are_not_moved(
    case: str, world: World, services: Callable[..., None], asked: FakeConnector
) -> None:
    services(main=None, reserve=None)
    practice, row, expected = STATES[case]
    mine = await world.meeting(**practice, **row)
    assert await _refused(world, mine) == expected
    assert asked.calls == []


async def test_only_its_own_master_moves_it(
    world: World, services: Callable[..., None], asked: FakeConnector
) -> None:
    services(main=None, reserve=None)
    mine = await world.meeting(**ACTIVE)
    other = await _person(world, mine, "confirmed")
    status, _ = await _refused(world, mine, by=other)
    assert status == 403
    await _where_it_was(world, mine)


# -- 3. Presses ------------------------------------------------------------------


async def test_a_second_press_does_not_move_it_further(
    world: World, services: Callable[..., None], asked: FakeConnector
) -> None:
    services(main=None, reserve=None, third=None)
    mine = await world.meeting(**ACTIVE)
    await _press(world, mine)
    await _press(world, mine)
    assert [r.connection for r in await world.rows_of(mine)] == ["main", "reserve"]
    # Pressed on the new meeting, it is another move.
    await _press(world, mine, seen=2)
    assert (await world.rows_of(mine))[-1].connection == "third"
    keys = [p["idempotency_key"] for p in await _told()]
    assert len(keys) == len(set(keys)) == 2


async def test_two_presses_at_once_make_one_meeting(
    world: World, services: Callable[..., None], asked: FakeConnector
) -> None:
    services(main=None, reserve=None, third=None)
    mine = await world.meeting(**ACTIVE)
    inside, go = asyncio.Event(), asyncio.Event()

    async def slow() -> None:
        inside.set()
        await go.wait()

    asked.answers["create", "reserve"] = slow
    first = asyncio.create_task(_press(world, mine))
    await asyncio.wait_for(inside.wait(), 5)
    assert await _refused(world, mine) == (409, "move_in_progress")
    go.set()
    await asyncio.wait_for(first, 5)
    assert len(asked.asked("create")) == 1
    assert len(await world.rows_of(mine)) == 2


# -- 4. Meanwhile ----------------------------------------------------------------


async def test_a_practice_cancelled_during_its_move_leaves_no_meeting_open(
    world: World, services: Callable[..., None], asked: FakeConnector
) -> None:
    services(main=None, reserve=None)
    mine = await world.meeting(**ACTIVE)

    async def cancel() -> None:
        await world.act(mine, meeting_is_off, status="cancelled")

    asked.answers["create", "reserve"] = cancel
    assert await _refused(world, mine) == (409, "practice_cancelled")
    assert await _told() == []
    await poll_cycle()
    assert sorted(asked.asked("close")) == [("main", "x-1"), ("reserve", "reserve-1")]


async def test_a_move_overtaken_ends_the_meeting_it_made(
    world: World, services: Callable[..., None], asked: FakeConnector
) -> None:
    services(main=None, reserve=None)
    mine = await world.meeting(**ACTIVE)

    async def lose() -> None:
        async with get_session_factory()() as session:
            await session.execute(
                text(
                    "UPDATE practice_meetings SET move_until = now() + "
                    "interval '1 minute' WHERE id = :i"
                ),
                {"i": mine},
            )
            await session.commit()

    asked.answers["create", "reserve"] = lose
    assert await _refused(world, mine) == (409, "move_in_progress")
    assert asked.asked("close") == [("reserve", "reserve-1")]
    assert len(await world.rows_of(mine)) == 1


async def test_a_creation_under_way_does_not_take_the_place_of_the_move(
    world: World, services: Callable[..., None], asked: FakeConnector
) -> None:
    """The first service answers "down" while the master is moving the
    practice: the worker does not take the next one for itself too."""
    services(main=None, reserve=None)
    mine = await world.meeting(connection="main")
    moving, down = asyncio.Event(), asyncio.Event()

    async def slow_down() -> None:
        await down.wait()
        raise ServiceDownError("no answer")

    async def slow_move() -> None:
        moving.set()
        await down.wait()
        await asyncio.sleep(0.2)

    asked.answers["create", "main"] = slow_down
    asked.answers["create", "reserve"] = slow_move
    worker = asyncio.create_task(create_one(mine))
    await asyncio.sleep(0.1)
    press = asyncio.create_task(_press(world, mine))
    await asyncio.wait_for(moving.wait(), 5)
    down.set()
    await asyncio.wait_for(asyncio.gather(worker, press), 5)
    assert [n for n, _ in asked.asked("create")].count("reserve") == 1
    old, new = await world.rows_of(mine)
    assert (old.status, new.status, new.connection) == ("moved", "active", "reserve")
    # The row left behind names the service it was on, not the move's.
    assert old.connection == "main"


async def test_a_running_practice_moves(
    world: World, services: Callable[..., None], asked: FakeConnector
) -> None:
    services(main=None, reserve=1)
    world.at = datetime.now(UTC)
    mine = await world.meeting(starts=-HOUR / 2, practice="live", **ACTIVE)
    await _press(world, mine)
    assert len(await world.rows_of(mine)) == 2


# -- 5. The socket ---------------------------------------------------------------


def test_nothing_moves_a_practice_past_the_socket() -> None:
    """Every mention of move_meeting in the application, by the syntax tree:
    its definition and the one call in master_moves. Pair: that call is
    there."""
    root = Path(application.__file__).parent
    found: list[tuple[str, str]] = []
    for path in root.rglob("*.py"):
        tree = ast.parse(path.read_text(encoding="utf-8"))
        inside: dict[ast.AST, str] = {}
        for outer in ast.walk(tree):
            if isinstance(outer, ast.FunctionDef | ast.AsyncFunctionDef):
                for node in ast.walk(outer):
                    inside.setdefault(node, outer.name)
        for node in ast.walk(tree):
            named = (isinstance(node, ast.Name) and node.id == "move_meeting") or (
                isinstance(node, ast.Attribute) and node.attr == "move_meeting"
            )
            imported = isinstance(node, ast.ImportFrom | ast.Import) and any(
                a.name.split(".")[-1] == "move_meeting" for a in node.names
            )
            if named or imported:
                where = str(path.relative_to(root))
                found.append((where, inside.get(node, "")))
    assert found == [("modules/stream/move.py", "master_moves")]
