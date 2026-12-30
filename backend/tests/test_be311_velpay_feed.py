# =============================================================================
# VELO -- BE-311: the reader of velpay's feed, the credit by a fact
# =============================================================================
# Band 79480-79519 (a free window after test_be246_prices.py,
# telegram_id_bands.py).
#
# velpay is FAKED, never stubbed: FakeVelpay below keeps a feed the way the
# contract has velpay keep it (velpay -- contract for products v0.11,
# section 4) -- facts in seq order, every one not yet acknowledged given
# again, an ack covering every seq up to its own, 409 for an ack ahead --
# behind an httpx.MockTransport the reader's client is built on. What runs
# is the reader's own code: read_once, process_batch, apply_fact, the
# database. Invoices are sown by hand: their writer is BE-312.
#
# What is under test -- the table of states of BE-311's gate, a test per
# row, and its three axes:
#   1. the feed's answers: facts or none, 401, 422, 503, the network, a
#      body not of the contract's form;
#   2. the ack's answers: 200 behind, 409, 422, 503 -- and a fact committed
#      but not acknowledged (a crash between) comes again and is known;
#   3. a fact's form: the same id twice (one batch, two batches), no id,
#      no seq, no type, an unknown type, no key, no money fields, unknown
#      fields;
#   4. each type against each state of the invoice, the credit and its
#      golden rule, the notification;
#   5. the profile: read on becoming active, before the feed; replaced by
#      profile.changed; not of its form; another currency;
#   6. the process: the option off, a database error on fact N, two readers
#      on one fact, two paid facts of one key at once, the lock.
# =============================================================================

import asyncio
import json
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
from httpx import AsyncClient
from sqlalchemy import delete, func, select, text
from sqlalchemy.exc import OperationalError
from sqlalchemy.ext.asyncio import AsyncSession
from structlog.testing import capture_logs

from app.core.config import settings
from app.core.database import get_engine, get_session_factory
from app.core.events.models import OutboxEvent
from app.modules.payments.models import CompanyLedger, CompanyLedgerType, UserLedger
from app.modules.users.models import User
from app.modules.velpay import facts as facts_module
from app.modules.velpay import reader
from app.modules.velpay.client import make_client
from app.modules.velpay.facts import Applied, apply_fact
from app.modules.velpay.models import (
    PROFILE_ROW,
    TopupInvoice,
    VelpayFact,
    VelpayHeldFact,
    VelpayProfile,
)
from tests.helpers import full_cleanup_range, login_user
from tests.school_race_harness import assert_no_deadlock, race

BAND_MIN, BAND_MAX = 79480, 79519

_PERSON = BAND_MIN
_OTHER = BAND_MIN + 1

BACKEND = Path(__file__).resolve().parents[1]


# ---------------------------------------------------------------------------
# The fake velpay
# ---------------------------------------------------------------------------


class FakeVelpay:
    """velpay's feed and profile as the contract describes them (4.2-4.7).

    `answers` -- a queue of forced answers by path: a status code, an
    exception to raise (the network), or a raw body (str); each is used
    once, then the feed answers by its state again."""

    def __init__(self) -> None:
        self.facts: list[dict[str, Any]] = []
        self.acked = 0
        self.profile: Any = profile_body()
        self.requests: list[str] = []
        self.acks: list[int] = []
        self.answers: dict[str, list[Any]] = {}
        self.next_seq = 1

    def add(self, fact: dict[str, Any]) -> dict[str, Any]:
        self.facts.append(fact)
        return fact

    def force(self, path: str, *answers: Any) -> None:
        self.answers.setdefault(path, []).extend(answers)

    def pending(self) -> list[dict[str, Any]]:
        out = []
        for fact in self.facts:
            seq = fact.get("seq") if isinstance(fact, dict) else None
            if type(seq) is not int or seq > self.acked:
                out.append(fact)
        return out

    def issued(self) -> int:
        seqs = [f.get("seq") for f in self.facts if isinstance(f, dict)]
        return max([s for s in seqs if type(s) is int], default=0)

    def handler(self, request: httpx.Request) -> httpx.Response:
        path = request.url.path
        self.requests.append(path)
        assert request.headers["authorization"] == f"Bearer {settings.velpay_api_key}"
        forced = self.answers.get(path)
        if forced:
            answer = forced.pop(0)
            if isinstance(answer, Exception):
                raise answer
            if isinstance(answer, int):
                return httpx.Response(answer)
            return httpx.Response(200, text=answer)
        if path == "/v1/facts":
            assert request.url.params["limit"] == "100"
            assert request.url.params["wait"] == "30"
            pending = self.pending()
            return httpx.Response(
                200,
                json={"facts": pending[:100], "more": len(pending) > 100},
            )
        if path == "/v1/facts/ack":
            up_to = json.loads(request.content)["up_to"]
            self.acks.append(up_to)
            if up_to > self.issued():
                return httpx.Response(409)
            self.acked = max(self.acked, up_to)
            return httpx.Response(200, json={"acked_up_to": self.acked})
        if path == "/v1/profile":
            return httpx.Response(200, json=self.profile)
        return httpx.Response(404)

    def client(self) -> httpx.AsyncClient:
        return make_client(transport=httpx.MockTransport(self.handler))


def profile_body(currency: str | None = None, **over: Any) -> dict[str, Any]:
    body = {
        "currency": currency or settings.currency.upper(),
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
    body.update(over)
    return body


_seq = {"next": 1000}


def fact(
    kind: str,
    key: str | None = None,
    *,
    amount: Any = 50000,
    currency: Any = None,
    data: Any = None,
    **over: Any,
) -> dict[str, Any]:
    """A fact of the feed with a fresh id and the next seq (5.1)."""
    _seq["next"] += 1
    out: dict[str, Any] = {
        "id": str(uuid4()),
        "seq": _seq["next"],
        "kind": "profile" if kind == "profile.changed" else "invoice",
        "type": kind,
        "at": "2026-12-09T10:15:02Z",
    }
    if key is not None:
        out["key"] = key
    if data is not None:
        out["data"] = data
    elif kind in ("invoice.paid", "invoice.overpaid"):
        out["data"] = {
            "amount": amount,
            "currency": settings.currency.upper() if currency is None else currency,
        }
    out.update(over)
    return out


# ---------------------------------------------------------------------------
# The database
# ---------------------------------------------------------------------------


async def _wipe_feed(session: AsyncSession) -> None:
    """velpay's own tables: only this file writes them."""
    await session.execute(delete(VelpayFact))
    await session.execute(delete(VelpayHeldFact))
    await session.execute(delete(VelpayProfile))


@pytest.fixture(autouse=True)
async def _clean(db_session: AsyncSession):
    # The cleanup rolls back what came before it (helpers.py, H-R1): the
    # feed's tables are wiped after it, in the same transaction.
    await full_cleanup_range(db_session, BAND_MIN, BAND_MAX, delete_users=True)
    await _wipe_feed(db_session)
    await db_session.commit()
    yield
    # The cleanup rolls back what came before it (helpers.py, H-R1): the
    # feed's tables are wiped after it, in the same transaction.
    await full_cleanup_range(db_session, BAND_MIN, BAND_MAX, delete_users=True)
    await _wipe_feed(db_session)
    await db_session.commit()


@pytest.fixture
async def person(client: AsyncClient) -> UUID:
    made = await login_user(client, _PERSON)
    return UUID(made["user"]["id"])


async def invoice(
    user_id: UUID,
    *,
    status: str = "issued",
    amount: int = 50000,
    currency: str | None = None,
    paid: bool = False,
) -> TopupInvoice:
    """An invoice as BE-312 issues it, in velo's lowercase currency."""
    now = datetime.now(UTC).replace(microsecond=0)
    row = TopupInvoice(
        key=f"t{uuid4().hex}",
        user_id=user_id,
        idempotency_key=uuid4().hex,
        amount_cents=amount,
        currency=currency or settings.currency,
        lang="en",
        issued_at=now,
        expires_at=now + timedelta(days=1),
        status=status,
    )
    if status == "paid" or paid:
        row.status = "paid"
        row.paid_at = now
        row.paid_fact_id = uuid4()
    async with get_session_factory()() as session:
        session.add(row)
        await session.commit()
        await session.refresh(row)
    return row


async def fresh_invoice(key: str) -> TopupInvoice:
    async with get_session_factory()() as session:
        return (
            await session.execute(select(TopupInvoice).where(TopupInvoice.key == key))
        ).scalar_one()


async def money(user_id: UUID, invoice_id: UUID) -> tuple[int, int, int, int]:
    """(balance cache, SUM user_ledger, SUM company_ledger of the invoice,
    rows of user_ledger of the invoice), read fresh."""
    reason = f"topup:{invoice_id}"
    async with get_session_factory()() as session:
        balance = (
            await session.execute(select(User.balance_cents).where(User.id == user_id))
        ).scalar_one()
        user_sum = (
            await session.execute(
                select(func.coalesce(func.sum(UserLedger.amount_cents), 0)).where(
                    UserLedger.user_id == user_id
                )
            )
        ).scalar_one()
        company = (
            await session.execute(
                select(func.coalesce(func.sum(CompanyLedger.amount_cents), 0)).where(
                    CompanyLedger.reason == reason,
                    CompanyLedger.type == CompanyLedgerType.TOPUP.value,
                    CompanyLedger.reference_id == invoice_id,
                )
            )
        ).scalar_one()
        rows = (
            await session.execute(
                select(func.count()).where(UserLedger.reason == reason)
            )
        ).scalar_one()
    return balance, user_sum, company, rows


async def held() -> list[VelpayHeldFact]:
    async with get_session_factory()() as session:
        return list(
            (
                await session.execute(
                    select(VelpayHeldFact).order_by(VelpayHeldFact.held_at)
                )
            ).scalars()
        )


async def claimed() -> dict[UUID, str]:
    async with get_session_factory()() as session:
        rows = (await session.execute(select(VelpayFact))).scalars()
        return {row.id: row.outcome for row in rows}


async def topup_jobs(user_id: UUID) -> list[OutboxEvent]:
    async with get_session_factory()() as session:
        return [
            row
            for row in (await session.execute(select(OutboxEvent))).scalars()
            if row.payload.get("type") == "wallet.topup_confirmed"
            and row.payload.get("target_value") == str(user_id)
        ]


async def apply_one(item: Any) -> Applied:
    async with get_session_factory()() as session:
        applied = await apply_fact(session, item)
        await session.commit()
    return applied


async def stored_profile() -> VelpayProfile | None:
    async with get_session_factory()() as session:
        return await session.get(VelpayProfile, PROFILE_ROW)


# ---------------------------------------------------------------------------
# 1. The feed's answers
# ---------------------------------------------------------------------------


async def test_an_empty_feed_acknowledges_nothing_and_reads_again() -> None:
    feed = FakeVelpay()
    async with feed.client() as client:
        assert await reader.read_once(client) == 0.0
    assert feed.requests == ["/v1/facts"]
    assert feed.acks == []


async def test_a_batch_is_applied_and_acknowledged_up_to_its_last_seq(
    person: UUID,
) -> None:
    """The pair of the empty feed: two facts, two outcomes, one ack."""
    inv = await invoice(person)
    feed = FakeVelpay()
    first = feed.add(fact("invoice.attempt_failed", inv.key, data={"code": "declined"}))
    last = feed.add(fact("invoice.paid", inv.key))
    async with feed.client() as client:
        assert await reader.read_once(client) == 0.0
    assert feed.acks == [last["seq"]]
    assert feed.acked == last["seq"] > first["seq"]
    assert (await fresh_invoice(inv.key)).status == "paid"


async def test_more_facts_waiting_read_again_at_once(person: UUID) -> None:
    inv = await invoice(person)
    feed = FakeVelpay()
    feed.force(
        "/v1/facts",
        json.dumps({"facts": [fact("invoice.paid", inv.key)], "more": True}),
    )
    async with feed.client() as client:
        assert await reader.read_once(client) == 0.0
    assert (await fresh_invoice(inv.key)).status == "paid"


@pytest.mark.parametrize(
    ("answer", "pause"),
    [
        (401, reader._LONG_PAUSE_SECONDS),
        (422, reader._LONG_PAUSE_SECONDS),
        (500, reader._LONG_PAUSE_SECONDS),
        (503, reader._SHORT_PAUSE_SECONDS),
        (httpx.ConnectError("down"), reader._SHORT_PAUSE_SECONDS),
        (httpx.ReadTimeout("slow"), reader._SHORT_PAUSE_SECONDS),
        ("not json", reader._LONG_PAUSE_SECONDS),
        ("[]", reader._LONG_PAUSE_SECONDS),
        ('{"more": false}', reader._LONG_PAUSE_SECONDS),
        ('{"facts": {}, "more": false}', reader._LONG_PAUSE_SECONDS),
        ('{"facts": [], "more": "no"}', reader._LONG_PAUSE_SECONDS),
        ('{"facts": []}', reader._LONG_PAUSE_SECONDS),
    ],
)
async def test_a_feed_that_cannot_be_read_applies_nothing_and_waits(
    person: UUID,
    answer: Any,
    pause: float,
) -> None:
    inv = await invoice(person)
    feed = FakeVelpay()
    feed.add(fact("invoice.paid", inv.key))
    feed.force("/v1/facts", answer)
    async with feed.client() as client:
        assert await reader.read_once(client) == pause
    assert feed.acks == []
    assert (await fresh_invoice(inv.key)).status == "issued"
    assert await claimed() == {}


# ---------------------------------------------------------------------------
# 2. The ack's answers
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("answer", "pause"),
    [
        (503, reader._SHORT_PAUSE_SECONDS),
        (httpx.ConnectError("down"), reader._SHORT_PAUSE_SECONDS),
        (422, reader._LONG_PAUSE_SECONDS),
    ],
)
async def test_a_fact_committed_but_not_acknowledged_comes_again_and_is_known(
    person: UUID,
    answer: Any,
    pause: float,
) -> None:
    """A crash between the commit and the ack, as velpay sees it: the fact
    is not acknowledged, comes again, and is known by its id -- one credit,
    then the ack."""
    inv = await invoice(person)
    feed = FakeVelpay()
    paid = feed.add(fact("invoice.paid", inv.key))
    feed.force("/v1/facts/ack", answer)
    async with feed.client() as client:
        assert await reader.read_once(client) == pause
        assert feed.acked == 0
        assert await reader.read_once(client) == 0.0
    assert feed.acked == paid["seq"]
    balance, user_sum, company, rows = await money(person, inv.id)
    assert (balance, user_sum, company, rows) == (50000, 50000, -50000, 1)
    assert len(await topup_jobs(person)) == 1


async def test_an_ack_ahead_of_the_feed_is_logged_and_the_facts_come_again(
    person: UUID,
) -> None:
    """409 (4.3): velo's defect -- logged, not repeated; the facts are given
    again and known by their id."""
    inv = await invoice(person)
    feed = FakeVelpay()
    feed.add(fact("invoice.paid", inv.key))
    feed.force("/v1/facts/ack", 409)
    with capture_logs() as logs:
        async with feed.client() as client:
            assert await reader.read_once(client) == 0.0
            assert await reader.read_once(client) == 0.0
    assert [e["event"] for e in logs].count("velpay_ack_ahead") == 1
    assert (await money(person, inv.id))[3] == 1


async def test_an_ack_answered_behind_is_logged(person: UUID) -> None:
    inv = await invoice(person)
    feed = FakeVelpay()
    feed.add(fact("invoice.paid", inv.key))
    feed.force("/v1/facts/ack", json.dumps({"acked_up_to": 0}))
    with capture_logs() as logs:
        async with feed.client() as client:
            assert await reader.read_once(client) == 0.0
    assert "velpay_ack_behind" in [e["event"] for e in logs]


# ---------------------------------------------------------------------------
# 3. A fact's form
# ---------------------------------------------------------------------------


async def test_the_same_fact_twice_in_one_batch_is_applied_once(person: UUID) -> None:
    inv = await invoice(person)
    feed = FakeVelpay()
    paid = feed.add(fact("invoice.paid", inv.key))
    feed.add(dict(paid))
    async with feed.client() as client:
        assert await reader.read_once(client) == 0.0
    assert (await money(person, inv.id))[3] == 1
    assert await held() == []
    assert len(await topup_jobs(person)) == 1


async def test_the_same_fact_in_two_batches_is_applied_once(person: UUID) -> None:
    inv = await invoice(person)
    paid = fact("invoice.paid", inv.key)
    assert await apply_one(paid) is Applied.APPLIED
    assert await apply_one(dict(paid)) is Applied.SKIPPED
    assert (await money(person, inv.id))[3] == 1
    assert await held() == []


@pytest.mark.parametrize(
    "bad",
    [
        {"id": None},
        {"id": ""},
        {"id": "not-a-uuid"},
        {"id": 12},
    ],
)
async def test_a_fact_without_a_good_id_is_held_once(
    person: UUID,
    bad: dict[str, Any],
) -> None:
    """No fact is acted on without its id (5.1); held by its digest, it is
    held once however often it comes, and its seq is acknowledged."""
    inv = await invoice(person)
    item = fact("invoice.paid", inv.key, **bad)
    feed = FakeVelpay()
    feed.add(item)
    feed.force("/v1/facts", json.dumps({"facts": [item], "more": False}))
    async with feed.client() as client:
        assert await reader.read_once(client) == 0.0
        assert await reader.read_once(client) == 0.0
    rows = await held()
    assert [(r.reason, r.fact_id) for r in rows] == [("bad_field", None)]
    assert rows[0].fact == item
    assert feed.acked == item["seq"]
    assert (await fresh_invoice(inv.key)).status == "issued"
    assert await claimed() == {}


async def test_a_fact_with_no_id_at_all_is_held(person: UUID) -> None:
    inv = await invoice(person)
    item = fact("invoice.paid", inv.key)
    del item["id"]
    assert await apply_one(item) is Applied.HELD
    assert await apply_one(dict(item)) is Applied.SKIPPED
    assert [r.reason for r in await held()] == ["bad_field"]


@pytest.mark.parametrize("seq", [None, "7", -1, True, 1.5])
async def test_a_fact_without_a_good_seq_is_held_and_acknowledged_by_the_next(
    person: UUID,
    seq: Any,
) -> None:
    """A seq not of its form is held (its id claimed); the ack of the next
    fact covers it (4.3)."""
    inv = await invoice(person)
    feed = FakeVelpay()
    bad = fact("invoice.paid", inv.key, seq=seq)
    good = fact("invoice.attempt_failed", inv.key, data={"code": "declined"})
    feed.force("/v1/facts", json.dumps({"facts": [bad, good], "more": False}))
    feed.facts = [good]
    async with feed.client() as client:
        assert await reader.read_once(client) == 0.0
    assert feed.acks == [good["seq"]]
    rows = await held()
    assert [(r.reason, r.fact_id) for r in rows] == [("bad_field", UUID(bad["id"]))]
    assert (await claimed())[UUID(bad["id"])] == "held"
    assert (await fresh_invoice(inv.key)).status == "issued"


async def test_a_batch_with_nothing_to_acknowledge_waits_long(person: UUID) -> None:
    """Every fact without a seq: no ack can name them, velpay would give the
    batch again at once -- the reader waits instead of spinning."""
    inv = await invoice(person)
    item = fact("invoice.paid", inv.key)
    del item["seq"]
    feed = FakeVelpay()
    feed.force("/v1/facts", json.dumps({"facts": [item], "more": False}))
    with capture_logs() as logs:
        async with feed.client() as client:
            assert await reader.read_once(client) == reader._LONG_PAUSE_SECONDS
    assert feed.acks == []
    assert "velpay_batch_without_seq" in [e["event"] for e in logs]


@pytest.mark.parametrize(
    ("kind", "outcome"),
    [
        ("absent", Applied.HELD),
        (None, Applied.HELD),
        (5, Applied.HELD),
        # a string, if an empty one: a type this velo does not know (9.3)
        ("", Applied.IGNORED),
    ],
)
async def test_a_fact_without_a_type_is_held(
    person: UUID,
    kind: Any,
    outcome: Applied,
) -> None:
    inv = await invoice(person)
    item = fact("invoice.paid", inv.key, type=kind)
    if kind == "absent":
        del item["type"]
    assert await apply_one(item) is outcome
    reasons = [r.reason for r in await held()]
    assert reasons == (["bad_field"] if outcome is Applied.HELD else [])
    assert (await fresh_invoice(inv.key)).status == "issued"


async def test_an_unknown_type_is_acknowledged_and_left_alone(person: UUID) -> None:
    """9.3: a type this velo does not know -- no change, nothing held, the
    feed acknowledged."""
    inv = await invoice(person)
    feed = FakeVelpay()
    item = feed.add(fact("invoice.disputed", inv.key))
    async with feed.client() as client:
        assert await reader.read_once(client) == 0.0
    assert feed.acked == item["seq"]
    assert (await claimed())[UUID(item["id"])] == "ignored"
    assert await held() == []
    assert (await fresh_invoice(inv.key)).status == "issued"


@pytest.mark.parametrize(
    "kind",
    [
        "invoice.paid",
        "invoice.overpaid",
        "invoice.attempt_failed",
        "invoice.expired",
        "invoice.refused",
    ],
)
@pytest.mark.parametrize("key", [None, "", 7])
async def test_an_invoice_fact_without_a_key_is_held(kind: str, key: Any) -> None:
    item = fact(kind, "x", data={"code": "declined", "amount": 1, "currency": "EUR"})
    if key is None:
        del item["key"]
    else:
        item["key"] = key
    assert await apply_one(item) is Applied.HELD
    assert [r.reason for r in await held()] == ["bad_field"]


@pytest.mark.parametrize("kind", ["invoice.paid", "invoice.overpaid"])
@pytest.mark.parametrize(
    "data",
    [
        None,
        {},
        [],
        {"currency": "EUR"},
        {"amount": 50000},
        {"amount": 0, "currency": "EUR"},
        {"amount": -1, "currency": "EUR"},
        {"amount": True, "currency": "EUR"},
        {"amount": "50000", "currency": "EUR"},
        {"amount": 500.0, "currency": "EUR"},
        {"amount": 50000, "currency": None},
        {"amount": 50000, "currency": 978},
    ],
)
async def test_a_money_fact_without_its_money_fields_is_held(
    person: UUID,
    kind: str,
    data: Any,
) -> None:
    inv = await invoice(person)
    item = fact(kind, inv.key)
    if data is None:
        del item["data"]
    else:
        item["data"] = data
    assert await apply_one(item) is Applied.HELD
    assert [r.reason for r in await held()] == ["bad_field"]
    assert (await money(person, inv.id))[3] == 0


async def test_fields_this_velo_does_not_know_are_left_alone(person: UUID) -> None:
    inv = await invoice(person)
    item = fact("invoice.paid", inv.key, extra={"a": 1})
    item["data"]["fee"] = 10
    assert await apply_one(item) is Applied.APPLIED
    assert (await money(person, inv.id))[3] == 1


# ---------------------------------------------------------------------------
# 4. Each type against each state of the invoice
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "kind",
    [
        "invoice.paid",
        "invoice.overpaid",
        "invoice.attempt_failed",
        "invoice.expired",
        "invoice.refused",
    ],
)
async def test_a_fact_of_a_key_velo_has_no_invoice_of_is_held(kind: str) -> None:
    """5.5, v0.11 -- every invoice.* fact; BE-291's grid (v0.2) said "log"
    for those that move no money."""
    item = fact(
        kind, "t-unknown", data={"code": "declined", "amount": 1, "currency": "EUR"}
    )
    with capture_logs() as logs:
        assert await apply_one(item) is Applied.HELD
    rows = await held()
    assert [(r.reason, r.key) for r in rows] == [("unknown_key", "t-unknown")]
    alarm = [e for e in logs if e["event"] == "velpay_fact_held"]
    assert alarm and alarm[0]["log_level"] == "error"
    assert alarm[0]["reason"] == "unknown_key"


@pytest.mark.parametrize("status", ["issued", "expired", "refused"])
async def test_paid_credits_an_invoice_not_yet_paid_once(
    person: UUID,
    status: str,
) -> None:
    """The credit (5.2, 7.1), from any state but paid -- a late payment
    after expired (5.3), after refused whatever its code (no_method is not
    final, 6): both ledgers in one transaction, the golden rule, the cache,
    the invoice paid by this fact, one notification."""
    inv = await invoice(person, status=status)
    item = fact("invoice.paid", inv.key)
    assert await apply_one(item) is Applied.APPLIED

    balance, user_sum, company, rows = await money(person, inv.id)
    assert rows == 1
    assert balance == user_sum == 50000
    assert user_sum + company == 0
    paid = await fresh_invoice(inv.key)
    assert paid.status == "paid"
    assert paid.paid_fact_id == UUID(item["id"])
    assert paid.paid_at is not None
    assert (await claimed())[UUID(item["id"])] == "applied"
    [job] = await topup_jobs(person)
    data = job.payload["action_data"]
    assert (data["amount"], data["balance"]) == ("500.00", "500.00")


async def test_the_notification_names_the_wallet_after_the_credit(person: UUID) -> None:
    first = await invoice(person, amount=1000)
    second = await invoice(person, amount=2550)
    await apply_one(fact("invoice.paid", first.key, amount=1000))
    await apply_one(fact("invoice.paid", second.key, amount=2550))
    jobs = await topup_jobs(person)
    pairs = sorted(
        (j.payload["action_data"]["amount"], j.payload["action_data"]["balance"])
        for j in jobs
    )
    assert pairs == [("10.00", "10.00"), ("25.50", "35.50")]


async def test_paid_of_an_invoice_already_paid_is_held(person: UUID) -> None:
    """7.1: one credit per key -- a second paid fact, another id, is held."""
    inv = await invoice(person)
    assert await apply_one(fact("invoice.paid", inv.key)) is Applied.APPLIED
    second = fact("invoice.paid", inv.key)
    assert await apply_one(second) is Applied.HELD
    assert [(r.reason, r.fact_id) for r in await held()] == [
        ("key_already_paid", UUID(second["id"]))
    ]
    assert (await money(person, inv.id))[3] == 1


@pytest.mark.parametrize(
    ("amount", "currency", "reason"),
    [
        (49999, None, "amount_mismatch"),
        (50001, None, "amount_mismatch"),
        (50000, "lower", "currency_mismatch"),
        (50000, "GBP", "currency_mismatch"),
    ],
)
async def test_paid_with_another_amount_or_currency_is_held(
    person: UUID,
    amount: int,
    currency: str | None,
    reason: str,
) -> None:
    """5.5: a defect of one side -- held, not credited. The case is velpay's
    border: `uah` is not `UAH`."""
    inv = await invoice(person)
    code = settings.currency if currency == "lower" else currency
    item = fact("invoice.paid", inv.key, amount=amount, currency=code)
    assert await apply_one(item) is Applied.HELD
    assert [r.reason for r in await held()] == [reason]
    assert (await money(person, inv.id))[3] == 0
    assert (await fresh_invoice(inv.key)).status == "issued"


async def test_paid_of_an_invoice_in_another_currency_than_the_instance_is_credited(
    person: UUID,
) -> None:
    """The fact is checked against its invoice's currency alone (BE-456): an
    invoice issued before the instance's currency changed is credited by its
    number, both ledgers and the golden rule as ever. Until BE-456 it was held
    (currency_not_instance), as velo's ledgers are kept in the instance's
    currency: they still are -- they have none of their own, and the old
    number is read in the new currency (owner, 30.12.2026)."""
    other = "uah" if settings.currency != "uah" else "eur"
    inv = await invoice(person, currency=other)
    item = fact("invoice.paid", inv.key, currency=other.upper())
    assert await apply_one(item) is Applied.APPLIED
    assert await held() == []
    balance, user_sum, company, rows = await money(person, inv.id)
    assert (balance, user_sum, company, rows) == (50000, 50000, -50000, 1)
    paid = await fresh_invoice(inv.key)
    assert (paid.status, paid.currency) == ("paid", other)
    assert paid.paid_fact_id == UUID(item["id"])
    assert len(await topup_jobs(person)) == 1


async def test_a_fact_in_the_instances_currency_does_not_pay_an_invoice_of_another(
    person: UUID,
) -> None:
    """The pair: the instance's code is no pass where the invoice has another."""
    other = "uah" if settings.currency != "uah" else "eur"
    inv = await invoice(person, currency=other)
    item = fact("invoice.paid", inv.key, currency=settings.currency.upper())
    assert await apply_one(item) is Applied.HELD
    assert [r.reason for r in await held()] == ["currency_mismatch"]
    assert (await money(person, inv.id))[3] == 0
    assert (await fresh_invoice(inv.key)).status == "issued"


@pytest.mark.parametrize("status", ["issued", "paid", "expired"])
async def test_overpaid_is_held_and_never_credited(person: UUID, status: str) -> None:
    """Owner, 08.12: held until a manual refund at the agent."""
    inv = await invoice(person, status=status)
    item = fact(
        "invoice.overpaid",
        inv.key,
        data={
            "amount": 50000,
            "currency": settings.currency.upper(),
            "payment": "p-1",
        },
    )
    assert await apply_one(item) is Applied.HELD
    [row] = await held()
    assert row.reason == "overpaid" and row.fact["data"]["payment"] == "p-1"
    assert (await money(person, inv.id))[3] == 0
    assert (await fresh_invoice(inv.key)).status == status


@pytest.mark.parametrize(
    ("kind", "status", "code", "after", "last_code", "outcome"),
    [
        (
            "invoice.attempt_failed",
            "issued",
            "declined",
            "issued",
            "declined",
            "applied",
        ),
        (
            "invoice.attempt_failed",
            "refused",
            "cancelled",
            "refused",
            "cancelled",
            "applied",
        ),
        (
            "invoice.attempt_failed",
            "expired",
            "cancelled",
            "expired",
            "cancelled",
            "applied",
        ),
        ("invoice.attempt_failed", "paid", "declined", "paid", None, "ignored"),
        ("invoice.attempt_failed", "issued", None, "issued", None, "ignored"),
        ("invoice.expired", "issued", None, "expired", None, "applied"),
        ("invoice.expired", "refused", None, "expired", None, "applied"),
        ("invoice.expired", "expired", None, "expired", None, "ignored"),
        ("invoice.expired", "paid", None, "paid", None, "ignored"),
        ("invoice.refused", "issued", "no_method", "refused", "no_method", "applied"),
        (
            "invoice.refused",
            "refused",
            "bad_currency",
            "refused",
            "bad_currency",
            "applied",
        ),
        ("invoice.refused", "paid", "no_method", "paid", None, "ignored"),
        ("invoice.refused", "expired", "no_method", "expired", None, "ignored"),
    ],
)
async def test_the_facts_that_move_no_money(
    person: UUID,
    kind: str,
    status: str,
    code: str | None,
    after: str,
    last_code: str | None,
    outcome: str,
) -> None:
    inv = await invoice(person, status=status)
    item = fact(kind, inv.key, data={"code": code} if code else {})
    assert await apply_one(item) is Applied(outcome)
    now = await fresh_invoice(inv.key)
    assert (now.status, now.last_code) == (after, last_code)
    assert await held() == []
    assert (await money(person, inv.id))[3] == 0


async def test_paid_after_refused_no_method_and_after_attempt_failed_credits(
    person: UUID,
) -> None:
    inv = await invoice(person)
    feed = FakeVelpay()
    feed.add(fact("invoice.refused", inv.key, data={"code": "no_method"}))
    feed.add(fact("invoice.attempt_failed", inv.key, data={"code": "declined"}))
    last = feed.add(fact("invoice.paid", inv.key))
    async with feed.client() as client:
        assert await reader.read_once(client) == 0.0
    assert feed.acked == last["seq"]
    now = await fresh_invoice(inv.key)
    assert (now.status, now.last_code) == ("paid", "declined")
    assert (await money(person, inv.id))[3] == 1


async def test_a_held_fact_does_not_stop_the_batch(person: UUID) -> None:
    """The pair of every hold: the next fact of the same batch is applied."""
    inv = await invoice(person)
    feed = FakeVelpay()
    feed.add(fact("invoice.overpaid", inv.key))
    feed.add(fact("invoice.paid", "t-unknown"))
    last = feed.add(fact("invoice.paid", inv.key))
    async with feed.client() as client:
        assert await reader.read_once(client) == 0.0
    assert feed.acked == last["seq"]
    assert sorted(r.reason for r in await held()) == ["overpaid", "unknown_key"]
    assert (await money(person, inv.id))[3] == 1


# ---------------------------------------------------------------------------
# 5. The profile
# ---------------------------------------------------------------------------


async def test_the_profile_is_read_when_the_store_is_empty() -> None:
    feed = FakeVelpay()
    assert await stored_profile() is None
    async with feed.client() as client:
        assert await reader.read_profile_once(client) is None
    row = await stored_profile()
    assert row is not None and row.data == feed.profile and row.fact_id is None
    assert feed.requests == ["/v1/profile"]


async def test_the_profile_is_read_on_becoming_active_and_before_the_feed(
    person: UUID,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """At every activation, once, before the feed (4.7: the stored row of a
    restored base is old, not empty); while it is not read, the feed is
    not."""
    inv = await invoice(person)
    feed = FakeVelpay()
    feed.add(fact("invoice.paid", inv.key))
    feed.force("/v1/profile", 503)
    sleeps: list[float] = []

    async def no_sleep(seconds: float) -> None:
        sleeps.append(seconds)
        if len(feed.requests) > 3:
            raise asyncio.CancelledError

    real_sleep = asyncio.sleep
    monkeypatch.setattr(reader, "_pause", no_sleep)
    async with get_engine().connect() as conn:
        assert await reader.try_lock(conn)
        try:
            async with feed.client() as client:
                task = asyncio.create_task(reader.read(conn, client))
                while len(feed.requests) < 4 and not task.done():
                    await real_sleep(0.01)
                task.cancel()
                with pytest.raises(asyncio.CancelledError):
                    await task
        finally:
            await reader._release(conn)
    assert feed.requests[:3] == ["/v1/profile", "/v1/profile", "/v1/facts"]
    assert sleeps[0] == reader._SHORT_PAUSE_SECONDS
    assert (await stored_profile()) is not None
    assert (await fresh_invoice(inv.key)).status == "paid"


@pytest.mark.parametrize(
    ("answer", "pause"),
    [
        (401, reader._LONG_PAUSE_SECONDS),
        (503, reader._SHORT_PAUSE_SECONDS),
        (httpx.ConnectError("down"), reader._SHORT_PAUSE_SECONDS),
        ("not json", reader._LONG_PAUSE_SECONDS),
    ],
)
async def test_a_profile_that_cannot_be_read_is_tried_again(
    answer: Any,
    pause: float,
) -> None:
    feed = FakeVelpay()
    feed.force("/v1/profile", answer)
    async with feed.client() as client:
        assert await reader.read_profile_once(client) == pause
    assert await stored_profile() is None


async def test_a_read_profile_not_of_its_form_is_logged_and_not_stored() -> None:
    """The answer came: the reader goes on to the feed, the stored row is
    kept, an error in the log."""
    feed = FakeVelpay()
    feed.profile = profile_body(currency="euro")
    with capture_logs() as logs:
        async with feed.client() as client:
            assert await reader.read_profile_once(client) is None
    assert await stored_profile() is None
    assert "velpay_profile_not_of_form" in [e["event"] for e in logs]


async def test_profile_changed_replaces_the_stored_profile() -> None:
    feed = FakeVelpay()
    async with feed.client() as client:
        await reader.read_profile_once(client)
    later = profile_body(min=500)
    first = fact("profile.changed", data=profile_body(min=200))
    second = fact("profile.changed", data=later)
    assert await apply_one(first) is Applied.APPLIED
    assert await apply_one(second) is Applied.APPLIED
    row = await stored_profile()
    assert row is not None and row.data == later and row.fact_id == UUID(second["id"])


async def test_a_profile_with_no_channel_is_stored_as_it_is() -> None:
    """min = max = null, no channel: the contract's "no top-up now" (4.7)."""
    empty = profile_body(min=None, max=None, channels=[])
    assert await apply_one(fact("profile.changed", data=empty)) is Applied.APPLIED
    row = await stored_profile()
    assert row is not None and row.data == empty


@pytest.mark.parametrize(
    "bad",
    [
        None,
        [],
        {"currency": "eur"},
        profile_body(currency="EURO"),
        profile_body(min="100"),
        profile_body(max=True),
        profile_body(external_hosts="pay.agent.example"),
        profile_body(external_hosts=[1]),
        profile_body(channels={}),
        profile_body(channels=[1]),
        profile_body(channels=[{"id": "card"}]),
        profile_body(
            channels=[{**profile_body()["channels"][0], "fee": {"percent": 0}}]
        ),
    ],
)
async def test_profile_changed_not_of_its_form_is_held_and_the_stored_one_kept(
    bad: Any,
) -> None:
    good = fact("profile.changed", data=profile_body())
    await apply_one(good)
    item = fact("profile.changed", data=bad)
    if bad is None:
        item.pop("data", None)
    assert await apply_one(item) is Applied.HELD
    assert [r.reason for r in await held()] == ["bad_profile"]
    row = await stored_profile()
    assert row is not None and row.fact_id == UUID(good["id"])


async def test_a_profile_in_another_currency_is_stored_with_an_alarm() -> None:
    """Stored -- the invoice endpoint (BE-312) closes on it -- and an error
    in the log. The pair: the instance's currency raises nothing."""
    other = "UAH" if settings.currency != "uah" else "EUR"
    with capture_logs() as logs:
        await apply_one(fact("profile.changed", data=profile_body()))
    assert "velpay_profile_currency_mismatch" not in [e["event"] for e in logs]
    with capture_logs() as logs:
        await apply_one(fact("profile.changed", data=profile_body(currency=other)))
    [alarm] = [e for e in logs if e["event"] == "velpay_profile_currency_mismatch"]
    assert alarm["log_level"] == "error"
    row = await stored_profile()
    assert row is not None and row.data["currency"] == other


# ---------------------------------------------------------------------------
# 6. The process
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("enabled", "payments", "wanted"),
    [
        (True, True, True),
        (True, False, False),
        (False, True, False),
        (False, False, False),
    ],
)
def test_the_reader_starts_only_with_the_option_and_its_switch(
    monkeypatch: pytest.MonkeyPatch,
    enabled: bool,
    payments: bool,
    wanted: bool,
) -> None:
    monkeypatch.setattr(settings, "velpay_feed_enabled", enabled)
    monkeypatch.setattr(settings, "option_payments", payments)
    assert reader.reader_wanted() is wanted


def test_the_lifespan_starts_the_reader_by_that_condition_alone() -> None:
    main = (BACKEND / "app" / "main.py").read_text(encoding="utf-8")
    assert main.count("run_reader()") == 1
    block = main[main.index("if reader_wanted():") : main.index("run_reader()")]
    assert "create_task(" in block


async def test_a_database_error_on_fact_n_rolls_n_back_and_acknowledges_up_to_n_minus_1(
    person: UUID,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Fact N fails: its writes are rolled back, the ack names N-1, and the
    next read starts at N -- one credit in the end."""
    first = await invoice(person)
    second = await invoice(person)
    feed = FakeVelpay()
    one = feed.add(fact("invoice.paid", first.key))
    two = feed.add(fact("invoice.paid", second.key))
    real = reader.apply_fact
    calls = {"n": 0}

    async def failing(session: AsyncSession, item: Any) -> Applied:
        calls["n"] += 1
        applied = await real(session, item)
        if item.get("id") == two["id"] and calls["n"] == 2:
            raise OperationalError("SELECT 1", None, Exception("the base went away"))
        return applied

    monkeypatch.setattr(reader, "apply_fact", failing)
    async with feed.client() as client:
        assert await reader.read_once(client) == reader._SHORT_PAUSE_SECONDS
        assert feed.acks == [one["seq"]]
        assert (await fresh_invoice(second.key)).status == "issued"
        assert (await money(person, second.id))[3] == 0
        assert UUID(two["id"]) not in await claimed()
        assert await reader.read_once(client) == 0.0
    assert feed.acks == [one["seq"], two["seq"]]
    assert (await money(person, second.id))[3] == 1
    assert (await money(person, first.id))[3] == 1


async def test_a_database_error_on_the_first_fact_acknowledges_nothing(
    person: UUID,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    inv = await invoice(person)
    feed = FakeVelpay()
    feed.add(fact("invoice.paid", inv.key))

    async def failing(session: AsyncSession, item: Any) -> Applied:
        raise OperationalError("SELECT 1", None, Exception("down"))

    monkeypatch.setattr(reader, "apply_fact", failing)
    async with feed.client() as client:
        assert await reader.read_once(client) == reader._SHORT_PAUSE_SECONDS
    assert feed.acks == []


async def test_two_readers_on_one_fact_credit_once(
    person: UUID,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The moment the lock changes hands: two readers take the same fact.
    The holder has claimed it and stands in its transaction; the rival
    waits on the claim's key, then finds the fact claimed."""
    inv = await invoice(person)
    item = fact("invoice.paid", inv.key)
    result = await race(
        monkeypatch,
        holder=lambda s: apply_fact(s, item),
        pause_in=(facts_module, "_claim"),
        pause="after",
        rival=lambda s: apply_fact(s, dict(item)),
    )
    assert_no_deadlock(result)
    assert result.rival_waited
    assert result.holder.result is Applied.APPLIED
    assert result.rival.result is Applied.SKIPPED
    assert (await money(person, inv.id))[3] == 1
    assert len(await topup_jobs(person)) == 1


async def test_two_paid_facts_of_one_key_at_once_credit_once(
    person: UUID,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Two ids, one key, side by side: the invoice's row lock orders them;
    the second finds the invoice paid and is held."""
    inv = await invoice(person)
    first = fact("invoice.paid", inv.key)
    second = fact("invoice.paid", inv.key)
    result = await race(
        monkeypatch,
        holder=lambda s: apply_fact(s, first),
        pause_in=(facts_module, "_credit"),
        pause="before",
        rival=lambda s: apply_fact(s, second),
    )
    assert_no_deadlock(result)
    assert result.rival_waited
    assert result.holder.result is Applied.APPLIED
    assert result.rival.result is Applied.HELD
    assert [r.reason for r in await held()] == ["key_already_paid"]
    balance, user_sum, company, rows = await money(person, inv.id)
    assert (balance, rows, user_sum + company) == (50000, 1, 0)


async def test_one_reader_holds_the_lock() -> None:
    engine = get_engine()
    async with engine.connect() as one, engine.connect() as two:
        assert await reader.try_lock(one)
        assert not await reader.try_lock(two)
        await reader._release(one)
        assert await reader.try_lock(two)
        await reader._release(two)


def test_the_readers_key_is_named_in_every_place_that_lists_the_keys() -> None:
    """Five advisory locks of the one-bigint form; a new one is named back in
    every place that lists the keys, and the reader names the other four. The
    fifth was the reader of meet's feed (BE-401) until BE-422: that one took a
    class in the two-int4 key space (tests/test_be422_meet.py holds it), and
    the places at the stream services came (stream/places.py). It lists the
    others by name alone."""
    for place in (
        "app/core/comms_listener.py",
        "app/core/events/relay.py",
        "app/modules/users/service.py",
    ):
        source = (BACKEND / place).read_text(encoding="utf-8")
        assert "4_701_311_000_311" in source, place
        assert "Five advisory locks" in source or "Four other" in source, place
    places = (BACKEND / "app/modules/stream/places.py").read_text(encoding="utf-8")
    assert "velpay/reader.py _READER_ADVISORY_LOCK_KEY" in places
    own = (BACKEND / "app/modules/velpay/reader.py").read_text(encoding="utf-8")
    for key in (
        "4_701_047_000_047", "4_701_134_000_134", "4_701_202_000_202",
        "4_220_422_000_001",
    ):
        assert key in own, key
    assert reader._READER_ADVISORY_LOCK_KEY == 4_701_311_000_311


async def test_the_user_of_an_invoice_cannot_be_deleted(person: UUID) -> None:
    """CRITICAL-02: RESTRICT on topup_invoices.user_id."""
    await invoice(person)
    async with get_session_factory()() as session:
        with pytest.raises(Exception, match="foreign key"):
            await session.execute(
                text("DELETE FROM users WHERE id = :id"), {"id": person}
            )
        await session.rollback()


async def test_a_key_is_one_invoice(person: UUID) -> None:
    first = await invoice(person)
    async with get_session_factory()() as session:
        session.add(
            TopupInvoice(
                key=first.key,
                user_id=person,
                idempotency_key=uuid4().hex,
                amount_cents=1,
                currency=settings.currency,
                lang="en",
                issued_at=first.issued_at,
                expires_at=first.expires_at,
            )
        )
        with pytest.raises(Exception, match="uq_topup_invoices_key"):
            await session.commit()
