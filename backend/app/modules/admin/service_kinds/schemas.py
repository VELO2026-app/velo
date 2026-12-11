# =============================================================================
# VELO Backend -- Admin service-kind catalog schemas (BE-318)
# =============================================================================
#
# `value` is a machine slug and `label` the name shown -- the same two
# constraints as the direction catalog (admin/taxonomy/schemas.py), imported
# from there rather than restated.
#
# UpdateServiceKindRequest is a partial PATCH: a field not sent is kept. A
# field sent as null is refused (422): every column it would land on is NOT
# NULL, and "null" is not a way to leave a field alone -- leaving it out is.
# =============================================================================

from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.modules.admin.taxonomy.schemas import LabelStr, SlugStr


class ServiceKindResponse(BaseModel):
    """One service kind of the catalog."""

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    value: str
    label: str
    display_order: int
    is_active: bool
    # BE-323: a practice of this kind is billed as a whole, one agreed price.
    billed_per_event: bool


class ServiceKindListResponse(BaseModel):
    """The catalog: every row for the admin, the active ones for the rest."""

    service_kinds: list[ServiceKindResponse]


class CreateServiceKindRequest(BaseModel):
    """POST /admin/service-kinds."""

    model_config = ConfigDict(extra="forbid")

    value: SlugStr
    label: LabelStr
    display_order: int = Field(default=0)
    billed_per_event: bool = Field(default=False, strict=True)


class UpdateServiceKindRequest(BaseModel):
    """PATCH /admin/service-kinds/{id} -- label / display_order / is_active /
    billed_per_event.

    is_active=false retires the kind; there is no delete
    (practices/service_kind_models.py). The value is not editable: practices
    and the outcomes of their sessions hold it. A field sent as null is
    refused (422); leave it out to keep it.
    """

    model_config = ConfigDict(extra="forbid")

    label: LabelStr | None = None
    display_order: int | None = None
    is_active: bool | None = None
    # BE-323: changes only while no practice holds the kind (409
    # service_kind_in_use) -- admin/service_kinds/service.py.
    billed_per_event: bool | None = Field(default=None, strict=True)

    @model_validator(mode="after")
    def _no_explicit_null(self) -> "UpdateServiceKindRequest":
        for field in self.model_fields_set:
            if getattr(self, field) is None:
                raise ValueError(
                    f"{field} cannot be null -- leave it out to keep it"
                )
        return self
