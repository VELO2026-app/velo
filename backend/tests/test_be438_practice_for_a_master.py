# =============================================================================
# VELO -- BE-438, BE-121: a practice created for another master
# =============================================================================
#
# telegram_id band: 84460-84489.
#
# BE-438. A curator's form works in the curator's time zone; the practice it
# creates for a master is read in the PRACTICE's zone -- by the master's
# screens, his notifications and the series' calendar. It is the master's own
# zone now, and the days of a series move with it: Monday 22:00 in Berlin is
# Tuesday 02:00 in Almaty.
#
# BE-121. What a curator or an admin creates is born published. A draft of the
# master in the slot was given back as if it were that practice; it is a 409.
#
#   1. the days of a recurrence in another zone (pure);
#   2. a series stored before BE-438 (pure);
#   3. the curator's request, and the two that keep the zone they name;
#   4. what holds the slot, by who asks.
# =============================================================================

from collections.abc import AsyncGenerator
from datetime import UTC, date, datetime, timedelta
from itertools import combinations, pairwise
from types import SimpleNamespace
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

import app.modules.practices.service as practices
from app.core.database import get_session_factory
from app.core.events.models import OutboxEvent
from app.modules.practices.models import Practice
from app.modules.practices.schemas import CreatePracticeRequest, RecurrenceSpec
from app.modules.practices.series_service import (
    _series_occurrence_starts,
    recurrence_in_zone,
)
from app.modules.users.models import User, UserRole
from tests.be254_world import admin, person, school
from tests.helpers import full_cleanup_range
from tests.school_race_harness import race

BAND_MIN, BAND_MAX = 84460, 84489

PRACTICES = "/api/v1/practices"
ADMIN_PRACTICES = "/api/v1/admin/practices"
TOLD = "school.practice_created_for_master"

BERLIN, ALMATY = "Europe/Berlin", "Asia/Almaty"
# Next year's, whenever the suite runs: a practice still to come (BE-447).
YEAR = datetime.now(UTC).year + 1


# -- 1. The days of a recurrence in another zone -----------------------------------


def _spec(period: str, days: list[int], **end) -> RecurrenceSpec:
    return RecurrenceSpec(
        period=period, days=days, **(end or {"end": "after_count", "count": 12})
    )


def _starts(start: datetime, zone: str, spec: RecurrenceSpec | dict) -> list[datetime]:
    """Every start of the series, the root's first."""
    if isinstance(spec, RecurrenceSpec):
        spec = spec.model_dump(mode="json")
    root = SimpleNamespace(timezone=zone, scheduled_at=start)
    return [start, *_series_occurrence_starts(root, spec, 40)]


# Zones that never change their clocks: there the two calendars must name the
# very same instants. Kiritimati and Niue are up to two days apart.
FIXED = ["UTC", ALMATY, "America/Phoenix", "Pacific/Kiritimati", "Pacific/Niue"]


@pytest.mark.parametrize("period", ["daily", "weekly", "biweekly"])
@pytest.mark.parametrize(
    ("zone", "to_zone"), [(a, b) for a in FIXED for b in FIXED],
)
def test_the_sessions_are_the_same_in_every_zone(
    period: str, zone: str, to_zone: str,
) -> None:
    """Every weekday of the root, one to three days of the week, three hours
    of the day, both ends."""
    compared = 0
    for of_week in range(7):
        for hour in (0, 11, 23):
            start = datetime(YEAR, 3, 1 + of_week, hour, 30, tzinfo=ZoneInfo(zone))
            start = start.astimezone(UTC)
            for size in (1, 2, 3):
                for days in combinations(range(1, 8), size):
                    for end in (
                        {"end": "after_count", "count": 9},
                        {"end": "until_date", "until_date": date(YEAR, 4, 11)},
                    ):
                        spec = _spec(period, list(days), **end)
                        moved = recurrence_in_zone(spec, start, zone, to_zone)
                        assert _starts(start, to_zone, moved) == _starts(
                            start, zone, spec,
                        ), (start, spec)
                        compared += 1
    assert compared == 7 * 3 * 63 * 2


def _at(day: datetime, zone: str) -> str:
    return day.astimezone(ZoneInfo(zone)).strftime("%a %H:%M")


def test_wednesday_and_sunday_every_other_week_stay_together() -> None:
    """The one shape a Monday week cannot say: Thursday and the next Monday,
    fortnight after fortnight, and on through Berlin's change of the clocks,
    where the series keeps the master's hour."""
    wednesday = datetime(YEAR, 3, 1, 22, tzinfo=ZoneInfo(BERLIN))
    wednesday += timedelta(days=(3 - wednesday.isoweekday()) % 7)
    start = wednesday.astimezone(UTC)
    moved = recurrence_in_zone(_spec("biweekly", [3, 7]), start, BERLIN, ALMATY)
    found = _starts(start, ALMATY, moved)

    assert [_at(d, ALMATY) for d in found] == ["Thu 02:00", "Mon 02:00"] * 6
    local = [d.astimezone(ZoneInfo(ALMATY)).date() for d in found]
    assert [(b - a).days for a, b in pairwise(local)] == [
        4, 10,
    ] * 5 + [4]
    # Both of Berlin's hours are met: the change of the clocks is inside.
    assert {_at(d, BERLIN) for d in found} == {
        "Wed 22:00", "Sun 22:00", "Wed 23:00", "Sun 23:00",
    }


def test_the_series_keeps_the_masters_hour_when_his_clocks_change() -> None:
    start = datetime(YEAR, 3, 10, 2, tzinfo=ZoneInfo(ALMATY)).astimezone(UTC)
    day = start.astimezone(ZoneInfo(ALMATY)).isoweekday()
    moved = recurrence_in_zone(_spec("weekly", [day]), start, ALMATY, BERLIN)
    found = _starts(start, BERLIN, moved)
    assert len({_at(d, BERLIN) for d in found}) == 1
    assert len({_at(d, ALMATY) for d in found}) == 2


@pytest.mark.parametrize(
    ("period", "days", "hour", "to_zone", "stored"),
    [
        ("biweekly", [3, 7], 22, ALMATY, 2),  # the one that needs it
        ("biweekly", [3, 5], 22, ALMATY, None),  # nothing crosses the week
        ("biweekly", [3, 7], 12, ALMATY, None),  # the same date
        ("biweekly", [3, 7], 22, BERLIN, None),  # the same zone
        ("weekly", [3, 7], 22, ALMATY, None),  # no parity to keep
        ("daily", [], 22, ALMATY, None),
        ("biweekly", [1, 3], 1, "America/Phoenix", 7),  # a day earlier
    ],
)
def test_the_week_is_stored_for_the_series_that_need_it_alone(
    period: str, days: list[int], hour: int, to_zone: str, stored: int | None,
) -> None:
    wednesday = datetime(YEAR, 3, 1, hour, tzinfo=ZoneInfo(BERLIN))
    wednesday += timedelta(days=(3 - wednesday.isoweekday()) % 7)
    moved = recurrence_in_zone(
        _spec(period, days), wednesday.astimezone(UTC), BERLIN, to_zone,
    ).model_dump(mode="json")
    assert moved.get("week_start") == stored
    assert ("week_start" in moved) == (stored is not None)


@pytest.mark.parametrize("until", [date.min, date.max])
@pytest.mark.parametrize("hour", [1, 23])
def test_a_last_day_at_the_end_of_the_calendar_is_no_failure(
    until: date, hour: int,
) -> None:
    start = datetime(YEAR, 3, 1, hour, tzinfo=UTC)
    spec = _spec("daily", [], end="until_date", until_date=until)
    for zone in ("Pacific/Kiritimati", "Pacific/Niue"):
        moved = recurrence_in_zone(spec, start, "UTC", zone)
        assert abs((moved.until_date - until).days) <= 1


# -- 2. A series stored before -----------------------------------------------------


def test_a_stored_series_without_the_week_is_counted_from_monday() -> None:
    """The rows of today's base have no week_start: the generator reads them
    as it did -- against the old rule, written out here, for every root's
    weekday and every pair of days."""
    for of_week in range(7):
        root = datetime(YEAR, 3, 1 + of_week, 20, tzinfo=ZoneInfo(BERLIN))
        monday = root.date() - timedelta(days=root.weekday())
        for days in combinations(range(1, 8), 2):
            spec = {
                "period": "biweekly", "days": list(days), "end": "after_count",
                "count": 9, "until_date": None,
            }
            expected = [
                day
                for day in (root.date() + timedelta(days=n) for n in range(1, 120))
                if day.isoweekday() in days and (day - monday).days // 7 % 2 == 0
            ][:8]
            found = _starts(root.astimezone(UTC), BERLIN, spec)[1:]
            local = [d.astimezone(ZoneInfo(BERLIN)) for d in found]
            assert [d.date() for d in local] == expected
            assert {d.hour for d in local} == {20}


# -- The world ---------------------------------------------------------------------


@pytest.fixture(autouse=True)
async def _cleanup(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    async def _wipe() -> None:
        await full_cleanup_range(db_session, BAND_MIN, BAND_MAX, delete_users=True)
        await db_session.commit()

    await _wipe()
    yield
    await _wipe()


async def _zone(who: dict, zone: str) -> None:
    async with get_session_factory()() as s:
        (await s.get(User, who["id"])).timezone = zone
        await s.commit()


@pytest.fixture
async def w(client: AsyncClient) -> dict:
    """A curator in Berlin, a master of his school in Almaty, an admin."""
    curator, master = [
        await person(
            client, BAND_MIN + n, f"M{n}", role=UserRole.MASTER,
            profile={"bio": "m"},
        )
        for n in range(2)
    ]
    await _zone(curator, BERLIN)
    await _zone(master, ALMATY)
    return {
        "curator": curator, "master": master,
        "admin": await admin(client, BAND_MIN + 2),
        "school": await school(curator, f"BE-438 {uuid4().hex[:8]}", masters=[master]),
        "other_school": await school(
            curator, f"BE-438 {uuid4().hex[:8]}", masters=[master],
        ),
    }


def _evening() -> datetime:
    """A Monday, 22:00 in Berlin -- the night to Tuesday in Almaty."""
    day = datetime(YEAR, 6, 1, 22, tzinfo=ZoneInfo(BERLIN))
    return day + timedelta(days=(1 - day.isoweekday()) % 7)


def _body(**over) -> dict:
    return {
        "practice_type": "live", "direction": "yoga", "difficulty": "beginner",
        "title": "BE-438", "description": "x",
        "scheduled_at": _evening().isoformat(), "duration_minutes": 60,
        "timezone": BERLIN, "max_participants": 20, "is_free": True,
        "price_cents": 0, "audience_kind": "public", **over,
    }


def _series(days: list[int], period: str = "weekly", **over) -> dict:
    return _body(
        practice_type="series",
        recurrence={"period": period, "days": days, "end": "after_count", "count": 4},
        **over,
    )


async def _create(client: AsyncClient, w: dict, by: str, body: dict, **over):
    """The master for himself, the curator or the admin for him."""
    url = ADMIN_PRACTICES if by == "admin" else PRACTICES
    if by != "master":
        body = {**body, "master_id": str(w["master"]["id"])}
    return await client.post(
        url,
        json={**body, "school_id": str(w["school"]), **over},
        headers=w[by]["h"],
    )


async def _rows(w: dict) -> list[Practice]:
    async with get_session_factory()() as s:
        return list(
            (
                await s.execute(
                    select(Practice)
                    .where(Practice.master_id == w["master"]["id"])
                    .order_by(Practice.scheduled_at)
                )
            ).scalars().all()
        )


async def _told(w: dict) -> list[dict]:
    async with get_session_factory()() as s:
        return [
            e.payload["action_data"]
            for e in (
                await s.execute(
                    select(OutboxEvent)
                    .where(
                        OutboxEvent.payload["target_value"].astext
                        == str(w["master"]["id"]),
                        OutboxEvent.payload["type"].astext == TOLD,
                    )
                    .order_by(OutboxEvent.id)
                )
            ).scalars().all()
        ]


# -- 3. The curator's request ------------------------------------------------------


async def test_a_practice_of_a_curator_is_in_the_masters_zone(
    client: AsyncClient, w: dict,
) -> None:
    made = await _create(client, w, "curator", _body())
    assert made.status_code == 201, made.text
    [row] = await _rows(w)
    assert (row.timezone, row.scheduled_at) == (ALMATY, _evening())
    assert "recurrence" not in row.data
    [told] = await _told(w)
    local = _evening().astimezone(ZoneInfo(ALMATY))
    assert told["scheduled_at"] == local.strftime("%d.%m.%Y %H:%M")
    assert local.date() == _evening().date() + timedelta(days=1)


async def test_a_series_of_a_curator_goes_by_the_masters_calendar(
    client: AsyncClient, w: dict,
) -> None:
    """The curator's Mondays are the master's Tuesdays -- and the card says
    Tuesday; the same request again finds the series, and nobody is told
    twice."""
    body = _series([1])
    made = await _create(client, w, "curator", body)
    assert made.status_code == 201, made.text
    rows = await _rows(w)
    assert [r.scheduled_at for r in rows] == [
        _evening() + timedelta(weeks=n) for n in range(4)
    ]
    assert {r.timezone for r in rows} == {ALMATY}
    [root] = [r for r in rows if r.parent_practice_id is None]
    assert root.data["recurrence"] == {
        **body["recurrence"], "days": [2], "until_date": None,
    }

    listed = await client.get(
        "/api/v1/masters/me/practices", headers=w["master"]["h"],
    )
    assert {tuple(p["recurrence_days"]) for p in listed.json()["items"]} == {(2,)}

    again = await _create(client, w, "curator", body)
    assert (again.json()["id"], again.json()["deduplicated"]) == (str(root.id), True)
    assert len(await _rows(w)) == 4
    assert len(await _told(w)) == 1


async def test_the_week_of_a_series_is_the_servers_own(
    client: AsyncClient, w: dict,
) -> None:
    """Stored, found by a repeat, and neither taken from a request nor
    answered."""
    body = _series([1, 7], "biweekly")
    made = await _create(client, w, "curator", body)
    assert made.status_code == 201, made.text
    assert "week_start" not in made.text
    rows = await _rows(w)
    [root] = [r for r in rows if r.parent_practice_id is None]
    assert root.data["recurrence"]["week_start"] == 2
    # Monday, its Sunday, and the same two a fortnight later.
    assert [(r.scheduled_at - rows[0].scheduled_at).days for r in rows] == [
        0, 6, 14, 20,
    ]
    again = await _create(client, w, "curator", body)
    assert (again.json()["id"], again.json()["deduplicated"]) == (str(root.id), True)

    own = _series([1], "biweekly", title="Own")
    own["recurrence"]["week_start"] = 5
    made = await _create(client, w, "master", own)
    assert made.status_code == 201, made.text
    [root] = [r for r in await _rows(w) if r.title == "Own"]
    assert "week_start" not in root.data["recurrence"]


async def test_a_master_who_chose_no_zone_is_in_his_profiles(
    client: AsyncClient, w: dict,
) -> None:
    await _zone(w["master"], "UTC")
    assert (await _create(client, w, "curator", _series([1]))).status_code == 201
    rows = await _rows(w)
    assert {r.timezone for r in rows} == {"UTC"}
    # 20:00 or 21:00 UTC: the same Monday.
    assert {r.scheduled_at.isoweekday() for r in rows} == {1}


@pytest.mark.parametrize("by", ["master", "admin"])
async def test_who_names_the_zone_keeps_it(
    client: AsyncClient, w: dict, by: str,
) -> None:
    """The master's own practice, and the admin's, who chooses the zone in his
    form (BE-381)."""
    made = await _create(client, w, by, _series([1]))
    assert made.status_code == 201, made.text
    root = next(r for r in await _rows(w) if r.parent_practice_id is None)
    assert (root.timezone, root.scheduled_at) == (BERLIN, _evening())
    assert root.data["recurrence"]["days"] == [1]


# -- 4. What holds the slot --------------------------------------------------------


async def _seed(
    w: dict, status: str, *, at: UUID | None, days_ago: int = 0,
) -> Practice:
    async with get_session_factory()() as s:
        row = Practice(
            master_id=w["master"]["id"], practice_type="live", status=status,
            title="BE-438", scheduled_at=_evening(), duration_minutes=45,
            timezone=ALMATY, max_participants=7, is_free=True, price_cents=0,
            audience_kind="public", school_id=at,
            created_at=datetime.now(UTC) - timedelta(days=days_ago),
        )
        s.add(row)
        await s.commit()
        await s.refresh(row)
        s.expunge(row)
        return row


def _columns(row: Practice) -> dict:
    return {c.key: getattr(row, c.key) for c in Practice.__table__.columns}


@pytest.mark.parametrize("days_ago", [0, 2], ids=["in the window", "older"])
@pytest.mark.parametrize("by", ["curator", "admin"])
async def test_a_draft_of_the_master_is_a_conflict(
    client: AsyncClient, w: dict, by: str, days_ago: int,
) -> None:
    """Whichever finds it -- the window check, or the INSERT that met the
    slot taken --, and as often as he asks: the draft is not touched, nothing
    is created and nobody is told."""
    draft = await _seed(w, "draft", at=w["school"], days_ago=days_ago)
    for _ in range(2):
        refused = await _create(client, w, by, _body())
        assert refused.status_code == 409, refused.text
        assert refused.json()["error"] == "practice_exists_as_draft"
        assert str(draft.id) not in refused.text
    [row] = await _rows(w)
    assert _columns(row) == _columns(draft)
    assert await _told(w) == []


@pytest.mark.parametrize("days_ago", [0, 2], ids=["in the window", "older"])
@pytest.mark.parametrize("status", ["scheduled", "live"])
@pytest.mark.parametrize("by", ["curator", "admin"])
async def test_a_published_one_is_the_repeat_it_was(
    client: AsyncClient, w: dict, by: str, status: str, days_ago: int,
) -> None:
    held = await _seed(w, status, at=w["school"], days_ago=days_ago)
    again = await _create(client, w, by, _body())
    assert again.status_code == 201, again.text
    assert (again.json()["id"], again.json()["deduplicated"]) == (str(held.id), True)
    assert len(await _rows(w)) == 1
    assert await _told(w) == []


@pytest.mark.parametrize("days_ago", [0, 2], ids=["in the window", "older"])
@pytest.mark.parametrize("status", ["draft", "scheduled"])
async def test_the_master_gets_his_own_practice_back(
    client: AsyncClient, w: dict, status: str, days_ago: int,
) -> None:
    held = await _seed(w, status, at=w["school"], days_ago=days_ago)
    again = await _create(client, w, "master", _body())
    assert again.status_code == 201, again.text
    assert (again.json()["id"], again.json()["status"]) == (str(held.id), status)
    assert again.json()["deduplicated"] is True


@pytest.mark.parametrize("days_ago", [0, 2], ids=["in the window", "older"])
@pytest.mark.parametrize("at", ["other_school", None])
@pytest.mark.parametrize("by", ["curator", "admin", "master"])
async def test_a_slot_held_outside_the_school_says_so_and_no_more(
    client: AsyncClient, w: dict, by: str, at: str | None, days_ago: int,
) -> None:
    """A draft or not is not told: a curator would learn of a master's drafts
    outside his school. The master himself gets the same answer (the grid of
    BE-74 held the curator's alone)."""
    await _seed(w, "draft", at=w[at] if at else None, days_ago=days_ago)
    refused = await _create(client, w, by, _body())
    assert refused.status_code == 409, refused.text
    assert refused.json()["error"] == "practice_exists_in_other_school"


@pytest.mark.parametrize("status", ["cancelled", "completed", "deleted"])
@pytest.mark.parametrize("by", ["curator", "admin"])
async def test_a_slot_that_is_free_again_is_taken(
    client: AsyncClient, w: dict, by: str, status: str,
) -> None:
    left = await _seed(w, status, at=w["school"])
    made = await _create(client, w, by, _body())
    assert made.status_code == 201, made.text
    assert made.json()["id"] != str(left.id)
    assert (made.json()["status"], made.json()["deduplicated"]) == ("scheduled", False)


async def test_a_draft_made_at_the_same_moment_is_a_conflict_too(
    w: dict, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The master's draft commits between the curator's window check and his
    INSERT: the loser finds a draft, not a practice of his."""

    def _asks(by: str, body: dict):
        async def call(session: AsyncSession):
            return await practices.create_practice(
                await session.get(User, w[by]["id"]),
                CreatePracticeRequest(**body, school_id=w["school"]), session,
            )

        return call

    result = await race(
        monkeypatch,
        holder=_asks("curator", _body(master_id=str(w["master"]["id"]))),
        pause_in=(practices, "_insert_or_winner"),
        rival=_asks("master", _body()),
    )
    assert result.rival.committed, result.rival.error
    assert getattr(result.holder.error, "code", None) == "practice_exists_as_draft"
    [row] = await _rows(w)
    assert (row.status, row.timezone) == ("draft", BERLIN)
    assert await _told(w) == []
