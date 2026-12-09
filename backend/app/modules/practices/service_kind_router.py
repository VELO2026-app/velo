# =============================================================================
# VELO Backend -- the service kinds a practice may take (BE-318)
# =============================================================================
#
# ENDPOINT:
#   GET /api/v1/service-kinds -- the ACTIVE kinds of the instance, in order
#
# AUTH: get_current_user (any authenticated role) -- the practice form of a
# master or a curator offers these. An empty list means the instance has
# none, and a practice then takes none (practices/service_kinds.py).
# The admin's catalog, retired kinds included: GET /api/v1/admin/service-kinds.
# =============================================================================

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db_reader
from app.modules.admin.service_kinds.schemas import ServiceKindListResponse
from app.modules.admin.service_kinds.service import list_active_service_kinds
from app.modules.auth.dependencies import get_current_user
from app.modules.users.models import User

router = APIRouter(prefix="/api/v1/service-kinds", tags=["service-kinds"])


@router.get("", response_model=ServiceKindListResponse)
async def get_active_service_kinds_endpoint(
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_reader),
) -> ServiceKindListResponse:
    """The active service kinds, the list a practice takes its kind from."""
    return await list_active_service_kinds(session)
