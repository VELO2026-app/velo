# =============================================================================
# VELO Backend -- the ways into one account (BE-270)
# =============================================================================
#
# One account per person; Telegram and the address (with its password) are
# two ways into it. This module changes them for the signed-in person:
# set and change the password, remove the address, link and unlink
# Telegram. (Adding or changing the address is a code flow:
# email_login.verify_start / verify_complete.)
#
# THE LAST WAY IN IS NEVER REMOVED. A way in is:
#   - Telegram (users.telegram_id), or
#   - the address WITH a password -- an address alone signs nobody in
#     (the sign-in is address + password, BE-271; a password reset can give
#     one, but that is a way to get a way in, not one).
# So: the address may go only while Telegram stays; Telegram may go only
# while the address and a password stay. The refusal is 409
# last_sign_in_method.
#
# A COMPANY KEEPS ITS STUDENT'S ADDRESS (BE-316). A company -- a closed
# school -- admits a new person by its link only with a confirmed address
# (schools/service.py join_school_by_token), and the address stays while
# the person is a student of one: remove_email answers 409
# company_requires_email, after no_email and last_sign_in_method (whoever
# has no other way in cannot remove it even outside a company). Any
# closed school counts, active or not -- the person is its student while
# the row is there, not only while its curator is verified. Changing the
# address for another confirmed one is allowed (verify_complete never
# leaves it empty); leaving the school (schools/service.py leave_school)
# is the way out. A master of a closed school is not its student. The
# join reads the address under FOR SHARE on the users row, which this
# module's lock excludes in either strength -- so a removal and a join landing
# together cannot both pass (schools/service.py, LOCK ORDER).
#
# EVERY WRITE takes the users row first (users/service.py, ROW LOCK ON users;
# FOR UPDATE where telegram_id or email is written) and decides on the locked
# row, so two tabs removing the two ways at once cannot both pass the check;
# telegram_id and email are fields of the comms snapshot, so their writes
# emit it in the same transaction. argon2 runs BEFORE the lock, never under
# it.
# =============================================================================

from uuid import UUID, uuid4

import structlog
from sqlalchemy import exists, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.events import emit_user_upserted
from app.core.events.notify import emit_notification
from app.core.exceptions import (
    ConflictError,
    NotFoundError,
    TooManyRequestsError,
    VeloError,
)
from app.core.ratelimit import count_in_window
from app.core.redis import get_redis
from app.modules.auth.email_login import NOTIFY_PASSWORD_CHANGED
from app.modules.auth.password import verify_password
from app.modules.auth.service import delete_sessions_except
from app.modules.schools.models import School, SchoolMember, SchoolMemberKind
from app.modules.users.models import User
from app.modules.users.service import lock_user_row

logger = structlog.get_logger()

# BE-272: the letter of every Telegram linked to an account.
NOTIFY_TELEGRAM_LINKED = "account.telegram_linked"

# Tries of the current password per account (the change asks for it, and a
# stolen session must not make it a free oracle).
CHANGE_WINDOW_SECONDS = 15 * 60
CHANGE_LIMIT_PER_ACCOUNT = 10


def _last_way_in() -> ConflictError:
    return ConflictError(
        "This is the last way to sign in to the account.",
        code="last_sign_in_method",
    )


async def _locked(
    session: AsyncSession, user: User, *, for_key: bool = False,
) -> User:
    locked = await lock_user_row(session, user.id, for_key=for_key)
    if locked is None:  # deleted under a live session -- the auth read it
        raise NotFoundError("User not found", code="user_not_found")
    return locked


# ---------------------------------------------------------------------------
# Password
# ---------------------------------------------------------------------------


async def set_password(
    session: AsyncSession, user: User, *, password_hash: str
) -> None:
    """The first password, beside a confirmed address. The caller checked
    and hashed it (check_password, hash_password)."""
    locked = await _locked(session, user)
    if locked.email is None:
        raise ConflictError(
            "Add and confirm an address first.", code="email_required",
        )
    if locked.password_hash is not None:
        raise ConflictError(
            "The account has a password; change it instead.", code="password_set",
        )
    locked.password_hash = password_hash
    logger.info("password_set", user_id=str(locked.id))


async def check_current_password(user: User, current: str) -> None:
    """The change's proof: the current password, at most
    CHANGE_LIMIT_PER_ACCOUNT tries per window. One argon2 verify whether
    or not the account has a password.

    Raises:
        TooManyRequestsError: over the limit.
        ConflictError: no_password -- there is nothing to change.
        VeloError: 422 current_password_wrong.
    """
    count = await count_in_window(
        get_redis(), f"password_change:{user.id}", CHANGE_WINDOW_SECONDS,
    )
    if count > CHANGE_LIMIT_PER_ACCOUNT:
        raise TooManyRequestsError("Too many attempts. Try again later.")
    matches = await verify_password(current, user.password_hash)
    if user.password_hash is None:
        raise ConflictError(
            "The account has no password; set one instead.", code="no_password",
        )
    if not matches:
        raise VeloError(
            "The current password is not right.",
            code="current_password_wrong",
            status_code=422,
        )


async def change_password(
    session: AsyncSession,
    user: User,
    *,
    password_hash: str,
    current_token: str,
) -> int:
    """The new password; every OTHER session closed; the letter
    account.password_changed. The caller proved the current password
    (check_current_password) and checked and hashed the new one.

    The sessions are closed before the request's transaction commits: a
    commit failing afterwards leaves the old password and fewer sessions --
    the safe side.

    Returns:
        The number of sessions closed.
    """
    locked = await _locked(session, user)
    if locked.password_hash is None:
        raise ConflictError(
            "The account has no password; set one instead.", code="no_password",
        )
    locked.password_hash = password_hash
    await session.flush()
    await emit_notification(
        session,
        idempotency_key=f"password-changed:{locked.id}:{uuid4().hex}",
        type=NOTIFY_PASSWORD_CHANGED,
        target_type="user",
        target_value=str(locked.id),
    )
    closed = await delete_sessions_except(locked.id, current_token)
    logger.info("password_changed", user_id=str(locked.id), sessions=closed)
    return closed


# ---------------------------------------------------------------------------
# Address
# ---------------------------------------------------------------------------


async def _company_student(session: AsyncSession, user_id: UUID) -> bool:
    """Whether the person is a student of a closed school -- a company --
    of any activity (module header, BE-316)."""
    return bool(
        await session.scalar(
            select(
                exists().where(
                    SchoolMember.user_id == user_id,
                    SchoolMember.kind == SchoolMemberKind.STUDENT.value,
                    School.id == SchoolMember.school_id,
                    School.is_closed.is_(True),
                )
            )
        )
    )


async def remove_email(session: AsyncSession, user: User) -> User:
    """The address goes, and the password with it (they are one way in;
    ck_users_password_needs_email). Only while Telegram stays, and not
    while the person is a company's student (BE-316, module header).

    The memberships are read under the users row lock: a join into a
    company holds that row FOR SHARE until it commits, so this read sees
    its member row (schools/service.py, LOCK ORDER)."""
    locked = await _locked(session, user, for_key=True)
    if locked.email is None:
        raise NotFoundError("The account has no address.", code="no_email")
    if locked.telegram_id is None:
        raise _last_way_in()
    if await _company_student(session, locked.id):
        raise ConflictError(
            "A company you are a student of needs this address. "
            "Change it for another one, or leave the company first.",
            code="company_requires_email",
        )
    locked.email = None
    locked.email_verified_at = None
    locked.password_hash = None
    await session.flush()
    await emit_user_upserted(session, locked)
    logger.info("email_removed", user_id=str(locked.id))
    return locked


# ---------------------------------------------------------------------------
# Telegram
# ---------------------------------------------------------------------------


def telegram_label(username: str | None, first_name: str | None) -> str:
    """How a letter names a Telegram (BE-272): "Telegram @anna", or the
    name when there is no username; at most 200 characters (comms'
    link_label bound)."""
    if username:
        return f"Telegram @{username}"[:200]
    return f"Telegram {first_name or ''}".strip()[:200]


async def link_telegram(
    session: AsyncSession,
    user: User,
    *,
    telegram_id: int,
    username: str | None,
    first_name: str | None,
) -> User:
    """Telegram, proved by its sign-in (OIDC), becomes a way into this
    account. A Telegram that is already another account's is refused --
    telegram_taken, nothing said about that account (the person proved the
    Telegram, so its having an account is theirs to know; which one is not
    said)."""
    locked = await _locked(session, user, for_key=True)
    if locked.telegram_id is not None:
        raise ConflictError(
            "The account already has a Telegram.", code="telegram_set",
        )
    # The unique index on users.telegram_id is the one check: it is the
    # only one a concurrent sign-in by that Telegram cannot slip past.
    try:
        async with session.begin_nested():
            locked.telegram_id = telegram_id
            if username is not None:
                # Merged as the sign-in merges it (auth/service.py
                # upsert_user_on_login): the key, never the whole blob.
                locked.credentials = {
                    **(locked.credentials or {}),
                    "telegram_username": username,
                }
    except IntegrityError as exc:
        if "telegram_id" in str(exc.orig):
            raise _telegram_taken() from None
        raise
    await emit_user_upserted(session, locked)
    # BE-272: the address's owner sees every Telegram linked to the
    # account -- a stolen session that linked a stranger's Telegram shows.
    label = telegram_label(username, first_name)
    await emit_notification(
        session,
        idempotency_key=f"telegram-linked:{locked.id}:{uuid4().hex}",
        type=NOTIFY_TELEGRAM_LINKED,
        target_type="user",
        target_value=str(locked.id),
        action_data={"telegram_label": label},
    )
    logger.info("telegram_linked", user_id=str(locked.id))
    return locked


def _telegram_taken() -> ConflictError:
    return ConflictError(
        "This Telegram already signs in to another account.",
        code="telegram_taken",
    )


async def unlink_telegram(session: AsyncSession, user: User) -> User:
    """Telegram goes -- only while the address and a password stay."""
    locked = await _locked(session, user, for_key=True)
    if locked.telegram_id is None:
        raise NotFoundError("The account has no Telegram.", code="no_telegram")
    if locked.email is None or locked.password_hash is None:
        raise _last_way_in()
    locked.telegram_id = None
    await session.flush()
    await emit_user_upserted(session, locked)
    logger.info("telegram_unlinked", user_id=str(locked.id))
    return locked
