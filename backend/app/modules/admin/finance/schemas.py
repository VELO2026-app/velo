# =============================================================================
# VELO Backend -- Admin finance: the shapes of prices, rates and invoices
# =============================================================================
#
# The shapes the admin's screens take. BE-246 (FE-356 "prices and rates",
# FE-357 the company card): a value with its days (PricePeriodResponse), a
# target with its history (PricedResponse), the whole screen
# (FinancePricesResponse) and a change (PriceChangeRequest). BE-248 (FE-354
# "to invoice companies"): a half-month's invoices (CompanyInvoices), one
# company's (CompanyInvoiceRow, CompanyInvoiceDetail with its sessions) and
# the mark (SetInvoiceIssuedRequest). Money in minor units of the instance's
# currency, named once per answer in `currency` (BE-295).
# =============================================================================

import re
from datetime import date, datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.modules.finance.models import MAX_AMOUNT_CENTS

_DAY = re.compile(r"\d{4}-\d{2}-\d{2}")


class PricePeriodResponse(BaseModel):
    """One value of a price or a rate and the days it holds."""

    amount_cents: int
    # The first day it holds, a day of the instance's time zone.
    effective_from: date
    # The last day it holds, included; null -- it holds on (the latest one,
    # whether it holds today or starts on a coming day).
    effective_to: date | None
    # The admin who set this day's value last, ready to show.
    changed_by_name: str


class PricedResponse(BaseModel):
    """A price or a rate with its history."""

    # ISO 4217 code of every amount: the instance's currency.
    currency: str
    # The instance's day this answer was counted on (BE-329): `current` is
    # the value holding on it, and a form's "from" starts on it -- not on
    # the viewer's day, which in another zone is another date.
    today: date
    # The value holding today (the instance's day); null -- none yet, or
    # only a coming one.
    current: PricePeriodResponse | None
    # Every value, the latest first, a coming one included; one per first day.
    history: list[PricePeriodResponse]


class PriceChangeRequest(BaseModel):
    """A value and the first day it holds.

    A past day is accepted: the value holds from it on, and the days before
    it keep theirs. The same first day again replaces that day's value.
    Strict: an amount is a JSON integer (no 10.0, no "10", no true), a day is
    a `YYYY-MM-DD` string that names a real day -- not a moment, not another
    form.
    """

    model_config = ConfigDict(extra="forbid")

    amount_cents: int = Field(ge=0, le=MAX_AMOUNT_CENTS, strict=True)
    effective_from: date

    @field_validator("effective_from", mode="before")
    @classmethod
    def _a_day_string(cls, value: object) -> object:
        # Lax date parsing would take "2026-03-01T00:00:00" and a number
        # of seconds; a day of a price is written one way only.
        if not isinstance(value, str) or not _DAY.fullmatch(value):
            raise ValueError("a day is YYYY-MM-DD")
        return value


class RateBucket(BaseModel):
    """How many verified masters are paid one rate today."""

    rate_cents: int
    masters: int


class CompanyPriceRow(BaseModel):
    """A company -- a closed school (BE-247) -- and its price holding today."""

    company_id: UUID
    company_name: str
    current: PricePeriodResponse | None


class FinancePricesResponse(BaseModel):
    """Everything the "prices and rates" screen shows (FE-356).

    Not here: the billing rule and the platform's commission -- the session's
    outcome (BE-245) and the shares (BE-302) own them.
    """

    currency: str
    # The price a new paid practice starts with (BE-344).
    default_practice_price: PricedResponse
    # The rate of a master without a rate of their own on a day.
    default_master_rate: PricedResponse
    # Verified masters by the rate holding today -- their own, else the
    # default -- the highest first.
    rate_distribution: list[RateBucket]
    # Verified masters with no rate today at all: no own rate and no default.
    masters_without_rate: int
    # Every closed school, by name.
    companies: list[CompanyPriceRow]


# -- Company invoices (BE-248) -------------------------------------------------

# single: every session at one price (its events, if any, in the sum);
# mixed: the price changed inside the half; missing: a session has no price,
# or an event no agreed price -- no sum; events: events alone, every one
# priced (BE-323); empty: no billable session and no event (a company's
# detail without either, or an issued invoice whose lines all went away).
InvoicePriceState = Literal["single", "mixed", "missing", "events", "empty"]
# open: the half still runs (or lies ahead); due: it ended, not marked;
# issued: marked.
InvoiceStatus = Literal["open", "due", "issued"]
BillableOutcome = Literal["attended", "late_cancel", "no_show"]


class CompanyInvoiceRow(BaseModel):
    """One company's invoice of one half-month, counted now."""

    company_id: UUID
    # The school's name; a deleted school's from its marks; null -- neither.
    company_name: str | None
    # Billable sessions of the half (attended, late cancel, no-show); the
    # bookings of an event are none of them (BE-323).
    sessions: int
    # Events of the half (BE-323): each one line at its agreed price.
    events: int
    price_state: InvoicePriceState
    # The price of one session -- only when single.
    unit_price_cents: int | None
    # The sum of the events alone: null when an event has no agreed price,
    # 0 without events (BE-323).
    events_amount_cents: int | None
    # The sum to invoice, sessions and events: null when missing, 0 when
    # empty.
    amount_cents: int | None
    status: InvoiceStatus
    # When it was marked; null unless issued.
    issued_at: datetime | None
    # Issued, and the count or the sum now differs from the mark's (an
    # outcome corrected after the mark); false unless issued.
    changed_since_issue: bool


class CompanyInvoices(BaseModel):
    """The company invoices of one half-month."""

    month: str
    half: int
    # The half's days in the instance's time zone, both included.
    period_start: date
    period_end: date
    currency: str
    # Every company with billable sessions or events in the half, or with a
    # mark on it.
    items: list[CompanyInvoiceRow]
    total_sessions: int
    # BE-323: the events of every company.
    total_events: int
    # The sum of every company with a sum: those missing a price are not in
    # it -- they are counted in companies_without_price.
    total_amount_cents: int
    companies_without_price: int


class InvoiceOutcomeCounts(BaseModel):
    attended: int
    late_cancel: int
    no_show: int


class CompanyInvoiceLine(BaseModel):
    """One billable session behind an invoice."""

    booking_id: UUID
    practice_id: UUID
    # The practice's title now.
    practice_title: str
    # The session's moment as its outcome recorded it.
    scheduled_at: datetime
    # The session's day in the instance's time zone -- the day its price
    # and its half are taken from.
    session_date: date
    member_name: str
    outcome: BillableOutcome
    # The company's price on session_date; null -- none set that day.
    price_cents: int | None


class CompanyInvoiceEventLine(BaseModel):
    """One event behind an invoice (BE-323): billed as a whole at its
    agreed price, whoever and however many came."""

    practice_id: UUID
    # The practice's title now.
    practice_title: str
    # The event's start.
    scheduled_at: datetime
    # Its day in the instance's time zone -- the day its half is taken from.
    session_date: date
    # The value of its service kind (billed per event).
    service_kind: str
    # The psychologist who held it.
    master_name: str
    # The company's agreed price of the whole event; null -- not agreed yet.
    price_cents: int | None


class CompanyInvoiceDetail(CompanyInvoiceRow):
    """One company's invoice with the sessions it is checked against."""

    month: str
    half: int
    period_start: date
    period_end: date
    currency: str
    counts: InvoiceOutcomeCounts
    # Every billable session of the half, by its moment; not paged. The
    # bookings of an event are not here: the event is (BE-323).
    lines: list[CompanyInvoiceLine]
    # Every event of the half, by its moment; not paged (BE-323). Named
    # beside `lines`: `events` is the row's count.
    event_lines: list[CompanyInvoiceEventLine]


class SetInvoiceIssuedRequest(BaseModel):
    """Mark a company's invoice of a half issued, or take the mark back."""

    model_config = ConfigDict(extra="forbid")

    issued: bool = Field(strict=True)
