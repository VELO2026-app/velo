# =============================================================================
# VELO Backend -- Comms sync emit helpers (Phase 6 / T0, items 4-5)
# =============================================================================
#
# Thin helpers over emit_event for the three sync-projection events of
# the comms protocol:
#
#   user_upserted              -- full identity SNAPSHOT (contract
#                                 discipline: ALL keys present, "no value"
#                                 is an explicit null), with its VERSION;
#   group_changed              -- contact-book membership delta;
#   section_membership_changed -- who SERVES a comms section (BE-172).
#
# THE SNAPSHOT VERSION is users.snapshot_version, raised by a database
# trigger whenever a snapshot field changes (migration cm21a1b2c3d4 says
# why a trigger). comms applies a snapshot only when its version is higher
# than the stored one; an equal version with the same content is a replay,
# with other content a conflict. So emit_user_upserted never trusts the ORM
# object: it flushes, then re-reads the version AND the snapshot's fields
# from the row in one SELECT -- the pair always comes from one state of the
# row, and callers never pass (or know) the version.
#
# GROUP SEMANTICS (locked in the T0 plan review):
#   masters = MASTER CAPABILITY (a verified MasterProfile), NOT the
#             bare `role` column -- role is a switchable UI mode and
#             would flap membership on every self-switch;
#   admins  = role == admin OR the switched-away-admin round-trip
#             marker (credentials.role_switch.home_role == "admin") --
#             the same capability-vs-mode reading; an admin who
#             switched into user mode stays addressable.
#   `all` is NOT synced: comms derives it (resolver._resolve_all).
#
# SECTIONS FOLLOW GROUPS (BE-172). A group's members serve the sections
# service.SECTIONS_BY_GROUP names for it -- admins serve `support`.
# emit_membership is the one place a membership is projected: it emits
# group_changed and then section_membership_changed for every section of
# the group, with the same `member`. The live delta below and the backfill
# (scripts/backfill_comms_sync.py) both go through it, so neither can
# declare the group without the roster.
#
# THE ROSTER IS A GATE IN comms, NOT ONLY AN ADDRESS LIST. comms reads a
# section's roster in three places (messaging/membership.py): who sees the
# section's unclaimed pool, who may claim a thread or change its status,
# and whom the pool push pings. comms 3.14 tells two states apart: a
# section whose roster was NEVER declared is served by any operator; once
# a `member: true` has declared it, the section is served by its members
# only -- an admin missing from the roster cannot claim a support thread
# -- and, once they are all removed, by NOBODY: the pool is seen by no
# one, no thread can be claimed, no new message wakes anybody. The first
# admin velo projects declares `support`; from then on the support queue
# lives only while at least one admin capability does. So velo never lets
# the last one go: every path that drops the capability refuses its last
# holder with 409 last_admin (LOCK ORDER in app/modules/users/service.py).
#
# Call sites pass capability BEFORE/AFTER around their status/role
# write and this module emits ONLY on the delta -- so a no-op write
# (re-verify of an already-verified master) emits nothing.
#
# ROLES FOLLOW GROUPS (BE-324, comms 4.6). The snapshot carries the
# person's `roles`: `user` always, plus the role of every capability group
# held (ROLE_BY_GROUP: masters -> master, admins -> admin). They are kept
# in users.comms_roles, and sync_membership_delta is the one writer: on a
# delta it writes the column first, so the snapshot it emits carries the
# new roles at a new version (the trigger compares the column). A
# switch of the UI mode changes no capability and so no role.
#
# A SNAPSHOT ON EVERY DELTA, then the membership. On an ADD the contract
# also requires user_upserted to precede group_changed for a new user
# (the ordering belt: a CLI role change on a seeded user that was never
# backfilled); on a DROP the snapshot is what tells comms the role is
# gone. Up to BE-324 a drop emitted the membership alone.
#
# The `user` parameter is duck-typed (id / telegram_id / email /
# language / timezone / is_active / comms_roles / snapshot_version) --
# core does not import app.modules.users to stay cycle-free; every
# caller passes the ORM User.
# =============================================================================

from typing import Any, Protocol
from uuid import UUID

from sqlalchemy import Text, bindparam, select, text
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.events.service import (
    EVENT_GROUP_CHANGED,
    EVENT_SECTION_MEMBERSHIP_CHANGED,
    EVENT_USER_UPSERTED,
    GROUP_ADMINS,
    GROUP_MASTERS,
    SECTIONS_BY_GROUP,
    emit_event,
)

# The role every person holds, and the role each capability group gives
# (module header, ROLES FOLLOW GROUPS). The names are users.models.UserRole's
# values; core does not import the users module.
ROLE_USER = "user"
ROLE_BY_GROUP: dict[str, str] = {GROUP_MASTERS: "master", GROUP_ADMINS: "admin"}


class SyncedUser(Protocol):
    """The identity fields the sync snapshot reads off the User ORM row."""

    id: UUID
    telegram_id: int | None
    email: str | None
    language: str
    timezone: str
    is_active: bool
    comms_roles: list[str]
    snapshot_version: int


def _present(value: Any) -> str | None:
    """A string field of the snapshot, or None where comms wants null.

    comms refuses a blank string on the wire (its check is `not
    value.strip()`), so empty and whitespace-only map to an explicit null
    here -- the one exit every snapshot passes. A non-string is not an
    address either.
    """
    if isinstance(value, str) and value.strip():
        return value
    return None


def user_snapshot(user: SyncedUser) -> dict[str, Any]:
    """Build the user_upserted data document (without "v").

    Snapshot discipline of comms 3.0.0: every key present, "no value"
    is an explicit null -- never a blank string. Field sources:
      recipient_id <- User.id (product user id IS the comms
                      recipient id -- no surrogate, arch decision);
      version      <- User.snapshot_version (database-maintained);
      telegram_id  <- User.telegram_id;
      email        <- User.email, the CONFIRMED address (BE-265): the
                      schema keeps no unconfirmed one, so none can
                      reach comms; NULL -> null;
      locale       <- User.language;
      timezone     <- User.timezone (IANA name);
      active       <- User.is_active;
      roles        <- User.comms_roles (BE-324): sorted, each once,
                      `user` always -- never [], which comms reads as
                      "no role".
    email, locale and timezone pass _present: blank -> null.

    Pure: it reads what the object holds. Only emit_user_upserted
    guarantees the object holds the row's current state.
    """
    return {
        "recipient_id": str(user.id),
        "version": user.snapshot_version,
        "telegram_id": user.telegram_id,
        "email": _present(user.email),
        "locale": _present(user.language),
        "timezone": _present(user.timezone),
        "active": user.is_active,
        "roles": list(user.comms_roles),
    }


async def emit_user_upserted(session: AsyncSession, user: SyncedUser) -> None:
    """Emit an identity snapshot for the user into the outbox.

    Flushes this session's pending changes -- the trigger raises the
    version only when the UPDATE reaches the row -- and re-reads the row
    by id IN THIS SESSION, version and snapshot fields in one SELECT,
    before building the document.

    By id, not by refreshing `user`: callers do not all hand in an object
    of this session. POST /masters/apply loads the user through the READ
    session (get_current_user) and emits through the write session; the
    object is not persistent here, so it cannot be refreshed, and its
    attributes are not the row this transaction sees. populate_existing
    makes an instance this session already holds (the usual case) take
    the row's current values too.
    """
    await session.flush()
    model = type(user)
    row = (
        await session.execute(
            select(model)
            .where(model.id == user.id)
            .execution_options(populate_existing=True)
        )
    ).scalar_one()
    await emit_event(session, EVENT_USER_UPSERTED, user_snapshot(row))


async def emit_group_changed(
    session: AsyncSession,
    *,
    group_key: str,
    recipient_id: UUID,
    member: bool,
) -> None:
    """Emit one contact-book membership change into the outbox."""
    await emit_event(
        session,
        EVENT_GROUP_CHANGED,
        {
            "group_key": group_key,
            "recipient_id": str(recipient_id),
            "member": member,
        },
    )


async def emit_section_membership_changed(
    session: AsyncSession,
    *,
    section_key: str,
    section_label: str,
    operator_id: UUID,
    member: bool,
) -> None:
    """Emit one section-roster change into the outbox.

    The section travels by KEY (comms creates it if absent and keeps the
    label of whoever created it); `user_upserted` for the operator must
    precede an ADD -- emit_membership's callers see to that.
    """
    await emit_event(
        session,
        EVENT_SECTION_MEMBERSHIP_CHANGED,
        {
            "section_key": section_key,
            "section_label": section_label,
            "operator_id": str(operator_id),
            "member": member,
        },
    )


async def emit_membership(
    session: AsyncSession,
    *,
    group_key: str,
    recipient_id: UUID,
    member: bool,
) -> None:
    """Project one group membership: the group, then its sections.

    group_changed first, then section_membership_changed for every
    section SECTIONS_BY_GROUP names for the group, each with the same
    `member` -- in this order in the outbox (emit_event assigns ids at
    flush). A group with no sections emits group_changed alone. The
    caller emits user_upserted before an ADD.
    """
    await emit_group_changed(
        session,
        group_key=group_key,
        recipient_id=recipient_id,
        member=member,
    )
    for section_key, section_label in SECTIONS_BY_GROUP.get(group_key, ()):
        await emit_section_membership_changed(
            session,
            section_key=section_key,
            section_label=section_label,
            operator_id=recipient_id,
            member=member,
        )


async def _write_role(
    session: AsyncSession, user: SyncedUser, *, role: str, has: bool
) -> None:
    """Add `role` to users.comms_roles or take it away, in one statement.

    IT WRITES THE PERSON'S users ROW. LOCK ORDER is users -> master_profiles
    (users/service.py): a caller that locks the master profile takes the
    users row first (lock_user_row), or this UPDATE inverts the order and
    deadlocks against a path that holds the row and waits for the profile.

    One UPDATE that reads and writes the stored list under the row's lock,
    so two capability changes of one person in two transactions cannot
    lose each other's role. The list stays sorted (in byte order, as
    Python's sorted() orders these names) and each name once. Through the
    database and not the ORM object: callers do not all hand in an object
    of this session (emit_user_upserted says why); the snapshot re-reads
    the row.
    """
    await session.flush()
    table = type(user).__tablename__
    roles = (
        "SELECT DISTINCT r FROM unnest(array_append(comms_roles, :role)) AS r"
        if has
        else "SELECT r FROM unnest(comms_roles) AS r WHERE r <> :role"
    )
    await session.execute(
        text(
            f"UPDATE {table} SET comms_roles = "
            f'ARRAY(SELECT r FROM ({roles}) AS roles ORDER BY r COLLATE "C") '
            "WHERE id = :id"
        ).bindparams(
            bindparam("role", type_=Text),
            bindparam("id", type_=PG_UUID(as_uuid=True)),
        ),
        {"role": role, "id": user.id},
    )


async def sync_membership_delta(
    session: AsyncSession,
    user: SyncedUser,
    *,
    group_key: str,
    had: bool,
    has: bool,
) -> None:
    """Project the capability iff it actually changed.

    On a delta: the group's role is written to users.comms_roles (the
    trigger raises the snapshot version), an identity snapshot with the
    new roles is emitted, then the group and its sections go through
    emit_membership (module header: A SNAPSHOT ON EVERY DELTA). On no
    delta -- silence: re-verifying a verified master or re-running an
    authoritative CLI role set emits nothing.
    """
    if had == has:
        return
    await _write_role(session, user, role=ROLE_BY_GROUP[group_key], has=has)
    await emit_user_upserted(session, user)
    await emit_membership(
        session,
        group_key=group_key,
        recipient_id=user.id,
        member=has,
    )
