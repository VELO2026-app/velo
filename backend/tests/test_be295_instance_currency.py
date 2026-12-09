"""BE-295 -- the instance's currency comes from the passport.

One currency per instance: `settings.currency` (params.velo.CURRENCY), from
a closed list of lowercase ISO 4217 codes (core/currency.py). A practice
has no currency of its own; the money records (purchases, withdrawals)
keep theirs, written from settings with no default, and the start refuses
a passport whose currency is not the recorded money's
(core/currency_guard.py).

The doubles, by input:
  CURRENCY       -- each code of the list passes; another code, the same
                    code in capitals, an empty and an absent value refuse.
  money records  -- none (the check passes), all in the currency (passes),
                    one in another (refused, the table and the code named),
                    several tables in other codes (each named).
  responses      -- an instance in hryvnias answers and records hryvnias for
                    the practice, the purchase preview, the purchase and the
                    withdrawal.
  seed sets      -- a practice naming a currency is refused; the core sets
                    name none.

Band: telegram_id 88860-88879 (tests/telegram_id_bands.py).
"""

import json
from collections.abc import AsyncGenerator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import UUID

import pytest
from httpx import AsyncClient
from sqlalchemy import Column, MetaData, String, Table, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import currency_guard
from app.core.config import settings
from app.core.currency import INSTANCE_CURRENCIES
from app.core.currency_guard import (
    RecordedCurrencyMismatchError,
    check_recorded_currency,
    money_tables,
)
from app.core.database import Base
from app.modules.payments.models import Purchase
from app.modules.payments.service import record_master_ledger, record_user_ledger
from app.modules.users.models import User, UserRole
from app.modules.withdrawals.models import Withdrawal
from scripts import seed_package
from tests.helpers import (
    auth_headers,
    full_cleanup_range,
    login_user,
    switch_self_to_master,
)
from tests.settings_instance import MISSING, build_settings

BAND_MIN, BAND_MAX = 88860, 88879

_MASTER = BAND_MIN
_ADMIN = BAND_MIN + 1
_STUDENT = BAND_MIN + 2

BACKEND = Path(__file__).resolve().parent.parent

# The one currency of the list that is not the suite's (ci.env CURRENCY=eur).
_OTHER = "uah"


@pytest.fixture(autouse=True)
async def _clean(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    await full_cleanup_range(db_session, BAND_MIN, BAND_MAX, delete_users=True)
    await db_session.commit()
    yield
    await full_cleanup_range(db_session, BAND_MIN, BAND_MAX, delete_users=True)
    await db_session.commit()


# ---------------------------------------------------------------------------
# 1. The passport's value
# ---------------------------------------------------------------------------


def test_the_list_is_the_two_currencies_of_the_instances() -> None:
    assert frozenset({"eur", "uah"}) == INSTANCE_CURRENCIES
    assert settings.currency != _OTHER and _OTHER in INSTANCE_CURRENCIES


@pytest.mark.parametrize("code", sorted(INSTANCE_CURRENCIES))
def test_each_currency_of_the_list_starts(
    monkeypatch: pytest.MonkeyPatch, code: str,
) -> None:
    assert build_settings(monkeypatch, currency=code).currency == code


@pytest.mark.parametrize(
    "code",
    [
        "usd",  # a real currency, not one of velo's
        "EUR",  # velo's, but not the form velo keeps (lowercase inside)
        "UAH",
        "",
        " eur",
    ],
)
def test_a_currency_off_the_list_refuses_the_start(
    monkeypatch: pytest.MonkeyPatch, code: str,
) -> None:
    with pytest.raises(ValueError, match="is not a currency of velo"):
        build_settings(monkeypatch, currency=code)


def test_no_currency_refuses_the_start(monkeypatch: pytest.MonkeyPatch) -> None:
    """No default: a passport without CURRENCY is a configuration error."""
    with pytest.raises(ValueError, match="currency"):
        build_settings(monkeypatch, currency=MISSING)


# ---------------------------------------------------------------------------
# 2. Where money keeps a currency
# ---------------------------------------------------------------------------


def test_the_money_tables_are_the_purchases_the_invoices_and_the_withdrawals() -> None:
    """The start's check reads every mapped table with a `currency` column,
    and a practice is not among them. It was purchases and withdrawals;
    BE-311's top-up invoices (velpay/models.py) are money of the instance
    too and joined, in velo's lowercase form -- an invoice in another
    currency is money recorded in it. velpay's stored profile has no column
    of the name: its currency is velpay's, not velo's money."""
    assert [t.name for t in money_tables()] == [
        "purchases",
        "topup_invoices",
        "withdrawals",
    ]
    assert "currency" not in Base.metadata.tables["practices"].c


async def test_the_schema_matches_the_models(db_session: AsyncSession) -> None:
    """After the migration: no practice currency; the money records keep a
    NOT NULL currency with no default to fall back on."""
    rows = (
        await db_session.execute(
            text(
                "SELECT table_name, is_nullable, column_default "
                "FROM information_schema.columns "
                "WHERE table_schema = current_schema() AND column_name = 'currency' "
                "AND table_name IN ('practices', 'purchases', 'withdrawals') "
                "ORDER BY table_name"
            )
        )
    ).all()
    assert [tuple(r) for r in rows] == [
        ("purchases", "NO", None),
        ("withdrawals", "NO", None),
    ]


# ---------------------------------------------------------------------------
# 3. The start's check
# ---------------------------------------------------------------------------


async def _scratch_money(
    session: AsyncSession, monkeypatch: pytest.MonkeyPatch, *codes_by_table: list[str],
) -> None:
    """Temporary money tables holding `codes`, in place of the mapped ones.

    The check is then pinned on rows this test controls: the shared database
    of the suite has other files' records in the real tables. A temp table
    lives on the session's connection, so everything stays uncommitted.
    """
    scratch = MetaData()
    tables = []
    for index, codes in enumerate(codes_by_table):
        name = f"be295_money_{index}"
        await session.execute(text(f"CREATE TEMP TABLE {name} (currency varchar(3))"))
        for code in codes:
            await session.execute(
                text(f"INSERT INTO {name} (currency) VALUES (:c)"), {"c": code},
            )
        tables.append(Table(name, scratch, Column("currency", String(3))))
    monkeypatch.setattr(currency_guard, "money_tables", lambda: tables)


async def test_no_money_recorded_starts(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch,
) -> None:
    await _scratch_money(db_session, monkeypatch, [], [])
    await check_recorded_currency(db_session)


async def test_money_in_the_passport_s_currency_starts(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch,
) -> None:
    await _scratch_money(
        db_session,
        monkeypatch,
        [settings.currency, settings.currency],
        [settings.currency],
    )
    await check_recorded_currency(db_session)


async def test_money_in_another_currency_refuses_and_names_it(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch,
) -> None:
    await _scratch_money(
        db_session, monkeypatch, [settings.currency], [settings.currency, _OTHER],
    )
    with pytest.raises(RecordedCurrencyMismatchError) as refused:
        await check_recorded_currency(db_session)
    said = str(refused.value)
    assert f"be295_money_1: {_OTHER}" in said
    assert "be295_money_0" not in said
    assert f"CURRENCY={settings.currency!r}" in said


async def test_every_table_in_another_currency_is_named(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Capitals are another code too: velo keeps the lowercase form only."""
    await _scratch_money(
        db_session, monkeypatch, [_OTHER, "usd"], [settings.currency.upper()],
    )
    with pytest.raises(RecordedCurrencyMismatchError) as refused:
        await check_recorded_currency(db_session)
    said = str(refused.value)
    assert f"be295_money_0: {_OTHER}, usd" in said
    assert f"be295_money_1: {settings.currency.upper()}" in said


async def test_a_real_withdrawal_in_another_currency_refuses(
    client: AsyncClient, db_session: AsyncSession,
) -> None:
    """The mapped tables themselves: one withdrawal of this band in another
    currency is enough, whatever the rest of the database holds."""
    person = await login_user(client, telegram_id=_STUDENT)
    db_session.add(
        Withdrawal(
            user_id=UUID(person["user"]["id"]),
            amount_cents=5000,
            fee_cents=200,
            currency=_OTHER,
        )
    )
    await db_session.commit()

    with pytest.raises(RecordedCurrencyMismatchError, match=f"withdrawals: {_OTHER}"):
        await check_recorded_currency(db_session)


# ---------------------------------------------------------------------------
# 4. A hryvnia instance answers hryvnias
# ---------------------------------------------------------------------------


async def _verified_master(client: AsyncClient, db_session: AsyncSession) -> dict:
    auth = await login_user(client, telegram_id=_MASTER, first_name="Master")
    await client.post(
        "/api/v1/masters/apply",
        json={
            "profile": {"display_name": "BE295 Master", "email": "be295@test.com"},
            "experience": {"methods": ["meditation"], "experience_years": 5},
        },
        headers=auth_headers(auth["session_token"]),
    )
    await login_user(client, telegram_id=_ADMIN, first_name="Admin")
    await db_session.execute(
        update(User).where(User.telegram_id == _ADMIN).values(role=UserRole.ADMIN.value)
    )
    await db_session.commit()
    admin = await login_user(client, telegram_id=_ADMIN, first_name="Admin")
    verified = await client.post(
        f"/api/v1/admin/masters/{auth['user']['id']}/verify",
        json={},
        headers=auth_headers(admin["session_token"]),
    )
    assert verified.status_code == 200, verified.text
    await switch_self_to_master(client, auth["session_token"])
    auth = await login_user(client, telegram_id=_MASTER, first_name="Master")
    return {"token": auth["session_token"], "user_id": auth["user"]["id"]}


def _paid_practice_body() -> dict:
    return {
        "practice_type": "live",
        "direction": "meditation",
        "difficulty": "beginner",
        "title": "BE295 paid",
        "description": "Priced in the instance's currency",
        "scheduled_at": (datetime.now(UTC) + timedelta(days=7)).isoformat(),
        "duration_minutes": 60,
        "timezone": "UTC",
        "max_participants": 10,
        "is_free": False,
        "price_cents": 1500,
    }


async def test_a_hryvnia_instance_prices_and_sells_in_hryvnias(
    client: AsyncClient, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(settings, "currency", _OTHER)
    master = await _verified_master(client, db_session)

    created = await client.post(
        "/api/v1/practices",
        json=_paid_practice_body(),
        headers=auth_headers(master["token"]),
    )
    assert created.status_code == 201, created.text
    assert created.json()["currency"] == _OTHER
    practice_id = created.json()["id"]

    detail = await client.get(
        f"/api/v1/practices/{practice_id}", headers=auth_headers(master["token"]),
    )
    assert detail.status_code == 200, detail.text
    assert detail.json()["currency"] == _OTHER

    published = await client.patch(
        f"/api/v1/practices/{practice_id}",
        json={"status": "scheduled"},
        headers=auth_headers(master["token"]),
    )
    assert published.status_code == 200, published.text
    student = await login_user(client, telegram_id=_STUDENT)
    preview = await client.post(
        f"/api/v1/practices/{practice_id}/preview-purchase",
        json={},
        headers=auth_headers(student["session_token"]),
    )
    assert preview.status_code == 200, preview.text
    assert (preview.json()["paid_cents"], preview.json()["currency"]) == (1500, _OTHER)

    await record_user_ledger(
        user_id=UUID(student["user"]["id"]),
        amount_cents=2000,
        reason="test:credit",
        session=db_session,
    )
    await db_session.commit()
    bought = await client.post(
        f"/api/v1/practices/{practice_id}/purchase",
        headers=auth_headers(student["session_token"]),
    )
    assert bought.status_code == 201, bought.text
    assert bought.json()["currency"] == _OTHER
    recorded = (
        await db_session.execute(
            select(Purchase.currency).where(Purchase.practice_id == UUID(practice_id))
        )
    ).scalars().all()
    assert recorded == [_OTHER]


async def test_a_currency_in_the_request_names_nothing(
    client: AsyncClient, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A practice has no currency to set: a client naming one does not
    change the price's currency (the key is ignored like any unknown one)."""
    monkeypatch.setattr(settings, "currency", _OTHER)
    master = await _verified_master(client, db_session)

    created = await client.post(
        "/api/v1/practices",
        json={**_paid_practice_body(), "currency": "eur"},
        headers=auth_headers(master["token"]),
    )
    assert created.status_code == 201, created.text
    assert created.json()["currency"] == _OTHER


async def test_a_hryvnia_instance_records_its_withdrawals_in_hryvnias(
    client: AsyncClient, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(settings, "currency", _OTHER)
    master = await _verified_master(client, db_session)
    await record_master_ledger(
        user_id=UUID(master["user_id"]),
        amount_cents=10_000,
        reason="test_credit",
        is_frozen=False,
        session=db_session,
    )
    await db_session.commit()
    payout = await client.patch(
        "/api/v1/masters/me/payout",
        json={
            "method": "bank_transfer",
            "details": {"iban": "UA213223130000026007233566001"},
        },
        headers=auth_headers(master["token"]),
    )
    assert payout.status_code == 200, payout.text

    asked = await client.post(
        "/api/v1/masters/me/withdraw",
        json={"amount_cents": 5000},
        headers=auth_headers(master["token"]),
    )
    assert asked.status_code == 201, asked.text
    assert asked.json()["currency"] == _OTHER

    recorded = (
        await db_session.execute(
            select(Withdrawal.currency).where(
                Withdrawal.user_id == UUID(master["user_id"])
            )
        )
    ).scalars().all()
    assert recorded == [_OTHER]


# ---------------------------------------------------------------------------
# 5. Seed sets
# ---------------------------------------------------------------------------


# The sets read here were the core's (scripts/seed_profiles/15082026.json,
# 02102026-demo.json) until BE-232 removed that directory: the sets live in
# the brands' packages now. The claim -- a set naming a currency is refused,
# and the sets the repository carries name none -- is held on the sets the
# repository still carries: the tests' own package and the e2e set.
_FIXTURE_SET = "tests/fixtures/seeds/demo.json"


def _clean_set() -> dict:
    return json.loads((BACKEND / _FIXTURE_SET).read_text())


def test_a_set_naming_a_currency_is_refused() -> None:
    data = _clean_set()
    data["practices"][0]["currency"] = "eur"
    problems = seed_package.check_set("demo", data)
    assert any("`currency`" in p and "CURRENCY" in p for p in problems), problems


@pytest.mark.parametrize(
    "path",
    [
        _FIXTURE_SET,
        "../frontend/e2e/stack/seed/e2e.json",
    ],
)
def test_the_sets_the_repository_carries_name_no_currency(path: str) -> None:
    data = json.loads((BACKEND / path).read_text())
    assert data["practices"], path
    assert seed_package.check_set(Path(path).stem, data) == []
