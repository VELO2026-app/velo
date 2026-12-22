# =============================================================================
# VELO Backend -- Admin Router (Phase 3.1, updated 7.3 + E9/4a + 4c)
# =============================================================================
#
# Main router for all admin endpoints. Includes sub-routers:
#   - masters/      -- verify/reject master applications (Phase 2.3);
#                      masters/students_router.py -- a master's «Мои
#                      ученики» for the admin (BE-398);
#                      masters/documents_router.py -- a master's education
#                      documents (BE-137);
#                      masters/groups_router.py -- a master's groups for
#                      the admin (BE-404)
#   - stats/        -- platform statistics (Phase 3.1) + overview (E7)
#   - users/        -- user and master listings (Phase 3.2)
#   - reports/      -- report management (Phase 3.3)
#   - withdrawals/  -- approve/reject withdrawals (Phase 6.6)
#   - promos/       -- company promo management (Phase 6.7)
#   - metrics/      -- engagement metrics drill-ins (E9/4a)
#   - practices/    -- global practices oversight (E9/4c)
#   - participants/ -- global participants list (E1)
#   - taxonomy/     -- direction/style catalog CRUD (R5, batch R)
#   - topics/       -- the list of topics (BE-314)
#   - schools/ -- read-only oversight of the schools (P4, GT-9)
#   - finance/  -- prices and rates, each from a day on (BE-246)
#   - service_kinds/ -- the catalog of service kinds (BE-318)
#   - settings/ -- the instance's settings, changed on the fly (BE-360)
#   - legal/ -- who accepted which legal document (BE-225)
#   - finance/events_router.py -- the terms of an event for a company (BE-323)
#   - finance/accruals_router.py -- accruals to masters (BE-249)
#   - finance/report_router.py -- the month report (BE-250)
#
# Direct endpoints on this router:
#   - POST /announcements -- system.announcement via comms (Phase 6/T1)
#
# All sub-routers inherit the /api/v1/admin prefix and "admin" tag.
# Auth: get_current_admin dependency is applied per-endpoint in
# each sub-router, not globally here.
# =============================================================================

from uuid import uuid4

import structlog
from fastapi import APIRouter, Depends

from app.modules.admin.schools.router import (            # P4/GT-9
    router as schools_router,
)
from app.modules.admin.schools.employees_router import (  # BE-315
    router as school_employees_router,
)
from app.modules.admin.finance.accruals_router import (  # BE-249
    router as finance_accruals_router,
)
from app.modules.admin.finance.events_router import (  # BE-323
    router as finance_events_router,
)
from app.modules.admin.finance.report_router import (  # BE-250
    router as finance_report_router,
)
from app.modules.admin.finance.router import router as finance_router  # BE-246
from app.modules.admin.legal.router import router as legal_router  # BE-225
from app.modules.admin.masters.documents_router import (  # BE-137
    router as master_documents_router,
)
from app.modules.admin.masters.groups_router import (  # BE-404
    router as master_groups_router,
)
from app.modules.admin.masters.router import router as masters_router
from app.modules.admin.masters.students_router import (  # BE-398
    router as master_students_router,
)
from app.modules.admin.metrics.router import router as metrics_router
from app.modules.admin.participants.router import router as participants_router
from app.modules.admin.practices.router import router as practices_router
from app.modules.admin.promos.router import router as promos_router
from app.modules.admin.reports.router import router as reports_router
from app.modules.admin.service_kinds.router import (  # BE-318
    router as service_kinds_router,
)
from app.modules.admin.settings.router import (  # BE-360
    router as settings_router,
)
from app.modules.admin.stats.router import router as stats_router
from app.modules.admin.stats.overview_router import (              # E7
    router as stats_overview_router,
)
from app.modules.admin.taxonomy.router import router as taxonomy_router  # R5
from app.modules.admin.topics.router import router as topics_router  # BE-314
from app.modules.admin.users.router import router as users_router
from app.modules.admin.withdrawals.router import router as withdrawals_router
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db_session
from app.modules.auth.dependencies import get_current_admin
from app.modules.users.models import User

logger = structlog.get_logger()

router = APIRouter(prefix="/api/v1/admin", tags=["admin"])

router.include_router(masters_router)
router.include_router(master_documents_router)
router.include_router(master_students_router)  # BE-398
router.include_router(master_groups_router)  # BE-404
router.include_router(stats_router)
router.include_router(stats_overview_router)  # E7
router.include_router(users_router)
router.include_router(reports_router)
router.include_router(withdrawals_router)
router.include_router(promos_router)
router.include_router(metrics_router)        # E9/4a
router.include_router(practices_router)      # E9/4c
router.include_router(participants_router)   # E1
router.include_router(taxonomy_router)       # R5
router.include_router(topics_router)         # BE-314
router.include_router(schools_router)  # P4/GT-9
router.include_router(school_employees_router)  # BE-315
router.include_router(finance_router)  # BE-246
router.include_router(finance_events_router)  # BE-323
router.include_router(finance_accruals_router)  # BE-249
router.include_router(finance_report_router)  # BE-250
router.include_router(service_kinds_router)  # BE-318
router.include_router(settings_router)  # BE-360
router.include_router(legal_router)  # BE-225


# ---------------------------------------------------------------------------
# System announcements (Phase 6 / T1, approved fork В6)
# ---------------------------------------------------------------------------
# The dictionary §2 has system.announcement (group:all / group:masters)
# but velo had no domain feature that produces one -- this endpoint IS
# the emit point: a thin admin-only handle over emit_notification. The
# audience is COMMUNICATIONAL (C-boundary ID-4): one emit, comms
# expands "all" / group:masters over its synced contact book. The type
# is category-less (decision A) -> always delivered.
# (The old POST /templates/reload died with modules/notifications --
# comms owns templates now; editing them = commit to comms-profile/ +
# comms restart, see the T1 cutover checklist.)


class AnnouncementRequest(BaseModel):
    """Admin announcement: pre-rendered title/body + audience pick."""

    model_config = ConfigDict(extra="forbid")

    title: str = Field(min_length=1, max_length=200)
    body: str = Field(min_length=1, max_length=2000)
    audience: Literal["all", "masters"] = "all"


@router.post("/announcements")
async def create_announcement(
    request: AnnouncementRequest,
    admin: User = Depends(get_current_admin),
    session: AsyncSession = Depends(get_db_session),
) -> dict:
    """Emit a system.announcement through the comms outbox."""
    from app.core.events.notify import (
        TARGET_ALL,
        TARGET_GROUP_MASTERS,
        emit_notification,
    )

    target_type, target_value = (
        TARGET_ALL if request.audience == "all" else TARGET_GROUP_MASTERS
    )
    # THE FACT IS THE ADMIN'S PRESS, and it has no row of its own: an
    # announcement is not stored anywhere but the outbox, so there is no
    # domain id to name it by. A fresh key per request is therefore the
    # honest identity -- two presses are two announcements. The relay's
    # own replays still collapse in comms, because the key travels inside
    # the one outbox row. A client-supplied key is a different contract
    # (the resource protocol's Idempotency-Key) and not this endpoint's.
    event = await emit_notification(
        session,
        idempotency_key=f"announcement:{uuid4().hex}",
        type="system.announcement",
        target_type=target_type,
        target_value=target_value,
        title=request.title,
        body=request.body,
        action_data={"action": "open_notifications", "params": {}},
    )

    logger.info(
        "announcement_emitted",
        admin_id=str(admin.id),
        audience=request.audience,
        outbox_event_id=event.id,
    )
    return {"queued": True, "audience": request.audience}
