# =============================================================================
# VELO Backend -- Admin finance: the month report (BE-250)
# =============================================================================
#
# One month of the instance -- days of its time zone -- and the five months
# before it: revenue B2B and B2C, the masters' costs, the margin. Counted
# afresh on every read; nothing of it is stored.
#
# REVENUE B2B -- from sessions (owner, 07.12): what the companies are
# invoiced, with the invoice's own arithmetic (admin/finance/invoices.py
# b2b_period, invoice_figures), so it cannot drift from the invoices. The
# month is summed by company and half: a half whose invoice misses a price
# is left out and its company counted in companies_without_price -- the sum
# is that of every invoice of the two halves with a sum (BE-248, BE-323).
# A company event is in it at its agreed price; its bookings are no session.
#
# REVENUE B2C -- from money (owner, 07.12): paid_cents of every COMPLETED
# purchase whose session's outcome lies in the month, by the day of its
# session_at -- whatever its segment and its outcome (owner, 10.12, the
# BE-250 gate):
#   - an employee who paid for a session of his company's practice paid
#     money: it is here, and the session is B2B, in the company's invoice;
#   - a booking of a company event that was paid for: its money is here,
#     and it is no session;
#   - an outcome an admin corrected to not_billable whose purchase stays
#     COMPLETED: the money stayed, it is here (BE-336 makes such a
#     correction refund, then the purchase is REFUNDED and counts nothing).
# A purchase is one per booking (purchases.booking_id unique); COMPLETED is
# final. It is split by the outcome's snapshot of the service kind (BE-318),
# a session without one in the row of kind null; the label of a kind is the
# catalog's, read by value, a retired kind included.
# SESSIONS B2C are the billable b2c outcomes of the month, but those of a
# company event (finance/events.py company_event_clause), which the company
# pays as a whole -- the predicate the accruals of BE-249 use.
#
# COSTS -- the accruals of BE-249 for the month (finance/accruals.py
# master_accruals), one call per month: the rule of an accrual over a period
# lives there alone. The sum of the masters' accrued_cents that is known;
# a master without a rate is counted in masters_without_rate, not summed.
#
# MARGIN -- revenue minus costs, both of what is known; it may be negative.
#
# SHARES are of the month's revenue, rounded; null when there is none.
# CHANGES are core/periods.py period_delta_pct against the month before --
# the last but one month of the series, not counted twice: null when that
# month had none, or a negative margin.
# =============================================================================

from collections import defaultdict
from dataclasses import dataclass, field
from uuid import UUID

from sqlalchemy import false, func, not_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.instance_time import instance_day_bounds
from app.core.periods import period_delta_pct
from app.modules.admin.finance.invoices import (
    b2b_period,
    half_of,
    invoice_figures,
)
from app.modules.admin.finance.report_schemas import (
    KindFigures,
    MonthPoint,
    MonthReport,
    SegmentFigures,
)
from app.modules.bookings.outcome_models import (
    BILLABLE_OUTCOMES,
    Segment,
    SessionOutcome,
    SessionOutcomeRow,
)
from app.modules.finance.accruals import master_accruals, month_days
from app.modules.finance.events import company_event_clause
from app.modules.payments.models import Purchase, PurchaseStatus
from app.modules.practices.models import Practice
from app.modules.practices.service_kind_models import PracticeServiceKind

SERIES_MONTHS = 6

_BILLABLE = sorted(outcome.value for outcome in BILLABLE_OUTCOMES)
_LATE_OR_ABSENT = frozenset(
    {SessionOutcome.LATE_CANCEL.value, SessionOutcome.NO_SHOW.value}
)


@dataclass
class _Month:
    """What one month counts (module header)."""

    month: str
    b2b_sessions: int = 0
    b2b_events: int = 0
    b2b_revenue: int = 0
    companies_without_price: int = 0
    b2c_sessions: dict[str | None, int] = field(default_factory=dict)
    b2c_revenue: dict[str | None, int] = field(default_factory=dict)
    late_cancel_and_no_show: int = 0
    costs: int = 0
    masters_without_rate: int = 0

    @property
    def revenue(self) -> int:
        return self.b2b_revenue + sum(self.b2c_revenue.values())

    @property
    def margin(self) -> int:
        return self.revenue - self.costs


def _months_back(month: str, count: int) -> list[str]:
    """`count` months ending with `month`, the oldest first."""
    year, number = (int(part) for part in month.split("-"))
    index = year * 12 + number - 1
    return [
        f"{i // 12:04d}-{i % 12 + 1:02d}"
        for i in range(index - count + 1, index + 1)
    ]


async def _b2b(session: AsyncSession, figures: _Month) -> None:
    first, last = month_days(figures.month)
    first_half_end = half_of(figures.month, 1).end
    period = await b2b_period(session, first, last)
    # One invoice per company and half: its session and event prices.
    invoices: dict[tuple[UUID, int], tuple[list, list]] = defaultdict(
        lambda: ([], [])
    )
    for line in period.sessions:
        half = 1 if line.day <= first_half_end else 2
        invoices[(line.company_id, half)][0].append(line.price_cents)
    for event in period.events:
        half = 1 if event.day <= first_half_end else 2
        invoices[(event.company_id, half)][1].append(event.price_cents)
    without_price: set[UUID] = set()
    for (company, _), (prices, event_prices) in invoices.items():
        _, _, amount = invoice_figures(prices, event_prices)
        if amount is None:
            without_price.add(company)
        else:
            figures.b2b_revenue += amount
    figures.b2b_sessions = len(period.sessions)
    figures.b2b_events = len(period.events)
    figures.companies_without_price = len(without_price)
    figures.late_cancel_and_no_show += sum(
        1 for line in period.sessions if line.outcome in _LATE_OR_ABSENT
    )


async def _b2c(session: AsyncSession, figures: _Month) -> None:
    start, end = instance_day_bounds(*month_days(figures.month))
    in_month = (
        SessionOutcomeRow.session_at >= start,
        SessionOutcomeRow.session_at < end,
    )
    sessions = await session.execute(
        select(
            SessionOutcomeRow.service_kind,
            SessionOutcomeRow.outcome,
            func.count(),
        )
        .join(Practice, Practice.id == SessionOutcomeRow.practice_id)
        .where(
            *in_month,
            SessionOutcomeRow.segment == Segment.B2C.value,
            SessionOutcomeRow.outcome.in_(_BILLABLE),
            # The predicate of the accruals (BE-249), in its own words: the
            # clause is NULL for a practice without a kind, coalesced to
            # false before NOT.
            not_(func.coalesce(company_event_clause(), false())),
        )
        .group_by(SessionOutcomeRow.service_kind, SessionOutcomeRow.outcome)
    )
    for kind, outcome, count in sessions.all():
        figures.b2c_sessions[kind] = figures.b2c_sessions.get(kind, 0) + count
        if outcome in _LATE_OR_ABSENT:
            figures.late_cancel_and_no_show += count
    money = await session.execute(
        select(SessionOutcomeRow.service_kind, func.sum(Purchase.paid_cents))
        .join(Purchase, Purchase.booking_id == SessionOutcomeRow.booking_id)
        .where(*in_month, Purchase.status == PurchaseStatus.COMPLETED.value)
        .group_by(SessionOutcomeRow.service_kind)
    )
    figures.b2c_revenue = {kind: int(paid) for kind, paid in money.all()}


async def _costs(session: AsyncSession, figures: _Month) -> None:
    first, last = month_days(figures.month)
    for accrual in await master_accruals(session, first, last):
        if accrual.accrued_cents is None:
            figures.masters_without_rate += 1
        else:
            figures.costs += accrual.accrued_cents


async def _month(session: AsyncSession, month: str) -> _Month:
    figures = _Month(month=month)
    await _b2b(session, figures)
    await _b2c(session, figures)
    await _costs(session, figures)
    return figures


def _share(part: int, revenue: int) -> int | None:
    return round(part * 100 / revenue) if revenue > 0 else None


async def _labels(
    session: AsyncSession, values: set[str],
) -> dict[str, tuple[str, int]]:
    """(label, display_order) of each kind by value -- retired ones too."""
    if not values:
        return {}
    rows = await session.execute(
        select(
            PracticeServiceKind.value,
            PracticeServiceKind.label,
            PracticeServiceKind.display_order,
        ).where(PracticeServiceKind.value.in_(values))
    )
    return {value: (label, order) for value, label, order in rows.all()}


async def month_report(session: AsyncSession, month: str) -> MonthReport:
    """The report of `month` (`YYYY-MM`; the router checked its form) with
    its series of SERIES_MONTHS months -- module header."""
    series = [
        await _month(session, m) for m in _months_back(month, SERIES_MONTHS)
    ]
    current, previous = series[-1], series[-2]
    revenue = current.revenue

    kinds = set(current.b2c_sessions) | set(current.b2c_revenue)
    labels = await _labels(session, {kind for kind in kinds if kind is not None})

    # A kind's value always has its row: the catalog retires, never deletes
    # (practices/service_kind_models.py), and a practice takes a value from
    # it. The row without a kind goes last.
    def kind_order(kind: str | None) -> tuple:
        if kind is None:
            return (1, 0, "")
        return (0, labels[kind][1], kind)

    kind_rows = [
        KindFigures(
            service_kind=kind,
            label=labels[kind][0] if kind is not None else None,
            sessions=current.b2c_sessions.get(kind, 0),
            revenue_cents=current.b2c_revenue.get(kind, 0),
            share_pct=_share(current.b2c_revenue.get(kind, 0), revenue),
            change_pct=period_delta_pct(
                current.b2c_revenue.get(kind, 0),
                previous.b2c_revenue.get(kind, 0),
            ),
        )
        for kind in sorted(kinds, key=kind_order)
    ]
    b2c_revenue = sum(current.b2c_revenue.values())
    b2c_sessions = sum(current.b2c_sessions.values())
    return MonthReport(
        month=month,
        currency=settings.currency,
        segments=[
            SegmentFigures(
                segment=Segment.B2B.value,
                sessions=current.b2b_sessions,
                events=current.b2b_events,
                revenue_cents=current.b2b_revenue,
                share_pct=_share(current.b2b_revenue, revenue),
                change_pct=period_delta_pct(
                    current.b2b_revenue, previous.b2b_revenue,
                ),
                service_kinds=[],
            ),
            SegmentFigures(
                segment=Segment.B2C.value,
                sessions=b2c_sessions,
                events=0,
                revenue_cents=b2c_revenue,
                share_pct=_share(b2c_revenue, revenue),
                change_pct=period_delta_pct(
                    b2c_revenue, sum(previous.b2c_revenue.values()),
                ),
                service_kinds=kind_rows,
            ),
        ],
        revenue_cents=revenue,
        revenue_change_pct=period_delta_pct(revenue, previous.revenue),
        billable_sessions=current.b2b_sessions + b2c_sessions,
        late_cancel_and_no_show_sessions=current.late_cancel_and_no_show,
        companies_without_price=current.companies_without_price,
        master_costs_cents=current.costs,
        masters_without_rate=current.masters_without_rate,
        master_costs_share_pct=_share(current.costs, revenue),
        margin_cents=current.margin,
        margin_share_pct=_share(current.margin, revenue),
        margin_change_pct=period_delta_pct(current.margin, previous.margin),
        series=[
            MonthPoint(month=m.month, revenue_cents=m.revenue, margin_cents=m.margin)
            for m in series
        ],
    )
