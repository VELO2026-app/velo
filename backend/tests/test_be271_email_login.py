# =============================================================================
# VELO -- Tests: sign-up, sign-in and password reset by email (BE-271)
# =============================================================================
#
# telegram_id band: 72060-72099. The accounts without telegram_id use the
# band's addresses (band_email, BE-266), so the same cleanup finds them.
#
# BAND PROVENANCE. On 2026-11-29 72060-72099 opened the free window
# 72060-72769 of free_windows() over ALLOWED_SPACE.
#
# comms IS A FAKE here (FakeComms, on httpx.MockTransport behind the real
# comms_login_request): comms v4.4 has no tag yet. It answers as the form
# v4.4 says -- six-digit codes, five tries (the fifth wrong one exhausts),
# the subject = the address lower-cased -- and records every call, so a
# test can say "comms was not asked" as well as what it was asked.
#
# What is pinned (auth/email_login.py, auth/password.py):
#   - sign-up: an account WITHOUT telegram_id only after the code, its
#     address the subject, its password an argon2 hash, its first snapshot;
#   - an address that has an account: the same 202, no code, the letter
#     account.exists; its decoy answers like wrong codes down to exhausted;
#   - sign-in: one 401 for no account, no password and a wrong password,
#     each paying one argon2 verify; the deactivated account learns it only
#     with the right password; the failed sign-in is audited AFTER the
#     response, in a session of its own;
#   - reset: the code to an active account only; the new password, every
#     session closed, the letter account.password_changed, no new session;
#   - the policy, the address shape and the code shape are refused before
#     any branch -- and before any code is spent;
#   - the schema: no password without an address.
# =============================================================================

import json
import types
from collections.abc import AsyncGenerator
from datetime import UTC, datetime, timedelta
from uuid import UUID

import httpx
import pytest
from httpx import AsyncClient
from sqlalchemy import select, text, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import comms
from app.core.audit import AuditLog
from app.core.config import settings
from app.core.database import get_session_factory
from app.core.events.models import OutboxEvent
from app.core.redis import get_redis
from app.modules.auth import email_login
from app.modules.auth import password as password_module
from app.modules.auth.password import hash_password
from app.modules.users.models import User
from tests.helpers import (
    auth_headers,
    band_email,
    fresh_execute,
    full_cleanup_range,
    login_user,
)

_TID_MIN = 72060
_TID_MAX = 72099

BASE = "/api/v1/auth/email"
GOOD_PASSWORD = "plum-orchard-42-river"
OTHER_PASSWORD = "copper-lantern-17-dune"

_REAL_CLIENT = httpx.AsyncClient


# ---------------------------------------------------------------------------
# The fake comms
# ---------------------------------------------------------------------------



def _refused(status: int, error: dict, headers: dict | None = None) -> httpx.Response:
    """A refusal in comms' one form, {"error": {class, message, ...}}
    (openapi.json Refusal). BE-324: the fake answered without `message`,
    which comms always gives; velo reads the class."""
    return httpx.Response(
        status, json={"error": {"message": "refused", **error}}, headers=headers
    )

class FakeComms:
    """comms' sign-in by code, as the form v4.4 describes it (module header)."""

    def __init__(self) -> None:
        self.starts: list[dict] = []
        self.attempts: dict[str, dict] = {}
        self.refuse_start_with: tuple[int, dict, dict] | None = None
        self.subject_override: str | None = None

    def code_of(self, address: str) -> str:
        for attempt in reversed(self.attempts.values()):
            if attempt["address"] == address:
                return attempt["code"]
        raise AssertionError(f"no code was sent to {address}")

    def handler(self, request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        if request.url.path == "/api/v1/login/email/start":
            return self._start(body)
        if request.url.path == "/api/v1/login/email/complete":
            return self._complete(body)
        return _refused(404, {"class": "not_found"})

    def _start(self, body: dict) -> httpx.Response:
        self.starts.append(body)
        if self.refuse_start_with is not None:
            status, error, headers = self.refuse_start_with
            return _refused(status, error, headers)
        n = len(self.attempts) + 1
        # BE-324: comms' form of an attempt, 43 of [A-Za-z0-9_-] (openapi.json).
        attempt = f"attempt-{n}".ljust(43, "_")
        self.attempts[attempt] = {
            "address": body["address"],
            "purpose": body["purpose"],
            "code": f"{(n * 135791) % 1000000:06d}",
            "tries": 0,
            "done": False,
        }
        expires = datetime.now(UTC) + timedelta(minutes=10)
        return httpx.Response(
            202,
            json={"attempt": attempt, "expires_at": expires.isoformat()},
        )

    def _complete(self, body: dict) -> httpx.Response:
        attempt = self.attempts.get(body["attempt"])
        if attempt is None:
            return _refused(404, {"class": "login_unknown"})
        if attempt["done"]:
            return _refused(409, {"class": "login_replayed"})
        if body["code"] != attempt["code"]:
            attempt["tries"] += 1
            left = 5 - attempt["tries"]
            if left <= 0:
                attempt["done"] = True
                return _refused(410, {"class": "code_exhausted"})
            return _refused(422, {"class": "code_wrong", "attempts_left": left})
        attempt["done"] = True
        subject = self.subject_override or attempt["address"].lower()
        return httpx.Response(
            200,
            json={
                "provider": "email",
                "subject": subject,
                "verified_at": datetime.now(UTC).isoformat(),
                "email": {"address": attempt["address"]},
                "purpose": attempt["purpose"],
                "link_label": None,
            },
        )


@pytest.fixture
def fake_comms(monkeypatch: pytest.MonkeyPatch) -> FakeComms:
    return install_fake_comms(monkeypatch)


def install_fake_comms(monkeypatch: pytest.MonkeyPatch) -> FakeComms:
    """Put a FakeComms behind comms_login_request for the test (BE-270's
    tests use it too)."""
    fake = FakeComms()

    def client(**kw):
        return _REAL_CLIENT(transport=httpx.MockTransport(fake.handler), **kw)

    # Only comms' own reference to httpx is replaced: the test client of the
    # app is an httpx.AsyncClient too, and must stay the real one.
    proxy = types.SimpleNamespace(
        AsyncClient=client,
        Timeout=httpx.Timeout,
        TimeoutException=httpx.TimeoutException,
        HTTPError=httpx.HTTPError,
        Response=httpx.Response,
    )
    monkeypatch.setattr(comms, "httpx", proxy)
    monkeypatch.setattr(settings, "comms_api_url", "http://comms.test")
    monkeypatch.setattr(settings, "comms_service_token", "token")
    return fake


@pytest.fixture(autouse=True)
async def cleanup(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    await full_cleanup_range(db_session, _TID_MIN, _TID_MAX, delete_users=True)
    await db_session.commit()
    await _clear_limits()
    yield
    await full_cleanup_range(db_session, _TID_MIN, _TID_MAX, delete_users=True)
    await db_session.commit()
    await _clear_limits()


async def _clear_limits() -> None:
    redis = get_redis()
    for pattern in ("email_start*", "email_login*", "email_reset*", "email_flow*"):
        keys = [k async for k in redis.scan_iter(match=pattern)]
        if keys:
            await redis.delete(*keys)


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


async def _account(
    n: int,
    *,
    telegram: bool = False,
    password: str | None = GOOD_PASSWORD,
    active: bool = True,
    language: str = "ru",
) -> UUID:
    """An account whose address is band_email(n), inserted directly."""
    async with get_session_factory()() as s:
        user = User(
            telegram_id=n if telegram else None,
            first_name="Mail",
            language=language,
            email=band_email(n),
            email_verified_at=datetime.now(UTC),
            password_hash=await hash_password(password) if password else None,
            is_active=active,
        )
        s.add(user)
        await s.commit()
        return user.id


async def _row(uid: UUID) -> User | None:
    return (
        await fresh_execute(select(User).where(User.id == uid))
    ).scalar_one_or_none()


async def _by_address(address: str) -> User | None:
    return (
        await fresh_execute(select(User).where(User.email == address))
    ).scalar_one_or_none()


async def _outbox(event_type: str, **payload) -> list[dict]:
    rows = (
        (
            await fresh_execute(
                select(OutboxEvent.payload).where(OutboxEvent.event_type == event_type)
            )
        )
        .scalars()
        .all()
    )
    return [p for p in rows if all(p.get(k) == v for k, v in payload.items())]


async def _failed_sign_ins(uid: UUID) -> list[dict]:
    rows = (
        (
            await fresh_execute(
                select(AuditLog.data).where(
                    AuditLog.event == "user.login_failed",
                    AuditLog.target_id == uid,
                )
            )
        )
        .scalars()
        .all()
    )
    return list(rows)


def _register_body(address: str, **over) -> dict:
    return {
        "address": address,
        "password": GOOD_PASSWORD,
        "first_name": "Ann",
        "language": "ru-RU",
        "timezone": "Europe/Berlin",
        **over,
    }


async def _register_start(client: AsyncClient, address: str, **over):
    return await client.post(
        f"{BASE}/register/start",
        json=_register_body(address, **over),
    )


async def _complete(client: AsyncClient, kind: str, attempt: str, code: str, **more):
    return await client.post(
        f"{BASE}/{kind}/complete",
        json={"attempt": attempt, "code": code, **more},
    )


# ===========================================================================
# Sign-up
# ===========================================================================


async def test_sign_up_creates_the_account_only_after_the_code(
    client: AsyncClient, fake_comms: FakeComms
) -> None:
    typed = f"  {_TID_MIN + 1}@Tests.Example.COM "
    address = band_email(_TID_MIN + 1)

    started = await _register_start(client, typed)
    assert started.status_code == 202, started.text
    assert set(started.json()) == {"attempt", "expires_at"}
    # comms got the address as velo looks it up, with the person's language.
    (sent,) = fake_comms.starts
    assert sent["address"] == address
    assert sent["purpose"] == "verify"
    assert sent["language"] == "ru"
    # No account before the code.
    assert await _by_address(address) is None

    resp = await _complete(
        client, "register", started.json()["attempt"], fake_comms.code_of(address)
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["user"]["email"] == address
    assert body["user"]["telegram_id"] is None

    user = await _by_address(address)
    assert user is not None
    assert user.telegram_id is None
    assert user.email_verified_at is not None
    assert user.password_hash.startswith("$argon2")
    assert (user.first_name, user.language, user.timezone) == (
        "Ann",
        "ru",
        "Europe/Berlin",
    )
    snapshots = await _outbox("user_upserted", recipient_id=str(user.id))
    assert snapshots and snapshots[-1]["email"] == address

    me = await client.get(
        "/api/v1/auth/sessions", headers=auth_headers(body["session_token"])
    )
    assert me.json()[0]["method"] == "registration"


async def test_the_flow_is_spent_by_its_success(
    client: AsyncClient, fake_comms: FakeComms
) -> None:
    """POVTOR: the same attempt and code again -> the flow is gone."""
    address = band_email(_TID_MIN + 2)
    attempt = (await _register_start(client, address)).json()["attempt"]
    code = fake_comms.code_of(address)
    assert (await _complete(client, "register", attempt, code)).status_code == 200
    again = await _complete(client, "register", attempt, code)
    assert again.status_code == 410
    assert again.json()["error"] == "login_expired"


async def test_an_address_with_an_account_gets_a_decoy_and_the_letter(
    client: AsyncClient, fake_comms: FakeComms
) -> None:
    """The same 202, no code sent, account.exists to the owner; the decoy
    counts wrong codes down like comms, then is exhausted and gone."""
    owner = await _account(_TID_MIN + 3)
    address = band_email(_TID_MIN + 3)

    started = await _register_start(client, address)
    assert started.status_code == 202, started.text
    assert set(started.json()) == {"attempt", "expires_at"}
    assert fake_comms.starts == []
    letters = await _outbox(
        "notification_request",
        type="account.exists",
        target_value=str(owner),
    )
    assert len(letters) == 1

    attempt = started.json()["attempt"]
    for left in (4, 3, 2, 1):
        resp = await _complete(client, "register", attempt, "000000")
        assert resp.status_code == 422
        assert resp.json()["error"] == "code_wrong"
        assert resp.json()["attempts_left"] == left
    last = await _complete(client, "register", attempt, "000000")
    assert (last.status_code, last.json()["error"]) == (410, "code_exhausted")
    gone = await _complete(client, "register", attempt, "000000")
    assert (gone.status_code, gone.json()["error"]) == (410, "login_expired")
    # Pair: the account is untouched.
    assert (await _row(owner)).first_name == "Mail"


async def test_a_real_flow_counts_wrong_codes_as_comms_does(
    client: AsyncClient, fake_comms: FakeComms
) -> None:
    """The same answers on a real flow -- what makes the decoy look real."""
    address = band_email(_TID_MIN + 4)
    attempt = (await _register_start(client, address)).json()["attempt"]
    for left in (4, 3, 2, 1):
        resp = await _complete(client, "register", attempt, "000000")
        assert (resp.status_code, resp.json()["attempts_left"]) == (422, left)
    last = await _complete(client, "register", attempt, "000000")
    assert (last.status_code, last.json()["error"]) == (410, "code_exhausted")
    gone = await _complete(client, "register", attempt, fake_comms.code_of(address))
    assert (gone.status_code, gone.json()["error"]) == (410, "login_expired")
    assert await _by_address(address) is None


@pytest.mark.parametrize(
    ("password", "code"),
    [
        ("short-pw", "password_too_short"),
        ("x" * 257, "password_too_long"),
        ("1234567890", "password_too_common"),
        ("QWERTYUIOP", "password_too_common"),
    ],
    ids=["short", "long", "common", "common-other-case"],
)
async def test_the_password_policy_refuses_before_anything_is_sent(
    client: AsyncClient, fake_comms: FakeComms, password: str, code: str
) -> None:
    resp = await _register_start(client, band_email(_TID_MIN + 5), password=password)
    assert resp.status_code == 422
    assert resp.json()["error"] == code
    assert fake_comms.starts == []


@pytest.mark.parametrize(
    "address",
    [
        "no-at-sign",
        "@tests.example.com",
        "a@",
        "a b@tests.example.com",
        "a@b.c,d@e.f",
        "a" * 250 + "@x.io",
    ],
    ids=["no-at", "no-local", "no-domain", "space", "list", "too-long"],
)
async def test_an_address_comms_would_not_take_is_refused_alike(
    client: AsyncClient, fake_comms: FakeComms, address: str
) -> None:
    resp = await _register_start(client, address)
    assert (resp.status_code, resp.json()["error"]) == (422, "address_invalid")
    assert fake_comms.starts == []


async def test_a_malformed_code_spends_no_try(
    client: AsyncClient, fake_comms: FakeComms
) -> None:
    address = band_email(_TID_MIN + 6)
    attempt = (await _register_start(client, address)).json()["attempt"]
    for code in ("12345", "1234567", "abcdef", ""):
        assert (await _complete(client, "register", attempt, code)).status_code == 422
    assert next(iter(fake_comms.attempts.values()))["tries"] == 0
    ok = await _complete(client, "register", attempt, fake_comms.code_of(address))
    assert ok.status_code == 200


@pytest.mark.parametrize("taken", [False, True], ids=["real", "decoy"])
async def test_the_start_limit_is_velos_and_the_same_for_both(
    client: AsyncClient, fake_comms: FakeComms, taken: bool
) -> None:
    address = band_email(_TID_MIN + 7)
    if taken:
        await _account(_TID_MIN + 7)
    for _ in range(email_login.START_LIMIT_PER_ADDRESS):
        assert (await _register_start(client, address)).status_code == 202
    over = await _register_start(client, address)
    assert (over.status_code, over.json()["error"]) == (429, "too_many_requests")


async def test_comms_rate_limit_reaches_the_person_with_retry_after(
    client: AsyncClient, fake_comms: FakeComms
) -> None:
    fake_comms.refuse_start_with = (
        429,
        {"class": "rate_limited"},
        {"Retry-After": "120"},
    )
    resp = await _register_start(client, band_email(_TID_MIN + 8))
    assert resp.status_code == 429
    assert resp.headers["Retry-After"] == "120"


async def test_a_subject_other_than_velos_address_is_refused_and_not_written(
    client: AsyncClient, fake_comms: FakeComms
) -> None:
    """velo's normalization and comms' must agree; if they part, nothing
    is created (a 502 and a log line, never an account)."""
    address = band_email(_TID_MIN + 9)
    attempt = (await _register_start(client, address)).json()["attempt"]
    fake_comms.subject_override = "someone-else@tests.example.com"
    resp = await _complete(client, "register", attempt, fake_comms.code_of(address))
    assert resp.status_code == 502
    assert await _by_address(address) is None
    assert await _by_address("someone-else@tests.example.com") is None


async def test_an_address_taken_between_start_and_complete_is_409(
    client: AsyncClient, fake_comms: FakeComms
) -> None:
    address = band_email(_TID_MIN + 10)
    attempt = (await _register_start(client, address)).json()["attempt"]
    await _account(_TID_MIN + 10)
    resp = await _complete(client, "register", attempt, fake_comms.code_of(address))
    assert (resp.status_code, resp.json()["error"]) == (409, "email_taken")


# ===========================================================================
# Sign-in by password
# ===========================================================================


@pytest.fixture
def argon2_verifies(monkeypatch: pytest.MonkeyPatch) -> list[int]:
    """Counts the argon2 verifies the sign-in runs (the hasher has slots,
    so the module's hasher is replaced by a counting stand-in)."""
    seen: list[int] = []
    real = password_module._ph

    class Counting:
        def verify(self, hash_, password):
            seen.append(1)
            return real.verify(hash_, password)

        def hash(self, password):
            return real.hash(password)

    monkeypatch.setattr(password_module, "_ph", Counting())
    return seen


async def _sign_in(client: AsyncClient, address: str, password: str):
    return await client.post(
        f"{BASE}/login",
        json={"address": address, "password": password},
    )


async def test_the_right_password_signs_in(client: AsyncClient) -> None:
    await _account(_TID_MIN + 11)
    resp = await _sign_in(client, band_email(_TID_MIN + 11).upper(), GOOD_PASSWORD)
    assert resp.status_code == 200, resp.text
    token = resp.json()["session_token"]
    sessions = await client.get("/api/v1/auth/sessions", headers=auth_headers(token))
    assert sessions.json()[0]["method"] == "password"


@pytest.mark.parametrize(
    "case",
    ["no-account", "no-password", "wrong-password"],
)
async def test_every_miss_is_one_401_at_one_argon2(
    client: AsyncClient, argon2_verifies: list[int], case: str
) -> None:
    """The same body and the same argon2 cost for the three misses; the
    audit only where there is an account to name, written after the
    response."""
    n = _TID_MIN + 12
    uid = None
    if case == "no-password":
        uid = await _account(n, telegram=True, password=None)
    elif case == "wrong-password":
        uid = await _account(n)
    argon2_verifies.clear()

    resp = await _sign_in(client, band_email(n), OTHER_PASSWORD)
    assert resp.status_code == 401
    assert resp.json()["error"] == "invalid_credentials"
    assert len(argon2_verifies) == 1

    if uid is not None:
        reason = "no_password" if case == "no-password" else "wrong_password"
        assert await _failed_sign_ins(uid) == [{"reason": reason, "method": "password"}]


@pytest.mark.parametrize("right", [True, False], ids=["right", "wrong"])
async def test_a_deactivated_account_learns_it_only_with_the_right_password(
    client: AsyncClient, right: bool
) -> None:
    uid = await _account(_TID_MIN + 13, active=False)
    resp = await _sign_in(
        client, band_email(_TID_MIN + 13), GOOD_PASSWORD if right else OTHER_PASSWORD
    )
    if right:
        assert (resp.status_code, resp.json()["error"]) == (403, "account_deactivated")
        assert (await _failed_sign_ins(uid))[0]["reason"] == "account_deactivated"
    else:
        assert (resp.status_code, resp.json()["error"]) == (401, "invalid_credentials")


async def test_the_sign_in_limit_per_address(client: AsyncClient) -> None:
    await _account(_TID_MIN + 14)
    for _ in range(email_login.LOGIN_LIMIT_PER_ADDRESS):
        await _sign_in(client, band_email(_TID_MIN + 14), OTHER_PASSWORD)
    over = await _sign_in(client, band_email(_TID_MIN + 14), GOOD_PASSWORD)
    assert over.status_code == 429


# ===========================================================================
# Password reset
# ===========================================================================


async def _reset_start(client: AsyncClient, address: str):
    return await client.post(f"{BASE}/reset/start", json={"address": address})


async def test_reset_sets_the_password_closes_every_session_and_writes(
    client: AsyncClient, fake_comms: FakeComms
) -> None:
    n = _TID_MIN + 15
    uid = await _account(n, telegram=True, language="ru")
    old_session = (await login_user(client, telegram_id=n))["session_token"]
    pw_session = (await _sign_in(client, band_email(n), GOOD_PASSWORD)).json()[
        "session_token"
    ]

    started = await _reset_start(client, band_email(n))
    assert started.status_code == 202
    (sent,) = fake_comms.starts
    assert (sent["purpose"], sent["language"]) == ("reset", "ru")

    resp = await _complete(
        client,
        "reset",
        started.json()["attempt"],
        fake_comms.code_of(band_email(n)),
        password=OTHER_PASSWORD,
    )
    assert resp.status_code == 204, resp.text
    for token in (old_session, pw_session):
        gone = await client.get("/api/v1/users/me", headers=auth_headers(token))
        assert gone.status_code == 401
    assert (await _sign_in(client, band_email(n), OTHER_PASSWORD)).status_code == 200
    assert (await _sign_in(client, band_email(n), GOOD_PASSWORD)).status_code == 401
    assert (
        len(
            await _outbox(
                "notification_request",
                type="account.password_changed",
                target_value=str(uid),
            )
        )
        == 1
    )


async def test_reset_gives_a_password_to_an_account_that_had_none(
    client: AsyncClient, fake_comms: FakeComms
) -> None:
    n = _TID_MIN + 16
    uid = await _account(n, telegram=True, password=None)
    attempt = (await _reset_start(client, band_email(n))).json()["attempt"]
    resp = await _complete(
        client,
        "reset",
        attempt,
        fake_comms.code_of(band_email(n)),
        password=OTHER_PASSWORD,
    )
    assert resp.status_code == 204
    assert (await _row(uid)).password_hash is not None


@pytest.mark.parametrize("who", ["nobody", "deactivated"])
async def test_reset_of_an_address_without_an_active_account_is_a_decoy(
    client: AsyncClient, fake_comms: FakeComms, who: str
) -> None:
    n = _TID_MIN + 17
    if who == "deactivated":
        await _account(n, active=False)
    started = await _reset_start(client, band_email(n))
    assert started.status_code == 202
    assert set(started.json()) == {"attempt", "expires_at"}
    assert fake_comms.starts == []
    resp = await _complete(
        client,
        "reset",
        started.json()["attempt"],
        "000000",
        password=OTHER_PASSWORD,
    )
    assert (resp.status_code, resp.json()["attempts_left"]) == (422, 4)


async def test_a_weak_new_password_spends_no_code(
    client: AsyncClient, fake_comms: FakeComms
) -> None:
    n = _TID_MIN + 18
    await _account(n)
    attempt = (await _reset_start(client, band_email(n))).json()["attempt"]
    code = fake_comms.code_of(band_email(n))
    weak = await _complete(client, "reset", attempt, code, password="short")
    assert (weak.status_code, weak.json()["error"]) == (422, "password_too_short")
    assert next(iter(fake_comms.attempts.values()))["done"] is False
    ok = await _complete(client, "reset", attempt, code, password=OTHER_PASSWORD)
    assert ok.status_code == 204


async def test_a_reset_for_an_address_the_account_left_is_expired(
    client: AsyncClient, fake_comms: FakeComms
) -> None:
    """The address changed while the code travelled: the code proved a
    mailbox that is no longer this account's -- nothing is set."""
    n = _TID_MIN + 19
    uid = await _account(n)
    attempt = (await _reset_start(client, band_email(n))).json()["attempt"]
    async with get_session_factory()() as s:
        await s.execute(
            update(User).where(User.id == uid).values(email=band_email(n + 1))
        )
        await s.commit()
    resp = await _complete(
        client,
        "reset",
        attempt,
        fake_comms.code_of(band_email(n)),
        password=OTHER_PASSWORD,
    )
    assert (resp.status_code, resp.json()["error"]) == (410, "login_expired")
    assert (await _sign_in(client, band_email(n + 1), GOOD_PASSWORD)).status_code == 200


# ===========================================================================
# The schema
# ===========================================================================


async def test_no_password_without_an_address(client: AsyncClient) -> None:
    """ck_users_password_needs_email; pair: with the address it goes in."""
    data = await login_user(client, telegram_id=_TID_MIN + 20)
    uid = data["user"]["id"]
    async with get_session_factory()() as s:
        with pytest.raises(IntegrityError, match="ck_users_password_needs_email"):
            await s.execute(
                text("UPDATE users SET password_hash = 'h' WHERE id = :id"),
                {"id": uid},
            )
        await s.rollback()
        await s.execute(
            text(
                "UPDATE users SET email = :e, email_verified_at = now(),"
                " password_hash = 'h' WHERE id = :id"
            ),
            {"e": band_email(_TID_MIN + 20), "id": uid},
        )
        await s.commit()
