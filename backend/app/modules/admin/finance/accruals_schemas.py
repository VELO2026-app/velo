# =============================================================================
# VELO Backend -- Admin finance: accruals to masters schemas (BE-249)
# =============================================================================
#
# The screens "Начисления мастерам" and the tiles of a master's card, after
# the frontend's proposal (Linear: "Goodo · финансы: предложенный контракт
# API", section 5), as the BE-249 gate settled it:
#   - no field of payouts (paid, payout status, remaining, last paid): no
#     source of a payout exists -- GooDo has no withdrawal, and withdrawals
#     are the wallet's, not the accruals';
#   - events (company events, BE-323) counted apart: not in attended nor
#     in payable_sessions, in accrued_cents;
#   - rate_state is the five states of finance/accruals.py; accrued_cents
#     is null when a rate is missing, and the totals count those masters.
# Money: minor units, one currency per answer (the instance's).
# =============================================================================

from uuid import UUID

from pydantic import BaseModel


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


class MasterMonthAccrual(BaseModel):
    """The tiles of a master's card for a month."""

    master_id: UUID
    month: str
    currency: str
    # Paid sessions of the month.
    sessions: int
    # Paid sessions against the month before, in sessions ("+9").
    sessions_change: int
    events: int
    rate_state: str
    rate_cents: int | None
    accrued_cents: int | None
