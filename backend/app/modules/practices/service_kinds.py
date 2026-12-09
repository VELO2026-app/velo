# =============================================================================
# VELO Backend -- the rule of a practice's service kind (BE-318)
# =============================================================================
#
# ONE rule, read by every writer of practices.service_kind:
#   - practices/service.py create_practice -- the master, or a curator for him;
#   - practices/service.py update_practice -- the same two, on an edit;
#   - admin/practices/service.py set_practice_service_kind -- the admin.
# (The series generator copies the root's kind to a child at birth and checks
# nothing: the root's kind passed this rule when the root took it.)
#
# THE RULE:
#   - a kind a practice TAKES must be an ACTIVE row of the catalog;
#   - while the catalog holds an active row, a practice must take one --
#     no kind is refused; while it holds none (VELO, or every row retired),
#     a practice carries none and any value is refused, as unknown;
#   - the value a practice ALREADY holds, sent again, is not taken anew and is
#     not checked (check_service_kind_change): a form resends every field on
#     every save (T21-8, the direction's lesson), and a practice whose kind
#     was retired after it took it -- or an older practice with none -- must
#     stay editable. Only a CHANGE is checked, null included: from a kind to
#     none while the catalog has an active row is refused.
# =============================================================================

from sqlalchemy import exists, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.exceptions import BadRequestError
from app.modules.practices.service_kind_models import PracticeServiceKind

SERVICE_KIND_REQUIRED = "service_kind_required"
SERVICE_KIND_NOT_ACTIVE = "service_kind_not_active"


async def _catalog_has_active_kind(session: AsyncSession) -> bool:
    return bool(
        await session.scalar(
            select(exists().where(PracticeServiceKind.is_active.is_(True)))
        )
    )


async def _is_active_kind(value: str, session: AsyncSession) -> bool:
    return bool(
        await session.scalar(
            select(
                exists().where(
                    PracticeServiceKind.value == value,
                    PracticeServiceKind.is_active.is_(True),
                )
            )
        )
    )


async def check_service_kind_choice(
    value: str | None, session: AsyncSession,
) -> None:
    """Refuse a kind a practice cannot TAKE now (module header, the rule)."""
    if value is None:
        if await _catalog_has_active_kind(session):
            raise BadRequestError(
                "service_kind is required: choose one of the active service "
                "kinds (GET /api/v1/service-kinds lists them)",
                code=SERVICE_KIND_REQUIRED,
            )
        return
    if not await _is_active_kind(value, session):
        raise BadRequestError(
            f"service_kind '{value}' is not an active service kind "
            "(GET /api/v1/service-kinds lists them)",
            code=SERVICE_KIND_NOT_ACTIVE,
        )


async def check_service_kind_change(
    stored: str | None, new: str | None, session: AsyncSession,
) -> bool:
    """Whether `new` changes the stored kind; a change is checked as a
    choice, the stored value sent again is not (module header)."""
    if new == stored:
        return False
    await check_service_kind_choice(new, session)
    return True
