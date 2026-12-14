# =============================================================================
# VELO Backend -- Admin finance: accruals to masters (BE-249)
# =============================================================================
#
# ENDPOINTS:
#   GET /api/v1/admin/finance/accruals?month=              -- every master
#   GET /api/v1/admin/finance/accruals/{master_id}?month=  -- one master's
#                                                             card tiles
#
# The counting is finance/accruals.py master_accruals, over the month's
# days of the instance; a master's tiles are its master_month_accrual, the
# one the master's own cabinet reads (BE-306). month `YYYY-MM` of
# 2000..2100, else 422 (finance/accruals.py MONTH_PATTERN). A month without
# accruals is 200 with zeros. A master is known by his master profile:
# without one, 404 master_not_found; a known one without accruals in the
# month is 200, rate_state empty.
#
# NAME AND METHODS: the master of every outcome and practice has his user
# row and his profile -- deleting an account resets it and keeps the row
# (users/service.py reset_user_to_onboarding), a revoked master keeps his
# profile (admin/masters/service.py revoke_master); only the tools
# scripts/seed.py and scripts/dev_admin_simulator.py delete them. The
# methods are the profile's now.
#
# ROWS by name, then master_id. A row's event_lines are its events
# (BE-342) -- the very tuple its events count, so the two never part.
#
# AUTH: get_current_admin -- every admin sees the money (owner ruling 09.12).
# SESSION: get_db_reader -- reads only.
# The prefix /api/v1/admin and the "admin" tag come from admin/router.py.
# =============================================================================

from uuid import UUID

from fastapi import APIRouter, Depends, Query
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.database import get_db_reader
from app.core.exceptions import NotFoundError
from app.modules.admin.finance.accruals_schemas import (
    AccrualEventLine,
    AccrualRow,
    Accruals,
    AccrualTotals,
)
from app.modules.auth.dependencies import get_current_admin
from app.modules.finance.accruals import (
    MONTH_PATTERN,
    MasterAccrual,
    master_accruals,
    master_month_accrual,
    month_days,
)
from app.modules.finance.accruals_schemas import MasterMonthAccrual
from app.modules.masters.models import MasterProfile
from app.modules.users.helpers import display_name
from app.modules.users.models import User

router = APIRouter(prefix="/finance/accruals")


def _month(
    month: str = Query(
        pattern=MONTH_PATTERN, description="YYYY-MM, 2000-01..2100-12",
    ),
) -> str:
    return month


async def _people(
    session: AsyncSession, master_ids: list[UUID],
) -> dict[UUID, tuple[str, list[str]]]:
    """(name, methods) of each master (module header, NAME AND METHODS)."""
    if not master_ids:
        return {}
    rows = (
        await session.execute(
            select(User.id, User.first_name, User.last_name, MasterProfile.data)
            .join(MasterProfile, MasterProfile.user_id == User.id)
            .where(User.id.in_(master_ids))
        )
    ).all()
    return {
        row.id: (
            display_name(row.first_name, row.last_name),
            list(row.data.get("profile", {}).get("methods", [])),
        )
        for row in rows
    }


def _row(accrual: MasterAccrual, name: str, methods: list[str]) -> AccrualRow:
    return AccrualRow(
        master_id=accrual.master_id,
        name=name,
        methods=methods,
        attended=accrual.attended,
        late_cancel_and_no_show=accrual.late_cancel + accrual.no_show,
        payable_sessions=accrual.payable_sessions,
        events=len(accrual.events),
        event_lines=[
            AccrualEventLine(
                practice_id=event.practice_id,
                practice_title=event.practice_title,
                scheduled_at=event.scheduled_at,
                session_date=event.day,
                service_kind=event.service_kind,
                company_id=event.company_id,
                company_name=event.company_name,
                rate_cents=event.rate_cents,
            )
            for event in accrual.events
        ],
        rate_state=accrual.rate_state,
        rate_cents=accrual.rate_cents,
        accrued_cents=accrual.accrued_cents,
    )


def _average(accruals: list[MasterAccrual]) -> int | None:
    rates = [
        s.rate_cents
        for a in accruals
        for s in a.sessions
        if s.rate_cents is not None
    ]
    return sum(rates) // len(rates) if rates else None


@router.get("", response_model=Accruals)
async def list_accruals_endpoint(
    month: str = Depends(_month),
    admin: User = Depends(get_current_admin),
    session: AsyncSession = Depends(get_db_reader),
) -> Accruals:
    """Every master's accruals of a month, with the totals."""
    start, end = month_days(month)
    accruals = await master_accruals(session, start, end)
    people = await _people(session, [a.master_id for a in accruals])
    rows = sorted(
        (_row(a, *people[a.master_id]) for a in accruals),
        key=lambda r: (r.name, str(r.master_id)),
    )
    return Accruals(
        month=month,
        currency=settings.currency,
        items=rows,
        totals=AccrualTotals(
            masters=len(rows),
            attended=sum(r.attended for r in rows),
            late_cancel_and_no_show=sum(r.late_cancel_and_no_show for r in rows),
            payable_sessions=sum(r.payable_sessions for r in rows),
            events=sum(r.events for r in rows),
            accrued_cents=sum(
                r.accrued_cents for r in rows if r.accrued_cents is not None
            ),
            masters_without_rate=sum(1 for r in rows if r.rate_state == "missing"),
            average_rate_cents=_average(accruals),
        ),
    )


async def _require_known_master(session: AsyncSession, master_id: UUID) -> None:
    if await session.get(MasterProfile, master_id) is None:
        raise NotFoundError("Master not found", code="master_not_found")


@router.get("/{master_id}", response_model=MasterMonthAccrual)
async def master_accrual_endpoint(
    master_id: UUID,
    month: str = Depends(_month),
    admin: User = Depends(get_current_admin),
    session: AsyncSession = Depends(get_db_reader),
) -> MasterMonthAccrual:
    """One master's month for the tiles of his card, against the month
    before -- the same tiles his cabinet shows him."""
    await _require_known_master(session, master_id)
    return await master_month_accrual(session, master_id, month)
