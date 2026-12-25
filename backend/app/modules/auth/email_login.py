# =============================================================================
# VELO Backend -- sign-up, sign-in and password reset by email (BE-271)
# =============================================================================
#
# THE CODE IS comms' (form v4.4): velo asks comms to send a code to an
# address (POST /api/v1/login/email/start) and to check it (/complete);
# comms answers who proved the mailbox -- the `subject`, the address
# lower-cased. velo writes that subject to users.email (User.email).
#
# THE CLIENT NEVER SEES comms' ATTEMPT. start keeps a FLOW in Redis under a
# token of velo's own (email_flow:{token}) and hands out that token; the
# flow knows comms' attempt, or knows it is a DECOY. A decoy is what start
# makes instead of asking comms when the truth must not show:
#   - sign-up of an address that already has an account: no code is sent;
#     the account's owner gets the letter account.exists instead;
#   - reset of an address without an (active) account: nothing is sent.
# The answer to start is the same either way (202 {attempt, expires_at}),
# and complete on a decoy answers like a wrong code -- tries counted down
# to code_exhausted, comms' numbers (CODE_TTL_SECONDS, CODE_ATTEMPTS).
#
# velo's OWN LIMITS on start, per address and per source, are STRICTER than
# comms' (5 starts/h per address, 20/h per source), so the refusal a person
# meets is velo's 429 -- the same for a real flow and a decoy -- before
# comms' limit could tell them apart. One counter for sign-up and reset, as
# comms keeps one for all purposes.
#
# KNOWN CEILING (address enumeration through start):
#   1. mechanics: a real start makes an HTTP call to comms, a decoy makes
#      none -- the decoy answers faster; and comms keeps ONE counter per
#      address for every purpose (verify, reset, link, sign_in), which velo
#      cannot see, so comms' 429 on a real flow can still come where a
#      decoy would answer 202;
#   2. status: acknowledged by design;
#   3. task: none -- the owner accepted the residue at the BE-270/271/275
#      gate (2026-11-29, answer B), the shape is the decoy itself;
#   4. trigger: an observed enumeration -- many starts over many addresses
#      from few sources reaching velo's per-source limit, or comms
#      publishing its counters to the product;
#   5. fix: make the decoy wait the time a comms call takes (a delay drawn
#      from the measured latency), and mirror comms' counter once comms
#      exposes it;
#   6. rejected: calling comms for the decoy too -- it would mail a code to
#      a mailbox that must get none (an existing account's owner would get
#      a sign-up code; a stranger, a reset code).
#
# SIGN-IN BY PASSWORD answers an unknown address, an account without a
# password and a wrong password with the same 401, at the same cost: every
# branch runs one argon2 verify (password.verify_password checks a dummy
# hash when there is none). The failed-sign-in audit is written AFTER the
# response, by a background task in a session of its own
# (core/background.py says why both halves matter).
# =============================================================================

import json
import secrets
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID

import structlog
from fastapi import BackgroundTasks
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.audit import record_audit
from app.core.comms import CommsLoginRefusalError, comms_login_request
from app.core.config import settings
from app.core.database import get_session_factory
from app.core.events import emit_user_upserted
from app.core.events.notify import emit_notification
from app.core.exceptions import (
    ConflictError,
    ForbiddenError,
    TooManyRequestsError,
    UnauthorizedError,
    VeloError,
)
from app.core.middleware import client_ip
from app.core.ratelimit import count_in_window, over_source_limit
from app.core.redis import get_redis
from app.modules.auth.password import normalize_address, verify_password
from app.modules.auth.service import delete_sessions_except
from app.modules.users.models import User
from app.modules.users.service import lock_user_row

logger = structlog.get_logger()

START_PATH = "/api/v1/login/email/start"
COMPLETE_PATH = "/api/v1/login/email/complete"

# comms' numbers (form v4.4): a code lives 10 minutes and takes 5 tries.
# A decoy keeps the same, or it would show itself.
CODE_TTL_SECONDS = 10 * 60
CODE_ATTEMPTS = 5

# velo's limits on start (module header): stricter than comms' 5/h per
# address and 20/h per source.
START_WINDOW_SECONDS = 60 * 60
START_LIMIT_PER_ADDRESS = 4
START_LIMIT_PER_SOURCE = 15

# The sign-in by password: tries per address and per source.
LOGIN_WINDOW_SECONDS = 15 * 60
LOGIN_LIMIT_PER_ADDRESS = 10
LOGIN_LIMIT_PER_SOURCE = 100

# The end of a reset (admit_reset): tries per flow and per source, the
# numbers of the sign-in. The tries of a CODE are counted apart
# (CODE_ATTEMPTS) and only once a code was checked: requests sent at once
# all find the flow alive, and each would pay an argon2.
RESET_WINDOW_SECONDS = 15 * 60
RESET_LIMIT_PER_FLOW = 10
RESET_LIMIT_PER_SOURCE = 100

ADDRESS_MAX_CHARS = 254

FLOW_PREFIX = "email_flow:"
_TRIES_PREFIX = "email_flow_tries:"

KIND_REGISTER = "register"
KIND_RESET = "reset"

NOTIFY_ACCOUNT_EXISTS = "account.exists"
NOTIFY_PASSWORD_CHANGED = "account.password_changed"

_FAILED_SIGN_IN = "user.login_failed"


# ---------------------------------------------------------------------------
# Refusals
# ---------------------------------------------------------------------------


def _expired() -> VeloError:
    return VeloError(
        "The code has expired. Start again.", code="login_expired",
        status_code=410,
    )


def _exhausted() -> VeloError:
    return VeloError(
        "Too many wrong codes. Start again.", code="code_exhausted",
        status_code=410,
    )


def _wrong(attempts_left: int | None) -> VeloError:
    return VeloError(
        "The code is not right.", code="code_wrong", status_code=422,
        extra={"attempts_left": attempts_left},
    )


def _too_many(retry_after: str | None = None) -> TooManyRequestsError:
    exc = TooManyRequestsError("Too many attempts. Try again later.")
    if retry_after:
        exc.headers = {"Retry-After": retry_after}
    return exc


def _address_invalid() -> VeloError:
    return VeloError(
        "This is not an email address.", code="address_invalid",
        status_code=422,
    )


def check_address(address: str) -> str:
    """The address as velo looks it up (normalize_address), if it has the
    shape comms' email channel takes: one line, no space inside, an `@`
    with something on both sides, at most ADDRESS_MAX_CHARS. Checked BEFORE
    any branch, so a malformed address is refused alike whether or not it
    would have met an account."""
    value = normalize_address(address)
    local, at, domain = value.rpartition("@")
    if (
        not at
        or not local
        or not domain
        or len(value) > ADDRESS_MAX_CHARS
        or any(ch.isspace() for ch in value)
        or any(sep in value for sep in (",", ";"))
    ):
        raise _address_invalid()
    return value


# ---------------------------------------------------------------------------
# Limits
# ---------------------------------------------------------------------------


async def _limit(
    bucket: str, address: str, *, per_address: int, per_source: int, window: int
) -> None:
    over, _ = await over_source_limit(
        f"{bucket}_src", client_ip(), limit=per_source, window_seconds=window,
    )
    count = await count_in_window(get_redis(), f"{bucket}_addr:{address}", window)
    if over or count > per_address:
        raise _too_many()


async def limit_start(address: str) -> None:
    await _limit(
        "email_start", address,
        per_address=START_LIMIT_PER_ADDRESS,
        per_source=START_LIMIT_PER_SOURCE,
        window=START_WINDOW_SECONDS,
    )


async def limit_login(address: str) -> None:
    await _limit(
        "email_login", address,
        per_address=LOGIN_LIMIT_PER_ADDRESS,
        per_source=LOGIN_LIMIT_PER_SOURCE,
        window=LOGIN_WINDOW_SECONDS,
    )


# ---------------------------------------------------------------------------
# Flows
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class Started:
    token: str
    expires_at: datetime


async def _save_flow(flow: dict[str, Any], expires_at: datetime) -> Started:
    token = secrets.token_urlsafe(32)
    ttl = max(1, int((expires_at - datetime.now(UTC)).total_seconds()))
    await get_redis().set(f"{FLOW_PREFIX}{token}", json.dumps(flow), ex=ttl)
    return Started(token=token, expires_at=expires_at)


async def _decoy(kind: str) -> Started:
    expires_at = datetime.now(UTC) + timedelta(seconds=CODE_TTL_SECONDS)
    return await _save_flow({"kind": kind, "decoy": True}, expires_at)


async def _load_flow(token: str, kind: str) -> dict[str, Any]:
    raw = await get_redis().get(f"{FLOW_PREFIX}{token}")
    if raw is None:
        raise _expired()
    flow = json.loads(raw)
    if flow.get("kind") != kind:
        raise _expired()
    return flow


async def _drop_flow(token: str) -> None:
    await get_redis().delete(f"{FLOW_PREFIX}{token}", f"{_TRIES_PREFIX}{token}")


async def _decoy_try(token: str) -> None:
    """A code typed into a decoy: wrong, the tries counted down as comms
    counts them (the last one exhausts the flow). Always raises."""
    tries = await count_in_window(
        get_redis(), f"{_TRIES_PREFIX}{token}", CODE_TTL_SECONDS,
    )
    left = CODE_ATTEMPTS - tries
    if left <= 0:
        await _drop_flow(token)
        raise _exhausted()
    raise _wrong(left)


async def _comms_start(
    purpose: str,
    address: str,
    language: str | None,
    extra: dict[str, Any] | None = None,
) -> tuple[str, datetime]:
    body: dict[str, Any] = {
        "purpose": purpose,
        "address": address,
        "client_ip": client_ip(),
        **(extra or {}),
    }
    if language is not None:
        body["language"] = language
    try:
        answer = await comms_login_request(START_PATH, body)
    except CommsLoginRefusalError as exc:
        if exc.error_class == "validation":
            raise _address_invalid() from None
        if exc.error_class == "rate_limited":
            raise _too_many(exc.retry_after) from None
        logger.error("comms_login_start_refused", error_class=exc.error_class)
        raise VeloError(
            "Notification service is unavailable", code="service_unavailable",
            status_code=502,
        ) from None
    return answer["attempt"], datetime.fromisoformat(answer["expires_at"])


async def _comms_complete(token: str, attempt: str, code: str) -> dict[str, Any]:
    """comms' answer to a code, or velo's refusal for it. A refusal that
    ends the flow (expired, exhausted, replayed, unknown) drops it."""
    try:
        return await comms_login_request(
            COMPLETE_PATH, {"attempt": attempt, "code": code},
        )
    except CommsLoginRefusalError as exc:
        if exc.error_class == "code_wrong":
            raise _wrong(exc.attempts_left) from None
        if exc.error_class == "rate_limited":
            raise _too_many(exc.retry_after) from None
        await _drop_flow(token)
        if exc.error_class == "code_exhausted":
            raise _exhausted() from None
        # login_expired, login_unknown, login_replayed, validation: the
        # flow is over -- start again.
        raise _expired() from None


def _proved(answer: dict[str, Any], flow: dict[str, Any], purpose: str) -> datetime:
    """comms' answer for the flow: its subject must be the address velo
    looked up (password.normalize_address). A different one means velo's
    normalization and comms' have parted -- refused loudly, never written."""
    if answer.get("purpose") != purpose or answer.get("subject") != flow["address"]:
        logger.error(
            "comms_login_subject_mismatch",
            purpose_matches=answer.get("purpose") == purpose,
        )
        raise VeloError(
            "Notification service is unavailable", code="service_unavailable",
            status_code=502,
        )
    return datetime.fromisoformat(answer["verified_at"])


async def _account_of(session: AsyncSession, address: str) -> User | None:
    return (
        await session.execute(select(User).where(User.email == address))
    ).scalar_one_or_none()


# ---------------------------------------------------------------------------
# Sign-up
# ---------------------------------------------------------------------------


async def register_start(
    session: AsyncSession,
    *,
    address: str,
    password_hash: str,
    first_name: str,
    language: str,
    timezone: str,
) -> Started:
    """Begin a sign-up. The caller has checked the password and the
    address (check_password, check_address) and counted the start
    (limit_start). The password is already a hash: both branches pay the
    same argon2 before this point."""
    owner = await _account_of(session, address)
    if owner is not None:
        started = await _decoy(KIND_REGISTER)
        await emit_notification(
            session,
            idempotency_key=f"account-exists:{owner.id}:{started.token}",
            type=NOTIFY_ACCOUNT_EXISTS,
            target_type="user",
            target_value=str(owner.id),
        )
        logger.info("email_register_decoy")
        return started

    attempt, expires_at = await _comms_start("verify", address, language)
    return await _save_flow(
        {
            "kind": KIND_REGISTER,
            "decoy": False,
            "attempt": attempt,
            "address": address,
            "password_hash": password_hash,
            "first_name": first_name,
            "language": language,
            "timezone": timezone,
        },
        expires_at,
    )


async def register_complete(
    session: AsyncSession, *, token: str, code: str
) -> User:
    """Finish a sign-up: the code proved the mailbox -> the account,
    without telegram_id, and its first snapshot to comms."""
    flow = await _load_flow(token, KIND_REGISTER)
    if flow["decoy"]:
        await _decoy_try(token)
    answer = await _comms_complete(token, flow["attempt"], code)
    verified_at = _proved(answer, flow, "verify")
    await _drop_flow(token)

    user = User(
        telegram_id=None,
        first_name=flow["first_name"],
        language=flow["language"],
        timezone=flow["timezone"],
        email=answer["subject"],
        email_verified_at=verified_at,
        password_hash=flow["password_hash"],
    )
    try:
        async with session.begin_nested():
            session.add(user)
    except IntegrityError as exc:
        # Taken between start and complete (another sign-up, a link). The
        # mailbox was proved, so saying so tells its owner nothing new.
        if "uq_users_email" in str(exc.orig):
            raise ConflictError(
                "This address already has an account.", code="email_taken",
            ) from None
        raise
    await emit_user_upserted(session, user)
    logger.info("email_register_completed", user_id=str(user.id))
    return user


# ---------------------------------------------------------------------------
# Sign-in by password
# ---------------------------------------------------------------------------


async def _audit_failed_sign_in(user_id: UUID, reason: str) -> None:
    """The failed sign-in in audit_log, in a session of its own: the
    request's is rolled back with the refusal (par0 §8). Runs after the
    response (core/background.py). A failure here is logged, never raised:
    the response is already gone."""
    async with get_session_factory()() as session:
        try:
            await record_audit(
                session=session,
                event=_FAILED_SIGN_IN,
                actor_id=user_id,
                actor_type="user",
                target_type="user",
                target_id=user_id,
                data={"reason": reason, "method": "password"},
            )
            await session.commit()
        except Exception:
            await session.rollback()
            logger.error("audit_failed_sign_in_write_failed", reason=reason)


async def sign_in(
    session: AsyncSession,
    background_tasks: BackgroundTasks,
    *,
    address: str,
    password: str,
) -> User:
    """Address + password -> the account (module header, SIGN-IN BY
    PASSWORD). The caller counted the try (limit_login).

    Raises:
        UnauthorizedError: invalid_credentials -- no account, no password,
            a wrong password: one answer.
        ForbiddenError: account_deactivated -- only after the right
            password, the answer the Telegram sign-in gives.
    """
    user = await _account_of(session, address)
    matches = await verify_password(
        password, user.password_hash if user is not None else None,
    )
    if user is None or not matches:
        if user is not None:
            reason = "no_password" if user.password_hash is None else "wrong_password"
            background_tasks.add_task(_audit_failed_sign_in, user.id, reason)
        raise UnauthorizedError(
            "Wrong address or password.", code="invalid_credentials",
        )
    if not user.is_active:
        background_tasks.add_task(
            _audit_failed_sign_in, user.id, "account_deactivated",
        )
        raise ForbiddenError("Account is deactivated", code="account_deactivated")
    return user


# ---------------------------------------------------------------------------
# Password reset
# ---------------------------------------------------------------------------


async def reset_start(session: AsyncSession, *, address: str) -> Started:
    """Begin a reset. The caller checked the address and counted the start.
    The code goes to an ACTIVE account's address, in the account's
    language; any other address gets a decoy and no letter."""
    owner = await _account_of(session, address)
    if owner is None or not owner.is_active:
        logger.info("email_reset_decoy")
        return await _decoy(KIND_RESET)
    attempt, expires_at = await _comms_start(
        "reset", address, settings.language_of(owner.language),
    )
    return await _save_flow(
        {
            "kind": KIND_RESET,
            "decoy": False,
            "attempt": attempt,
            "address": address,
            "user_id": str(owner.id),
        },
        expires_at,
    )


async def admit_reset(token: str) -> None:
    """Whether the end of a reset is worth an argon2 (BE-427): called before
    the new password is hashed. Every refusal here is a read or a count in
    Redis.

    The source first, then the flow, then the tries of that flow -- counted
    only for a flow that exists: a token somebody made up leaves no key
    behind. A decoy passes as a real flow does, and pays the same argon2 after
    this: the two must not be told apart by their time.

    Raises:
        TooManyRequestsError: over the source's or the flow's limit.
        VeloError: 410 login_expired -- no such flow, or not a reset.
    """
    over, _ = await over_source_limit(
        "email_reset_src", client_ip(),
        limit=RESET_LIMIT_PER_SOURCE, window_seconds=RESET_WINDOW_SECONDS,
    )
    if over:
        raise _too_many()
    await _load_flow(token, KIND_RESET)
    count = await count_in_window(
        get_redis(), f"email_reset_flow:{token}", RESET_WINDOW_SECONDS,
    )
    if count > RESET_LIMIT_PER_FLOW:
        raise _too_many()


async def reset_complete(
    session: AsyncSession, *, token: str, code: str, password_hash: str
) -> UUID:
    """Finish a reset: the new password, every session closed, the letter
    account.password_changed. No new session: the person signs in. The
    caller admitted the request (admit_reset), checked the password and
    hashed it before this point (the row lock below is not held across
    argon2). The flow is read again: it may have ended while argon2 ran.

    The sessions are closed before the request's transaction commits: a
    commit that fails afterwards leaves the old password and no sessions --
    the safe side.

    Returns:
        The account's id.
    """
    flow = await _load_flow(token, KIND_RESET)
    if flow["decoy"]:
        await _decoy_try(token)
    answer = await _comms_complete(token, flow["attempt"], code)
    _proved(answer, flow, "reset")
    await _drop_flow(token)

    user = await lock_user_row(session, UUID(flow["user_id"]))
    if user is None or user.email != answer["subject"] or not user.is_active:
        # The account went, changed its address or was switched off while
        # the code was on its way: the reset proved a mailbox that is no
        # longer this account's way in.
        raise _expired()
    user.password_hash = password_hash
    await session.flush()
    await emit_notification(
        session,
        idempotency_key=f"password-changed:{user.id}:{token}",
        type=NOTIFY_PASSWORD_CHANGED,
        target_type="user",
        target_value=str(user.id),
    )
    closed = await delete_sessions_except(user.id, None)
    logger.info("email_reset_completed", user_id=str(user.id), sessions=closed)
    return user.id


# ---------------------------------------------------------------------------
# An address for a signed-in account (BE-270): add one, or change it
# ---------------------------------------------------------------------------
#
# No decoy here: the person is signed in, and the code goes to the mailbox
# they typed. An address another account holds is refused AFTER the code
# (email_taken): the mailbox is proved by then, so saying so tells its owner
# nothing new, and nothing about the other account is said.
#
# A CHANGE of the address writes the new one in place of the old; the
# password stays (it belongs to the account, and there is an address
# beside it). The OLD address then gets the letter account.email_changed
# (BE-276; comms v4.4 address_target): a stolen session that moved the
# account to another mailbox shows to the mailbox it left. The letter
# carries the new address alone -- comms keeps a letter's action_data for
# 90 days, so nothing it does not show (the template masks it:
# {new_address:mask_email}). A first address, or the same one confirmed
# again, leaves no mailbox behind: no letter.

KIND_VERIFY = "verify"

NOTIFY_EMAIL_CHANGED = "account.email_changed"


async def verify_start(user: User, *, address: str) -> Started:
    """Send a code to `address` for the signed-in `user`. The caller
    checked the address (check_address) and counted the start
    (limit_start)."""
    attempt, expires_at = await _comms_start(
        "verify", address, settings.language_of(user.language),
    )
    return await _save_flow(
        {
            "kind": KIND_VERIFY,
            "decoy": False,
            "attempt": attempt,
            "address": address,
            "user_id": str(user.id),
        },
        expires_at,
    )


async def verify_complete(
    session: AsyncSession, user: User, *, token: str, code: str
) -> User:
    """The code proved the mailbox: the address becomes the account's, under
    the users row lock (users/service.py, ROW LOCK ON users), and the
    snapshot goes to comms in the same transaction.

    A flow started by another account is unknown to this one (login_expired):
    a token is not a capability to hand an address to someone else.
    """
    flow = await _load_flow(token, KIND_VERIFY)
    if flow["user_id"] != str(user.id):
        raise _expired()
    answer = await _comms_complete(token, flow["attempt"], code)
    verified_at = _proved(answer, flow, "verify")
    await _drop_flow(token)

    locked = await lock_user_row(session, user.id, for_key=True)
    if locked is None:
        raise _expired()
    previous = locked.email
    try:
        async with session.begin_nested():
            locked.email = answer["subject"]
            locked.email_verified_at = verified_at
    except IntegrityError as exc:
        if "uq_users_email" in str(exc.orig):
            raise ConflictError(
                "This address already has an account.", code="email_taken",
            ) from None
        raise
    await emit_user_upserted(session, locked)
    if previous is not None and previous != locked.email:
        await emit_notification(
            session,
            idempotency_key=f"email-changed:{locked.id}:{secrets.token_hex(16)}",
            type=NOTIFY_EMAIL_CHANGED,
            target_type="address",
            target_value=previous,
            action_data={"new_address": locked.email},
            language=settings.language_of(locked.language),
        )
    logger.info("email_verified", user_id=str(locked.id))
    return locked


# ---------------------------------------------------------------------------
# An address that proves a held Telegram's account (BE-272)
# ---------------------------------------------------------------------------
#
# A Telegram the instance does not know is held under a token
# (auth/telegram_pending.py); "I have an account by email" sends comms'
# `link` code to the address. The code goes only to an ACTIVE account's
# address; any other address gets a decoy -- the same 202, wrong codes down
# to exhausted (module header). An account that already has ANOTHER
# Telegram gets a real code: that it is taken is said only after the code
# (telegram_pending.link_complete).

KIND_LINK = "link"


async def link_start(
    session: AsyncSession,
    *,
    address: str,
    pending: str,
    link_label: str,
    link_key: str,
    language: str | None,
) -> Started:
    """Begin proving that the held Telegram (`pending`) is the account of
    `address`. The caller checked the address and counted the start."""
    owner = await _account_of(session, address)
    if owner is None or not owner.is_active:
        logger.info("email_link_decoy")
        return await _decoy(KIND_LINK)
    attempt, expires_at = await _comms_start(
        "link",
        address,
        language,
        {"link_label": link_label, "link_key": link_key},
    )
    return await _save_flow(
        {
            "kind": KIND_LINK,
            "decoy": False,
            "attempt": attempt,
            "address": address,
            "pending": pending,
        },
        expires_at,
    )


async def link_complete(*, token: str, code: str) -> tuple[str, str]:
    """The code proved the mailbox: (the subject, the held Telegram's
    token). Writes nothing -- telegram_pending.link_complete does."""
    flow = await _load_flow(token, KIND_LINK)
    if flow["decoy"]:
        await _decoy_try(token)
    answer = await _comms_complete(token, flow["attempt"], code)
    _proved(answer, flow, "link")
    await _drop_flow(token)
    return answer["subject"], flow["pending"]
