# =============================================================================
# VELO Backend -- the instance's settings the app shows (BE-360)
# =============================================================================
#
#   GET /api/v1/settings -- for any person logged in
#
# The values an admin changes on the fly that the app shows or builds its
# forms with (the BE-360 gate, 2.6): the windows of the diary, the discounts
# of a promo code, the bounds of the practice form, the catalog's "long
# practice". Read at the request, as every value is
# (core/instance_settings.py); the next request after an admin's change
# shows the new value.
# =============================================================================
from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db_reader
from app.core.instance_settings import read_instance_settings
from app.modules.admin.settings.schemas import AppSettings
from app.modules.auth.dependencies import get_current_user
from app.modules.users.models import User

router = APIRouter(prefix="/api/v1/settings", tags=["settings"])


@router.get("", response_model=AppSettings)
async def get_app_settings(
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_reader),
) -> AppSettings:
    row = await read_instance_settings(session)
    return AppSettings(
        **{name: getattr(row, name) for name in AppSettings.model_fields},
    )
