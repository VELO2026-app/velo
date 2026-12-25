# =============================================================================
# VELO -- BE-424: a practice holds its slot -- (master, title, start,
# recurrence) -- only while it is still to come or running
# =============================================================================
#
# telegram_id band: 83600-83639.
#
#   1. create: a repeat of a draft, a published or a running practice is that
#      practice; of a cancelled, a completed or a deleted one -- a new one;
#   2. the winner of the race cancelled before the loser looks for it;
#   3. PATCH onto a slot: 409 practice_slot_taken, by title or by time, the
#      master or the admin, nothing written and nobody told;
#   4. a series with a session on a taken slot: 409 series_slot_taken, nothing
#      of it published;
#   5. the index of the base is the list of the model.
# =============================================================================

import re
from collections.abc import AsyncGenerator
from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest
from httpx import AsyncClient
from sqlalchemy import func, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_session_factory
from app.core.events.models import OutboxEvent
from app.core.exceptions import ConflictError
from app.modules.practices import one_on_one_service
from app.modules.practices import service as practices
from app.modules.practices.models import (
    SLOT_HOLDING_STATUSES,
    SLOT_INDEX,
    Practice,
    PracticeStatus,
)
from app.modules.practices.schemas import CreatePracticeRequest, UpdatePracticeRequest
from app.modules.users.models import User, UserRole
from tests.be254_world import admin, person
from tests.helpers import full_cleanup_range
from tests.school_race_harness import assert_no_deadlock, race

BAND_MIN, BAND_MAX = 83600, 83639

PRACTICES = "/api/v1/practices"
ADMIN_PRACTICES = "/api/v1/admin/practices"

HOLDS = ("draft", "scheduled", "live")
FREES = ("cancelled", "completed", "deleted")


@pytest.fixture(autouse=True)
async def _cleanup(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    async def _wipe() -> None:
        await full_cleanup_range(db_session, BAND_MIN, BAND_MAX, delete_users=True)
        await db_session.commit()

    await _wipe()
    yield
    await _wipe()


@pytest.fixture
async def master(client: AsyncClient) -> dict:
    return await person(
        client, BAND_MIN, "Mira", role=UserRole.MASTER,
        profile={"methods": ["meditation"]},
    )


def _at(days: int = 5) -> datetime:
    start = datetime.now(UTC) + timedelta(days=days)
    return start.replace(minute=0, second=0, microsecond=0)


def _body(title: str, at: datetime, **more) -> dict:
    return {
        "practice_type": "live",
        "direction": "meditation",
        "difficulty": "beginner",
        "title": title,
        "scheduled_at": at.isoformat(),
        "duration_minutes": 60,
        "timezone": "UTC",
        "is_free": True,
        **more,
    }


def _series(title: str, at: datetime, sessions: int = 3) -> dict:
    return _body(
        title, at,
        practice_type="series",
        recurrence={
            "period": "weekly", "days": [at.isoweekday()],
            "end": "after_count", "count": sessions,
        },
    )


async def _create(client: AsyncClient, master: dict, body: dict) -> dict:
    resp = await client.post(PRACTICES, json=body, headers=master["h"])
    assert resp.status_code == 201, resp.text
    return resp.json()


async def _patch(client: AsyncClient, master: dict, practice_id: str, **body):
    return await client.patch(
        f"{PRACTICES}/{practice_id}", json=body, headers=master["h"],
    )


async def _set(practice_id: str, **values) -> None:
    async with get_session_factory()() as s:
        await s.execute(
            update(Practice).where(Practice.id == UUID(practice_id)).values(**values)
        )
        await s.commit()


async def _rows(master: dict) -> list[Practice]:
    async with get_session_factory()() as s:
        return list(
            await s.scalars(
                select(Practice)
                .where(Practice.master_id == master["id"])
                .order_by(Practice.scheduled_at, Practice.created_at)
            )
        )


async def _events() -> int:
    async with get_session_factory()() as s:
        return await s.scalar(select(func.count()).select_from(OutboxEvent))


def _refused(resp, code: str) -> None:
    assert (resp.status_code, resp.json()["error"]) == (409, code), resp.text


# -- 1. Create ---------------------------------------------------------------------


def test_every_status_is_on_one_side() -> None:
    assert set(HOLDS) | set(FREES) == {s.value for s in PracticeStatus}
    assert set(SLOT_HOLDING_STATUSES) == set(HOLDS)


@pytest.mark.parametrize("status", HOLDS)
async def test_a_repeat_of_a_practice_in_its_slot_is_that_practice(
    client: AsyncClient, master: dict, status: str,
) -> None:
    body = _body("Slot", _at())
    first = await _create(client, master, body)
    await _set(first["id"], status=status)
    again = await _create(client, master, body)
    assert (again["id"], again["deduplicated"]) == (first["id"], True)


@pytest.mark.parametrize("status", HOLDS)
async def test_a_repeat_long_after_is_that_practice_too(
    client: AsyncClient, master: dict, status: str,
) -> None:
    """Past the window of the repeats the index says it."""
    body = _body("Slot", _at())
    first = await _create(client, master, body)
    await _set(
        first["id"], status=status, created_at=datetime.now(UTC) - timedelta(days=2),
    )
    again = await _create(client, master, body)
    assert (again["id"], again["deduplicated"]) == (first["id"], True)


@pytest.mark.parametrize("age", [timedelta(0), timedelta(days=2)])
@pytest.mark.parametrize("status", FREES)
async def test_a_practice_that_left_its_slot_is_created_anew(
    client: AsyncClient, master: dict, status: str, age: timedelta,
) -> None:
    """And the new one is what the next repeat finds."""
    body = _body("Slot", _at())
    first = await _create(client, master, body)
    await _set(first["id"], status=status, created_at=datetime.now(UTC) - age)
    second = await _create(client, master, body)
    assert second["id"] != first["id"]
    assert (second["status"], second["deduplicated"]) == ("draft", False)
    third = await _create(client, master, body)
    assert (third["id"], third["deduplicated"]) == (second["id"], True)


async def test_cancelled_by_its_master_and_created_again(
    client: AsyncClient, master: dict,
) -> None:
    """The way of the master, twice over: two cancelled ones share the slot."""
    body = _body("Slot", _at())
    seen = set()
    for _ in range(3):
        made = await _create(client, master, body)
        assert made["deduplicated"] is False
        seen.add(made["id"])
        assert (
            await _patch(client, master, made["id"], status="scheduled")
        ).status_code == 200
        gone = await client.post(
            f"{PRACTICES}/{made['id']}/cancel", json={}, headers=master["h"],
        )
        assert gone.status_code == 200, gone.text
    assert len(seen) == 3
    assert [p.status for p in await _rows(master)] == ["cancelled"] * 3


async def test_a_series_and_a_practice_share_a_start(
    client: AsyncClient, master: dict,
) -> None:
    at = _at()
    one = await _create(client, master, _body("Slot", at))
    series = await _create(client, master, _series("Slot", at))
    assert series["id"] != one["id"]


# -- 2. The race of the creation ---------------------------------------------------


def _creates(master: dict, body: dict):
    async def _call(session: AsyncSession) -> tuple[UUID, bool]:
        user = await session.get(User, master["id"])
        practice, repeat = await practices.create_practice(
            user, CreatePracticeRequest(**body), session,
        )
        return practice.id, repeat

    return _call


async def test_two_creations_at_once_make_one_practice(
    master: dict, monkeypatch: pytest.MonkeyPatch,
) -> None:
    body = _body("Slot", _at())
    result = await race(
        monkeypatch,
        holder=_creates(master, body),
        pause_in=(practices, "_insert_or_winner"),
        pause="after",
        rival=_creates(master, body),
    )
    assert_no_deadlock(result)
    assert result.rival_waited
    made, repeat = result.holder.result
    assert repeat is False
    assert result.rival.result == (made, True)
    assert len(await _rows(master)) == 1


async def test_the_winner_cancelled_before_it_is_found(
    client: AsyncClient, master: dict, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The INSERT meets a living practice; by the time the loser looks for it,
    its master has cancelled it: the slot is free, and the practice is made."""
    body = _body("Slot", _at())
    first = await _create(client, master, body)
    await _patch(client, master, first["id"], status="scheduled")
    await _set(first["id"], created_at=datetime.now(UTC) - timedelta(days=2))
    real = practices._find_duplicate_practice
    cancelled = []

    async def _late(user_id, request, session, *, since):
        if since is None and not cancelled:
            resp = await client.post(
                f"{PRACTICES}/{first['id']}/cancel", json={}, headers=master["h"],
            )
            cancelled.append(resp.status_code)
        return await real(user_id, request, session, since=since)

    monkeypatch.setattr(practices, "_find_duplicate_practice", _late)
    second = await _create(client, master, body)
    assert cancelled == [200]
    assert (second["status"], second["deduplicated"]) == ("draft", False)
    assert [str(p.id) for p in await _rows(master)] == [first["id"], second["id"]]


async def test_a_slot_lost_twice_is_a_conflict(
    client: AsyncClient, master: dict, monkeypatch: pytest.MonkeyPatch,
) -> None:
    body = _body("Slot", _at())
    first = await _create(client, master, body)
    await _set(first["id"], created_at=datetime.now(UTC) - timedelta(days=2))
    asked = []

    async def _nobody(user_id, request, session, *, since):
        asked.append(since)

    monkeypatch.setattr(practices, "_find_duplicate_practice", _nobody)
    resp = await client.post(PRACTICES, json=body, headers=master["h"])
    _refused(resp, "practice_slot_taken")
    assert asked[1:] == [None, None]
    assert [str(p.id) for p in await _rows(master)] == [first["id"]]


# -- 3. PATCH ----------------------------------------------------------------------


@pytest.mark.parametrize("status", HOLDS)
@pytest.mark.parametrize("field", ["title", "scheduled_at", "both"])
async def test_an_edit_onto_a_taken_slot_is_refused(
    client: AsyncClient, master: dict, status: str, field: str,
) -> None:
    at = _at()
    taken = await _create(client, master, _body("Taken", at))
    await _set(taken["id"], status=status)
    mine = await _create(
        client, master,
        _body(
            "Taken" if field == "scheduled_at" else "Mine",
            at if field == "title" else _at(9),
        ),
    )
    await _patch(client, master, mine["id"], status="scheduled")
    edit = {
        "title": {"title": "Taken"},
        "scheduled_at": {"scheduled_at": at.isoformat()},
        "both": {"title": "Taken", "scheduled_at": at.isoformat()},
    }[field]
    before = await _events()
    resp = await _patch(client, master, mine["id"], description="new", **edit)
    _refused(resp, "practice_slot_taken")
    assert await _events() == before
    [row] = [p for p in await _rows(master) if str(p.id) == mine["id"]]
    assert (row.title, row.scheduled_at.isoformat(), row.description) == (
        mine["title"],
        datetime.fromisoformat(mine["scheduled_at"]).isoformat(),
        None,
    )


@pytest.mark.parametrize("status", FREES)
async def test_an_edit_onto_a_slot_left_free_passes(
    client: AsyncClient, master: dict, status: str,
) -> None:
    at = _at()
    left = await _create(client, master, _body("Left", at))
    await _set(left["id"], status=status)
    mine = await _create(client, master, _body("Mine", at))
    for _ in range(2):
        resp = await _patch(client, master, mine["id"], title="Left")
        assert (resp.status_code, resp.json()["title"]) == (200, "Left"), resp.text


@pytest.mark.parametrize("status", ["cancelled", "completed"])
async def test_the_edited_practice_holds_no_slot_itself(
    client: AsyncClient, master: dict, status: str,
) -> None:
    at = _at()
    await _create(client, master, _body("Taken", at))
    past = await _create(client, master, _body("Past", at))
    await _set(past["id"], status=status)
    resp = await _patch(client, master, past["id"], title="Taken")
    assert resp.status_code == 200, resp.text


async def test_the_admin_is_refused_alike(client: AsyncClient, master: dict) -> None:
    boss = await admin(client, BAND_MIN + 1)
    at = _at()
    await _create(client, master, _body("Taken", at))
    mine = await _create(client, master, _body("Mine", at))
    before = await _events()
    resp = await client.patch(
        f"{ADMIN_PRACTICES}/{mine['id']}", json={"title": "Taken"}, headers=boss["h"],
    )
    _refused(resp, "practice_slot_taken")
    assert await _events() == before


async def test_two_edits_into_one_slot(
    client: AsyncClient, master: dict, monkeypatch: pytest.MonkeyPatch,
) -> None:
    at = _at()
    one = await _create(client, master, _body("One", at))
    two = await _create(client, master, _body("Two", at))

    def _renames(practice_id: str):
        async def _call(session: AsyncSession) -> None:
            await practices.update_practice(
                UUID(practice_id),
                await session.get(User, master["id"]),
                UpdatePracticeRequest(title="Same"),
                session,
            )

        return _call

    result = await race(
        monkeypatch,
        holder=_renames(one["id"]),
        pause_in=(one_on_one_service, "finish_update"),
        rival=_renames(two["id"]),
    )
    assert_no_deadlock(result)
    assert result.rival_waited and result.holder.committed
    assert isinstance(result.rival.error, ConflictError)
    assert result.rival.error.code == "practice_slot_taken"
    assert sorted(p.title for p in await _rows(master)) == ["Same", "Two"]


# -- 4. A series -------------------------------------------------------------------


async def test_a_series_onto_a_taken_slot_is_not_published(
    client: AsyncClient, master: dict,
) -> None:
    at = _at()
    taken = at + timedelta(days=14)
    await _create(client, master, _body("Course", taken))
    root = await _create(client, master, _series("Course", at))
    before = await _events()
    resp = await _patch(client, master, root["id"], status="scheduled")
    _refused(resp, "series_slot_taken")
    assert taken.isoformat() in resp.json()["message"]
    assert await _events() == before
    rows = await _rows(master)
    assert [(p.status, p.parent_practice_id) for p in rows] == [("draft", None)] * 2


@pytest.mark.parametrize("status", FREES)
async def test_a_series_onto_a_slot_left_free_is_whole(
    client: AsyncClient, master: dict, status: str,
) -> None:
    at = _at()
    left = await _create(client, master, _body("Course", at + timedelta(days=7)))
    await _set(left["id"], status=status)
    root = await _create(client, master, _series("Course", at))
    resp = await _patch(client, master, root["id"], status="scheduled")
    assert resp.status_code == 200, resp.text
    children = [p for p in await _rows(master) if p.parent_practice_id is not None]
    assert [p.scheduled_at for p in children] == [
        at + timedelta(days=7), at + timedelta(days=14),
    ]


async def test_a_series_born_published_onto_a_taken_slot_is_not_born(
    client: AsyncClient, master: dict,
) -> None:
    boss = await admin(client, BAND_MIN + 1)
    at = _at()
    taken = await _create(client, master, _body("Course", at + timedelta(days=7)))
    resp = await client.post(
        ADMIN_PRACTICES,
        json={**_series("Course", at), "master_id": str(master["id"])},
        headers=boss["h"],
    )
    _refused(resp, "series_slot_taken")
    assert [str(p.id) for p in await _rows(master)] == [taken["id"]]


# -- 5. The index ------------------------------------------------------------------


async def test_the_index_of_the_base_is_the_list_of_the_model(
    db_session: AsyncSession,
) -> None:
    definition = await db_session.scalar(
        text("SELECT indexdef FROM pg_indexes WHERE indexname = :name"),
        {"name": SLOT_INDEX},
    )
    where = definition.split(" WHERE ")[1]
    assert "<>" not in where
    assert set(re.findall(r"'(\w+)'", where)) == set(SLOT_HOLDING_STATUSES)
