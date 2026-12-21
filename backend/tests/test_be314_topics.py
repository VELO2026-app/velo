# =============================================================================
# VELO -- Tests: the list of topics and a master's topics (BE-314)
# =============================================================================
#
# telegram_id band: 82080-82119 (plan rule 6; BE-314 gate: four files of the
# delivery share 82080-82199).
#
# THE LIST: the admin adds, renames, reorders, hides and shows again; no
# delete. The app reads the shown ones in the admin's order.
#
# A MASTER'S TOPICS: ids of the list in data.profile.topic_ids, written by
# three writers through ONE rule (topics/service.py resolve_topic_ids) --
# the application, the master's PATCH /me/topics, the admin's PATCH of the
# profile. Each writer is tested on its own (§0: a mutation per writer).
# =============================================================================
from collections.abc import AsyncGenerator
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.audit import AuditLog
from app.modules.users.models import User, UserRole
from tests.be314_world import (
    ADMIN_TOPICS_URL,
    APPLY_URL,
    ME_URL,
    TOPIC_PREFIX,
    TOPICS_URL,
    admin,
    admin_detail_url,
    admin_profile_url,
    apply_body,
    clean_topics,
    hide,
    master,
    person,
    public_url,
    stored_profile,
    topic,
)
from tests.helpers import InstanceValues, full_cleanup_range

_TID_MIN = 82080
_TID_MAX = 82119

ADMIN_TID = 82080
TOPICS_ME_URL = "/api/v1/masters/me/topics"


async def _clean(db_session: AsyncSession) -> None:
    await full_cleanup_range(db_session, _TID_MIN, _TID_MAX, delete_users=True)
    await clean_topics(db_session)


@pytest.fixture(autouse=True)
async def _cleanup(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    await _clean(db_session)
    yield
    await _clean(db_session)


@pytest.fixture
async def boss(client: AsyncClient, db_session: AsyncSession) -> dict:
    return await admin(client, db_session, ADMIN_TID)


def _mine(topics: list[dict]) -> list[dict]:
    return [t for t in topics if t["label"].startswith(TOPIC_PREFIX)]


# ---------------------------------------------------------------------------
# The list
# ---------------------------------------------------------------------------


async def test_a_new_topic_is_shown_to_the_app_and_listed_for_the_admin(
    client: AsyncClient,
    boss: dict,
) -> None:
    """Pair: the same topic in both lists, id and label only for the app."""
    topic_id = await topic(client, boss["h"], "Тревога")
    user = await person(client, 82081)

    shown = _mine((await client.get(TOPICS_URL, headers=user["h"])).json()["topics"])
    assert [t["id"] for t in shown] == [topic_id]
    assert set(shown[0]) == {"id", "label"}

    listed = _mine(
        (await client.get(ADMIN_TOPICS_URL, headers=boss["h"])).json()["topics"]
    )
    assert listed[0]["id"] == topic_id
    assert listed[0]["is_active"] is True and listed[0]["display_order"] == 0


async def test_only_an_admin_keeps_the_list(client: AsyncClient, boss: dict) -> None:
    user = await person(client, 82081)
    body = {"label": f"{TOPIC_PREFIX}x"}
    assert (
        await client.post(ADMIN_TOPICS_URL, headers=user["h"], json=body)
    ).status_code == 403
    assert (await client.get(ADMIN_TOPICS_URL, headers=user["h"])).status_code == 403
    assert (await client.get(TOPICS_URL)).status_code == 401


async def test_the_label_is_cut_and_bounded(client: AsyncClient, boss: dict) -> None:
    """Cut at its edges; nothing left or over 100 after the cut -> 422;
    exactly 100 is fine."""
    resp = await client.post(
        ADMIN_TOPICS_URL,
        headers=boss["h"],
        json={"label": f"  {TOPIC_PREFIX}Выгорание  "},
    )
    assert resp.status_code == 201
    assert resp.json()["label"] == f"{TOPIC_PREFIX}Выгорание"
    for label in ("", "   ", TOPIC_PREFIX + "x" * (101 - len(TOPIC_PREFIX))):
        bad = await client.post(
            ADMIN_TOPICS_URL, headers=boss["h"], json={"label": label}
        )
        assert bad.status_code == 422, label
    exact = TOPIC_PREFIX + "y" * (100 - len(TOPIC_PREFIX))
    assert (
        await client.post(ADMIN_TOPICS_URL, headers=boss["h"], json={"label": exact})
    ).status_code == 201


async def test_a_label_taken_in_any_case_is_409_hidden_ones_too(
    client: AsyncClient,
    boss: dict,
) -> None:
    """A twin by case, a twin of a hidden topic, a rename into a twin --
    each 409 topic_label_taken; the list is unchanged."""
    label = f"{TOPIC_PREFIX}Отношения {uuid4().hex[:6]}"
    first = await client.post(
        ADMIN_TOPICS_URL, headers=boss["h"], json={"label": label}
    )
    assert first.status_code == 201
    twin = await client.post(
        ADMIN_TOPICS_URL,
        headers=boss["h"],
        json={"label": label.upper()},
    )
    assert twin.status_code == 409
    assert twin.json()["error"] == "topic_label_taken"

    await hide(client, boss["h"], first.json()["id"])
    again = await client.post(
        ADMIN_TOPICS_URL, headers=boss["h"], json={"label": label.lower()}
    )
    assert again.status_code == 409

    other = await topic(client, boss["h"], "Другая")
    rename = await client.patch(
        f"{ADMIN_TOPICS_URL}/{other}",
        headers=boss["h"],
        json={"label": label},
    )
    assert rename.status_code == 409
    listed = _mine(
        (await client.get(ADMIN_TOPICS_URL, headers=boss["h"])).json()["topics"]
    )
    assert len(listed) == 2


async def test_the_order_is_the_admins_then_the_label(
    client: AsyncClient,
    boss: dict,
) -> None:
    """Equal display_order falls back to the label; the order bounds are
    0..10000."""
    late = await topic(client, boss["h"], "Б", order=5)
    b = await topic(client, boss["h"], "Б", order=1)
    a = await topic(client, boss["h"], "А", order=1)
    user = await person(client, 82081)
    shown = _mine((await client.get(TOPICS_URL, headers=user["h"])).json()["topics"])
    assert [t["id"] for t in shown] == [a, b, late]
    for order in (-1, 10_001):
        bad = await client.post(
            ADMIN_TOPICS_URL,
            headers=boss["h"],
            json={"label": f"{TOPIC_PREFIX}o{order}", "display_order": order},
        )
        assert bad.status_code == 422


async def test_hiding_leaves_the_app_and_showing_brings_back(
    client: AsyncClient,
    boss: dict,
) -> None:
    topic_id = await topic(client, boss["h"], "Скрываемая")
    user = await person(client, 82081)
    await hide(client, boss["h"], topic_id)
    assert (
        _mine((await client.get(TOPICS_URL, headers=user["h"])).json()["topics"]) == []
    )
    listed = _mine(
        (await client.get(ADMIN_TOPICS_URL, headers=boss["h"])).json()["topics"]
    )
    assert listed[0]["is_active"] is False
    await hide(client, boss["h"], topic_id, hidden=False)
    shown = _mine((await client.get(TOPICS_URL, headers=user["h"])).json()["topics"])
    assert [t["id"] for t in shown] == [topic_id]


async def test_a_change_names_values_and_never_nulls(
    client: AsyncClient,
    boss: dict,
    db_session: AsyncSession,
) -> None:
    """An unknown id -> 404; null or an unknown name -> 422; a change is
    audited with what it changed, and a change of nothing is not."""
    topic_id = await topic(client, boss["h"], "Правка")
    assert (
        await client.patch(
            f"{ADMIN_TOPICS_URL}/{uuid4()}",
            headers=boss["h"],
            json={"is_active": False},
        )
    ).status_code == 404
    for body in (
        {"label": None},
        {"display_order": None},
        {"is_active": None},
        {"value": "x"},
    ):
        resp = await client.patch(
            f"{ADMIN_TOPICS_URL}/{topic_id}", headers=boss["h"], json=body
        )
        assert resp.status_code == 422, body
    ok = await client.patch(
        f"{ADMIN_TOPICS_URL}/{topic_id}",
        headers=boss["h"],
        json={"display_order": 7},
    )
    assert ok.status_code == 200 and ok.json()["display_order"] == 7
    same = await client.patch(
        f"{ADMIN_TOPICS_URL}/{topic_id}",
        headers=boss["h"],
        json={"display_order": 7},
    )
    assert same.status_code == 200
    events = (
        await db_session.execute(
            select(AuditLog.event, AuditLog.data).where(
                AuditLog.target_id == UUID(topic_id)
            )
        )
    ).all()
    assert sorted(e for e, _ in events) == ["topic_created", "topic_updated"]
    updated = next(d for e, d in events if e == "topic_updated")
    assert updated == {"display_order": {"from": 0, "to": 7}}


# ---------------------------------------------------------------------------
# Writer 1: the application
# ---------------------------------------------------------------------------


async def test_the_application_needs_a_shown_topic_where_the_setting_is_on(
    client: AsyncClient,
    boss: dict,
    db_session: AsyncSession,
    instance_values: InstanceValues,
) -> None:
    """M1. On: no topic -> 422 topics_required, a hidden or unknown one ->
    422 topic_unavailable naming it, nothing written. Pair: a shown one
    passes and is stored by id."""
    await instance_values(master_topics_enabled=True)
    shown = await topic(client, boss["h"], "Анкета")
    hidden = await topic(client, boss["h"], "АнкетаСкрыта")
    await hide(client, boss["h"], hidden)
    user = await person(client, 82082)

    empty = await client.post(APPLY_URL, headers=user["h"], json=apply_body())
    assert empty.status_code == 422
    assert empty.json()["error"] == "topics_required"
    for bad in (hidden, str(uuid4())):
        resp = await client.post(
            APPLY_URL,
            headers=user["h"],
            json=apply_body(experience_topic_ids=[shown, bad]),
        )
        assert resp.status_code == 422
        assert resp.json()["error"] == "topic_unavailable"
        assert resp.json()["topic_ids"] == [bad]

    ok = await client.post(
        APPLY_URL,
        headers=user["h"],
        json=apply_body(experience_topic_ids=[shown, shown]),
    )
    assert ok.status_code == 201, ok.text
    assert (await stored_profile(db_session, user["id"]))["topic_ids"] == [shown]


async def test_the_application_takes_no_topic_where_the_setting_is_off(
    client: AsyncClient,
    db_session: AsyncSession,
    instance_values: InstanceValues,
) -> None:
    await instance_values(master_topics_enabled=False)
    user = await person(client, 82082)
    resp = await client.post(APPLY_URL, headers=user["h"], json=apply_body())
    assert resp.status_code == 201, resp.text
    assert (await stored_profile(db_session, user["id"]))["topic_ids"] == []


async def test_a_reapplication_obeys_the_same_rule(
    client: AsyncClient,
    boss: dict,
    db_session: AsyncSession,
    instance_values: InstanceValues,
) -> None:
    """The rule stands before the application's paths part: a rejected
    applicant reapplying without a topic is refused like a first one."""
    user = await person(client, 82083)
    assert (
        await client.post(APPLY_URL, headers=user["h"], json=apply_body())
    ).status_code == 201
    reject = await client.post(
        f"/api/v1/admin/masters/{user['id']}/reject",
        headers=boss["h"],
        json={"reason": "нет"},
    )
    assert reject.status_code == 200, reject.text

    await instance_values(master_topics_enabled=True)
    again = await client.post(APPLY_URL, headers=user["h"], json=apply_body())
    assert again.status_code == 422
    assert again.json()["error"] == "topics_required"
    shown = await topic(client, boss["h"], "Повтор")
    ok = await client.post(
        APPLY_URL,
        headers=user["h"],
        json=apply_body(experience_topic_ids=[shown]),
    )
    assert ok.status_code == 201, ok.text
    assert (await stored_profile(db_session, user["id"]))["topic_ids"] == [shown]


async def test_ids_are_ids_and_a_save_names_at_most_100(
    client: AsyncClient,
) -> None:
    user = await person(client, 82082)
    for ids in (["not-a-uuid"], [str(uuid4()) for _ in range(101)]):
        resp = await client.post(
            APPLY_URL,
            headers=user["h"],
            json=apply_body(experience_topic_ids=ids),
        )
        assert resp.status_code == 422


# ---------------------------------------------------------------------------
# Writer 2: the master himself
# ---------------------------------------------------------------------------


async def test_the_master_sets_his_shown_topics(
    client: AsyncClient,
    boss: dict,
    db_session: AsyncSession,
    instance_values: InstanceValues,
) -> None:
    """Repeated ids count once; the answer names the shown ones in the
    list's order."""
    await instance_values(master_topics_enabled=True)
    b = await topic(client, boss["h"], "Б", order=2)
    a = await topic(client, boss["h"], "А", order=1)
    me = await master(client, db_session, 82084)
    resp = await client.patch(
        TOPICS_ME_URL, headers=me["h"], json={"topic_ids": [b, a, b]}
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["topic_ids"] == [a, b]
    assert (await stored_profile(db_session, me["id"]))["topic_ids"] == [b, a]
    assert (await client.get(ME_URL, headers=me["h"])).json()["topic_ids"] == [a, b]


async def test_the_master_cannot_take_a_hidden_topic(
    client: AsyncClient,
    boss: dict,
    db_session: AsyncSession,
) -> None:
    """M2: a hidden or unknown id -> 422 topic_unavailable, nothing
    written."""
    shown = await topic(client, boss["h"], "Видна")
    hidden = await topic(client, boss["h"], "Скрыта")
    await hide(client, boss["h"], hidden)
    me = await master(client, db_session, 82085, topic_ids=[shown])
    for bad in (hidden, str(uuid4())):
        resp = await client.patch(
            TOPICS_ME_URL, headers=me["h"], json={"topic_ids": [bad]}
        )
        assert resp.status_code == 422
        assert resp.json()["error"] == "topic_unavailable"
        assert resp.json()["topic_ids"] == [bad]
    assert (await stored_profile(db_session, me["id"]))["topic_ids"] == [shown]


async def test_the_last_shown_topic_stays_where_the_setting_is_on(
    client: AsyncClient,
    boss: dict,
    db_session: AsyncSession,
    instance_values: InstanceValues,
) -> None:
    """On: [] -> 422 topics_required, even with hidden ones held -- they are
    no topic anybody sees. Off: [] is taken, the hidden ones stay."""
    shown = await topic(client, boss["h"], "Последняя")
    hidden = await topic(client, boss["h"], "Скрытая")
    me = await master(client, db_session, 82086, topic_ids=[shown, hidden])
    await hide(client, boss["h"], hidden)

    await instance_values(master_topics_enabled=True)
    refused = await client.patch(TOPICS_ME_URL, headers=me["h"], json={"topic_ids": []})
    assert refused.status_code == 422
    assert refused.json()["error"] == "topics_required"

    await instance_values(master_topics_enabled=False)
    ok = await client.patch(TOPICS_ME_URL, headers=me["h"], json={"topic_ids": []})
    assert ok.status_code == 200
    assert ok.json()["topic_ids"] == []
    assert (await stored_profile(db_session, me["id"]))["topic_ids"] == [hidden]


async def test_a_hidden_topic_stays_with_the_master_and_comes_back(
    client: AsyncClient,
    boss: dict,
    db_session: AsyncSession,
) -> None:
    """The master holds A and B; B is hidden; he saves [C] -- he never saw
    B to keep it. B stays held, out of his answer and the public profile;
    shown again, it is in both."""
    a = await topic(client, boss["h"], "А", order=1)
    b = await topic(client, boss["h"], "Б", order=2)
    c = await topic(client, boss["h"], "В", order=3)
    me = await master(client, db_session, 82087, topic_ids=[a, b])
    await hide(client, boss["h"], b)

    resp = await client.patch(TOPICS_ME_URL, headers=me["h"], json={"topic_ids": [c]})
    assert resp.status_code == 200, resp.text
    assert resp.json()["topic_ids"] == [c]
    assert (await stored_profile(db_session, me["id"]))["topic_ids"] == [c, b]
    detail = (await client.get(admin_detail_url(me["id"]), headers=boss["h"])).json()
    assert detail["topic_ids"] == [c, b]

    viewer = await person(client, 82088)
    public = (await client.get(public_url(me["id"]), headers=viewer["h"])).json()
    assert [t["id"] for t in public["topics"]] == [c]

    await hide(client, boss["h"], b, hidden=False)
    public = (await client.get(public_url(me["id"]), headers=viewer["h"])).json()
    assert [t["id"] for t in public["topics"]] == [b, c]
    assert (await client.get(ME_URL, headers=me["h"])).json()["topic_ids"] == [b, c]


# ---------------------------------------------------------------------------
# Writer 3: the admin
# ---------------------------------------------------------------------------


async def test_the_admin_sets_a_masters_topics_by_the_same_rule(
    client: AsyncClient,
    boss: dict,
    db_session: AsyncSession,
    instance_values: InstanceValues,
) -> None:
    """M8: a hidden id -> 422, nothing written; on, [] -> 422. Pair: a shown
    one is written, the hidden held stays, a PATCH without topic_ids leaves
    them as they are."""
    shown = await topic(client, boss["h"], "Админ")
    held = await topic(client, boss["h"], "Держится")
    hidden = await topic(client, boss["h"], "Закрыта")
    me = await master(client, db_session, 82089, topic_ids=[held])
    await hide(client, boss["h"], held)
    await hide(client, boss["h"], hidden)
    url = admin_profile_url(me["id"])

    bad = await client.patch(url, headers=boss["h"], json={"topic_ids": [hidden]})
    assert bad.status_code == 422
    assert bad.json()["error"] == "topic_unavailable"
    await instance_values(master_topics_enabled=True)
    empty = await client.patch(url, headers=boss["h"], json={"topic_ids": []})
    assert empty.status_code == 422
    assert (await stored_profile(db_session, me["id"]))["topic_ids"] == [held]

    ok = await client.patch(url, headers=boss["h"], json={"topic_ids": [shown]})
    assert ok.status_code == 200, ok.text
    assert (await stored_profile(db_session, me["id"]))["topic_ids"] == [shown, held]
    other = await client.patch(
        url, headers=boss["h"], json={"display_name": "Новое имя"}
    )
    assert other.status_code == 200
    assert (await stored_profile(db_session, me["id"]))["topic_ids"] == [shown, held]


# ---------------------------------------------------------------------------
# The public profile
# ---------------------------------------------------------------------------


async def test_the_public_profile_names_only_shown_topics_in_order(
    client: AsyncClient,
    boss: dict,
    db_session: AsyncSession,
) -> None:
    """M3: {id, label}, shown only, the list's order; a master with none ->
    []."""
    b = await topic(client, boss["h"], "Б", order=2)
    a = await topic(client, boss["h"], "А", order=1)
    hidden = await topic(client, boss["h"], "Скрыта", order=0)
    await hide(client, boss["h"], hidden)
    me = await master(client, db_session, 82090, topic_ids=[hidden, b, a])
    bare = await master(client, db_session, 82091)
    viewer = await person(client, 82092)

    public = (await client.get(public_url(me["id"]), headers=viewer["h"])).json()
    assert [t["id"] for t in public["topics"]] == [a, b]
    assert all(set(t) == {"id", "label"} for t in public["topics"])
    assert public["topics"][0]["label"].startswith(f"{TOPIC_PREFIX}А")
    none = (await client.get(public_url(bare["id"]), headers=viewer["h"])).json()
    assert none["topics"] == []


async def test_a_rename_reaches_the_master_by_id(
    client: AsyncClient,
    boss: dict,
    db_session: AsyncSession,
) -> None:
    """Held by id, not by label: the admin renames, the profile names the
    new label."""
    topic_id = await topic(client, boss["h"], "Старое")
    me = await master(client, db_session, 82093, topic_ids=[topic_id])
    new = f"{TOPIC_PREFIX}Новое {uuid4().hex[:6]}"
    await client.patch(
        f"{ADMIN_TOPICS_URL}/{topic_id}", headers=boss["h"], json={"label": new}
    )
    viewer = await person(client, 82094)
    public = (await client.get(public_url(me["id"]), headers=viewer["h"])).json()
    assert public["topics"] == [{"id": topic_id, "label": new}]


async def test_an_unverified_profile_stays_404(
    client: AsyncClient,
    db_session: AsyncSession,
) -> None:
    """As before BE-314: a pending applicant's profile is not public."""
    user = await person(client, 82095)
    assert (
        await client.post(APPLY_URL, headers=user["h"], json=apply_body())
    ).status_code == 201
    viewer = await person(client, 82096)
    assert (
        await client.get(public_url(user["id"]), headers=viewer["h"])
    ).status_code == 404
    db_user = await db_session.get(User, UUID(user["id"]))
    assert db_user.role == UserRole.USER.value
