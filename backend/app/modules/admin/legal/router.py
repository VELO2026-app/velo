# =============================================================================
# VELO Backend -- the consents to the legal documents for the admin (BE-225)
# =============================================================================
#
#   GET /api/v1/admin/legal-consents          -- who accepted what, by pages
#   GET /api/v1/admin/legal-consents/versions -- the versions somebody accepted
#
# Read only: a consent is the person's (legal/service.py, WRITTEN ONCE).
# =============================================================================

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Query
from pydantic import AfterValidator
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db_reader
from app.core.text import no_nul
from app.modules.auth.dependencies import get_current_admin
from app.modules.legal import service
from app.modules.legal.schemas import (
    LegalVersionsResponse,
    PaginatedLegalConsentsResponse,
)
from app.modules.users.models import User

router = APIRouter(prefix="/legal-consents")

# Compared whole; what nobody accepted finds nothing.
_Filter = Annotated[str | None, Query(max_length=64), AfterValidator(no_nul)]


@router.get("", response_model=PaginatedLegalConsentsResponse)
async def get_legal_consents(
    admin: User = Depends(get_current_admin),
    session: AsyncSession = Depends(get_db_reader),
    document: _Filter = None,
    version: _Filter = None,
    user_id: UUID | None = Query(default=None),
    limit: int = Query(default=20, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
) -> PaginatedLegalConsentsResponse:
    """Who accepted which version of which document, the latest first."""
    return await service.list_consents(
        session,
        document=document,
        version=version,
        user_id=user_id,
        limit=limit,
        offset=offset,
    )


@router.get("/versions", response_model=LegalVersionsResponse)
async def get_legal_versions(
    admin: User = Depends(get_current_admin),
    session: AsyncSession = Depends(get_db_reader),
) -> LegalVersionsResponse:
    """Every version somebody accepted and by how many people: the brand
    names only the current ones."""
    return LegalVersionsResponse(versions=await service.list_versions(session))
