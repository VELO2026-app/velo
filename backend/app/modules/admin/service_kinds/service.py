# =============================================================================
# VELO Backend -- Admin service-kind catalog service (BE-318)
# =============================================================================
#
# The catalog of practice_service_kinds (practices/service_kind_models.py):
# the admin lists, adds, renames, reorders, retires and brings back a kind.
# No delete -- a practice and the outcomes of its sessions keep the value.
#
# list_active_service_kinds backs the non-admin route GET /api/v1/service-
# kinds (practices/service_kind_router.py), the list a practice form offers;
# it lives here beside its admin twin, as list_active_taxonomy does.
#
# A write that changes nothing (a PATCH of the values already stored) writes
# no row and no audit: an edit form resends what it shows.
#
# billed_per_event (BE-323) changes only while no practice holds the kind's
# value -- any practice, whatever its state: 409 service_kind_in_use. A held
# practice of the kind may already be on an issued invoice, and the flag
# decides how it is billed (practices/service_kind_models.py). A practice
# taking the kind while the flag flips is one not held yet: it is billed by
# the flag as it stands when its half is counted, like every other.
# =============================================================================

from uuid import UUID

import structlog
from sqlalchemy import exists, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.audit import record_audit
from app.core.exceptions import BadRequestError, ConflictError, NotFoundError
from app.modules.admin.service_kinds.schemas import (
    CreateServiceKindRequest,
    ServiceKindListResponse,
    ServiceKindResponse,
    UpdateServiceKindRequest,
)
from app.modules.practices.models import Practice
from app.modules.practices.service_kind_models import PracticeServiceKind
from app.modules.users.models import User

logger = structlog.get_logger()

_ORDER = (PracticeServiceKind.display_order, PracticeServiceKind.value)


def _listed(rows: list[PracticeServiceKind]) -> ServiceKindListResponse:
    return ServiceKindListResponse(
        service_kinds=[ServiceKindResponse.model_validate(r) for r in rows]
    )


async def list_service_kinds(session: AsyncSession) -> ServiceKindListResponse:
    """Every kind, retired ones included -- the admin brings them back."""
    rows = (
        await session.execute(select(PracticeServiceKind).order_by(*_ORDER))
    ).scalars().all()
    return _listed(list(rows))


async def list_active_service_kinds(
    session: AsyncSession,
) -> ServiceKindListResponse:
    """The kinds a practice may take now -- an empty list on an instance
    without them, and then a practice takes none (practices/service_kinds)."""
    rows = (
        await session.execute(
            select(PracticeServiceKind)
            .where(PracticeServiceKind.is_active.is_(True))
            .order_by(*_ORDER)
        )
    ).scalars().all()
    return _listed(list(rows))


async def create_service_kind(
    body: CreateServiceKindRequest,
    admin: User,
    session: AsyncSession,
) -> PracticeServiceKind:
    """Add a kind; a value already in the catalog, retired or not, is a 400
    (the unique value decides, under a savepoint)."""
    kind = PracticeServiceKind(
        value=body.value, label=body.label, display_order=body.display_order,
        billed_per_event=body.billed_per_event,
    )
    try:
        async with session.begin_nested():
            session.add(kind)
            await session.flush()
    except IntegrityError:
        raise BadRequestError(
            f"Service kind '{body.value}' already exists",
            code="service_kind_exists",
        ) from None
    await session.refresh(kind)

    await record_audit(
        event="service_kind_created",
        actor_id=admin.id,
        actor_type="admin",
        target_type="service_kind",
        target_id=kind.id,
        data={
            "value": kind.value,
            "label": kind.label,
            "display_order": kind.display_order,
            "billed_per_event": kind.billed_per_event,
        },
        session=session,
    )
    logger.info(
        "service_kind_created", service_kind_id=str(kind.id),
        value=kind.value, admin_id=str(admin.id),
    )
    return kind


async def _kind_in_use(value: str, session: AsyncSession) -> bool:
    return bool(
        await session.scalar(
            select(exists().where(Practice.service_kind == value))
        )
    )


async def update_service_kind(
    kind_id: UUID,
    body: UpdateServiceKindRequest,
    admin: User,
    session: AsyncSession,
) -> PracticeServiceKind:
    """Partial edit -- label / display_order / is_active; 404 if missing.

    Only what really changes is written and audited (module header)."""
    kind = (
        await session.execute(
            select(PracticeServiceKind)
            .where(PracticeServiceKind.id == kind_id)
            .with_for_update()
        )
    ).scalar_one_or_none()
    if kind is None:
        raise NotFoundError("Service kind not found")

    changes = {
        field: {"from": getattr(kind, field), "to": value}
        for field, value in body.model_dump(exclude_unset=True).items()
        if getattr(kind, field) != value
    }
    if not changes:
        return kind
    if "billed_per_event" in changes and await _kind_in_use(kind.value, session):
        raise ConflictError(
            message=(
                f"Service kind '{kind.value}' is held by a practice: how it is "
                "billed does not change"
            ),
            code="service_kind_in_use",
        )
    for field, change in changes.items():
        setattr(kind, field, change["to"])
    await session.flush()
    await session.refresh(kind)

    await record_audit(
        event="service_kind_updated",
        actor_id=admin.id,
        actor_type="admin",
        target_type="service_kind",
        target_id=kind.id,
        data={"value": kind.value, "changes": changes},
        session=session,
    )
    logger.info(
        "service_kind_updated", service_kind_id=str(kind.id),
        fields=sorted(changes), admin_id=str(admin.id),
    )
    return kind
