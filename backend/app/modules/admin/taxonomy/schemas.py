# =============================================================================
# VELO Backend -- Admin Taxonomy Schemas (R5, batch R stage 2)
# =============================================================================
#
# Request/response schemas for the direction/style catalog CRUD.
# `value` is a machine slug (matches the existing config/practiceOptions.ts
# convention, e.g. "sound_healing", "kundalini") -- admin-supplied, validated
# against the same pattern the seeded values already follow.
# =============================================================================

from typing import Annotated
from uuid import UUID

from pydantic import AfterValidator, BaseModel, Field, StringConstraints

from app.core.text import no_nul

# lowercase, starts with a letter, letters/digits/underscore -- matches every
# existing seeded value (e.g. "sound_healing", "kundalini", "womens").
SlugStr = Annotated[str, StringConstraints(pattern=r"^[a-z][a-z0-9_]{1,49}$")]
LabelStr = Annotated[str, StringConstraints(min_length=1, max_length=100)]
# What participants read about a direction, in the instance's one language: cut
# at its edges, at most 500 long after the cut.
DescriptionStr = Annotated[
    str,
    StringConstraints(strip_whitespace=True, max_length=500),
    AfterValidator(no_nul),
]


class TaxonomyStyleResponse(BaseModel):
    """A single style (Вид), scoped to its direction."""

    id: UUID
    direction_id: UUID
    value: str
    label: str
    display_order: int
    is_active: bool
    source: str

    model_config = {"from_attributes": True}


class TaxonomyDirectionResponse(BaseModel):
    """A direction (Направление) with its nested styles.

    Shape matches AdminCatalogView.vue's local CatalogDirection type
    (value/label/styles[]) so the stage-3 FE swap is a drop-in.
    """

    id: UUID
    value: str
    label: str
    # BE-261: "" -- none.
    description: str
    display_order: int
    is_active: bool
    source: str
    styles: list[TaxonomyStyleResponse] = Field(default_factory=list)

    model_config = {"from_attributes": True}


class TaxonomyListResponse(BaseModel):
    """GET /taxonomy -- the active directions and styles, for the app."""

    directions: list[TaxonomyDirectionResponse]


class AdminTaxonomyStyleResponse(TaxonomyStyleResponse):
    """A style as the admin sees it: with its usage (BE-261), counted by the
    rules of admin/taxonomy/usage.py.

    practices_count -- sessions held or planned in it. masters_count --
    verified masters with it among their methods.
    """

    practices_count: int
    masters_count: int


class AdminTaxonomyDirectionResponse(TaxonomyDirectionResponse):
    """A direction as the admin sees it: with its usage, its styles' included
    (AdminTaxonomyStyleResponse says what is counted)."""

    styles: list[AdminTaxonomyStyleResponse] = Field(default_factory=list)
    practices_count: int
    masters_count: int


class AdminTaxonomyListResponse(BaseModel):
    """GET /admin/taxonomy -- full catalog, all directions + styles (incl.
    inactive -- this is the admin management view, not a public consumer)."""

    directions: list[AdminTaxonomyDirectionResponse]


class CreateDirectionRequest(BaseModel):
    """POST /admin/taxonomy/directions."""

    value: SlugStr
    label: LabelStr
    display_order: int = Field(default=0)


class CreateStyleRequest(BaseModel):
    """POST /admin/taxonomy/directions/{direction_id}/styles."""

    value: SlugStr
    label: LabelStr
    display_order: int = Field(default=0)


class UpdateTaxonomyItemRequest(BaseModel):
    """PATCH a style -- and what PATCH of a direction shares with it.

    Only the fields the client actually sends are applied (service reads
    model_dump(exclude_unset=True), same partial-PATCH contract as
    editMasterProfile); none is nullable -- a null is a 422, the columns are
    NOT NULL. is_active=false is how a direction/style is deactivated -- there
    is no separate hard-delete endpoint.
    """

    label: LabelStr = Field(default=None)
    display_order: int = Field(default=None)
    is_active: bool = Field(default=None)


class UpdateDirectionRequest(UpdateTaxonomyItemRequest):
    """PATCH a direction: its description too (BE-261). "" clears it."""

    description: DescriptionStr = Field(default=None)
