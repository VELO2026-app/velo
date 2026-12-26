# =============================================================================
# VELO -- BE-428: a direction or a style renamed in the catalog stays with the
# masters who hold it (admin/taxonomy/renames.py)
# =============================================================================
#
# telegram_id band: 83660-83719.
#
#   1. the world after a rename: a practice, the counters, the filter;
#   2. every form of an entry, and what it becomes;
#   3. whose methods and requests are rewritten, and whose are not;
#   4. the refusals: a taken label, the separator in a direction's;
#   5. at once with: another rename, an approval, a request, a purchase.
# =============================================================================

import asyncio
from collections.abc import AsyncGenerator
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.audit import AuditLog
from app.core.database import get_session_factory
from app.core.exceptions import ConflictError
from app.modules.admin.masters import service as admin_masters
from app.modules.admin.taxonomy import renames
from app.modules.admin.taxonomy.schemas import (
    UpdateDirectionRequest,
    UpdateTaxonomyItemRequest,
)
from app.modules.admin.taxonomy.service import update_direction, update_style
from app.modules.bookings.service import create_booking
from app.modules.masters import service as masters
from app.modules.masters.models import MasterProfile
from app.modules.payments import purchase as purchases
from app.modules.payments.service import record_user_ledger
from app.modules.practices.models import Practice
from app.modules.practices.taxonomy_models import TaxonomyDirection, TaxonomyStyle
from app.modules.schools.models import School
from app.modules.users.models import User, UserRole
from tests.be254_world import (
    admin,
    clean_directions,
    direction,
    person,
    practice,
    school,
)
from tests.helpers import full_cleanup_range
from tests.school_race_harness import assert_no_deadlock, race

BAND_MIN, BAND_MAX = 83660, 83719

CATALOG = "/api/v1/admin/taxonomy"
PRACTICES = "/api/v1/practices"
MASTERS = "/api/v1/admin/masters/list"
REQUEST = "/api/v1/masters/me/method-change-request"
APPROVE = "/api/v1/admin/masters/{}/method-change-request/approve"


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


@pytest.fixture
async def sea() -> UUID:
    return await direction("sea", "Море", styles={"deep": "Глубоко", "calm": "Тихо"})


async def _master(
    client: AsyncClient, n: int, methods, *, status: str = "verified", **profile,
) -> dict:
    return await person(
        client, BAND_MIN + n, f"M{n}", role=UserRole.MASTER, status=status,
        profile={"methods": methods, **profile},
    )


async def _profile(who: dict) -> dict:
    async with get_session_factory()() as s:
        return (await s.get(MasterProfile, who["id"])).data["profile"]


async def _methods(who: dict) -> list[str]:
    return (await _profile(who))["methods"]


async def _style_id(direction_id: UUID, value: str) -> UUID:
    async with get_session_factory()() as s:
        return await s.scalar(
            select(TaxonomyStyle.id).where(
                TaxonomyStyle.direction_id == direction_id,
                TaxonomyStyle.value == value,
            )
        )


async def _patch(client: AsyncClient, boss: dict, what: str, key: UUID, body: dict):
    return await client.patch(
        f"{CATALOG}/{what}/{key}", headers=boss["h"], json=body,
    )


async def _rename(client: AsyncClient, boss: dict, what: str, key: UUID, label: str):
    resp = await _patch(client, boss, what, key, {"label": label})
    assert (resp.status_code, resp.json()["label"]) == (200, label), resp.text
    return resp.json()


async def _teach(client: AsyncClient, who: dict, style: str | None = None):
    resp = await client.post(
        PRACTICES,
        json={
            "practice_type": "live",
            "direction": "t254_sea",
            "style": style,
            "difficulty": "beginner",
            "title": f"BE-428 {uuid4().hex}",
            "scheduled_at": (datetime.now(UTC) + timedelta(days=5)).isoformat(),
            "duration_minutes": 60,
            "timezone": "UTC",
            "is_free": True,
        },
        headers=who["h"],
    )
    return resp.status_code, resp.json().get("error")


# -- 1. The world after a rename -----------------------------------------------------


@pytest.mark.parametrize("renamed", ["direction", "style", "both"])
async def test_a_master_keeps_what_he_was_confirmed_for(
    client: AsyncClient, boss: dict, sea: UUID, renamed: str,
) -> None:
    who = await _master(client, 1, ["Море", "Море — Глубоко"])

    async def _seen() -> tuple:
        rows = (await client.get(CATALOG, headers=boss["h"])).json()["directions"]
        row = next(d for d in rows if d["id"] == str(sea))
        found = await client.get(
            MASTERS, params={"direction": "t254_sea"}, headers=boss["h"],
        )
        return (
            row["masters_count"],
            {s["value"]: s["masters_count"] for s in row["styles"]},
            [item["id"] for item in found.json()["items"]],
            await _teach(client, who),
            await _teach(client, who, "deep"),
            await _teach(client, who, "calm"),
        )

    before = await _seen()
    assert before == (
        1, {"deep": 1, "calm": 0}, [str(who["id"])],
        (201, None), (201, None), (400, "style_not_confirmed"),
    )
    if renamed != "style":
        await _rename(client, boss, "directions", sea, "Океан")
    if renamed != "direction":
        await _rename(client, boss, "styles", await _style_id(sea, "deep"), "На дне")
    assert await _seen() == before


async def test_the_answer_of_the_rename_counts_the_masters_already(
    client: AsyncClient, boss: dict, sea: UUID,
) -> None:
    await _master(client, 1, ["Море — Глубоко"])
    row = await _rename(client, boss, "directions", sea, "Океан")
    assert (row["masters_count"], row["styles"][0]["masters_count"]) == (1, 1)


# -- 2. Every form of an entry ---------------------------------------------------------


@pytest.mark.parametrize(
    ("before", "after"),
    [
        (["Море"], ["Океан"]),
        (["Море — Глубоко"], ["Океан — Глубоко"]),
        (["Море — deep"], ["Океан — deep"]),
        (["Море — нет такого"], ["Океан — нет такого"]),
        (["t254_sea", "t254_sea — Глубоко"], ["t254_sea", "t254_sea — Глубоко"]),
        (["a", "Море", "b"], ["a", "Океан", "b"]),
        (["Океан", "x", "Море"], ["Океан", "x"]),
        (["Море и горы", "море", " Море"], ["Море и горы", "море", " Море"]),
        (["Небо — Море"], ["Небо — Море"]),
        ([], []),
    ],
)
async def test_a_direction_in_an_entry(
    client: AsyncClient, boss: dict, sea: UUID, before: list, after: list,
) -> None:
    who = await _master(client, 1, before)
    for _ in range(2):
        await _rename(client, boss, "directions", sea, "Океан")
        assert await _methods(who) == after


@pytest.mark.parametrize(
    ("before", "after"),
    [
        (["Море — Глубоко"], ["Море — На — дне"]),
        (["t254_sea — Глубоко"], ["t254_sea — На — дне"]),
        (["Море — deep"], ["Море — deep"]),
        (["Море", "Глубоко"], ["Море", "Глубоко"]),
        (["Небо — Глубоко"], ["Небо — Глубоко"]),
        (["Море — Глубоко и тихо"], ["Море — Глубоко и тихо"]),
        (["Море — На — дне", "Море — Глубоко"], ["Море — На — дне"]),
    ],
)
async def test_a_style_in_an_entry(
    client: AsyncClient, boss: dict, sea: UUID, before: list, after: list,
) -> None:
    """The same words under another direction are another style; a style's
    label may hold the separator, and is found by it again."""
    await direction("sky", "Небо", styles={"deep": "Глубоко"})
    who = await _master(client, 1, before)
    deep = await _style_id(sea, "deep")
    await _rename(client, boss, "styles", deep, "На — дне")
    assert await _methods(who) == after
    await _rename(client, boss, "styles", deep, "Глубоко")
    if after != before:
        assert await _methods(who) == [
            e.replace("На — дне", "Глубоко") for e in after
        ]


async def test_there_and_back(client: AsyncClient, boss: dict, sea: UUID) -> None:
    who = await _master(client, 1, ["Море", "Море — Глубоко"])
    await _rename(client, boss, "directions", sea, "Океан")
    await _rename(client, boss, "directions", sea, "Море")
    assert await _methods(who) == ["Море", "Море — Глубоко"]


async def test_a_label_that_is_the_value_needs_no_rewriting(
    client: AsyncClient, boss: dict,
) -> None:
    key = await direction("raw", "t254_raw", styles={"deep": "deep"})
    who = await _master(client, 1, ["t254_raw", "t254_raw — deep"])
    await _rename(client, boss, "directions", key, "Сырое")
    await _rename(client, boss, "styles", await _style_id(key, "deep"), "Глубоко")
    assert await _methods(who) == ["t254_raw", "t254_raw — deep"]


async def test_two_rows_of_one_label_both_stay_confirmed(
    client: AsyncClient, boss: dict, sea: UUID,
) -> None:
    """The base has no unique label: the entry named both, and names both
    after -- the old one the other row, the new one this. An entry whose
    style only one of them has named that one alone."""
    await direction("sea2", "Море", styles={"calm": "Тихо"})
    who = await _master(client, 1, ["Море", "Море — Тихо", "Море — Глубоко"])
    await _rename(client, boss, "directions", sea, "Океан")
    assert await _methods(who) == [
        "Море", "Океан", "Море — Тихо", "Океан — Тихо", "Океан — Глубоко",
    ]


async def test_a_style_of_the_other_row_is_not_this_ones(
    client: AsyncClient, boss: dict, sea: UUID,
) -> None:
    twin = await direction("sea2", "Море", styles={"calm": "Штиль"})
    who = await _master(client, 1, ["Море — Штиль"])
    await _rename(client, boss, "directions", sea, "Океан")
    assert await _methods(who) == ["Море — Штиль"]
    await _rename(client, boss, "styles", await _style_id(twin, "calm"), "Покой")
    assert await _methods(who) == ["Море — Покой"]


async def test_two_styles_of_one_label_both_stay_confirmed(
    client: AsyncClient, boss: dict,
) -> None:
    key = await direction("two", "Двойное", styles={"a": "Один", "b": "Один"})
    who = await _master(client, 1, ["Двойное — Один"])
    await _rename(client, boss, "styles", await _style_id(key, "a"), "Первый")
    assert await _methods(who) == ["Двойное — Один", "Двойное — Первый"]


# -- 3. Whose --------------------------------------------------------------------------


@pytest.mark.parametrize("private", [True, False])
async def test_a_private_direction_of_the_same_label(
    client: AsyncClient, boss: dict, sea: UUID, private: bool,
) -> None:
    """The label means a master's own direction to him, the global one to the
    rest; the style only the global one has is the global one's."""
    own = await _master(client, 1, ["Море", "Море — Глубоко"])
    his = await direction("own", "Море", owner=own)
    rest = await _master(client, 2, ["Море", "Море — Глубоко"])
    await _rename(client, boss, "directions", his if private else sea, "Океан")
    if private:
        assert await _methods(own) == ["Океан", "Море — Глубоко"]
        assert await _methods(rest) == ["Море", "Море — Глубоко"]
    else:
        assert await _methods(own) == ["Море", "Океан — Глубоко"]
        assert await _methods(rest) == ["Океан", "Океан — Глубоко"]


async def test_another_masters_private_direction_of_the_same_label(
    client: AsyncClient, boss: dict,
) -> None:
    one = await _master(client, 1, ["Сказка"])
    two = await _master(client, 2, ["Сказка"])
    hers = await direction("tale1", "Сказка", owner=one)
    await direction("tale2", "Сказка", owner=two)
    await _rename(client, boss, "directions", hers, "Быль")
    assert await _methods(one) == ["Быль"]
    assert await _methods(two) == ["Сказка"]


@pytest.mark.parametrize(
    "status", ["verified", "pending", "rejected", "suspended", "cancelled_by_user"],
)
async def test_a_profile_of_any_status(
    client: AsyncClient, boss: dict, sea: UUID, status: str,
) -> None:
    who = await _master(client, 1, ["Море"], status=status)
    await _rename(client, boss, "directions", sea, "Океан")
    assert await _methods(who) == ["Океан"]


async def test_a_hidden_direction_comes_back_with_its_masters(
    client: AsyncClient, boss: dict, sea: UUID,
) -> None:
    who = await _master(client, 1, ["Море"])
    await _patch(client, boss, "directions", sea, {"is_active": False})
    await _rename(client, boss, "directions", sea, "Океан")
    await _patch(client, boss, "directions", sea, {"is_active": True})
    assert await _teach(client, who) == (201, None)


async def test_a_waiting_request_approved_after_gives_working_methods(
    client: AsyncClient, boss: dict, sea: UUID,
) -> None:
    who = await _master(client, 1, ["yoga"])
    sent = await client.post(
        REQUEST, json={"proposed_methods": ["yoga", "Море", "Море — Глубоко"]},
        headers=who["h"],
    )
    assert sent.status_code < 300, sent.text
    await _rename(client, boss, "directions", sea, "Океан")
    await _rename(client, boss, "styles", await _style_id(sea, "deep"), "На дне")
    assert await _methods(who) == ["yoga"]
    assert await _teach(client, who) == (400, "direction_not_confirmed")
    done = await client.post(APPROVE.format(who["id"]), json={}, headers=boss["h"])
    assert done.status_code == 200, done.text
    assert await _methods(who) == ["yoga", "Океан", "Океан — На дне"]
    assert await _teach(client, who) == (201, None)
    assert await _teach(client, who, "deep") == (201, None)


async def test_a_refused_request_is_history(
    client: AsyncClient, boss: dict, sea: UUID,
) -> None:
    refused = {"status": "rejected", "proposed_methods": ["Море"]}
    who = await _master(client, 1, ["Море"], method_change_request=refused)
    await _rename(client, boss, "directions", sea, "Океан")
    profile = await _profile(who)
    assert (profile["methods"], profile["method_change_request"]) == (
        ["Океан"], refused,
    )


async def test_a_profile_without_methods(
    client: AsyncClient, boss: dict, sea: UUID,
) -> None:
    who = await person(
        client, BAND_MIN + 1, "Bare", role=UserRole.MASTER,
        profile={"display_name": "Bare", "bio": "b"},
    )
    await _rename(client, boss, "directions", sea, "Океан")
    assert await _profile(who) == {"display_name": "Bare", "bio": "b"}


async def _audited(key: UUID) -> list[dict]:
    async with get_session_factory()() as s:
        return list(
            await s.scalars(
                select(AuditLog.data)
                .where(AuditLog.target_id == key)
                .order_by(AuditLog.created_at)
            )
        )


async def test_the_audit_has_a_number_and_no_names(
    client: AsyncClient, boss: dict, sea: UUID,
) -> None:
    for n in (1, 2):
        await _master(client, n, ["Море — Глубоко"])
    await _master(client, 3, ["yoga"])
    deep = await _style_id(sea, "deep")
    await _rename(client, boss, "directions", sea, "Океан")
    await _rename(client, boss, "styles", deep, "На дне")
    assert await _audited(sea) == [
        {"label": "Океан", "old_label": "Море", "masters_rewritten": 2},
    ]
    assert await _audited(deep) == [
        {"label": "На дне", "old_label": "Глубоко", "masters_rewritten": 2},
    ]


@pytest.mark.parametrize(
    "body", [{"label": "Море"}, {"display_order": 3}, {"is_active": False}],
)
async def test_an_edit_that_renames_nothing_reads_no_profile(
    client: AsyncClient, boss: dict, sea: UUID, body: dict,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    who = await _master(client, 1, ["Море"])

    async def _never(*_args):
        raise AssertionError("the profiles were read")

    monkeypatch.setattr(renames, "_rewrite_methods", _never)
    assert (await _patch(client, boss, "directions", sea, body)).status_code == 200
    assert await _methods(who) == ["Море"]
    assert await _audited(sea) == [body]


# -- 4. The refusals ----------------------------------------------------------------


async def test_a_direction_does_not_take_a_label_seen_beside_it(
    client: AsyncClient, boss: dict, sea: UUID,
) -> None:
    one, two = await _master(client, 1, ["Море"]), await _master(client, 2, [])
    await direction("sky", "Небо", is_active=False)
    hers = await direction("hers", "Грот", owner=one)
    await direction("hers2", "Пещера", owner=one)
    await direction("his", "Маяк", owner=two)

    async def _answer(key: UUID, label: str) -> tuple:
        resp = await _patch(client, boss, "directions", key, {"label": label})
        return resp.status_code, resp.json().get("error")

    taken = (409, "taxonomy_label_taken")
    # Hidden or not, a global one's label.
    assert await _answer(sea, "Небо") == taken
    assert await _answer(hers, "Небо") == taken
    assert await _answer(hers, "Пещера") == taken
    assert await _methods(one) == ["Море"]
    # What it does not stand beside.
    assert await _answer(hers, "Маяк") == (200, None)
    assert await _answer(sea, "Пещера") == (200, None)


async def test_a_neighbours_value_is_taken_too(
    client: AsyncClient, boss: dict, sea: UUID,
) -> None:
    """A master of yoga stored by its value would become one of the sea. A
    row's own value is its own."""
    who = await _master(client, 1, ["yoga", "Море — Тихо"])
    hers = await direction("hers", "Грот", owner=who)
    calm = await _style_id(sea, "calm")
    taken = (409, "taxonomy_label_taken")
    for what, key, label in (
        ("directions", sea, "yoga"),
        ("directions", hers, "yoga"),
        ("styles", calm, "deep"),
    ):
        resp = await _patch(client, boss, what, key, {"label": label})
        assert (resp.status_code, resp.json().get("error")) == taken
    assert await _methods(who) == ["yoga", "Море — Тихо"]
    assert await _teach(client, who) == (400, "direction_not_confirmed")
    await _rename(client, boss, "styles", calm, "calm")
    await _rename(client, boss, "directions", sea, "t254_sea")
    assert await _methods(who) == ["yoga", "t254_sea — calm"]


async def test_a_style_does_not_take_its_neighbours_label(
    client: AsyncClient, boss: dict, sea: UUID,
) -> None:
    await direction("sky", "Небо", styles={"high": "Высоко"})
    who = await _master(client, 1, ["Море — Глубоко"])
    deep = await _style_id(sea, "deep")
    resp = await _patch(client, boss, "styles", deep, {"label": "Тихо"})
    assert (resp.status_code, resp.json()["error"]) == (409, "taxonomy_label_taken")
    assert await _methods(who) == ["Море — Глубоко"]
    await _rename(client, boss, "styles", deep, "Высоко")


async def test_the_separator_in_a_directions_label(
    client: AsyncClient, boss: dict, sea: UUID,
) -> None:
    who = await _master(client, 1, ["Море"])
    resp = await _patch(client, boss, "directions", sea, {"label": "Море — юг"})
    assert (resp.status_code, resp.json()["error"]) == (
        422, "taxonomy_label_separator",
    )
    assert await _methods(who) == ["Море"]
    # A dash that separates nothing is a dash.
    await _rename(client, boss, "directions", sea, "Море—юг")


# -- 5. At once ----------------------------------------------------------------------


def _renames(boss: dict, key: UUID, label: str):
    async def _call(session: AsyncSession) -> None:
        await update_direction(
            key, UpdateDirectionRequest(label=label),
            await session.get(User, boss["id"]), session,
        )

    return _call


async def _label(key: UUID) -> str:
    async with get_session_factory()() as s:
        return (await s.get(TaxonomyDirection, key)).label


@pytest.mark.parametrize("second", ["Залив", "Море"])
async def test_two_renames_of_one_direction(
    client: AsyncClient, boss: dict, sea: UUID, monkeypatch: pytest.MonkeyPatch,
    second: str,
) -> None:
    """The second starts from what the first left -- also when it asks for
    the label it read before the wait."""
    who = await _master(client, 1, ["Море"])
    result = await race(
        monkeypatch,
        holder=_renames(boss, sea, "Океан"),
        pause_in=(renames, "_rewrite_methods"), pause="after",
        rival=_renames(boss, sea, second),
    )
    assert_no_deadlock(result)
    assert result.rival_waited and result.rival.committed
    assert (await _label(sea), await _methods(who)) == (second, [second])


async def test_two_directions_do_not_take_one_label(
    boss: dict, sea: UUID, monkeypatch: pytest.MonkeyPatch,
) -> None:
    sky = await direction("sky", "Небо")
    result = await race(
        monkeypatch,
        holder=_renames(boss, sea, "Океан"),
        pause_in=(renames, "_rewrite_methods"), pause="after",
        rival=_renames(boss, sky, "Океан"),
    )
    assert_no_deadlock(result)
    assert isinstance(result.rival.error, ConflictError)
    assert result.rival.error.code == "taxonomy_label_taken"
    assert (await _label(sea), await _label(sky)) == ("Океан", "Небо")


def _renames_style(boss: dict, key: UUID, label: str):
    async def _call(session: AsyncSession) -> None:
        await update_style(
            key, UpdateTaxonomyItemRequest(label=label),
            await session.get(User, boss["id"]), session,
        )

    return _call


@pytest.mark.parametrize("second", ["Бездна", "Глубоко"])
async def test_two_renames_of_one_style(
    client: AsyncClient, boss: dict, sea: UUID, monkeypatch: pytest.MonkeyPatch,
    second: str,
) -> None:
    who = await _master(client, 1, ["Море — Глубоко"])
    deep = await _style_id(sea, "deep")
    result = await race(
        monkeypatch,
        holder=_renames_style(boss, deep, "На дне"),
        pause_in=(renames, "_rewrite_methods"), pause="after",
        rival=_renames_style(boss, deep, second),
    )
    assert_no_deadlock(result)
    assert result.rival_waited and result.rival.committed
    async with get_session_factory()() as s:
        label = (await s.get(TaxonomyStyle, deep)).label
    assert (label, await _methods(who)) == (second, [f"Море — {second}"])


async def test_a_direction_and_its_style_at_once(
    client: AsyncClient, boss: dict, sea: UUID, monkeypatch: pytest.MonkeyPatch,
) -> None:
    who = await _master(client, 1, ["Море — Глубоко"])
    deep = await _style_id(sea, "deep")
    result = await race(
        monkeypatch,
        holder=_renames(boss, sea, "Океан"),
        pause_in=(renames, "_rewrite_methods"), pause="after",
        rival=_renames_style(boss, deep, "На дне"),
    )
    assert_no_deadlock(result)
    assert result.rival_waited and result.rival.committed
    assert await _methods(who) == ["Океан — На дне"]


def _approves(boss: dict, who: dict):
    async def _call(session: AsyncSession) -> None:
        await admin_masters.approve_method_change(
            who["id"], await session.get(User, boss["id"]), session,
        )

    return _call


@pytest.mark.parametrize("first", ["approval", "rename"])
async def test_a_rename_and_an_approval(
    client: AsyncClient, boss: dict, sea: UUID, monkeypatch: pytest.MonkeyPatch,
    first: str,
) -> None:
    """The master holds the label in the request alone: the approval moves it
    into the methods under the rename that waits."""
    who = await _master(
        client, 1, ["yoga"],
        method_change_request={"status": "pending", "proposed_methods": ["Море"]},
    )
    approval, rename = _approves(boss, who), _renames(boss, sea, "Океан")
    if first == "approval":
        sides = {
            "holder": approval, "rival": rename,
            "pause_in": (admin_masters, "_load_profile_with_pending_method_change"),
        }
    else:
        sides = {
            "holder": rename, "rival": approval,
            "pause_in": (renames, "_rewrite_methods"),
        }
    result = await race(monkeypatch, pause="after", **sides)
    assert_no_deadlock(result)
    assert result.rival_waited
    assert result.holder.committed and result.rival.committed
    profile = await _profile(who)
    assert profile["methods"] == ["Океан"]
    assert "method_change_request" not in profile


@pytest.mark.parametrize("first", ["request", "rename"])
async def test_a_rename_and_the_masters_request(
    client: AsyncClient, boss: dict, sea: UUID, monkeypatch: pytest.MonkeyPatch,
    first: str,
) -> None:
    """The master holds the label, so the rename waits for his row and sees
    the request. A request that comes after keeps the words it was sent with
    (KNOWN CEILING, admin/taxonomy/service.py) -- and the methods their new
    ones."""
    who = await _master(client, 1, ["Море"])

    async def _asks(session: AsyncSession) -> None:
        await masters.submit_method_change_request(
            who["id"], ["Море", "Море — Глубоко"], session,
        )

    rename = _renames(boss, sea, "Океан")
    if first == "request":
        sides = {
            "holder": _asks, "rival": rename,
            "pause_in": (masters, "_lock_own_profile"),
        }
    else:
        sides = {
            "holder": rename, "rival": _asks,
            "pause_in": (renames, "_rewrite_methods"),
        }
    result = await race(monkeypatch, pause="after", **sides)
    assert_no_deadlock(result)
    assert result.rival_waited
    assert result.holder.committed and result.rival.committed
    profile = await _profile(who)
    word = "Океан" if first == "request" else "Море"
    assert (
        profile["methods"], profile["method_change_request"]["proposed_methods"],
    ) == (["Океан"], [word, f"{word} — Глубоко"])


@pytest.mark.parametrize("first", ["purchase", "rename"])
async def test_a_rename_and_a_purchase_that_pays_two_masters(
    client: AsyncClient, boss: dict, sea: UUID, monkeypatch: pytest.MonkeyPatch,
    first: str,
) -> None:
    """A school's practice: the master's ledger and the curator's, both
    profiles held; both hold the label."""
    curator = await _master(client, 1, ["Море"])
    teacher = await _master(client, 2, ["Море"])
    buyer = await person(client, BAND_MIN + 3, "Buyer")
    school_id = await school(curator, f"BE-428 {uuid4().hex[:6]}", masters=[teacher])
    booked = await practice(
        teacher, "Paid", datetime.now(UTC) + timedelta(days=3), of="sea",
        price_cents=10_000,
    )
    async with get_session_factory()() as s:
        (await s.get(School, school_id)).share_percent = 10
        (await s.get(Practice, booked)).school_id = school_id
        await record_user_ledger(
            user_id=buyer["id"], amount_cents=50_000, reason="test:topup", session=s,
        )
        await s.commit()
    held: list[set] = []
    real = purchases.lock_ledger_owners

    async def _seen(*, user_ids, session):
        held.append(set(user_ids))
        await real(user_ids=user_ids, session=session)

    monkeypatch.setattr(purchases, "lock_ledger_owners", _seen)

    async def _buys(session: AsyncSession) -> None:
        await create_booking(await session.get(User, buyer["id"]), booked, session)

    rename = _renames(boss, sea, "Океан")
    if first == "purchase":
        sides = {
            "holder": _buys, "rival": rename,
            "pause_in": (purchases, "lock_ledger_owners"),
        }
    else:
        sides = {
            "holder": rename, "rival": _buys,
            "pause_in": (renames, "_rewrite_methods"),
        }
    result = await race(monkeypatch, pause="after", **sides)
    assert_no_deadlock(result)
    assert result.rival_waited
    assert result.holder.committed and result.rival.committed, result
    assert held == [{curator["id"], teacher["id"]}]
    for who in (curator, teacher):
        assert await _methods(who) == ["Океан"]


async def test_the_profiles_are_taken_in_the_order_of_the_ledgers_owners(
    client: AsyncClient, boss: dict, sea: UUID,
) -> None:
    """While the lowest user_id is held by another, the rename holds none of
    the rest: whoever takes several of them in this order meets it there."""
    people = [await _master(client, n, ["Море"]) for n in range(1, 5)]
    low, *rest = sorted(p["id"] for p in people)
    lock = "SELECT 1 FROM master_profiles WHERE user_id = :id FOR UPDATE"
    async with get_session_factory()() as other:
        await other.execute(text(lock), {"id": low})

        async def _run() -> None:
            async with get_session_factory()() as s:
                await _renames(boss, sea, "Океан")(s)
                await s.commit()

        task = asyncio.create_task(_run())
        pid = await other.scalar(text("SELECT pg_backend_pid()"))
        async with get_session_factory()() as probe:
            for _ in range(500):
                waits = await probe.scalar(
                    text(
                        "SELECT count(*) FROM pg_stat_activity "
                        "WHERE :pid = ANY(pg_blocking_pids(pid))"
                    ),
                    {"pid": pid},
                )
                if waits:
                    break
                await asyncio.sleep(0.01)
            assert waits == 1
            for user_id in rest:
                await probe.execute(text(lock + " NOWAIT"), {"id": user_id})
            await probe.rollback()
        await other.rollback()
        await task
    for who in people:
        assert await _methods(who) == ["Океан"]
