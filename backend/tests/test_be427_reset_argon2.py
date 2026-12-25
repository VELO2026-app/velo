# =============================================================================
# VELO -- BE-427: the end of a password reset pays an argon2 only for a flow
# that exists and within the limits (auth/email_login.py admit_reset)
# =============================================================================
#
# telegram_id band: 83640-83659 (accounts by band_email).
# =============================================================================

import asyncio
from collections.abc import AsyncGenerator

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.redis import get_redis
from app.modules.auth import email_login
from app.modules.auth import password as password_module
from tests.helpers import band_email, full_cleanup_range
from tests.test_be271_email_login import (
    GOOD_PASSWORD,
    OTHER_PASSWORD,
    FakeComms,
    _account,
    _clear_limits,
    _complete,
    _register_start,
    _reset_start,
    _sign_in,
    install_fake_comms,
)

BAND_MIN, BAND_MAX = 83640, 83659

EXPIRED = (410, "login_expired")
TOO_MANY = (429, "too_many_requests")


@pytest.fixture(autouse=True)
async def _cleanup(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    async def _wipe() -> None:
        await full_cleanup_range(db_session, BAND_MIN, BAND_MAX, delete_users=True)
        await db_session.commit()
        await _clear_limits()

    await _wipe()
    yield
    await _wipe()


@pytest.fixture
def comms(monkeypatch: pytest.MonkeyPatch) -> FakeComms:
    return install_fake_comms(monkeypatch)


@pytest.fixture
def hashed(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """The passwords the hasher was given: one argon2 each."""
    seen: list[str] = []
    real = password_module._ph

    class Counting:
        def verify(self, hash_: str, password: str) -> bool:
            return real.verify(hash_, password)

        def hash(self, password: str) -> str:
            seen.append(password)
            return real.hash(password)

    monkeypatch.setattr(password_module, "_ph", Counting())
    return seen


async def _reset(client: AsyncClient, attempt: str, code: str = "000000"):
    resp = await _complete(client, "reset", attempt, code, password=OTHER_PASSWORD)
    return resp.status_code, resp.json()["error"] if resp.content else None


async def _started(client: AsyncClient, n: int) -> str:
    return (await _reset_start(client, band_email(n))).json()["attempt"]


@pytest.mark.parametrize("attempt", ["x", "made-up" * 6])
async def test_a_flow_that_is_not_there_costs_nothing(
    client: AsyncClient, comms: FakeComms, hashed: list[str], attempt: str,
) -> None:
    """Neither an argon2 nor a key in Redis."""
    for _ in range(3):
        assert await _reset(client, attempt) == EXPIRED
    assert hashed == []
    redis = get_redis()
    assert [k async for k in redis.scan_iter(match="email_reset_flow*")] == []


async def test_a_flow_of_another_kind_costs_nothing(
    client: AsyncClient, comms: FakeComms, hashed: list[str],
) -> None:
    signing_up = (await _register_start(client, band_email(BAND_MIN))).json()
    hashed.clear()
    assert await _reset(client, signing_up["attempt"]) == EXPIRED
    assert hashed == []


@pytest.mark.parametrize("real", [True, False])
async def test_a_real_flow_and_a_decoy_pay_alike_and_nothing_once_over(
    client: AsyncClient, comms: FakeComms, hashed: list[str], real: bool,
) -> None:
    if real:
        await _account(BAND_MIN + 1)
        hashed.clear()
    attempt = await _started(client, BAND_MIN + 1)
    assert bool(comms.starts) is real
    # A code that is wrong whatever the fake drew.
    sent = comms.code_of(band_email(BAND_MIN + 1)) if real else ""
    wrong = "111111" if sent != "111111" else "222222"
    answers = [await _reset(client, attempt, wrong) for _ in range(7)]
    assert answers == (
        [(422, "code_wrong")] * 4 + [(410, "code_exhausted")] + [EXPIRED] * 2
    )
    assert len(hashed) == 5


async def test_the_reset_works_and_its_repeat_costs_nothing(
    client: AsyncClient, comms: FakeComms, hashed: list[str],
) -> None:
    n = BAND_MIN + 2
    await _account(n)
    hashed.clear()
    attempt = await _started(client, n)
    code = comms.code_of(band_email(n))
    assert await _reset(client, attempt, code) == (204, None)
    assert await _reset(client, attempt, code) == EXPIRED
    assert hashed == [OTHER_PASSWORD]
    assert (await _sign_in(client, band_email(n), OTHER_PASSWORD)).status_code == 200
    assert (await _sign_in(client, band_email(n), GOOD_PASSWORD)).status_code == 401


async def test_a_weak_password_is_refused_before_anything_is_counted(
    client: AsyncClient, comms: FakeComms, hashed: list[str],
) -> None:
    attempt = await _started(client, BAND_MIN + 3)
    resp = await _complete(client, "reset", attempt, "000000", password="short")
    assert (resp.status_code, resp.json()["error"]) == (422, "password_too_short")
    assert hashed == []
    redis = get_redis()
    assert [k async for k in redis.scan_iter(match="email_reset*")] == []


@pytest.mark.parametrize("real", [True, False])
async def test_the_limit_of_a_flow(
    client: AsyncClient, comms: FakeComms, hashed: list[str],
    monkeypatch: pytest.MonkeyPatch, real: bool,
) -> None:
    """Requests sent at once all find the flow alive: only the limit's number
    of them is hashed."""
    monkeypatch.setattr(email_login, "RESET_LIMIT_PER_FLOW", 3)
    if real:
        await _account(BAND_MIN + 4)
        hashed.clear()
    attempt = await _started(client, BAND_MIN + 4)
    answers = await asyncio.gather(*(_reset(client, attempt) for _ in range(8)))
    assert answers.count(TOO_MANY) == 5
    assert len(hashed) == 3


async def test_the_limit_of_a_source(
    client: AsyncClient, comms: FakeComms, hashed: list[str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Over all flows, the made-up ones included."""
    monkeypatch.setattr(email_login, "RESET_LIMIT_PER_SOURCE", 2)
    monkeypatch.setattr(email_login, "client_ip", lambda: "8.8.8.8")
    attempt = await _started(client, BAND_MIN + 5)
    assert [await _reset(client, f"made-up-{n}") for n in range(2)] == [EXPIRED] * 2
    assert await _reset(client, attempt) == TOO_MANY
    assert hashed == []


def test_the_numbers_are_the_sign_ins() -> None:
    assert (
        email_login.RESET_WINDOW_SECONDS,
        email_login.RESET_LIMIT_PER_FLOW,
        email_login.RESET_LIMIT_PER_SOURCE,
    ) == (900, 10, 100)


async def test_a_flow_that_ends_while_argon2_runs(
    client: AsyncClient, comms: FakeComms, monkeypatch: pytest.MonkeyPatch,
) -> None:
    n = BAND_MIN + 6
    await _account(n)
    attempt = await _started(client, n)
    code = comms.code_of(band_email(n))
    real = password_module._ph

    class Slow:
        def hash(self, password: str) -> str:
            asyncio.run_coroutine_threadsafe(
                email_login._drop_flow(attempt), loop,
            ).result(5)
            return real.hash(password)

    loop = asyncio.get_running_loop()
    monkeypatch.setattr(password_module, "_ph", Slow())
    assert await _reset(client, attempt, code) == EXPIRED
    monkeypatch.setattr(password_module, "_ph", real)
    assert (await _sign_in(client, band_email(n), GOOD_PASSWORD)).status_code == 200
