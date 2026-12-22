# =============================================================================
# VELO Backend -- Admin Report Schemas (Phase 3.3, NO-LITERALS)
# =============================================================================
#
# NO-LITERALS: resolution note field limits sourced from
#   settings.admin_report_note_max_length -- change once, applies everywhere.
# =============================================================================

from typing import Literal

from pydantic import BaseModel, Field

from app.core.config import settings
from app.modules.reports.schemas import ReportResponse


# ---------------------------------------------------------------------------
# Admin actions
# ---------------------------------------------------------------------------


class ResolveReportRequest(BaseModel):
    """Admin resolves a report."""

    resolution_note: str = Field(
        min_length=1, max_length=settings.admin_report_note_max_length,
    )


class DismissReportRequest(BaseModel):
    """Admin dismisses a report."""

    resolution_note: str | None = Field(
        default=None, max_length=settings.admin_report_note_max_length,
    )


# ---------------------------------------------------------------------------
# Admin listing
# ---------------------------------------------------------------------------

# A category is one of the reasons the report sheet offers (BE-227). The
# vocabulary is the frontend's (utils/reportReasons.ts REASON_CODES) -- it
# writes the codes into `reason`, a free text -- and this is its copy: a code
# added there is added here.
ReportCategory = Literal["disrupted_practice", "spam", "abuse", "fraud", "other"]


class AdminReportResponse(ReportResponse):
    """A report with the names of its two sides (BE-258): the user's own
    answer does not carry them.

    reporter_name -- who complained ("Участник" for a person without a name).
    target_name -- a user by the same rule, a master by the masters' one
    (practices/service.py master_full_name), a practice by its title, a
    deleted draft's too; null -- the target is gone from the database.
    """

    reporter_name: str
    target_name: str | None


class PaginatedReportsResponse(BaseModel):
    """GET /api/v1/admin/reports -- paginated report list."""

    items: list[AdminReportResponse]
    total: int
    limit: int
    offset: int
