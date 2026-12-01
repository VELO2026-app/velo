# =============================================================================
# VELO -- Tests: the outside channels in the notification settings (BE-276)
# =============================================================================
#
# telegram_id band: 72200-72219. Addresses: band_email of the same numbers.
#
# BAND PROVENANCE. On 2026-11-30 72200-72219 opened the free window
# 72200-72769 of free_windows() over ALLOWED_SPACE.
#
# comms is cut at the proxy's seam (comms_proxy.router.comms_request), as in
# test_comms_t1.py; its answers have the v4.4 shape (section 6): `channels`
# lists BOTH outside channels for everyone.
#
# What is pinned (comms_proxy/router.py, CHANNELS):
#   - the screen sees only the channels the person has an address on --
#     Telegram with a telegram_id, email with a confirmed address while
#     login_email is on;
#   - a write is partial; a channel without an address is refused either
#     way (422 channel_unavailable) and nothing reaches comms; in_app and
#     unknown names are refused by the model; everything outside may go off;
#   - comms' own refusal (409 recipient_deleted) comes through as it is.
# =============================================================================

from collections.abc import AsyncGenerator
from unittest.mock import AsyncMock, patch
from uuid import UUID

import pytest
from fastapi import HTTPException
from httpx import AsyncClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.database import get_session_factory
from tests.helpers import auth_headers, band_email, full_cleanup_range, login_user

_TID_MIN = 72200
_TID_MAX = 72219

PREFS = "/api/v1/notifications/prefs"
_SEAM = "app.modules.comms_proxy.router.comms_request"


def _answer(**channels: bool) -> dict:
    return {
        "categories": {"bookings": True},
        "channels": {"email": True, "telegram": True, **channels},
        "schedule": None,
        "timezone": "Europe/Berlin",
    }


@pytest.fixture(autouse=True)
async def cleanup(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    await full_cleanup_range(db_session, _TID_MIN, _TID_MAX, delete_users=True)
    await db_session.commit()
    yield
    await full_cleanup_range(db_session, _TID_MIN, _TID_MAX, delete_users=True)
    await db_session.commit()


async def _person(client: AsyncClient, n: int, *, email: bool) -> dict:
    data = await login_user(client, telegram_id=n)
    if email:
        async with get_session_factory()() as s:
            await s.execute(
                text(
                    "UPDATE users SET email = :e, email_verified_at = now()"
                    " WHERE id = :id"
                ),
                {"e": band_email(n), "id": UUID(data["user"]["id"])},
            )
            await s.commit()
    return auth_headers(data["session_token"])


async def _mail_only(client: AsyncClient, n: int) -> dict:
    """A person without Telegram: a Telegram account whose Telegram goes."""
    headers = await _person(client, n, email=True)
    async with get_session_factory()() as s:
        await s.execute(
            text("UPDATE users SET telegram_id = NULL WHERE telegram_id = :t"),
            {"t": n},
        )
        await s.commit()
    return headers


# ===========================================================================
# GET
# ===========================================================================


@pytest.mark.parametrize(
    ("who", "expected"),
    [
        ("telegram", {"telegram": True}),
        ("both", {"email": True, "telegram": False}),
        ("email", {"email": True}),
    ],
)
async def test_the_screen_sees_the_channels_the_person_has(
    client: AsyncClient, who: str, expected: dict
) -> None:
    n = _TID_MIN + {"telegram": 1, "both": 2, "email": 3}[who]
    if who == "email":
        headers = await _mail_only(client, n)
    else:
        headers = await _person(client, n, email=who == "both")
    seam = AsyncMock(return_value=_answer(telegram=who != "both"))
    with patch(_SEAM, seam):
        resp = await client.get(PREFS, headers=headers)
    assert resp.status_code == 200, resp.text
    assert resp.json()["channels"] == expected
    # Pair: the rest of comms' answer is untouched.
    assert resp.json()["categories"] == {"bookings": True}


async def test_email_hides_while_the_instance_has_no_email(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    headers = await _person(client, _TID_MIN + 4, email=True)
    monkeypatch.setattr(settings, "option_login_email", False)
    with patch(_SEAM, AsyncMock(return_value=_answer())):
        resp = await client.get(PREFS, headers=headers)
    assert resp.json()["channels"] == {"telegram": True}


# ===========================================================================
# PUT
# ===========================================================================


async def test_a_switch_goes_to_comms_partial_and_comes_back_filtered(
    client: AsyncClient,
) -> None:
    headers = await _person(client, _TID_MIN + 5, email=False)
    seam = AsyncMock(return_value=_answer(telegram=False))
    with patch(_SEAM, seam):
        resp = await client.put(
            PREFS, headers=headers, json={"channels": {"telegram": False}}
        )
    assert resp.status_code == 200, resp.text
    method, path = seam.call_args.args
    assert (method, path.endswith("/preferences")) == ("PATCH", True)
    assert seam.call_args.kwargs["json"] == {"channels": {"telegram": False}}
    assert resp.json()["channels"] == {"telegram": False}


async def test_every_outside_channel_may_go_off(client: AsyncClient) -> None:
    headers = await _person(client, _TID_MIN + 6, email=True)
    seam = AsyncMock(return_value=_answer(email=False, telegram=False))
    with patch(_SEAM, seam):
        resp = await client.put(
            PREFS,
            headers=headers,
            json={"channels": {"telegram": False, "email": False}},
        )
    assert resp.status_code == 200
    assert seam.call_args.kwargs["json"]["channels"] == {
        "telegram": False,
        "email": False,
    }


@pytest.mark.parametrize("on", [False, True], ids=["off", "on"])
async def test_a_channel_without_an_address_is_refused_either_way(
    client: AsyncClient, on: bool
) -> None:
    headers = await _person(client, _TID_MIN + 7, email=False)
    seam = AsyncMock(return_value=_answer())
    with patch(_SEAM, seam):
        resp = await client.put(
            PREFS,
            headers=headers,
            json={"channels": {"email": on}, "categories": {"bookings": False}},
        )
    assert resp.status_code == 422
    assert resp.json()["error"] == "channel_unavailable"
    assert resp.json()["channels"] == ["email"]
    seam.assert_not_called()  # nothing of the PATCH is written


@pytest.mark.parametrize("name", ["in_app", "sms"])
async def test_no_switch_for_the_bell_or_an_unknown_name(
    client: AsyncClient, name: str
) -> None:
    headers = await _person(client, _TID_MIN + 8, email=True)
    seam = AsyncMock(return_value=_answer())
    with patch(_SEAM, seam):
        resp = await client.put(
            PREFS, headers=headers, json={"channels": {name: False}}
        )
    assert resp.status_code == 422
    seam.assert_not_called()


async def test_an_empty_channels_object_writes_no_channel(
    client: AsyncClient,
) -> None:
    headers = await _person(client, _TID_MIN + 9, email=False)
    seam = AsyncMock(return_value=_answer())
    with patch(_SEAM, seam):
        resp = await client.put(
            PREFS,
            headers=headers,
            json={"channels": {}, "categories": {"bookings": True}},
        )
    assert resp.status_code == 200
    assert seam.call_args.kwargs["json"] == {"categories": {"bookings": True}}


async def test_comms_refusal_for_a_deleted_recipient_comes_through(
    client: AsyncClient,
) -> None:
    headers = await _person(client, _TID_MIN + 10, email=False)
    seam = AsyncMock(
        side_effect=HTTPException(
            status_code=409, detail={"error": "recipient_deleted"}
        )
    )
    with patch(_SEAM, seam):
        resp = await client.put(
            PREFS, headers=headers, json={"channels": {"telegram": True}}
        )
    assert resp.status_code == 409
