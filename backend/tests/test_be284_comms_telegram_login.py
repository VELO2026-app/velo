# =============================================================================
# VELO Backend -- Tests: BE-284 -- the Telegram sign-in through comms
# =============================================================================
#
# telegram_id band: 76840-76879. Declared module-level below as
# _TID_MIN/_TID_MAX, ONCE. Checked free before it was claimed on af72e24:
# free_windows(space=(55000, 99999)) returned, among others,
# (74280, 79299); the band sits inside it, away from its edges. Every test
# has its own ids.
#
# The browser sign-in, the link from the profile and the Telegram leg of MCP
# OAuth ask comms' login module (app/modules/auth/comms_telegram.py), faked
# by tests/comms_login_stub.py behind the REAL comms_login_request. The
# other test files walk the doors as before (test_auth_browser_login.py,
# test_be270_account_ways.py, test_be272_unknown_telegram.py,
# test_mcp_oauth.py); this one pins what is new -- the grid of the gate:
#   - every refusal of comms, by class, as the door answers it: the attempt
#     gone -> login_expired; Telegram did not prove a user -> telegram_failed
#     (the answer velo gave while it asked Telegram itself); comms down ->
#     502, a timeout -> 504; a refusal that is not the door's (the option
#     off, a wrong token, a malformed call) -> 502 and an error in the log,
#     never a 404 the frontend would read as "closed";
#   - an answer without the proved user (no `telegram`, a key missing, an
#     id that is not one) -> 502, never a 500;
#   - the transport: a 5xx is a refusal only when the caller's table names
#     its class with that status; the sign-in by code is unchanged; complete
#     waits COMPLETE_TIMEOUT_SECONDS;
#   - a state velo kept before the switch (its own, with the old verifier)
#     ends as login_expired through comms, not as a 500;
#   - /authorize of MCP with comms down -> temporarily_unavailable to the
#     client.
# =============================================================================

import asyncio
import hashlib
import json
from collections.abc import AsyncGenerator
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import comms
from app.core.config import settings
from app.core.redis import get_redis
from app.modules.auth import browser_login, comms_telegram
from app.modules.users.models import User
from tests.comms_login_stub import DROP, FakeCommsLogin, install_fake_comms_login
from tests.helpers import auth_headers, band_email, full_cleanup_range
from tests.test_be270_account_ways import _mail_account
from tests.test_mcp_oauth import CB, ISSUER, _client_id, _pkce

_TID_MIN = 76840
_TID_MAX = 76879

FRONT = "https://app.velo.test"
START = "/api/v1/auth/telegram/browser/start"
COMPLETE = "/api/v1/auth/telegram/browser/complete"
LINK_START = "/api/v1/users/me/telegram/start"
LINK_COMPLETE = "/api/v1/users/me/telegram/complete"
MARK = "m" * 43

# The classes of comms' complete, as the doors answer them.
EXPIRED = [(404, "login_unknown"), (410, "login_expired"), (409, "login_replayed")]
FAILED = [
    (422, "provider_refused"),
    (502, "id_token_invalid"),
    (503, "provider_unavailable"),
]
# Not the door's: comms' own refusals of a call it cannot take.
NOT_OURS = [
    (404, "not_found"),
    (401, "unauthorized"),
    (422, "validation"),
    (503, "unavailable"),
]


@pytest.fixture(autouse=True)
def telegram(monkeypatch: pytest.MonkeyPatch) -> FakeCommsLogin:
    return install_fake_comms_login(monkeypatch)


@pytest.fixture(autouse=True)
def configured(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "domain_frontend", FRONT.removeprefix("https://"))
    monkeypatch.setattr(settings, "domain_api", ISSUER.removeprefix("https://"))
    # The doors create an account for an unknown Telegram while login_email
    # is off; this file needs accounts, not the choice (test_be272 has it).
    monkeypatch.setattr(settings, "option_login_email", False)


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


async def _start(client: AsyncClient) -> str:
    resp = await client.post(START, json={"mark": MARK})
    assert resp.status_code == 200, resp.text
    return resp.json()["state"]


async def _complete(client: AsyncClient, state: str, tid: int) -> httpx.Response:
    return await client.post(
        COMPLETE, json={"code": f"tg-{tid}", "state": state, "mark": MARK}
    )


async def _user(db_session: AsyncSession, tid: int) -> User | None:
    db_session.expire_all()
    return (
        await db_session.execute(select(User).where(User.telegram_id == tid))
    ).scalar_one_or_none()


# ---------------------------------------------------------------------------
# The browser sign-in: comms' refusals, by class
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("refusal", EXPIRED, ids=lambda r: r[1])
async def test_an_attempt_gone_at_comms_is_an_expired_sign_in(
    client: AsyncClient,
    db_session: AsyncSession,
    telegram: FakeCommsLogin,
    refusal: tuple[int, str],
) -> None:
    state = await _start(client)
    status, error_class = refusal
    telegram.refuse_complete = (status, {"class": error_class})
    resp = await _complete(client, state, _TID_MIN)
    assert (resp.status_code, resp.json()["error"]) == (400, "login_expired")
    assert await _user(db_session, _TID_MIN) is None


@pytest.mark.parametrize("refusal", FAILED, ids=lambda r: r[1])
async def test_telegram_not_proving_a_user_is_a_failed_sign_in(
    client: AsyncClient,
    db_session: AsyncSession,
    telegram: FakeCommsLogin,
    refusal: tuple[int, str],
) -> None:
    """Telegram unreachable while comms works is telegram_failed, as it was
    while velo asked Telegram itself -- not "the service is unavailable"."""
    state = await _start(client)
    status, error_class = refusal
    telegram.refuse_complete = (status, {"class": error_class})
    resp = await _complete(client, state, _TID_MIN + 1)
    assert (resp.status_code, resp.json()["error"]) == (400, "telegram_failed")
    assert await _user(db_session, _TID_MIN + 1) is None


@pytest.mark.parametrize("refusal", NOT_OURS, ids=lambda r: r[1])
async def test_a_refusal_that_is_not_the_doors_is_a_502_and_an_error(
    client: AsyncClient,
    db_session: AsyncSession,
    telegram: FakeCommsLogin,
    capsys: pytest.CaptureFixture,
    refusal: tuple[int, str],
) -> None:
    """comms' 404 (the option `login` off) never reaches the frontend as a
    404 -- the link screen reads that as "closed" (useAuth.ts,
    telegramLinkResultFor). A 4xx is logged as an error: it is velo's
    configuration or velo's call."""
    state = await _start(client)
    status, error_class = refusal
    telegram.refuse_complete = (status, {"class": error_class})
    capsys.readouterr()
    resp = await _complete(client, state, _TID_MIN + 2)
    assert resp.status_code == 502
    assert await _user(db_session, _TID_MIN + 2) is None
    printed = capsys.readouterr().out
    if status < 500:
        assert "comms_login_refusal_unexpected" in printed
        assert error_class in printed
    else:
        assert "comms_upstream_error" in printed


async def test_comms_unreachable_is_502_and_slow_is_504(
    client: AsyncClient, telegram: FakeCommsLogin
) -> None:
    state = await _start(client)
    handler = telegram.handler

    def down(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/api/v1/login/complete":
            raise httpx.ConnectError("down", request=request)
        return handler(request)

    telegram.handler = down  # type: ignore[method-assign]
    assert (await _complete(client, state, _TID_MIN + 3)).status_code == 502

    state = await _start(client)

    def slow(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/api/v1/login/complete":
            raise httpx.ReadTimeout("slow", request=request)
        return handler(request)

    telegram.handler = slow  # type: ignore[method-assign]
    assert (await _complete(client, state, _TID_MIN + 3)).status_code == 504


# BE-324: every bend but id_zero is an answer comms never gives (the form of
# openapi.json, POST /api/v1/login/complete): the contract guard records it
# and, by the mark, does not fail the test. id_zero is in comms' form -- a
# zero id is velo's to refuse.
_OFF = pytest.mark.comms_off_contract(
    "an answer of complete comms never gives: the test holds velo's 502"
)


@pytest.mark.parametrize(
    "bend",
    [
        pytest.param("no_telegram", marks=_OFF),
        pytest.param("no_id", marks=_OFF),
        pytest.param("no_first_name", marks=_OFF),
        pytest.param("no_granted", marks=_OFF),
        pytest.param("id_bool", marks=_OFF),
        "id_zero",
        pytest.param("id_string", marks=_OFF),
        pytest.param("granted_string", marks=_OFF),
        pytest.param("name_number", marks=_OFF),
        pytest.param("not_json", marks=_OFF),
        pytest.param("empty_body", marks=_OFF),
    ],
)
async def test_an_answer_without_the_proved_user_is_502_never_500(
    client: AsyncClient, db_session: AsyncSession, telegram: FakeCommsLogin, bend: str
) -> None:
    """§16: every key of `telegram` is always there. An answer that breaks
    that is comms being unavailable to us, logged by its shape."""
    tid = _TID_MIN + 4
    answers = {
        "no_id": {"id": DROP},
        "no_first_name": {"first_name": DROP},
        "no_granted": {"bot_access_granted": DROP},
        "id_bool": {"id": True},
        "id_zero": {"id": 0},
        "id_string": {"id": str(tid)},
        "granted_string": {"bot_access_granted": "true"},
        "name_number": {"first_name": 5},
    }
    if bend in answers:
        telegram.profile = answers[bend]
    elif bend == "no_telegram":
        telegram.complete_answer = httpx.Response(
            200, json={"provider": "telegram", "subject": str(tid)}
        )
    elif bend == "not_json":
        telegram.complete_answer = httpx.Response(200, content=b"<html>")
    else:
        telegram.complete_answer = httpx.Response(200, content=b"")
    state = await _start(client)
    resp = await _complete(client, state, tid)
    assert resp.status_code == 502, resp.text
    assert await _user(db_session, tid) is None


async def test_comms_answer_with_every_field_reaches_the_account(
    client: AsyncClient, db_session: AsyncSession, telegram: FakeCommsLogin
) -> None:
    """The pair of the bends above: the full answer is read field by field."""
    tid = _TID_MIN + 5
    telegram.profile = {
        "first_name": "Анна",
        "last_name": "Ли",
        "username": "anna_li",
        "photo_url": "https://t.me/i/userpic/320/anna.jpg",
    }
    telegram.granted = False
    state = await _start(client)
    resp = await _complete(client, state, tid)
    assert resp.status_code == 200, resp.text
    assert resp.json()["bot_access_granted"] is False
    user = await _user(db_session, tid)
    assert user is not None
    assert (user.first_name, user.last_name) == ("Анна", "Ли")
    assert (user.credentials or {}).get("telegram_username") == "anna_li"


# ---------------------------------------------------------------------------
# start
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "bend",
    [
        "down",
        "validation",
        "unavailable",
        # BE-324: a start answer without its state or its URL is none comms
        # gives (openapi.json): the test holds velo's 502 on it.
        pytest.param("no_state", marks=_OFF),
        pytest.param("no_url", marks=_OFF),
    ],
)
async def test_comms_not_beginning_the_sign_in_is_502_and_keeps_nothing(
    client: AsyncClient, telegram: FakeCommsLogin, bend: str
) -> None:
    handler = telegram.handler
    if bend == "down":

        def down(request: httpx.Request) -> httpx.Response:
            raise httpx.ConnectError("down", request=request)

        telegram.handler = down  # type: ignore[method-assign]
    elif bend in ("validation", "unavailable"):
        telegram.refuse_start = (422 if bend == "validation" else 503, {"class": bend})
    else:
        key = "state" if bend == "no_state" else "authorize_url"

        def bent(request: httpx.Request) -> httpx.Response:
            body = json.loads(handler(request).content)
            body.pop(key)
            return httpx.Response(200, json=body)

        telegram.handler = bent  # type: ignore[method-assign]
    resp = await client.post(START, json={"mark": MARK})
    assert resp.status_code == 502, resp.text
    assert [k async for k in get_redis().scan_iter(match="auth:browser_login:*")] == []


# ---------------------------------------------------------------------------
# One state, one complete
# ---------------------------------------------------------------------------


async def test_two_completes_at_once_ask_comms_once(
    client: AsyncClient, telegram: FakeCommsLogin
) -> None:
    """velo takes its own record first (GETDEL): the loser never reaches
    comms."""
    state = await _start(client)
    results = await asyncio.gather(
        _complete(client, state, _TID_MIN + 6), _complete(client, state, _TID_MIN + 6)
    )
    assert sorted(r.status_code for r in results) == [200, 400]
    assert len(telegram.completes) == 1


async def test_a_state_kept_before_the_switch_ends_as_expired(
    client: AsyncClient, telegram: FakeCommsLogin
) -> None:
    """A sign-in started by the code before BE-284: velo's own state, its
    record with the old verifier. comms never issued that state, so it
    answers login_unknown -- the person starts again; nothing breaks."""
    old_state = "o" * 43
    await get_redis().set(
        "auth:browser_login:" + hashlib.sha256(old_state.encode()).hexdigest(),
        json.dumps(
            {
                "redirect_uri": f"{FRONT}/auth/telegram/return",
                "verifier": "v" * 64,
                "bot_access": True,
                "mark_hash": hashlib.sha256(MARK.encode()).hexdigest(),
                "link_user_id": None,
            }
        ),
        ex=60,
    )
    resp = await _complete(client, old_state, _TID_MIN + 7)
    assert (resp.status_code, resp.json()["error"]) == (400, "login_expired")
    assert telegram.completes == [{"state": old_state, "code": f"tg-{_TID_MIN + 7}"}]


# ---------------------------------------------------------------------------
# The transport (core/comms.py)
# ---------------------------------------------------------------------------


async def test_complete_waits_longer_than_the_default(
    client: AsyncClient, telegram: FakeCommsLogin
) -> None:
    """§16 asks at least 25 s; the default comms timeout is shorter."""
    state = await _start(client)
    assert (await _complete(client, state, _TID_MIN + 8)).status_code == 200
    (timeout,) = telegram.complete_timeouts
    assert comms_telegram.COMPLETE_TIMEOUT_SECONDS >= 25
    assert timeout["read"] == comms_telegram.COMPLETE_TIMEOUT_SECONDS
    assert settings.comms_http_timeout_seconds < comms_telegram.COMPLETE_TIMEOUT_SECONDS


async def test_a_5xx_is_a_refusal_only_where_the_caller_names_it(
    telegram: FakeCommsLogin,
) -> None:
    telegram.refuse_complete = (503, {"class": "provider_unavailable"})
    with pytest.raises(comms.CommsLoginRefusalError) as refused:
        await comms.comms_login_request(
            "/api/v1/login/complete",
            {"state": "s" * 43, "code": "c"},
            refusals=comms_telegram.REFUSAL_STATUS,
        )
    assert refused.value.error_class == "provider_unavailable"
    # The sign-in by code names no 5xx: the same answer is comms' trouble.
    with pytest.raises(comms.HTTPException) as down:
        await comms.comms_login_request(
            "/api/v1/login/complete", {"state": "s" * 43, "code": "c"}
        )
    assert down.value.status_code == 502
    # A class the table names, with another status: not a refusal.
    telegram.refuse_complete = (500, {"class": "provider_unavailable"})
    with pytest.raises(comms.HTTPException) as wrong:
        await comms.comms_login_request(
            "/api/v1/login/complete",
            {"state": "s" * 43, "code": "c"},
            refusals=comms_telegram.REFUSAL_STATUS,
        )
    assert wrong.value.status_code == 502


# ---------------------------------------------------------------------------
# The link from the profile
# ---------------------------------------------------------------------------


async def _signed_in(n: int, client: AsyncClient) -> dict:
    """An account by address and password, without Telegram, signed in
    (test_be270_account_ways._mail_account: band_email(n), found by this
    file's cleanup)."""
    token, _ = await _mail_account(client, n)
    return auth_headers(token)


@pytest.mark.parametrize(
    ("refusal", "status", "error"),
    [
        ((410, "login_expired"), 400, "login_expired"),
        ((422, "provider_refused"), 400, "telegram_failed"),
        ((404, "not_found"), 502, None),
    ],
    ids=["expired", "failed", "option-off"],
)
async def test_the_link_answers_comms_refusals_as_the_sign_in(
    client: AsyncClient,
    db_session: AsyncSession,
    telegram: FakeCommsLogin,
    monkeypatch: pytest.MonkeyPatch,
    refusal: tuple[int, str],
    status: int,
    error: str | None,
) -> None:
    monkeypatch.setattr(settings, "option_login_email", True)
    tid = _TID_MIN + 10
    headers = await _signed_in(tid, client)
    started = await client.post(LINK_START, json={"mark": MARK}, headers=headers)
    assert started.status_code == 200, started.text
    assert telegram.starts[-1]["bot_access"] is True
    assert telegram.starts[-1]["redirect_uri"] == f"{FRONT}/auth/telegram/return"
    code, error_class = refusal
    telegram.refuse_complete = (code, {"class": error_class})
    resp = await client.post(
        LINK_COMPLETE,
        json={"code": f"tg-{tid}", "state": started.json()["state"], "mark": MARK},
        headers=headers,
    )
    assert resp.status_code == status, resp.text
    if error is not None:
        assert resp.json()["error"] == error
    db_session.expire_all()
    account = (
        await db_session.execute(select(User).where(User.email == band_email(tid)))
    ).scalar_one()
    assert account.telegram_id is None  # nothing linked


async def test_the_link_writes_the_telegram_comms_proved(
    client: AsyncClient,
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The id that reaches account.link_telegram is the one in comms'
    answer, not anything the browser sent."""
    monkeypatch.setattr(settings, "option_login_email", True)
    tid = _TID_MIN + 11
    headers = await _signed_in(tid, client)
    started = await client.post(LINK_START, json={"mark": MARK}, headers=headers)
    resp = await client.post(
        LINK_COMPLETE,
        json={"code": f"tg-{tid + 1}", "state": started.json()["state"], "mark": MARK},
        headers=headers,
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["telegram_id"] == tid + 1


# ---------------------------------------------------------------------------
# MCP: /authorize with comms down
# ---------------------------------------------------------------------------


async def test_authorize_with_comms_down_tells_the_client(
    client: AsyncClient, telegram: FakeCommsLogin
) -> None:
    cid = await _client_id(client)
    _, challenge = _pkce()

    def down(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("down", request=request)

    telegram.handler = down  # type: ignore[method-assign]
    resp = await client.get(
        "/authorize",
        params={
            "client_id": cid,
            "redirect_uri": CB,
            "response_type": "code",
            "code_challenge": challenge,
            "code_challenge_method": "S256",
            "state": "claude-state-1",
        },
    )
    assert resp.status_code == 302, resp.text
    loc = resp.headers["location"]
    assert loc.startswith(CB)
    query = {k: v[0] for k, v in parse_qs(urlsplit(loc).query).items()}
    assert query["error"] == "temporarily_unavailable"
    assert query["state"] == "claude-state-1"


def test_the_return_addresses_are_the_doors_own() -> None:
    """The two Redirect URIs BotFather of comms' bot lists (report: the
    owner's steps)."""
    from app.modules.mcp.oauth import callback_url

    assert browser_login.return_url() == f"{FRONT}/auth/telegram/return"
    assert callback_url() == f"{ISSUER}/oauth/telegram/callback"
