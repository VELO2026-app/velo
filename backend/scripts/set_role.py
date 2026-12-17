#!/usr/bin/env python3
# =============================================================================
# VELO Backend -- Role management CLI (verb setrole of primer.yaml)
# =============================================================================
#
# Grants or takes away the admin role (admin / user), the account named by
# its Telegram ID or by its confirmed address, or -- with no arguments --
# lists the current admins and masters.
#
# BE-384 (owner, 17.12): the command is for admins only. Masters are made
# and taken away the ordinary way -- an invitation from the console or a
# school's offer, the application, the admin's approval in the console;
# "Отозвать мастера" on the master's card in the console. There is no master
# role letter here, and the script writes no master profile.
#
# Invoked through the deploy machine (primer.yaml verbs, always --yes):
#     pridem verb setrole account=<telegram_id or address> role=<A|U>
# which runs, inside the app container:
#     python scripts/set_role.py --yes <account> <role>
# The listing (no arguments) has no verb: the verb takes both arguments.
# Directly, inside the app container:
#     python scripts/set_role.py <account> <A|U> [--yes]
#     python scripts/set_role.py         # list current admins & masters.
#
# THE ACCOUNT (BE-273): one argument, two forms that cannot be mistaken for
# each other -- a Telegram ID is digits only, an address always has an "@":
#   - digits only ([0-9]+, nothing around them)  -> users.telegram_id;
#   - one "@" with something on both sides and no whitespace inside, after
#     normalize_address (app/modules/auth/password.py: trimmed, lower-cased,
#     comms' rule) -- THE SAME FUNCTION the email sign-in looks an address
#     up by (BE-271), not a copy of it -> users.email, which holds CONFIRMED
#     addresses only (BE-265), so an unconfirmed address finds no one;
#   - anything else -> exit 2, before the database.
# An account that has both is found by either -- the same row.
#
# NON-STANDARD BITS THIS SCRIPT RELIES ON (verified against the codebase):
#   * ORM only -- no raw SQL. Own async session via get_session_factory(),
#     explicit commit, dispose_engine() in finally (same shape as seed*.py).
#     `async with session_factory() as session:` does NOT auto-commit.
#   * User.role loads as a plain str (column String(20), not an Enum type),
#     so compare with UserRole.X (StrEnum == its value) and print it directly;
#     `.value` on the loaded attribute would AttributeError. Writes assign the
#     enum's .value.
#   * The master profile is READ only (the summary, the refusal below):
#     nothing here writes master_profiles.
#
# ROLE TRANSITIONS (BE-384):
#   -> admin: plain role flip; the master profile, if any, is not touched.
#   -> user : takes the admin capability away. In this order:
#             1. a verified master profile, at any role and with or without
#                the switched-away marker -> refused (exit 1): a master is
#                taken away in the console ("Отозвать мастера"), then
#                setrole runs again;
#             2. role user and no admin capability -> nothing to do (exit 0),
#                whatever profile there is;
#             3. the last admin -> refused (last_admin, below);
#             4. the y/n confirmation;
#             5. role user, the switched-away marker cleared, the admins
#                delta. A profile that is not verified stays byte for byte.
#
# THE LAST ADMIN (BE-202): -> user clears the switched-away marker and
# leaves a non-admin role, so on an admin-capability holder it is the drop.
# The last holder is refused -- message, exit 1, nothing committed.
# _find_user takes the admin roster lock before the row (LOCK ORDER in
# app/modules/users/service.py).
#
# THE REFUSAL READS A COMMITTED PROFILE: _find_user holds the roster lock
# and the users row before to_user loads the profile, the profile's first
# load in the session. Every path that makes a profile verified takes one
# of the two first (LOCK ORDER in app/modules/users/service.py), so it has
# either committed already or waits for this command's end.
#
# EXIT CODES (BE-219) -- the operator, and the machine's `setrole` verb,
# read the result from them:
#   0 -- the change was committed, or there was nothing to do (already
#        admin / already a user without the admin capability), or the list
#        was printed;
#   1 -- refused, nothing committed: no account has this Telegram ID or
#        confirmed address, -> user on a verified master (BE-384), the
#        confirmation was answered "n", or the last admin would lose the
#        role (last_admin);
#   2 -- the arguments are wrong (argparse): no role after the account, a
#        role letter that is not A/U (M included, BE-384), an account that
#        is neither a Telegram ID nor an address (THE ACCOUNT above).
# A handler returns True (commit) or False (nothing to do) and RAISES on a
# refusal -- RoleChangeRefused here, ConflictError from the service layer;
# main turns both into 1.
# =============================================================================

from __future__ import annotations

import argparse
import asyncio
import re
import sys
from pathlib import Path

# -- sys.path bootstrap ------------------------------------------------------
# Put backend/ on sys.path so `app.*` imports resolve when the file is run as
# `python scripts/set_role.py` (the script dir, not backend/, is sys.path[0]).
_SCRIPTS_DIR = Path(__file__).resolve().parent
_BACKEND_DIR = _SCRIPTS_DIR.parent
for _p in (_SCRIPTS_DIR, _BACKEND_DIR):
    if str(_p) not in sys.path:
        sys.path.insert(0, str(_p))

from sqlalchemy import func, select  # noqa: E402
from sqlalchemy.ext.asyncio import AsyncSession  # noqa: E402

from app.core.database import dispose_engine, get_session_factory  # noqa: E402
from app.core.events import (  # noqa: E402  # Phase 6 / T0
    GROUP_ADMINS,
    sync_membership_delta,
)
from app.core.exceptions import ConflictError  # noqa: E402  # BE-202
from app.modules.auth.password import normalize_address  # noqa: E402  # BE-273
from app.modules.masters.models import MasterProfile  # noqa: E402
from app.modules.practices.models import Practice, PracticeStatus  # noqa: E402
from app.modules.users.models import User, UserRole  # noqa: E402
from app.modules.users.schemas import (  # noqa: E402
    credentials_without_admin_home,
    has_admin_home,
)
from app.modules.users.service import (  # noqa: E402  # BE-202
    refuse_last_admin_drop,
    take_admin_roster_lock,
)
from app.modules.withdrawals.models import Withdrawal, WithdrawalStatus  # noqa: E402

# -- Console output ----------------------------------------------------------
C = "\033[0;36m"   # cyan
Y = "\033[1;33m"   # yellow
G = "\033[0;32m"   # green
R = "\033[0;31m"   # red
N = "\033[0m"      # reset


def info(msg: str) -> None:
    print(msg)


def ok(msg: str) -> None:
    print(f"{G}{msg}{N}")


def warn(msg: str) -> None:
    print(f"{Y}{msg}{N}")


def err(msg: str) -> None:
    print(f"{R}{msg}{N}")


# Accepted role spellings -> canonical UserRole (A/a/Admin/admin, etc.).
# BE-384: admin and user only -- a master letter is an unknown role (exit 2).
_ROLE_ALIASES = {
    "a": UserRole.ADMIN,
    "admin": UserRole.ADMIN,
    "u": UserRole.USER,
    "user": UserRole.USER,
}


def normalize_role(raw: str) -> UserRole:
    """Map any accepted spelling of a role to its canonical UserRole."""
    key = raw.strip().lower()
    if key not in _ROLE_ALIASES:
        raise ValueError(
            f"Unknown role '{raw}'. Use A or U (admin / user); "
            f"masters are made in the console."
        )
    return _ROLE_ALIASES[key]


# -- Small read helpers ------------------------------------------------------

def _username(user: User) -> str:
    """@username from the credentials JSONB, or an em dash when absent."""
    uname = (user.credentials or {}).get("telegram_username")
    return f"@{uname}" if uname else "—"


def _full_name(user: User) -> str:
    """'First Last' (surname appended only if present), or an em dash."""
    name = " ".join(
        p for p in (user.first_name or "", user.last_name or "") if p
    ).strip()
    return name or "—"


_TELEGRAM_ID = re.compile(r"[0-9]+")
_ADDRESS = re.compile(r"[^@\s]+@[^@\s]+")


def parse_account(raw: str) -> tuple[str, int | str]:
    """("telegram_id", <int>) or ("email", <normalised address>) for the
    account argument (THE ACCOUNT in the header); ValueError for anything
    that is neither."""
    if _TELEGRAM_ID.fullmatch(raw):
        return "telegram_id", int(raw)
    address = normalize_address(raw)
    if _ADDRESS.fullmatch(address):
        return "email", address
    raise ValueError(
        f"Not an account: {raw!r}. Give a Telegram ID (digits only) "
        f"or a confirmed address (name@domain)."
    )


async def _find_user(
    session: AsyncSession, account: tuple[str, int | str],
) -> User | None:
    """The user to change, taken FOR NO KEY UPDATE (BE-85).

    Every handler rewrites role and credentials (_set_role), so the users
    row is locked first and held to the CLI's single commit (ROW LOCK ON
    users in app/modules/users/service.py); to_user reads the profile only
    after it (header, THE REFUSAL READS A COMMITTED PROFILE). This is the
    row's first load in the session, so the lock reads its committed values.

    BE-202: the admin roster lock comes first, before the row -- to_user can
    drop an admin capability (LOCK ORDER in app/modules/users/service.py).
    """
    await take_admin_roster_lock(session)
    kind, value = account
    column = User.telegram_id if kind == "telegram_id" else User.email
    stmt = (
        select(User)
        .where(column == value)
        .with_for_update(key_share=True)
    )
    return (await session.execute(stmt)).scalar_one_or_none()


async def _scheduled_or_live_practices(session: AsyncSession, user_id) -> int:
    """Count of this master's practices that are still bookable/running."""
    stmt = (
        select(func.count())
        .select_from(Practice)
        .where(
            Practice.master_id == user_id,
            Practice.status.in_(
                [PracticeStatus.SCHEDULED.value, PracticeStatus.LIVE.value]
            ),
        )
    )
    return int((await session.execute(stmt)).scalar_one())


async def _pending_withdrawals(session: AsyncSession, user_id) -> int:
    stmt = (
        select(func.count())
        .select_from(Withdrawal)
        .where(
            Withdrawal.user_id == user_id,
            Withdrawal.status == WithdrawalStatus.PENDING.value,
        )
    )
    return int((await session.execute(stmt)).scalar_one())


# -- Display -----------------------------------------------------------------

async def _print_summary(session: AsyncSession, user: User) -> None:
    """Print the target user's current data (shown before any change)."""
    info(f"  telegram_id : {user.telegram_id}")
    info(f"  email       : {user.email or '—'}")
    info(f"  name        : {_full_name(user)}")
    info(f"  username    : {_username(user)}")
    info(f"  role        : {user.role}")

    profile = await session.get(MasterProfile, user.id)
    if profile is None:
        info("  master      : (no profile)")
        return

    acct = (profile.data or {}).get("account", {})
    avail = (profile.data or {}).get("availability", {})
    sched = await _scheduled_or_live_practices(session, user.id)
    pend = await _pending_withdrawals(session, user.id)
    info(
        "  master      : "
        f"status={acct.get('status', 'unknown')}, "
        f"is_accepting={avail.get('is_accepting')}, "
        f"available={profile.available_cents}c, frozen={profile.frozen_cents}c, "
        f"scheduled/live={sched}, pending_withdrawals={pend}"
    )


def _confirm(prompt: str, assume_yes: bool) -> bool:
    """y/n confirmation (Enter/anything-but-yes = no). --yes -> True."""
    if assume_yes:
        return True
    return input(f"{prompt} (y/n): ").strip().lower() in ("y", "yes")


# -- List mode ---------------------------------------------------------------

async def list_privileged(session: AsyncSession) -> None:
    """Print current admins and masters (regular users are omitted)."""
    stmt = select(User).where(
        User.role.in_([UserRole.ADMIN.value, UserRole.MASTER.value])
    )
    users = list((await session.execute(stmt)).scalars().all())
    admins = [u for u in users if u.role == UserRole.ADMIN]
    masters = [u for u in users if u.role == UserRole.MASTER]

    def _key(u: User):
        # telegram_id is nullable (an account by address alone, BE-273):
        # those go last, in address order -- no None compared with an int.
        return (u.telegram_id is None, u.telegram_id or 0, u.email or "")

    def _dump(title: str, rows: list[User]) -> None:
        print(f"{C}{title} ({len(rows)}):{N}")
        if not rows:
            print("  (none)")
            return
        for u in sorted(rows, key=_key):
            print(
                f"  {u.telegram_id} · {u.email or '—'} · "
                f"{_full_name(u)} · {_username(u)}"
            )

    _dump("Admins", admins)
    _dump("Masters", masters)


def _set_role(user: User, role: UserRole) -> None:
    """Assign the role and clear any switched-away-admin round-trip marker.

    Stores the plain string (column is String(20)). An authoritative CLI role
    change makes THIS role the account's new home, so a stale
    credentials.role_switch.home_role="admin" must not survive -- otherwise a
    demoted ex-admin (-> user) could self-restore admin via POST /users/me/role,
    which derive_allowed_roles() would honour (R-1). Writes credentials only
    when the marker was actually present, to avoid a needless UPDATE.
    """
    user.role = role.value
    cleared = credentials_without_admin_home(user.credentials)
    if cleared != (user.credentials or {}):
        user.set_jsonb("credentials", cleared)


# -- Transition handlers -------------------------------------------------------
#
# Each returns True when a change needs committing, False when there is
# nothing to do, and raises RoleChangeRefused (or ConflictError) when it
# refuses -- the three answers main maps to exit codes (header, EXIT CODES).


class RoleChangeRefused(Exception):  # noqa: N818 -- the name agreed at the BE-219 gate
    """The handler refused the change; the message says why (exit 1)."""

# Phase 6 / T0: every authoritative role change here projects its
# CAPABILITY delta into the comms contact book (group:admins keys on
# role==admin OR the switched-away-admin marker). The master capability
# (a verified MasterProfile, group:masters) is never changed here: no
# handler writes the profile (BE-384). emit goes through the same session
# -- the CLI's single commit at the end covers domain change + events
# together (ID-2).


def _admin_capability(user: User) -> bool:
    """role==admin OR the round-trip marker -- the comms-group reading."""
    return user.role == UserRole.ADMIN or has_admin_home(user.credentials)


def _master_capability(profile: MasterProfile | None) -> bool:
    """A verified MasterProfile -- the comms-group reading."""
    return (
        profile is not None
        and (profile.data or {}).get("account", {}).get("status") == "verified"
    )


async def to_admin(session: AsyncSession, user: User, assume_yes: bool) -> bool:
    if user.role == UserRole.ADMIN:
        warn("Already admin — nothing to do.")
        return False
    if not _confirm("Set role to admin?", assume_yes):
        raise RoleChangeRefused("Cancelled.")
    had_admin = _admin_capability(user)
    _set_role(user, UserRole.ADMIN)
    # Master capability is untouched (profile not written) -- only the
    # admins delta can fire. A marker-holder returning via CLI keeps
    # capability across the flip -> no event, by design.
    await sync_membership_delta(
        session,
        user,
        group_key=GROUP_ADMINS,
        had=had_admin,
        has=_admin_capability(user),
    )
    ok("Role set to admin.")
    return True


async def to_user(session: AsyncSession, user: User, assume_yes: bool) -> bool:
    """Take the admin capability away (header, ROLE TRANSITIONS -> user).

    BE-384: the master side is not this command's: a verified master is
    refused first -- before "nothing to do", so an approved applicant in
    role user is not told he is a plain user; before the last-admin count,
    because the refusal does not depend on it; before the y/n question,
    because there is nothing to confirm. The profile is read, never
    written: a profile that is not verified stays as it is.
    """
    profile = await session.get(MasterProfile, user.id)
    if _master_capability(profile):
        raise RoleChangeRefused(
            "Is a verified master: revoke the master in the console first "
            '("Отозвать мастера" on the master\'s card), then run setrole '
            "again."
        )

    had_admin = _admin_capability(user)
    if user.role == UserRole.USER and not had_admin:
        warn("Already a plain user — nothing to do.")
        return False

    # BE-202: the flip below clears the marker and leaves role=user -- the
    # drop, for a holder. The last one is refused before any write.
    if had_admin:
        await refuse_last_admin_drop(session, user)

    if not _confirm("Set role to user?", assume_yes):
        raise RoleChangeRefused("Cancelled.")

    _set_role(user, UserRole.USER)
    ok("Role set to user.")

    # The authoritative flip cleared the admin marker -> the admin
    # capability is gone; the master capability is not touched.
    await sync_membership_delta(
        session,
        user,
        group_key=GROUP_ADMINS,
        had=had_admin,
        has=_admin_capability(user),
    )
    return True


_HANDLERS = {
    UserRole.ADMIN: to_admin,
    UserRole.USER: to_user,
}


# -- CLI ---------------------------------------------------------------------

def _parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        prog="set_role.py",
        description=(
            "Grant or take away the admin role (admin/user) by Telegram ID "
            "or confirmed address. With no arguments, lists the current "
            "admins and masters."
        ),
    )
    p.add_argument(
        "account",
        nargs="?",
        help=(
            "Target account: its Telegram ID (digits) or its confirmed "
            "address. Omit to list admins & masters."
        ),
    )
    p.add_argument(
        "role",
        nargs="?",
        help="Target role: A/U (admin/user).",
    )
    p.add_argument(
        "--yes",
        "-y",
        action="store_true",
        help="Skip the y/n confirmation.",
    )
    return p


async def main() -> int:
    parser = _parser()
    args = parser.parse_args()
    # BE-219: wrong arguments exit 2, before any database work (header,
    # EXIT CODES) -- parser.error prints the usage and raises SystemExit(2).
    role: UserRole | None = None
    account: tuple[str, int | str] | None = None
    if args.account is not None:
        if args.role is None:
            parser.error("a role is required after the account: A, M or U")
        try:
            account = parse_account(args.account)
            role = normalize_role(args.role)
        except ValueError as exc:
            parser.error(str(exc))
    session_factory = get_session_factory()
    try:
        async with session_factory() as session:
            # No account -> list mode (read-only, no commit).
            if account is None:
                await list_privileged(session)
                return 0

            user = await _find_user(session, account)
            if user is None:
                kind, value = account
                err(
                    f"No account with telegram_id={value}. It must open the "
                    f"bot at least once (create a User row), then retry."
                    if kind == "telegram_id"
                    else f"No account with the confirmed address {value}. "
                    f"The address must be confirmed first, then retry."
                )
                return 1

            print(f"{C}Current:{N}")
            await _print_summary(session, user)
            print(f"{C}Change:{N} role {user.role} -> {role.value}")

            try:
                applied = await _HANDLERS[role](session, user, args.yes)
            except ConflictError as exc:
                # BE-202: last_admin. Nothing is committed: the session
                # closes without a commit and rolls the transaction back.
                err(f"Refused ({exc.code}): {exc.message}.")
                return 1
            except RoleChangeRefused as exc:
                # BE-219: the handler's own refusal -- the same rollback.
                err(str(exc))
                return 1
            if applied:
                await session.commit()
                ok("Committed.")
            return 0
    finally:
        await dispose_engine()


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
