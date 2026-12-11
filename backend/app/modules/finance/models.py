# =============================================================================
# VELO Backend -- prices and rates, each from a day on (BE-246); the marks of
# issued company invoices (BE-248, InvoiceMark); the terms of an event for a
# company (BE-323, EventTerms at the end)
# =============================================================================
#
# ONE TABLE FOR FOUR KINDS, one row per (kind, target, first day):
#   company_price        -- a company's price of one participant-session; the
#                           target is the company, a closed school (BE-247);
#   master_rate          -- a psychologist's own rate of one session; the
#                           target is the master (users.id);
#   default_master_rate  -- the instance's rate of a master with no rate of
#                           their own on that day; no target;
#   default_practice_price -- the price a new paid practice starts with in
#                           its form (BE-344): the master changes it as he
#                           likes, and a practice already made keeps its own
#                           -- a starting value, not a price anyone pays by
#                           itself (owner, 10.12); no target.
# A value holds from effective_from, included, until the day before the
# next row of the same kind and target; the last holds on. A day is a day of
# the instance's time zone (core/instance_time.py).
#
# NO FOREIGN KEYS, ON PURPOSE. A curator deletes a school as a row
# (schools/service.py), and the outcome of a session keeps its company as a
# bare id (bookings/outcome_models.py, a snapshot). A cascade from the
# school would take the price of sessions already held out of the invoices
# that count them. target_id is therefore an id as it was, like a snapshot.
#
# A ROW IS THE VALUE OF ITS DAY, not one entry of a log: setting the same
# day again replaces amount_cents and set_by (owner ruling, BE-246 gate),
# and the audit log keeps what it was (finance/prices.py set_price). So the
# history of a target has one period per first day.
#
# Money in minor units of the instance's currency (BE-295) -- like a
# practice's price, a value here carries no currency of its own.
# =============================================================================

import enum
from datetime import date, datetime
from uuid import UUID

from sqlalchemy import (
    BigInteger,
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    Integer,
    String,
    UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import UUID as PGUUID
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base
from app.core.mixins import TimestampMixin, UUIDMixin


class PriceKind(enum.StrEnum):
    COMPANY_PRICE = "company_price"
    MASTER_RATE = "master_rate"
    DEFAULT_MASTER_RATE = "default_master_rate"
    DEFAULT_PRACTICE_PRICE = "default_practice_price"


# The kinds whose value belongs to one company or one master.
TARGETED_KINDS = frozenset({PriceKind.COMPANY_PRICE, PriceKind.MASTER_RATE})

# The highest amount accepted, in minor units: 10 000 000 of the currency,
# the bound the admin's screen takes (FE-356). Within Postgres' integer.
MAX_AMOUNT_CENTS = 1_000_000_000


def _sql_list(values: frozenset[PriceKind] | type[PriceKind]) -> str:
    return ", ".join(repr(v.value) for v in sorted(values))


class FinancePrice(UUIDMixin, TimestampMixin, Base):
    """The value of one price or rate from its first day on."""

    __tablename__ = "finance_prices"
    __table_args__ = (
        CheckConstraint(
            f"kind IN ({_sql_list(PriceKind)})", name="ck_finance_price_kind",
        ),
        CheckConstraint(
            f"(kind IN ({_sql_list(TARGETED_KINDS)})) = (target_id IS NOT NULL)",
            name="ck_finance_price_target",
        ),
        CheckConstraint(
            f"amount_cents >= 0 AND amount_cents <= {MAX_AMOUNT_CENTS}",
            name="ck_finance_price_amount",
        ),
        # NULLS NOT DISTINCT: the instance's own kinds have no target, and
        # two NULLs must still be one day of one kind (Postgres 15+).
        UniqueConstraint(
            "kind", "target_id", "effective_from",
            name="uq_finance_prices_day",
            postgresql_nulls_not_distinct=True,
        ),
    )

    kind: Mapped[str] = mapped_column(String(32), nullable=False)
    # The company (schools.id) or the master (users.id); NULL for the
    # instance's own kinds. No FK -- see the header.
    target_id: Mapped[UUID | None] = mapped_column(
        PGUUID(as_uuid=True), nullable=True,
    )
    effective_from: Mapped[date] = mapped_column(Date, nullable=False)
    amount_cents: Mapped[int] = mapped_column(Integer, nullable=False)
    # The admin who set the value of this day last (users.id, no FK).
    set_by_user_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True), nullable=False,
    )

    def __repr__(self) -> str:
        return (
            f"<FinancePrice {self.kind} target={self.target_id} "
            f"from={self.effective_from} amount={self.amount_cents}>"
        )


class InvoiceMark(UUIDMixin, TimestampMixin, Base):
    """A company's invoice of one half-month marked issued (BE-248).

    One row per (company, half-month) while the mark stands; taking the
    mark back deletes the row (finance/invoices.py set_invoice_issued), and
    the audit log keeps both moves with what the mark held. While the row
    stands, the company's price of those days does not change
    (finance/prices.py set_price, THE LOCK OF ISSUED DAYS).

    The period is two days of the instance's time zone: period_start the
    1st or the 16th, period_end the 15th or the month's last day, included.

    THE SNAPSHOT (sessions, events, amount_cents, company_name) is what the
    invoice said when it was marked; events (BE-323) are its events, each
    one line at its agreed price, and amount_cents is the whole. The
    answers count the invoice afresh every time and compare: an outcome an
    admin corrects after the mark changes the count, never the mark --
    changed_since_issue says so. amount_cents is never NULL: an invoice
    whose price is missing is not marked (409 price_missing). company_name is the school's name at the mark, NULL
    only if the school was already gone then; a deleted school's invoices
    are named from it.

    NO FOREIGN KEY on company_id, like finance_prices.target_id and the
    outcomes' school_id: a curator deletes a school as a row (owner ruling
    I-11), and its issued invoices stay.
    """

    __tablename__ = "invoice_marks"
    __table_args__ = (
        CheckConstraint(
            "EXTRACT(DAY FROM period_start) IN (1, 16)",
            name="ck_invoice_mark_period_start",
        ),
        CheckConstraint(
            "period_end >= period_start",
            name="ck_invoice_mark_period_order",
        ),
        # BE-323: an invoice of events alone is marked too.
        CheckConstraint(
            "sessions >= 0 AND events >= 0 AND sessions + events > 0",
            name="ck_invoice_mark_lines",
        ),
        CheckConstraint("amount_cents >= 0", name="ck_invoice_mark_amount"),
        UniqueConstraint(
            "company_id", "period_start", name="uq_invoice_marks_company_period",
        ),
    )

    company_id: Mapped[UUID] = mapped_column(PGUUID(as_uuid=True), nullable=False)
    period_start: Mapped[date] = mapped_column(Date, nullable=False)
    period_end: Mapped[date] = mapped_column(Date, nullable=False)
    issued_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False,
    )
    # The admin who marked it (users.id, no FK).
    issued_by_user_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True), nullable=False,
    )
    sessions: Mapped[int] = mapped_column(Integer, nullable=False)
    # BE-323: the events of the invoice, each one line at its agreed price.
    events: Mapped[int] = mapped_column(
        Integer, default=0, server_default="0", nullable=False,
    )
    # A sum of many sessions' prices: beyond Postgres' integer at 21 million
    # of the currency, so a bigint.
    amount_cents: Mapped[int] = mapped_column(BigInteger, nullable=False)
    company_name: Mapped[str | None] = mapped_column(String(100), nullable=True)

    def __repr__(self) -> str:
        return (
            f"<InvoiceMark company={self.company_id} "
            f"{self.period_start}..{self.period_end} amount={self.amount_cents}>"
        )


class EventTerms(TimestampMixin, Base):
    """What a company and a psychologist agreed for ONE event (BE-323).

    An event is a practice whose service kind is billed per event
    (practices/service_kind_models.py billed_per_event) held for a company
    -- a closed school (finance/events.py). The company pays the whole event
    at price_cents, whoever and however many come; the psychologist is paid
    rate_cents for it (read by BE-249 through finance/events.py
    event_rates). Each is agreed for this one event (owner, PM-33 08.12):
    no "from a day on" here, one row per practice, its value replaced in
    place and the audit log keeping what it was.

    NULL is "not agreed yet", 0 is an agreed value (like finance_prices).
    A row with both NULL is not kept: clearing the last one deletes it.

    A FOREIGN KEY on the practice, unlike the snapshots of finance: a
    practice row is never deleted (a draft is deleted by its status), and
    the terms of a practice mean nothing without it.
    """

    __tablename__ = "finance_event_terms"
    __table_args__ = (
        CheckConstraint(
            f"price_cents IS NULL OR (price_cents >= 0 AND price_cents <= "
            f"{MAX_AMOUNT_CENTS})",
            name="ck_event_terms_price",
        ),
        CheckConstraint(
            f"rate_cents IS NULL OR (rate_cents >= 0 AND rate_cents <= "
            f"{MAX_AMOUNT_CENTS})",
            name="ck_event_terms_rate",
        ),
        CheckConstraint(
            "price_cents IS NOT NULL OR rate_cents IS NOT NULL",
            name="ck_event_terms_not_empty",
        ),
    )

    practice_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("practices.id", ondelete="CASCADE"),
        primary_key=True,
    )
    # The company's price of the whole event, minor units; NULL -- not yet.
    price_cents: Mapped[int | None] = mapped_column(Integer, nullable=True)
    # The psychologist's rate of the whole event, minor units; NULL -- not yet.
    rate_cents: Mapped[int | None] = mapped_column(Integer, nullable=True)
    # The admin who wrote the terms last (users.id, no FK).
    set_by_user_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True), nullable=False,
    )

    def __repr__(self) -> str:
        return (
            f"<EventTerms practice={self.practice_id} "
            f"price={self.price_cents} rate={self.rate_cents}>"
        )
