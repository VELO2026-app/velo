# =============================================================================
# VELO -- Tests: «О себе» the master edits himself (BE-391) and his languages
# in the public profile (BE-341)
# =============================================================================
#
# telegram_id band: 82180-82199 (plan rule 6; BE-314 gate: four files of the
# delivery share 82080-82199).
#
# «О себе» of the master's profile is data.profile.bio: the same field the
# application writes and clients and the admin read. ONE rule for its three
# writers (masters/schemas.py BioText): cut at its edges, at most 2000 after
# the cut, nothing left -> null. The person's own «О себе»
# (users.credentials.bio, PATCH /users/me) is another field and stays.
#
# Languages: the public profile names them as the master stores them, []
# when none.
# =============================================================================
from collections.abc import AsyncGenerator

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from tests.be314_world import (
    APPLY_URL,
    ME_URL,
    admin,
    admin_profile_url,
    apply_body,
    master,
    person,
    public_url,
    stored_profile,
)
from tests.helpers import full_cleanup_range

_TID_MIN = 82180
_TID_MAX = 82199

BIO_ME_URL = "/api/v1/masters/me/bio"
USERS_ME_URL = "/api/v1/users/me"


@pytest.fixture(autouse=True)
async def _cleanup(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    await full_cleanup_range(db_session, _TID_MIN, _TID_MAX, delete_users=True)
    await db_session.commit()
    yield
    await full_cleanup_range(db_session, _TID_MIN, _TID_MAX, delete_users=True)
    await db_session.commit()


# ---------------------------------------------------------------------------
# Writer 2: the master himself (the card)
# ---------------------------------------------------------------------------


async def test_the_master_edits_his_bio_and_another_account_reads_it(
    client: AsyncClient,
    db_session: AsyncSession,
) -> None:
    """M7: the new text is in his profile, in the public profile for
    another account, and the person's own «О себе» is the one he wrote
    there before."""
    me = await master(client, db_session, 82181, bio="Старый текст")
    own = await client.patch(
        USERS_ME_URL, headers=me["h"], json={"bio": "Личное о себе"}
    )
    assert own.status_code == 200, own.text

    resp = await client.patch(BIO_ME_URL, headers=me["h"], json={"bio": "Новый текст"})
    assert resp.status_code == 200, resp.text
    assert resp.json()["bio"] == "Новый текст"
    viewer = await person(client, 82182)
    public = (await client.get(public_url(me["id"]), headers=viewer["h"])).json()
    assert public["bio"] == "Новый текст"
    assert (await client.get(USERS_ME_URL, headers=me["h"])).json()[
        "bio"
    ] == "Личное о себе"


@pytest.mark.parametrize(
    ("sent", "stored"),
    [
        ("  Текст по краям  ", "Текст по краям"),
        ("", None),
        ("   ", None),
        (None, None),
        ("я" * 2000, "я" * 2000),
        ("  " + "я" * 2000 + "  ", "я" * 2000),
    ],
    ids=["edges", "empty", "spaces", "null", "2000", "2000-with-edges"],
)
async def test_the_bio_rule(
    client: AsyncClient,
    db_session: AsyncSession,
    sent: str | None,
    stored: str | None,
) -> None:
    me = await master(client, db_session, 82183, bio="было")
    resp = await client.patch(BIO_ME_URL, headers=me["h"], json={"bio": sent})
    assert resp.status_code == 200, resp.text
    assert (await stored_profile(db_session, me["id"]))["bio"] == stored
    assert (await client.get(ME_URL, headers=me["h"])).json()["bio"] == stored


async def test_2001_is_refused_and_nothing_changes(
    client: AsyncClient,
    db_session: AsyncSession,
) -> None:
    me = await master(client, db_session, 82184, bio="было")
    resp = await client.patch(BIO_ME_URL, headers=me["h"], json={"bio": "я" * 2001})
    assert resp.status_code == 422
    assert (await stored_profile(db_session, me["id"]))["bio"] == "было"


async def test_only_a_master_edits_a_master_bio(client: AsyncClient) -> None:
    user = await person(client, 82185)
    resp = await client.patch(BIO_ME_URL, headers=user["h"], json={"bio": "x"})
    assert resp.status_code == 403


# ---------------------------------------------------------------------------
# Writers 1 and 3: the application and the admin, by the same rule
# ---------------------------------------------------------------------------


async def test_the_application_writes_the_bio_by_the_same_rule(
    client: AsyncClient,
    db_session: AsyncSession,
) -> None:
    user = await person(client, 82186)
    resp = await client.post(
        APPLY_URL,
        headers=user["h"],
        json=apply_body(experience_bio="   "),
    )
    assert resp.status_code == 201, resp.text
    assert (await stored_profile(db_session, user["id"]))["bio"] is None
    other = await person(client, 82187)
    resp = await client.post(
        APPLY_URL,
        headers=other["h"],
        json=apply_body(experience_bio=" Обо мне "),
    )
    assert resp.status_code == 201
    assert (await stored_profile(db_session, other["id"]))["bio"] == "Обо мне"


async def test_the_admin_writes_the_bio_by_the_same_rule(
    client: AsyncClient,
    db_session: AsyncSession,
) -> None:
    boss = await admin(client, db_session, 82188)
    me = await master(client, db_session, 82189, bio="было")
    url = admin_profile_url(me["id"])
    assert (
        await client.patch(url, headers=boss["h"], json={"bio": " Админ "})
    ).status_code == 200
    assert (await stored_profile(db_session, me["id"]))["bio"] == "Админ"
    assert (
        await client.patch(url, headers=boss["h"], json={"bio": ""})
    ).status_code == 200
    assert (await stored_profile(db_session, me["id"]))["bio"] is None
    assert (
        await client.patch(url, headers=boss["h"], json={"bio": "я" * 2001})
    ).status_code == 422


# ---------------------------------------------------------------------------
# BE-341: languages in the public profile
# ---------------------------------------------------------------------------


async def test_the_public_profile_names_the_masters_languages(
    client: AsyncClient,
    db_session: AsyncSession,
) -> None:
    """As stored, in his order; a master who names none -> [] (no key and
    an empty list alike)."""
    me = await master(client, db_session, 82190, languages=["Українська", "English"])
    empty = await master(client, db_session, 82191, languages=[])
    bare = await master(client, db_session, 82192)
    viewer = await person(client, 82193)
    get = lambda who: client.get(public_url(who["id"]), headers=viewer["h"])  # noqa: E731
    assert (await get(me)).json()["languages"] == ["Українська", "English"]
    assert (await get(empty)).json()["languages"] == []
    assert (await get(bare)).json()["languages"] == []
