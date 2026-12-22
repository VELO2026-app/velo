# =============================================================================
# VELO Backend -- the consents to the legal documents: the person's doors
# (BE-225)
# =============================================================================
#
#   POST /api/v1/users/me/legal-consents -- accept documents; what the person
#        has accepted, in the answer
#   GET  /api/v1/users/me/legal-consents -- what the person has accepted
#
# For anyone signed in: before the end of the onboarding, and for either set
# of documents -- an applicant accepts the master's set while still a user.
# =============================================================================

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db_reader, get_db_session
from app.modules.auth.dependencies import get_current_user
from app.modules.legal import service
from app.modules.legal.models import LegalConsent
from app.modules.legal.schemas import (
    LegalConsentResponse,
    LegalConsentsRequest,
    LegalConsentsResponse,
)
from app.modules.users.models import User

router = APIRouter(prefix="/api/v1/users/me/legal-consents", tags=["users"])


def _answer(rows: list[LegalConsent]) -> LegalConsentsResponse:
    return LegalConsentsResponse(
        consents=[LegalConsentResponse.model_validate(row) for row in rows]
    )


@router.post("", response_model=LegalConsentsResponse)
async def accept_legal_documents(
    body: LegalConsentsRequest,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
) -> LegalConsentsResponse:
    """Accept documents of the brand by id and version, as the brand's
    texts/legal/index.json names them.

    A version accepted before keeps its first moment and language. 422 -- a
    wrong form, nothing recorded; 422 language_unknown -- not a language of
    the instance; 429 -- over 30 requests an hour.
    """
    await service.limit_send(user.id)
    return _answer(await service.accept(session, user.id, body))


@router.get("", response_model=LegalConsentsResponse)
async def get_own_legal_consents(
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_reader),
) -> LegalConsentsResponse:
    """Everything the person has accepted, the latest first."""
    return _answer(await service.list_own(session, user.id))
