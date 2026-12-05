# =============================================================================
# VELO -- Tests: the ways into the signed-in account (BE-270)
# =============================================================================
#
# telegram_id band: 72100-72139. Addresses: band_email of the same numbers.
#
# BAND PROVENANCE. On 2026-11-29 72100-72139 opened the free window
# 72100-72769 of free_windows() over ALLOWED_SPACE.
#
# comms is BE-271's fake (FakeComms), Telegram is test_mcp_oauth's
# in-memory OpenID provider (FakeTelegram): a code "tg-<n>" signs in as
# Telegram user n.
#
# What is pinned (auth/account.py, email_login.verify_*):
#   - adding and changing the address: only after the code, the subject
#     written under the row lock, the snapshot sent; a taken address is 409
#     after the code; another account's flow is unknown to this one;
#   - the password: set once beside an address; changed with the current
#     one -- every other session closed, the letter sent;
#   - the last way in stays: the address goes only while Telegram stays
#     (and takes the password with it), Telegram only while the address
#     and a password stay -- also when both are removed at once;
#   - linking Telegram through its sign-in: a Telegram of another account
#     is refused; a link's state is no sign-in's and the reverse.
# =============================================================================

import asyncio
from collections.abc import AsyncGenerator
from datetime import UTC, datetime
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
    auth_headers,
    band_email,
    fresh_execute,
    full_cleanup_range,
    login_user,
)
from tests.test_be271_email_login import FakeComms, install_fake_comms
from tests.test_mcp_oauth import TG_CLIENT_ID, TG_SECRET, FakeTelegram

_TID_MIN = 72100
_TID_MAX = 72139

ME = "/api/v1/users/me"
PW = "plum-orchard-42-river"
NEW_PW = "copper-lantern-17-dune"
MARK = "m" * 43
OTHER_MARK = "o" * 43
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
            "password_change:*",
            "auth:browser_login:*",
        ):
            keys = [k async for k in redis.scan_iter(match=pattern)]
            if keys:
                await redis.delete(*keys)

    await clean()
    yield
    await clean()


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


async def _tg_account(
    client: AsyncClient, n: int, *, email: bool = False, password: bool = False
) -> tuple[str, UUID]:
    """A Telegram account (n), optionally with band_email(n) and a password;
    its session token."""
    data = await login_user(client, telegram_id=n)
    uid = UUID(data["user"]["id"])
    if email:
        async with get_session_factory()() as s:
            await s.execute(
                text(
                    "UPDATE users SET email = :e, email_verified_at = now(),"
                    " password_hash = :p WHERE id = :id"
                ),
                {
                    "e": band_email(n),
                    "p": await hash_password(PW) if password else None,
                    "id": uid,
                },
            )
            await s.commit()
    return data["session_token"], uid


async def _mail_account(client: AsyncClient, n: int) -> tuple[str, UUID]:
    """An account without Telegram: band_email(n) and a password; signed in."""
    async with get_session_factory()() as s:
        user = User(
            telegram_id=None,
            first_name="Mail",
            email=band_email(n),
            email_verified_at=datetime.now(UTC),
            password_hash=await hash_password(PW),
        )
        s.add(user)
        await s.commit()
        uid = user.id
    resp = await client.post(
        "/api/v1/auth/email/login",
        json={"address": band_email(n), "password": PW},
    )
    assert resp.status_code == 200, resp.text
    return resp.json()["session_token"], uid


async def _row(uid: UUID) -> User:
    return (await fresh_execute(select(User).where(User.id == uid))).scalar_one()


async def _snapshots(uid: UUID) -> list[dict]:
    rows = (
        (
            await fresh_execute(
                select(OutboxEvent.payload)
                .where(
                    OutboxEvent.event_type == "user_upserted",
                    OutboxEvent.payload["recipient_id"].astext == str(uid),
                )
                .order_by(OutboxEvent.id)
            )
        )
        .scalars()
        .all()
    )
    return list(rows)


async def _alive(client: AsyncClient, token: str) -> bool:
    return (await client.get(ME, headers=auth_headers(token))).status_code == 200


# ===========================================================================
# The address
# ===========================================================================


async def test_adding_an_address_writes_the_subject_after_the_code(
    client: AsyncClient, fake_comms: FakeComms
) -> None:
    n = _TID_MIN + 1
    token, uid = await _tg_account(client, n)
    started = await client.post(
        f"{ME}/email/start",
        json={"address": f" {n}@TESTS.example.com"},
        headers=auth_headers(token),
    )
    assert started.status_code == 202, started.text
    (sent,) = fake_comms.starts
    assert (sent["purpose"], sent["address"]) == ("verify", band_email(n))
    assert (await _row(uid)).email is None  # nothing before the code

    resp = await client.post(
        f"{ME}/email/complete",
        json={
            "attempt": started.json()["attempt"],
            "code": fake_comms.code_of(band_email(n)),
        },
        headers=auth_headers(token),
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["email"] == band_email(n)
    assert resp.json()["has_password"] is False
    row = await _row(uid)
    assert (row.email, row.email_verified_at is not None) == (band_email(n), True)
    assert (await _snapshots(uid))[-1]["email"] == band_email(n)


async def test_changing_the_address_keeps_the_password(
    client: AsyncClient, fake_comms: FakeComms
) -> None:
    n = _TID_MIN + 2
    token, _ = await _tg_account(client, n, email=True, password=True)
    new = band_email(n + 20)
    attempt = (
        await client.post(
            f"{ME}/email/start",
            json={"address": new},
            headers=auth_headers(token),
        )
    ).json()["attempt"]
    resp = await client.post(
        f"{ME}/email/complete",
        json={"attempt": attempt, "code": fake_comms.code_of(new)},
        headers=auth_headers(token),
    )
    assert resp.status_code == 200, resp.text
    assert (resp.json()["email"], resp.json()["has_password"]) == (new, True)
    signed = await client.post(
        "/api/v1/auth/email/login",
        json={"address": new, "password": PW},
    )
    assert signed.status_code == 200


async def test_an_address_of_another_account_is_409_after_the_code(
    client: AsyncClient, fake_comms: FakeComms
) -> None:
    n = _TID_MIN + 3
    await _mail_account(client, n)
    token, uid = await _tg_account(client, n + 1)
    attempt = (
        await client.post(
            f"{ME}/email/start",
            json={"address": band_email(n)},
            headers=auth_headers(token),
        )
    ).json()["attempt"]
    resp = await client.post(
        f"{ME}/email/complete",
        json={"attempt": attempt, "code": fake_comms.code_of(band_email(n))},
        headers=auth_headers(token),
    )
    assert (resp.status_code, resp.json()["error"]) == (409, "email_taken")
    assert (await _row(uid)).email is None


async def test_another_accounts_flow_is_unknown_and_stays_its_owners(
    client: AsyncClient, fake_comms: FakeComms
) -> None:
    n = _TID_MIN + 4
    owner_token, owner = await _tg_account(client, n)
    thief_token, thief = await _tg_account(client, n + 1)
    attempt = (
        await client.post(
            f"{ME}/email/start",
            json={"address": band_email(n)},
            headers=auth_headers(owner_token),
        )
    ).json()["attempt"]
    code = fake_comms.code_of(band_email(n))

    stolen = await client.post(
        f"{ME}/email/complete",
        json={"attempt": attempt, "code": code},
        headers=auth_headers(thief_token),
    )
    assert (stolen.status_code, stolen.json()["error"]) == (410, "login_expired")
    assert (await _row(thief)).email is None
    mine = await client.post(
        f"{ME}/email/complete",
        json={"attempt": attempt, "code": code},
        headers=auth_headers(owner_token),
    )
    assert mine.status_code == 200
    assert (await _row(owner)).email == band_email(n)


async def test_removing_the_address_takes_the_password_and_needs_telegram(
    client: AsyncClient,
) -> None:
    n = _TID_MIN + 5
    token, uid = await _tg_account(client, n, email=True, password=True)
    resp = await client.delete(f"{ME}/email", headers=auth_headers(token))
    assert resp.status_code == 200, resp.text
    assert (resp.json()["email"], resp.json()["has_password"]) == (None, False)
    row = await _row(uid)
    assert (row.email, row.email_verified_at, row.password_hash) == (None, None, None)
    assert (await _snapshots(uid))[-1]["email"] is None

    again = await client.delete(f"{ME}/email", headers=auth_headers(token))
    assert (again.status_code, again.json()["error"]) == (404, "no_email")


async def test_the_address_of_an_account_without_telegram_stays(
    client: AsyncClient,
) -> None:
    token, uid = await _mail_account(client, _TID_MIN + 6)
    resp = await client.delete(f"{ME}/email", headers=auth_headers(token))
    assert (resp.status_code, resp.json()["error"]) == (409, "last_sign_in_method")
    assert (await _row(uid)).email == band_email(_TID_MIN + 6)


# ===========================================================================
# The password
# ===========================================================================


async def test_setting_the_first_password(client: AsyncClient) -> None:
    n = _TID_MIN + 7
    token, _ = await _tg_account(client, n, email=True)
    weak = await client.put(
        f"{ME}/password",
        json={"password": "short"},
        headers=auth_headers(token),
    )
    assert (weak.status_code, weak.json()["error"]) == (422, "password_too_short")
    ok = await client.put(
        f"{ME}/password",
        json={"password": PW},
        headers=auth_headers(token),
    )
    assert ok.status_code == 204, ok.text
    me = await client.get(ME, headers=auth_headers(token))
    assert me.json()["has_password"] is True
    twice = await client.put(
        f"{ME}/password",
        json={"password": NEW_PW},
        headers=auth_headers(token),
    )
    assert (twice.status_code, twice.json()["error"]) == (409, "password_set")


async def test_no_password_without_an_address(client: AsyncClient) -> None:
    token, uid = await _tg_account(client, _TID_MIN + 8)
    resp = await client.put(
        f"{ME}/password",
        json={"password": PW},
        headers=auth_headers(token),
    )
    assert (resp.status_code, resp.json()["error"]) == (409, "email_required")
    assert (await _row(uid)).password_hash is None


async def _change(client: AsyncClient, token: str, current: str, new: str):
    return await client.post(
        f"{ME}/password/change",
        json={"current": current, "new": new},
        headers=auth_headers(token),
    )


async def test_changing_the_password_closes_the_other_sessions_and_writes(
    client: AsyncClient,
) -> None:
    n = _TID_MIN + 9
    current, uid = await _mail_account(client, n)
    others = [
        (
            await client.post(
                "/api/v1/auth/email/login",
                json={"address": band_email(n), "password": PW},
            )
        ).json()["session_token"]
        for _ in range(2)
    ]
    resp = await _change(client, current, PW, NEW_PW)
    assert resp.status_code == 200, resp.text
    assert resp.json() == {"closed": 2}
    assert await _alive(client, current)
    for token in others:
        assert not await _alive(client, token)
    letters = (
        (
            await fresh_execute(
                select(OutboxEvent.payload).where(
                    OutboxEvent.event_type == "notification_request",
                    OutboxEvent.payload["type"].astext == "account.password_changed",
                    OutboxEvent.payload["target_value"].astext == str(uid),
                )
            )
        )
        .scalars()
        .all()
    )
    assert len(letters) == 1
    for pw, status in ((NEW_PW, 200), (PW, 401)):
        signed = await client.post(
            "/api/v1/auth/email/login",
            json={"address": band_email(n), "password": pw},
        )
        assert signed.status_code == status


@pytest.mark.parametrize(
    ("current", "new", "error"),
    [
        (NEW_PW, "copper-lantern-99-dawn", "current_password_wrong"),
        (PW, "short", "password_too_short"),
    ],
    ids=["wrong-current", "weak-new"],
)
async def test_a_refused_change_changes_nothing(
    client: AsyncClient, current: str, new: str, error: str
) -> None:
    n = _TID_MIN + 10
    token, _ = await _mail_account(client, n)
    other = (
        await client.post(
            "/api/v1/auth/email/login",
            json={"address": band_email(n), "password": PW},
        )
    ).json()["session_token"]
    resp = await _change(client, token, current, new)
    assert (resp.status_code, resp.json()["error"]) == (422, error)
    assert await _alive(client, other)
    signed = await client.post(
        "/api/v1/auth/email/login",
        json={"address": band_email(n), "password": PW},
    )
    assert signed.status_code == 200


async def test_no_change_without_a_password(client: AsyncClient) -> None:
    token, _ = await _tg_account(client, _TID_MIN + 11, email=True)
    resp = await _change(client, token, PW, NEW_PW)
    assert (resp.status_code, resp.json()["error"]) == (409, "no_password")


async def test_the_current_password_has_a_limit(client: AsyncClient) -> None:
    token, _ = await _mail_account(client, _TID_MIN + 12)
    for _ in range(account.CHANGE_LIMIT_PER_ACCOUNT):
        await _change(client, token, NEW_PW, "copper-lantern-99-dawn")
    over = await _change(client, token, PW, NEW_PW)
    assert over.status_code == 429


# ===========================================================================
# Telegram
# ===========================================================================


async def _link_start(client: AsyncClient, token: str) -> httpx.Response:
    return await client.post(
        f"{ME}/telegram/start",
        json={"mark": MARK},
        headers=auth_headers(token),
    )


async def _link_complete(
    client: AsyncClient, token: str, state: str, tid: int, mark: str = MARK
) -> httpx.Response:
    return await client.post(
        f"{ME}/telegram/complete",
        json={"code": f"tg-{tid}", "state": state, "mark": mark},
        headers=auth_headers(token),
    )


async def test_linking_telegram_to_an_account_without_one(
    client: AsyncClient, telegram: FakeTelegram
) -> None:
    n = _TID_MIN + 13
    token, uid = await _mail_account(client, n)
    started = await _link_start(client, token)
    assert started.status_code == 200, started.text
    resp = await _link_complete(client, token, started.json()["state"], n)
    assert resp.status_code == 200, resp.text
    assert resp.json()["telegram_id"] == n
    assert (await _row(uid)).telegram_id == n
    assert (await _snapshots(uid))[-1]["telegram_id"] == n
    # The Mini App now signs in to THIS account.
    again = await login_user(client, telegram_id=n)
    assert again["user"]["id"] == str(uid)


async def test_a_telegram_of_another_account_is_refused(
    client: AsyncClient, telegram: FakeTelegram
) -> None:
    n = _TID_MIN + 14
    await _tg_account(client, n)
    token, uid = await _mail_account(client, n + 1)
    state = (await _link_start(client, token)).json()["state"]
    resp = await _link_complete(client, token, state, n)
    assert (resp.status_code, resp.json()["error"]) == (409, "telegram_taken")
    assert (await _row(uid)).telegram_id is None


async def test_an_account_with_telegram_cannot_start_a_link(
    client: AsyncClient, telegram: FakeTelegram
) -> None:
    token, _ = await _tg_account(client, _TID_MIN + 15)
    resp = await _link_start(client, token)
    assert (resp.status_code, resp.json()["error"]) == (409, "telegram_set")


async def test_a_link_state_is_its_accounts_and_no_sign_in(
    client: AsyncClient, telegram: FakeTelegram
) -> None:
    """Another account's state, a foreign mark, and the same state handed
    to the browser sign-in: refused, nothing linked or created."""
    n = _TID_MIN + 16
    token, uid = await _mail_account(client, n)
    other_token, other = await _mail_account(client, n + 1)

    state = (await _link_start(client, token)).json()["state"]
    foreign = await _link_complete(client, other_token, state, n)
    assert (foreign.status_code, foreign.json()["error"]) == (400, "login_expired")

    state = (await _link_start(client, token)).json()["state"]
    wrong_mark = await _link_complete(client, token, state, n, mark=OTHER_MARK)
    assert (wrong_mark.status_code, wrong_mark.json()["error"]) == (
        400,
        "login_foreign",
    )

    state = (await _link_start(client, token)).json()["state"]
    as_sign_in = await client.post(
        "/api/v1/auth/telegram/browser/complete",
        json={"code": f"tg-{n}", "state": state, "mark": MARK},
    )
    assert (as_sign_in.status_code, as_sign_in.json()["error"]) == (
        400,
        "login_expired",
    )
    assert (await _row(uid)).telegram_id is None
    assert (await _row(other)).telegram_id is None
    assert (
        await fresh_execute(select(User.id).where(User.telegram_id == n))
    ).first() is None


async def test_unlinking_telegram_needs_the_address_and_a_password(
    client: AsyncClient,
) -> None:
    n = _TID_MIN + 17
    ok_token, ok = await _tg_account(client, n, email=True, password=True)
    resp = await client.delete(f"{ME}/telegram", headers=auth_headers(ok_token))
    assert resp.status_code == 200, resp.text
    assert (await _row(ok)).telegram_id is None
    assert (await _snapshots(ok))[-1]["telegram_id"] is None

    for k, kw in ((1, {"email": True}), (2, {})):
        token, uid = await _tg_account(client, n + k, **kw)
        refused = await client.delete(f"{ME}/telegram", headers=auth_headers(token))
        assert (refused.status_code, refused.json()["error"]) == (
            409,
            "last_sign_in_method",
        )
        assert (await _row(uid)).telegram_id == n + k

    mail_token, _ = await _mail_account(client, n + 3)
    none = await client.delete(f"{ME}/telegram", headers=auth_headers(mail_token))
    assert (none.status_code, none.json()["error"]) == (404, "no_telegram")


async def test_both_ways_removed_at_once_leave_one(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The two removals race on one account. The address removal is held
    AFTER its decision and write, while its transaction is open; the
    Telegram removal comes in then. With the row lock it waits, reads the
    committed result and refuses (the last way in); without it, it would
    decide on the row as it was and both would pass."""
    n = _TID_MIN + 18
    token, uid = await _tg_account(client, n, email=True, password=True)
    paused, release = asyncio.Event(), asyncio.Event()
    real_emit = account.emit_user_upserted

    async def held_emit(session, user):
        if not paused.is_set():
            paused.set()
            await release.wait()
        return await real_emit(session, user)

    monkeypatch.setattr(account, "emit_user_upserted", held_emit)
    first = asyncio.create_task(
        client.delete(f"{ME}/email", headers=auth_headers(token))
    )
    await asyncio.wait_for(paused.wait(), timeout=10)
    second = asyncio.create_task(
        client.delete(f"{ME}/telegram", headers=auth_headers(token))
    )
    await asyncio.sleep(0.5)
    release.set()
    a, b = await asyncio.gather(first, second)
    assert (a.status_code, b.status_code) == (200, 409), (a.text, b.text)
    assert b.json()["error"] == "last_sign_in_method"
    row = await _row(uid)
    assert row.telegram_id == n
    assert row.email is None


async def test_a_link_over_a_telegram_linked_meanwhile_is_refused(
    client: AsyncClient, telegram: FakeTelegram
) -> None:
    """Two links started before either finished: the second finds the
    account already holding a Telegram and writes nothing over it."""
    n = _TID_MIN + 19
    token, uid = await _mail_account(client, n)
    first = (await _link_start(client, token)).json()["state"]
    second = (await _link_start(client, token)).json()["state"]
    assert (await _link_complete(client, token, first, n)).status_code == 200
    resp = await _link_complete(client, token, second, n + 20)
    assert (resp.status_code, resp.json()["error"]) == (409, "telegram_set")
    assert (await _row(uid)).telegram_id == n
