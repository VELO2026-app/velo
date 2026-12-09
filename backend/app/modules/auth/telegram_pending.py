# =============================================================================
# VELO Backend -- a Telegram the instance does not know (BE-272)
# =============================================================================
#
# WHY. Both Telegram doors -- the Mini App (POST /auth/telegram) and the
# browser sign-in (POST /auth/telegram/browser/complete) -- create an account
# for a Telegram they have not seen (upsert_user_on_login). A person who
# signed up by email (BE-271), or unlinked Telegram (BE-270), would get a
# second, empty account from the Mini App, and velo has no merge.
#
# WHAT. With the instance option `login_email` ON, a door that meets an
# unknown Telegram creates nothing: it HOLDS the Telegram it proved (the
# initData signature, or comms' sign-in by the OIDC id_token) in Redis
# under a token of velo's own (telegram_pending:{token},
# PENDING_TTL_SECONDS) and answers
# 409 telegram_unknown with that token (unknown_refusal). The person then
# chooses (pending_router.py):
#   - "I am new"            -> POST .../pending/new: the account is created
#                              from the HELD Telegram, as the door would
#                              have; a session as after that door;
#   - "I have an account"   -> POST .../pending/link/start (an address) and
#                              /link/complete (comms' `link` code): the
#                              held Telegram is written into the account of
#                              that address (account.link_telegram -- the
#                              same write as linking from the profile, with
#                              its letter), and a session as after the door.
# The client never names a telegram_id: every step reads it from the held
# record. A record is spent ONCE (GETDEL) by whichever step finishes.
#
# With the option OFF the doors behave as before: an unknown Telegram gets
# an account at once. Instances without email change in nothing.
# =============================================================================

import hashlib
import json
import secrets
from datetime import UTC, datetime, timedelta
from typing import Any

import structlog
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.exceptions import VeloError
from app.core.redis import get_redis
from app.modules.users.models import User

logger = structlog.get_logger()

PENDING_PREFIX = "telegram_pending:"
# comms' code lives 10 minutes; the held Telegram lives as long, so the
# link that started from it can finish.
PENDING_TTL_SECONDS = 10 * 60

DOOR_MINI_APP = "mini_app"
DOOR_BROWSER = "browser"


def expired() -> VeloError:
    return VeloError(
        "The sign-in has expired. Start again.", code="login_expired",
        status_code=410,
    )


def link_key(telegram_id: int) -> str:
    """comms' `link_key` for a Telegram: a stable, opaque bucket of comms'
    limit (5 addresses a day per key). Not a secret -- comms is ours, and
    the key is only where comms counts (owner, BE-272 gate)."""
    return hashlib.sha256(f"telegram:{telegram_id}".encode()).hexdigest()


def instance_language(code: str | None) -> str | None:
    """The language a Telegram brings, if the instance has it ON; None
    otherwise -- comms then writes in its default (form v4.4)."""
    if not code:
        return None
    wanted = code[:2].lower()
    return wanted if settings.language_of(code) == wanted else None


async def is_known(session: AsyncSession, telegram_id: int) -> bool:
    return (
        await session.execute(select(User.id).where(User.telegram_id == telegram_id))
    ).first() is not None


async def hold_unknown(
    session: AsyncSession,
    *,
    telegram_user: dict[str, Any],
    door: str,
    bot_access_granted: bool = False,
    has_signature: bool | None = None,
) -> None:
    """The door's check, before it creates anything. Returns when the door
    goes on as before (the option off, or a Telegram the instance knows);
    otherwise holds the Telegram and raises 409 telegram_unknown.

    `telegram_user` is the dict the door would give upsert_user_on_login;
    `has_signature` is BE-201's mark of a Mini App sign-in, recorded when
    the account is made or found.
    """
    if not settings.option_login_email:
        return
    if await is_known(session, int(telegram_user["id"])):
        return
    token = secrets.token_urlsafe(32)
    expires_at = datetime.now(UTC) + timedelta(seconds=PENDING_TTL_SECONDS)
    await get_redis().set(
        f"{PENDING_PREFIX}{token}",
        json.dumps(
            {
                "telegram_user": telegram_user,
                "door": door,
                "bot_access_granted": bot_access_granted,
                "has_signature": has_signature,
            }
        ),
        ex=PENDING_TTL_SECONDS,
    )
    logger.info("telegram_unknown_held", door=door)
    raise VeloError(
        "This Telegram has no account here yet.",
        code="telegram_unknown",
        status_code=409,
        extra={
            "pending": token,
            "expires_at": expires_at.isoformat(),
            "telegram": {
                "first_name": telegram_user.get("first_name"),
                "username": telegram_user.get("username"),
            },
        },
    )


async def peek(token: str) -> dict[str, Any]:
    """The held Telegram, NOT spent (the link's start reads it)."""
    raw = await get_redis().get(f"{PENDING_PREFIX}{token}")
    if raw is None:
        raise expired()
    return json.loads(raw)


async def take(token: str) -> dict[str, Any]:
    """The held Telegram, spent (GETDEL): the step that finishes with it."""
    raw = await get_redis().getdel(f"{PENDING_PREFIX}{token}")
    if raw is None:
        raise expired()
    return json.loads(raw)


async def extend(token: str) -> None:
    """Keep the held Telegram as long as a link's code started from it
    lives: the code may be typed near the end of the hold."""
    await get_redis().expire(f"{PENDING_PREFIX}{token}", PENDING_TTL_SECONDS)
