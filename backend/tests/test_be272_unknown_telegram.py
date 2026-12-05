# =============================================================================
# VELO -- Tests: a Telegram the instance does not know (BE-272)
# =============================================================================
#
# telegram_id band: 72140-72179. Addresses: band_email of the same numbers.
#
# BAND PROVENANCE. On 2026-11-29 72140-72179 opened the free window
# 72140-72769 of free_windows() over ALLOWED_SPACE.
#
# comms is BE-271's fake (FakeComms); the browser's Telegram is
# test_mcp_oauth's FakeTelegram (a code "tg-<n>" signs in as Telegram n).
#
# What is pinned (auth/telegram_pending.py, auth/pending_router.py):
#   - with login_email ON both doors hold an unknown Telegram (409
#     telegram_unknown, no account); OFF, they create it as before; a known
#     Telegram signs in as before either way;
#   - "I am new" makes the account from the HELD Telegram, once;
#   - "I have an account": comms' link code (label, key, language), the
#     held Telegram written into the address's account, a session as after
#     the door, the letter account.telegram_linked -- and from then on one
#     person, one account;
#   - nothing said about addresses: an unknown one and an inactive account
#     get a decoy; another Telegram on the account (telegram_set) and a
#     Telegram taken meanwhile (telegram_taken) refuse after the code,
#     write nothing, and leave the held Telegram for "I am new";
#   - the link from the profile (BE-270) sends the same letter.
# =============================================================================

import hashlib
from collections.abc import AsyncGenerator
from datetime import UTC, datetime
from unittest.mock import patch
from uuid import UUID

import httpx
import pytest
from httpx import AsyncClient
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.database import get_session_factory
from app.core.events.models import OutboxEvent
from app.core.redis import get_redis
from app.modules.auth import account, telegram_oidc
from app.modules.auth.password import hash_password
from app.modules.users.models import User
from tests.helpers import (
    BOT_TOKEN,
    auth_headers,
    band_email,
    build_init_data,
    fresh_execute,
    full_cleanup_range,
    login_user,
)
from tests.test_be271_email_login import FakeComms, install_fake_comms
from tests.test_mcp_oauth import TG_CLIENT_ID, TG_SECRET, FakeTelegram

_TID_MIN = 72140
_TID_MAX = 72179

PENDING = "/api/v1/auth/telegram/pending"
PW = "plum-orchard-42-river"
MARK = "m" * 43
FRONT = "https://app.velo.test"


@pytest.fixture
def fake_comms(monkeypatch: pytest.MonkeyPatch) -> FakeComms:
    return install_fake_comms(monkeypatch)


@pytest.fixture
def telegram(monkeypatch: pytest.MonkeyPatch) -> FakeTelegram:
    fake = FakeTelegram()
    monkeypatch.setattr(
        telegram_oidc,
        "_client",
        lambda: httpx.AsyncClient(transport=httpx.MockTransport(fake.handler)),
    )
    monkeypatch.setattr(settings, "domain_frontend", FRONT.removeprefix("https://"))
    monkeypatch.setattr(settings, "telegram_login_client_id", TG_CLIENT_ID)
    monkeypatch.setattr(settings, "telegram_login_client_secret", TG_SECRET)
    return fake


@pytest.fixture(autouse=True)
async def cleanup(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    async def clean() -> None:
        await full_cleanup_range(db_session, _TID_MIN, _TID_MAX, delete_users=True)
        await db_session.commit()
        redis = get_redis()
        for pattern in (
            "email_start*",
            "email_login*",
            "email_flow*",
            "telegram_pending:*",
            "auth:browser_login:*",
        ):
            keys = [k async for k in redis.scan_iter(match=pattern)]
            if keys:
                await redis.delete(*keys)
        for tid in range(_TID_MIN, _TID_MAX + 1):
            await redis.delete(f"auth_rate:{tid}")

    await clean()
    yield
    await clean()


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


async def _mini_app(
    client: AsyncClient,
    tid: int,
    *,
    username: str | None = "anna",
    first_name: str = "Anna",
    language: str | None = None,
) -> httpx.Response:
    user = {"id": tid, "first_name": first_name}
    if username is not None:
        user["username"] = username
    if language is not None:
        user["language_code"] = language
    with patch.object(settings, "telegram_bot_token", BOT_TOKEN):
        return await client.post(
            "/api/v1/auth/telegram", json={"init_data": build_init_data(user)}
        )


async def _held(client: AsyncClient, tid: int, **kw) -> str:
    resp = await _mini_app(client, tid, **kw)
    assert resp.status_code == 409, resp.text
    assert resp.json()["error"] == "telegram_unknown"
    return resp.json()["pending"]


async def _mail_account(
    n: int, *, telegram_id: int | None = None, active: bool = True
) -> UUID:
    async with get_session_factory()() as s:
        user = User(
            telegram_id=telegram_id,
            first_name="Mail",
            email=band_email(n),
            email_verified_at=datetime.now(UTC),
            password_hash=await hash_password(PW),
            is_active=active,
        )
        s.add(user)
        await s.commit()
        return user.id


async def _users_with(tid: int) -> list[UUID]:
    return list(
        (await fresh_execute(select(User.id).where(User.telegram_id == tid)))
        .scalars()
        .all()
    )


async def _letters(uid: UUID) -> list[dict]:
    rows = (
        (
            await fresh_execute(
                select(OutboxEvent.payload).where(
                    OutboxEvent.event_type == "notification_request",
                    OutboxEvent.payload["type"].astext == "account.telegram_linked",
                    OutboxEvent.payload["target_value"].astext == str(uid),
                )
            )
        )
        .scalars()
        .all()
    )
    return list(rows)


async def _link(
    client: AsyncClient, fake: FakeComms, pending: str, n: int
) -> httpx.Response:
    started = await client.post(
        f"{PENDING}/link/start", json={"pending": pending, "address": band_email(n)}
    )
    assert started.status_code == 202, started.text
    code = fake.code_of(band_email(n)) if fake.attempts else "000000"
    return await client.post(
        f"{PENDING}/link/complete",
        json={"attempt": started.json()["attempt"], "code": code},
    )


async def _method(client: AsyncClient, token: str) -> str:
    sessions = await client.get("/api/v1/auth/sessions", headers=auth_headers(token))
    return sessions.json()[0]["method"]


# ===========================================================================
# The doors
# ===========================================================================


async def test_on_the_mini_app_holds_an_unknown_telegram(client: AsyncClient) -> None:
    tid = _TID_MIN + 1
    resp = await _mini_app(client, tid)
    assert resp.status_code == 409
    body = resp.json()
    assert body["error"] == "telegram_unknown"
    assert set(body) >= {"pending", "expires_at", "telegram"}
    assert body["telegram"] == {"first_name": "Anna", "username": "anna"}
    assert await _users_with(tid) == []
    assert str(tid) not in body["pending"]


async def test_off_the_mini_app_creates_as_before(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "option_login_email", False)
    tid = _TID_MIN + 2
    resp = await _mini_app(client, tid)
    assert resp.status_code == 200, resp.text
    assert len(await _users_with(tid)) == 1


async def test_a_known_telegram_signs_in_as_before(client: AsyncClient) -> None:
    tid = _TID_MIN + 3
    first = await login_user(client, telegram_id=tid)
    again = await _mini_app(client, tid)
    assert again.status_code == 200, again.text
    assert again.json()["user"]["id"] == first["user"]["id"]


async def test_on_the_browser_door_holds_too(
    client: AsyncClient, telegram: FakeTelegram
) -> None:
    tid = _TID_MIN + 4
    started = await client.post(
        "/api/v1/auth/telegram/browser/start", json={"mark": MARK}
    )
    resp = await client.post(
        "/api/v1/auth/telegram/browser/complete",
        json={"code": f"tg-{tid}", "state": started.json()["state"], "mark": MARK},
    )
    assert (resp.status_code, resp.json()["error"]) == (409, "telegram_unknown")
    assert await _users_with(tid) == []

    new = await client.post(f"{PENDING}/new", json={"pending": resp.json()["pending"]})
    assert new.status_code == 200, new.text
    assert "bot_access_granted" in new.json()
    assert await _method(client, new.json()["session_token"]) == "telegram_browser"


# ===========================================================================
# "I am new"
# ===========================================================================


async def test_i_am_new_makes_the_account_from_the_held_telegram_once(
    client: AsyncClient,
) -> None:
    tid = _TID_MIN + 5
    pending = await _held(client, tid)
    new = await client.post(f"{PENDING}/new", json={"pending": pending})
    assert new.status_code == 200, new.text
    body = new.json()
    assert body["user"]["telegram_id"] == tid
    assert body["bot_access_granted"] is False
    assert await _method(client, body["session_token"]) == "telegram_mini_app"
    assert len(await _users_with(tid)) == 1

    again = await client.post(f"{PENDING}/new", json={"pending": pending})
    assert (again.status_code, again.json()["error"]) == (410, "login_expired")


async def test_a_pending_the_server_did_not_hold_is_expired(
    client: AsyncClient, fake_comms: FakeComms
) -> None:
    """The client cannot name a Telegram: an invented token is nothing."""
    for path, body in (
        ("new", {"pending": "invented"}),
        ("link/start", {"pending": "invented", "address": band_email(_TID_MIN)}),
    ):
        resp = await client.post(f"{PENDING}/{path}", json=body)
        assert (resp.status_code, resp.json()["error"]) == (410, "login_expired")
    assert fake_comms.starts == []


# ===========================================================================
# "I have an account by email"
# ===========================================================================


async def test_linking_the_held_telegram_to_the_address_account(
    client: AsyncClient, fake_comms: FakeComms
) -> None:
    n = _TID_MIN + 6
    owner = await _mail_account(n)
    pending = await _held(client, n, language="ru")

    resp = await _link(client, fake_comms, pending, n)
    assert resp.status_code == 200, resp.text
    (sent,) = fake_comms.starts
    assert sent["purpose"] == "link"
    assert sent["link_label"] == "Telegram @anna"
    assert sent["link_key"] == hashlib.sha256(f"telegram:{n}".encode()).hexdigest()
    assert sent["language"] == "ru"

    body = resp.json()
    assert body["user"]["id"] == str(owner)
    assert body["user"]["telegram_id"] == n
    assert await _method(client, body["session_token"]) == "telegram_mini_app"
    (letter,) = await _letters(owner)
    assert letter["action_data"]["telegram_label"] == "Telegram @anna"

    # Spent; and from now on the Mini App signs in to the same account.
    gone = await client.post(f"{PENDING}/new", json={"pending": pending})
    assert gone.status_code == 410
    again = await _mini_app(client, n)
    assert again.status_code == 200
    assert again.json()["user"]["id"] == str(owner)
    assert await _users_with(n) == [owner]


async def test_the_label_without_a_username_and_a_language_the_instance_lacks(
    client: AsyncClient, fake_comms: FakeComms
) -> None:
    n = _TID_MIN + 7
    await _mail_account(n)
    pending = await _held(client, n, username=None, first_name="Ivan", language="de")
    await _link(client, fake_comms, pending, n)
    (sent,) = fake_comms.starts
    assert sent["link_label"] == "Telegram Ivan"
    assert "language" not in sent


@pytest.mark.parametrize("who", ["nobody", "inactive"])
async def test_an_address_without_an_active_account_is_a_decoy(
    client: AsyncClient, fake_comms: FakeComms, who: str
) -> None:
    n = _TID_MIN + 8
    if who == "inactive":
        await _mail_account(n, active=False)
    pending = await _held(client, n)
    started = await client.post(
        f"{PENDING}/link/start", json={"pending": pending, "address": band_email(n)}
    )
    assert started.status_code == 202
    assert set(started.json()) == {"attempt", "expires_at"}
    assert fake_comms.starts == []
    wrong = await client.post(
        f"{PENDING}/link/complete",
        json={"attempt": started.json()["attempt"], "code": "000000"},
    )
    assert (wrong.status_code, wrong.json()["attempts_left"]) == (422, 4)


async def test_an_account_with_another_telegram_is_refused_after_the_code(
    client: AsyncClient, fake_comms: FakeComms
) -> None:
    """telegram_set; nothing written; the held Telegram stays for "new"."""
    n = _TID_MIN + 9
    owner = await _mail_account(n, telegram_id=n + 20)
    pending = await _held(client, n)
    resp = await _link(client, fake_comms, pending, n)
    assert (resp.status_code, resp.json()["error"]) == (409, "telegram_set")
    assert await _users_with(n) == []
    assert await _letters(owner) == []
    new = await client.post(f"{PENDING}/new", json={"pending": pending})
    assert new.status_code == 200


async def test_a_telegram_taken_meanwhile_is_refused_after_the_code(
    client: AsyncClient, fake_comms: FakeComms
) -> None:
    n = _TID_MIN + 10
    owner = await _mail_account(n)
    pending = await _held(client, n)
    started = await client.post(
        f"{PENDING}/link/start", json={"pending": pending, "address": band_email(n)}
    )
    # Meanwhile the same Telegram got an account (another device, "new").
    other = await login_user(client, telegram_id=n)
    resp = await client.post(
        f"{PENDING}/link/complete",
        json={
            "attempt": started.json()["attempt"],
            "code": fake_comms.code_of(band_email(n)),
        },
    )
    assert (resp.status_code, resp.json()["error"]) == (409, "telegram_taken")
    assert await _users_with(n) == [UUID(other["user"]["id"])]
    assert await _letters(owner) == []


async def test_an_account_switched_off_while_the_code_travelled_gets_nothing(
    client: AsyncClient, fake_comms: FakeComms
) -> None:
    n = _TID_MIN + 11
    owner = await _mail_account(n)
    pending = await _held(client, n)
    started = await client.post(
        f"{PENDING}/link/start", json={"pending": pending, "address": band_email(n)}
    )
    async with get_session_factory()() as s:
        await s.execute(
            text("UPDATE users SET is_active = false WHERE id = :id"), {"id": owner}
        )
        await s.commit()
    resp = await client.post(
        f"{PENDING}/link/complete",
        json={
            "attempt": started.json()["attempt"],
            "code": fake_comms.code_of(band_email(n)),
        },
    )
    assert (resp.status_code, resp.json()["error"]) == (403, "account_deactivated")
    assert await _users_with(n) == []


async def test_a_wrong_code_spends_nothing(
    client: AsyncClient, fake_comms: FakeComms
) -> None:
    n = _TID_MIN + 12
    await _mail_account(n)
    pending = await _held(client, n)
    started = await client.post(
        f"{PENDING}/link/start", json={"pending": pending, "address": band_email(n)}
    )
    attempt = started.json()["attempt"]
    wrong = await client.post(
        f"{PENDING}/link/complete", json={"attempt": attempt, "code": "000000"}
    )
    assert wrong.status_code == 422
    right = await client.post(
        f"{PENDING}/link/complete",
        json={"attempt": attempt, "code": fake_comms.code_of(band_email(n))},
    )
    assert right.status_code == 200, right.text


# ===========================================================================
# The link from the profile (BE-270) writes too
# ===========================================================================


async def test_the_profile_link_sends_the_letter(client: AsyncClient) -> None:
    n = _TID_MIN + 13
    owner = await _mail_account(n)
    async with get_session_factory()() as s:
        user = await s.get(User, owner)
        await account.link_telegram(
            s, user, telegram_id=n, username=None, first_name="Olga"
        )
        await s.commit()
    (letter,) = await _letters(owner)
    assert letter["action_data"]["telegram_label"] == "Telegram Olga"


def test_the_label_is_cut_to_comms_bound() -> None:
    assert len(account.telegram_label("a" * 300, None)) == 200
    assert account.telegram_label(None, None) == "Telegram"
