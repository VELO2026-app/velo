# =============================================================================
# VELO Backend -- Admin Reports Service (Phase 3.3, updated F8-fix)
# =============================================================================
#
# Admin actions on reports: list, resolve, dismiss, get by id.
#
# RESOLVE FLOW:
#   1. Load Report by id with FOR UPDATE (P-12)
#   2. Validate status == "pending"
#   3. Update: status -> "resolved", resolved_by, resolution_note, resolved_at
#
# DISMISS FLOW:
#   1. Load Report by id with FOR UPDATE (P-12)
#   2. Validate status == "pending"
#   3. Update: status -> "dismissed", resolved_by, resolution_note, resolved_at
#
# F8-fix (W-2):
#   get_report_by_id() -- single report lookup without FOR UPDATE.
#   Read-only. Used by GET /admin/reports/{id} so the frontend detail
#   screen can recover after a page refresh.
#
# SESSION RULES:
#   No session.commit() here (P-01). Router calls flush + refresh.
# =============================================================================

from collections.abc import Sequence
from datetime import UTC, datetime
from typing import Literal
from uuid import UUID

import structlog
from sqlalchemy import ColumnElement, any_, func, literal, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.exceptions import ConflictError, NotFoundError
from app.modules.admin.reports.schemas import (
    AdminReportResponse,
    PaginatedReportsResponse,
    ReportCategory,
)
from app.modules.practices.models import Practice
from app.modules.reports.models import Report, ReportStatus, ReportTargetType
from app.modules.reports.schemas import ReportResponse
from app.modules.users.helpers import display_name, master_names_of
from app.modules.users.models import User

logger = structlog.get_logger()


async def _load_pending_report(
    report_id: UUID,
    session: AsyncSession,
) -> Report:
    """Load Report with FOR UPDATE and validate 'pending' status.

    Uses SELECT FOR UPDATE (P-12) to prevent race condition when two
    admins act on the same report simultaneously.

    Raises NotFoundError if report doesn't exist.
    Raises ConflictError if report is not pending.
    """
    stmt = (
        select(Report)
        .where(Report.id == report_id)
        .with_for_update()
    )
    result = await session.execute(stmt)
    report = result.scalar_one_or_none()

    if not report:
        raise NotFoundError("Report not found")

    if report.status != ReportStatus.PENDING.value:
        # P-08: do not leak current status in error message.
        raise ConflictError("Report is not pending")

    return report


async def get_report_by_id(
    report_id: UUID,
    session: AsyncSession,
) -> Report:
    """Fetch a single report by id (read-only, no FOR UPDATE).

    Used by GET /api/v1/admin/reports/{id} (F8-fix W-2).
    Raises NotFoundError if the report does not exist.
    """
    stmt = select(Report).where(Report.id == report_id)
    result = await session.execute(stmt)
    report = result.scalar_one_or_none()

    if report is None:
        raise NotFoundError("Report not found")

    return report


# How the report sheet writes `reason` (utils/reportReasons.ts):
# "code, code — comment", the comment optional.
_COMMENT_SEP = " — "
_CODE_SEP = ", "


def _of_category(category: ReportCategory) -> ColumnElement[bool]:
    """The report names this reason among its codes. Read off the text at
    each query, not kept in a column: the person may edit `reason`
    (PATCH /reports/{id}), and a second copy would have to follow. A word of
    the comment is no code; a free text from before the codes is of none."""
    codes = func.string_to_array(
        func.split_part(Report.reason, _COMMENT_SEP, 1), _CODE_SEP,
    )
    return literal(category) == any_(codes)


async def named_reports(
    reports: Sequence[Report], session: AsyncSession,
) -> list[AdminReportResponse]:
    """The reports as the admin reads them (AdminReportResponse): at most three
    queries, whatever their number."""
    if not reports:
        return []
    practice = ReportTargetType.PRACTICE.value
    master = ReportTargetType.MASTER.value
    people_ids = {r.reporter_id for r in reports} | {
        r.target_id for r in reports if r.target_type not in (practice, master)
    }
    masters = await master_names_of(
        {r.target_id for r in reports if r.target_type == master}, session,
    )
    people = {
        user_id: (first, last)
        for user_id, first, last in (
            await session.execute(
                select(User.id, User.first_name, User.last_name).where(
                    User.id.in_(people_ids)
                )
            )
        ).all()
    }
    practice_ids = {r.target_id for r in reports if r.target_type == practice}
    titles: dict[UUID, str] = {}
    if practice_ids:
        titles = {
            practice_id: title
            for practice_id, title in (
                await session.execute(
                    select(Practice.id, Practice.title).where(
                        Practice.id.in_(practice_ids)
                    )
                )
            ).all()
        }

    def target_name(report: Report) -> str | None:
        if report.target_type == practice:
            return titles.get(report.target_id)
        if report.target_type == master:
            return masters.get(report.target_id)
        if report.target_id not in people:
            return None
        return display_name(*people[report.target_id])

    return [
        AdminReportResponse(
            **ReportResponse.model_validate(r, from_attributes=True).model_dump(),
            # The reporter is there: reports.reporter_id is CASCADE.
            reporter_name=display_name(*people[r.reporter_id]),
            target_name=target_name(r),
        )
        for r in reports
    ]


async def list_reports(
    session: AsyncSession,
    *,
    limit: int = 20,
    offset: int = 0,
    status: Literal["pending", "resolved", "dismissed"] | None = None,
    target_type: Literal["user", "master", "practice"] | None = None,
    category: ReportCategory | None = None,
) -> PaginatedReportsResponse:
    """List all reports with optional filters and pagination."""
    clauses: list[ColumnElement[bool]] = []
    if status is not None:
        clauses.append(Report.status == status)
    if target_type is not None:
        clauses.append(Report.target_type == target_type)
    if category is not None:
        clauses.append(_of_category(category))

    total = (
        await session.execute(select(func.count(Report.id)).where(*clauses))
    ).scalar_one()
    reports = (
        await session.execute(
            select(Report)
            .where(*clauses)
            .order_by(Report.created_at.desc(), Report.id.desc())
            .limit(limit)
            .offset(offset)
        )
    ).scalars().all()

    return PaginatedReportsResponse(
        items=await named_reports(reports, session),
        total=total,
        limit=limit,
        offset=offset,
    )


async def resolve_report(
    report_id: UUID,
    admin: User,
    resolution_note: str,
    session: AsyncSession,
) -> Report:
    """Resolve a pending report."""
    report = await _load_pending_report(report_id, session)

    report.status = ReportStatus.RESOLVED.value
    report.resolved_by = admin.id
    report.resolution_note = resolution_note
    report.resolved_at = datetime.now(UTC)

    logger.info(
        "report_resolved",
        report_id=str(report_id),
        admin_id=str(admin.id),
    )

    return report


async def dismiss_report(
    report_id: UUID,
    admin: User,
    resolution_note: str | None,
    session: AsyncSession,
) -> Report:
    """Dismiss a pending report."""
    report = await _load_pending_report(report_id, session)

    report.status = ReportStatus.DISMISSED.value
    report.resolved_by = admin.id
    report.resolution_note = resolution_note
    report.resolved_at = datetime.now(UTC)

    logger.info(
        "report_dismissed",
        report_id=str(report_id),
        admin_id=str(admin.id),
    )

    return report
