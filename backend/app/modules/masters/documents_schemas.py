# =============================================================================
# VELO Backend -- Education documents: what the API takes and gives (BE-137)
# =============================================================================
#
# Three readers, three answers, each a subset of the row:
#   MasterDocumentResponse       -- the person himself: caption and status;
#   AdminMasterDocumentResponse  -- the admin: the same and who did what;
#   PublicMasterDocument         -- a client: the caption and what the file is.
# None names the object in the storage, its bucket or its key.
# =============================================================================
from datetime import datetime
from typing import Annotated
from uuid import UUID

from fastapi import Form
from pydantic import AfterValidator, BaseModel, Field, StringConstraints

from app.core.instance_time import instance_today
from app.modules.masters.documents_models import (
    CAPTION_LENGTH,
    YEAR_FROM,
    DocumentStatus,
    MasterDocument,
    document_status,
)


def _no_nul(value: str) -> str:
    # Postgres stores no NUL in a text: refused here, not a 500 there.
    if "\x00" in value:
        raise ValueError("a NUL character is not text")
    return value


def _not_in_the_future(value: int) -> int:
    if value > instance_today().year:
        raise ValueError("the year has not come yet")
    return value


CaptionText = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True, min_length=1, max_length=CAPTION_LENGTH,
    ),
    AfterValidator(_no_nul),
]
CaptionYear = Annotated[
    int, Field(ge=YEAR_FROM), AfterValidator(_not_in_the_future),
]


class DocumentCaption(BaseModel):
    """What the person says of a document; every part is required."""

    title: str
    institution: str
    year: int


def caption_form(
    title: Annotated[CaptionText, Form()],
    institution: Annotated[CaptionText, Form()],
    year: Annotated[CaptionYear, Form()],
) -> DocumentCaption:
    """The caption's fields of the multipart form, next to its `file`."""
    return DocumentCaption(title=title, institution=institution, year=year)


class MasterDocumentResponse(BaseModel):
    """An education document as its owner sees it.

    status: draft -- uploaded, neither an application nor a method
    change-request has taken it yet; on_review -- sent, or put in by an
    admin; verified."""

    id: UUID
    title: str
    institution: str
    year: int
    content_type: str
    size_bytes: int
    status: DocumentStatus
    created_at: datetime


class MasterDocumentListResponse(BaseModel):
    """GET /masters/me/documents -- my documents, the oldest first."""

    documents: list[MasterDocumentResponse]


class AdminMasterDocumentResponse(MasterDocumentResponse):
    """The same for an admin, never a draft: who put the file in (the person
    or an admin), who verified it and when."""

    uploaded_by: UUID
    submitted_at: datetime
    verified_at: datetime | None
    verified_by: UUID | None


class SetDocumentVerifiedRequest(BaseModel):
    """PUT /admin/masters/{user_id}/documents/{document_id}/verified."""

    verified: bool


class PublicMasterDocument(BaseModel):
    """A verified document of a verified master, as a client sees it. The
    file: GET /masters/{user_id}/documents/{id}/file."""

    id: UUID
    title: str
    institution: str
    year: int
    content_type: str


def _own(row: MasterDocument) -> dict[str, object]:
    return {
        "id": row.id,
        "title": row.title,
        "institution": row.institution,
        "year": row.year,
        "content_type": row.content_type,
        "size_bytes": row.size_bytes,
        "status": document_status(row),
        "created_at": row.created_at,
    }


def own_document(row: MasterDocument) -> MasterDocumentResponse:
    return MasterDocumentResponse.model_validate(_own(row))


def admin_document(row: MasterDocument) -> AdminMasterDocumentResponse:
    return AdminMasterDocumentResponse.model_validate(
        {
            **_own(row),
            "uploaded_by": row.uploaded_by,
            "submitted_at": row.submitted_at,
            "verified_at": row.verified_at,
            "verified_by": row.verified_by,
        },
    )


def public_document(row: MasterDocument) -> PublicMasterDocument:
    return PublicMasterDocument(
        id=row.id,
        title=row.title,
        institution=row.institution,
        year=row.year,
        content_type=row.content_type,
    )
