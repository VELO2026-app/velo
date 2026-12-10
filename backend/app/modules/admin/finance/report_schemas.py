# =============================================================================
# VELO Backend -- Admin finance: the month report schemas (BE-250)
# =============================================================================
#
# Money in minor units of the instance's currency (settings.currency). A
# share is a whole percent of the month's revenue, null when the month has
# none; a change is a whole percent against the month before, null when that
# month had none (admin/finance/report.py header).
# =============================================================================

from typing import Literal

from pydantic import BaseModel


class KindFigures(BaseModel):
    """One service kind of the B2C segment (BE-318)."""

    # The kind's value; null -- sessions without a kind (a practice taken
    # before the catalog had kinds, or an instance without a catalog).
    service_kind: str | None
    # The kind's name in the catalog, a retired kind's too; null with it.
    label: str | None
    # Billable B2C sessions of the month of this kind.
    sessions: int
    # Money paid in the app for the month's sessions of this kind.
    revenue_cents: int
    share_pct: int | None
    change_pct: int | None


class SegmentFigures(BaseModel):
    """One segment of the month: b2b, then b2c -- always both."""

    segment: Literal["b2b", "b2c"]
    # Billable sessions: b2b -- of the companies' invoices; b2c -- of the
    # app, but the bookings of a company event.
    sessions: int
    # Company events: each one invoice line at its agreed price. 0 in b2c.
    events: int
    # b2b -- the invoiced sums; b2c -- the money paid in the app.
    revenue_cents: int
    share_pct: int | None
    change_pct: int | None
    # The b2c revenue by service kind; empty in b2b.
    service_kinds: list[KindFigures]


class MonthPoint(BaseModel):
    """One month of the series."""

    month: str
    revenue_cents: int
    # May be negative.
    margin_cents: int


class MonthReport(BaseModel):
    """GET /admin/finance/report?month=YYYY-MM."""

    month: str
    currency: str
    segments: list[SegmentFigures]
    revenue_cents: int
    revenue_change_pct: int | None
    # B2B and B2C billable sessions; company events are not sessions.
    billable_sessions: int
    # Of billable_sessions: late cancels and no-shows.
    late_cancel_and_no_show_sessions: int
    # Companies with a half of the month whose invoice misses a price: that
    # half is not in the B2B revenue.
    companies_without_price: int
    # The masters' accruals of the month that are known (BE-249).
    master_costs_cents: int
    # Masters whose accrual of the month misses a rate: not in the costs.
    masters_without_rate: int
    master_costs_share_pct: int | None
    # Revenue minus costs; may be negative.
    margin_cents: int
    margin_share_pct: int | None
    margin_change_pct: int | None
    # The month and the five before it, the oldest first.
    series: list[MonthPoint]
