# =============================================================================
# BE-422 -- a meeting's place at a stream service
# (app/modules/stream/places.py)
# =============================================================================
#
# What is pinned here:
#   1. RACES, on real transactions of their own: two workers on the last place
#      of a service with the limit 1 -- one takes it, the other's row says "no
#      place"; the same between a creation and a move, two moves, a creation
#      and a new time, and ten workers on three places. The second worker
#      WAITS for the first (seen in pg_locks), it does not merely come later;
#   2. the lock is the last one: nobody waits for a row while holding it;
#   3. the rule: which times meet, which practices and marks hold a place;
#   4. the choice: the first of the list with a place; a fallback goes only
#      further; a move goes only forward, from a service gone -- from the
#      first.
# The services are invented: the core knows none by name.
# =============================================================================

import asyncio
from collections.abc import AsyncGenerator, Awaitable, Callable
from datetime import UTC, datetime, timedelta
from functools import partial

import pytest
from sqlalchemy import delete, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_session_factory
from app.modules.practices.models import Practice
from app.modules.stream import places
from app.modules.stream.connections import Connection
from app.modules.stream.models import PracticeMeeting
from app.modules.stream.places import (
    NoMove,
    hold_next_place,
    keep_place,
    take_place,
)
from tests.stream_world import HOUR, World, connect


@pytest.fixture
def services(monkeypatch: pytest.MonkeyPatch) -> Callable[..., None]:
    return partial(connect, monkeypatch)


@pytest.fixture
async def world() -> AsyncGenerator[World, None]:
    made = World()
    await made.begin()
    yield made
    await made.end()


async def _own[T](step: Callable[[AsyncSession], Awaitable[T]]) -> T:
    """One worker's step: a transaction of its own."""
    async with get_session_factory()() as session:
        result = await step(session)
        await session.commit()
        return result


async def _waiting_for_places() -> int:
    async with get_session_factory()() as session:
        return (
            await session.execute(
                text(
                    "SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' "
                    "AND NOT granted AND ((classid::bigint << 32) | objid::bigint) "
                    "= :key"
                ),
                {"key": places._PLACES_LOCK_KEY},
            )
        ).scalar_one()


async def _race[A, B](
    first: Callable[[AsyncSession], Awaitable[A]],
    second: Callable[[AsyncSession], Awaitable[B]],
) -> tuple[A, B]:
    """`first` has done its step and not committed when `second` starts;
    `second` is seen waiting for the lock; then `first` commits."""
    async with get_session_factory()() as session:
        one = await first(session)
        other = asyncio.create_task(_own(second))
        for _ in range(200):
            if other.done() or await _waiting_for_places():
                break
            await asyncio.sleep(0.01)
        assert not other.done(), "the second worker did not wait for the first"
        await session.commit()
    return one, await asyncio.wait_for(other, 5)


# -- 1. Races --------------------------------------------------------------------


async def test_two_workers_on_the_last_place(
    world: World, services: Callable[..., None]
) -> None:
    services(only=1)
    a, b = await world.meeting(), await world.meeting()
    one, two = await _race(lambda s: take_place(a, s), lambda s: take_place(b, s))
    assert one is not None and two is None
    won, lost = await world.row(a), await world.row(b)
    assert (won.connection, won.status) == ("only", "pending_creation")
    assert (lost.connection, lost.status) == (None, "no_place")


async def test_two_workers_at_once_with_no_one_put_first(
    world: World, services: Callable[..., None]
) -> None:
    services(only=1)
    for _ in range(10):
        pair = [await world.meeting(starts=HOUR), await world.meeting(starts=HOUR)]
        await asyncio.gather(*(_own(lambda s, m=m: take_place(m, s)) for m in pair))
        rows = [await world.row(m) for m in pair]
        assert sorted(r.status for r in rows) == ["no_place", "pending_creation"]
        async with get_session_factory()() as session:
            await session.execute(
                delete(Practice).where(Practice.id.in_([r.practice_id for r in rows]))
            )
            await session.commit()


async def test_ten_workers_on_three_places(
    world: World, services: Callable[..., None]
) -> None:
    services(only=3)
    waiting = [await world.meeting() for _ in range(10)]
    await asyncio.gather(*(_own(lambda s, m=m: take_place(m, s)) for m in waiting))
    held = [(await world.row(m)).status for m in waiting]
    assert (held.count("pending_creation"), held.count("no_place")) == (3, 7)


async def test_a_creation_and_a_move_on_the_last_place(
    world: World, services: Callable[..., None]
) -> None:
    services(main=None, reserve=1)
    moving = await world.meeting(connection="main", status="active", external_id="1")
    down = await world.meeting(connection="main", status="create_failed")
    held, taken = await _race(
        lambda s: hold_next_place(moving, s),
        lambda s: take_place(down, s, after="main"),
    )
    assert isinstance(held, Connection) and held.name == "reserve"
    assert taken is None
    row = await world.row(down)
    # Nowhere further: it stays on its service, for the next attempt there.
    assert (row.connection, row.status) == ("main", "create_failed")


async def test_a_move_after_a_creation_finds_the_place_taken(
    world: World, services: Callable[..., None]
) -> None:
    services(main=None, reserve=1)
    moving = await world.meeting(connection="main", status="active", external_id="1")
    down = await world.meeting(connection="main", status="create_failed")
    taken, held = await _race(
        lambda s: take_place(down, s, after="main"),
        lambda s: hold_next_place(moving, s),
    )
    assert taken is not None and held is NoMove.BUSY
    assert (await world.row(moving)).move_to is None


async def test_two_moves_on_the_last_place(
    world: World, services: Callable[..., None]
) -> None:
    services(main=None, reserve=1)
    a = await world.meeting(connection="main", status="active", external_id="1")
    b = await world.meeting(connection="main", status="active", external_id="2")
    one, two = await _race(
        lambda s: hold_next_place(a, s), lambda s: hold_next_place(b, s)
    )
    assert isinstance(one, Connection) and two is NoMove.BUSY


async def test_a_new_time_and_a_creation_on_the_last_place(
    world: World, services: Callable[..., None]
) -> None:
    services(only=1)
    placed = await world.meeting(
        starts=5 * HOUR, connection="only", status="active", external_id="1"
    )
    waiting = await world.meeting()
    await world.set_practice(placed, scheduled_at=world.at + timedelta(0))
    # Its new time stands in the table: it holds the place there already.
    kept, taken = await _race(
        lambda s: keep_place(placed, s), lambda s: take_place(waiting, s)
    )
    assert kept is True and taken is None


async def test_two_new_times_that_meet_leave_one_place(
    world: World, services: Callable[..., None]
) -> None:
    services(only=1)
    a = await world.meeting(connection="only", status="active", external_id="1")
    b = await world.meeting(
        starts=5 * HOUR, connection="only", status="active", external_id="2"
    )
    await world.set_practice(a, scheduled_at=world.at + 2 * HOUR)
    await world.set_practice(b, scheduled_at=world.at + 2 * HOUR)
    kept = await _race(lambda s: keep_place(a, s), lambda s: keep_place(b, s))
    assert kept == (False, True)
    old, new = await world.rows_of(a)
    assert (old.status, old.close_pending) == ("replaced", True)
    assert (new.generation, new.connection, new.status) == (2, None, "pending_creation")


# -- 2. The lock is the last one -------------------------------------------------


async def test_a_worker_waiting_for_a_row_does_not_hold_the_places(
    world: World, services: Callable[..., None]
) -> None:
    services(only=1)
    held, free = await world.meeting(), await world.meeting(starts=5 * HOUR)
    async with get_session_factory()() as act:
        await act.execute(
            select(PracticeMeeting).where(PracticeMeeting.id == held).with_for_update()
        )
        stuck = asyncio.create_task(_own(lambda s: take_place(held, s)))
        await asyncio.sleep(0.2)
        assert not stuck.done()
        # Another worker takes its place meanwhile.
        assert await asyncio.wait_for(_own(lambda s: take_place(free, s)), 5)
        await act.rollback()
    assert await asyncio.wait_for(stuck, 5)


# -- 3. The rule -----------------------------------------------------------------

THEIRS = {"connection": "only", "status": "active", "external_id": "1"}

MEETS = {
    "the same time": ({}, True),
    "ends as it starts": ({"starts": -HOUR}, False),
    "starts as it ends": ({"starts": HOUR}, False),
    "a minute over its start": ({"starts": -HOUR, "minutes": 61}, True),
    "inside it": ({"starts": HOUR / 4, "minutes": 10}, True),
    "around it": ({"starts": -HOUR, "minutes": 240}, True),
    "live": ({"practice": "live"}, True),
    "cancelled": ({"practice": "cancelled"}, False),
    "finished early": ({"practice": "completed"}, False),
    "a draft": ({"practice": "draft"}, False),
    "at another service": ({"connection": "other"}, False),
    "not made yet": ({"status": "pending_creation", "external_id": None}, True),
    "its creation failed": ({"status": "create_failed", "external_id": None}, True),
    "replaced": ({"status": "replaced"}, False),
    "moved away": ({"status": "moved"}, False),
}


@pytest.mark.parametrize("case", MEETS)
async def test_what_holds_a_place(
    case: str, world: World, services: Callable[..., None]
) -> None:
    over, holds = MEETS[case]
    services(only=1)
    await world.meeting(**(THEIRS | over))
    mine = await world.meeting()
    taken = await _own(lambda s: take_place(mine, s))
    assert (taken is None) is holds


@pytest.mark.parametrize(("left", "holds"), [(60, True), (-1, False)])
async def test_a_move_under_way_holds_a_place_until_its_mark_is_out(
    left: int, holds: bool, world: World, services: Callable[..., None]
) -> None:
    services(only=1)
    await world.meeting(
        connection="gone",
        status="active",
        external_id="1",
        move_to="only",
        move_until=datetime.now(UTC) + timedelta(seconds=left),
    )
    mine = await world.meeting()
    assert (await _own(lambda s: take_place(mine, s)) is None) is holds


async def test_a_running_practice_meets_nothing_already_over(
    world: World, services: Callable[..., None]
) -> None:
    services(only=1)
    world.at = datetime.now(UTC)
    await world.meeting(starts=-2 * HOUR, minutes=90, **THEIRS)  # over, not closed
    mine = await world.meeting(starts=-HOUR, minutes=120)
    assert await _own(lambda s: take_place(mine, s)) is not None


async def test_no_limit_is_no_limit(
    world: World, services: Callable[..., None]
) -> None:
    services(only=None)
    for number in range(3):
        await world.meeting(**(THEIRS | {"external_id": str(number)}))
    mine = await world.meeting()
    assert await _own(lambda s: take_place(mine, s)) is not None


# -- 4. The choice ---------------------------------------------------------------


async def test_the_first_service_with_a_place_takes_it(
    world: World, services: Callable[..., None]
) -> None:
    services(main=1, second=1, third=1)
    waiting = [await world.meeting() for _ in range(4)]
    for m in waiting:
        await _own(lambda s, m=m: take_place(m, s))
    rows = [await world.row(m) for m in waiting]
    assert [r.connection for r in rows] == ["main", "second", "third", None]
    assert [r.connector for r in rows] == ["c-main", "c-second", "c-third", None]
    # Full is not down: a later service by its place is no fallback.
    assert [r.fallback for r in rows] == [False] * 4


async def test_nothing_connected_is_no_place(
    world: World, services: Callable[..., None]
) -> None:
    services()
    mine = await world.meeting()
    assert await _own(lambda s: take_place(mine, s)) is None
    assert (await world.row(mine)).status == "no_place"


async def test_a_service_down_at_the_creation_hands_it_further_only(
    world: World, services: Callable[..., None]
) -> None:
    services(main=None, second=None, third=None)
    mine = await world.meeting(connection="second", status="create_failed")
    taken = await _own(lambda s: take_place(mine, s, after="second"))
    row = await world.row(mine)
    assert taken is not None and (row.connection, row.fallback) == ("third", True)


@pytest.mark.parametrize(
    "row",
    [
        THEIRS,
        {"status": "cancelled"},
        {"status": "no_place"},
        {"connection": "only", "status": "pending_creation"},
    ],
)
async def test_a_row_that_waits_for_no_place_is_left_alone(
    row: dict, world: World, services: Callable[..., None]
) -> None:
    services(only=None)
    mine = await world.meeting(**row)
    assert await _own(lambda s: take_place(mine, s)) is None
    left = await world.row(mine)
    assert (left.status, left.connection) == (row["status"], row.get("connection"))


async def test_a_practice_cancelled_before_its_place_gets_none(
    world: World, services: Callable[..., None]
) -> None:
    services(only=None)
    mine = await world.meeting(practice="cancelled")
    assert await _own(lambda s: take_place(mine, s)) is None
    assert (await world.row(mine)).status == "cancelled"


MOVES = {
    "to the next": ("main", {"main": None, "b": None, "c": None}, "b"),
    "over a full one": ("main", {"main": None, "full": 1, "c": None}, "c"),
    "never back": ("c", {"main": None, "b": None, "c": None}, NoMove.NO_NEXT),
    "the only one": ("main", {"main": None}, NoMove.NO_NEXT),
    "the next is full": ("main", {"main": None, "full": 1}, NoMove.BUSY),
    "its service gone": ("gone", {"main": None, "b": None}, "main"),
    "nothing connected": ("gone", {}, NoMove.NO_NEXT),
}


@pytest.mark.parametrize("case", MOVES)
async def test_a_move_goes_forward(
    case: str, world: World, services: Callable[..., None]
) -> None:
    here, limits, expected = MOVES[case]
    services(**limits)
    await world.meeting(connection="full", status="active", external_id="f")
    mine = await world.meeting(connection=here, status="active", external_id="1")
    held = await _own(lambda s: hold_next_place(mine, s))
    row = await world.row(mine)
    if isinstance(expected, NoMove):
        assert held is expected and row.move_to is None
    else:
        assert isinstance(held, Connection) and held.name == row.move_to == expected
    # Nothing is moved yet: the people are where they were.
    assert (row.connection, row.status) == (here, "active")


async def test_a_second_press_while_a_move_is_under_way(
    world: World, services: Callable[..., None]
) -> None:
    services(main=None, reserve=None)
    mine = await world.meeting(connection="main", status="active", external_id="1")
    assert isinstance(await _own(lambda s: hold_next_place(mine, s)), Connection)
    assert await _own(lambda s: hold_next_place(mine, s)) is NoMove.UNDER_WAY


async def test_a_new_time_on_a_service_not_connected_any_more_changes_nothing(
    world: World, services: Callable[..., None]
) -> None:
    services(main=None)
    mine = await world.meeting(connection="gone", status="active", external_id="1")
    assert await _own(lambda s: keep_place(mine, s)) is True
    assert len(await world.rows_of(mine)) == 1
