# =============================================================================
# BE-456 -- any currency with two decimals, and a test server moved from one
# to another; BE-439 -- the release of velpay in primer.lock
# =============================================================================
#
# telegram_id band: 84560-84679.
#
#   1. CURRENCY: every state of the passport's value, by the reason given;
#   2. the table of ISO 4217 against velpay's, the lock and the frontend's;
#   3. the start over recorded money, by the server's role;
#   4. the move itself through the API and the feed: the old invoice, the new
#      one, velpay's profile behind, the press repeated, velpay's own refusal
#      (the states of one fact -- test_be311_velpay_feed.py);
#   5. the migration of the held facts' reason.
# =============================================================================

import hashlib
import json
import re
from collections.abc import AsyncGenerator, Callable
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
from types import ModuleType
from typing import Any
from uuid import UUID, uuid4

import pytest
import yaml
from alembic.migration import MigrationContext
from alembic.operations import Operations
from httpx import AsyncClient
from sqlalchemy import (
    Column,
    Connection,
    MetaData,
    String,
    Table,
    delete,
    func,
    select,
    text,
)
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncSession
from structlog.testing import capture_logs

from app.core import currency_guard
from app.core.config import settings
from app.core.currency import DECIMALS, MINOR_UNITS, NOT_MONEY, currency_problem
from app.core.currency_guard import (
    RecordedCurrencyMismatchError,
    check_recorded_currency,
)
from app.core.database import get_engine, get_session_factory
from app.modules.payments.models import CompanyLedger, UserLedger
from app.modules.users.models import User
from app.modules.velpay.facts import Applied, apply_fact
from app.modules.velpay.models import (
    PROFILE_ROW,
    HeldReason,
    TopupInvoice,
    VelpayFact,
    VelpayHeldFact,
    VelpayProfile,
)
from app.modules.withdrawals.models import Withdrawal
from tests.helpers import auth_headers, full_cleanup_range, login_user
from tests.settings_instance import MISSING, build_settings
from tests.test_be312_topup_invoice import ISO4217_MONEY

BAND_MIN, BAND_MAX = 84560, 84679

# The repository's root; / in the test image, where the backend is /app and only
# the files backend/Dockerfile copies (stage test) are beside it.
_ROOT = Path(__file__).resolve().parents[2]
_REVISION = (
    Path(__file__).resolve().parents[1]
    / "migrations/versions/2026_12_30_be456a1b2c3d_held_reason_not_instance.py"
)
TOPUP_URL = "/api/v1/payments/topup"


async def _wipe(session: AsyncSession) -> None:
    """The cleanup rolls back what came before it (helpers.py, H-R1): velpay's
    own tables go after it, in the same transaction."""
    await full_cleanup_range(session, BAND_MIN, BAND_MAX, delete_users=True)
    for table in (VelpayFact, VelpayHeldFact, VelpayProfile):
        await session.execute(delete(table))
    await session.commit()


@pytest.fixture(autouse=True)
async def _clean(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    await _wipe(db_session)
    yield
    await _wipe(db_session)


# ---------------------------------------------------------------------------
# 1. The passport's value
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "code",
    # The last three have two decimals in ISO 4217 and none in CLDR.
    ["eur", "uah", "usd", "gbp", "pln", "chf", "huf", "rsd", "all", "lbp"],
)
def test_a_currency_with_two_decimals_starts(
    monkeypatch: pytest.MonkeyPatch, code: str
) -> None:
    assert build_settings(monkeypatch, currency=code).currency == code


@pytest.mark.parametrize(
    ("code", "why"),
    [
        ("jpy", r"JPY has 0 decimals .*\(BE-457\)"),
        ("kwd", r"KWD has 3 decimals .*\(BE-457\)"),
        ("clf", r"CLF has 4 decimals .*\(BE-457\)"),
        ("xau", "XAU has no minor unit in ISO 4217: it is not money"),
        ("xdr", "XDR has no minor unit"),
        ("xts", "XTS has no minor unit"),
        ("xxx", "XXX has no minor unit"),
        ("dem", "DEM is not a current code of ISO 4217"),
        ("xyz", "XYZ is not a current code of ISO 4217"),
        ("USD", "three lowercase letters, no spaces"),
        ("Usd", "three lowercase letters, no spaces"),
        (" usd", "three lowercase letters, no spaces"),
        ("usd\n", "three lowercase letters, no spaces"),
        ("us", "three lowercase letters, no spaces"),
        ("", "three lowercase letters, no spaces"),
    ],
)
def test_any_other_value_refuses_the_start_and_says_why(
    monkeypatch: pytest.MonkeyPatch, code: str, why: str
) -> None:
    said = re.escape(f"CURRENCY={code!r} is not a currency of velo: ")
    with pytest.raises(ValueError, match=said + ".*" + why):
        build_settings(monkeypatch, currency=code)


def test_no_value_refuses_the_start(monkeypatch: pytest.MonkeyPatch) -> None:
    with pytest.raises(ValueError, match="currency"):
        build_settings(monkeypatch, currency=MISSING)


def test_the_rule_is_the_decimals_and_nothing_else() -> None:
    """No list of velo's currencies: of the standard's own table exactly the
    codes with two decimals pass, all of them."""
    taken = {iso for iso in MINOR_UNITS if currency_problem(iso.lower()) is None}
    assert taken == {iso for iso, units in MINOR_UNITS.items() if units == DECIMALS}
    assert len(taken) == 139
    assert all(currency_problem(iso.lower()) for iso in NOT_MONEY)


# ---------------------------------------------------------------------------
# 2. The table of ISO 4217
# ---------------------------------------------------------------------------

# velpay's MINOR_UNITS (backend/app/iso4217.py) at this commit, as the lines
# `<code> <decimals>` in the order of the codes, sha256. velpay's repository is
# not here to read, so its table is pinned with the commit it was read at: a
# lock moved to another release fails the test below until its table is read
# and compared again.
VELPAY_COMMIT = "f4c40e70dc91a60582f19825a21782b523e43733"
VELPAY_TABLE = "2c26b430d1c75c6439d00ed8d4b1a4761f27d68b53981ccbe42857bfb34cb096"


def test_the_table_is_velpays_at_the_locked_release() -> None:
    lock = yaml.safe_load((_ROOT / "primer.lock").read_text(encoding="utf-8"))
    assert lock["dependencies"]["velpay"] == {
        "version": "0.11.0",
        "tag": "v0.11.0",
        "commit": VELPAY_COMMIT,
    }
    lines = "".join(f"{iso} {MINOR_UNITS[iso]}\n" for iso in sorted(MINOR_UNITS))
    assert hashlib.sha256(lines.encode()).hexdigest() == VELPAY_TABLE
    # The codes alone, written out in the copy of velpay's check of a token:
    # says which code differs where the digest only says that one does.
    assert set(MINOR_UNITS) == ISO4217_MONEY
    assert not NOT_MONEY & set(MINOR_UNITS)


def test_the_table_is_the_frontends_rule_of_decimals() -> None:
    """finance/reportFormat.ts names the currencies whose minor unit is not a
    hundredth and takes two decimals for every other one."""
    source = (
        _ROOT / "frontend/src/components/console/finance/reportFormat.ts"
    ).read_text(encoding="utf-8")
    [table] = re.findall(
        r"const MINOR_DIGITS: Record<string, number> = \{(.*?)\n\}", source, re.S
    )
    named: dict[str, int] = {}
    for codes, digits in re.findall(
        r"'([A-Z ]+)'\s*\.split\(' '\)\s*\.map\(\(code\) => \[code, (\d)\]\)", table
    ):
        named |= dict.fromkeys(codes.split(), int(digits))
    alone = re.findall(r"^  ([A-Z]{3}): (\d),$", table, re.M)
    named |= {iso: int(digits) for iso, digits in alone}
    assert named == {iso: n for iso, n in MINOR_UNITS.items() if n != 2}


# ---------------------------------------------------------------------------
# 3. The start over recorded money
# ---------------------------------------------------------------------------


async def _money(
    session: AsyncSession, monkeypatch: pytest.MonkeyPatch, *tables: list[str]
) -> None:
    """Money tables of this test's own, uncommitted, in place of the mapped
    ones: other files' records are in those."""
    scratch = MetaData()
    made = []
    for index, codes in enumerate(tables):
        name = f"be456_money_{index}"
        await session.execute(text(f"CREATE TEMP TABLE {name} (currency varchar(3))"))
        for code in codes:
            await session.execute(
                text(f"INSERT INTO {name} (currency) VALUES (:c)"), {"c": code}
            )
        made.append(Table(name, scratch, Column("currency", String(3))))
    monkeypatch.setattr(currency_guard, "money_tables", lambda: made)


BASES: dict[str, tuple[list[list[str]], str | None]] = {
    "empty": ([[], [], []], None),
    "its own": ([["usd", "usd"], ["usd"], []], None),
    "another in one table of three": (
        [["usd"], ["usd", "eur"], []],
        "be456_money_1: eur",
    ),
    "moved twice": (
        [["uah", "eur", "usd"], ["eur"], ["usd"]],
        "be456_money_0: eur, uah; be456_money_1: eur",
    ),
}


@pytest.mark.parametrize("base", BASES)
@pytest.mark.parametrize("role", ["test", "preview", "prod"])
async def test_the_start_over_recorded_money_by_role(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch, role: str, base: str
) -> None:
    """`test` starts whatever is recorded, with one warning naming the tables
    and the codes; preview and prod refuse as before BE-456, naming the same.
    Nothing foreign recorded: every role starts, and nothing is logged."""
    tables, recorded = BASES[base]
    monkeypatch.setattr(settings, "currency", "usd")
    monkeypatch.setattr(settings, "server_role", role)
    await _money(db_session, monkeypatch, *tables)

    refused = None
    with capture_logs() as logs:
        try:
            await check_recorded_currency(db_session)
        except RecordedCurrencyMismatchError as exc:
            refused = str(exc)

    if recorded is None:
        assert (refused, logs) == (None, [])
    elif role == "test":
        assert refused is None
        assert logs == [
            {
                "event": "recorded_currency_other",
                "log_level": "warning",
                "currency": "usd",
                "recorded": recorded,
            }
        ]
    else:
        assert refused is not None and logs == []
        assert "CURRENCY='usd', but the recorded money" in refused
        assert f"({recorded})" in refused


async def test_a_test_server_starts_over_a_real_withdrawal_in_another_currency(
    client: AsyncClient, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The mapped tables themselves. The pair, refused on preview and prod:
    test_be295_instance_currency.py."""
    monkeypatch.setattr(settings, "server_role", "test")
    person = await login_user(client, telegram_id=BAND_MIN)
    db_session.add(
        Withdrawal(
            user_id=UUID(person["user"]["id"]),
            amount_cents=5000,
            fee_cents=200,
            currency="gbp",
        )
    )
    await db_session.commit()
    with capture_logs() as logs:
        await check_recorded_currency(db_session)
    [line] = logs
    assert re.search(r"withdrawals: [a-z, ]*\bgbp\b", line["recorded"])


# ---------------------------------------------------------------------------
# 4. The move: eur, then usd
# ---------------------------------------------------------------------------


async def _profile(currency: str) -> None:
    body = {
        "currency": currency,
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
                "fee": {"percent": "0", "fixed": 0, "payer": "person"},
            }
        ],
    }
    async with get_session_factory()() as session:
        await session.merge(VelpayProfile(id=PROFILE_ROW, data=body))
        await session.commit()


_seq = {"next": 456_000}


async def _fact(kind: str, key: str, data: dict[str, Any]) -> Applied:
    _seq["next"] += 1
    item = {
        "id": str(uuid4()),
        "seq": _seq["next"],
        "kind": "invoice",
        "type": kind,
        "at": "2026-12-30T10:15:02Z",
        "key": key,
        "data": data,
    }
    async with get_session_factory()() as session:
        result = await apply_fact(session, item)
        await session.commit()
    return result


async def _press(client: AsyncClient, headers: dict[str, str], key: str) -> Any:
    return await client.post(
        TOPUP_URL,
        json={"amount_cents": 50000},
        headers={**headers, "Idempotency-Key": key},
    )


async def _invoice(invoice_id: str) -> TopupInvoice:
    async with get_session_factory()() as session:
        row = await session.get(TopupInvoice, UUID(invoice_id))
        assert row is not None
        return row


async def _ledgers(user_id: UUID) -> tuple[int, int, int]:
    """The balance, the sum of the person's ledger, the sum of the company's
    for this person's invoices."""
    invoices = select(TopupInvoice.id).where(TopupInvoice.user_id == user_id)
    async with get_session_factory()() as session:
        return (
            await session.scalar(select(User.balance_cents).where(User.id == user_id)),
            await session.scalar(
                select(func.coalesce(func.sum(UserLedger.amount_cents), 0)).where(
                    UserLedger.user_id == user_id
                )
            ),
            await session.scalar(
                select(func.coalesce(func.sum(CompanyLedger.amount_cents), 0)).where(
                    CompanyLedger.reference_id.in_(invoices)
                )
            ),
        )


async def test_a_test_server_moved_to_another_currency_takes_both_payments(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The way of the stand: an invoice in euros, the passport and velpay's
    profile moved to dollars, the old invoice paid, a new one issued and paid."""
    monkeypatch.setattr(settings, "currency", "eur")
    await _profile("EUR")
    made = await login_user(client, telegram_id=BAND_MIN + 1)
    user_id, headers = UUID(made["user"]["id"]), auth_headers(made["session_token"])
    first = await _press(client, headers, "press-1")
    assert (first.status_code, first.json()["currency"]) == (200, "eur"), first.text
    old = await _invoice(first.json()["invoice_id"])

    monkeypatch.setattr(settings, "currency", "usd")
    await _profile("USD")
    euros = {"amount": 50000, "currency": "EUR"}
    assert await _fact("invoice.paid", old.key, euros) is Applied.APPLIED
    assert await _ledgers(user_id) == (50000, 50000, -50000)
    paid = await _invoice(str(old.id))
    assert (paid.status, paid.currency) == ("paid", "eur")

    # Another paid fact of the same invoice: one credit per key.
    assert await _fact("invoice.paid", old.key, euros) is Applied.HELD
    assert await _ledgers(user_id) == (50000, 50000, -50000)

    second = await _press(client, headers, "press-2")
    assert (second.status_code, second.json()["currency"]) == (200, "usd"), second.text
    new = await _invoice(second.json()["invoice_id"])
    assert await _fact("invoice.paid", new.key, euros) is Applied.HELD
    dollars = {"amount": 50000, "currency": "USD"}
    assert await _fact("invoice.paid", new.key, dollars) is Applied.APPLIED
    assert await _ledgers(user_id) == (100000, 100000, -100000)

    async with get_session_factory()() as session:
        reasons = (await session.execute(select(VelpayHeldFact.reason))).scalars().all()
    assert sorted(reasons) == ["currency_mismatch", "key_already_paid"]


async def test_the_profile_left_in_the_old_currency_issues_no_new_invoice(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """503 for a new press; the press of before the move, repeated, finds its
    own invoice in its own currency."""
    monkeypatch.setattr(settings, "currency", "eur")
    await _profile("EUR")
    made = await login_user(client, telegram_id=BAND_MIN + 2)
    headers = auth_headers(made["session_token"])
    first = await _press(client, headers, "press-1")
    assert first.status_code == 200, first.text

    monkeypatch.setattr(settings, "currency", "usd")
    fresh = await _press(client, headers, "press-2")
    assert (fresh.status_code, fresh.json()["error"]) == (503, "no_payment_service")

    await _profile("USD")
    again = await _press(client, headers, "press-1")
    assert again.status_code == 200, again.text
    assert again.json()["invoice_id"] == first.json()["invoice_id"]
    assert again.json()["currency"] == "eur"


async def test_an_old_invoice_velpay_refuses_by_its_currency_is_refused(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """An invoice not opened before the move: velpay, its profile in the new
    currency, refuses it itself (bad_currency), and velo writes that."""
    monkeypatch.setattr(settings, "currency", "eur")
    await _profile("EUR")
    made = await login_user(client, telegram_id=BAND_MIN + 3)
    first = await _press(client, auth_headers(made["session_token"]), "press-1")
    old = await _invoice(first.json()["invoice_id"])

    monkeypatch.setattr(settings, "currency", "usd")
    refused = await _fact("invoice.refused", old.key, {"code": "bad_currency"})
    assert refused is Applied.APPLIED
    row = await _invoice(str(old.id))
    assert (row.status, row.last_code) == ("refused", "bad_currency")
    assert await _ledgers(UUID(made["user"]["id"])) == (0, 0, 0)


# ---------------------------------------------------------------------------
# 5. The migration
# ---------------------------------------------------------------------------


@pytest.fixture(scope="module")
def rev() -> ModuleType:
    spec = spec_from_file_location("be456", _REVISION)
    module = module_from_spec(spec)
    spec.loader.exec_module(module)
    assert (module.revision, module.down_revision) == ("be456a1b2c3d", "be450a1b2c3d")
    return module


@pytest.fixture
async def conn() -> AsyncGenerator[AsyncConnection, None]:
    """A connection in a transaction that is rolled back."""
    async with get_engine().connect() as connection:
        tx = await connection.begin()
        try:
            yield connection
        finally:
            await tx.rollback()


async def _do(conn: AsyncConnection, step: Callable[[], None]) -> None:
    def run(sync: Connection) -> None:
        with Operations.context(MigrationContext.configure(sync)):
            step()

    await conn.run_sync(run)


async def _hold(conn: AsyncConnection, reason: str, *, refunded: bool = False) -> UUID:
    held_id = uuid4()
    await conn.execute(
        text(
            "INSERT INTO velpay_held_facts (id, digest, key, fact, reason) "
            "VALUES (:id, :digest, :key, CAST(:fact AS jsonb), :reason)"
        ),
        {
            "id": held_id,
            "digest": held_id.hex,
            "key": f"key-{held_id.hex[:8]}",
            "fact": json.dumps({"type": "invoice.paid"}),
            "reason": reason,
        },
    )
    if refunded:
        await conn.execute(
            text(
                "UPDATE velpay_held_facts SET refunded_at = now(), "
                "refunded_by_user_id = (SELECT id FROM users LIMIT 1) WHERE id = :id"
            ),
            {"id": held_id},
        )
    return held_id


async def _check(conn: AsyncConnection) -> str:
    return (
        await conn.execute(
            text(
                "SELECT pg_get_constraintdef(oid) FROM pg_constraint "
                "WHERE conname = 'ck_velpay_held_reason'"
            )
        )
    ).scalar_one()


async def _takes(conn: AsyncConnection, reason: str) -> bool:
    savepoint = await conn.begin_nested()
    try:
        await _hold(conn, reason)
    except IntegrityError as exc:
        assert "ck_velpay_held_reason" in str(exc)
        return False
    finally:
        await savepoint.rollback()
    return True


async def test_the_reason_goes_from_the_check_and_the_others_stay(
    conn: AsyncConnection, rev: ModuleType
) -> None:
    """Up and down and up, over rows of every other reason; the check the
    migration leaves is the one the whole chain built and the models name."""
    built = await _check(conn)
    await _do(conn, rev.downgrade)
    assert await _takes(conn, "currency_not_instance")
    kept = {await _hold(conn, reason.value): reason.value for reason in HeldReason}
    assert len(kept) == 7

    await _do(conn, rev.upgrade)
    assert await _check(conn) == built
    assert not await _takes(conn, "currency_not_instance")
    for reason in HeldReason:
        assert await _takes(conn, reason.value), reason
    rows = await conn.execute(text("SELECT id, reason FROM velpay_held_facts"))
    assert {row.id: row.reason for row in rows} == kept


async def test_it_stops_on_rows_of_the_reason_names_each_and_changes_nothing(
    client: AsyncClient, conn: AsyncConnection, rev: ModuleType
) -> None:
    await login_user(client, telegram_id=BAND_MIN + 4)  # who made the refund
    await _do(conn, rev.downgrade)
    old = await _check(conn)
    marked = await _hold(conn, "currency_not_instance", refunded=True)
    left = await _hold(conn, "currency_not_instance")
    other = await _hold(conn, "overpaid")

    with pytest.raises(RuntimeError) as stopped:
        await _do(conn, rev.upgrade)
    said = str(stopped.value)
    assert "2 held fact(s)" in said and "Nothing is changed" in said
    assert f"{marked} (invoice key-{marked.hex[:8]}, refund made)" in said
    assert f"{left} (invoice key-{left.hex[:8]}, not refunded)" in said
    assert str(other) not in said

    # The transaction is still good: the stop is before the first change.
    assert await _check(conn) == old
    rows = await conn.execute(text("SELECT id FROM velpay_held_facts"))
    assert {row.id for row in rows} == {marked, left, other}
