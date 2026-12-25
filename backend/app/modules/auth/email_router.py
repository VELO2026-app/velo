# =============================================================================
# VELO Backend -- sign-up, sign-in and password reset by email (BE-271)
# =============================================================================
# The doors of auth/email_login.py, all closed while the instance option
# `login_email` is off (core/options.py): 404, as if this build had none.
#
# Refusals (each a code the screens turn into a phrase):
#   422 address_invalid       -- not an address comms' email channel takes;
#   422 password_too_short / password_too_long / password_too_common;
#   422 code_wrong            -- with `attempts_left`;
#   410 login_expired         -- the flow is unknown, expired or over;
#   410 code_exhausted        -- the tries ran out;
#   409 email_taken           -- taken between start and complete;
#   401 invalid_credentials   -- the sign-in: one answer for all its misses;
#   403 account_deactivated   -- after the right password only;
#   429 too_many_requests     -- velo's limits or comms' (Retry-After);
#   502 service_unavailable   -- comms.
# =============================================================================

import structlog
from fastapi import APIRouter, BackgroundTasks, Depends, Request
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.database import get_db_session
from app.core.exceptions import VeloError
from app.core.options import require_option
from app.core.timezones import UnknownTimezoneError, canonical_timezone
from app.modules.auth import email_login
from app.modules.auth.password import check_password, hash_password
from app.modules.auth.schemas import (
    AuthResponse,
    EmailCodeRequest,
    EmailLoginRequest,
    EmailRegisterStartRequest,
    EmailResetCompleteRequest,
    EmailResetStartRequest,
    EmailStartResponse,
)
from app.modules.auth.service import (
    SESSION_METHOD_PASSWORD,
    SESSION_METHOD_REGISTRATION,
    create_session,
)

logger = structlog.get_logger()

router = APIRouter(
    prefix="/api/v1/auth/email",
    tags=["auth"],
    dependencies=[Depends(require_option("login_email"))],
)


def _started(started: email_login.Started) -> EmailStartResponse:
    return EmailStartResponse(
        attempt=started.token, expires_at=started.expires_at,
    )


def _timezone(value: str | None) -> str:
    if value is None:
        return "UTC"
    try:
        return canonical_timezone(value)
    except UnknownTimezoneError:
        raise VeloError(
            "Unknown time zone.", code="timezone_invalid", status_code=422,
        ) from None


@router.post(
    "/register/start", response_model=EmailStartResponse, status_code=202,
)
async def register_start(
    body: EmailRegisterStartRequest,
    session: AsyncSession = Depends(get_db_session),
) -> EmailStartResponse:
    """Begin a sign-up: a code to the address -- or, for an address that
    has an account, the letter account.exists to its owner. The same 202
    either way."""
    address = email_login.check_address(body.address)
    check_password(body.password)
    timezone = _timezone(body.timezone)
    await email_login.limit_start(address)
    password_hash = await hash_password(body.password)
    started = await email_login.register_start(
        session,
        address=address,
        password_hash=password_hash,
        first_name=body.first_name.strip() or body.first_name,
        language=settings.language_of(body.language),
        timezone=timezone,
    )
    return _started(started)


@router.post("/register/complete", response_model=AuthResponse)
async def register_complete(
    body: EmailCodeRequest,
    request: Request,
    session: AsyncSession = Depends(get_db_session),
) -> AuthResponse:
    """Finish a sign-up: the account, and a session in it."""
    user = await email_login.register_complete(
        session, token=body.attempt, code=body.code,
    )
    await session.flush()
    token = await create_session(
        user,
        method=SESSION_METHOD_REGISTRATION,
        user_agent=request.headers.get("User-Agent"),
    )
    return AuthResponse(user=user, session_token=token)  # type: ignore[arg-type]


@router.post("/login", response_model=AuthResponse)
async def login(
    body: EmailLoginRequest,
    request: Request,
    background_tasks: BackgroundTasks,
    session: AsyncSession = Depends(get_db_session),
) -> AuthResponse:
    """Sign in with the address and the password."""
    address = email_login.check_address(body.address)
    await email_login.limit_login(address)
    user = await email_login.sign_in(
        session, background_tasks, address=address, password=body.password,
    )
    token = await create_session(
        user,
        method=SESSION_METHOD_PASSWORD,
        user_agent=request.headers.get("User-Agent"),
    )
    logger.info("email_login_completed", user_id=str(user.id))
    return AuthResponse(user=user, session_token=token)  # type: ignore[arg-type]


@router.post("/reset/start", response_model=EmailStartResponse, status_code=202)
async def reset_start(
    body: EmailResetStartRequest,
    session: AsyncSession = Depends(get_db_session),
) -> EmailStartResponse:
    """Begin a password reset: a code to an active account's address; the
    same 202 for any other address, which gets nothing."""
    address = email_login.check_address(body.address)
    await email_login.limit_start(address)
    return _started(await email_login.reset_start(session, address=address))


@router.post("/reset/complete", status_code=204)
async def reset_complete(
    body: EmailResetCompleteRequest,
    session: AsyncSession = Depends(get_db_session),
) -> None:
    """Finish a reset: the new password; every session of the account is
    closed; no new one -- the person signs in."""
    check_password(body.password)
    await email_login.admit_reset(body.attempt)
    password_hash = await hash_password(body.password)
    await email_login.reset_complete(
        session, token=body.attempt, code=body.code, password_hash=password_hash,
    )
