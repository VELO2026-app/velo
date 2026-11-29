# =============================================================================
# VELO Backend -- passwords and the address as velo looks it up (BE-271)
# =============================================================================
#
# THE STORE. argon2 (argon2-cffi), carried over from aivis
# (aivis-one/aivis, backend/app/modules/auth/service.py at b6cad395:
# hash_password / verify_password): every hash and every check runs off the
# event loop (asyncio.to_thread) -- argon2 is slow on purpose, and one hash
# on the loop would stall every other request of the worker for its
# duration. The hash lives in users.password_hash (migration be271a1b2c3d).
#
# THE POLICY (check_password, owner, 2026-11-29): at least 10 characters,
# at most PASSWORD_MAX_CHARS, no composition rules, and not one of the most
# common passwords (common_passwords.txt, compared without regard to case).
# ONE place: setting, changing, resetting and registering all call it.
#
# THE ADDRESS (normalize_address). comms turns an address into its
# `subject` by lower-casing the whole of it (form v4.4.0 §1.4); velo sends
# comms the address already stripped, so strip() then lower() IS the
# subject. velo needs it BEFORE comms answers -- to find the account of an
# address at sign-up, sign-in and reset -- and this is the one place it is
# computed. What is WRITTEN to users.email is still the subject comms
# returns (User.email, KNOWN CEILING); a test holds the two equal on the
# comms fake.
# =============================================================================

import asyncio
from functools import cache
from pathlib import Path

import structlog
from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerifyMismatchError

from app.core.exceptions import VeloError

logger = structlog.get_logger()

_ph = PasswordHasher()

PASSWORD_MIN_CHARS = 10
# The upper bound: a password is hashed before anything else is decided,
# and argon2 over a megabyte of text is a cost anyone could make velo pay.
PASSWORD_MAX_CHARS = 256

_COMMON_FILE = Path(__file__).with_name("common_passwords.txt")

# A real argon2 hash of a password nobody can type through the API (longer
# than PASSWORD_MAX_CHARS): what verify_password checks against when there
# is no account or no password, so a refusal for a missing account costs
# the same argon2 verify as a refusal for a wrong password (aivis: the
# timing-safe dummy).
_DUMMY_HASH = _ph.hash("x" * (PASSWORD_MAX_CHARS + 1))


def normalize_address(address: str) -> str:
    """The address as comms' subject has it (module header, THE ADDRESS)."""
    return address.strip().lower()


@cache
def _common() -> frozenset[str]:
    """The common passwords, lower-cased. The file's header ends at its
    first empty line; every line after it is one password."""
    text = _COMMON_FILE.read_text(encoding="utf-8")
    _, _, body = text.partition("\n\n")
    return frozenset(line.lower() for line in body.split("\n") if line)


def check_password(password: str) -> None:
    """The password policy (module header). Raises a 422 naming the rule.

    Raises:
        VeloError: 422 password_too_short / password_too_long /
            password_too_common.
    """
    if len(password) < PASSWORD_MIN_CHARS:
        raise VeloError(
            f"The password needs at least {PASSWORD_MIN_CHARS} characters.",
            code="password_too_short",
            status_code=422,
        )
    if len(password) > PASSWORD_MAX_CHARS:
        raise VeloError(
            f"The password may have at most {PASSWORD_MAX_CHARS} characters.",
            code="password_too_long",
            status_code=422,
        )
    if password.lower() in _common():
        raise VeloError(
            "This password is one of the most common ones. Choose another.",
            code="password_too_common",
            status_code=422,
        )


async def hash_password(password: str) -> str:
    """An argon2 hash of `password`, computed off the event loop."""
    return await asyncio.to_thread(_ph.hash, password)


async def verify_password(password: str, password_hash: str | None) -> bool:
    """Whether `password` matches `password_hash`, off the event loop.

    No hash (an account without a password) is checked against
    _DUMMY_HASH and answers False -- the same argon2 cost as a wrong
    password. An unparseable stored hash answers False too, and says so in
    the log: to a caller it is a credential that does not authenticate, to
    whoever reads the log it is a damaged store (aivis, TASK-6 4.1c).
    """
    try:
        if password_hash is None:
            await asyncio.to_thread(_ph.verify, _DUMMY_HASH, password)
            return False
        return await asyncio.to_thread(_ph.verify, password_hash, password)
    except VerifyMismatchError:
        return False
    except InvalidHashError:
        logger.warning(
            "password_hash_unparseable",
            stored_hash_len=len(password_hash or ""),
        )
        return False
