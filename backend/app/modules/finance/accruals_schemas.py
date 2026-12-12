# =============================================================================
# VELO Backend -- accruals to masters: the tiles of a master's month
# =============================================================================
#
# One form for both who read a master's month (BE-306): the admin, on the
# master's card (GET /api/v1/admin/finance/accruals/{master_id}), and the
# master himself, in his cabinet (GET /api/v1/masters/me/accruals). Counted
# by finance/accruals.py master_month_accrual alone.
#
# The fields after the frontend's proposal (Linear: "Goodo · финансы:
# предложенный контракт API", section 5), as the BE-249 gate settled them:
# no field of payouts; events (company events, BE-323) counted apart -- not
# in the sessions, in accrued_cents; rate_state the five states of
# finance/accruals.py, accrued_cents null when a rate is missing. BE-306 adds
# attended and late_cancel_and_no_show, the parts of the paid sessions --
# owner's ruling 33: a session the client missed is paid as well, and the
# tiles show how many of the paid ones were missed.
# Money: minor units, the instance's currency.
# =============================================================================

from uuid import UUID

from pydantic import BaseModel


class MasterMonthAccrual(BaseModel):
    """The tiles of a master's month."""

    master_id: UUID
    month: str
    currency: str
    # Paid sessions of the month: attended + late_cancel_and_no_show.
    sessions: int
    # Paid sessions against the month before, in sessions ("+9").
    sessions_change: int
    attended: int
    late_cancel_and_no_show: int
    # Company events held (BE-323), each at its agreed rate.
    events: int
    # empty | missing | events | single | mixed
    rate_state: str
    # The rate of a session when single; else null.
    rate_cents: int | None
    # Null when a session or an event lacks a rate (missing).
    accrued_cents: int | None
