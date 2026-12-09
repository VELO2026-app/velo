# =============================================================================
# VELO -- BE-312: the top-up invoice of velpay -- issued, signed, shown
# =============================================================================
# Band 79560-79599 (a free window after test_be248_invoices.py,
# telegram_id_bands.py).
#
# What is under test -- the table of states of BE-312's gate, a test per
# row, and its three axes:
#   1. POST /api/v1/payments/topup: the body, the Idempotency-Key, the
#      stored profile (none, another currency, no channel, limits), one
#      invoice per press -- repeated, after the invoice moved on, at once
#      by two requests; the person's language;
#   2. the token: checked by velpay's own procedure (velpay v0.4.0,
#      backend/app/invoices.py `verify`, repeated below from its body);
#   3. GET /api/v1/payments/topup/options from the stored profile;
#   4. GET /api/v1/payments/topup/{invoice_id}: one's own, another's, none;
#   5. the option off; the pay domain of Settings.
# =============================================================================

import base64
import binascii
import hashlib
import hmac
import json
import re
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
import yaml
from httpx import AsyncClient
from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.database import get_session_factory
from app.modules.users.models import User
from app.modules.velpay import invoices as invoices_module
from app.modules.velpay.models import PROFILE_ROW, TopupInvoice, VelpayProfile
from tests.helpers import auth_headers, full_cleanup_range, login_user
from tests.school_race_harness import assert_no_deadlock, race
from tests.settings_instance import build_settings

BAND_MIN, BAND_MAX = 79560, 79599

_PERSON = BAND_MIN
_OTHER = BAND_MIN + 1

TOPUP_URL = "/api/v1/payments/topup"
OPTIONS_URL = "/api/v1/payments/topup/options"
BACKEND = Path(__file__).resolve().parents[1]


# ---------------------------------------------------------------------------
# velpay's check of a token -- v0.4.0, backend/app/invoices.py `verify`
# ---------------------------------------------------------------------------
# Repeated from the body of the function, check for check: one dot, both
# parts base64url without "=", a 32-byte HMAC-SHA256 of the payload STRING
# by the invoice key (as UTF-8 bytes); then UTF-8 JSON, one object, no key
# twice, exactly the seven fields, each of its type and rule.

_PART = re.compile(r"[A-Za-z0-9_-]+")
_KEY = re.compile(r"[A-Za-z0-9_-]{1,64}")
_CURRENCY = re.compile(r"[A-Z]{3}")
_LANG = re.compile(r"[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*")
_FIELDS = {"v", "key", "amount", "currency", "lang", "iat", "exp"}
_THREE_YEARS_S = 3 * 365 * 24 * 3600
_IAT_SKEW_S = 60


class RefusedError(Exception):
    pass


def _decode(part: str) -> bytes:
    if not _PART.fullmatch(part) or len(part) % 4 == 1:
        raise RefusedError("bad_signature")
    try:
        return base64.urlsafe_b64decode(part + "=" * (-len(part) % 4))
    except (binascii.Error, ValueError):
        raise RefusedError("bad_signature") from None


def _no_twice(pairs: list[tuple[str, object]]) -> dict[str, object]:
    found: dict[str, object] = {}
    for key, value in pairs:
        if key in found:
            raise RefusedError("bad_invoice")
        found[key] = value
    return found


def _whole(value: object, low: int, high: int) -> int:
    if type(value) is not int or not low <= value <= high:
        raise RefusedError("bad_invoice")
    return value


def _text(value: object, form: re.Pattern[str], longest: int) -> str:
    if not isinstance(value, str) or len(value) > longest or not form.fullmatch(value):
        raise RefusedError("bad_invoice")
    return value


def velpay_verify(token: str, secret: bytes, now: int) -> dict[str, Any]:
    if token.count(".") != 1:
        raise RefusedError("bad_signature")
    payload, signature = token.split(".")
    given = _decode(signature)
    _decode(payload)
    expected = hmac.new(secret, payload.encode("ascii"), hashlib.sha256).digest()
    if len(given) != 32 or not hmac.compare_digest(given, expected):
        raise RefusedError("bad_signature")
    try:
        document = json.loads(
            _decode(payload).decode("utf-8"), object_pairs_hook=_no_twice
        )
    except (UnicodeDecodeError, ValueError):
        raise RefusedError("bad_invoice") from None
    if not isinstance(document, dict) or set(document) != _FIELDS:
        raise RefusedError("bad_invoice")
    _whole(document["v"], 1, 1)
    _text(document["key"], _KEY, 64)
    _whole(document["amount"], 1, 2**63 - 1)
    _text(document["currency"], _CURRENCY, 3)
    _text(document["lang"], _LANG, 35)
    iat = _whole(document["iat"], 0, now + _IAT_SKEW_S)
    _whole(document["exp"], iat + 1, iat + _THREE_YEARS_S)
    return document


def token_of(url: str) -> str:
    page, token = url.split("#", 1)
    assert page == settings.velpay_page_url
    return token


# ---------------------------------------------------------------------------
# The database
# ---------------------------------------------------------------------------


@pytest.fixture(autouse=True)
async def _clean(db_session: AsyncSession):
    # The shared cleanup rolls back what came before it (helpers.py, H-R1):
    # the profile is wiped after it, in the same transaction.
    await full_cleanup_range(db_session, BAND_MIN, BAND_MAX, delete_users=True)
    await db_session.execute(delete(VelpayProfile))
    await db_session.commit()
    yield
    await full_cleanup_range(db_session, BAND_MIN, BAND_MAX, delete_users=True)
    await db_session.execute(delete(VelpayProfile))
    await db_session.commit()


def profile_body(**over: Any) -> dict[str, Any]:
    body: dict[str, Any] = {
        "currency": settings.currency.upper(),
        "min": 100,
        "max": 14999900,
        "external_hosts": ["pay.agent.example"],
        "channels": [
            {
                "id": "card",
                "kind": "card",
                "direction": "topup",
                "min": 100,
                "max": 14999900,
                "fee": {"percent": "1.5", "fixed": 30, "payer": "person"},
            }
        ],
    }
    body.update(over)
    return body


async def store_profile(data: dict[str, Any] | None = None) -> None:
    """The profile as the feed stores it (velpay/facts.py)."""
    async with get_session_factory()() as session:
        session.add(VelpayProfile(id=PROFILE_ROW, data=data or profile_body()))
        await session.commit()


async def person(
    client: AsyncClient, tid: int = _PERSON
) -> tuple[UUID, dict[str, str]]:
    made = await login_user(client, tid)
    return UUID(made["user"]["id"]), auth_headers(made["session_token"])


def press(headers: dict[str, str], key: str = "press-1") -> dict[str, str]:
    return {**headers, "Idempotency-Key": key}


async def rows(user_id: UUID) -> list[TopupInvoice]:
    async with get_session_factory()() as session:
        return list(
            (
                await session.execute(
                    select(TopupInvoice).where(TopupInvoice.user_id == user_id)
                )
            ).scalars()
        )


async def set_status(invoice_id: UUID, status: str, code: str | None = None) -> None:
    values: dict[str, Any] = {"status": status, "last_code": code}
    if status == "paid":
        values.update(paid_at=func.now(), paid_fact_id=uuid4())
    async with get_session_factory()() as session:
        await session.execute(
            update(TopupInvoice).where(TopupInvoice.id == invoice_id).values(**values)
        )
        await session.commit()


async def set_language(user_id: UUID, language: str) -> None:
    async with get_session_factory()() as session:
        await session.execute(
            update(User).where(User.id == user_id).values(language=language)
        )
        await session.commit()


# ---------------------------------------------------------------------------
# 1. POST /topup -- an invoice issued
# ---------------------------------------------------------------------------


async def test_a_press_issues_one_signed_invoice(client: AsyncClient) -> None:
    await store_profile()
    user_id, headers = await person(client)

    resp = await client.post(
        TOPUP_URL, json={"amount_cents": 50000}, headers=press(headers)
    )

    assert resp.status_code == 200
    body = resp.json()
    [row] = await rows(user_id)
    assert body["invoice_id"] == str(row.id)
    assert body["status"] == "issued"
    assert body["amount_cents"] == 50000
    assert body["currency"] == settings.currency == row.currency
    assert row.idempotency_key == "press-1"
    assert row.key == f"t{row.id.hex}"
    assert body["expires_at"].startswith(row.expires_at.isoformat()[:19])

    signed = velpay_verify(
        token_of(body["url"]),
        settings.velpay_invoice_key.encode("utf-8"),
        int(row.issued_at.timestamp()),
    )
    assert signed == {
        "v": 1,
        "key": row.key,
        "amount": 50000,
        "currency": settings.currency.upper(),
        "lang": settings.default_language,
        "iat": int(row.issued_at.timestamp()),
        "exp": int(row.issued_at.timestamp()) + 86400,
    }


async def test_a_token_changed_by_one_byte_is_refused_by_velpays_check(
    client: AsyncClient,
) -> None:
    """The pair of the check: velpay's procedure is not a pass-through."""
    await store_profile()
    _, headers = await person(client)
    url = (
        await client.post(
            TOPUP_URL, json={"amount_cents": 50000}, headers=press(headers)
        )
    ).json()["url"]
    payload, signature = token_of(url).split(".")
    document = json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))
    document["amount"] = 1
    forged = (
        base64.urlsafe_b64encode(json.dumps(document).encode()).rstrip(b"=").decode()
    )
    with pytest.raises(RefusedError, match="bad_signature"):
        velpay_verify(
            f"{forged}.{signature}", settings.velpay_invoice_key.encode(), 2**40
        )
    with pytest.raises(RefusedError, match="bad_signature"):
        velpay_verify(token_of(url), b"another key", 2**40)


@pytest.mark.parametrize(
    ("language", "lang"),
    [
        ("ru", "ru"),
        ("uk", "uk"),
        ("uk-UA", "uk"),
        ("UK", "uk"),
        ("de", None),
        ("", None),
    ],
)
async def test_the_page_speaks_the_persons_language_on_this_instance(
    client: AsyncClient,
    language: str,
    lang: str | None,
) -> None:
    """settings.language_of (BE-196): a language the instance has, else its
    default -- never a tag the instance does not show."""
    await store_profile()
    user_id, headers = await person(client)
    await set_language(user_id, language)
    await client.post(TOPUP_URL, json={"amount_cents": 50000}, headers=press(headers))
    [row] = await rows(user_id)
    assert row.lang == (lang or settings.default_language)


@pytest.mark.parametrize("amount", [100, 14999900])
async def test_an_amount_on_the_limits_is_issued(
    client: AsyncClient, amount: int
) -> None:
    await store_profile()
    _, headers = await person(client)
    resp = await client.post(
        TOPUP_URL, json={"amount_cents": amount}, headers=press(headers)
    )
    assert resp.status_code == 200


@pytest.mark.parametrize("amount", [99, 14999901])
async def test_an_amount_outside_the_limits_is_refused(
    client: AsyncClient,
    amount: int,
) -> None:
    await store_profile()
    user_id, headers = await person(client)
    resp = await client.post(
        TOPUP_URL, json={"amount_cents": amount}, headers=press(headers)
    )
    assert resp.status_code == 422
    assert resp.json()["error"] == "amount_out_of_range"
    assert (resp.json()["min_cents"], resp.json()["max_cents"]) == (100, 14999900)
    assert await rows(user_id) == []


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"amount_cents": None},
        {"amount_cents": "500"},
        {"amount_cents": 500.0},
        {"amount_cents": 500.5},
        {"amount_cents": True},
        {"amount_cents": 0},
        {"amount_cents": -1},
        {"amount_cents": 2_147_483_648},
    ],
)
async def test_a_malformed_amount_is_422_and_writes_nothing(
    client: AsyncClient,
    body: dict[str, Any],
) -> None:
    await store_profile()
    user_id, headers = await person(client)
    resp = await client.post(TOPUP_URL, json=body, headers=press(headers))
    assert resp.status_code == 422
    assert await rows(user_id) == []


@pytest.mark.parametrize("key", [None, "", "   ", "x" * 201])
async def test_a_press_without_a_valid_key_is_refused(
    client: AsyncClient,
    key: str | None,
) -> None:
    await store_profile()
    user_id, headers = await person(client)
    sent = headers if key is None else {**headers, "Idempotency-Key": key}
    resp = await client.post(TOPUP_URL, json={"amount_cents": 50000}, headers=sent)
    assert resp.status_code == 422
    assert resp.json()["error"] == "idempotency_key_invalid"
    assert await rows(user_id) == []


async def test_a_key_of_200_characters_is_taken(client: AsyncClient) -> None:
    """The pair of 201."""
    await store_profile()
    user_id, headers = await person(client)
    key = "x" * 200
    resp = await client.post(
        TOPUP_URL, json={"amount_cents": 500}, headers=press(headers, key)
    )
    assert resp.status_code == 200
    [row] = await rows(user_id)
    assert row.idempotency_key == key


async def test_no_profile_is_no_payment_service(client: AsyncClient) -> None:
    user_id, headers = await person(client)
    resp = await client.post(
        TOPUP_URL, json={"amount_cents": 500}, headers=press(headers)
    )
    assert resp.status_code == 503
    assert resp.json()["error"] == "no_payment_service"
    assert await rows(user_id) == []


@pytest.mark.parametrize("currency", ["GBP", "lower"])
async def test_a_profile_in_another_currency_is_no_payment_service(
    client: AsyncClient,
    currency: str,
) -> None:
    """velpay's profile is in upper case; the instance's currency in lower
    case is not it either."""
    code = settings.currency if currency == "lower" else currency
    await store_profile(profile_body(currency=code))
    user_id, headers = await person(client)
    resp = await client.post(
        TOPUP_URL, json={"amount_cents": 500}, headers=press(headers)
    )
    assert resp.status_code == 503
    assert resp.json()["error"] == "no_payment_service"
    assert await rows(user_id) == []


@pytest.mark.parametrize(
    "limits",
    [
        {"min": None, "max": None, "channels": []},
        {"min": None},
        {"max": None},
    ],
)
async def test_no_channel_now_is_no_payment_method(
    client: AsyncClient,
    limits: dict[str, Any],
) -> None:
    """min or max null (contract 4.7): no amount can be taken now."""
    await store_profile(profile_body(**limits))
    user_id, headers = await person(client)
    resp = await client.post(
        TOPUP_URL, json={"amount_cents": 500}, headers=press(headers)
    )
    assert resp.status_code == 503
    assert resp.json()["error"] == "no_payment_method"
    assert await rows(user_id) == []


async def test_option_off_is_404(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    await store_profile()
    user_id, headers = await person(client)
    monkeypatch.setattr(settings, "option_payments", False)
    for resp in (
        await client.post(
            TOPUP_URL, json={"amount_cents": 500}, headers=press(headers)
        ),
        await client.get(OPTIONS_URL, headers=headers),
        await client.get(f"{TOPUP_URL}/{uuid4()}", headers=headers),
    ):
        assert resp.status_code == 404
    assert await rows(user_id) == []


async def test_without_a_session_is_401(client: AsyncClient) -> None:
    await store_profile()
    resp = await client.post(
        TOPUP_URL, json={"amount_cents": 500}, headers={"Idempotency-Key": "k"}
    )
    assert resp.status_code == 401


# ---------------------------------------------------------------------------
# One invoice per press
# ---------------------------------------------------------------------------


async def test_the_same_press_again_is_the_same_invoice(client: AsyncClient) -> None:
    await store_profile()
    user_id, headers = await person(client)
    first, second = [
        await client.post(TOPUP_URL, json={"amount_cents": 500}, headers=press(headers))
        for _ in range(2)
    ]
    assert first.status_code == second.status_code == 200
    assert first.json() == second.json()
    assert len(await rows(user_id)) == 1


@pytest.mark.parametrize(
    ("status", "code"),
    [("paid", None), ("expired", None), ("refused", "no_method")],
)
async def test_the_same_press_after_the_invoice_moved_on_is_that_invoice(
    client: AsyncClient,
    status: str,
    code: str | None,
) -> None:
    """A new invoice needs a new key; the old key names the old invoice in
    whatever state the feed left it -- even with no profile stored now."""
    await store_profile()
    user_id, headers = await person(client)
    first = (
        await client.post(TOPUP_URL, json={"amount_cents": 500}, headers=press(headers))
    ).json()
    await set_status(UUID(first["invoice_id"]), status, code)
    async with get_session_factory()() as session:
        await session.execute(delete(VelpayProfile))
        await session.commit()

    again = await client.post(
        TOPUP_URL, json={"amount_cents": 500}, headers=press(headers)
    )

    assert again.status_code == 200
    assert again.json() == {**first, "status": status}
    assert len(await rows(user_id)) == 1


async def test_the_same_key_with_another_amount_is_a_conflict(
    client: AsyncClient,
) -> None:
    await store_profile()
    user_id, headers = await person(client)
    await client.post(TOPUP_URL, json={"amount_cents": 500}, headers=press(headers))
    resp = await client.post(
        TOPUP_URL, json={"amount_cents": 600}, headers=press(headers)
    )
    assert resp.status_code == 409
    assert resp.json()["error"] == "idempotency_conflict"
    [row] = await rows(user_id)
    assert row.amount_cents == 500


async def test_a_new_key_is_a_new_invoice(client: AsyncClient) -> None:
    await store_profile()
    user_id, headers = await person(client)
    for key in ("press-1", "press-2"):
        await client.post(
            TOPUP_URL, json={"amount_cents": 500}, headers=press(headers, key)
        )
    assert len({row.key for row in await rows(user_id)}) == 2


async def test_the_same_key_of_two_people_is_two_invoices(client: AsyncClient) -> None:
    await store_profile()
    one, one_headers = await person(client, _PERSON)
    two, two_headers = await person(client, _OTHER)
    a = await client.post(
        TOPUP_URL, json={"amount_cents": 500}, headers=press(one_headers)
    )
    b = await client.post(
        TOPUP_URL, json={"amount_cents": 700}, headers=press(two_headers)
    )
    assert (a.status_code, b.status_code) == (200, 200)
    assert a.json()["invoice_id"] != b.json()["invoice_id"]
    assert len(await rows(one)) == len(await rows(two)) == 1


async def test_two_presses_at_once_are_one_invoice(
    client: AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The holder has written its row and stands in its transaction; the
    rival waits on the person's key, then reads the holder's row."""
    await store_profile()
    user_id, _ = await person(client)

    def call(session: AsyncSession):
        return invoices_module.issue(
            session,
            user_id=user_id,
            language="en",
            amount_cents=500,
            idempotency_key="press-1",
        )

    result = await race(
        monkeypatch,
        holder=call,
        pause_in=(invoices_module, "_insert"),
        pause="after",
        rival=call,
    )
    assert_no_deadlock(result)
    assert result.rival_waited
    assert result.holder.committed and result.rival.committed
    assert result.holder.result.id == result.rival.result.id
    assert len(await rows(user_id)) == 1


# ---------------------------------------------------------------------------
# 3. GET /topup/options
# ---------------------------------------------------------------------------


async def test_the_options_are_the_stored_profiles(client: AsyncClient) -> None:
    other_direction = {
        **profile_body()["channels"][0],
        "id": "out",
        "direction": "withdraw",
    }
    second = {
        **profile_body()["channels"][0],
        "id": "qr",
        "kind": "qr",
        "min": None,
        "max": 5000,
    }
    await store_profile(
        profile_body(channels=[profile_body()["channels"][0], other_direction, second])
    )
    _, headers = await person(client)
    resp = await client.get(OPTIONS_URL, headers=headers)
    assert resp.status_code == 200
    assert resp.json() == {
        "currency": settings.currency,
        "min_cents": 100,
        "max_cents": 14999900,
        "channels": [
            {
                "id": "card",
                "kind": "card",
                "min_cents": 100,
                "max_cents": 14999900,
                "fee": {"percent": "1.5", "fixed_cents": 30, "payer": "person"},
            },
            {
                "id": "qr",
                "kind": "qr",
                "min_cents": None,
                "max_cents": 5000,
                "fee": {"percent": "1.5", "fixed_cents": 30, "payer": "person"},
            },
        ],
        "external_hosts": ["pay.agent.example"],
    }


async def test_no_channel_now_is_an_answer_not_a_refusal(client: AsyncClient) -> None:
    await store_profile(
        profile_body(min=None, max=None, channels=[], external_hosts=[])
    )
    _, headers = await person(client)
    resp = await client.get(OPTIONS_URL, headers=headers)
    assert resp.status_code == 200
    assert resp.json() == {
        "currency": settings.currency,
        "min_cents": None,
        "max_cents": None,
        "channels": [],
        "external_hosts": [],
    }


@pytest.mark.parametrize("currency", [None, "GBP"])
async def test_no_profile_or_another_currency_is_no_payment_service(
    client: AsyncClient,
    currency: str | None,
) -> None:
    """A refusal by code, not empty limits."""
    if currency is not None:
        await store_profile(profile_body(currency=currency))
    _, headers = await person(client)
    resp = await client.get(OPTIONS_URL, headers=headers)
    assert resp.status_code == 503
    assert resp.json()["error"] == "no_payment_service"


# ---------------------------------------------------------------------------
# 4. GET /topup/{invoice_id}
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("status", "code"),
    [
        ("issued", None),
        ("issued", "declined"),
        ("paid", None),
        ("expired", None),
        ("refused", "no_method"),
    ],
)
async def test_ones_own_invoice_is_shown_in_its_state(
    client: AsyncClient,
    status: str,
    code: str | None,
) -> None:
    await store_profile()
    _, headers = await person(client)
    issued = (
        await client.post(TOPUP_URL, json={"amount_cents": 500}, headers=press(headers))
    ).json()
    await set_status(UUID(issued["invoice_id"]), status, code)
    resp = await client.get(f"{TOPUP_URL}/{issued['invoice_id']}", headers=headers)
    assert resp.status_code == 200
    assert resp.json() == {
        "invoice_id": issued["invoice_id"],
        "status": status,
        "last_code": code,
        "amount_cents": 500,
        "currency": settings.currency,
    }


async def test_anothers_invoice_is_not_found_as_a_missing_one(
    client: AsyncClient,
) -> None:
    await store_profile()
    _, one = await person(client, _PERSON)
    _, two = await person(client, _OTHER)
    issued = (
        await client.post(TOPUP_URL, json={"amount_cents": 500}, headers=press(one))
    ).json()
    for invoice_id in (issued["invoice_id"], str(uuid4())):
        resp = await client.get(f"{TOPUP_URL}/{invoice_id}", headers=two)
        assert resp.status_code == 404
        assert resp.json()["error"] == "topup_invoice_not_found"


async def test_an_id_that_is_not_a_uuid_is_422(client: AsyncClient) -> None:
    _, headers = await person(client)
    resp = await client.get(f"{TOPUP_URL}/not-a-uuid", headers=headers)
    assert resp.status_code == 422


# ---------------------------------------------------------------------------
# 5. Settings: the domain of velpay's page
# ---------------------------------------------------------------------------


def test_the_page_is_the_root_of_the_pay_domain(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    s = build_settings(monkeypatch, domain_pay="Pay.Example.COM")
    assert s.velpay_page_url == "https://pay.example.com/"


@pytest.mark.parametrize(
    "value",
    ["https://pay.example.com", "pay.example.com/", "pay.example.com:443", ""],
)
def test_a_pay_domain_that_is_not_a_host_is_refused_with_payments_on(
    monkeypatch: pytest.MonkeyPatch,
    value: str,
) -> None:
    with pytest.raises(Exception, match="DOMAIN_PAY"):
        build_settings(monkeypatch, domain_pay=value)


@pytest.mark.parametrize("value", ["", "primer-switched-off"])
def test_the_pay_domain_is_not_read_with_payments_off(
    monkeypatch: pytest.MonkeyPatch,
    value: str,
) -> None:
    s = build_settings(monkeypatch, option_payments="false", domain_pay=value)
    assert not s.option_on("payments")


async def test_the_url_is_what_the_machine_gives_velpay_then_the_token(
    client: AsyncClient,
) -> None:
    """The page velo opens is the page velpay is told it is: the machine
    gives velpay VELPAY_PUBLIC_URL as https://<domains.pay><path> of
    velo's `provides` (pridem 0.1.22, stacks/seams.py product_value), path
    "/"; velo builds the same from DOMAIN_PAY -- the slash before "#"
    included."""
    primer = yaml.safe_load(
        (BACKEND.parent / "primer.yaml").read_text(encoding="utf-8")
    )
    offer = primer["provides"]["VELPAY_PUBLIC_URL"]
    machine_gives = f"https://{settings.domain_pay}{offer['path']}"
    assert machine_gives == settings.velpay_page_url
    assert machine_gives.endswith("/")

    await store_profile()
    _, headers = await person(client)
    url = (
        await client.post(TOPUP_URL, json={"amount_cents": 500}, headers=press(headers))
    ).json()["url"]
    page, token = url.split("#", 1)
    assert page == machine_gives
    assert url == f"{machine_gives}#{token}" and "/#" in url


def test_the_pay_domain_is_the_passports_domains_pay() -> None:
    """primer.yaml gives it from the passport, under payments -- the same
    domain the route of velpay's page and VELPAY_PUBLIC_URL are of."""
    primer = yaml.safe_load(
        (BACKEND.parent / "primer.yaml").read_text(encoding="utf-8")
    )
    assert primer["env"]["DOMAIN_PAY"] == {
        "source": "passport",
        "key": "domains.pay",
        "when": "payments",
    }
    assert {"name": "pay", "when": "payments"} in primer["host"]["domains"]
    assert primer["provides"]["VELPAY_PUBLIC_URL"] == {"from": "pay", "path": "/"}


# ---------------------------------------------------------------------------
# The refusal on prod is gone
# ---------------------------------------------------------------------------


def test_no_refusal_of_payments_on_prod_is_left_in_the_code(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """BE-182's ruling went whole with velpay's connection: no form of it in
    app/. The pair: a prod instance with payments on starts."""
    found = [
        str(path.relative_to(BACKEND))
        for path in (BACKEND / "app").rglob("*.py")
        if re.search(
            r"payments on prod|no payments|external Payments module"
            r"|option_payments and self\.server_role",
            path.read_text(encoding="utf-8"),
        )
    ]
    assert found == []
    s = build_settings(monkeypatch, server_role="prod", option_payments="true")
    assert s.server_role == "prod" and s.option_on("payments")
