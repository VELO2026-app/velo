# =============================================================================
# VELO Backend -- Admin settings: read and change the instance's settings
# =============================================================================
#
# GET /admin/settings -- every value as it is now; PATCH /admin/settings --
# any of them at once (BE-360). The row is core/instance_settings.py's; the
# bounds are schemas.py BOUNDS (a value out of them never reaches here).
#
# A CHANGE, in this order:
#   1. nothing named -> 422 (an empty PATCH is the client's mistake);
#   2. the row FOR UPDATE -- every writer of a value queues here, and the
#      writer of a school's share holds it FOR SHARE (admin/schools/service.py
#      set_school_share) before the school (app/core/lock_order.py, 6);
#   3. the discounts: no value twice; the support language: one of the
#      product's (core/i18n.py SUPPORTED_LANGUAGES, ruling 37);
#   4. the pairs (schemas.py PAIRS) over the values as they would be -- the
#      one side changed counts against the other as it stands;
#   5. ruling 36.1: a platform's share that with some school's share is over
#      100 is refused, naming those schools. The schools are read under the
#      row's FOR UPDATE: a school's share changes only under FOR SHARE of the
#      same row, so none changes between this read and the commit;
#   6. the values that differ from the row are written, an audit row each
#      (from -> to); a value sent as it is writes nothing, audits nothing.
#
# A purchase reads the platform's share without a lock (payments/purchase.py
# _school_share says what a mixed read gives).
# =============================================================================
from datetime import UTC, datetime
from typing import Any

import structlog
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.audit import record_audit
from app.core.exceptions import VeloError
from app.core.i18n import SUPPORTED_LANGUAGES
from app.core.instance_settings import InstanceSettings, read_instance_settings
from app.modules.admin.settings.schemas import NAMES, PAIRS
from app.modules.schools.models import School
from app.modules.users.models import User

logger = structlog.get_logger()


def settings_out(row: InstanceSettings) -> dict[str, Any]:
    """Every value of the row, by name (schemas.py AdminSettings)."""
    return {name: getattr(row, name) for name in NAMES}


async def read_settings(session: AsyncSession) -> dict[str, Any]:
    return settings_out(await read_instance_settings(session))


def _refuse(message: str, **extra: Any) -> VeloError:
    return VeloError(message, code="validation_error", status_code=422, extra=extra)


def check_pairs(values: dict[str, Any]) -> None:
    """Refuse a pair of values out of order, naming both (schemas.py PAIRS)."""
    for lower, higher, or_equal in PAIRS:
        low, high = values[lower], values[higher]
        if low < high or (or_equal and low == high):
            continue
        sign = "<=" if or_equal else "<"
        raise _refuse(
            f"{lower} ({low}) must be {sign} {higher} ({high})",
            names=[lower, higher],
        )


async def _schools_over(platform: int, session: AsyncSession) -> list[dict]:
    rows = (
        await session.execute(
            select(School.id, School.name, School.share_percent)
            .where(School.share_percent + platform > 100)
            .order_by(School.share_percent.desc(), School.name)
        )
    ).all()
    return [
        {"school_id": str(sid), "name": name, "share_percent": share}
        for sid, name, share in rows
    ]


async def change_settings(
    change: dict[str, Any], admin: User, session: AsyncSession,
) -> dict[str, Any]:
    """Change the values named in `change` (module header, steps 1-6)."""
    if not change:
        raise _refuse("Nothing to change: name at least one setting")
    row = await read_instance_settings(session, lock="update")

    discounts = change.get("promo_allowed_discounts")
    if discounts is not None:
        if len(set(discounts)) != len(discounts):
            raise _refuse(
                "promo_allowed_discounts names a discount twice",
                names=["promo_allowed_discounts"],
            )
        change["promo_allowed_discounts"] = sorted(discounts)
    language = change.get("support_language")
    if language is not None and language not in SUPPORTED_LANGUAGES:
        raise _refuse(
            "support_language must be one of: "
            + ", ".join(sorted(SUPPORTED_LANGUAGES)),
            names=["support_language"],
        )

    after = {**settings_out(row), **change}
    check_pairs(after)

    platform = change.get("platform_share_percent")
    if platform is not None and platform != row.platform_share_percent:
        over = await _schools_over(platform, session)
        if over:
            raise VeloError(
                f"The platform's share ({platform}%) and the share of "
                f"{len(over)} school(s) are over 100% together",
                code="share_over_100",
                status_code=422,
                extra={"schools": over},
            )

    changed = {
        name: value for name, value in change.items()
        if getattr(row, name) != value
    }
    for name, value in changed.items():
        await record_audit(
            event="instance_setting_set",
            actor_id=admin.id,
            actor_type="admin",
            target_type="instance_settings",
            target_id=row.id,
            data={"name": name, "from": getattr(row, name), "to": value},
            session=session,
        )
        setattr(row, name, value)
    if changed:
        row.updated_at = datetime.now(UTC)
        await session.flush()
        logger.info(
            "instance_settings_changed",
            admin_id=str(admin.id),
            names=sorted(changed),
        )
    return settings_out(row)
