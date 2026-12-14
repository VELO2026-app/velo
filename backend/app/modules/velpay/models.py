# =============================================================================
# VELO Backend -- velpay: top-up invoices, the facts read, the profile (BE-311)
# =============================================================================
#
# topup_invoices -- velo's request to top a wallet up (velpay -- contract
#   for products, section 2): what was signed into the invoice's token, and
#   where the feed of facts has taken it. The rows are issued by the
#   invoice endpoint (invoices.py, BE-312), one per (person, Idempotency-Key);
#   the reader of the feed (facts.py) is the only writer of `status`,
#   `last_code`, `paid_at`, `paid_fact_id`.
# velpay_facts -- every fact of the feed this instance has acted on, by its
#   id (contract 5.1: a UUID, the same on every delivery). Its row is the
#   FIRST write of the fact's transaction (facts.py, the claim): a second
#   delivery, or a second reader on the same fact, finds it and does
#   nothing. Held facts are claimed too when their id is good.
# velpay_held_facts -- a fact velo did not apply and keeps for a person to
#   sort out (contract 4.3, 5.5): the fact whole, as it came, why, and when.
#   Unique by the digest of the fact, which a fact with no good id still
#   has; unique by the fact's id besides, when it has one. The admin's mark
#   "refund made" (BE-330, owner's ruling 47) -- refunded_at and
#   refunded_by_user_id, both or neither -- is written by velpay/held.py
#   alone; the reader (facts.py) never sets it.
# velpay_profile -- the last state of velpay's profile (contract 4.7, 5.2
#   profile.changed): one row, replaced whole.
#
# FK POLICY (CRITICAL-02): topup_invoices.user_id is RESTRICT, as every
# financial table's (payments/models.py).
#
# LOCK ORDER of a fact (facts.py): the fact's row in velpay_facts (the
# claim) -> the invoice's row (FOR NO KEY UPDATE) -> the user's row
# (record_user_ledger). Only the reader writes facts, and it takes them in
# that order alone.
# =============================================================================

import enum
from datetime import datetime
from typing import Any
from uuid import UUID

from sqlalchemy import (
    BigInteger,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Integer,
    String,
    UniqueConstraint,
    func,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.dialects.postgresql import UUID as PGUUID
from sqlalchemy.orm import Mapped, mapped_column

from app.core.comms import IDEMPOTENCY_KEY_MAX
from app.core.database import Base
from app.core.mixins import TimestampMixin, UUIDMixin


class InvoiceStatus(enum.StrEnum):
    """Where the feed has taken an invoice. ISSUED: signed, nothing heard
    yet. PAID: credited -- the one terminal state. EXPIRED, REFUSED: no
    payment yet; a later invoice.paid still credits (contract 5.3, 6
    no_method)."""

    ISSUED = "issued"
    PAID = "paid"
    EXPIRED = "expired"
    REFUSED = "refused"


class HeldReason(enum.StrEnum):
    """Why a fact was held instead of applied (velpay_held_facts.reason)."""

    # a field of contract 5.1 missing or not of its form
    BAD_FIELD = "bad_field"
    # an invoice.* fact of a key velo has no invoice of (contract 5.5)
    UNKNOWN_KEY = "unknown_key"
    # invoice.paid of a key already credited by another fact (contract 7.1)
    KEY_ALREADY_PAID = "key_already_paid"
    # invoice.paid whose amount is not the invoice's (contract 5.5)
    AMOUNT_MISMATCH = "amount_mismatch"
    # invoice.paid whose currency is not the invoice's, case and all (5.5)
    CURRENCY_MISMATCH = "currency_mismatch"
    # the invoice's currency is not the instance's: velo's ledgers are kept
    # in the instance's currency
    CURRENCY_NOT_INSTANCE = "currency_not_instance"
    # invoice.overpaid: held until a manual refund at the agent (owner, 08.12)
    OVERPAID = "overpaid"
    # profile.changed whose data is not the form of contract 4.7
    BAD_PROFILE = "bad_profile"


class FactOutcome(enum.StrEnum):
    """What velo did with a claimed fact."""

    APPLIED = "applied"
    HELD = "held"
    # a type this velo does not know (contract 9.3), or nothing to change
    IGNORED = "ignored"


def _sql_list(values: type[enum.StrEnum]) -> str:
    return ", ".join(repr(v.value) for v in values)


KEY_MAX_LENGTH = 64
"""Contract 2.2: 1-64 characters of A-Z a-z 0-9 _ -."""


class TopupInvoice(UUIDMixin, TimestampMixin, Base):
    """One invoice: the fields signed into its token (contract 2.2), the
    person whose wallet it tops up, and its state by the feed."""

    __tablename__ = "topup_invoices"
    __table_args__ = (
        CheckConstraint("amount_cents > 0", name="ck_topup_invoice_amount"),
        CheckConstraint(
            f"status IN ({_sql_list(InvoiceStatus)})",
            name="ck_topup_invoice_status",
        ),
        CheckConstraint(
            "expires_at > issued_at",
            name="ck_topup_invoice_lifetime",
        ),
        CheckConstraint(
            "(status = 'paid') = (paid_at IS NOT NULL AND paid_fact_id IS NOT NULL)",
            name="ck_topup_invoice_paid",
        ),
        # BE-312: one invoice per press of "Top up" -- the client's key, the
        # person's alone (core/comms.py IDEMPOTENCY_HEADER, 1..200 chars).
        UniqueConstraint(
            "user_id",
            "idempotency_key",
            name="uq_topup_invoices_idempotency_key",
        ),
    )

    # Contract 2.2 `key`: the idempotency key of the invoice in velpay, one
    # invoice for ever (2.5).
    key: Mapped[str] = mapped_column(String(KEY_MAX_LENGTH), unique=True)
    # CRITICAL-02: RESTRICT -- a person with a financial record stays.
    user_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="RESTRICT"),
        index=True,
    )
    # The client's Idempotency-Key of the press that issued it (BE-312).
    idempotency_key: Mapped[str] = mapped_column(String(IDEMPOTENCY_KEY_MAX))
    # `amount`, minor units of `currency`.
    amount_cents: Mapped[int] = mapped_column(Integer)
    # `currency`: lowercase ISO 4217, the one form of a currency inside
    # velo (core/currency.py) -- this column is a money table's and the
    # start's check reads it (core/currency_guard.py). The invoice is
    # signed, and a fact compared, in upper case: velpay's border (2.2).
    currency: Mapped[str] = mapped_column(String(3))
    # `lang`, a BCP 47 tag.
    lang: Mapped[str] = mapped_column(String(35))
    # `iat`, `exp`: whole seconds, UTC.
    issued_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))

    status: Mapped[str] = mapped_column(
        String(20),
        default=InvoiceStatus.ISSUED.value,
        server_default=InvoiceStatus.ISSUED.value,
    )
    # The code of the last invoice.attempt_failed or invoice.refused
    # (contract 6), for the waiting screen.
    last_code: Mapped[str | None] = mapped_column(String(64), default=None)
    paid_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
        default=None,
    )
    # The invoice.paid fact that credited it.
    paid_fact_id: Mapped[UUID | None] = mapped_column(
        PGUUID(as_uuid=True),
        unique=True,
        default=None,
    )


class VelpayFact(Base):
    """A fact of the feed velo has acted on -- applied, held or ignored."""

    __tablename__ = "velpay_facts"
    __table_args__ = (
        CheckConstraint(
            f"outcome IN ({_sql_list(FactOutcome)})",
            name="ck_velpay_fact_outcome",
        ),
    )

    # Contract 5.1 `id`; no default -- velpay names it.
    id: Mapped[UUID] = mapped_column(PGUUID(as_uuid=True), primary_key=True)
    # `seq` and `type` as they came, when of their form (a held fact's may
    # not be).
    seq: Mapped[int | None] = mapped_column(BigInteger, default=None)
    type: Mapped[str | None] = mapped_column(String(64), default=None)
    outcome: Mapped[str] = mapped_column(String(20))
    processed_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
    )


class VelpayHeldFact(UUIDMixin, Base):
    """A fact kept for a person: not applied, acknowledged to the feed."""

    __tablename__ = "velpay_held_facts"
    __table_args__ = (
        CheckConstraint(
            f"reason IN ({_sql_list(HeldReason)})",
            name="ck_velpay_held_reason",
        ),
        CheckConstraint(
            "(refunded_at IS NULL) = (refunded_by_user_id IS NULL)",
            name="ck_velpay_held_refund_mark",
        ),
    )

    # sha256 of the fact's canonical JSON (keys sorted, no spaces): one row
    # per fact however often it comes, a fact with no good id included.
    digest: Mapped[str] = mapped_column(String(64), unique=True)
    # The fact's id when it has a good one.
    fact_id: Mapped[UUID | None] = mapped_column(
        PGUUID(as_uuid=True),
        unique=True,
        default=None,
    )
    # `key` when it has one, to find a person's invoice by.
    key: Mapped[str | None] = mapped_column(String(200), default=None, index=True)
    # The fact whole, as it came.
    fact: Mapped[Any] = mapped_column(JSONB)
    reason: Mapped[str] = mapped_column(String(32))
    held_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
    )
    # BE-330: the mark "refund made" -- when, and by which admin (no FK, as
    # finance/models.py InvoiceMark.issued_by_user_id); both or neither.
    refunded_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
        default=None,
    )
    refunded_by_user_id: Mapped[UUID | None] = mapped_column(
        PGUUID(as_uuid=True),
        default=None,
    )


PROFILE_ROW = 1


class VelpayProfile(Base):
    """The last state of velpay's profile (contract 4.7): one row."""

    __tablename__ = "velpay_profile"
    __table_args__ = (
        CheckConstraint(f"id = {PROFILE_ROW}", name="ck_velpay_profile_one_row"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    # GET /v1/profile's body, or profile.changed's `data` -- the same form.
    # No column of its own for the currency: it is velpay's profile's, not
    # money of velo's, and a `currency` column would put it under the
    # start's check (core/currency_guard.py) -- a profile of another
    # currency is an alarm (facts.py), not a refused start.
    data: Mapped[Any] = mapped_column(JSONB)
    # The profile.changed fact that wrote it; None -- read by GET /v1/profile.
    fact_id: Mapped[UUID | None] = mapped_column(
        PGUUID(as_uuid=True),
        default=None,
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
        onupdate=func.now(),
    )
