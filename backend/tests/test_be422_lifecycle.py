# =============================================================================
# BE-422 -- the worker of the meetings' life (app/modules/stream/lifecycle.py)
# and the marks the acts leave it (meetings.py)
# =============================================================================
#
# What is pinned here:
#   1. a publication's meeting: a place, then the service, in one cycle;
#   2. two workers on one meeting ask the service ONCE; the mark of a worker
#      that died is taken over, and what it says later is not written;
#   3. a service down hands the creation on, a refusal does not; the cap; the
#      master's "try again" starts from the first service;
#   4. a practice cancelled or moved on while its meeting is being made: the
#      meeting is ended, the row is not brought back to life;
#   5. a new time: the place first, then the service, a change made during the
#      call goes out again;
#   6. closing: not before its time, a meeting gone is closed, the cap;
#   7. NO TRANSACTION is open while a service is called;
#   8. one meeting's failure does not stop the others.
# =============================================================================

import asyncio
from collections.abc import AsyncGenerator, Callable
from datetime import UTC, datetime, timedelta
from functools import partial

import pytest
from sqlalchemy import text

from app.core.config import settings
from app.core.database import get_session_factory
from app.modules.practices.models import Practice
from app.modules.stream import lifecycle
from app.modules.stream.contract import ServiceDownError, ServiceRefusedError
from app.modules.stream.lifecycle import change_one, close_one, create_one, poll_cycle
from app.modules.stream.meetings import (
    ask_again,
    current_meeting,
    meeting_is_off,
    meeting_must_follow,
    want_meeting,
)
from app.modules.stream.models import PracticeMeeting
from tests.stream_world import HOUR, FakeConnector, World, connect, install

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


def _soon(minutes: int = 2) -> datetime:
    return datetime.now(UTC) + timedelta(minutes=minutes)


# -- 1. A publication ------------------------------------------------------------


async def test_a_wanted_meeting_is_made_in_one_cycle(
    world: World, services: Callable[..., None], asked: FakeConnector
) -> None:
    services(main=None, reserve=1)
    probe = await world.meeting(practice="draft", status="cancelled")

    practice = await world.practice()
    async with get_session_factory()() as session:
        want_meeting(await session.get(Practice, practice), session)
        await session.commit()
    await poll_cycle()
    ((name, terms),) = asked.asked("create")
    assert (name, terms.practice_id, terms.generation) == ("main", practice, 1)
    assert terms.ends_at == world.at + HOUR
    async with get_session_factory()() as session:
        row = await current_meeting(practice, session)
    assert (row.status, row.connection, row.connector) == ("active", "main", "c-main")
    assert (row.external_id, row.connector_data) == ("main-1", {"n": 1})
    assert row.work_until is None and row.fallback is False
    assert (await world.row(probe)).status == "cancelled"


async def test_with_the_option_off_no_meeting_is_wanted(
    world: World, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "option_stream", False)
    practice = await world.practice()
    async with get_session_factory()() as session:
        want_meeting(await session.get(Practice, practice), session)
        await session.commit()
        assert await current_meeting(practice, session) is None


async def test_no_place_is_said_and_no_service_is_asked(
    world: World, services: Callable[..., None], asked: FakeConnector
) -> None:
    services(main=1)
    await world.meeting(**ACTIVE)
    mine = await world.meeting()
    await poll_cycle()
    assert (await world.row(mine)).status == "no_place"
    assert asked.calls == []


# -- 2. One caller at a time -----------------------------------------------------


async def test_two_workers_ask_the_service_once(
    world: World, services: Callable[..., None], asked: FakeConnector
) -> None:
    services(main=None)
    mine = await world.meeting(connection="main")
    inside, go = asyncio.Event(), asyncio.Event()

    async def slow() -> None:
        inside.set()
        await go.wait()

    asked.answers["create", "main"] = slow
    first = asyncio.create_task(create_one(mine))
    await asyncio.wait_for(inside.wait(), 5)
    assert await create_one(mine) is False
    await poll_cycle()
    go.set()
    assert await asyncio.wait_for(first, 5) is True
    assert len(asked.asked("create")) == 1
    assert (await world.row(mine)).status == "active"


async def test_a_dead_workers_mark_is_taken_over_and_its_late_word_ignored(
    world: World, services: Callable[..., None], asked: FakeConnector
) -> None:
    services(main=None)
    mine = await world.meeting(connection="main")
    inside, go = asyncio.Event(), asyncio.Event()

    async def slow() -> None:
        if not inside.is_set():
            inside.set()
            await go.wait()

    asked.answers["create", "main"] = slow
    lost = asyncio.create_task(create_one(mine))
    await asyncio.wait_for(inside.wait(), 5)
    async with get_session_factory()() as session:
        await session.execute(
            text("UPDATE practice_meetings SET work_until = now() - interval '1 s'")
        )
        await session.commit()
    assert await create_one(mine) is True
    made = (await world.row(mine)).external_id
    go.set()
    await asyncio.wait_for(lost, 5)
    row = await world.row(mine)
    assert (row.status, row.external_id) == ("active", made)


# -- 3. Down, refused, asked again -----------------------------------------------


async def test_a_service_down_hands_the_creation_on(
    world: World, services: Callable[..., None], asked: FakeConnector
) -> None:
    services(main=None, second=None, third=None)
    asked.answers["create", "main"] = ServiceDownError("no answer")
    asked.answers["create", "second"] = ServiceDownError("no answer")
    mine = await world.meeting()
    await poll_cycle()
    assert [n for n, _ in asked.asked("create")] == ["main", "second", "third"]
    row = await world.row(mine)
    assert (row.connection, row.status, row.fallback) == ("third", "active", True)
    assert row.generation == 1 and row.last_sync_error is None


async def test_the_last_service_down_is_tried_there_up_to_the_cap(
    world: World, services: Callable[..., None], asked: FakeConnector
) -> None:
    services(main=None)
    asked.answers["create", "main"] = ServiceDownError("no answer")
    mine = await world.meeting()
    for _ in range(settings.stream_create_max_retries + 2):
        await poll_cycle()
    row = await world.row(mine)
    assert len(asked.asked("create")) == settings.stream_create_max_retries
    assert (row.status, row.connection) == ("create_failed", "main")
    assert row.last_sync_error == "no answer"


@pytest.mark.parametrize("error", [ServiceRefusedError("401"), RuntimeError("boom")])
async def test_a_refusal_stays_with_its_service(
    error: Exception,
    world: World,
    services: Callable[..., None],
    asked: FakeConnector,
) -> None:
    services(main=None, reserve=None)
    asked.answers["create", "main"] = error
    mine = await world.meeting()
    await poll_cycle()
    row = await world.row(mine)
    assert [n for n, _ in asked.asked("create")] == ["main"]
    assert (row.connection, row.status) == ("main", "create_failed")
    assert row.work_until is None and row.retry_count == 1
    # An error of ours is named by its class: its words may hold anything.
    assert row.last_sync_error in ("401", "RuntimeError")


async def test_a_final_refusal_is_not_repeated(
    world: World, services: Callable[..., None], asked: FakeConnector
) -> None:
    services(main=None)
    asked.answers["create", "main"] = ServiceRefusedError("over", final=True)
    await world.meeting()
    await poll_cycle()
    await poll_cycle()
    assert len(asked.asked("create")) == 1


async def test_a_spoilt_creation_is_made_anew(
    world: World, services: Callable[..., None], asked: FakeConnector
) -> None:
    services(main=None)
    asked.answers["create", "main"] = ServiceRefusedError("key used", anew=True)
    mine = await world.meeting()
    await poll_cycle()
    del asked.answers["create", "main"]
    await poll_cycle()
    old, new = await world.rows_of(mine)
    assert (old.status, new.status, new.generation) == ("replaced", "active", 2)


@pytest.mark.parametrize("status", ["no_place", "create_failed"])
async def test_asked_again_it_starts_from_the_first_service(
    status: str, world: World, services: Callable[..., None], asked: FakeConnector
) -> None:
    services(main=None, reserve=None)
    over = {} if status == "no_place" else {"connection": "reserve"}
    mine = await world.meeting(status=status, retry_count=5, fallback=True, **over)
    await poll_cycle()
    assert asked.calls == []  # left alone until asked
    assert await world.act(mine, ask_again) is not None
    await poll_cycle()
    row = await world.row(mine)
    assert (row.connection, row.status, row.fallback) == ("main", "active", False)


@pytest.mark.parametrize(
    "row", [ACTIVE, {}, {"connection": "main"}, {"status": "cancelled"}]
)
async def test_there_is_nothing_to_ask_again_of(
    row: dict, world: World, services: Callable[..., None]
) -> None:
    services(main=None)
    mine = await world.meeting(**row)
    assert await world.act(mine, ask_again) is None


async def test_a_service_gone_before_the_creation_gives_the_place_back(
    world: World, services: Callable[..., None], asked: FakeConnector
) -> None:
    services(main=None)
    mine = await world.meeting(connection="gone")
    await poll_cycle()
    await poll_cycle()
    row = await world.row(mine)
    assert (row.connection, row.status) == ("main", "active")


# -- 4. Cancelled or moved on meanwhile ------------------------------------------


@pytest.mark.parametrize("meanwhile", ["cancelled", "moved"])
async def test_a_meeting_made_too_late_is_ended_and_its_row_stays(
    meanwhile: str,
    world: World,
    services: Callable[..., None],
    asked: FakeConnector,
) -> None:
    services(main=None)
    mine = await world.meeting(connection="main")

    async def change() -> None:
        if meanwhile == "cancelled":
            await world.act(mine, meeting_is_off, status="cancelled")
        else:
            async with get_session_factory()() as session:
                await session.execute(
                    text("UPDATE practice_meetings SET status = 'moved' WHERE id = :i"),
                    {"i": mine},
                )
                await session.commit()

    asked.answers["create", "main"] = change
    assert await create_one(mine) is True
    row = await world.row(mine)
    assert (row.status, row.close_pending) == (meanwhile, True)
    assert await close_one(mine) is True
    assert asked.asked("close") == [("main", row.external_id)]


async def test_a_practice_cancelled_before_its_creation_gets_no_meeting(
    world: World, services: Callable[..., None], asked: FakeConnector
) -> None:
    services(main=None)
    waiting = await world.meeting()
    placed = await world.meeting(connection="main")
    for m in (waiting, placed):
        await world.act(m, meeting_is_off, status="cancelled")
    await poll_cycle()
    assert asked.calls == []
    assert (await world.row(waiting)).status == "cancelled"
    assert (await world.row(placed)).status == "cancelled"


# -- 5. A new time ---------------------------------------------------------------


async def test_a_change_is_told_once(
    world: World, services: Callable[..., None], asked: FakeConnector
) -> None:
    services(main=None)
    mine = await world.meeting(**ACTIVE, connector_data={"k": 1})
    await world.act(mine, meeting_must_follow, scheduled_at=world.at + HOUR)
    await poll_cycle()
    await poll_cycle()
    ((name, (external_id, data, terms)),) = asked.asked("change")
    assert (name, external_id, data) == ("main", "x-1", {"k": 1})
    assert terms.starts_at == world.at + HOUR


async def test_a_change_during_the_call_goes_out_again(
    world: World, services: Callable[..., None], asked: FakeConnector
) -> None:
    services(main=None)
    mine = await world.meeting(**ACTIVE)
    await world.act(mine, meeting_must_follow, duration_minutes=70)

    async def again() -> None:
        del asked.answers["change", "main"]
        await world.act(mine, meeting_must_follow, duration_minutes=80)

    asked.answers["change", "main"] = again
    await change_one(mine)
    await change_one(mine)
    told = [about[2].duration_minutes for _, about in asked.asked("change")]
    assert told == [70, 80]
    assert await change_one(mine) is False


async def test_a_new_time_without_a_place_starts_the_meeting_over(
    world: World, services: Callable[..., None], asked: FakeConnector
) -> None:
    services(main=1, reserve=None)
    await world.meeting(**ACTIVE)
    mine = await world.meeting(starts=5 * HOUR, **(ACTIVE | {"external_id": "x-2"}))
    await world.act(mine, meeting_must_follow, scheduled_at=world.at)
    await poll_cycle()
    old, new = await world.rows_of(mine)
    assert old.status == "replaced" and old.close_pending is False
    assert asked.asked("close") == [("main", "x-2")]
    assert (new.connection, new.status) == ("reserve", "active")
    # The first service with a place at the new time: a choice, no fallback.
    assert new.fallback is False


async def test_a_new_time_gives_a_meeting_without_a_place_another_try(
    world: World, services: Callable[..., None], asked: FakeConnector
) -> None:
    services(main=1)
    await world.meeting(**ACTIVE)
    mine = await world.meeting(status="no_place")
    await world.act(mine, meeting_must_follow, scheduled_at=world.at + 5 * HOUR)
    await poll_cycle()
    assert (await world.row(mine)).status == "active"


@pytest.mark.parametrize(
    ("error", "tries"),
    [
        (ServiceDownError("no answer"), 2),
        (ServiceRefusedError("401"), 2),
        (ServiceRefusedError("422", final=True), 1),
        (ServiceRefusedError("404", gone=True), 1),
    ],
)
async def test_which_changes_are_told_again(
    error: Exception,
    tries: int,
    world: World,
    services: Callable[..., None],
    asked: FakeConnector,
) -> None:
    services(main=None)
    asked.answers["change", "main"] = error
    mine = await world.meeting(**ACTIVE)
    await world.act(mine, meeting_must_follow, duration_minutes=70)
    await poll_cycle()
    await poll_cycle()
    assert len(asked.asked("change")) == tries


# -- 6. Closing ------------------------------------------------------------------


async def test_a_cancelled_practice_closes_every_meeting_it_has(
    world: World, services: Callable[..., None], asked: FakeConnector
) -> None:
    services(main=None, reserve=None)
    mine = await world.meeting(
        **(ACTIVE | {"status": "moved"}), close_pending=True, close_after=_soon()
    )
    async with get_session_factory()() as session:
        session.add(
            PracticeMeeting(
                practice_id=(await world.row(mine)).practice_id,
                generation=2,
                connection="reserve",
                connector="c-reserve",
                status="active",
                external_id="y-1",
            )
        )
        await session.commit()
    await poll_cycle()
    assert asked.calls == []  # not before its time
    await world.act(mine, meeting_is_off, status="cancelled")
    await poll_cycle()
    assert sorted(asked.asked("close")) == [("main", "x-1"), ("reserve", "y-1")]


async def test_a_meeting_gone_is_closed_and_a_silent_service_is_asked_to_the_cap(
    world: World, services: Callable[..., None], asked: FakeConnector
) -> None:
    services(main=None, reserve=None)
    asked.answers["close", "main"] = ServiceRefusedError("404", gone=True)
    asked.answers["close", "reserve"] = ServiceDownError("no answer")
    gone = await world.meeting(**ACTIVE, close_pending=True)
    silent = await world.meeting(
        **(ACTIVE | {"connection": "reserve"}), close_pending=True
    )
    for _ in range(settings.stream_close_max_retries + 2):
        await poll_cycle()
    names = [n for n, _ in asked.asked("close")]
    assert names.count("main") == 1
    assert names.count("reserve") == settings.stream_close_max_retries
    assert (await world.row(gone)).close_pending is False
    assert (await world.row(silent)).close_pending is True


# -- 7, 8 ------------------------------------------------------------------------


@pytest.mark.parametrize("what", ["create", "change", "close"])
async def test_no_transaction_is_open_during_a_call(
    what: str, world: World, services: Callable[..., None], asked: FakeConnector
) -> None:
    services(main=None)
    seen: list[int] = []

    async def look() -> None:
        async with get_session_factory()() as session:
            seen.append(
                (
                    await session.execute(
                        text(
                            "SELECT count(*) FROM pg_stat_activity WHERE "
                            "datname = current_database() AND "
                            "pid <> pg_backend_pid() AND state LIKE 'idle in %'"
                        )
                    )
                ).scalar_one()
            )

    asked.answers[what, "main"] = look
    if what == "create":
        assert await create_one(await world.meeting(connection="main"))
    elif what == "change":
        assert await change_one(await world.meeting(**ACTIVE, patch_seq=1))
    else:
        assert await close_one(await world.meeting(**ACTIVE, close_pending=True))
    assert seen == [0]


async def test_one_failure_does_not_stop_the_others(
    world: World,
    services: Callable[..., None],
    asked: FakeConnector,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    services(main=None)
    bad, good = await world.meeting(), await world.meeting()
    place = lifecycle.take_place

    async def broken(row_id, session, **over):
        if row_id == bad:
            raise RuntimeError("boom")
        return await place(row_id, session, **over)

    monkeypatch.setattr(lifecycle, "take_place", broken)
    await poll_cycle()
    assert (await world.row(good)).status == "active"
    assert (await world.row(bad)).status == "pending_creation"
