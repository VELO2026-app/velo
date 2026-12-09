# =============================================================================
# VELO Backend -- Admin finance: the terms of an event schemas (BE-323)
# =============================================================================
#
# EventTermsRequest is a partial PUT of the two terms: a field not sent is
# kept, null clears it, 0 is a value (finance/events.py set_event_terms).
# A body with neither field is 422: it would ask nothing. An amount is a
# JSON integer within the bound of every price (finance/models.py
# MAX_AMOUNT_CENTS), strict like PriceChangeRequest.
# =============================================================================

from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.modules.finance.models import MAX_AMOUNT_CENTS


class EventTermsRequest(BaseModel):
    """PUT /admin/finance/events/{practice_id}."""

    model_config = ConfigDict(extra="forbid")

    # The company's price of the whole event.
    price_cents: int | None = Field(
        default=None, ge=0, le=MAX_AMOUNT_CENTS, strict=True,
    )
    # The psychologist's rate of the whole event.
    rate_cents: int | None = Field(
        default=None, ge=0, le=MAX_AMOUNT_CENTS, strict=True,
    )

    @model_validator(mode="after")
    def _asks_something(self) -> "EventTermsRequest":
        if not self.model_fields_set:
            raise ValueError("send price_cents, rate_cents or both")
        return self


class EventTermsResponse(BaseModel):
    """The terms of a practice and whether it is an event for a company."""

    practice_id: UUID
    # The company now -- the practice's closed school, its kind billed per
    # event; null: not an event for a company now, and no write is taken.
    company_id: UUID | None
    # The company's agreed price of the whole event; null -- not agreed.
    price_cents: int | None
    # The psychologist's agreed rate of the whole event; null -- not agreed.
    rate_cents: int | None
    currency: str
