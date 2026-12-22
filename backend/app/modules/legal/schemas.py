# =============================================================================
# VELO Backend -- the consents to the legal documents: requests and responses
# (BE-225)
# =============================================================================

from datetime import datetime
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field

from app.modules.legal.models import DOCUMENT_PATTERN, VERSION_PATTERN

# Documents one request accepts, at most: a set is a few.
MAX_DOCUMENTS = 20


class AcceptedDocument(BaseModel):
    """A document of the brand's texts/legal/index.json, as it was read."""

    model_config = ConfigDict(extra="forbid")

    document: str = Field(pattern=DOCUMENT_PATTERN)
    version: str = Field(pattern=VERSION_PATTERN)


class LegalConsentsRequest(BaseModel):
    """POST /api/v1/users/me/legal-consents."""

    model_config = ConfigDict(extra="forbid")

    language: str = Field(
        description="The language the texts were shown in: one of the instance's.",
    )
    documents: list[AcceptedDocument] = Field(
        min_length=1, max_length=MAX_DOCUMENTS,
    )


class LegalConsentResponse(BaseModel):
    """One accepted version of one document."""

    model_config = ConfigDict(from_attributes=True)

    document: str
    version: str
    language: str
    accepted_at: datetime


class LegalConsentsResponse(BaseModel):
    """Everything the person has accepted, the latest first."""

    consents: list[LegalConsentResponse]


class AdminLegalConsentItem(LegalConsentResponse):
    """Who accepted it."""

    user_id: UUID
    first_name: str | None
    last_name: str | None
    email: str | None
    telegram_username: str | None


class PaginatedLegalConsentsResponse(BaseModel):
    """GET /api/v1/admin/legal-consents."""

    items: list[AdminLegalConsentItem]
    total: int
    limit: int
    offset: int


class LegalVersionItem(BaseModel):
    """One version of one document somebody accepted."""

    document: str
    version: str
    people: int
    first_accepted_at: datetime
    last_accepted_at: datetime


class LegalVersionsResponse(BaseModel):
    """GET /api/v1/admin/legal-consents/versions: by document, the newest
    version first."""

    versions: list[LegalVersionItem]
