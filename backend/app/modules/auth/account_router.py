# =============================================================================
# VELO Backend -- the ways into the signed-in account (BE-270)
# =============================================================================
# The doors of auth/account.py and of email_login.verify_*, for the signed-in
# person; closed while the instance option `login_email` is off (404).
#
# Refusals beyond the sign-up's (email_router.py):
#   409 email_required        -- a password needs a confirmed address first;
#   409 password_set          -- set once; change it instead;
#   409 no_password           -- nothing to change;
#   422 current_password_wrong;
#   404 no_email / no_telegram;
#   409 last_sign_in_method   -- the last way in stays (account.py);
#   409 company_requires_email -- a company's student keeps the address
#       (BE-316, account.py); change it, or leave the company first;
#   409 telegram_set / telegram_taken;
#   409 email_taken           -- after the code;
#   400 login_expired / login_foreign / telegram_failed, 502 / 504 -- the
#       Telegram leg, as the browser sign-in answers them (auth/router.py).
# =============================================================================

import structlog
from fastapi import APIRouter, Depends, Request
from redis.exceptions import RedisError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db_session
from app.core.exceptions import BadRequestError, VeloError
from app.core.options import require_option
from app.modules.auth import account, browser_login, comms_telegram, email_login
from app.modules.auth.dependencies import get_current_user
from app.modules.auth.password import check_password, hash_password
from app.modules.auth.schemas import (
    BrowserLoginStartRequest,
    BrowserLoginStartResponse,
    EmailAddressRequest,
    EmailCodeRequest,
    EmailStartResponse,
    PasswordChangedResponse,
    PasswordChangeRequest,
    PasswordSetRequest,
    TelegramLinkCompleteRequest,
)
from app.modules.users.models import User
from app.modules.users.schemas import UserResponse

logger = structlog.get_logger()

router = APIRouter(
    prefix="/api/v1/users/me",
    tags=["users"],
    dependencies=[Depends(require_option("login_email"))],
)


def _current_token(request: Request) -> str:
    """The token of the request being served -- get_current_user accepted
    it, so the header is there (auth/router.py reads it the same way)."""
    return request.headers["Authorization"][len("Bearer "):]


def _unavailable() -> VeloError:
    return VeloError(
        "Sign-in is temporarily unavailable.",
        code="service_unavailable",
        status_code=503,
    )


# -- the address --------------------------------------------------------------


@router.post("/email/start", response_model=EmailStartResponse, status_code=202)
async def email_start(
    body: EmailAddressRequest,
    user: User = Depends(get_current_user),
) -> EmailStartResponse:
    """A code to the address the person wants on the account -- a first one
    or a new one in place of the old."""
    address = email_login.check_address(body.address)
    await email_login.limit_start(address)
    started = await email_login.verify_start(user, address=address)
    return EmailStartResponse(attempt=started.token, expires_at=started.expires_at)


@router.post("/email/complete", response_model=UserResponse)
async def email_complete(
    body: EmailCodeRequest,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
) -> UserResponse:
    """The code proved the mailbox: the address is the account's."""
    locked = await email_login.verify_complete(
        session, user, token=body.attempt, code=body.code,
    )
    await session.flush()
    return UserResponse.model_validate(locked)


@router.delete("/email", response_model=UserResponse)
async def email_remove(
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
) -> UserResponse:
    """The address goes, and its password with it -- while Telegram stays."""
    return UserResponse.model_validate(await account.remove_email(session, user))


# -- the password -------------------------------------------------------------


@router.put("/password", status_code=204)
async def password_set(
    body: PasswordSetRequest,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
) -> None:
    """The first password, beside a confirmed address."""
    check_password(body.password)
    await account.set_password(
        session, user, password_hash=await hash_password(body.password),
    )


@router.post("/password/change", response_model=PasswordChangedResponse)
async def password_change(
    body: PasswordChangeRequest,
    request: Request,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
) -> PasswordChangedResponse:
    """The current password, then the new one; every other session is
    closed and the letter account.password_changed goes out."""
    await account.check_current_password(user, body.current)
    check_password(body.new)
    password_hash = await hash_password(body.new)
    closed = await account.change_password(
        session,
        user,
        password_hash=password_hash,
        current_token=_current_token(request),
    )
    return PasswordChangedResponse(closed=closed)


# -- Telegram -----------------------------------------------------------------


@router.post("/telegram/start", response_model=BrowserLoginStartResponse)
async def telegram_link_start(
    body: BrowserLoginStartRequest,
    user: User = Depends(get_current_user),
) -> BrowserLoginStartResponse:
    """Telegram's URL for linking it to this account: the browser sign-in's
    leg (browser_login.py), its state marked as this account's link."""
    if user.telegram_id is not None:
        raise VeloError(
            "The account already has a Telegram.",
            code="telegram_set",
            status_code=409,
        )
    try:
        url, state = await browser_login.start(
            redirect_uri=browser_login.return_url(),
            mark=body.mark,
            link_user_id=str(user.id),
        )
    except RedisError:
        raise _unavailable() from None
    return BrowserLoginStartResponse(url=url, state=state)


@router.post("/telegram/complete", response_model=UserResponse)
async def telegram_link_complete(
    body: TelegramLinkCompleteRequest,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
) -> UserResponse:
    """Telegram confirmed who it is: it becomes a way into this account.

    The order is the browser sign-in's (auth/router.py,
    browser_login_complete): the state taken once, the mark checked before
    comms is asked, comms asked with no database statement run yet.
    A state that is not THIS account's link is refused like an expired one.
    """
    try:
        started = await browser_login.take(body.state)
    except RedisError:
        raise _unavailable() from None
    if started is None or browser_login.link_user_id(started) != str(user.id):
        raise BadRequestError(
            "The link has expired. Start again.", code="login_expired"
        )
    if not browser_login.mark_matches(started, body.mark):
        logger.warning("telegram_link_foreign_return")
        raise BadRequestError(
            "This link was started in another browser.", code="login_foreign"
        )
    try:
        identity = await comms_telegram.complete(state=body.state, code=body.code)
    except comms_telegram.TelegramSignInRefusedError as exc:
        logger.info("telegram_link_refused", error_class=exc.error_class)
        if exc.expired:
            raise BadRequestError(
                "The link has expired. Start again.", code="login_expired"
            ) from None
        raise BadRequestError(
            "Telegram did not confirm the sign-in.", code="telegram_failed"
        ) from None
    linked = await account.link_telegram(
        session,
        user,
        telegram_id=identity.telegram_id,
        username=identity.username,
        first_name=identity.first_name,
    )
    await session.flush()
    return UserResponse.model_validate(linked)


@router.delete("/telegram", response_model=UserResponse)
async def telegram_unlink(
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
) -> UserResponse:
    """Telegram goes -- while the address and a password stay."""
    return UserResponse.model_validate(await account.unlink_telegram(session, user))
