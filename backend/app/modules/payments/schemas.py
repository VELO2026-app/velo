# =============================================================================
# VELO Backend -- Payment Schemas (Phase 6.3, updated Phase 6.7 Batch 4)
# =============================================================================
#
# Pydantic schemas for payment (topup) and purchase endpoints.
#
# TopupRequest:                   amount_cents from user (refused, see router).
# PurchaseRequest:                optional promo_code for purchase (Batch 4).
# PurchaseResponse:               purchase details with financial info.
# PurchaseWithPracticeResponse:   purchase + PracticeSummary (for list views).
# PaginatedPurchasesResponse:     paginated list of purchases.
# PreviewPurchaseRequest:         optional promo_code for preview (Batch 4).
# PreviewPurchaseResponse:        pricing preview before purchase (Batch 4).
# =============================================================================

from datetime import datetime
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field

from app.modules.practices.schemas import PracticeSummary


class TopupRequest(BaseModel):
    """POST /api/v1/payments/topup -- request body.

    No bounds beyond "more than zero": top-up limits come from velpay per
    payment channel, not from velo.
    """

    amount_cents: int = Field(
        gt=0,
        description="Amount to top up in minor units of the currency.",
    )


# -- Purchase (Phase 6.4, updated Phase 6.7 Batch 4) ------------------------


class PurchaseRequest(BaseModel):
    """POST /api/v1/practices/{id}/purchase -- optional request body.

    promo_code is optional. If omitted or null, no promo is applied.
    Existing clients that send no body continue to work (all fields optional).
    """

    promo_code: str | None = Field(
        default=None,
        min_length=1, max_length=50,
        description="Optional promo code to apply.",
    )


class PurchaseResponse(BaseModel):
    """Purchase details returned to client.

    Phase 6.7: added amount_cents, discount_cents, promo_id.
    Invariant: paid_cents = amount_cents - discount_cents.
    """

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    user_id: UUID
    practice_id: UUID
    booking_id: UUID
    promo_id: UUID | None
    amount_cents: int
    discount_cents: int
    paid_cents: int
    currency: str
    commission_cents: int
    status: str
    completed_at: datetime | None
    created_at: datetime
    updated_at: datetime | None


# -- Frontend Backlog: Enriched purchase schemas ---------------------------


class PurchaseWithPracticeResponse(BaseModel):
    """Purchase with lightweight practice summary for list views.

    Used by GET /api/v1/purchases/me. Gives the frontend enough data
    for purchase history rendering (title, time, amount, status).
    """

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    user_id: UUID
    practice_id: UUID
    booking_id: UUID
    promo_id: UUID | None
    amount_cents: int
    discount_cents: int
    paid_cents: int
    currency: str
    commission_cents: int
    status: str
    completed_at: datetime | None
    created_at: datetime
    updated_at: datetime | None
    practice: PracticeSummary


class PaginatedPurchasesResponse(BaseModel):
    """GET /api/v1/purchases/me -- paginated list."""

    items: list[PurchaseWithPracticeResponse]
    total: int
    limit: int
    offset: int


# -- Preview (Phase 6.7, Batch 4) -----------------------------------------


class PreviewPurchaseRequest(BaseModel):
    """POST /api/v1/practices/{id}/preview-purchase -- request body.

    Optional promo_code for pricing preview.
    """

    promo_code: str | None = Field(
        default=None,
        min_length=1, max_length=50,
        description="Optional promo code to preview pricing.",
    )


class PreviewPurchaseResponse(BaseModel):
    """Pricing preview before purchase -- no side effects.

    Shows what the user would pay with/without a promo code.
    """

    practice_id: UUID
    amount_cents: int
    discount_cents: int
    paid_cents: int
    currency: str
    promo_code: str | None = None
    promo_type: str | None = None
    discount_percent: int | None = None
