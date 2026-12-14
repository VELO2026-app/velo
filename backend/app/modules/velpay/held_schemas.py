# =============================================================================
# VELO Backend -- the held velpay facts for the admin: schemas (BE-330)
# =============================================================================
#
# The form the frontend proposed (frontend/src/api/velpayHeldFacts.ts,
# FE-392), its fields and their names kept, plus the mark "refund made":
# refundable, refunded_at, refunded_by. The schemas are named Admin*, as
# the admin's answers are: the frontend's own HeldFact* types stand until
# it takes these (FE-439), and its lint (scripts/api-type-dupes.mjs) allows
# no hand-written type named as one of generated.ts. What each field is
# read from -- velpay/held.py.
# Money: minor units; the fact's currency upper case (velpay's border), the
# invoice's lower case (velo's form).
# =============================================================================

from datetime import datetime
from typing import Any
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field

from app.modules.velpay.models import HeldReason, InvoiceStatus


class AdminHeldFactInvoice(BaseModel):
    """The invoice a held fact names by its key, as it stands now."""

    id: UUID
    status: InvoiceStatus
    # The invoice's amount, minor units of `currency`.
    amount_cents: int
    # velo's form of the code: lower case.
    currency: str
    issued_at: datetime


class AdminHeldFactPerson(BaseModel):
    """A person by id and the name to show."""

    id: UUID
    name: str


class AdminHeldFact(BaseModel):
    """One fact velo did not apply and keeps for a person to sort out."""

    id: UUID
    reason: HeldReason
    held_at: datetime
    # The fact's own id, when it has a good one.
    fact_id: UUID | None
    # `type` as it came, when a string that fits; else null.
    fact_type: str | None
    # `at`, when ISO 8601 with its zone; else null.
    fact_at: datetime | None
    # The invoice's key, when the fact has one.
    key: str | None
    # `data.amount`, an integer > 0; else null. Not the sum taken from the
    # person: the agent takes its fee on top.
    amount_cents: int | None
    # `data.currency`, three capital letters; else null.
    currency: str | None
    # `data.payment` -- the payment's number at the agent; else null.
    payment: str | None
    # The invoice the key finds; null -- none (or no key).
    invoice: AdminHeldFactInvoice | None
    # The person of that invoice; null -- no invoice.
    person: AdminHeldFactPerson | None
    # The fact whole, as it came.
    fact: Any
    # Whether the fact takes the mark "refund made" (owner's ruling 47).
    refundable: bool
    # The mark: when, and by which admin; both null -- no mark.
    refunded_at: datetime | None
    refunded_by: AdminHeldFactPerson | None


class AdminHeldFactsPage(BaseModel):
    """One page of held facts, newest first."""

    items: list[AdminHeldFact]
    # Facts the filters let through, in all.
    total: int
    limit: int
    offset: int


class SetHeldFactRefundedRequest(BaseModel):
    """Set the mark "refund made", or take it back."""

    model_config = ConfigDict(extra="forbid")

    refunded: bool = Field(strict=True)
