"""BE-389: the catalog picks sessions by the psychologist's language.

`GET /api/v1/practices?language=…` (repeated, OR within the facet) keeps the
practices of psychologists who list at least one of the values in
data.profile.languages; the other facets AND with it; `total` counts what
the page shows (practices/listing_service.py). A psychologist with no
languages -- no `profile`, no `languages` key, null, [] -- never matches.
"No MasterProfile at all" is not a state of the catalog: practices.master_id
references master_profiles(user_id), so it is not built here. The values
are compared as stored (one dictionary of the frontend writes them), and
their shape is the psychologist's: each 1..200 chars, at most ten -- else
a 422 (practices/router.py).

Isolation: the suite shares one base, so every language here carries this
run's tag (a value nobody else stores) and every practice stands in a
window of time of its own, which the asks without `language` pass as
date_from / date_to.

Band 82000-82039 (plan, rule 6: the first half of BE-389 + BE-397's).
"""

from collections.abc import AsyncGenerator
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_session_factory
from app.modules.masters.models import MasterProfile
from app.modules.masters.schemas import MasterLanguagesUpdate
from app.modules.practices.models import Practice, PracticeStatus
from app.modules.practices.router import LANGUAGES_MAX
from app.modules.users.models import User, UserRole
from tests.helpers import auth_headers, full_cleanup_range, login_user

_TID_MIN = 82000
_TID_MAX = 82039

PRACTICES = "/api/v1/practices"

TAG = uuid4().hex[:8]
EN = f"English {TAG}"
UK = f"Українська {TAG}"
PL = f"Polski {TAG}"
NOBODY = f"Klingon {TAG}"

# The window of this run's practices: far ahead, nobody else's.
START = datetime.now(UTC).replace(microsecond=0) + timedelta(days=400)
WINDOW = {
    "date_from": (START - timedelta(hours=1)).isoformat(),
    "date_to": (START + timedelta(days=2)).isoformat(),
}


@pytest.fixture(autouse=True)
async def _cleanup(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    await full_cleanup_range(db_session, _TID_MIN, _TID_MAX, delete_users=True)
    await db_session.commit()
    yield
    await full_cleanup_range(db_session, _TID_MIN, _TID_MAX, delete_users=True)
    await db_session.commit()


_ABSENT = object()


async def _psychologist(
    client: AsyncClient,
    n: int,
    *,
    profile: object = _ABSENT,
    languages: object = _ABSENT,
) -> UUID:
    """A master whose MasterProfile.data is built as asked: `profile={}` --
    data without `profile`; `languages` -- the key's value, left out when
    not given."""
    auth = await login_user(client, telegram_id=_TID_MIN + n, first_name=f"M{n}")
    uid = UUID(auth["user"]["id"])
    async with get_session_factory()() as s:
        (await s.get(User, uid)).role = UserRole.MASTER.value
        data: dict = {"account": {"status": "verified"}}
        if profile is _ABSENT:
            data["profile"] = {"bio": "m"}
            if languages is not _ABSENT:
                data["profile"]["languages"] = languages
        s.add(MasterProfile(user_id=uid, data=data))
        await s.commit()
    return uid


async def _practice(
    master: UUID, *, hours: int = 0, direction: str | None = None
) -> UUID:
    async with get_session_factory()() as s:
        practice = Practice(
            master_id=master,
            practice_type="live",
            status=PracticeStatus.SCHEDULED.value,
            title="T",
            scheduled_at=START + timedelta(hours=hours),
            duration_minutes=60,
            timezone="UTC",
            is_free=True,
            price_cents=0,
            audience_kind="public",
            data={"taxonomy": {"direction": direction}} if direction else {},
        )
        s.add(practice)
        await s.commit()
        return practice.id


async def _viewer(client: AsyncClient) -> dict:
    auth = await login_user(client, telegram_id=_TID_MIN + 39, first_name="V")
    return auth_headers(auth["session_token"])


async def _ask(client: AsyncClient, headers: dict, **params) -> tuple[list[UUID], int]:
    resp = await client.get(PRACTICES, params={"limit": 100, **params}, headers=headers)
    assert resp.status_code == 200, resp.text
    body = resp.json()
    return [UUID(p["id"]) for p in body["items"]], body["total"]


@pytest.fixture
async def world(client: AsyncClient) -> dict:
    """Psychologists of every shape of `languages`, a practice each (two for
    the English one), and a viewer."""
    en = await _psychologist(client, 1, languages=[EN])
    uk = await _psychologist(client, 2, languages=[UK])
    both = await _psychologist(client, 3, languages=[EN, PL])
    empty = await _psychologist(client, 4, languages=[])
    no_key = await _psychologist(client, 5)
    null = await _psychologist(client, 6, languages=None)
    no_profile_key = await _psychologist(client, 7, profile={})
    other_case = await _psychologist(client, 9, languages=[EN.lower(), f" {EN}"])
    practices = {
        "en": [await _practice(en), await _practice(en, hours=2)],
        "uk": [await _practice(uk, hours=4)],
        "both": [await _practice(both, hours=6)],
        "nobody": [
            await _practice(master, hours=8 + i)
            for i, master in enumerate(
                (empty, no_key, null, no_profile_key, other_case)
            )
        ],
    }
    return {
        "en": en,
        "uk": uk,
        "both": both,
        "p": practices,
        "h": await _viewer(client),
    }


# -- the filter -----------------------------------------------------------------


async def test_without_the_parameter_nothing_is_filtered(
    client: AsyncClient,
    world: dict,
) -> None:
    """No `language`: the catalog as before -- every practice of the window,
    the psychologists without languages too. Pair for every test below:
    what they leave out is there without the filter."""
    ids, total = await _ask(client, world["h"], **WINDOW)
    every = {p for group in world["p"].values() for p in group}
    assert set(ids) == every
    assert total == len(every) == 9


async def test_one_language_keeps_the_practices_of_its_psychologists(
    client: AsyncClient,
    world: dict,
) -> None:
    ids, total = await _ask(client, world["h"], language=[UK])
    assert ids == world["p"]["uk"]
    assert total == 1

    ids, total = await _ask(client, world["h"], language=[EN])
    assert set(ids) == {*world["p"]["en"], *world["p"]["both"]}
    assert total == 3


async def test_several_languages_are_or_within_the_facet(
    client: AsyncClient,
    world: dict,
) -> None:
    ids, total = await _ask(client, world["h"], language=[UK, PL])
    assert set(ids) == {*world["p"]["uk"], *world["p"]["both"]}
    assert total == 2


async def test_a_repeat_and_two_matching_languages_give_a_practice_once(
    client: AsyncClient,
    world: dict,
) -> None:
    """The same value twice, and a psychologist with two of the values asked:
    each of his practices once, the count the same."""
    ids, total = await _ask(client, world["h"], language=[EN, EN, PL])
    assert sorted(ids) == sorted({*world["p"]["en"], *world["p"]["both"]})
    assert len(ids) == len(set(ids)) == total == 3


async def test_a_language_nobody_has_is_an_empty_page_not_an_error(
    client: AsyncClient,
    world: dict,
) -> None:
    ids, total = await _ask(client, world["h"], language=[NOBODY])
    assert (ids, total) == ([], 0)


async def test_a_psychologist_without_languages_never_matches(
    client: AsyncClient,
    world: dict,
) -> None:
    """[], no key, null, no `profile`: none of their practices for any
    language asked. Pair: they are in the window
    (test_without_the_parameter_nothing_is_filtered)."""
    ids, _total = await _ask(client, world["h"], language=[EN, UK, PL, NOBODY])
    assert not set(ids) & set(world["p"]["nobody"])
    assert set(ids) == {*world["p"]["en"], *world["p"]["uk"], *world["p"]["both"]}


async def test_the_comparison_is_exact(client: AsyncClient, world: dict) -> None:
    """Another case, a leading space: another value. The psychologist who
    stores `english …` and ` English …` is not found by `English …` --
    and is found by his own value."""
    ids, _total = await _ask(client, world["h"], language=[EN])
    assert not set(ids) & set(world["p"]["nobody"])
    ids, total = await _ask(client, world["h"], language=[EN.lower()])
    assert (ids, total) == ([world["p"]["nobody"][4]], 1)


async def test_the_language_ands_with_another_facet(
    client: AsyncClient,
    world: dict,
) -> None:
    """direction and language: only what both keep, and the count is the
    page's. The English psychologist's yoga practice is in; his practice
    without a direction and the Ukrainian's yoga one are out."""
    yoga = f"yoga-{TAG}"
    en_yoga = await _practice(world["en"], hours=20, direction=yoga)
    uk_yoga = await _practice(world["uk"], hours=21, direction=yoga)
    ids, total = await _ask(client, world["h"], language=[EN], direction=[yoga])
    assert (ids, total) == ([en_yoga], 1)
    # Pair: each facet alone keeps more.
    ids, _ = await _ask(client, world["h"], direction=[yoga])
    assert set(ids) == {en_yoga, uk_yoga}
    ids, _ = await _ask(client, world["h"], language=[EN])
    assert en_yoga in ids and world["p"]["en"][0] in ids


async def test_the_language_ands_with_the_master(
    client: AsyncClient, world: dict
) -> None:
    ids, total = await _ask(
        client,
        world["h"],
        language=[UK],
        master_id=str(world["en"]),
    )
    assert (ids, total) == ([], 0)
    ids, total = await _ask(
        client,
        world["h"],
        language=[EN],
        master_id=str(world["en"]),
    )
    assert set(ids) == set(world["p"]["en"]) and total == 2


async def test_the_total_is_the_filters_not_the_pages(
    client: AsyncClient,
    world: dict,
) -> None:
    resp = await client.get(
        PRACTICES,
        params={"language": [EN], "limit": 1, "sort_by": "scheduled_at"},
        headers=world["h"],
    )
    assert resp.status_code == 200, resp.text
    assert len(resp.json()["items"]) == 1
    assert resp.json()["total"] == 3


# -- the shape of the parameter -------------------------------------------------


@pytest.mark.parametrize(
    "values",
    [
        pytest.param([""], id="empty-string"),
        pytest.param(["x" * 201], id="201-chars"),
        pytest.param([f"L{i}" for i in range(LANGUAGES_MAX + 1)], id="eleven-values"),
    ],
)
async def test_a_value_out_of_the_psychologists_shape_is_refused(
    client: AsyncClient,
    world: dict,
    values: list[str],
) -> None:
    resp = await client.get(PRACTICES, params={"language": values}, headers=world["h"])
    assert resp.status_code == 422, resp.text
    assert "language" in resp.text


async def test_the_edges_of_the_shape_are_taken(
    client: AsyncClient, world: dict
) -> None:
    """200 chars, ten values: a query like any other (nobody has them)."""
    for values in (["x" * 200], [f"L{i} {TAG}" for i in range(LANGUAGES_MAX)]):
        ids, total = await _ask(client, world["h"], language=values)
        assert (ids, total) == ([], 0)


def test_the_shape_is_the_psychologists_own() -> None:
    """The bound of the parameter is the bound of what a psychologist stores
    (masters/schemas.py MasterLanguagesUpdate): a list longer than he may
    keep can match nothing more. Pair: the bound is a real one."""
    stored = MasterLanguagesUpdate.model_fields["languages"].metadata
    bound = next(m.max_length for m in stored if hasattr(m, "max_length"))
    assert bound == LANGUAGES_MAX
    assert LANGUAGES_MAX == 10
