# =============================================================================
# VELO Backend -- the choice after a Telegram the instance does not know
# (BE-272)
# =============================================================================
# The doors answer 409 telegram_unknown with a `pending` token
# (telegram_pending.py); these three routes finish the sign-in from it. Closed
# while the instance option `login_email` is off (404): the doors then never
# hold a Telegram.
#
# Both finishing routes answer as the browser door does (BrowserLoginResponse:
# the user, the session, whether this sign-in gave the bot the right to
# write); for a Mini App sign-in bot_access_granted is false. The session's
# method is the door's.
#
# Refusals: 410 login_expired (the held Telegram or the code's flow is gone),
# 403 account_deactivated, 409 telegram_set (the address's account has
# another Telegram), 409 telegram_taken (this Telegram got an account
# meanwhile), and the code's own (email_router.py): 422 address_invalid,
# 422 code_wrong (+ attempts_left), 410 code_exhausted, 429, 502.
# =============================================================================

import structlog
from fastapi import APIRouter, Depends, Request
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db_session
from app.core.exceptions import ForbiddenError
from app.core.options import require_option
from app.modules.auth import account, email_login, signature_stats, telegram_pending
from app.modules.auth.schemas import (
    BrowserLoginResponse,
    EmailCodeRequest,
    EmailStartResponse,
    TelegramPendingLinkStartRequest,
    TelegramPendingRequest,
)
from app.modules.auth.service import (
    SESSION_METHOD_TELEGRAM_BROWSER,
    SESSION_METHOD_TELEGRAM_MINI_APP,
    create_session,
    upsert_user_on_login,
)
from app.modules.users.models import User
from app.modules.users.service import lock_user_row

logger = structlog.get_logger()

router = APIRouter(
    prefix="/api/v1/auth/telegram/pending",
    tags=["auth"],
    dependencies=[Depends(require_option("login_email"))],
)

_METHOD = {
    telegram_pending.DOOR_MINI_APP: SESSION_METHOD_TELEGRAM_MINI_APP,
    telegram_pending.DOOR_BROWSER: SESSION_METHOD_TELEGRAM_BROWSER,
}


def _deactivated() -> ForbiddenError:
    return ForbiddenError("Account is deactivated", code="account_deactivated")


async def _signed_in(
    session: AsyncSession, request: Request, user: User, held: dict
) -> BrowserLoginResponse:
    """A session as after the door the Telegram came through."""
    await session.flush()
    if held["door"] == telegram_pending.DOOR_MINI_APP:
        await signature_stats.record(session, user.id, bool(held["has_signature"]))
    token = await create_session(
        user,
        method=_METHOD[held["door"]],
        user_agent=request.headers.get("User-Agent"),
    )
    return BrowserLoginResponse(
        user=user,  # type: ignore[arg-type]  # from_attributes handles ORM
        session_token=token,
        bot_access_granted=bool(held["bot_access_granted"]),
    )


@router.post("/new", response_model=BrowserLoginResponse)
async def pending_new(
    body: TelegramPendingRequest,
    request: Request,
    session: AsyncSession = Depends(get_db_session),
) -> BrowserLoginResponse:
    """"I am new": the account from the held Telegram, as the door would
    have made it. A second tab that chose the same meanwhile made it
    already -- the upsert finds it, and this is a sign-in into it."""
    held = await telegram_pending.take(body.pending)
    user = await upsert_user_on_login(held["telegram_user"], session)
    if not user.is_active:
        raise _deactivated()
    logger.info("telegram_pending_new", user_id=str(user.id), door=held["door"])
    return await _signed_in(session, request, user, held)


@router.post("/link/start", response_model=EmailStartResponse, status_code=202)
async def pending_link_start(
    body: TelegramPendingLinkStartRequest,
    session: AsyncSession = Depends(get_db_session),
) -> EmailStartResponse:
    """"I have an account by email": comms' `link` code to the address.
    The same 202 for any address (email_login.link_start)."""
    held = await telegram_pending.peek(body.pending)
    address = email_login.check_address(body.address)
    await email_login.limit_start(address)
    tg = held["telegram_user"]
    started = await email_login.link_start(
        session,
        address=address,
        pending=body.pending,
        link_label=account.telegram_label(tg.get("username"), tg.get("first_name")),
        link_key=telegram_pending.link_key(int(tg["id"])),
        language=telegram_pending.instance_language(tg.get("language_code")),
    )
    await telegram_pending.extend(body.pending)
    return EmailStartResponse(attempt=started.token, expires_at=started.expires_at)


@router.post("/link/complete", response_model=BrowserLoginResponse)
async def pending_link_complete(
    body: EmailCodeRequest,
    request: Request,
    session: AsyncSession = Depends(get_db_session),
) -> BrowserLoginResponse:
    """The code proved the mailbox: the held Telegram is written into the
    account of the address, and the person is in it.

    The held Telegram is spent only once the link is written; an account
    that went inactive meanwhile gets nothing (403), one that has another
    Telegram gets telegram_set, a Telegram that got an account meanwhile
    telegram_taken -- nothing is written in any of them, and the held
    Telegram stays for "I am new"."""
    subject, pending = await email_login.link_complete(
        token=body.attempt, code=body.code,
    )
    # Read, not spent: a refusal below (telegram_set, taken, inactive)
    # leaves the held Telegram for "I am new". It is spent at the end.
    held = await telegram_pending.peek(pending)
    owner_id = (
        await session.execute(select(User.id).where(User.email == subject))
    ).scalar_one_or_none()
    # In the strength link_telegram needs: it writes telegram_id under this
    # lock (users/service.py, THE KEY COLUMNS).
    owner = (
        await lock_user_row(session, owner_id, for_key=True) if owner_id else None
    )
    if owner is None:
        # The address left its account while the code travelled.
        raise telegram_pending.expired()
    if not owner.is_active:
        raise _deactivated()
    tg = held["telegram_user"]
    linked = await account.link_telegram(
        session,
        owner,
        telegram_id=int(tg["id"]),
        username=tg.get("username"),
        first_name=tg.get("first_name"),
    )
    # Spent now, once: if "I am new" spent it meanwhile, this link is
    # undone with the request's transaction (get_db_session rolls back on
    # the raise) -- one Telegram, one outcome.
    await telegram_pending.take(pending)
    logger.info("telegram_pending_linked", user_id=str(linked.id), door=held["door"])
    return await _signed_in(session, request, linked, held)
