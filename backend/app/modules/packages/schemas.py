# =============================================================================
# VELO Backend -- packages of sessions: the forms of the API (BE-307)
# =============================================================================
#
# One form of a package for the client and the admin (PackageResponse): the
# three counts of packages/models.py THE COUNT -- sessions_available (what a
# booking may still take), sessions_booked (booked, not yet decided),
# sessions_left (available + booked: what "left" means to the client; it
# falls by each session's outcome). Which one a screen shows is the
# frontend's.
# =============================================================================

from datetime import datetime
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StrictInt


class PackagePurchaseRequest(BaseModel):
    """A package of `sessions` sessions from the page of `practice_id`; the
    greatest number is the instance's settings' package_max_sessions,
    checked at the purchase (400 package_sessions_over_limit)."""

    model_config = ConfigDict(extra="forbid")

    practice_id: UUID
    sessions: StrictInt = Field(ge=1)


class PackageResponse(BaseModel):
    """A package of sessions with its counts."""

    id: UUID
    user_id: UUID
    master_id: UUID
    # The practice it was bought from; null when that practice is gone.
    practice_id: UUID | None
    price_cents: int
    currency: str
    sessions_bought: int
    sessions_available: int
    sessions_booked: int
    sessions_left: int
    # active | refunded
    status: str
    created_at: datetime
    refunded_at: datetime | None
