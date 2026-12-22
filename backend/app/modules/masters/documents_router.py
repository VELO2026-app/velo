# =============================================================================
# VELO Backend -- Education documents: the person and the client (BE-137)
# =============================================================================
#
#   GET    /api/v1/masters/me/documents             -- mine, with statuses
#   POST   /api/v1/masters/me/documents             -- upload a draft
#   DELETE /api/v1/masters/me/documents/{id}        -- delete a draft
#   GET    /api/v1/masters/me/documents/{id}/file   -- my file
#   GET    /api/v1/masters/{master_id}/documents/{id}/file
#                                                   -- a client opens a file
#
# get_current_user on every one: a candidate has no verified profile yet, so
# get_current_master would refuse the very person who uploads. The rules are
# the service's (documents_service.py); the admin's routes are in
# admin/masters/documents_router.py.
#
# THE UPLOAD is multipart/form-data: `file`, `title`, `institution`, `year`.
# The form is read before the sign-in is checked (FastAPI solves the body
# first), so a stranger can send one -- up to max_body of the route `api`
# (primer.yaml) and no further.
#
# The /me routes stand first: `me` is no UUID for /{master_id}.
# =============================================================================
from uuid import UUID

from fastapi import APIRouter, Depends, File, Response, UploadFile, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db_reader, get_session_factory
from app.core.exceptions import NotFoundError
from app.core.instance_settings import read_instance_settings
from app.modules.auth.dependencies import get_current_user
from app.modules.masters.documents_models import MasterDocument
from app.modules.masters.documents_schemas import (
    DocumentCaption,
    MasterDocumentListResponse,
    MasterDocumentResponse,
    caption_form,
    own_document,
)
from app.modules.masters.documents_service import (
    MAX_FILE_BYTES,
    delete_draft,
    get_own_document,
    get_public_document,
    list_own_documents,
    read_file,
    upload_draft,
)
from app.modules.users.models import User

router = APIRouter(prefix="/api/v1/masters", tags=["masters"])


async def file_bytes(file: UploadFile = File(...)) -> bytes:
    """The uploaded bytes, one past the limit at most: enough for the refusal
    (content_type_of) without reading the rest."""
    return await file.read(MAX_FILE_BYTES + 1)


def file_response(row: MasterDocument, body: bytes) -> Response:
    """The file for a screen: opened, not saved; the type is the one read
    from its content at the upload and nosniff holds the browser to it; no
    cache keeps a copy a later refusal could not reach."""
    return Response(
        content=body,
        media_type=row.content_type,
        headers={
            "Content-Disposition": "inline",
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "private, no-store",
        },
    )


@router.get("/me/documents", response_model=MasterDocumentListResponse)
async def get_my_documents(
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_reader),
) -> MasterDocumentListResponse:
    """My education documents with their statuses, drafts included."""
    rows = await list_own_documents(session, user.id)
    return MasterDocumentListResponse(documents=[own_document(r) for r in rows])


@router.post(
    "/me/documents",
    response_model=MasterDocumentResponse,
    status_code=status.HTTP_201_CREATED,
)
async def upload_my_document(
    caption: DocumentCaption = Depends(caption_form),
    body: bytes = Depends(file_bytes),
    user: User = Depends(get_current_user),
) -> MasterDocumentResponse:
    """Upload a diploma or a certificate for the application, or, a master's,
    for a method change-request: a draft until the one or the other is sent.
    PDF, JPEG or PNG by the content, 10 MB at most.

    400 document_empty / document_too_large / document_type_unsupported;
    409 documents_locked -- the application is open;
    409 documents_limit; 503 storage_unavailable."""
    return own_document(await upload_draft(user, caption, body))


@router.delete(
    "/me/documents/{document_id}", status_code=status.HTTP_204_NO_CONTENT,
)
async def delete_my_draft(
    document_id: UUID, user: User = Depends(get_current_user),
) -> None:
    """Delete a draft of mine; 409 documents_locked for a sent document."""
    await delete_draft(user.id, document_id)


@router.get("/me/documents/{document_id}/file", response_class=Response)
async def get_my_document_file(
    document_id: UUID, user: User = Depends(get_current_user),
) -> Response:
    """The file of a document of mine, whatever its status."""
    async with get_session_factory()() as session:
        row = await get_own_document(session, user.id, document_id)
    return file_response(row, await read_file(row))


@router.get("/{master_id}/documents/{document_id}/file", response_class=Response)
async def get_public_document_file(
    master_id: UUID,
    document_id: UUID,
    _user: User = Depends(get_current_user),
) -> Response:
    """The file of a master's verified document, where the instance shows
    them (education_documents_public). Every other case -- not verified, the
    setting off, the master not verified, no such document, its file lost --
    is one 404 document_not_found."""
    async with get_session_factory()() as session:
        row = await get_public_document(
            session,
            master_id,
            document_id,
            await read_instance_settings(session),
        )
    try:
        body = await read_file(row)
    except NotFoundError as exc:
        raise NotFoundError(
            "Document not found", code="document_not_found",
        ) from exc
    return file_response(row, body)
