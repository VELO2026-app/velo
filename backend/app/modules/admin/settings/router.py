# =============================================================================
# VELO Backend -- Admin settings router (BE-360)
# =============================================================================
#
#   GET   /api/v1/admin/settings -- every value of the instance's settings
#   PATCH /api/v1/admin/settings -- change any of them, an audit row each
#   GET   /api/v1/admin/settings/meeting-platform -- the start of the
#         meetings' platforms list, the scheduled practices of each (BE-372)
#   PUT   /api/v1/admin/settings/meeting-platform -- a new start, for the new
#         practices or for the new and the scheduled ones (BE-372)
#
# Any admin (the admin is the owner, registry rule 7). The values, their
# bounds and what a change does: service.py, schemas.py,
# core/instance_settings.py.
# =============================================================================
from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db_reader, get_db_session
from app.modules.admin.settings.meeting_platform import (
    change_meeting_platform,
    read_meeting_platform,
)
from app.modules.admin.settings.schemas import (
    AdminSettings,
    MeetingPlatformChange,
    MeetingPlatformState,
    SettingsChange,
)
from app.modules.admin.settings.service import change_settings, read_settings
from app.modules.auth.dependencies import get_current_admin
from app.modules.users.models import User

router = APIRouter(prefix="/settings")


@router.get("", response_model=AdminSettings)
async def get_settings_endpoint(
    admin: User = Depends(get_current_admin),
    session: AsyncSession = Depends(get_db_reader),
) -> dict:
    """Every value of the instance's settings as it is now."""
    return await read_settings(session)


@router.patch("", response_model=AdminSettings)
async def change_settings_endpoint(
    body: SettingsChange,  # type: ignore[valid-type]
    admin: User = Depends(get_current_admin),
    session: AsyncSession = Depends(get_db_session),
) -> dict:
    """Change the values the body names; every value after the change.

    422 -- an empty body, an unknown name, a value of another type, null or
    out of its bounds, a discount twice, a support language velo has not, a pair out
    of order (both names); 422 share_over_100 -- the platform's share with a
    school's share over 100, the schools listed. A value sent as it is
    changes nothing and audits nothing."""
    return await change_settings(
        body.model_dump(exclude_unset=True), admin, session,
    )


@router.get("/meeting-platform", response_model=MeetingPlatformState)
async def get_meeting_platform_endpoint(
    admin: User = Depends(get_current_admin),
    session: AsyncSession = Depends(get_db_reader),
) -> dict:
    """The start of the list "meet, then Zoom", and how many scheduled
    practices each platform holds now."""
    return await read_meeting_platform(session)


@router.put("/meeting-platform", response_model=MeetingPlatformState)
async def change_meeting_platform_endpoint(
    body: MeetingPlatformChange,
    admin: User = Depends(get_current_admin),
    session: AsyncSession = Depends(get_db_session),
) -> dict:
    """A new start of the list; with scope "new_and_scheduled" the
    scheduled practices on the other platform are moved too, by the worker
    after the commit -- running ones never.

    422 platform_unavailable -- the platform's option is off; 422
    scope_required -- scope left out while practices are scheduled on the
    other platform. The same start as now changes nothing and audits
    nothing."""
    return await change_meeting_platform(body.start, body.scope, admin, session)
