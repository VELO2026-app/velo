# =============================================================================
# VELO Backend -- accruals to masters: what the instance pays them (BE-249)
# =============================================================================
#
# What the instance owes each master for a period, at the rates agreed --
# counted from the outcomes of sessions (bookings/outcome_models.py) and the
# rates (finance/prices.py), never from the wallet (owner, 07.12). The
# wallet's ledgers -- the master's sales, the school's share of a curator
# (BE-302) -- are another account; an accrual is what the rate gives.
#
# master_accruals is the one function. The admin's screens read it
# (admin/finance/accruals_router.py), the month's report its masters' costs
# (BE-250), a psychologist's cabinet his own (BE-306). Its form is fixed by
# the BE-249 gate: a change of it is the dispatcher's word.
#
# A MASTER'S MONTH -- the tiles of his card and of his cabinet -- is
# master_month_accrual, read by both routers (BE-306): the month against
# the month before, in the form of finance/accruals_schemas.py. A month is
# `YYYY-MM` of 2000..2100: MONTH_PATTERN, checked by the caller's query,
# then month_days.
#
# A PERIOD is days of the instance's time zone, both included
# (core/instance_time.py instance_day_bounds) -- a session at 23:30 UTC of a
# month's last day is the next day in Kyiv, and of the next month.
#
# THE SESSIONS: every outcome of BILLABLE_OUTCOMES -- attended, a late
# cancel, a no-show -- B2B and B2C alike, of the master its snapshot names,
# on the day of its session_at, at the master's rate of that day
# (master_rates_on: his own, else the instance's default, else none). A late
# cancel and a no-show are paid the usual rate (GooDo, PM-33 08.12).
#
# THE EVENTS (BE-323, finance/events.py): a company event held in the
# period -- status completed, its day instance_day(scheduled_at) -- is ONE
# line of its practice's master at the rate agreed for it (event_rates),
# whoever and however many came. The line carries what the admin's report
# shows of it (BE-342): the practice's title and service kind and its
# company -- the school, by id and name -- all read now, as the company's
# invoice reads them (admin/finance/invoices.py); a master's events are by
# their moment, then practice, the invoice's order.
# Its bookings are no session: the outcomes
# leave the sessions by the event's own predicate, company_event_clause(),
# read now -- so every outcome is in exactly one place, a session or its
# event's line (BE-249 gate). A webinar, a group or a training outside a
# company is an ordinary practice: its paid bookings are sessions at the
# usual rate (owner, BE-249 gate).
#
# NONE IS NOT ZERO (finance/prices.py): a session with no rate that day, an
# event with no rate agreed, leave the master's sum unknown -- None, and
# the state missing; a rate of 0 is a rate.
#
# THE RATE STATE of a master -- the five states of an invoice (BE-248/323):
#   empty   -- no session and no event: sum 0;
#   missing -- a session or an event without a rate: no sum (None);
#   events  -- events alone, every one rated: the sum, no rate;
#   single  -- every session at one rate: the rate (of a session) and the
#              sum, its events included;
#   mixed   -- the rate changed inside the period: the sum, no rate.
#
# Counted afresh on every read, nothing stored: an outcome an admin
# corrects, a rate set for days past, reach the next read. Five queries at
# most, however many sessions.
# =============================================================================

from dataclasses import dataclass
from datetime import date, datetime, timedelta
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.core.config import settings
from app.core.instance_time import instance_day, instance_day_bounds
from app.modules.bookings.outcome_models import (
    BILLABLE_OUTCOMES,
    SessionOutcome,
    SessionOutcomeRow,
)
from app.modules.finance.accruals_schemas import MasterMonthAccrual
from app.modules.finance.events import (
    company_event_clause,
    event_rates,
    not_company_event_clause,
)
from app.modules.finance.prices import master_rates_on
from app.modules.practices.models import Practice, PracticeStatus
from app.modules.schools.models import School

_BILLABLE = sorted(outcome.value for outcome in BILLABLE_OUTCOMES)

# A month of a query: `YYYY-MM`, 2000-01..2100-12 -- local midnights beyond
# those years would leave the range of datetime (core/instance_time.py
# instance_day_bounds). Every route that takes a month checks it by this.
MONTH_PATTERN = r"^(20\d{2}|2100)-(0[1-9]|1[0-2])$"


@dataclass(frozen=True)
class SessionAccrual:
    """One billable outcome of a master's session."""

    booking_id: UUID
    practice_id: UUID
    # instance_day(session_at)
    day: date
    # attended | late_cancel | no_show
    outcome: str
    # b2b | b2c
    segment: str
    # The master's rate that day; None -- none holds.
    rate_cents: int | None


@dataclass(frozen=True)
class EventAccrual:
    """One company event a master held."""

    practice_id: UUID
    # The practice's title now.
    practice_title: str
    # The event's start.
    scheduled_at: datetime
    # instance_day(scheduled_at)
    day: date
    # The value of its service kind now (billed per event).
    service_kind: str
    # The company -- the practice's closed school -- and its name, now.
    company_id: UUID
    company_name: str
    # The rate agreed for it; None -- not agreed.
    rate_cents: int | None


@dataclass(frozen=True)
class MasterAccrual:
    """A master's accruals of a period: his sessions, by day then booking,
    and his events, by their moment then practice -- and what they make."""

    master_id: UUID
    sessions: tuple[SessionAccrual, ...]
    events: tuple[EventAccrual, ...]

    def _count(self, outcome: SessionOutcome) -> int:
        return sum(1 for s in self.sessions if s.outcome == outcome.value)

    @property
    def attended(self) -> int:
        return self._count(SessionOutcome.ATTENDED)

    @property
    def late_cancel(self) -> int:
        return self._count(SessionOutcome.LATE_CANCEL)

    @property
    def no_show(self) -> int:
        return self._count(SessionOutcome.NO_SHOW)

    @property
    def payable_sessions(self) -> int:
        """Every session paid; the events are not sessions."""
        return len(self.sessions)

    @property
    def rate_state(self) -> str:
        """The module header's five states."""
        rates = [s.rate_cents for s in self.sessions]
        if not rates and not self.events:
            return "empty"
        if any(r is None for r in [*rates, *(e.rate_cents for e in self.events)]):
            return "missing"
        if not rates:
            return "events"
        return "single" if len(set(rates)) == 1 else "mixed"

    @property
    def rate_cents(self) -> int | None:
        """The rate of a session when every session has one and the same."""
        if self.rate_state != "single":
            return None
        return self.sessions[0].rate_cents

    @property
    def accrued_cents(self) -> int | None:
        """The sessions' rates and the events' rates; None when any lacks
        one, 0 for nothing."""
        if self.rate_state == "missing":
            return None
        return sum(s.rate_cents for s in self.sessions) + sum(
            e.rate_cents for e in self.events
        )


def month_days(month: str) -> tuple[date, date]:
    """The first and the last day of `month` (`YYYY-MM`, checked by the
    caller against MONTH_PATTERN)."""
    first = date.fromisoformat(f"{month}-01")
    following = (first.replace(day=28) + timedelta(days=4)).replace(day=1)
    return first, following - timedelta(days=1)


async def master_month_accrual(
    session: AsyncSession, master_id: UUID, month: str,
) -> MasterMonthAccrual:
    """One master's `month` (MONTH_PATTERN, checked by the caller) against
    the month before -- the tiles of his card and of his cabinet (module
    header, A MASTER'S MONTH). The caller knows the master: a master with
    nothing in the month is his empty month, not an error."""
    start, end = month_days(month)
    before_start, _ = month_days((start - timedelta(days=1)).strftime("%Y-%m"))
    now = await master_accruals(session, start, end, master_id=master_id)
    before = await master_accruals(
        session, before_start, start - timedelta(days=1), master_id=master_id,
    )
    accrual = now[0] if now else MasterAccrual(master_id, (), ())
    previous = before[0].payable_sessions if before else 0
    return MasterMonthAccrual(
        master_id=master_id,
        month=month,
        currency=settings.currency,
        sessions=accrual.payable_sessions,
        sessions_change=accrual.payable_sessions - previous,
        attended=accrual.attended,
        late_cancel_and_no_show=accrual.late_cancel + accrual.no_show,
        events=len(accrual.events),
        rate_state=accrual.rate_state,
        rate_cents=accrual.rate_cents,
        accrued_cents=accrual.accrued_cents,
    )


async def master_accruals(
    session: AsyncSession,
    start: date,
    end: date,
    *,
    master_id: UUID | None = None,
) -> list[MasterAccrual]:
    """Every master's accruals of the days start..end of the instance, both
    included -- or one master's (module header). A master with neither a
    session nor an event in the period is not in the list; by master_id."""
    lower, upper = instance_day_bounds(start, end)

    outcomes = (
        select(
            SessionOutcomeRow.master_id,
            SessionOutcomeRow.booking_id,
            SessionOutcomeRow.practice_id,
            SessionOutcomeRow.session_at,
            SessionOutcomeRow.outcome,
            SessionOutcomeRow.segment,
        )
        .join(Practice, Practice.id == SessionOutcomeRow.practice_id)
        .where(
            SessionOutcomeRow.outcome.in_(_BILLABLE),
            SessionOutcomeRow.session_at >= lower,
            SessionOutcomeRow.session_at < upper,
            # BE-323: a booking of a company event is paid by the event.
            not_company_event_clause(),
        )
    )
    # The company is joined by its key: company_event_clause() keeps only a
    # practice whose closed school exists, so the join drops no event and
    # doubles none. An alias, not School: the clause's EXISTS correlates on
    # every table of the enclosing FROM, and with School there its subquery
    # is left no FROM -- SQLAlchemy refuses to compile it.
    company = aliased(School)
    held = (
        select(
            Practice.master_id,
            Practice.id,
            Practice.title,
            Practice.scheduled_at,
            Practice.service_kind,
            Practice.school_id,
            company.name.label("school_name"),
        )
        .join(company, company.id == Practice.school_id)
        .where(
            Practice.status == PracticeStatus.COMPLETED.value,
            Practice.scheduled_at >= lower,
            Practice.scheduled_at < upper,
            company_event_clause(),
        )
    )
    if master_id is not None:
        outcomes = outcomes.where(SessionOutcomeRow.master_id == master_id)
        held = held.where(Practice.master_id == master_id)

    session_rows = [
        (row, instance_day(row.session_at))
        for row in (await session.execute(outcomes)).all()
    ]
    event_rows = [
        (row, instance_day(row.scheduled_at))
        for row in (await session.execute(held)).all()
    ]
    rates = await master_rates_on(
        session, [(row.master_id, day) for row, day in session_rows],
    )
    agreed = await event_rates(session, [row.id for row, _ in event_rows])

    sessions: dict[UUID, list[SessionAccrual]] = {}
    for row, day in session_rows:
        rate = rates[(row.master_id, day)]
        sessions.setdefault(row.master_id, []).append(
            SessionAccrual(
                booking_id=row.booking_id,
                practice_id=row.practice_id,
                day=day,
                outcome=row.outcome,
                segment=row.segment,
                rate_cents=rate.amount_cents if rate is not None else None,
            )
        )
    events: dict[UUID, list[EventAccrual]] = {}
    for row, day in event_rows:
        events.setdefault(row.master_id, []).append(
            EventAccrual(
                practice_id=row.id,
                practice_title=row.title,
                scheduled_at=row.scheduled_at,
                day=day,
                service_kind=row.service_kind,
                company_id=row.school_id,
                company_name=row.school_name,
                rate_cents=agreed[row.id],
            )
        )

    return [
        MasterAccrual(
            master_id=master,
            sessions=tuple(
                sorted(
                    sessions.get(master, []),
                    key=lambda s: (s.day, str(s.booking_id)),
                )
            ),
            events=tuple(
                sorted(
                    events.get(master, []),
                    key=lambda e: (e.scheduled_at, str(e.practice_id)),
                )
            ),
        )
        for master in sorted({*sessions, *events}, key=str)
    ]
