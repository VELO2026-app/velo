# =============================================================================
# VELO Backend -- Admin service-kind catalog router (BE-318)
# =============================================================================
#
# ENDPOINTS:
#   GET   /api/v1/admin/service-kinds             -- the catalog, retired too
#   POST  /api/v1/admin/service-kinds             -- add a kind
#   PATCH /api/v1/admin/service-kinds/{kind_id}   -- label / order / retire /
#                                                    billed_per_event (BE-323)
#
# The kind of one practice is set by the admin elsewhere:
# PATCH /api/v1/admin/practices/{practice_id}/service-kind (admin/practices).
# The list a practice form offers: GET /api/v1/service-kinds (practices/
# service_kind_router.py).
#
# AUTH: get_current_admin -- the admin is the owner of the instance.
# SESSION: GET = get_db_reader; POST/PATCH = get_db_session.
# The prefix /api/v1/admin and the "admin" tag come from admin/router.py.
# =============================================================================

from uuid import UUID

from fastapi import APIRouter, Depends, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db_reader, get_db_session
from app.modules.admin.service_kinds.schemas import (
    CreateServiceKindRequest,
    ServiceKindListResponse,
    ServiceKindResponse,
    UpdateServiceKindRequest,
)
from app.modules.admin.service_kinds.service import (
    create_service_kind,
    list_service_kinds,
    update_service_kind,
)
from app.modules.auth.dependencies import get_current_admin
from app.modules.users.models import User

router = APIRouter(prefix="/service-kinds")


@router.get("", response_model=ServiceKindListResponse)
async def list_service_kinds_endpoint(
    admin: User = Depends(get_current_admin),
    session: AsyncSession = Depends(get_db_reader),
) -> ServiceKindListResponse:
    """The whole catalog, retired kinds included."""
    return await list_service_kinds(session)


@router.post(
    "", response_model=ServiceKindResponse, status_code=status.HTTP_201_CREATED,
)
async def create_service_kind_endpoint(
    body: CreateServiceKindRequest,
    admin: User = Depends(get_current_admin),
    session: AsyncSession = Depends(get_db_session),
) -> ServiceKindResponse:
    """Add a kind; 400 service_kind_exists for a value already there."""
    kind = await create_service_kind(body=body, admin=admin, session=session)
    return ServiceKindResponse.model_validate(kind)


@router.patch("/{kind_id}", response_model=ServiceKindResponse)
async def update_service_kind_endpoint(
    kind_id: UUID,
    body: UpdateServiceKindRequest,
    admin: User = Depends(get_current_admin),
    session: AsyncSession = Depends(get_db_session),
) -> ServiceKindResponse:
    """Partial edit; is_active=false retires the kind. 404 if missing;
    409 service_kind_in_use -- billed_per_event of a kind a practice holds."""
    kind = await update_service_kind(
        kind_id=kind_id, body=body, admin=admin, session=session,
    )
    return ServiceKindResponse.model_validate(kind)
