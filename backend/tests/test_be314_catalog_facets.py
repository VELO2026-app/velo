# =============================================================================
# VELO -- Tests: the catalog by the master's topics and gender (BE-314, BE-395)
# =============================================================================
#
# telegram_id band: 82150-82179 (plan rule 6; BE-314 gate: four files of the
# delivery share 82080-82199).
#
# GET /api/v1/practices?topic=…&topic=…&gender=… asks about the practice's
# MASTER: topic -- he holds any of the named SHOWN topics; gender -- his
# stored gender, and only where master_gender_enabled shows genders (ruling
# 78: the facet tells no more than the public profile). A master without
# topics or gender is in neither. Within a facet OR, across facets AND;
# `total` counts by the same filters as the page.
#
# Three masters, one practice each:
#   ANNA  -- topics A, female, languages English
#   BORIS -- topics B, male, languages Українська
#   NONE  -- no topics, no gender, no languages
# The topics are this file's own, so the topic facet sees only these
# masters; the gender facet is read against them by id.
# =============================================================================
from collections.abc import AsyncGenerator
from uuid import uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from tests.be314_world import (
    PRACTICES_URL,
    admin,
    clean_topics,
    hide,
    master,
    person,
    published_practice,
    topic,
)
from tests.helpers import InstanceValues, full_cleanup_range

_TID_MIN = 82150
_TID_MAX = 82179


async def _clean(db_session: AsyncSession) -> None:
    await full_cleanup_range(db_session, _TID_MIN, _TID_MAX, delete_users=True)
    await clean_topics(db_session)


@pytest.fixture(autouse=True)
async def _cleanup(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    await _clean(db_session)
    yield
    await _clean(db_session)


@pytest.fixture
async def world(client: AsyncClient, db_session: AsyncSession) -> dict:
    boss = await admin(client, db_session, 82150)
    a = await topic(client, boss["h"], "Тема А")
    b = await topic(client, boss["h"], "Тема Б")
    anna = await master(
        client, db_session, 82151, topic_ids=[a], gender="female", languages=["English"]
    )
    boris = await master(
        client,
        db_session,
        82152,
        topic_ids=[b],
        gender="male",
        languages=["Українська"],
    )
    none = await master(client, db_session, 82153)
    practices = {
        "anna": await published_practice(client, anna["h"], "Анна"),
        "boris": await published_practice(client, boris["h"], "Борис"),
        "none": await published_practice(client, none["h"], "Никто"),
    }
    viewer = await person(client, 82154, "Viewer")
    return {
        "boss": boss,
        "a": a,
        "b": b,
        "practices": practices,
        "viewer": viewer,
        "anna": anna,
        "boris": boris,
        "none": none,
    }


async def _feed(
    client: AsyncClient, world: dict, **params: object
) -> tuple[set[str], int]:
    """The ids of the world's practices on the page, and the page's total."""
    resp = await client.get(
        PRACTICES_URL,
        headers=world["viewer"]["h"],
        params={"limit": 100, **params},
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    mine = {v: k for k, v in world["practices"].items()}
    return {mine[i["id"]] for i in body["items"] if i["id"] in mine}, body["total"]


# ---------------------------------------------------------------------------
# topic
# ---------------------------------------------------------------------------


async def test_one_topic_finds_its_masters_and_the_total_agrees(
    client: AsyncClient,
    world: dict,
) -> None:
    """Only ANNA; NONE (no topics) is not in it; the total is the page."""
    found, total = await _feed(client, world, topic=[world["a"]])
    assert found == {"anna"}
    assert total == 1


async def test_several_topics_are_any_of_them(client: AsyncClient, world: dict) -> None:
    found, total = await _feed(
        client, world, topic=[world["a"], world["b"], world["a"]]
    )
    assert found == {"anna", "boris"}
    assert total == 2


async def test_no_topic_is_no_filter(client: AsyncClient, world: dict) -> None:
    found, _ = await _feed(client, world)
    assert found == {"anna", "boris", "none"}


async def test_a_hidden_topic_finds_nobody_though_held(
    client: AsyncClient,
    world: dict,
) -> None:
    """M4: ANNA still holds A, hidden -- the facet must not find her by it.
    Pair: shown again, it finds her."""
    await hide(client, world["boss"]["h"], world["a"])
    found, total = await _feed(client, world, topic=[world["a"]])
    assert (found, total) == (set(), 0)
    mixed, _ = await _feed(client, world, topic=[world["a"], world["b"]])
    assert mixed == {"boris"}
    await hide(client, world["boss"]["h"], world["a"], hidden=False)
    found, _ = await _feed(client, world, topic=[world["a"]])
    assert found == {"anna"}


async def test_an_unknown_topic_finds_nobody_and_a_bad_one_is_422(
    client: AsyncClient,
    world: dict,
) -> None:
    found, total = await _feed(client, world, topic=[str(uuid4())])
    assert (found, total) == (set(), 0)
    for params in ({"topic": ["nope"]}, {"topic": [str(uuid4()) for _ in range(21)]}):
        resp = await client.get(
            PRACTICES_URL, headers=world["viewer"]["h"], params=params
        )
        assert resp.status_code == 422, params


# ---------------------------------------------------------------------------
# gender
# ---------------------------------------------------------------------------


async def test_gender_finds_its_masters_where_genders_are_shown(
    client: AsyncClient,
    world: dict,
    instance_values: InstanceValues,
) -> None:
    """On: female -> ANNA, male -> BORIS; NONE (no gender) in neither."""
    await instance_values(master_gender_enabled=True)
    found, _ = await _feed(client, world, gender="female")
    assert found == {"anna"}
    found, _ = await _feed(client, world, gender="male")
    assert found == {"boris"}


async def test_gender_finds_nobody_where_genders_are_not_shown(
    client: AsyncClient,
    world: dict,
    instance_values: InstanceValues,
) -> None:
    """Off: the facet would tell what the profile hides -- it finds nobody,
    and is no error."""
    await instance_values(master_gender_enabled=False)
    resp = await client.get(
        PRACTICES_URL,
        headers=world["viewer"]["h"],
        params={"gender": "female"},
    )
    assert resp.status_code == 200
    assert resp.json()["total"] == 0 and resp.json()["items"] == []


async def test_gender_is_one_of_two(client: AsyncClient, world: dict) -> None:
    resp = await client.get(
        PRACTICES_URL,
        headers=world["viewer"]["h"],
        params={"gender": "other"},
    )
    assert resp.status_code == 422


# ---------------------------------------------------------------------------
# Together
# ---------------------------------------------------------------------------


async def test_the_facets_and_together(
    client: AsyncClient,
    world: dict,
    instance_values: InstanceValues,
) -> None:
    """M6: topic B AND female is nobody (BORIS is male, ANNA holds A); topic
    A AND female is ANNA; with master_id the set narrows further. The total
    agrees with the page each time."""
    await instance_values(master_gender_enabled=True)
    found, total = await _feed(client, world, topic=[world["b"]], gender="female")
    assert (found, total) == (set(), 0)
    found, total = await _feed(client, world, topic=[world["a"]], gender="female")
    assert (found, total) == ({"anna"}, 1)
    found, total = await _feed(
        client,
        world,
        topic=[world["a"], world["b"]],
        gender="male",
        master_id=world["anna"]["id"],
    )
    assert (found, total) == (set(), 0)


async def test_the_facets_and_with_language(
    client: AsyncClient, world: dict, instance_values: InstanceValues
) -> None:
    """The facets sit in one list of filters with BE-389's language: topic
    A or B AND Українська is BORIS; AND English is ANNA; adding gender male
    to English is nobody. The total agrees with the page each time."""
    await instance_values(master_gender_enabled=True)
    both = [world["a"], world["b"]]
    found, total = await _feed(client, world, topic=both, language=["Українська"])
    assert (found, total) == ({"boris"}, 1)
    found, total = await _feed(client, world, topic=both, language=["English"])
    assert (found, total) == ({"anna"}, 1)
    found, total = await _feed(
        client, world, topic=both, language=["English"], gender="male"
    )
    assert (found, total) == (set(), 0)
