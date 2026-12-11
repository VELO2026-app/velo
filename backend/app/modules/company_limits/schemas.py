# =============================================================================
# VELO Backend -- the sessions a company pays: the app's shapes (BE-317)
# =============================================================================

from datetime import date
from uuid import UUID

from pydantic import BaseModel

from app.modules.schools.models import SessionLimitPeriod


class CompanySessionsItem(BaseModel):
    """An employee's limit in one company (company_limits/service.py
    CompanySessions): the limit, its period holding the day asked, and
    what he used and has left of it. Without a limit -- the company pays
    every consultation -- the period and the counts are null. used is what
    the count gives, above the limit included; remaining is never below 0."""

    school_id: UUID
    school_name: str
    session_limit: int | None
    period: SessionLimitPeriod | None
    period_start: date | None
    period_end: date | None
    used: int | None
    remaining: int | None


class CompanySessionsResponse(BaseModel):
    """GET /api/v1/company-sessions/me: one item per company the caller is
    an employee of now, by name; none -- he is no company's employee."""

    items: list[CompanySessionsItem]
