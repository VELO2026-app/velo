# =============================================================================
# VELO -- BE-254, BE-257: the admin's lists -- search, filters, the tabs'
# counters, the order of the upcoming practices; one search rule with the
# schools (BE-331)
# =============================================================================
# telegram_id band: 82840-82879.
#
# The grid is the gate's: what `q` finds and what it does not, each filter
# alone and two at once, the filters that name something gone, the days'
# bounds, the counters under the same filters as the page.
# =============================================================================
from collections.abc import AsyncGenerator
from datetime import UTC, date, datetime, timedelta
from uuid import uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.database import get_session_factory
from app.core.instance_time import instance_day_bounds
from app.modules.practices.models import Practice
from app.modules.users.models import User, UserRole
from tests.be254_world import (
    DIRECTION_PREFIX,
    MARK,
    admin,
    clean_directions,
    direction,
    person,
    practice,
    school,
)
from tests.helpers import full_cleanup_range

BAND_MIN, BAND_MAX = 82840, 82879

MASTERS = "/api/v1/admin/masters/list"
MASTER_COUNTS = "/api/v1/admin/masters/counts"
USERS = "/api/v1/admin/users"
USER_COUNTS = "/api/v1/admin/users/counts"
PRACTICES = "/api/v1/admin/practices"
PRACTICE_COUNTS = "/api/v1/admin/practices/counts"
SCHOOLS = "/api/v1/admin/schools"


@pytest.fixture(autouse=True)
async def _cleanup(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    async def _wipe() -> None:
        await full_cleanup_range(db_session, BAND_MIN, BAND_MAX, delete_users=True)
        await db_session.commit()
        await clean_directions()

    await _wipe()
    yield
    await _wipe()


@pytest.fixture
async def boss(client: AsyncClient) -> dict:
    return await admin(client, BAND_MIN)


async def _get(client: AsyncClient, who: dict, url: str, **params) -> dict:
    resp = await client.get(url, headers=who["h"], params=params)
    assert resp.status_code == 200, resp.text
    return resp.json()


async def _ids(client: AsyncClient, who: dict, url: str, **params) -> set[str]:
    body = await _get(client, who, url, limit=100, **params)
    assert body["total"] == len(body["items"]), "more than a page: a loose needle"
    return {item["id"] for item in body["items"]}


# -- q: masters and users, one rule --------------------------------------------


@pytest.fixture
async def anna(client: AsyncClient) -> dict:
    """A master whose every searched value is her own."""
    who = await person(
        client,
        BAND_MIN + 1,
        "Анна",
        f"{MARK}ова",
        role=UserRole.MASTER,
        username="quill_100%",
        phone="+48 600 111 222",
        profile={
            "display_name": f"Студия {MARK}",
            "phone": "+38 (067) 123-45-67",
            "methods": ["yoga"],
        },
    )
    async with get_session_factory()() as s:
        (await s.get(User, who["id"])).email = "anna@quillon.invalid"
        (await s.get(User, who["id"])).email_verified_at = datetime.now(UTC)
        await s.commit()
    return who


@pytest.mark.parametrize(
    "needle",
    [
        f"анна {MARK}ОВА",
        f"{MARK}ова Анна",
        f"  {MARK}ова  ",
        f"студия {MARK.lower()}",
        "@quill_100%",
        "quill_100%",
        "ANNA@quillon",
        str(BAND_MIN + 1),
        "+380671234567",
        "067 123-45-67",
        "(067) 123",
    ],
)
async def test_a_master_is_found_by(
    client: AsyncClient, boss: dict, anna: dict, needle: str,
) -> None:
    assert str(anna["id"]) in await _ids(client, boss, MASTERS, q=needle)


@pytest.mark.parametrize(
    "needle",
    [
        "Anna Quillonova",  # another alphabet is another name
        "@Анна",  # "@" asks for a username alone
        "@anna",
        "quill1100%",  # "_" is itself, not "any character"
        "quill%",  # "%" is itself, not "anything"
        "600 111 222",  # the account's phone: the users list shows that one
        "90671234567",  # a trunk prefix is not translated
    ],
)
async def test_a_master_is_not_found_by(
    client: AsyncClient, boss: dict, anna: dict, needle: str,
) -> None:
    assert str(anna["id"]) not in await _ids(client, boss, MASTERS, q=needle)


async def test_two_digits_are_no_phone(
    client: AsyncClient, boss: dict,
) -> None:
    """The phones of everybody hold "67"; a needle of two digits looks at no
    phone, three do."""
    who = await person(
        client, BAND_MIN + 2, MARK, role=UserRole.MASTER,
        profile={"phone": "555 0 77 0"},
    )
    assert str(who["id"]) in await _ids(client, boss, MASTERS, q="0770")
    assert str(who["id"]) not in {
        i["id"] for i in (await _get(client, boss, MASTERS, q="77"))["items"]
    }


@pytest.mark.parametrize("blank", ["", "   ", "@", " @ "])
@pytest.mark.parametrize("url", [MASTERS, USERS])
async def test_a_blank_needle_is_no_search(
    client: AsyncClient, boss: dict, anna: dict, url: str, blank: str,
) -> None:
    everybody = (await _get(client, boss, url, limit=1))["total"]
    assert (await _get(client, boss, url, limit=1, q=blank))["total"] == everybody


@pytest.mark.parametrize("url", [MASTERS, MASTER_COUNTS, USERS, USER_COUNTS,
                                 PRACTICES, PRACTICE_COUNTS])
@pytest.mark.parametrize("needle", ["a\x00b", "x" * 101])
async def test_a_needle_the_database_cannot_take_is_422(
    client: AsyncClient, boss: dict, url: str, needle: str,
) -> None:
    resp = await client.get(url, headers=boss["h"], params={"q": needle})
    assert resp.status_code == 422, resp.text


@pytest.mark.parametrize("needle", ["a\x00b", "x" * 101])
async def test_the_schools_search_by_the_same_rule(
    client: AsyncClient, boss: dict, needle: str,
) -> None:
    """BE-331's search took a NUL to Postgres and answered 500."""
    resp = await client.get(SCHOOLS, headers=boss["h"], params={"search": needle})
    assert resp.status_code == 422, resp.text


@pytest.mark.parametrize("url", [MASTERS, PRACTICES])
async def test_a_nul_in_the_direction_is_422(
    client: AsyncClient, boss: dict, url: str,
) -> None:
    resp = await client.get(url, headers=boss["h"], params={"direction": "a\x00"})
    assert resp.status_code == 422, resp.text


async def test_a_hundred_characters_are_a_needle(
    client: AsyncClient, boss: dict,
) -> None:
    assert await _ids(client, boss, MASTERS, q="x" * 100) == set()


async def test_a_user_is_found_by_the_phone_his_list_shows(
    client: AsyncClient, boss: dict, anna: dict,
) -> None:
    assert str(anna["id"]) in await _ids(client, boss, USERS, q="600-111-222")
    assert str(anna["id"]) not in await _ids(client, boss, USERS, q="067 123 45")


async def test_the_rows_carry_what_the_search_reads(
    client: AsyncClient, boss: dict, anna: dict,
) -> None:
    (row,) = (await _get(client, boss, MASTERS, q=f"{MARK}ова"))["items"]
    assert (row["telegram_username"], row["phone"], row["school_names"]) == (
        "quill_100%", "+38 (067) 123-45-67", [],
    )
    (user,) = (await _get(client, boss, USERS, q=f"{MARK}ова"))["items"]
    assert (user["telegram_username"], user["phone"]) == (
        "quill_100%", "+48 600 111 222",
    )
    card = await _get(client, boss, f"/api/v1/admin/masters/{anna['id']}")
    assert (card["telegram_username"], card["phone"]) == (
        row["telegram_username"], row["phone"],
    )


async def test_a_person_with_nothing_to_search_by_breaks_nothing(
    client: AsyncClient, boss: dict,
) -> None:
    """No name, no username, no phone, a profile without methods: the row is
    there with nulls, and a needle does not find it."""
    who = await person(
        client, BAND_MIN + 3, None, None, role=UserRole.MASTER, profile={},
    )
    row = await _get(client, boss, f"/api/v1/admin/masters/{who['id']}")
    assert (row["telegram_username"], row["phone"], row["school_names"]) == (
        None, None, [],
    )
    assert str(who["id"]) not in await _ids(client, boss, MASTERS, q=MARK)


async def test_the_owner_of_an_account_is_not_told_the_new_field(
    client: AsyncClient, anna: dict,
) -> None:
    """The users list got a field; GET /users/me did not."""
    me = await _get(client, anna, "/api/v1/users/me")
    assert "telegram_username" not in me and me["phone"] == "+48 600 111 222"


# -- masters: the direction and the school ---------------------------------------


async def test_masters_of_a_direction_in_every_form_of_a_method(
    client: AsyncClient, boss: dict,
) -> None:
    """A method is stored by value or by label, with a style or without."""
    await direction("breath", "Дыхание Квил", styles={"box": "Квадрат"})
    forms = [
        "t254_breath",
        "Дыхание Квил",
        "t254_breath — box",
        "Дыхание Квил — Квадрат",
    ]
    found = set()
    for n, form in enumerate(forms):
        who = await person(
            client, BAND_MIN + 4 + n, MARK, role=UserRole.MASTER,
            profile={"methods": ["other", form]},
        )
        found.add(str(who["id"]))
    for n, stranger in enumerate(["Дыхание", "Дыхание Квил и ещё", "x — t254_breath"]):
        await person(
            client, BAND_MIN + 10 + n, MARK, role=UserRole.MASTER,
            profile={"methods": [stranger]},
        )
    await person(
        client, BAND_MIN + 14, MARK, role=UserRole.MASTER,
        profile={"methods": "t254_breath"},  # not a list
    )
    assert await _ids(client, boss, MASTERS, direction="t254_breath") == found


async def test_a_master_with_two_styles_of_a_direction_is_one_row(
    client: AsyncClient, boss: dict,
) -> None:
    await direction("two", "Два", styles={"a": "А", "b": "Б"})
    who = await person(
        client, BAND_MIN + 4, MARK, role=UserRole.MASTER,
        profile={"methods": ["Два — А", "Два — Б", "t254_two"]},
    )
    body = await _get(client, boss, MASTERS, direction="t254_two")
    assert (body["total"], [i["id"] for i in body["items"]]) == (1, [str(who["id"])])


async def test_a_private_direction_is_its_masters_alone(
    client: AsyncClient, boss: dict,
) -> None:
    """Two masters wrote one label; the private row is of one of them."""
    methods = {"methods": ["Сказки Квил"]}
    owner = await person(
        client, BAND_MIN + 4, MARK, role=UserRole.MASTER, profile=methods,
    )
    await person(client, BAND_MIN + 5, MARK, role=UserRole.MASTER, profile=methods)
    await direction("tales", "Сказки Квил", owner=owner)
    assert await _ids(client, boss, MASTERS, direction="t254_tales") == {
        str(owner["id"])
    }


async def test_a_hidden_direction_filters_and_an_unknown_one_finds_nobody(
    client: AsyncClient, boss: dict,
) -> None:
    await direction("old", "Старое", is_active=False)
    who = await person(
        client, BAND_MIN + 4, MARK, role=UserRole.MASTER,
        profile={"methods": ["Старое"]},
    )
    assert await _ids(client, boss, MASTERS, direction="t254_old") == {str(who["id"])}
    assert await _ids(client, boss, MASTERS, direction="t254_never") == set()


async def test_masters_of_a_school_and_the_names_of_theirs(
    client: AsyncClient, boss: dict,
) -> None:
    """He who runs it and he who teaches in it; a student of it, himself a
    master elsewhere, is not one. The names: his own schools first, then by
    name; a master of two schools is one row."""
    runs, teaches, studies = [
        await person(client, BAND_MIN + 4 + n, MARK, name, role=UserRole.MASTER,
                     profile={"methods": []})
        for n, name in enumerate(("Runs", "Teaches", "Studies"))
    ]
    first = await school(runs, "Яблоня", masters=[teaches], students=[studies])
    await school(teaches, "Щегол")
    await school(runs, "берёза", masters=[teaches])

    assert await _ids(client, boss, MASTERS, school_id=str(first)) == {
        str(runs["id"]), str(teaches["id"]),
    }
    names = {
        item["last_name"]: item["school_names"]
        for item in (await _get(client, boss, MASTERS, q=MARK))["items"]
    }
    assert names == {
        "Runs": ["берёза", "Яблоня"],
        "Teaches": ["Щегол", "берёза", "Яблоня"],
        "Studies": [],
    }
    card = await _get(client, boss, f"/api/v1/admin/masters/{teaches['id']}")
    assert card["school_names"] == names["Teaches"]
    assert await _ids(client, boss, MASTERS, school_id=str(uuid4())) == set()


async def test_masters_filters_at_once_and_their_counters(
    client: AsyncClient, boss: dict,
) -> None:
    """The counters are of the list's own filters; `all` holds the suspended
    one, who has no tab. A tab of the list is its counter."""
    await direction("mix", "Смесь")
    for n, (status, methods) in enumerate([
        ("pending", ["t254_mix"]),
        ("verified", ["t254_mix"]),
        ("verified", ["Смесь"]),
        ("rejected", ["t254_mix"]),
        ("suspended", ["t254_mix"]),
        ("verified", ["else"]),
    ]):
        await person(
            client, BAND_MIN + 4 + n, MARK, role=UserRole.MASTER,
            profile={"methods": methods}, status=status,
        )
    filters = {"q": MARK, "direction": "t254_mix"}
    counts = await _get(client, boss, MASTER_COUNTS, **filters)
    assert counts == {"all": 5, "pending": 1, "verified": 2, "rejected": 1}
    assert (await _get(client, boss, MASTERS, **filters))["total"] == counts["all"]
    for tab in ("pending", "verified", "rejected"):
        page = await _get(client, boss, MASTERS, status=tab, **filters)
        assert page["total"] == len(page["items"]) == counts[tab]
    unfiltered = await _get(client, boss, MASTER_COUNTS)
    assert unfiltered["all"] == (await _get(client, boss, MASTERS))["total"]


# -- users: the registration, the tabs ---------------------------------------------


async def test_users_by_registration_and_their_counters(
    client: AsyncClient, boss: dict,
) -> None:
    """7, 30 and 90 days before now."""
    for n, (days, role) in enumerate([
        (6.9, UserRole.USER), (7.1, UserRole.USER), (29.9, UserRole.MASTER),
        (30.1, UserRole.ADMIN), (89.9, UserRole.USER), (90.1, UserRole.USER),
    ]):
        await person(
            client, BAND_MIN + 4 + n, MARK, role=role, created_days_ago=days,
        )
    totals = {
        period: (await _get(client, boss, USERS, q=MARK, registered=period))["total"]
        for period in ("week", "month", "quarter")
    }
    assert totals == {"week": 1, "month": 3, "quarter": 5}
    assert await _get(client, boss, USER_COUNTS, q=MARK, registered="quarter") == {
        "all": 5, "user": 3, "master": 1, "admin": 1,
    }
    resp = await client.get(USERS, headers=boss["h"], params={"registered": "year"})
    assert resp.status_code == 422


async def test_users_counters_obey_the_activity(
    client: AsyncClient, boss: dict,
) -> None:
    await person(client, BAND_MIN + 4, MARK)
    await person(client, BAND_MIN + 5, MARK, is_active=False)
    counts = await _get(client, boss, USER_COUNTS, q=MARK, is_active="false")
    page = await _get(client, boss, USERS, q=MARK, is_active="false")
    assert counts["all"] == counts["user"] == page["total"] == 1


# -- practices ------------------------------------------------------------------------


@pytest.fixture
async def master(client: AsyncClient) -> dict:
    return await person(
        client, BAND_MIN + 20, "Ira", role=UserRole.MASTER, profile={"methods": []},
    )


def _titles(body: dict) -> list[str]:
    return [item["title"].removeprefix(f"{MARK} ") for item in body["items"]]


async def test_upcoming_is_nearest_first_and_the_rest_newest_first(
    client: AsyncClient, boss: dict, master: dict,
) -> None:
    """BE-257."""
    now = datetime.now(UTC)
    for title, days in (("far", 9), ("near", 1), ("mid", 5), ("ago", -1), ("old", -9)):
        await practice(master, f"{MARK} {title}", now + timedelta(days=days))
    orders = {
        scope: _titles(await _get(client, boss, PRACTICES, scope=scope, q=MARK))
        for scope in ("upcoming", "past", "all")
    }
    assert orders == {
        "upcoming": ["near", "mid", "far"],
        "past": ["ago", "old"],
        "all": ["far", "mid", "near", "ago", "old"],
    }


@pytest.mark.parametrize("scope", ["upcoming", "past", "all"])
async def test_practices_of_one_moment_keep_their_places_between_pages(
    client: AsyncClient, boss: dict, master: dict, scope: str,
) -> None:
    """The id breaks the tie. The rows are rewritten between the pages, which
    moves them in the table: without the second key the order of equals is the
    order Postgres reads them in."""
    at = datetime.now(UTC) + timedelta(days=-3 if scope == "past" else 3)
    made = [await practice(master, f"{MARK} {n}", at) for n in range(6)]
    seen = []
    for offset in range(6):
        async with get_session_factory()() as s:
            await s.execute(
                update(Practice)
                .where(Practice.id == made[offset])
                .values(description=f"moved {offset}")
            )
            await s.commit()
        page = await _get(
            client, boss, PRACTICES, scope=scope, q=MARK, limit=1, offset=offset,
        )
        seen += [item["id"] for item in page["items"]]
    assert seen == sorted(map(str, made), reverse=scope != "upcoming")


async def test_practices_filters_alone_and_at_once(
    client: AsyncClient, boss: dict, master: dict,
) -> None:
    other = await person(
        client, BAND_MIN + 21, "Ira", role=UserRole.MASTER, profile={"methods": []},
    )
    day = datetime.now(UTC) + timedelta(days=3)
    await practice(master, f"{MARK} a", day, of="x", price_cents=5000)
    await practice(master, f"{MARK} b", day, of="y")
    await practice(master, f"{MARK} c", day, of="x", practice_type="series")
    await practice(other, f"{MARK} d", day, of="x")

    async def found(**filters) -> list[str]:
        body = await _get(client, boss, PRACTICES, q=MARK, **filters)
        return sorted(_titles(body))

    x = DIRECTION_PREFIX + "x"
    mine = str(master["id"])
    assert await found() == ["a", "b", "c", "d"]
    assert await found(direction=x) == ["a", "c", "d"]
    assert await found(master_id=mine) == ["a", "b", "c"]
    assert await found(practice_type="series") == ["c"]
    assert await found(master_id=mine, direction=x, practice_type="live") == ["a"]
    assert await found(direction="t254_none") == []
    assert await found(master_id=str(uuid4())) == []

    row = next(
        item
        for item in (await _get(client, boss, PRACTICES, q=MARK))["items"]
        if item["title"].endswith(" a")
    )
    assert (
        row["master_id"], row["practice_type"], row["price_cents"], row["currency"],
    ) == (mine, "live", 5000, settings.currency)
    resp = await client.get(
        PRACTICES, headers=boss["h"], params={"practice_type": "hybrid"},
    )
    assert resp.status_code == 422


async def test_the_days_are_the_instances_and_both_are_included(
    client: AsyncClient, boss: dict, master: dict,
) -> None:
    """The instance is in Kyiv (ci.env): its day starts at 21:00 or 22:00 UTC
    of the day before."""
    # Next year's, whenever the suite runs: practices still to come (BE-447).
    day = date(datetime.now(UTC).year + 1, 3, 10)
    before, after = day - timedelta(days=1), day + timedelta(days=1)
    start, end = instance_day_bounds(day, day)
    assert start.date() == before, "the instance's day is UTC's here"
    second = timedelta(seconds=1)
    await practice(master, f"{MARK} before", start - second)
    await practice(master, f"{MARK} first", start)
    await practice(master, f"{MARK} last", end - second)
    await practice(master, f"{MARK} after", end)

    async def found(**days) -> list[str]:
        body = await _get(client, boss, PRACTICES, scope="upcoming", q=MARK, **days)
        return _titles(body)

    assert await found(date_from=str(day), date_to=str(day)) == ["first", "last"]
    assert await found(date_from=str(day)) == ["first", "last", "after"]
    assert await found(date_to=str(day)) == ["before", "first", "last"]
    # A range that ends before it starts holds nothing.
    assert await found(date_from=str(after), date_to=str(before)) == []


@pytest.mark.parametrize("name", ["date_from", "date_to"])
@pytest.mark.parametrize("day", ["1999-12-31", "2101-01-01", "9999-12-31",
                                 "0001-01-01", "2027-02-30", "soon"])
async def test_a_day_out_of_bounds_is_422(
    client: AsyncClient, boss: dict, name: str, day: str,
) -> None:
    resp = await client.get(PRACTICES, headers=boss["h"], params={name: day})
    assert resp.status_code == 422, resp.text


async def test_the_edge_days_are_days(client: AsyncClient, boss: dict) -> None:
    await _get(client, boss, PRACTICES, date_from="2000-01-01", date_to="2100-12-31")


async def test_practices_counters_under_the_filters(
    client: AsyncClient, boss: dict, master: dict,
) -> None:
    now = datetime.now(UTC)
    for days, status in (
        (1, "scheduled"), (2, "scheduled"), (-1, "completed"), (3, "cancelled"),
        (4, "draft"), (5, "deleted"),
    ):
        await practice(master, f"{MARK} p", now + timedelta(days=days), status=status)
    await practice(master, "Another", now + timedelta(days=1))
    counts = await _get(client, boss, PRACTICE_COUNTS, q=MARK)
    assert counts == {"all": 4, "upcoming": 3, "past": 1, "draft": 1}
    for scope, number in counts.items():
        page = await _get(client, boss, PRACTICES, q=MARK, scope=scope)
        assert page["total"] == number, scope


@pytest.mark.parametrize("url", [MASTER_COUNTS, USER_COUNTS, PRACTICE_COUNTS])
async def test_counts_is_no_id_and_is_the_admins(
    client: AsyncClient, boss: dict, master: dict, url: str,
) -> None:
    """/masters/counts and /practices/counts stand before the routes by id: a
    422 here would be "counts" read as one."""
    assert set(await _get(client, boss, url)) >= {"all"}
    resp = await client.get(url, headers=master["h"])
    assert resp.status_code == 403
