# =============================================================================
# VELO Backend -- the routes of a «Личная» (one_on_one) practice (BE-368)
# =============================================================================
#
#   POST /api/v1/practices/{id}/one-on-one/link     -- a new one-time link
#        (the master, the curator of the school, an admin) -> {url}
#   POST /api/v1/one-on-one/open                     -- the signed-in person
#        opens a link: it is spent by him -> {practice_id}
#   POST /api/v1/practices/{id}/one-on-one/request   -- the link's holder asks
#   GET  /api/v1/practices/{id}/one-on-one/request   -- what became of mine
#   GET  /api/v1/practices/{id}/one-on-one/requests  -- the practice's
#        requests (the master, the curator, an admin)
#   POST /api/v1/one-on-one/requests/{id}/accept     -- the master only
#   POST /api/v1/one-on-one/requests/{id}/decline    -- the master only
#
# The rules are practices/one_on_one_service.py's; this file is the HTTP.
# =============================================================================

from datetime import datetime
from uuid import UUID

from fastapi import APIRouter, Depends, status
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db_reader, get_db_session
from app.modules.auth.dependencies import get_current_user
from app.modules.practices import one_on_one_service as service
from app.modules.practices.one_on_one_models import OneOnOneRequest
from app.modules.users.helpers import display_name
from app.modules.users.models import User

router = APIRouter(prefix="/api/v1", tags=["practices"])


class OneOnOneLinkResponse(BaseModel):
    """A new one-time link: shown once, the server keeps no usable copy."""

    url: str


class OneOnOneOpenRequest(BaseModel):
    """The token of a one-time link, as the app got it from the startapp
    `personal__<token>`."""

    token: str = Field(min_length=1, max_length=64)


class OneOnOneOpenResponse(BaseModel):
    """The practice the link leads to -- the app opens it next."""

    practice_id: UUID


class OneOnOneRequestResponse(BaseModel):
    """A request of a «Личная». held_cents: the money held from the
    person's wallet while it is open, given back at its end (at the
    acceptance the booking's purchase pays instead)."""

    id: UUID
    practice_id: UUID
    user_id: UUID
    user_name: str
    status: str
    held_cents: int
    created_at: datetime
    decided_at: datetime | None


class OneOnOneAcceptResponse(BaseModel):
    """The accepted request and the booking made for the person.
    awaiting_payment: True when no booking could be made -- nothing held
    (the company or a package was to pay) and nothing to pay with now
    (owner's ruling 57): the person is the addressee and books himself,
    a top-up first; booking_id is then null."""

    request: OneOnOneRequestResponse
    booking_id: UUID | None
    awaiting_payment: bool


async def _response(
    request: OneOnOneRequest, session: AsyncSession,
) -> OneOnOneRequestResponse:
    person = await session.get(User, request.user_id)
    return OneOnOneRequestResponse(
        id=request.id,
        practice_id=request.practice_id,
        user_id=request.user_id,
        user_name=display_name(
            person.first_name if person else None,
            person.last_name if person else None,
        ),
        status=request.status,
        held_cents=request.held_cents,
        created_at=request.created_at,
        decided_at=request.decided_at,
    )


@router.post(
    "/practices/{practice_id}/one-on-one/link",
    response_model=OneOnOneLinkResponse,
    status_code=status.HTTP_201_CREATED,
)
async def issue_link_endpoint(
    practice_id: UUID,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
) -> OneOnOneLinkResponse:
    """A new one-time link of the practice; every earlier one stops."""
    return OneOnOneLinkResponse(
        url=await service.issue_link(practice_id, user, session),
    )


@router.post("/one-on-one/open", response_model=OneOnOneOpenResponse)
async def open_link_endpoint(
    body: OneOnOneOpenRequest,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
) -> OneOnOneOpenResponse:
    """The signed-in person opens the link: spent by him (service)."""
    return OneOnOneOpenResponse(
        **await service.open_link(body.token, user, session),
    )


@router.post(
    "/practices/{practice_id}/one-on-one/request",
    response_model=OneOnOneRequestResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_request_endpoint(
    practice_id: UUID,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
) -> OneOnOneRequestResponse:
    """The link's holder asks to be the practice's addressee."""
    request = await service.create_request(practice_id, user, session)
    return await _response(request, session)


@router.get(
    "/practices/{practice_id}/one-on-one/request",
    response_model=OneOnOneRequestResponse,
)
async def my_request_endpoint(
    practice_id: UUID,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_reader),
) -> OneOnOneRequestResponse:
    """What became of my request (404 when I have none)."""
    request = await service.my_request(practice_id, user, session)
    return await _response(request, session)


@router.get(
    "/practices/{practice_id}/one-on-one/requests",
    response_model=list[OneOnOneRequestResponse],
)
async def list_requests_endpoint(
    practice_id: UUID,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_reader),
) -> list[OneOnOneRequestResponse]:
    """The practice's requests, newest first."""
    return [
        await _response(request, session)
        for request in await service.list_requests(practice_id, user, session)
    ]


@router.post(
    "/one-on-one/requests/{request_id}/accept",
    response_model=OneOnOneAcceptResponse,
)
async def accept_request_endpoint(
    request_id: UUID,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
) -> OneOnOneAcceptResponse:
    """The master accepts the request."""
    request, booking = await service.accept_request(request_id, user, session)
    return OneOnOneAcceptResponse(
        request=await _response(request, session),
        booking_id=booking.id if booking is not None else None,
        awaiting_payment=booking is None,
    )


@router.post(
    "/one-on-one/requests/{request_id}/decline",
    response_model=OneOnOneRequestResponse,
)
async def decline_request_endpoint(
    request_id: UUID,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
) -> OneOnOneRequestResponse:
    """The master declines the request."""
    request = await service.decline_request(request_id, user, session)
    return await _response(request, session)
