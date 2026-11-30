# =============================================================================
# VELO -- Tests: the letter to the old address (BE-270's tail, with BE-276)
# =============================================================================
#
# telegram_id band: 72220-72239. Addresses: band_email of the same numbers.
#
# BAND PROVENANCE. On 2026-11-30 72220-72239 opened the free window
# 72220-72769 of free_windows() over ALLOWED_SPACE.
#
# comms is BE-271's fake (FakeComms).
#
# What is pinned:
#   - core/events/notify.py: a language goes with an address target only;
#   - auth/email_login.verify_complete: A -> B sends account.email_changed
#     to A (target address), in the account's language, carrying B alone;
#     a first address, the same address again and a refused change send
#     nothing;
#   - tests/helpers.py: the band's cleanup finds a letter to a band address.
# =============================================================================

from collections.abc import AsyncGenerator
from uuid import UUID

import pytest
from httpx import AsyncClient
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_session_factory
from app.core.events.models import OutboxEvent
from app.core.events.notify import emit_notification
from app.core.redis import get_redis
from tests.helpers import (
    auth_headers,
    band_email,
    fresh_execute,
    full_cleanup_range,
    login_user,
)
from tests.test_be271_email_login import FakeComms, install_fake_comms

_TID_MIN = 72220
_TID_MAX = 72239

ME = "/api/v1/users/me"


@pytest.fixture
def fake_comms(monkeypatch: pytest.MonkeyPatch) -> FakeComms:
    return install_fake_comms(monkeypatch)


@pytest.fixture(autouse=True)
async def cleanup(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    async def clean() -> None:
        await full_cleanup_range(db_session, _TID_MIN, _TID_MAX, delete_users=True)
        await db_session.commit()
        redis = get_redis()
        for pattern in ("email_start*", "email_flow*"):
            keys = [k async for k in redis.scan_iter(match=pattern)]
            if keys:
                await redis.delete(*keys)

    await clean()
    yield
    await clean()


async def test_a_language_goes_with_an_address_only(db_session: AsyncSession) -> None:
    with pytest.raises(ValueError, match="address only"):
        await emit_notification(
            db_session,
            idempotency_key="be276-language",
            type="account.password_changed",
            target_type="user",
            target_value="00000000-0000-0000-0000-000000000000",
            title="t",
            body="b",
            language="ru",
        )


# ===========================================================================
# The letter to the old address
# ===========================================================================


async def _account(
    client: AsyncClient, n: int, *, email: str | None
) -> tuple[dict, UUID]:
    data = await login_user(client, telegram_id=n)
    uid = UUID(data["user"]["id"])
    async with get_session_factory()() as s:
        await s.execute(
            text(
                "UPDATE users SET language = 'ru', email = CAST(:e AS varchar),"
                " email_verified_at ="
                " CASE WHEN CAST(:e AS varchar) IS NULL THEN NULL ELSE now() END"
                " WHERE id = :id"
            ),
            {"e": email, "id": uid},
        )
        await s.commit()
    return auth_headers(data["session_token"]), uid


async def _confirm(client: AsyncClient, fake: FakeComms, headers: dict, address: str):
    started = await client.post(
        f"{ME}/email/start", json={"address": address}, headers=headers
    )
    assert started.status_code == 202, started.text
    return await client.post(
        f"{ME}/email/complete",
        json={"attempt": started.json()["attempt"], "code": fake.code_of(address)},
        headers=headers,
    )


async def _old_address_letters() -> list[dict]:
    rows = (
        (
            await fresh_execute(
                select(OutboxEvent.payload).where(
                    OutboxEvent.event_type == "notification_request",
                    OutboxEvent.payload["type"].astext == "account.email_changed",
                )
            )
        )
        .scalars()
        .all()
    )
    return [r for r in rows if r.get("target_value", "").endswith("tests.example.com")]


async def test_a_change_writes_to_the_old_address(
    client: AsyncClient, fake_comms: FakeComms
) -> None:
    n = _TID_MIN + 1
    old, new = band_email(n), band_email(n + 10)
    headers, _ = await _account(client, n, email=old)
    resp = await _confirm(client, fake_comms, headers, new)
    assert resp.status_code == 200, resp.text

    (letter,) = [lt for lt in await _old_address_letters() if lt["target_value"] == old]
    assert letter["target_type"] == "address"
    assert letter["language"] == "ru"
    assert letter["action_data"] == {"new_address": new}


@pytest.mark.parametrize("case", ["first-address", "same-address"])
async def test_no_mailbox_left_behind_no_letter(
    client: AsyncClient, fake_comms: FakeComms, case: str
) -> None:
    n = _TID_MIN + 2
    first = case == "first-address"
    headers, _ = await _account(client, n, email=None if first else band_email(n))
    resp = await _confirm(client, fake_comms, headers, band_email(n))
    assert resp.status_code == 200, resp.text
    assert await _old_address_letters() == []


async def test_a_refused_change_writes_nothing(
    client: AsyncClient, fake_comms: FakeComms
) -> None:
    n = _TID_MIN + 3
    await _account(client, n + 10, email=band_email(n + 10))
    headers, _ = await _account(client, n, email=band_email(n))
    resp = await _confirm(client, fake_comms, headers, band_email(n + 10))
    assert (resp.status_code, resp.json()["error"]) == (409, "email_taken")
    assert await _old_address_letters() == []


async def test_the_band_cleanup_finds_a_letter_to_a_band_address(
    db_session: AsyncSession,
) -> None:
    """A letter to an address names no user; the band's cleanup finds it
    by the address. Pair: a letter to an address outside the band stays
    (and is taken away here)."""
    for key, address in (
        ("be270-band", band_email(_TID_MIN + 5)),
        ("be270-foreign", "1@tests.example.com"),
    ):
        await emit_notification(
            db_session,
            idempotency_key=key,
            type="account.email_changed",
            target_type="address",
            target_value=address,
            title="t",
            body="b",
            action_data={"new_address": band_email(_TID_MIN + 6)},
            language="en",
        )
    await db_session.commit()

    await full_cleanup_range(db_session, _TID_MIN, _TID_MAX, delete_users=True)
    await db_session.commit()
    left = (
        (
            await fresh_execute(
                select(OutboxEvent.payload["idempotency_key"].astext).where(
                    OutboxEvent.payload["idempotency_key"].astext.like("be270-%")
                )
            )
        )
        .scalars()
        .all()
    )
    assert left == ["be270-foreign"]
    await db_session.execute(
        text(
            "DELETE FROM outbox_events"
            " WHERE payload->>'idempotency_key' = 'be270-foreign'"
        )
    )
    await db_session.commit()
