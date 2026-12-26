# =============================================================================
# Browser sign-in through Telegram (Standalone phase 3)
# =============================================================================
#
# POST /api/v1/auth/telegram/browser/start and /complete
# (app/modules/auth/browser_login.py, app/modules/auth/router.py).
#
# Telegram's sign-in is comms' login module (BE-284), faked in memory by
# tests/comms_login_stub.py: a code is "tg-<telegram id>", and every request
# it receives is kept -- "comms was not asked to complete" is checked on
# that list. What comms itself proves of Telegram's answer (the id_token,
# the claims) is comms' and held by comms' own tests.
#
# telegram_id band: 74100-74149.
# =============================================================================

import asyncio
import hashlib
import json
from collections.abc import AsyncGenerator

import httpx
import pytest
from httpx import AsyncClient
from redis.exceptions import RedisError
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.database import get_engine
from app.core.redis import get_redis
from app.modules.auth import browser_login
from app.modules.users.models import User
from tests.comms_login_stub import FakeCommsLogin, install_fake_comms_login
from tests.helpers import auth_headers, full_cleanup_range, login_user


@pytest.fixture(autouse=True)
def _doors_create_accounts(monkeypatch: pytest.MonkeyPatch) -> None:
    """BE-272: this file pins what a Telegram door does with a Telegram it
    has not seen -- it creates the account. That is the door while the
    instance option login_email is OFF (instances without email); with it
    on, the door holds the Telegram and the person chooses
    (test_be272_unknown_telegram.py). ci.env turns every option on, so the
    file turns this one off: its claims were made for, and still hold in,
    the configuration where the door creates."""
    monkeypatch.setattr(settings, "option_login_email", False)

_TID_MIN = 74100
_TID_MAX = 74149

FRONT = "https://app.velo.test"
RETURN = f"{FRONT}/auth/telegram/return"
START = "/api/v1/auth/telegram/browser/start"
COMPLETE = "/api/v1/auth/telegram/browser/complete"

# A mark as the frontend makes it: 43 base64url characters.
MARK = "m" * 43
OTHER_MARK = "o" * 43


@pytest.fixture(autouse=True)
def telegram(monkeypatch: pytest.MonkeyPatch) -> FakeCommsLogin:
    """comms' login module, faked -- for every test: start asks it too."""
    return install_fake_comms_login(monkeypatch)


@pytest.fixture(autouse=True)
def configured(monkeypatch: pytest.MonkeyPatch) -> None:
    # BE-192: the frontend origin is https://<domains.frontend>.
    monkeypatch.setattr(settings, "domain_frontend", FRONT.removeprefix("https://"))


@pytest.fixture(autouse=True)
async def cleanup(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    async def clean() -> None:
        await full_cleanup_range(db_session, _TID_MIN, _TID_MAX, delete_users=True)
        await db_session.commit()
        redis = get_redis()
        async for key in redis.scan_iter(match="auth:browser_login:*"):
            await redis.delete(key)
        for tid in range(_TID_MIN, _TID_MAX + 1):
            await redis.delete(f"auth_rate:{tid}")

    await clean()
    yield
    await clean()


async def _start(client: AsyncClient, mark: str = MARK) -> dict:
    resp = await client.post(START, json={"mark": mark})
    assert resp.status_code == 200, resp.text
    return resp.json()


async def _complete(
    client: AsyncClient,
    state: str,
    tid: int,
    mark: str = MARK,
    language: str | None = None,
) -> httpx.Response:
    body = {"code": f"tg-{tid}", "state": state, "mark": mark}
    if language is not None:
        body["language"] = language
    return await client.post(COMPLETE, json=body)


async def _user(db_session: AsyncSession, tid: int) -> User | None:
    db_session.expire_all()
    return (
        await db_session.execute(select(User).where(User.telegram_id == tid))
    ).scalar_one_or_none()


# ---------------------------------------------------------------------------
# The return address: the frontend's own origin (BE-192)
# ---------------------------------------------------------------------------
#
# The ways the return address used to be missing -- an empty, wildcard,
# two-address or http CORS_ORIGINS -- are gone with BE-192: the frontend
# host is required at start, and the sign-in itself is comms' (the option
# `login`, required -- BE-284), so browser sign-in is always configured and
# has no 404 login_not_configured.


def test_the_return_address_is_the_frontend_origin(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    assert browser_login.return_url() == RETURN
    # It follows the instance's host, not a literal.
    monkeypatch.setattr(settings, "domain_frontend", "other.velo.test")
    assert browser_login.return_url() == "https://other.velo.test/auth/telegram/return"


# ---------------------------------------------------------------------------
# start
# ---------------------------------------------------------------------------


async def test_start_hands_out_telegram_url_with_our_return_and_bot_access(
    client: AsyncClient, telegram: FakeCommsLogin
) -> None:
    """BE-284: velo asks comms to begin the sign-in -- returning to our own
    address, asking the bot's right to write -- and hands out comms' URL and
    state as they are. (Before, velo built Telegram's URL itself; the URL's
    parameters are now comms', held by comms' tests.)"""
    started = await _start(client)

    assert telegram.starts == [
        {"provider": "telegram", "redirect_uri": RETURN, "bot_access": True}
    ]
    assert telegram.state_of(started["url"]) == started["state"]


async def test_redis_keeps_the_mark_hash_never_the_mark(client: AsyncClient) -> None:
    started = await _start(client)
    key = "auth:browser_login:" + hashlib.sha256(started["state"].encode()).hexdigest()
    raw = await get_redis().get(key)
    assert raw is not None
    assert MARK not in raw
    stored = json.loads(raw)
    # BE-284: the verifier and the return address are comms' now; velo keeps
    # only what is its own -- the mark's hash and whom a link is for.
    assert stored == {
        "mark_hash": hashlib.sha256(MARK.encode()).hexdigest(),
        "link_user_id": None,
    }
    # Not kept forever.
    assert 0 < await get_redis().ttl(key) <= browser_login.LOGIN_TTL_SECONDS


@pytest.mark.parametrize(
    "mark",
    ["", "short", "x" * 129, "m" * 42 + "!"],
    ids=["empty", "too-short", "too-long", "bad-alphabet"],
)
async def test_start_refuses_a_malformed_mark(client: AsyncClient, mark: str) -> None:
    resp = await client.post(START, json={"mark": mark})
    assert resp.status_code == 422


# ---------------------------------------------------------------------------
# complete -- the happy paths
# ---------------------------------------------------------------------------


async def test_first_sign_in_creates_the_account_and_a_working_session(
    client: AsyncClient, db_session: AsyncSession, telegram: FakeCommsLogin
) -> None:
    started = await _start(client)
    resp = await _complete(client, started["state"], 74101, language="ru-RU")
    assert resp.status_code == 200, resp.text
    body = resp.json()

    assert body["user"]["telegram_id"] == 74101
    assert body["bot_access_granted"] is True  # comms: asked and granted
    user = await _user(db_session, 74101)
    assert user is not None
    assert user.language == "ru"

    me = await client.get(
        "/api/v1/users/me", headers=auth_headers(body["session_token"])
    )
    assert me.status_code == 200
    assert me.json()["id"] == str(user.id)


async def test_the_same_account_as_the_mini_app(
    client: AsyncClient, db_session: AsyncSession, telegram: FakeCommsLogin
) -> None:
    mini_app = await login_user(client, 74102)
    started = await _start(client)
    resp = await _complete(client, started["state"], 74102)
    assert resp.status_code == 200, resp.text
    assert resp.json()["user"]["id"] == mini_app["user"]["id"]


async def test_bot_access_not_granted_still_signs_in(
    client: AsyncClient, telegram: FakeCommsLogin
) -> None:
    telegram.granted = False
    started = await _start(client)
    resp = await _complete(client, started["state"], 74103)
    assert resp.status_code == 200
    assert resp.json()["bot_access_granted"] is False


# ---------------------------------------------------------------------------
# The state: one-time
# ---------------------------------------------------------------------------


async def test_a_state_is_taken_once(
    client: AsyncClient, telegram: FakeCommsLogin
) -> None:
    started = await _start(client)
    first = await _complete(client, started["state"], 74104)
    assert first.status_code == 200

    again = await _complete(client, started["state"], 74104)
    assert again.status_code == 400
    assert again.json()["error"] == "login_expired"


async def test_two_completions_of_one_state_at_once_one_wins(
    client: AsyncClient, telegram: FakeCommsLogin
) -> None:
    started = await _start(client)
    results = await asyncio.gather(
        _complete(client, started["state"], 74105),
        _complete(client, started["state"], 74105),
    )
    assert sorted(r.status_code for r in results) == [200, 400]


async def test_an_unknown_state_asks_comms_nothing(
    client: AsyncClient, telegram: FakeCommsLogin
) -> None:
    resp = await _complete(client, "never-issued-state", 74106)
    assert resp.status_code == 400
    assert resp.json()["error"] == "login_expired"
    assert telegram.completes == []


@pytest.mark.parametrize(
    "body",
    [
        {"code": "", "state": "S", "mark": MARK},
        {"state": "S", "mark": MARK},
        {"code": "tg-1", "state": "", "mark": MARK},
        {"code": "tg-1", "state": "S", "mark": ""},
        {"code": "tg-1", "state": "S", "mark": MARK, "language": "x" * 36},
    ],
    ids=["empty-code", "no-code", "empty-state", "empty-mark", "language-too-long"],
)
async def test_a_malformed_return_is_refused_before_the_state_is_taken(
    client: AsyncClient, telegram: FakeCommsLogin, body: dict
) -> None:
    started = await _start(client)
    body = dict(body)
    if body.get("state") == "S":
        body["state"] = started["state"]
    resp = await client.post(COMPLETE, json=body)
    assert resp.status_code == 422

    # The state survived the refusal.
    ok = await _complete(client, started["state"], 74107)
    assert ok.status_code == 200, ok.text


# ---------------------------------------------------------------------------
# The mark: login CSRF
# ---------------------------------------------------------------------------


async def test_a_return_in_another_browser_never_reaches_comms(
    client: AsyncClient, db_session: AsyncSession, telegram: FakeCommsLogin
) -> None:
    """The attacker's own sign-in, stopped at the return, opened by a victim:
    the victim's browser holds a different mark. Refused before the code is
    exchanged -- comms is not asked to complete, no account, no session."""
    started = await _start(client, mark=MARK)
    resp = await _complete(client, started["state"], 74108, mark=OTHER_MARK)

    assert resp.status_code == 400
    assert resp.json()["error"] == "login_foreign"
    assert telegram.completes == []
    assert await _user(db_session, 74108) is None

    # And the state is spent: the attacker cannot replay it either.
    replay = await _complete(client, started["state"], 74108, mark=MARK)
    assert replay.json()["error"] == "login_expired"


# ---------------------------------------------------------------------------
# Telegram's answer
# ---------------------------------------------------------------------------


async def test_telegram_refusing_the_code_is_a_failed_sign_in(
    client: AsyncClient, db_session: AsyncSession, telegram: FakeCommsLogin
) -> None:
    telegram.refuse_complete = (422, {"class": "provider_refused"})
    started = await _start(client)
    resp = await _complete(client, started["state"], 74109)
    assert resp.status_code == 400
    assert resp.json()["error"] == "telegram_failed"
    assert await _user(db_session, 74109) is None


async def test_no_database_connection_is_held_while_comms_is_asked(
    client: AsyncClient, telegram: FakeCommsLogin
) -> None:
    """par0 §8: the request to comms (which asks Telegram) runs before the
    endpoint's first SQL statement, so the request holds no pooled
    connection then."""
    pool = get_engine().sync_engine.pool
    seen: list[int] = []
    handler = telegram.handler

    def watching(request: httpx.Request) -> httpx.Response:
        seen.append(pool.checkedout())
        return handler(request)

    telegram.handler = watching  # type: ignore[method-assign]
    started = await _start(client)
    baseline = pool.checkedout()
    resp = await _complete(client, started["state"], 74110)
    assert resp.status_code == 200, resp.text
    assert seen  # comms was asked
    assert all(n == baseline for n in seen), (baseline, seen)


# ---------------------------------------------------------------------------
# The account
# ---------------------------------------------------------------------------


async def test_a_deactivated_account_gets_no_session_and_no_profile_write(
    client: AsyncClient, db_session: AsyncSession, telegram: FakeCommsLogin
) -> None:
    await login_user(client, 74111, first_name="Before")
    await db_session.execute(
        update(User).where(User.telegram_id == 74111).values(is_active=False)
    )
    await db_session.commit()
    user = await _user(db_session, 74111)
    assert user is not None
    sessions_before = await get_redis().zcard(f"user_sessions:{user.id}")

    started = await _start(client)
    resp = await _complete(client, started["state"], 74111)

    assert resp.status_code == 403
    assert resp.json()["error"] == "account_deactivated"
    assert await get_redis().zcard(f"user_sessions:{user.id}") == sessions_before
    # The upsert ("Ученик" from comms) was rolled back with the request.
    user = await _user(db_session, 74111)
    assert user is not None
    assert user.first_name == "Before"


async def test_null_fields_are_written_as_null_like_initdata(
    client: AsyncClient, db_session: AsyncSession, telegram: FakeCommsLogin
) -> None:
    """The same rule as a field initData leaves out: the upsert writes None
    over the avatar and the username. BE-284: comms answers a claim Telegram
    did not send as null (§16). The name is not Telegram's after the first
    sign-in (BE-127): this test used to see it overwritten here."""
    await login_user(client, 74112, first_name="Old", username="old_nick")
    telegram.profile = {
        "first_name": "New",
        "last_name": None,
        "username": None,
        "photo_url": None,
    }
    started = await _start(client)
    resp = await _complete(client, started["state"], 74112)
    assert resp.status_code == 200

    user = await _user(db_session, 74112)
    assert user is not None
    assert user.first_name == "Old"
    assert user.last_name is None
    assert user.avatar_url is None
    assert (user.credentials or {}).get("telegram_username") is None


@pytest.mark.parametrize(
    ("language", "expected"),
    [
        (None, "en"),
        ("xx-YY", "en"),
        ("uk-UA", "uk"),
        ("RU", "ru"),
        ("de-AT", "en"),
        ("<b>ru</b>", "en"),
    ],
    ids=["absent", "unsupported", "regional", "upper-case", "out-of-product", "markup"],
)
async def test_the_browser_language_is_normalized_on_insert(
    client: AsyncClient,
    db_session: AsyncSession,
    telegram: FakeCommsLogin,
    language: str | None,
    expected: str,
) -> None:
    started = await _start(client)
    resp = await _complete(client, started["state"], 74114, language=language)
    assert resp.status_code == 200, resp.text
    user = await _user(db_session, 74114)
    assert user is not None
    assert user.language == expected
    # The raw tag is untrusted: it is not stored anywhere, the credentials
    # sandbox included -- only its normalized form, and nothing when absent.
    stored = (user.credentials or {}).get("language_code")
    assert stored == (expected if language is not None else None)


async def test_the_browser_language_never_changes_an_existing_account(
    client: AsyncClient, db_session: AsyncSession, telegram: FakeCommsLogin
) -> None:
    await login_user(client, 74115)
    await db_session.execute(
        update(User).where(User.telegram_id == 74115).values(language="uk")
    )
    await db_session.commit()

    started = await _start(client)
    resp = await _complete(client, started["state"], 74115, language="ru")
    assert resp.status_code == 200
    user = await _user(db_session, 74115)
    assert user is not None
    assert user.language == "uk"


# ---------------------------------------------------------------------------
# Limits and Redis
# ---------------------------------------------------------------------------


async def test_the_per_account_limit_applies_after_comms_named_the_account(
    client: AsyncClient, db_session: AsyncSession, telegram: FakeCommsLogin
) -> None:
    await get_redis().set(
        "auth_rate:74116", settings.auth_rate_limit_max_requests, ex=60
    )
    started = await _start(client)
    resp = await _complete(client, started["state"], 74116)
    assert resp.status_code == 429
    assert await _user(db_session, 74116) is None


class _BrokenRedis:
    def __getattr__(self, name: str):
        async def fail(*args, **kwargs):
            raise RedisError("down")

        return fail


async def test_redis_down_on_start_is_503(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(browser_login, "get_redis", lambda: _BrokenRedis())
    resp = await client.post(START, json={"mark": MARK})
    assert resp.status_code == 503
    assert resp.json()["error"] == "service_unavailable"


async def test_redis_down_on_complete_is_503_and_comms_is_not_asked(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch, telegram: FakeCommsLogin
) -> None:
    started = await _start(client)
    monkeypatch.setattr(browser_login, "get_redis", lambda: _BrokenRedis())
    resp = await _complete(client, started["state"], 74117)
    assert resp.status_code == 503
    assert resp.json()["error"] == "service_unavailable"
    assert telegram.completes == []


async def test_the_session_is_named_a_browser_sign_in(
    client: AsyncClient, telegram: FakeCommsLogin
) -> None:
    """BE-275: the person's list of sessions tells a browser sign-in from a
    Mini App one."""
    from app.modules.auth.service import SESSION_METHOD_TELEGRAM_BROWSER

    started = await _start(client)
    resp = await _complete(client, started["state"], 74148)
    assert resp.status_code == 200, resp.text
    token = resp.json()["session_token"]

    items = (
        await client.get("/api/v1/auth/sessions", headers=auth_headers(token))
    ).json()
    (item,) = items
    assert item["method"] == SESSION_METHOD_TELEGRAM_BROWSER
    assert item["current"] is True
