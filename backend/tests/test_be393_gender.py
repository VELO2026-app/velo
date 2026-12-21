# =============================================================================
# VELO -- Tests: a master's gender (BE-393, owner's ruling 78)
# =============================================================================
#
# telegram_id band: 82120-82149 (plan rule 6; BE-314 gate: four files of the
# delivery share 82080-82199).
#
# data.profile.gender is female or male. master_gender_enabled (start false)
# makes it required in the application and SHOWN to others -- in the public
# profile (here) and in the catalog's filter (test_be314_catalog_facets.py).
# Off, others see null whatever is stored; the master and the admin always
# see what is stored. Three writers, each on its own: the application, the
# master's PATCH /me/gender, the admin's PATCH of the profile.
# =============================================================================
from collections.abc import AsyncGenerator

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from tests.be314_world import (
    APPLY_URL,
    ME_URL,
    admin,
    admin_detail_url,
    admin_profile_url,
    apply_body,
    master,
    person,
    public_url,
    stored_profile,
)
from tests.helpers import InstanceValues, full_cleanup_range

_TID_MIN = 82120
_TID_MAX = 82149

ADMIN_TID = 82120
GENDER_ME_URL = "/api/v1/masters/me/gender"


@pytest.fixture(autouse=True)
async def _cleanup(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    await full_cleanup_range(db_session, _TID_MIN, _TID_MAX, delete_users=True)
    await db_session.commit()
    yield
    await full_cleanup_range(db_session, _TID_MIN, _TID_MAX, delete_users=True)
    await db_session.commit()


# ---------------------------------------------------------------------------
# Writer 1: the application
# ---------------------------------------------------------------------------


async def test_the_application_needs_a_gender_where_the_setting_is_on(
    client: AsyncClient,
    db_session: AsyncSession,
    instance_values: InstanceValues,
) -> None:
    """On: no gender -> 422 gender_required, nothing written. Pair: with
    one it passes and is stored."""
    await instance_values(master_gender_enabled=True)
    user = await person(client, 82121)
    missing = await client.post(APPLY_URL, headers=user["h"], json=apply_body())
    assert missing.status_code == 422
    assert missing.json()["error"] == "gender_required"
    ok = await client.post(
        APPLY_URL,
        headers=user["h"],
        json=apply_body(profile_gender="female"),
    )
    assert ok.status_code == 201, ok.text
    assert (await stored_profile(db_session, user["id"]))["gender"] == "female"


async def test_the_application_takes_no_gender_where_the_setting_is_off(
    client: AsyncClient,
    db_session: AsyncSession,
    instance_values: InstanceValues,
) -> None:
    await instance_values(master_gender_enabled=False)
    user = await person(client, 82122)
    ok = await client.post(APPLY_URL, headers=user["h"], json=apply_body())
    assert ok.status_code == 201, ok.text
    assert (await stored_profile(db_session, user["id"]))["gender"] is None


async def test_a_gender_is_one_of_two(client: AsyncClient) -> None:
    user = await person(client, 82123)
    resp = await client.post(
        APPLY_URL,
        headers=user["h"],
        json=apply_body(profile_gender="other"),
    )
    assert resp.status_code == 422


# ---------------------------------------------------------------------------
# Writer 2: the master himself
# ---------------------------------------------------------------------------


async def test_the_master_changes_his_gender_and_cannot_clear_it(
    client: AsyncClient,
    db_session: AsyncSession,
) -> None:
    """female -> male -> female, each in the answer; null or another value
    -> 422 and the stored one stays."""
    me = await master(client, db_session, 82124, gender="female")
    for value in ("male", "female"):
        resp = await client.patch(
            GENDER_ME_URL, headers=me["h"], json={"gender": value}
        )
        assert resp.status_code == 200, resp.text
        assert resp.json()["gender"] == value
    for body in ({"gender": None}, {"gender": "x"}, {}):
        assert (
            await client.patch(GENDER_ME_URL, headers=me["h"], json=body)
        ).status_code == 422
    assert (await stored_profile(db_session, me["id"]))["gender"] == "female"


async def test_the_master_sees_his_gender_whatever_the_setting(
    client: AsyncClient,
    db_session: AsyncSession,
    instance_values: InstanceValues,
) -> None:
    await instance_values(master_gender_enabled=False)
    me = await master(client, db_session, 82125, gender="male")
    assert (await client.get(ME_URL, headers=me["h"])).json()["gender"] == "male"
    bare = await master(client, db_session, 82126)
    assert (await client.get(ME_URL, headers=bare["h"])).json()["gender"] is None


# ---------------------------------------------------------------------------
# Writer 3: the admin
# ---------------------------------------------------------------------------


async def test_the_admin_fills_and_changes_a_masters_gender(
    client: AsyncClient,
    db_session: AsyncSession,
) -> None:
    """A master who came before the setting has none; the admin fills it.
    Null or another value -> 422; a PATCH of another field leaves it."""
    boss = await admin(client, db_session, ADMIN_TID)
    me = await master(client, db_session, 82127)
    url = admin_profile_url(me["id"])
    assert (await client.get(admin_detail_url(me["id"]), headers=boss["h"])).json()[
        "gender"
    ] is None
    ok = await client.patch(url, headers=boss["h"], json={"gender": "female"})
    assert ok.status_code == 200, ok.text
    for body in ({"gender": None}, {"gender": "x"}):
        assert (
            await client.patch(url, headers=boss["h"], json=body)
        ).status_code == 422
    assert (
        await client.patch(url, headers=boss["h"], json={"display_name": "Имя"})
    ).status_code == 200
    detail = (await client.get(admin_detail_url(me["id"]), headers=boss["h"])).json()
    assert detail["gender"] == "female"


# ---------------------------------------------------------------------------
# What others see (ruling 78)
# ---------------------------------------------------------------------------


async def test_others_see_the_gender_only_where_the_setting_is_on(
    client: AsyncClient,
    db_session: AsyncSession,
    instance_values: InstanceValues,
) -> None:
    """M5: off -> null though stored; on -> as stored; a master without one
    -> null either way."""
    me = await master(client, db_session, 82128, gender="female")
    bare = await master(client, db_session, 82129)
    viewer = await person(client, 82130)

    await instance_values(master_gender_enabled=False)
    assert (await client.get(public_url(me["id"]), headers=viewer["h"])).json()[
        "gender"
    ] is None

    await instance_values(master_gender_enabled=True)
    assert (await client.get(public_url(me["id"]), headers=viewer["h"])).json()[
        "gender"
    ] == "female"
    assert (await client.get(public_url(bare["id"]), headers=viewer["h"])).json()[
        "gender"
    ] is None


async def test_the_settings_are_the_apps_and_the_admins(
    client: AsyncClient,
    db_session: AsyncSession,
) -> None:
    """Both flags start false, the app reads them, the admin turns them on
    and off -- the next request sees it."""
    boss = await admin(client, db_session, ADMIN_TID)
    user = await person(client, 82131)
    app_settings = (await client.get("/api/v1/settings", headers=user["h"])).json()
    assert app_settings["master_gender_enabled"] is False
    assert app_settings["master_topics_enabled"] is False
    try:
        on = await client.patch(
            "/api/v1/admin/settings",
            headers=boss["h"],
            json={"master_gender_enabled": True, "master_topics_enabled": True},
        )
        assert on.status_code == 200, on.text
        app_settings = (await client.get("/api/v1/settings", headers=user["h"])).json()
        assert app_settings["master_gender_enabled"] is True
        assert app_settings["master_topics_enabled"] is True
        for bad in (None, "true", 1):
            resp = await client.patch(
                "/api/v1/admin/settings",
                headers=boss["h"],
                json={"master_gender_enabled": bad},
            )
            assert resp.status_code == 422, bad
    finally:
        off = await client.patch(
            "/api/v1/admin/settings",
            headers=boss["h"],
            json={"master_gender_enabled": False, "master_topics_enabled": False},
        )
        assert off.status_code == 200, off.text
