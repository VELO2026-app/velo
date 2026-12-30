# =============================================================================
# VELO -- BE-441, BE-167, BE-121, BE-113: what the schools show
# =============================================================================
#
# telegram_id band: 84490-84514.
#
#   1. BE-441: practices of one time or one price keep one order across the
#      pages of an offset -- the id is the second key, the way of the first;
#   2. BE-167: /schools/mine gives the curated schools in the master's mode;
#   3. BE-121: the school's analytics counts its masters as its page does;
#   4. BE-113: the notice of a block opens nothing.
# =============================================================================

from collections.abc import AsyncGenerator
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_session_factory
from app.core.events.models import OutboxEvent
from app.modules.masters.models import MasterProfile
from app.modules.practices.models import Practice
from app.modules.schools.models import School, SchoolMember
from app.modules.users.models import UserRole
from tests.be254_world import admin, person, school
from tests.helpers import full_cleanup_range

BAND_MIN, BAND_MAX = 84490, 84514

MINE = "/api/v1/schools/mine"


@pytest.fixture(autouse=True)
async def _cleanup(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    async def _wipe() -> None:
        await full_cleanup_range(db_session, BAND_MIN, BAND_MAX, delete_users=True)
        await db_session.commit()

    await _wipe()
    yield
    await _wipe()


async def _master(client: AsyncClient, n: int) -> dict:
    return await person(
        client, BAND_MIN + n, f"M{n}", role=UserRole.MASTER, profile={"bio": "m"},
    )


# -- 1. The pages ------------------------------------------------------------------


COUNT, PAGE = 23, 5


async def _many(
    master: dict, at: UUID, *, status: str = "scheduled", count: int = COUNT,
    prices: tuple[int, ...] = (1000,), hours: tuple[int, ...] = (48,),
) -> list[tuple[UUID, datetime, int]]:
    """`count` practices whose times and prices go round these."""
    now = datetime.now(UTC).replace(microsecond=0)
    async with get_session_factory()() as s:
        rows = [
            Practice(
                master_id=master["id"], practice_type="live", status=status,
                title=f"P{n}",
                scheduled_at=now + timedelta(hours=hours[n % len(hours)]),
                duration_minutes=60, timezone="UTC", max_participants=5,
                is_free=False, price_cents=prices[n % len(prices)],
                audience_kind="public", school_id=at,
            )
            for n in range(count)
        ]
        s.add_all(rows)
        await s.commit()
        return [(r.id, r.scheduled_at, r.price_cents) for r in rows]


async def _pages(client: AsyncClient, url: str, who: dict, **params) -> list[UUID]:
    """The ids of every page, to the first empty one."""
    found: list[UUID] = []
    for n in range(COUNT // PAGE + 3):
        page = await client.get(
            url, params={**params, "limit": PAGE, "offset": n * PAGE}, headers=who["h"],
        )
        assert page.status_code == 200, page.text
        items = [UUID(p["id"]) for p in page.json()["items"]]
        if not items:
            return found
        found += items
    raise AssertionError("the pages do not end")


def _ordered(rows: list, key: int, *, desc: bool = False) -> list[UUID]:
    return [r[0] for r in sorted(rows, key=lambda r: (r[key], r[0]), reverse=desc)]


@pytest.mark.parametrize("order", ["asc", "desc"])
@pytest.mark.parametrize("by", ["scheduled_at", "price_cents"])
async def test_the_feed_reads_whole_across_its_pages(
    client: AsyncClient, by: str, order: str,
) -> None:
    """One time and one price for all, then two of each -- so that a tie runs
    over the edge of a page and the first key still rules."""
    master = await _master(client, 0)
    rows = await _many(master, None)
    key = 1 if by == "scheduled_at" else 2
    params = {"master_id": str(master["id"]), "sort_by": by, "sort_order": order}
    expected = _ordered(rows, key, desc=order == "desc")
    assert await _pages(client, "/api/v1/practices", master, **params) == expected
    rows += await _many(master, None, prices=(500, 2000), hours=(24, 72))
    async with get_session_factory()() as s:
        await s.execute(
            update(Practice).where(Practice.id.in_([r[0] for r in rows[:COUNT]]))
            .values(status="cancelled")
        )
        await s.commit()
    expected = _ordered(rows[COUNT:], key, desc=order == "desc")
    assert await _pages(client, "/api/v1/practices", master, **params) == expected


async def test_the_schools_feed_reads_whole_across_its_pages(
    client: AsyncClient,
) -> None:
    curator, master = await _master(client, 0), await _master(client, 1)
    at = await school(curator, f"BE-441 {uuid4().hex[:8]}", masters=[master])
    url = f"/api/v1/schools/{at}/practices"
    assert await _pages(client, url, curator) == []
    rows = await _many(master, at)
    assert await _pages(client, url, curator) == _ordered(rows, 1)


@pytest.mark.parametrize(
    ("bucket", "status", "desc"),
    [
        ("upcoming", "scheduled", False),
        ("past", "completed", True),
        (None, "draft", True),
    ],
)
async def test_the_masters_own_list_reads_whole_across_its_pages(
    client: AsyncClient, bucket: str | None, status: str, desc: bool,
) -> None:
    master = await _master(client, 0)
    rows = await _many(master, None, status=status)
    params = {} if bucket is None else {"bucket": bucket}
    assert await _pages(
        client, "/api/v1/masters/me/practices", master, **params,
    ) == _ordered(rows, 1, desc=desc)


@pytest.mark.parametrize("count", [0, 3, PAGE])
async def test_a_feed_of_a_page_or_less(client: AsyncClient, count: int) -> None:
    master = await _master(client, 0)
    rows = await _many(master, None, count=count)
    assert await _pages(
        client, "/api/v1/practices", master, master_id=str(master["id"]),
    ) == _ordered(rows, 1)


# -- 2. /schools/mine --------------------------------------------------------------


async def _mode(client: AsyncClient, who: dict, role: str) -> None:
    done = await client.post(
        "/api/v1/users/me/role", json={"role": role}, headers=who["h"],
    )
    assert done.status_code == 200, done.text


async def _mine(client: AsyncClient, who: dict) -> list[tuple[str, str]]:
    found = await client.get(MINE, headers=who["h"])
    assert found.status_code == 200, found.text
    return [(i["id"], i["relation"]) for i in found.json()["items"]]


async def test_a_master_in_the_users_mode_has_the_schools_he_joined(
    client: AsyncClient,
) -> None:
    """There and back: the mode decides, and no row is written for it."""
    me, other = await _master(client, 0), await _master(client, 1)
    own = await school(me, f"BE-167 {uuid4().hex[:8]}")
    joined = await school(other, f"BE-167 {uuid4().hex[:8]}", masters=[me])
    studied = await school(other, f"BE-167 {uuid4().hex[:8]}", students=[me])
    async with get_session_factory()() as s:
        await s.execute(
            update(SchoolMember).where(SchoolMember.school_id == studied)
            .values(joined_at=datetime.now(UTC) - timedelta(days=1))
        )
        await s.commit()
    as_master = [
        (str(own), "curator"), (str(joined), "master"), (str(studied), "student"),
    ]
    assert await _mine(client, me) == as_master
    await _mode(client, me, "user")
    assert await _mine(client, me) == as_master[1:]
    await _mode(client, me, "master")
    assert await _mine(client, me) == as_master


async def test_a_curator_who_joined_nothing_has_none_in_the_users_mode(
    client: AsyncClient,
) -> None:
    me = await _master(client, 0)
    own = await school(me, f"BE-167 {uuid4().hex[:8]}")
    assert await _mine(client, me) == [(str(own), "curator")]
    await _mode(client, me, "user")
    assert await _mine(client, me) == []


async def test_an_ordinary_user_and_an_admin(client: AsyncClient) -> None:
    curator, student = await _master(client, 0), await person(client, BAND_MIN + 1)
    console = await admin(client, BAND_MIN + 2)
    at = await school(curator, f"BE-167 {uuid4().hex[:8]}", students=[student, console])
    async with get_session_factory()() as s:
        s.add(
            MasterProfile(
                user_id=console["id"],
                data={
                    "account": {"status": "verified"},
                    "profile": {"display_name": "Console", "bio": "m"},
                },
            )
        )
        s.add(School(curator_user_id=console["id"], name=f"BE-167 {uuid4().hex[:8]}"))
        await s.commit()
    assert await _mine(client, student) == [(str(at), "student")]
    assert await _mine(client, console) == [(str(at), "student")]


# -- 3. The number of masters ------------------------------------------------------


@pytest.mark.parametrize("suspended", [False, True])
async def test_the_analytics_and_the_page_count_the_same_masters(
    client: AsyncClient, suspended: bool,
) -> None:
    curator, one, two = [await _master(client, n) for n in range(3)]
    student = await person(client, BAND_MIN + 3)
    at = await school(
        curator, f"BE-121 {uuid4().hex[:8]}", masters=[one, two], students=[student],
    )
    if suspended:
        async with get_session_factory()() as s:
            row = await s.scalar(
                select(MasterProfile).where(MasterProfile.user_id == two["id"])
            )
            row.set_jsonb("data", {**row.data, "account": {"status": "suspended"}})
            await s.commit()
    page = (await client.get(f"/api/v1/schools/{at}", headers=curator["h"])).json()
    shown = await client.get(
        f"/api/v1/masters/me/schools/{at}/analytics", headers=curator["h"],
    )
    assert shown.status_code == 200, shown.text
    masters = 1 if suspended else 2
    assert shown.json()["members"] == {"masters": masters, "students": 1}
    assert (page["masters_count"], page["students_count"]) == (masters, 1)


# -- 4. The notice of a block ------------------------------------------------------


async def _notices(who: dict) -> dict[str, list[dict]]:
    """action_data by type -- the whole of what a button, a link and the bell
    are made of."""
    async with get_session_factory()() as s:
        found: dict[str, list[dict]] = {}
        for event in (
            await s.execute(
                select(OutboxEvent)
                .where(OutboxEvent.payload["target_value"].astext == str(who["id"]))
                .order_by(OutboxEvent.id)
            )
        ).scalars():
            payload = event.payload
            if payload.get("type", "").startswith("school."):
                found.setdefault(payload["type"], []).append(payload["action_data"])
        return found


@pytest.mark.parametrize("by", ["curator", "admin"])
async def test_the_notice_of_a_block_opens_nothing(
    client: AsyncClient, by: str,
) -> None:
    """No action: comms makes neither a button nor a link of it, and the bell
    has nowhere to go. No id of the school either. Blocked again -- one notice;
    and the lifting opens the school as before."""
    curator = await _master(client, 0)
    student = await person(client, BAND_MIN + 1, "Student")
    name = f"BE-113 {uuid4().hex[:8]}"
    at = await school(curator, name, students=[student])
    if by == "curator":
        verb, who = "POST", curator
        url = f"/api/v1/masters/me/schools/{at}/members/{student['id']}/block"
    else:
        verb, who = "DELETE", await admin(client, BAND_MIN + 2)
        url = f"/api/v1/admin/schools/{at}/employees/{student['id']}"
        async with get_session_factory()() as s:
            (await s.get(School, at)).is_closed = True
            await s.commit()
    for _ in range(2):
        done = await client.request(verb, url, headers=who["h"])
        assert done.status_code in (200, 204), done.text

    told = await _notices(student)
    assert list(told) == ["school.member_blocked"]
    [notice] = told["school.member_blocked"]
    assert set(notice) == {"school_name", "actor_name"}
    assert notice["school_name"] == name and notice["actor_name"]
    assert str(at) not in str(notice)

    lifted = await client.delete(
        f"/api/v1/masters/me/schools/{at}/blocks/{student['id']}", headers=curator["h"],
    )
    assert lifted.status_code in (200, 204), lifted.text
    [back] = (await _notices(student))["school.member_unblocked"]
    assert (back["action"], back["params"]) == ("open_school", {"school_id": str(at)})
