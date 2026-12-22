# =============================================================================
# VELO -- BE-261: the catalog -- a direction's description, how many practices
# and masters a direction and a style have; a null in PATCH is a 422
# =============================================================================
# telegram_id band: 82900-82909.
# =============================================================================
from collections.abc import AsyncGenerator
from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.users.models import UserRole
from tests.be254_world import admin, clean_directions, direction, person, practice
from tests.helpers import full_cleanup_range

BAND_MIN, BAND_MAX = 82900, 82909

CATALOG = "/api/v1/admin/taxonomy"
PUBLIC = "/api/v1/taxonomy"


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


async def _of(
    client: AsyncClient, who: dict, direction_id: UUID, url: str = CATALOG,
) -> dict:
    body = (await client.get(url, headers=who["h"])).json()
    return next(d for d in body["directions"] if d["id"] == str(direction_id))


def _usage(row: dict) -> tuple[tuple[int, int], dict[str, tuple[int, int]]]:
    return (
        (row["practices_count"], row["masters_count"]),
        {
            s["value"]: (s["practices_count"], s["masters_count"])
            for s in row["styles"]
        },
    )


async def _patch(client: AsyncClient, boss: dict, what: str, key, body: dict):
    return await client.patch(
        f"{CATALOG}/{what}/{key}", headers=boss["h"], json=body,
    )


# -- the counters -----------------------------------------------------------------


async def test_practices_and_masters_are_counted(
    client: AsyncClient, boss: dict,
) -> None:
    """Practices: held and planned, not a draft, a deleted, a cancelled one.
    Masters: verified, each once however many methods name the direction.
    The same style value under another direction is another style."""
    sea = await direction("sea", "Море", styles={"deep": "Глубоко", "calm": "Тихо"})
    sky = await direction("sky", "Небо", styles={"deep": "Глубоко"})
    ira = await person(
        client, BAND_MIN + 1, "Ira", role=UserRole.MASTER,
        profile={"methods": ["Море — Глубоко", "t254_sea — deep", "t254_sea"]},
    )
    await person(
        client, BAND_MIN + 2, "Bare", role=UserRole.MASTER,
        profile={"methods": ["Море", "Небо — Глубоко"]},
    )
    await person(
        client, BAND_MIN + 3, "Waits", role=UserRole.MASTER, status="pending",
        profile={"methods": ["Море — Тихо"]},
    )
    now = datetime.now(UTC)
    for n, (status, style) in enumerate([
        ("scheduled", "deep"), ("completed", "deep"), ("live", None),
        ("draft", "deep"), ("deleted", "deep"), ("cancelled", "deep"),
    ]):
        await practice(
            ira, f"p{n}", now + timedelta(days=n), status=status, of="sea",
            style=style,
        )
    assert _usage(await _of(client, boss, sea)) == (
        (3, 2), {"deep": (2, 1), "calm": (0, 0)},
    )
    assert _usage(await _of(client, boss, sky)) == ((0, 1), {"deep": (0, 1)})


async def test_the_number_is_the_list_it_stands_for(
    client: AsyncClient, boss: dict,
) -> None:
    """The catalog's count of masters and the masters list filtered by the
    direction are one rule."""
    key = await direction("one", "Единое")
    for n, methods in enumerate((["Единое"], ["t254_one — x"], ["Единое, но"])):
        await person(
            client, BAND_MIN + 1 + n, "M", role=UserRole.MASTER,
            profile={"methods": methods},
        )
    listed = await client.get(
        "/api/v1/admin/masters/list", headers=boss["h"],
        params={"direction": "t254_one", "status": "verified"},
    )
    counted = (await _of(client, boss, key))["masters_count"]
    assert counted == listed.json()["total"] == 2


async def test_a_hidden_direction_and_a_private_one_are_counted(
    client: AsyncClient, boss: dict,
) -> None:
    label = {"methods": ["Моё слово"]}
    owner = await person(
        client, BAND_MIN + 1, "Own", role=UserRole.MASTER, profile=label,
    )
    await person(client, BAND_MIN + 2, "Same", role=UserRole.MASTER, profile=label)
    private = await direction("own", "Моё слово", owner=owner)
    hidden = await direction("hid", "Скрытое", is_active=False)
    await practice(owner, "p", datetime.now(UTC), of="hid")
    assert _usage(await _of(client, boss, private)) == ((0, 1), {})
    assert _usage(await _of(client, boss, hidden)) == ((1, 0), {})


async def test_every_answer_of_the_catalog_counts(
    client: AsyncClient, boss: dict,
) -> None:
    """A new direction and a new style start at zero; a PATCH answers with the
    numbers that are."""
    made = await client.post(
        f"{CATALOG}/directions", headers=boss["h"],
        json={"value": "t254_new", "label": "Новое"},
    )
    assert made.status_code == 201, made.text
    assert (_usage(made.json()), made.json()["description"]) == (((0, 0), {}), "")
    key = made.json()["id"]
    style = await client.post(
        f"{CATALOG}/directions/{key}/styles", headers=boss["h"],
        json={"value": "st", "label": "Стиль"},
    )
    assert (style.json()["practices_count"], style.json()["masters_count"]) == (0, 0)
    ira = await person(
        client, BAND_MIN + 1, "Ira", role=UserRole.MASTER,
        profile={"methods": ["Новое — Стиль"]},
    )
    await practice(ira, "p", datetime.now(UTC), of="new", style="st")
    row = await _patch(client, boss, "directions", key, {"display_order": 3})
    assert _usage(row.json()) == ((1, 1), {"st": (1, 1)})
    row = await _patch(client, boss, "styles", style.json()["id"], {"display_order": 3})
    assert (row.json()["practices_count"], row.json()["masters_count"]) == (1, 1)


async def test_the_app_reads_the_description_and_no_counters(
    client: AsyncClient, boss: dict,
) -> None:
    key = await direction("pub", "Открытое", styles={"s": "С"})
    await _patch(client, boss, "directions", key, {"description": "О чём оно"})
    who = await person(client, BAND_MIN + 1, "Lev")
    row = await _of(client, who, key, PUBLIC)
    assert row["description"] == "О чём оно"
    assert not {"practices_count", "masters_count"} & (
        set(row) | set(row["styles"][0])
    )


# -- the description ------------------------------------------------------------------


@pytest.mark.parametrize(
    ("sent", "kept"),
    [("  Текст.  ", "Текст."), ("x" * 500, "x" * 500), ("", ""), ("   ", "")],
)
async def test_the_description_is_kept_trimmed(
    client: AsyncClient, boss: dict, sent: str, kept: str,
) -> None:
    key = await direction("d", "Д")
    await _patch(client, boss, "directions", key, {"description": "before"})
    resp = await _patch(client, boss, "directions", key, {"description": sent})
    assert resp.status_code == 200, resp.text
    assert resp.json()["description"] == kept
    # Not named, not touched; twice the same is the same.
    again = await _patch(client, boss, "directions", key, {"label": "Д2"})
    assert (again.json()["label"], again.json()["description"]) == ("Д2", kept)


@pytest.mark.parametrize("description", ["x" * 501, "a\x00b", None])
async def test_a_description_that_cannot_be_kept_is_422(
    client: AsyncClient, boss: dict, description: str | None,
) -> None:
    key = await direction("d", "Д")
    resp = await _patch(client, boss, "directions", key, {"description": description})
    assert resp.status_code == 422, resp.text


async def test_a_style_has_no_description(client: AsyncClient, boss: dict) -> None:
    key = await direction("d", "Д", styles={"s": "С"})
    style = (await _of(client, boss, key))["styles"][0]
    resp = await _patch(client, boss, "styles", style["id"], {"description": "x"})
    assert resp.status_code == 200 and "description" not in resp.json()


@pytest.mark.parametrize("field", ["label", "display_order", "is_active"])
@pytest.mark.parametrize("what", ["directions", "styles"])
async def test_a_null_is_422_and_writes_nothing(
    client: AsyncClient, boss: dict, what: str, field: str,
) -> None:
    """Every column of the PATCH is NOT NULL: a null went to Postgres and came
    back a 500."""
    key = await direction("d", "Д", styles={"s": "С"})
    before = await _of(client, boss, key)
    target = key if what == "directions" else before["styles"][0]["id"]
    resp = await _patch(client, boss, what, target, {field: None})
    assert resp.status_code == 422, resp.text
    assert await _of(client, boss, key) == before
