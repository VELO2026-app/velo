# =============================================================================
# VELO Backend -- Admin finance: accruals to masters schemas (BE-249)
# =============================================================================
#
# The screen "Начисления мастерам", after the frontend's proposal (Linear:
# "Goodo · финансы: предложенный контракт API", section 5), as the BE-249
# gate settled it:
#   - no field of payouts (paid, payout status, remaining, last paid): no
#     source of a payout exists -- GooDo has no withdrawal, and withdrawals
#     are the wallet's, not the accruals';
#   - events (company events, BE-323) counted apart: not in attended nor
#     in payable_sessions, in accrued_cents;
#   - each event a line of its master's row (BE-342), event_lines, one per
#     event counted: len(event_lines) == events. The line names the event
#     as the company's invoice does (admin/finance/schemas.py
#     CompanyInvoiceEventLine: the same practice_id, practice_title,
#     scheduled_at, session_date, service_kind, in the invoice's order),
#     its company, and the master's rate agreed for it instead of the
#     company's price;
#   - rate_state is the five states of finance/accruals.py; accrued_cents
#     is null when a rate is missing, and the totals count those masters.
# The tiles of a master's card are not here: they are the master's cabinet's
# too, finance/accruals_schemas.py MasterMonthAccrual (BE-306).
# Money: minor units, one currency per answer (the instance's).
# =============================================================================

from datetime import date, datetime
from uuid import UUID

from pydantic import BaseModel


class AccrualEventLine(BaseModel):
    """One company event of a master's row (BE-342)."""

    practice_id: UUID
    # The practice's title now.
    practice_title: str
    # The event's start.
    scheduled_at: datetime
    # Its day in the instance's time zone -- the day of its month.
    session_date: date
    # The value of its service kind now (billed per event).
    service_kind: str
    # The company -- the practice's closed school now -- and its name.
    company_id: UUID
    company_name: str
    # The master's rate agreed for the event; null -- not agreed yet (the
    # row's rate_state is then missing).
    rate_cents: int | None


class AccrualRow(BaseModel):
    master_id: UUID
    name: str
    # The master's methods as his profile has them now.
    methods: list[str]
    attended: int
    late_cancel_and_no_show: int
    # Every paid session: attended + late_cancel_and_no_show.
    payable_sessions: int
    # Company events held (BE-323), each at its agreed rate.
    events: int
    # Those events, one line each, by their moment then practice (BE-342).
    event_lines: list[AccrualEventLine]
    # empty | missing | events | single | mixed
    rate_state: str
    # The rate of a session when single; else null.
    rate_cents: int | None
    # Null when a session or an event lacks a rate (missing).
    accrued_cents: int | None


class AccrualTotals(BaseModel):
    masters: int
    attended: int
    late_cancel_and_no_show: int
    payable_sessions: int
    events: int
    # The sum of every master with a sum: those missing a rate are not in
    # it -- they are counted in masters_without_rate.
    accrued_cents: int
    masters_without_rate: int
    # The sessions' rates that are known, averaged, rounded down; null when
    # no session has one. Events are not in it.
    average_rate_cents: int | None


class Accruals(BaseModel):
    month: str
    currency: str
    items: list[AccrualRow]
    totals: AccrualTotals

