# =============================================================================
# VELO -- BE-331: the admin's schools and companies -- one by id, search,
# the kind and is_active filters, the curator's Telegram
# =============================================================================
# Band 80340-80379 (the BE-331 handoff, telegram_id_bands.py).
#
# GET /admin/schools is platform-wide: every other test file's schools are
# in it too. So every school here carries this run's token in its name or
# its curator's name, and every assertion about a filtered page searches
# for that token -- what the token finds is exactly this test's schools.
# =============================================================================

from collections.abc import AsyncGenerator
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_session_factory
from app.modules.masters.models import MasterProfile
from app.modules.schools.models import School
from app.modules.users.models import User, UserRole
from tests.helpers import auth_headers, full_cleanup_range, login_user

BAND_MIN, BAND_MAX = 80340, 80379

URL = "/api/v1/admin/schools"


# ---------------------------------------------------------------------------
# The world
# ---------------------------------------------------------------------------


async def _clean(session: AsyncSession) -> None:
    await full_cleanup_range(session, BAND_MIN, BAND_MAX, delete_users=True)
    await session.commit()


@pytest.fixture(autouse=True)
async def _cleanup(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    await _clean(db_session)
    yield
    await _clean(db_session)


class _Tids:
    """The band, handed out one by one within a test."""

    def __init__(self) -> None:
        self.next = BAND_MIN

    def take(self) -> int:
        tid = self.next
        self.next += 1
        assert tid <= BAND_MAX
        return tid


@pytest.fixture
def tids() -> _Tids:
    return _Tids()


@pytest.fixture
def token() -> str:
    """This test's token: what a search for it finds is this test's."""
    return uuid4().hex[:10]


@pytest.fixture
async def admin(client: AsyncClient, tids: _Tids) -> dict:
    auth = await login_user(client, telegram_id=tids.take(), first_name="Admin")
    async with get_session_factory()() as s:
        await s.execute(
            update(User)
            .where(User.id == UUID(auth["user"]["id"]))
            .values(role=UserRole.ADMIN.value)
        )
        await s.commit()
    return {"id": UUID(auth["user"]["id"]), "h": auth_headers(auth["session_token"])}


async def _curator(
    client: AsyncClient,
    tids: _Tids,
    *,
    name: str = "Test Curator",
    username: str = "curator",
    verified: bool = True,
) -> dict:
    """A master who curates, `name` in his profile; verified -- his schools
    are active. The account carries another name: neither shown nor searched
    (BE-127)."""
    auth = await login_user(
        client,
        telegram_id=tids.take(),
        first_name="Account",
        username=username,
    )
    uid = UUID(auth["user"]["id"])
    async with get_session_factory()() as s:
        user = await s.get(User, uid)
        user.role = UserRole.MASTER.value
        s.add(
            MasterProfile(
                user_id=uid,
                data={
                    "account": {"status": "verified" if verified else "suspended"},
                    "profile": {"display_name": name, "bio": "m"},
                },
            )
        )
        await s.commit()
    return {"id": uid, "h": auth_headers(auth["session_token"])}


async def _school(curator: dict, name: str, *, closed: bool = False) -> str:
    async with get_session_factory()() as s:
        school = School(
            curator_user_id=curator["id"],
            name=name,
            share_percent=0,
            is_closed=closed,
        )
        s.add(school)
        await s.commit()
        return str(school.id)


async def _get(client: AsyncClient, admin: dict, url: str = URL, **params) -> object:
    return await client.get(url, params=params, headers=admin["h"])


async def _page(client: AsyncClient, admin: dict, **params) -> dict:
    resp = await _get(client, admin, **params)
    assert resp.status_code == 200, resp.text
    return resp.json()


async def _ids(client: AsyncClient, admin: dict, **params) -> set[str]:
    body = await _page(client, admin, limit=100, **params)
    assert body["total"] <= 100
    return {row["id"] for row in body["items"]}


# ---------------------------------------------------------------------------
# One school by id
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("closed", "verified"),
    [(False, True), (True, True), (False, False), (True, False)],
    ids=["school", "company", "frozen-school", "frozen-company"],
)
async def test_one_school_by_id_is_its_row_in_the_list(
    client: AsyncClient,
    admin: dict,
    tids: _Tids,
    token: str,
    closed: bool,
    verified: bool,
) -> None:
    """The card is the list's row: compared whole, field by field."""
    curator = await _curator(client, tids, verified=verified)
    school_id = await _school(curator, f"Школа {token}", closed=closed)

    resp = await _get(client, admin, f"{URL}/{school_id}")
    assert resp.status_code == 200, resp.text
    card = resp.json()
    (row,) = (await _page(client, admin, search=token))["items"]
    assert card == row
    assert card["id"] == school_id
    assert card["is_closed"] is closed
    assert card["is_active"] is verified


async def test_an_unknown_school_is_404_school_not_found(
    client: AsyncClient,
    admin: dict,
) -> None:
    resp = await _get(client, admin, f"{URL}/{uuid4()}")
    assert resp.status_code == 404
    assert resp.json()["error"] == "school_not_found"


async def test_an_id_that_is_not_a_uuid_is_422(
    client: AsyncClient, admin: dict
) -> None:
    resp = await _get(client, admin, f"{URL}/not-a-uuid")
    assert resp.status_code == 422


async def test_one_school_is_the_admins_only(
    client: AsyncClient,
    admin: dict,
    tids: _Tids,
    token: str,
) -> None:
    curator = await _curator(client, tids)
    school_id = await _school(curator, f"Школа {token}")
    assert (await client.get(f"{URL}/{school_id}")).status_code == 401
    resp = await client.get(f"{URL}/{school_id}", headers=curator["h"])
    assert resp.status_code == 403


async def test_the_same_school_asked_twice_is_the_same_answer(
    client: AsyncClient,
    admin: dict,
    tids: _Tids,
    token: str,
) -> None:
    curator = await _curator(client, tids)
    school_id = await _school(curator, f"Школа {token}")
    first = (await _get(client, admin, f"{URL}/{school_id}")).json()
    second = (await _get(client, admin, f"{URL}/{school_id}")).json()
    assert first == second


# ---------------------------------------------------------------------------
# Search: the school's name or the curator's name
# ---------------------------------------------------------------------------


@pytest.fixture
async def named(client: AsyncClient, tids: _Tids, token: str) -> dict:
    """Schools of this token, by name and by curator."""
    anna = await _curator(client, tids, name=f"Анна Ковальчук{token}")
    john = await _curator(client, tids, name="John Smith")
    return {
        "breath": await _school(john, f"Школа дыхания {token}"),
        "yoga": await _school(john, f"Yoga Studio {token}"),
        "anna": await _school(anna, "Без маркера в названии"),
    }


@pytest.mark.parametrize(
    ("needle", "found"),
    [
        ("Школа дыхания {t}", {"breath"}),
        ("дыхания {t}", {"breath"}),
        ("ШКОЛА ДЫХАНИЯ {t}", {"breath"}),
        ("yoga studio {t}", {"yoga"}),
        ("STUDIO {t}", {"yoga"}),
        ("  Yoga Studio {t}  ", {"yoga"}),
        ("{t}", {"breath", "yoga", "anna"}),
        ("ковальчук{t}", {"anna"}),
        ("Анна Ковальчук{t}", {"anna"}),
    ],
    ids=[
        "exact",
        "part",
        "cyrillic-case",
        "latin-case",
        "latin-upper",
        "trimmed",
        "token-both-ways",
        "curator-last-name",
        "curator-full-name",
    ],
)
async def test_search_finds_by_the_name_or_the_curator(
    client: AsyncClient,
    admin: dict,
    named: dict,
    token: str,
    needle: str,
    found: set,
) -> None:
    body = await _page(client, admin, search=needle.format(t=token), limit=100)
    assert {row["id"] for row in body["items"]} == {named[k] for k in found}
    assert body["total"] == len(found)


@pytest.mark.parametrize("blank", ["", "   "])
async def test_an_empty_search_is_no_search(
    client: AsyncClient,
    admin: dict,
    named: dict,
    blank: str,
) -> None:
    every = await _page(client, admin, limit=1)
    searched = await _page(client, admin, limit=1, search=blank)
    assert searched["total"] == every["total"]
    assert searched["items"] == every["items"]


async def test_a_search_that_finds_nothing_is_an_empty_page(
    client: AsyncClient,
    admin: dict,
    named: dict,
    token: str,
) -> None:
    body = await _page(client, admin, search=f"нет-такого-{token}")
    assert body == {"items": [], "total": 0, "limit": 20, "offset": 0}


async def test_wildcards_are_searched_as_themselves(
    client: AsyncClient,
    admin: dict,
    tids: _Tids,
    token: str,
) -> None:
    """%, _ and the backslash are characters of a name, not patterns."""
    curator = await _curator(client, tids)
    percent = await _school(curator, f"50% {token}")
    fifty = await _school(curator, f"50x {token}")
    underscore = await _school(curator, f"a_b {token}")
    axb = await _school(curator, f"axb {token}")
    backslash = await _school(curator, f"c\\d {token}")
    cd = await _school(curator, f"cd {token}")

    assert await _ids(client, admin, search=f"50% {token}") == {percent}
    assert await _ids(client, admin, search=f"a_b {token}") == {underscore}
    assert await _ids(client, admin, search=f"c\\d {token}") == {backslash}
    assert await _ids(client, admin, search=f"% {token}") == {percent}
    mine = await _ids(client, admin, search=token)
    assert mine == {percent, fifty, underscore, axb, backslash, cd}


async def test_a_search_of_more_than_100_characters_is_422(
    client: AsyncClient,
    admin: dict,
) -> None:
    assert (await _get(client, admin, search="я" * 100)).status_code == 200
    assert (await _get(client, admin, search="я" * 101)).status_code == 422


async def test_two_curators_schools_of_one_name_are_both_found(
    client: AsyncClient,
    admin: dict,
    tids: _Tids,
    token: str,
) -> None:
    """A name is unique within one curator only (uq_school_curator_name_key)."""
    first = await _school(await _curator(client, tids), f"Двойник {token}")
    second = await _school(await _curator(client, tids), f"Двойник {token}")
    body = await _page(client, admin, search=f"Двойник {token}")
    assert {row["id"] for row in body["items"]} == {first, second}
    assert body["total"] == 2


async def test_a_school_found_by_its_name_and_its_curator_is_one_row(
    client: AsyncClient,
    admin: dict,
    tids: _Tids,
    token: str,
) -> None:
    curator = await _curator(client, tids, name=f"Марко{token}")
    school_id = await _school(curator, f"Школа Марко{token}")
    body = await _page(client, admin, search=f"марко{token}")
    assert [row["id"] for row in body["items"]] == [school_id]
    assert body["total"] == 1


async def test_a_curator_is_not_found_by_the_name_of_his_account(
    client: AsyncClient,
    admin: dict,
    tids: _Tids,
    token: str,
) -> None:
    """The search goes by the name shown. It used to go by the account's, and
    this test held that a curator without one was shown as "Участник" and not
    found by that word; since BE-127 a curator is shown by the name of his
    profile, which is never empty, and the account's is another name."""
    curator = await _curator(client, tids, name=f"Мария {token}")
    async with get_session_factory()() as s:
        await s.execute(
            update(User)
            .where(User.id == curator["id"])
            .values(first_name=f"Telegram{token}")
        )
        await s.commit()
    school_id = await _school(curator, "Без маркера")
    (row,) = (await _page(client, admin, search=f"мария {token}"))["items"]
    assert row["id"] == school_id
    assert row["curator"]["display_name"] == f"Мария {token}"
    assert school_id not in await _ids(client, admin, search=f"Telegram{token}")


# ---------------------------------------------------------------------------
# kind and is_active, together with search and the pages
# ---------------------------------------------------------------------------


@pytest.fixture
async def mixed(client: AsyncClient, tids: _Tids, token: str) -> dict:
    """Five schools of this token: kind x active."""
    active = await _curator(client, tids, verified=True)
    frozen = await _curator(client, tids, verified=False)
    return {
        "company_a": await _school(active, f"Компания А {token}", closed=True),
        "company_b": await _school(active, f"Компания Б {token}", closed=True),
        "company_frozen": await _school(frozen, f"Компания В {token}", closed=True),
        "school": await _school(active, f"Школа {token}"),
        "school_frozen": await _school(frozen, f"Школа замороженная {token}"),
    }


@pytest.mark.parametrize(
    ("params", "found"),
    [
        ({}, {"company_a", "company_b", "company_frozen", "school", "school_frozen"}),
        ({"kind": "company"}, {"company_a", "company_b", "company_frozen"}),
        ({"kind": "school"}, {"school", "school_frozen"}),
        ({"is_active": "true"}, {"company_a", "company_b", "school"}),
        ({"is_active": "false"}, {"company_frozen", "school_frozen"}),
        ({"kind": "company", "is_active": "true"}, {"company_a", "company_b"}),
        ({"kind": "company", "is_active": "false"}, {"company_frozen"}),
        ({"kind": "school", "is_active": "true"}, {"school"}),
        ({"kind": "school", "is_active": "false"}, {"school_frozen"}),
    ],
    ids=[
        "none",
        "company",
        "school",
        "active",
        "frozen",
        "company-active",
        "company-frozen",
        "school-active",
        "school-frozen",
    ],
)
async def test_the_filters_and_the_search_together(
    client: AsyncClient,
    admin: dict,
    mixed: dict,
    token: str,
    params: dict,
    found: set,
) -> None:
    """total is what the filters let through; every row agrees with them."""
    body = await _page(client, admin, search=token, limit=100, **params)
    assert {row["id"] for row in body["items"]} == {mixed[k] for k in found}
    assert body["total"] == len(found)
    for row in body["items"]:
        if "kind" in params:
            assert row["is_closed"] is (params["kind"] == "company")
        if "is_active" in params:
            assert row["is_active"] is (params["is_active"] == "true")


async def test_the_filters_alone_hold_on_every_row(
    client: AsyncClient,
    admin: dict,
    mixed: dict,
) -> None:
    """Without a search, platform-wide: every row of the first page agrees
    with the filter, and this test's own rows are where they belong."""
    for params, mine_in in (
        ({"kind": "company"}, {"company_a"}),
        ({"kind": "school"}, {"school"}),
        ({"is_active": "false"}, {"school_frozen"}),
    ):
        body = await _page(client, admin, limit=100, **params)
        for row in body["items"]:
            if "kind" in params:
                assert row["is_closed"] is (params["kind"] == "company")
            if "is_active" in params:
                assert row["is_active"] is False
        every = {row["id"] for row in body["items"]}
        offset = len(body["items"])
        while offset < body["total"]:
            more = await _page(client, admin, limit=100, offset=offset, **params)
            every |= {row["id"] for row in more["items"]}
            offset += len(more["items"])
            if not more["items"]:
                break
        assert {mixed[k] for k in mine_in} <= every


async def test_the_pages_of_a_filter_do_not_overlap(
    client: AsyncClient,
    admin: dict,
    mixed: dict,
    token: str,
) -> None:
    for params, size in (
        ({"kind": "company"}, 3),
        ({"is_active": "true"}, 3),
        ({}, 5),
    ):
        seen: list[str] = []
        for offset in range(size):
            body = await _page(
                client, admin, search=token, limit=1, offset=offset, **params
            )
            assert body["total"] == size
            seen += [row["id"] for row in body["items"]]
        assert len(seen) == len(set(seen)) == size
        past = await _page(client, admin, search=token, limit=1, offset=size, **params)
        assert past["items"] == [] and past["total"] == size


async def test_a_filter_with_nothing_behind_it_is_an_empty_page(
    client: AsyncClient,
    admin: dict,
    tids: _Tids,
    token: str,
) -> None:
    await _school(await _curator(client, tids), f"Школа {token}")
    for params in ({"kind": "company"}, {"is_active": "false"}):
        body = await _page(client, admin, search=token, **params)
        assert body["items"] == [] and body["total"] == 0


@pytest.mark.parametrize(
    "params",
    [
        {"kind": "agency"},
        {"kind": ""},
        {"is_active": "maybe"},
        {"limit": 0},
        {"limit": 101},
        {"offset": -1},
    ],
)
async def test_a_value_out_of_its_set_is_422(
    client: AsyncClient,
    admin: dict,
    params: dict,
) -> None:
    assert (await _get(client, admin, **params)).status_code == 422


async def test_kind_sent_twice_takes_the_last(
    client: AsyncClient,
    admin: dict,
    mixed: dict,
    token: str,
) -> None:
    """The query string holds kind twice: FastAPI reads one value of a
    scalar parameter -- the last -- and the filter is that one."""
    resp = await client.get(
        f"{URL}?search={token}&kind=school&kind=company&limit=100",
        headers=admin["h"],
    )
    assert resp.status_code == 200, resp.text
    ids = {row["id"] for row in resp.json()["items"]}
    assert ids == {mixed["company_a"], mixed["company_b"], mixed["company_frozen"]}


# ---------------------------------------------------------------------------
# The curator's Telegram
# ---------------------------------------------------------------------------


async def _set_credentials(person: dict, credentials: dict) -> None:
    async with get_session_factory()() as s:
        await s.execute(
            update(User).where(User.id == person["id"]).values(credentials=credentials)
        )
        await s.commit()


@pytest.mark.parametrize(
    ("credentials", "expected"),
    [
        ({"telegram_username": "anna_hr"}, "anna_hr"),
        ({"telegram_username": "  anna_hr  "}, "anna_hr"),
        ({"telegram_username": "@anna_hr"}, "anna_hr"),
        ({"telegram_username": None}, None),
        ({}, None),
        ({"telegram_username": "   "}, None),
        ({"telegram_username": ""}, None),
        ({"telegram_username": 123}, None),
    ],
    ids=[
        "username",
        "padded",
        "with-at",
        "no-username",
        "mail-only",
        "blank",
        "empty",
        "not-a-string",
    ],
)
async def test_the_curators_telegram_is_one_value_everywhere(
    client: AsyncClient,
    admin: dict,
    tids: _Tids,
    token: str,
    credentials: dict,
    expected: str | None,
) -> None:
    """The list, the card and the answer of PATCH carry the same value."""
    curator = await _curator(client, tids)
    await _set_credentials(curator, credentials)
    if credentials == {}:
        # An account that signs in by mail only has no Telegram at all.
        async with get_session_factory()() as s:
            await s.execute(
                update(User).where(User.id == curator["id"]).values(telegram_id=None)
            )
            await s.commit()
    school_id = await _school(curator, f"Школа {token}")

    (row,) = (await _page(client, admin, search=token))["items"]
    card = (await _get(client, admin, f"{URL}/{school_id}")).json()
    patched = await client.patch(
        f"{URL}/{school_id}",
        json={"is_closed": True},
        headers=admin["h"],
    )
    assert patched.status_code == 200, patched.text
    for curator_of in (
        row["curator"],
        card["curator"],
        patched.json()["school"]["curator"],
    ):
        assert curator_of["telegram_username"] == expected
        assert set(curator_of) == {"user_id", "display_name", "telegram_username"}
