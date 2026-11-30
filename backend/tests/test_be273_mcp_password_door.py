# =============================================================================
# VELO Backend -- Tests: the MCP door by address and password (BE-273)
# =============================================================================
#
# mcp/oauth.py, THE SECOND DOOR: with the instance option login_email on,
# /authorize shows a page of two ways in -- the Telegram link it used to
# redirect to, and the address and password, checked by the app's own
# sign-in (email_login: one 401, the shared limits, the failed-sign-in audit
# queued as a background task that rides on the refusal page too). After
# either door the same code (_after_identity) leads to the consent page.
# With the option off: /authorize goes straight to Telegram and the two new
# paths are the app's plain 404 (test_mcp_oauth.py walks that whole flow).
# =============================================================================
import re
from collections.abc import AsyncGenerator
from datetime import UTC, datetime
from urllib.parse import parse_qs, urlsplit
from uuid import UUID

import pytest
from httpx import AsyncClient
from sqlalchemy import select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.audit import AuditLog
from app.core.config import settings
from app.core.database import get_session_factory
from app.modules.auth import email_login, telegram_oidc
from app.modules.auth.password import hash_password
from app.modules.mcp import oauth as mcp_oauth
from app.modules.mcp.oauth import CALLBACK_PATH, PASSWORD_PATH, SIGN_IN_PATH
from app.modules.users.models import User
from tests.helpers import band_email, full_cleanup_range
from tests.test_mcp_oauth import (  # noqa: F401 -- `telegram` is a fixture
    CB,
    ISSUER,
    TG_CLIENT_ID,
    TG_SECRET,
    _client_id,
    _consent_id,
    _decide,
    _exchange,
    _pkce,
    _query,
    telegram,
)

BAND_MIN, BAND_MAX = 88920, 88939
PASSWORD = "correct horse battery staple 273"


@pytest.fixture(autouse=True)
def configured(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "domain_api", ISSUER.removeprefix("https://"))
    monkeypatch.setattr(settings, "telegram_login_client_id", TG_CLIENT_ID)
    monkeypatch.setattr(settings, "telegram_login_client_secret", TG_SECRET)
    monkeypatch.setattr(settings, "option_login_email", True)


@pytest.fixture(autouse=True)
async def cleanup(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    async def clean() -> None:
        await full_cleanup_range(db_session, BAND_MIN, BAND_MAX, delete_users=True)
        await db_session.execute(
            text(
                "DELETE FROM mcp_oauth_clients WHERE client_info->>'client_name' "
                "LIKE 'BE141-test-client%' AND client_id NOT IN (SELECT "
                "oauth_client_id FROM mcp_tokens WHERE oauth_client_id IS NOT NULL)"
            )
        )
        await db_session.commit()
        # The shared sign-in counters of the band's addresses and the source.
        from app.core.redis import get_redis

        redis = get_redis()
        for key in await redis.keys("*email_login*"):
            await redis.delete(key)

    await clean()
    yield
    await clean()


async def _account(
    n: int, *, password: str | None = PASSWORD, telegram_id: int | None = None,
    active: bool = True,
) -> tuple[UUID, str]:
    address = band_email(BAND_MIN + n)
    async with get_session_factory()() as s:
        user = User(
            telegram_id=telegram_id,
            email=address,
            email_verified_at=datetime.now(UTC),
            password_hash=await hash_password(password) if password else None,
            first_name="Почта",
            is_active=active,
        )
        s.add(user)
        await s.commit()
        return user.id, address


async def _request_id(client: AsyncClient) -> tuple[str, str, str]:
    """/authorize with the option on -> (request id, client id, verifier)."""
    cid = await _client_id(client)
    verifier, challenge = _pkce()
    resp = await client.get("/authorize", params={
        "client_id": cid, "redirect_uri": CB, "response_type": "code",
        "code_challenge": challenge, "code_challenge_method": "S256",
        "state": "claude-state-273", "resource": f"{ISSUER}/mcp",
    })
    assert resp.status_code == 302, resp.text
    location = resp.headers["location"]
    assert location.startswith(f"{ISSUER}{SIGN_IN_PATH}?request="), location
    return _query(location)["request"], cid, verifier


async def _password(
    client: AsyncClient, request_id: str | None, address: str, password: str
):
    form = {"address": address, "password": password}
    if request_id is not None:
        form["request"] = request_id
    return await client.post(PASSWORD_PATH, data=form)


async def _failed_audits(user_id: UUID) -> list[str]:
    async with get_session_factory()() as s:
        rows = (await s.execute(
            select(AuditLog).where(
                AuditLog.event == "user.login_failed", AuditLog.target_id == user_id,
            )
        )).scalars().all()
        return sorted(r.data["reason"] for r in rows)


# ---------------------------------------------------------------------------
# The option
# ---------------------------------------------------------------------------


async def test_with_the_option_off_both_paths_are_the_plain_404(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(settings, "option_login_email", False)
    for resp in (
        await client.get(SIGN_IN_PATH, params={"request": "x"}),
        await client.post(PASSWORD_PATH, data={"request": "x"}),
    ):
        assert resp.status_code == 404
        assert resp.json() == {"error": "not_found", "message": "Not found"}


async def test_the_page_offers_the_same_telegram_link_and_the_form(
    client: AsyncClient,
) -> None:
    request_id, _, _ = await _request_id(client)
    page = await client.get(SIGN_IN_PATH, params={"request": request_id})
    assert page.status_code == 200
    link = re.search(r"<a href='([^']+)'>Войти через Telegram</a>", page.text)
    assert link, page.text
    tg = link.group(1).replace("&amp;", "&")
    assert tg.startswith(telegram_oidc.AUTHORIZE_URL + "?")
    q = {k: v[0] for k, v in parse_qs(urlsplit(tg).query).items()}
    assert q["state"] == request_id and q["redirect_uri"] == f"{ISSUER}{CALLBACK_PATH}"
    assert f"name='request' value='{request_id}'" in page.text
    assert f"action='{PASSWORD_PATH}'" in page.text
    # Framing refused, like every page of the door.
    assert page.headers["x-frame-options"] == "DENY"
    assert "frame-ancestors 'none'" in page.headers["content-security-policy"]
    # Shown again: the request is read, not spent.
    again = await client.get(SIGN_IN_PATH, params={"request": request_id})
    assert again.status_code == 200


@pytest.mark.usefixtures("telegram")
async def test_the_telegram_way_from_the_page_reaches_the_consent(
    client: AsyncClient,
) -> None:
    await _account(0, password=None, telegram_id=BAND_MIN)
    request_id, _, _ = await _request_id(client)
    resp = await client.get(
        CALLBACK_PATH, params={"code": f"tg-{BAND_MIN}", "state": request_id},
    )
    assert resp.status_code == 200 and "consent" in resp.text


@pytest.mark.usefixtures("telegram")
async def test_an_unknown_telegram_is_told_of_the_address_and_password(
    client: AsyncClient,
) -> None:
    request_id, _, _ = await _request_id(client)
    resp = await client.get(
        CALLBACK_PATH, params={"code": f"tg-{BAND_MIN + 19}", "state": request_id},
    )
    assert resp.status_code == 403
    assert mcp_oauth.PHRASE_UNKNOWN_TELEGRAM in resp.text
    async with get_session_factory()() as s:
        assert (await s.execute(
            select(User).where(User.telegram_id == BAND_MIN + 19)
        )).scalar_one_or_none() is None  # not created here


# ---------------------------------------------------------------------------
# The password
# ---------------------------------------------------------------------------


async def test_the_right_password_connects_the_account_without_telegram(
    client: AsyncClient,
) -> None:
    user_id, address = await _account(1)
    request_id, cid, verifier = await _request_id(client)
    page = await _password(client, request_id, f" {address.upper()} ", PASSWORD)
    assert page.status_code == 200, page.text
    assert "Вы вошли как <b>Почта</b>" in page.text
    resp = await _decide(client, _consent_id(page), "allow", mcp_oauth.SCOPES[:1])
    assert resp.status_code == 302 and resp.headers["location"].startswith(CB)
    code = _query(resp.headers["location"])["code"]
    token = await _exchange(client, cid, code, verifier)
    assert token.status_code == 200, token.text
    async with get_session_factory()() as s:
        owners = (await s.execute(
            text("SELECT user_id FROM mcp_tokens WHERE user_id = :u"), {"u": user_id}
        )).all()
    assert len(owners) == 1


async def test_a_wrong_password_keeps_the_request_and_is_audited(
    client: AsyncClient,
) -> None:
    user_id, address = await _account(2)
    request_id, _, _ = await _request_id(client)
    wrong = await _password(client, request_id, address, "not the password 273")
    assert wrong.status_code == 401
    assert mcp_oauth.PHRASE_WRONG_PASSWORD in wrong.text
    assert f"name='request' value='{request_id}'" in wrong.text
    assert await _failed_audits(user_id) == ["wrong_password"]
    right = await _password(client, request_id, address, PASSWORD)
    assert right.status_code == 200 and "consent" in right.text


async def test_no_account_no_password_and_a_wrong_one_answer_alike(
    client: AsyncClient,
) -> None:
    _, with_password = await _account(3)
    tg_only_id, tg_only = await _account(4, password=None, telegram_id=BAND_MIN + 4)
    request_id, _, _ = await _request_id(client)
    bodies = set()
    for address, password in (
        (band_email(BAND_MIN + 18), PASSWORD),  # no account
        (tg_only, PASSWORD),  # an account without a password
        (with_password, "not the password 273"),  # a wrong one
    ):
        resp = await _password(client, request_id, address, password)
        assert resp.status_code == 401
        bodies.add(resp.text)
    assert len(bodies) == 1
    assert await _failed_audits(tg_only_id) == ["no_password"]


async def test_a_deactivated_account_is_refused_after_the_right_password(
    client: AsyncClient,
) -> None:
    user_id, address = await _account(5, active=False)
    request_id, _, _ = await _request_id(client)
    wrong = await _password(client, request_id, address, "not the password 273")
    assert wrong.status_code == 401  # nothing told before the password
    resp = await _password(client, request_id, address, PASSWORD)
    assert resp.status_code == 403
    assert mcp_oauth.PHRASE_INACTIVE in resp.text
    assert "consent" not in resp.text
    assert await _failed_audits(user_id) == ["account_deactivated", "wrong_password"]


async def test_the_limit_is_the_sign_ins_and_counts_both_doors(
    client: AsyncClient,
) -> None:
    _, address = await _account(6)
    request_id, _, _ = await _request_id(client)
    # The app's own sign-in spends the budget of the address...
    for _ in range(email_login.LOGIN_LIMIT_PER_ADDRESS):
        resp = await client.post(
            "/api/v1/auth/email/login",
            json={"address": address, "password": "not the password 273"},
        )
        assert resp.status_code == 401
    # ...and the MCP door refuses even the right password.
    resp = await _password(client, request_id, address, PASSWORD)
    assert resp.status_code == 429
    assert mcp_oauth.PHRASE_TOO_MANY in resp.text


async def test_a_malformed_address_is_400(client: AsyncClient) -> None:
    request_id, _, _ = await _request_id(client)
    for address in ("no-at-sign", "a b@x.test", ""):
        resp = await _password(client, request_id, address, PASSWORD)
        assert resp.status_code == 400
        assert mcp_oauth.PHRASE_BAD_ADDRESS in resp.text


async def test_a_post_without_the_pages_request_checks_no_password(
    client: AsyncClient,
) -> None:
    """A forged post: no request id, or one not alive -- 400, before any
    password is looked at (no audit, no count)."""
    user_id, address = await _account(7)
    for request_id in (None, "", "not-a-live-request"):
        resp = await _password(client, request_id, address, "not the password 273")
        assert resp.status_code == 400
    assert await _failed_audits(user_id) == []
    request_id, _, _ = await _request_id(client)
    assert (await _password(client, request_id, address, PASSWORD)).status_code == 200


async def test_two_right_submits_make_one_consent(client: AsyncClient) -> None:
    _, address = await _account(8)
    request_id, _, _ = await _request_id(client)
    first = await _password(client, request_id, address, PASSWORD)
    second = await _password(client, request_id, address, PASSWORD)
    assert first.status_code == 200 and "consent" in first.text
    assert second.status_code == 400
    assert mcp_oauth.PHRASE_EXPIRED in second.text


@pytest.mark.usefixtures("telegram")
async def test_both_doors_pass_through_one_function(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The code after the door is ONE function, not a copy per door."""
    seen: list[str] = []
    real = mcp_oauth._after_identity

    async def spy(user, data, first_name):
        seen.append(str(user.id))
        return await real(user, data, first_name)

    monkeypatch.setattr(mcp_oauth, "_after_identity", spy)
    tg_user, _ = await _account(9, password=None, telegram_id=BAND_MIN + 9)
    pw_user, address = await _account(10)
    request_id, _, _ = await _request_id(client)
    await client.get(
        CALLBACK_PATH, params={"code": f"tg-{BAND_MIN + 9}", "state": request_id},
    )
    request_id, _, _ = await _request_id(client)
    await _password(client, request_id, address, PASSWORD)
    assert seen == [str(tg_user), str(pw_user)]


@pytest.mark.usefixtures("telegram")
async def test_a_deactivated_telegram_account_meets_the_same_check(
    client: AsyncClient,
) -> None:
    user_id, _ = await _account(11, password=None, telegram_id=BAND_MIN + 11)
    async with get_session_factory()() as s:
        await s.execute(update(User).where(User.id == user_id).values(is_active=False))
        await s.commit()
    request_id, _, _ = await _request_id(client)
    resp = await client.get(
        CALLBACK_PATH, params={"code": f"tg-{BAND_MIN + 11}", "state": request_id},
    )
    assert resp.status_code == 403 and mcp_oauth.PHRASE_INACTIVE in resp.text
