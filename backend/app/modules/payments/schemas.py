# =============================================================================
# VELO Backend -- Payment Schemas (Phase 6.3, updated Phase 6.7 Batch 4)
# =============================================================================
#
# Pydantic schemas for payment (topup) and purchase endpoints.
#
# TopupRequest:                   amount_cents of a top-up (BE-312).
# TopupInvoiceResponse:           the invoice issued, with its page's url.
# TopupInvoiceStatusResponse:     the invoice's state, for the waiting screen.
# TopupOptionsResponse:           velpay's channels and limits, from its profile.
# PurchaseRequest:                optional promo_code for purchase (Batch 4).
# PurchaseResponse:               purchase details with financial info.
# PurchaseWithPracticeResponse:   purchase + PracticeSummary (for list views).
# PaginatedPurchasesResponse:     paginated list of purchases.
# PreviewPurchaseRequest:         optional promo_code for preview (Batch 4).
# PreviewPurchaseResponse:        pricing preview before purchase (Batch 4).
# =============================================================================

from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field

from app.modules.practices.schemas import PracticeSummary

# The largest amount a column of velo's money holds (Integer).
TOPUP_AMOUNT_MAX = 2_147_483_647

TopupStatus = Literal["issued", "paid", "expired", "refused"]


class TopupRequest(BaseModel):
    """POST /api/v1/payments/topup -- request body.

    An integer in minor units, strictly: "500" or 500.0 is not one. Its
    limits are velpay's profile's (amount_out_of_range), not velo's: the
    bounds here are only "more than zero" and what the column holds.
    """

    amount_cents: int = Field(
        strict=True,
        gt=0,
        le=TOPUP_AMOUNT_MAX,
        description="Amount to top up in minor units of the currency.",
    )


class TopupInvoiceResponse(BaseModel):
    """The invoice of one press of "Top up" -- the same for the same
    Idempotency-Key, in whatever state it is now."""

    invoice_id: UUID
    status: TopupStatus
    amount_cents: int
    currency: str = Field(description="Lowercase ISO 4217, the instance's.")
    url: str = Field(
        description="velpay's payment page with the signed invoice after '#'."
    )
    expires_at: datetime


class TopupInvoiceStatusResponse(BaseModel):
    """The state of the person's own invoice, as velpay's feed left it."""

    invoice_id: UUID
    status: TopupStatus
    last_code: str | None = Field(
        description="The code of the last failed attempt or refusal "
        "(velpay -- contract for products, section 6), or null."
    )
    amount_cents: int
    currency: str


class TopupFee(BaseModel):
    """A channel's fee (velpay -- contract for products 4.8)."""

    percent: str = Field(description="A decimal number as a string, e.g. '1.5'.")
    fixed_cents: int
    payer: str


class TopupChannel(BaseModel):
    """A way to pay a top-up -- shown before the amount is chosen; the
    choice itself is made on velpay's page."""

    id: str
    kind: str
    min_cents: int | None
    max_cents: int | None
    fee: TopupFee


class TopupOptionsResponse(BaseModel):
    """velpay's channels and limits, from the stored profile. min_cents and
    max_cents null, no channel: a top-up is not possible now."""

    currency: str = Field(description="Lowercase ISO 4217, the instance's.")
    min_cents: int | None
    max_cents: int | None
    channels: list[TopupChannel]
    external_hosts: list[str]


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
    # BE-317: the company that pays this purchase -- the buyer paid 0;
    # null -- the buyer paid himself.
    company_school_id: UUID | None
    # BE-307: the package that pays this session -- its price came out of
    # the package, not the wallet; null -- not a package.
    package_id: UUID | None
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
    # BE-345: as PurchaseResponse.company_school_id (BE-317) -- the company
    # that pays this purchase, the buyer paid 0; null -- he paid himself.
    company_school_id: UUID | None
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

    Shows what the user would pay with/without a promo code, or who pays
    instead of the wallet: the company (paid_cents 0) or a package of the
    user (the purchase's figures, the price -- out of the package).
    """

    practice_id: UUID
    amount_cents: int
    discount_cents: int
    paid_cents: int
    currency: str
    promo_code: str | None = None
    promo_type: str | None = None
    discount_percent: int | None = None
    # BE-317: the company that would pay a booking made now -- paid_cents
    # is then 0 and no promo is applied; null -- the caller would pay.
    company_school_id: UUID | None = None
    # BE-307: the package that would pay a booking made now -- the figures
    # are the purchase's (amount = paid = the price, no promo), out of the
    # package, not the wallet; null -- not a package.
    package_id: UUID | None
