# =============================================================================
# VELO -- Tests: "delete account" closes every session of the person (BE-277)
# =============================================================================
#
# telegram_id band: 72180-72199. Addresses: band_email of the same numbers.
#
# BAND PROVENANCE. On 2026-11-30 72180-72199 opened the free window
# 72180-72769 of free_windows() over ALLOWED_SPACE.
#
# What is pinned (users/service.py reset_user_to_onboarding):
#   - after DELETE /users/me no session of the person works -- the one it
#     came with and the one on another device;
#   - another person's session lives;
#   - the ways in stay, and the next sign-in by any of them -- the password,
#     Telegram -- reaches the same account, in onboarding.
# =============================================================================

from collections.abc import AsyncGenerator
from uuid import UUID

import pytest
from httpx import AsyncClient
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_session_factory
from app.modules.auth.password import hash_password
from app.modules.users.models import User
from tests.comms_tokens import FakeConnections, install_fake_connections
from tests.helpers import (
    auth_headers,
    band_email,
    fresh_execute,
    full_cleanup_range,
    login_user,
)

_TID_MIN = 72180
_TID_MAX = 72199

ME = "/api/v1/users/me"
PW = "plum-orchard-42-river"


@pytest.fixture(autouse=True)
def connections(monkeypatch: pytest.MonkeyPatch) -> FakeConnections:
    """BE-325: the account reset first revokes the person's connections in
    comms; none here."""
    return install_fake_connections(monkeypatch)


@pytest.fixture(autouse=True)
async def cleanup(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    await full_cleanup_range(db_session, _TID_MIN, _TID_MAX, delete_users=True)
    await db_session.commit()
    yield
    await full_cleanup_range(db_session, _TID_MIN, _TID_MAX, delete_users=True)
    await db_session.commit()


async def _both_ways(client: AsyncClient, n: int) -> tuple[str, UUID]:
    """A Telegram account with band_email(n) and a password, onboarded; its
    Mini App session."""
    data = await login_user(client, telegram_id=n)
    uid = UUID(data["user"]["id"])
    async with get_session_factory()() as s:
        await s.execute(
            text(
                "UPDATE users SET email = :e, email_verified_at = now(),"
                " password_hash = :p WHERE id = :id"
            ),
            {"e": band_email(n), "p": await hash_password(PW), "id": uid},
        )
        await s.commit()
    token = data["session_token"]
    done = await client.patch(
        ME, headers=auth_headers(token), json={"onboarding_completed": True}
    )
    assert done.status_code == 200, done.text
    return token, uid


async def _by_password(client: AsyncClient, n: int) -> dict:
    resp = await client.post(
        "/api/v1/auth/email/login", json={"address": band_email(n), "password": PW}
    )
    assert resp.status_code == 200, resp.text
    return resp.json()


async def _alive(client: AsyncClient, token: str) -> bool:
    status = (await client.get(ME, headers=auth_headers(token))).status_code
    assert status in (200, 401)
    return status == 200


async def test_delete_closes_every_session_of_the_person_only(
    client: AsyncClient,
) -> None:
    n = _TID_MIN + 1
    phone, _ = await _both_ways(client, n)
    laptop = (await _by_password(client, n))["session_token"]
    stranger = (await login_user(client, telegram_id=n + 1))["session_token"]

    resp = await client.delete(ME, headers=auth_headers(phone))
    assert resp.status_code == 204
    assert not await _alive(client, phone)
    assert not await _alive(client, laptop)
    assert await _alive(client, stranger)


async def test_the_ways_in_stay_and_each_leads_to_onboarding(
    client: AsyncClient,
) -> None:
    n = _TID_MIN + 2
    token, uid = await _both_ways(client, n)
    assert (await client.delete(ME, headers=auth_headers(token))).status_code == 204

    row = (await fresh_execute(select(User).where(User.id == uid))).scalar_one()
    assert row.telegram_id == n
    assert row.email == band_email(n)
    assert row.password_hash is not None
    assert row.is_active is True

    by_password = await _by_password(client, n)
    by_telegram = await login_user(client, telegram_id=n)
    for signed in (by_password, by_telegram):
        assert signed["user"]["id"] == str(uid)
        me = await client.get(ME, headers=auth_headers(signed["session_token"]))
        assert me.status_code == 200
        assert me.json()["onboarding_completed"] is False
