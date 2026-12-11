# =============================================================================
# VELO Backend -- Admin finance: the terms of an event for a company (BE-323)
# =============================================================================
#
# ENDPOINTS:
#   GET /api/v1/admin/finance/events/{practice_id}  -- the terms, the company
#   PUT /api/v1/admin/finance/events/{practice_id}  -- write them
#
# The rules are finance/events.py's. Refusals: 404 practice_not_found (no
# such practice, or a deleted one); 409 not_a_company_event (a PUT on a
# practice whose kind is not billed per event or whose school is not a
# company); 409 price_period_closed (a new price of an event whose day is in
# an issued half of its company); 422 of the body. The same values again
# answer 200 and write nothing.
#
# The event's line in its company's invoice: admin/finance/invoices.py.
#
# AUTH: get_current_admin -- every admin sees the money (owner ruling 09.12).
# SESSION: get_db_reader for the GET; get_db_session for the PUT, which
# answers from its own write.
# The prefix /api/v1/admin and the "admin" tag come from admin/router.py;
# /finance/events is this module's own (plan of the line, section 4).
# =============================================================================

from uuid import UUID

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.database import get_db_reader, get_db_session
from app.modules.admin.finance.events_schemas import (
    EventTermsRequest,
    EventTermsResponse,
)
from app.modules.auth.dependencies import get_current_admin
from app.modules.finance.events import (
    EventTermsView,
    get_event_terms,
    set_event_terms,
)
from app.modules.users.models import User

router = APIRouter(prefix="/finance/events")


def _answer(view: EventTermsView) -> EventTermsResponse:
    return EventTermsResponse(
        practice_id=view.practice_id,
        company_id=view.company_id,
        price_cents=view.price_cents,
        rate_cents=view.rate_cents,
        currency=settings.currency,
    )


@router.get("/{practice_id}", response_model=EventTermsResponse)
async def get_event_terms_endpoint(
    practice_id: UUID,
    admin: User = Depends(get_current_admin),
    session: AsyncSession = Depends(get_db_reader),
) -> EventTermsResponse:
    """The terms of a practice and its company now; 404 if it is gone."""
    return _answer(await get_event_terms(session, practice_id))


@router.put("/{practice_id}", response_model=EventTermsResponse)
async def set_event_terms_endpoint(
    practice_id: UUID,
    body: EventTermsRequest,
    admin: User = Depends(get_current_admin),
    session: AsyncSession = Depends(get_db_session),
) -> EventTermsResponse:
    """Write the price and/or the rate of an event for a company."""
    view = await set_event_terms(
        session,
        admin=admin,
        practice_id=practice_id,
        changes=body.model_dump(exclude_unset=True),
    )
    return _answer(view)
