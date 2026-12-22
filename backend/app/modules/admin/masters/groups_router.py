# =============================================================================
# VELO Backend -- Admin: a master's groups (BE-404)
# =============================================================================
#
# ENDPOINTS:
#   GET /api/v1/admin/masters/{master_id}/groups -- the master's groups as
#       he sees them himself (GET /masters/me/groups): «Ученики» first,
#       his own groups by creation, «Удалённые» last and only when not
#       empty -- the same list, the same form.
#
# WHY. An admin edits a master's practice for groups (PATCH
# /admin/practices/{id}, BE-398): its audience names the master's own
# groups, and the admin picks them from that very list -- one definition
# (masters/groups_service.py list_master_groups), no second copy. The
# record answers the practice's groups by name (audience_group_names, the
# master's own groups only); a name is unique among his own groups
# (uq_master_group_master_name) but not against «Ученики» and
# «Удалённые», so a name is matched against the items of kind "custom".
#
# A FILE OF ITS OWN beside students_router.py, by its rule: a master is
# the verified one by his profile, not by users.role (masters/service.py
# is_master_verified) -- anybody else, no such user included, is one 404
# master_not_found. The admin's own groups are answered too when he is a
# verified master: it is a read.
#
# AUTH: get_current_admin. SESSION: get_db_reader (read-only, P-01).
# =============================================================================

from uuid import UUID

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db_reader
from app.core.exceptions import NotFoundError
from app.modules.auth.dependencies import get_current_admin
from app.modules.masters.groups_schemas import GroupListItem, GroupListResponse
from app.modules.masters.groups_service import list_master_groups
from app.modules.masters.service import is_master_verified
from app.modules.users.models import User

router = APIRouter(prefix="/masters")


@router.get("/{master_id}/groups", response_model=GroupListResponse)
async def list_master_groups_for_admin_endpoint(
    master_id: UUID,
    admin: User = Depends(get_current_admin),
    session: AsyncSession = Depends(get_db_reader),
) -> GroupListResponse:
    """The master's groups (BE-404): «Ученики» first, his own groups by
    creation, «Удалённые» last when not empty -- what he sees himself,
    for the admin to pick a practice's groups from. 404 master_not_found
    -- no such user, no master profile, not verified."""
    if not await is_master_verified(master_id, session):
        raise NotFoundError("Master not found", code="master_not_found")
    items = await list_master_groups(master_id, session)
    return GroupListResponse(items=[GroupListItem(**item) for item in items])
