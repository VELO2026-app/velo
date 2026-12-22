# =============================================================================
# VELO Backend -- Education documents of a master, for the admin (BE-137)
# =============================================================================
#
#   POST   /api/v1/admin/masters/{user_id}/documents
#   GET    /api/v1/admin/masters/{user_id}/documents/{id}/file
#   PUT    /api/v1/admin/masters/{user_id}/documents/{id}/verified
#   DELETE /api/v1/admin/masters/{user_id}/documents/{id}
#
# The list is AdminMasterDetail.documents (GET /admin/masters/{user_id}): the
# review of an application and the master's card read the same answer. Every
# change is written to the audit (masters/documents_service.py). A draft not
# sent yet is no document here: 404. The document of a method change-request
# (BE-258, GET /admin/masters/method-change-requests) is one of these.
# =============================================================================
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Form, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db_session, get_session_factory
from app.modules.auth.dependencies import get_current_admin
from app.modules.masters.documents_router import file_bytes, file_response
from app.modules.masters.documents_schemas import (
    AdminMasterDocumentResponse,
    DocumentCaption,
    SetDocumentVerifiedRequest,
    admin_document,
    caption_form,
)
from app.modules.masters.documents_service import (
    delete_for_master,
    get_sent_document,
    read_file,
    set_verified,
    upload_for_master,
)
from app.modules.users.models import User

router = APIRouter(prefix="/masters")


@router.post(
    "/{user_id}/documents",
    response_model=AdminMasterDocumentResponse,
    status_code=status.HTTP_201_CREATED,
)
async def put_in_document_endpoint(
    user_id: UUID,
    caption: DocumentCaption = Depends(caption_form),
    body: bytes = Depends(file_bytes),
    replaces: Annotated[UUID | None, Form()] = None,
    admin: User = Depends(get_current_admin),
) -> AdminMasterDocumentResponse:
    """Put a file into the master's card, on review until it is marked;
    `replaces` names the document it takes the place of -- that one is
    deleted with its file. In any status of the profile."""
    row = await upload_for_master(admin, user_id, caption, body, replaces)
    return admin_document(row)


@router.get("/{user_id}/documents/{document_id}/file", response_class=Response)
async def get_document_file_endpoint(
    user_id: UUID,
    document_id: UUID,
    _admin: User = Depends(get_current_admin),
) -> Response:
    """The file of a sent document; 404 document_file_missing when the
    storage has lost it."""
    async with get_session_factory()() as session:
        row = await get_sent_document(session, user_id, document_id)
    return file_response(row, await read_file(row))


@router.put(
    "/{user_id}/documents/{document_id}/verified",
    response_model=AdminMasterDocumentResponse,
)
async def set_document_verified_endpoint(
    user_id: UUID,
    document_id: UUID,
    body: SetDocumentVerifiedRequest,
    admin: User = Depends(get_current_admin),
    session: AsyncSession = Depends(get_db_session),
) -> AdminMasterDocumentResponse:
    """Mark the document verified, or take the mark back; said again, it
    changes nothing."""
    row = await set_verified(session, admin, user_id, document_id, body.verified)
    return admin_document(row)


@router.delete(
    "/{user_id}/documents/{document_id}", status_code=status.HTTP_204_NO_CONTENT,
)
async def delete_document_endpoint(
    user_id: UUID,
    document_id: UUID,
    admin: User = Depends(get_current_admin),
) -> None:
    """Delete a sent document with its file."""
    await delete_for_master(admin, user_id, document_id)
