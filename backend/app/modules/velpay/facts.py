# =============================================================================
# VELO Backend -- one fact of velpay's feed, applied (BE-311)
# =============================================================================
#
# velpay -- contract for products, sections 5 and 7. apply_fact acts on ONE
# fact in the caller's transaction (no commit, P-01): the reader commits it
# and only then acknowledges it to the feed (reader.py) -- 7.2: record,
# commit, acknowledge.
#
# THE CLAIM. A fact with a good id is first claimed: its row in
# velpay_facts, INSERT ... ON CONFLICT DO NOTHING, the first write of the
# transaction. A second delivery of the fact finds the row and does nothing.
# A second reader on the same fact (two workers in the moment the advisory
# lock changes hands, reader.py) waits on the row's key until the first
# commits, then finds it -- or, if the first rolled back, claims it itself.
# So a fact is acted on once, whoever reads it, however often it comes.
#
# ONE CREDIT PER KEY (7.1). invoice.paid takes the invoice's row FOR NO KEY
# UPDATE and credits only an invoice not yet paid: two invoice.paid facts of
# one key, with two ids, are applied one after the other, and the second
# finds the invoice paid and is held (key_already_paid).
#
# LOCK ORDER: the fact's row (the claim) -> the invoice's row -> the user's
# row (record_user_ledger, FOR NO KEY UPDATE). velpay/models.py says so too.
#
# WHAT IS APPLIED, by type (5.2):
#   invoice.paid -- the invoice not yet paid, in whatever other state
#     (issued, expired -- a late payment, 5.3; refused, whatever its code --
#     no_method is not final, 6), the amount and the currency the
#     invoice's (5.5; the invoice keeps velo's lowercase form, the fact
#     carries velpay's upper case) and the currency the instance's: the
#     credit -- user +N, company -N (TOPUP), reason topup:{invoice.id} --
#     the invoice paid, wallet.topup_confirmed. Money left the person's account and the
#     invoice is ours: it is credited.
#   invoice.overpaid -- held, never credited (owner, 08.12: until a manual
#     refund at the agent).
#   invoice.attempt_failed -- the invoice's last_code; its state stays.
#   invoice.expired -- an issued or refused invoice becomes expired.
#   invoice.refused -- an issued or refused invoice becomes refused, with
#     its code.
#   profile.changed -- the stored profile replaced (velpay_profile).
#   any other type -- nothing (9.3: a type this velo does not know).
# A fact that changes nothing (expired of a paid invoice, say) is ignored.
#
# WHAT IS HELD (velpay_held_facts, an error in the log, acknowledged all the
# same -- the feed does not stop, 4.3, 5.1, 5.5): a field of 5.1 missing or
# not of its form; an invoice.* fact of a key velo has no invoice of; a
# paid fact whose amount or currency is not the invoice's, or of an invoice
# already paid; an invoice whose currency is not the instance's; overpaid;
# a profile.changed whose data is not the form of 4.7.
#
# THE FORM OF A FACT is read by the readers below (fact_id, fact_seq,
# fact_type, fact_amount, fact_currency, fact_payment, fact_at): what the
# reader acts on and what the admin's list of held facts shows
# (velpay/held.py, BE-330) are read by the same functions.
# =============================================================================

import hashlib
import json
import re
from datetime import UTC, datetime
from enum import StrEnum
from typing import Any
from uuid import UUID

import structlog
from sqlalchemy import select, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.events.notify import emit_notification
from app.modules.payments.models import CompanyLedgerType
from app.modules.payments.service import record_company_ledger, record_user_ledger
from app.modules.users.models import User
from app.modules.velpay.models import (
    PROFILE_ROW,
    FactOutcome,
    HeldReason,
    InvoiceStatus,
    TopupInvoice,
    VelpayFact,
    VelpayHeldFact,
    VelpayProfile,
)

logger = structlog.get_logger()


class FactType(StrEnum):
    """The types of contract 5.2."""

    PAID = "invoice.paid"
    OVERPAID = "invoice.overpaid"
    ATTEMPT_FAILED = "invoice.attempt_failed"
    EXPIRED = "invoice.expired"
    REFUSED = "invoice.refused"
    PROFILE_CHANGED = "profile.changed"


INVOICE_TYPES = frozenset(t for t in FactType if t.startswith("invoice."))
MONEY_TYPES = frozenset({FactType.PAID, FactType.OVERPAID})

# What fits the columns a fact's values are kept in.
_TYPE_MAX_LENGTH = 64
_CODE_MAX_LENGTH = 64
_HELD_KEY_MAX_LENGTH = 200
_CURRENCY = re.compile(r"[A-Z]{3}")

TOPUP_REASON = "topup:{invoice_id}"


class Applied(StrEnum):
    """What apply_fact did -- the outcome of the fact's row, or SKIPPED: the
    fact was acted on before (its id claimed, or the same fact held)."""

    APPLIED = FactOutcome.APPLIED.value
    HELD = FactOutcome.HELD.value
    IGNORED = FactOutcome.IGNORED.value
    SKIPPED = "skipped"


# -- The form of a fact ------------------------------------------------------


def _int(value: Any) -> int | None:
    """An integer of JSON -- a bool is not one, though Python says so."""
    return value if type(value) is int else None


def fact_id(fact: Any) -> UUID | None:
    """The fact's id (5.1), when it is a UUID."""
    raw = fact.get("id") if isinstance(fact, dict) else None
    if not isinstance(raw, str):
        return None
    try:
        return UUID(raw)
    except ValueError:
        return None


def fact_seq(fact: Any) -> int | None:
    """The fact's seq (5.1), when it is an integer >= 0 -- what an ack
    names (4.3)."""
    seq = _int(fact.get("seq")) if isinstance(fact, dict) else None
    return seq if seq is not None and seq >= 0 else None


def fact_type(fact: Any) -> str | None:
    """The fact's type (5.1), when it is a string that fits the column it is
    kept in (velpay_facts.type)."""
    kind = fact.get("type") if isinstance(fact, dict) else None
    return kind if isinstance(kind, str) and len(kind) <= _TYPE_MAX_LENGTH else None


def _data(fact: Any) -> dict[str, Any] | None:
    data = fact.get("data") if isinstance(fact, dict) else None
    return data if isinstance(data, dict) else None


def fact_amount(fact: Any) -> int | None:
    """`data.amount` (5.1), when it is an integer > 0."""
    data = _data(fact)
    amount = _int(data.get("amount")) if data is not None else None
    return amount if amount is not None and amount > 0 else None


def fact_currency(fact: Any) -> str | None:
    """`data.currency` (5.1), when it is three capital letters -- velpay's
    border form (2.2). The reader compares a paid fact's currency as it
    came (_money); this is what is shown of it."""
    data = _data(fact)
    currency = data.get("currency") if data is not None else None
    if isinstance(currency, str) and _CURRENCY.fullmatch(currency):
        return currency
    return None


def fact_payment(fact: Any) -> str | None:
    """`data.payment` (5.1) -- the payment's number at the agent, what a
    refund is made against -- when it is a string, not empty."""
    data = _data(fact)
    payment = data.get("payment") if data is not None else None
    return payment if isinstance(payment, str) and payment else None


def fact_at(fact: Any) -> datetime | None:
    """`at` (5.1), when it is ISO 8601 with its zone: a time without one is
    no moment."""
    raw = fact.get("at") if isinstance(fact, dict) else None
    if not isinstance(raw, str):
        return None
    try:
        moment = datetime.fromisoformat(raw)
    except ValueError:
        return None
    return moment if moment.tzinfo is not None else None


def digest(fact: Any) -> str:
    """sha256 of the fact's canonical JSON: the same fact, the same digest,
    however its keys came ordered."""
    canonical = json.dumps(
        fact,
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _nullable_int(value: Any) -> bool:
    return value is None or _int(value) is not None


def profile_problem(data: Any) -> str | None:
    """What in `data` is not the profile of 4.7, or None. Fields this velo
    does not know are left alone (9.3)."""
    if not isinstance(data, dict):
        return "not an object"
    currency = data.get("currency")
    if not isinstance(currency, str) or not _CURRENCY.fullmatch(currency):
        return "currency"
    if not _nullable_int(data.get("min")) or not _nullable_int(data.get("max")):
        return "min/max"
    hosts = data.get("external_hosts")
    if not isinstance(hosts, list) or not all(isinstance(h, str) for h in hosts):
        return "external_hosts"
    channels = data.get("channels")
    if not isinstance(channels, list):
        return "channels"
    for channel in channels:
        if not isinstance(channel, dict):
            return "a channel"
        if not all(
            isinstance(channel.get(name), str) for name in ("id", "kind", "direction")
        ):
            return "a channel's id, kind or direction"
        if not _nullable_int(channel.get("min")) or not _nullable_int(
            channel.get("max")
        ):
            return "a channel's min/max"
        fee = channel.get("fee")
        if not (
            isinstance(fee, dict)
            and isinstance(fee.get("percent"), str)
            and _int(fee.get("fixed")) is not None
            and isinstance(fee.get("payer"), str)
        ):
            return "a channel's fee"
    return None


def _money(fact: dict[str, Any]) -> tuple[int, str] | None:
    """`data.amount` (an integer > 0) and `data.currency` (a string) of a
    paid or overpaid fact (5.1), or None."""
    data = _data(fact)
    amount = fact_amount(fact)
    currency = data.get("currency") if data is not None else None
    if amount is None or not isinstance(currency, str):
        return None
    return amount, currency


def _key(fact: dict[str, Any]) -> str | None:
    key = fact.get("key")
    return key if isinstance(key, str) and key else None


# -- Writes ------------------------------------------------------------------


async def _claim(
    session: AsyncSession,
    fid: UUID,
    fact: dict[str, Any],
) -> bool:
    """The fact's row in velpay_facts -- the first write of the fact's
    transaction. False: the fact was claimed before."""
    claimed = await session.execute(
        pg_insert(VelpayFact)
        .values(
            id=fid,
            seq=fact_seq(fact),
            type=fact_type(fact),
            outcome=FactOutcome.IGNORED.value,
        )
        .on_conflict_do_nothing(index_elements=[VelpayFact.id])
        .returning(VelpayFact.id)
    )
    return claimed.scalar_one_or_none() is not None


async def _settle(
    session: AsyncSession,
    fid: UUID | None,
    outcome: FactOutcome,
) -> Applied:
    if fid is not None:
        await session.execute(
            update(VelpayFact).where(VelpayFact.id == fid).values(outcome=outcome.value)
        )
    return Applied(outcome.value)


async def _hold(
    session: AsyncSession,
    fact: Any,
    fid: UUID | None,
    reason: HeldReason,
) -> Applied:
    """Keep the fact for a person and raise the alarm. A fact held before
    (its digest, or its id) is not held twice: SKIPPED."""
    key = _key(fact) if isinstance(fact, dict) else None
    held = await session.execute(
        pg_insert(VelpayHeldFact)
        .values(
            digest=digest(fact),
            fact_id=fid,
            key=key if key is not None and len(key) <= _HELD_KEY_MAX_LENGTH else None,
            fact=fact,
            reason=reason.value,
        )
        .on_conflict_do_nothing()
        .returning(VelpayHeldFact.id)
    )
    if held.scalar_one_or_none() is None:
        return Applied.SKIPPED
    kind = fact.get("type") if isinstance(fact, dict) else None
    logger.error(
        "velpay_fact_held",
        reason=reason.value,
        fact_id=str(fid) if fid is not None else None,
        seq=fact_seq(fact),
        type=kind if isinstance(kind, str) else None,
        key=key,
    )
    return await _settle(session, fid, FactOutcome.HELD)


async def store_profile(
    session: AsyncSession,
    data: dict[str, Any],
    fid: UUID | None,
) -> None:
    """Replace the stored profile (one row); an error in the log when its
    currency is not the instance's -- the invoice endpoint (BE-312) reads
    the stored profile and closes on it."""
    currency = data["currency"]
    await session.execute(
        pg_insert(VelpayProfile)
        .values(id=PROFILE_ROW, data=data, fact_id=fid)
        .on_conflict_do_update(
            index_elements=[VelpayProfile.id],
            set_={
                "data": data,
                "fact_id": fid,
                "updated_at": datetime.now(UTC),
            },
        )
    )
    if currency != settings.currency.upper():
        logger.error(
            "velpay_profile_currency_mismatch",
            profile_currency=currency,
            instance_currency=settings.currency.upper(),
        )


async def _credit(
    session: AsyncSession,
    invoice: TopupInvoice,
    fid: UUID,
) -> None:
    """The credit of a paid invoice (5.2, 7.1): both ledgers, the invoice
    paid, the person told -- in the caller's transaction."""
    amount = invoice.amount_cents
    reason = TOPUP_REASON.format(invoice_id=invoice.id)
    await record_user_ledger(
        user_id=invoice.user_id,
        amount_cents=amount,
        reason=reason,
        session=session,
    )
    await record_company_ledger(
        amount_cents=-amount,
        ledger_type=CompanyLedgerType.TOPUP.value,
        reason=reason,
        reference_id=invoice.id,
        session=session,
    )
    invoice.status = InvoiceStatus.PAID.value
    invoice.paid_at = datetime.now(UTC)
    invoice.paid_fact_id = fid
    user = await session.get(User, invoice.user_id)
    if user is None:  # RESTRICT keeps the row while the invoice is there
        raise LookupError(f"user {invoice.user_id} of invoice {invoice.id}")
    await emit_notification(
        session,
        idempotency_key=f"topup-confirmed:{invoice.id}",
        type="wallet.topup_confirmed",
        target_type="user",
        target_value=str(invoice.user_id),
        action_data={
            "action": "open_wallet",
            "params": {},
            "amount": f"{amount / 100:.2f}",
            "balance": f"{user.balance_cents / 100:.2f}",
        },
    )
    await session.flush()
    logger.info(
        "velpay_topup_credited",
        invoice_id=str(invoice.id),
        fact_id=str(fid),
        amount_cents=amount,
    )


# -- One fact ------------------------------------------------------------------


async def apply_fact(session: AsyncSession, fact: Any) -> Applied:
    """Act on one fact of the feed, in the caller's transaction."""
    fid = fact_id(fact)
    if fid is None:  # no fact is acted on without its id (5.1)
        return await _hold(session, fact, None, HeldReason.BAD_FIELD)
    if not await _claim(session, fid, fact):
        return Applied.SKIPPED
    kind = fact.get("type")
    if fact_seq(fact) is None or not isinstance(kind, str):
        return await _hold(session, fact, fid, HeldReason.BAD_FIELD)
    if kind == FactType.PROFILE_CHANGED:
        data = fact.get("data")
        problem = profile_problem(data)
        if problem is not None:
            logger.error("velpay_profile_not_of_form", problem=problem)
            return await _hold(session, fact, fid, HeldReason.BAD_PROFILE)
        await store_profile(session, data, fid)
        return await _settle(session, fid, FactOutcome.APPLIED)
    if kind not in INVOICE_TYPES:
        logger.info("velpay_fact_type_unknown", type=kind[:_TYPE_MAX_LENGTH])
        return await _settle(session, fid, FactOutcome.IGNORED)
    return await _apply_invoice_fact(session, fact, fid, FactType(kind))


async def _apply_invoice_fact(
    session: AsyncSession,
    fact: dict[str, Any],
    fid: UUID,
    kind: FactType,
) -> Applied:
    key = _key(fact)
    money = _money(fact) if kind in MONEY_TYPES else None
    if key is None or (kind in MONEY_TYPES and money is None):
        return await _hold(session, fact, fid, HeldReason.BAD_FIELD)
    invoice = (
        await session.execute(
            select(TopupInvoice)
            .where(TopupInvoice.key == key)
            .with_for_update(key_share=True)
        )
    ).scalar_one_or_none()
    if invoice is None:
        return await _hold(session, fact, fid, HeldReason.UNKNOWN_KEY)
    if kind == FactType.OVERPAID:
        return await _hold(session, fact, fid, HeldReason.OVERPAID)

    status = InvoiceStatus(invoice.status)
    if kind == FactType.PAID and money is not None:
        amount, currency = money
        if status == InvoiceStatus.PAID:
            return await _hold(session, fact, fid, HeldReason.KEY_ALREADY_PAID)
        if amount != invoice.amount_cents:
            return await _hold(session, fact, fid, HeldReason.AMOUNT_MISMATCH)
        # velpay's border is upper case (2.2), velo's form lower case: the
        # fact's code is the invoice's in upper case, exactly -- `uah` in a
        # fact is another code.
        if currency != invoice.currency.upper():
            return await _hold(session, fact, fid, HeldReason.CURRENCY_MISMATCH)
        if invoice.currency != settings.currency:
            return await _hold(session, fact, fid, HeldReason.CURRENCY_NOT_INSTANCE)
        await _credit(session, invoice, fid)
        return await _settle(session, fid, FactOutcome.APPLIED)

    if status == InvoiceStatus.PAID:  # its money is in; nothing later moves it
        return await _settle(session, fid, FactOutcome.IGNORED)
    data = fact.get("data")
    code = data.get("code") if isinstance(data, dict) else None
    code = code if isinstance(code, str) and len(code) <= _CODE_MAX_LENGTH else None

    if kind == FactType.ATTEMPT_FAILED:
        if code is None:
            return await _settle(session, fid, FactOutcome.IGNORED)
        invoice.last_code = code
    elif kind == FactType.EXPIRED:
        if status == InvoiceStatus.EXPIRED:
            return await _settle(session, fid, FactOutcome.IGNORED)
        invoice.status = InvoiceStatus.EXPIRED.value
    else:  # REFUSED
        if status == InvoiceStatus.EXPIRED:
            logger.info("velpay_refused_after_expired", key=key)
            return await _settle(session, fid, FactOutcome.IGNORED)
        invoice.status = InvoiceStatus.REFUSED.value
        invoice.last_code = code
    await session.flush()
    return await _settle(session, fid, FactOutcome.APPLIED)
