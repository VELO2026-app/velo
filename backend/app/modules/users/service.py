# =============================================================================
# VELO Backend — Users Service
# =============================================================================
#
# RESPONSIBILITIES:
#   1. Get user by ID
#   2. Update user profile (partial update)
#
# PATTERN:
#   Functions accept AsyncSession and return ORM objects.
#   Router handles HTTP concerns, service handles domain logic.
#
# TD-029 fix: removed session.merge() from update_user.
#   Previously the user came from get_current_user (read-only session),
#   requiring an explicit merge into the write session. Now the router
#   uses get_current_user_write, which loads the user via the same
#   get_db_session instance as the endpoint — merge is unnecessary.
#
# ONBOARDING:
#   onboarding_completed is not a column -- it lives in the credentials
#   JSONB sandbox. update_user routes it there via set_jsonb() (JSONBMixin),
#   which flag_modified()s the column so SQLAlchemy emits the UPDATE.
#   Plain setattr would target a non-existent column and silently no-op.
#
# ROW LOCK ON users (BE-85). THE ONE PLACE IT IS WRITTEN; every writer of
# the users row that points here follows it.
#
#   Every function that writes User.credentials -- or User.role, which is
#   decided from credentials (the switched-away-admin marker) -- takes the
#   row with lock_user_row() BEFORE it reads either. They all rewrite the
#   whole credentials dict from the copy in memory, so under READ COMMITTED
#   a writer that read the row before another one committed would put the
#   old blob back: a lost update of any key, the switched-away-admin
#   marker among them -- the key the admin capability is read from (LOCK
#   ORDER below). The writers: update_user,
#   switch_user_role, reset_user_to_onboarding (here), make_master
#   (admin/users), revoke_master (admin/masters), scripts/set_role,
#   scripts/seed and scripts/dev_admin_simulator (--reset-master, BE-219:
#   it writes the role only, and reads the capability it projects from the
#   row it holds; --block / --unblock, BE-220: is_active only, a snapshot
#   field, taken the same way so "already" is read from the held row). The
#   login upsert (auth/service.py) merges in SQL
#   (`credentials || fresh` under the row lock ON CONFLICT takes) and needs
#   nothing from here.
#
#   STRENGTH: FOR NO KEY UPDATE, not FOR UPDATE. The writers change no key
#   column, and that is the lock their UPDATE takes anyway. It excludes
#   every other writer of the row, the balance's among them (the purchase,
#   the wallet, the refunds: payments/). FOR UPDATE would also conflict
#   with KEY SHARE -- the lock every insert of a child row (booking,
#   ledger, diary, ...) takes on this row through its FK. Two transactions
#   that each inserted a child row of one person and then ask for FOR
#   UPDATE wait for each other: 40P01, two bookings of one buyer at once
#   (BE-419).
#
#   THE KEY COLUMNS -- id, telegram_id, email: those of a unique index.
#   An UPDATE of one takes the row in full strength by itself. A writer
#   that holds the row FOR NO KEY UPDATE and then writes the column raises
#   its own lock: a booking that inserted its row meanwhile holds KEY SHARE
#   and waits for the row, the UPDATE waits for that KEY SHARE: 40P01
#   (BE-419). So a transaction that writes telegram_id or email takes the
#   row FOR UPDATE AT ONCE, holding nothing yet: lock_user_row(for_key=
#   True). The writers: remove_email, link_telegram, unlink_telegram
#   (auth/account.py), verify_complete (auth/email_login.py), and
#   auth/pending_router.py, which locks before link_telegram does. An
#   INSERT of a user and the login upsert (it sets no key column) need none.
#
#   REFRESH: the row is usually in the session already (the auth
#   dependency loaded it, unlocked). A locking SELECT does not overwrite
#   the attributes of an instance the identity map holds, so without
#   populate_existing the writer would hold the lock and still write the
#   stale copy. Hence lock first, mutate after: populate_existing would
#   also overwrite a change made before it.
#
#   ORDER: users -> master_profiles, for the rows of one person. A
#   function that locks both takes users first. Payments already takes
#   them so for a master's sale (the master_ledger insert takes KEY SHARE
#   on users before record_master_ledger locks master_profiles FOR UPDATE);
#   make_master takes users and then writes the profile; revoke_master was
#   the one taking master_profiles first, and it is turned. An insert
#   referencing a person after his profile is a position in this order too
#   (BE-357 -- a withdrawal, the completion's diary rows): its KEY SHARE
#   closed a cycle with the purchase while that took its buyer FOR UPDATE
#   (until BE-419), and would again with any FOR UPDATE of the row that
#   goes on to a profile. Across
#   two people the money keeps it as well: a refund takes the buyer's users
#   row before the master's profile, as the purchase does, and the
#   completion its participants' (payments/service.py lock_people, BE-353,
#   BE-357).
#
# LOCK ORDER (BE-202): ADMIN ROSTER -> users -> master_profiles. THE ONE
# PLACE IT IS WRITTEN; every path that can take the admin capability away
# points here.
#
#   THE ADMIN CAPABILITY is role == admin OR the switched-away-admin marker
#   (credentials.role_switch.home_role == "admin") -- the set velo declares
#   on the comms `support` roster (core/events/sync.py, GROUP SEMANTICS).
#   comms 3.14 serves a section whose roster was ever declared by its
#   members only, and by NOBODY once the product removed them all. So the
#   last holder of the capability is never let go: refuse_last_admin_drop
#   answers 409 last_admin before the role is written.
#
#   THE PATHS THAT DROP IT: make_master (admin/users), revoke_master
#   (admin/masters), scripts/set_role (to_user, through _find_user),
#   scripts/seed (ensure_master), scripts/dev_admin_simulator
#   (--reset-master; --promote / --suspend reach the first two).
#
#   THE ROSTER LOCK. Counting the other holders and then dropping is
#   check-then-act: two drops of the last two holders would each count the
#   other and both pass. take_admin_roster_lock is a transaction-scoped
#   advisory lock on one constant; every drop path takes it as its FIRST
#   lock -- before the target's users row -- unconditionally (whether the
#   target holds the capability is known only once its row is taken), and
#   counts under it. The lock is released at commit, so the second drop
#   counts after the first committed. Nothing else takes it: it is a
#   position in no other order, and a drop path waiting for it holds
#   nothing. Taken AFTER the target's row on one path and before it on
#   another, it would deadlock two drops of the same person; hence first,
#   everywhere.
#
#   WHY NOT ROW LOCKS ON THE HOLDERS. Locking every holder's users row
#   (FOR NO KEY UPDATE, by id, before the target) would put OTHER people's
#   users rows ahead of the target's master_profiles row: a revoke of
#   master M holding admin S's row and waiting for M's profile closes a
#   40P01 with any writer holding M's profile and then wanting S's row FOR
#   NO KEY UPDATE or stronger. The refunds take the buyer's row before the
#   profile for that reason (payments/service.py lock_people, BE-353), but
#   every such writer would have to, and a test of the drop path does not
#   find the next one. FOR SHARE on the other holders deadlocks two drops
#   against each other instead. The advisory lock shares no row with
#   anybody.
#
#   GAINING the capability takes no lock: a concurrent gain can only raise
#   the count the drop reads.
#
#   THE PROFILE AFTER THE USERS ROW, ON --reset-master TOO (BE-219), and not
#   measured there: taken the other way round (profile, then users) it would
#   close no cycle today. Every writer that takes a person's users row and
#   then that person's profile (make_master, revoke_master, seed)
#   is a drop path behind the roster lock, which --reset-master takes first;
#   the writers that take the profile and then write the users row take the
#   row first as well (verify and the self-approval, BE-324; the admin's
#   profile edit with a name, BE-353 -- its tests measure it: profile
#   first, it was a 40P01 with a purchase or a refund by that master; the
#   withdrawal, the curator creating or publishing for a master and the
#   offer of mastership, whose INSERTs reference the person, BE-357); the
#   writers that take the profile first (reject / apply / the withdrawal of
#   an application / the method edits / the profile edit without a name)
#   never take that person's users row after it -- measured by a probe in
#   BE-357: each, stopped after its last write, leaves the row free. The order is kept for the next
#   writer, not because a test can turn it red.
# =============================================================================

from uuid import UUID

import structlog
from sqlalchemy import ColumnElement, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.events import emit_user_upserted  # Phase 6 / T0
from app.core.exceptions import ConflictError, ForbiddenError
from app.modules.auth.service import delete_sessions_except
from app.modules.masters.models import MasterProfile
from app.modules.topics.service import resolve_topic_ids
from app.modules.users.models import User, UserRole
from app.modules.users.schemas import (
    REQUEST_TEXT_KEY,
    REQUEST_TOPIC_IDS_KEY,
    UserUpdate,
    derive_allowed_roles,
    has_admin_home,
    request_topic_ids_of,
)


async def lock_user_row(
    session: AsyncSession, user_id: UUID, *, for_key: bool = False,
) -> User | None:
    """Take the users row FOR NO KEY UPDATE and load its current values;
    for_key -- FOR UPDATE, for a transaction that writes telegram_id or
    email (module header, THE KEY COLUMNS).

    The lock, its strength, the refresh and the order are in the module
    header (ROW LOCK ON users). populate_existing makes an instance this
    session already holds take the values the row has once the lock is
    granted -- the committed state after any writer this one waited for.
    The instance is the one in the identity map, so a caller holding the
    user object sees it refreshed in place.

    Returns None when there is no such row.
    """
    return (
        await session.execute(
            select(User)
            .where(User.id == user_id)
            .with_for_update(key_share=not for_key)
            .execution_options(populate_existing=True)
        )
    ).scalar_one_or_none()


# The one key of the admin roster lock (LOCK ORDER, module header). A NAMED
# constant, like the relay's and the push listener's
# (core/events/relay.py _RELAY_ADVISORY_LOCK_KEY 4_701_047_000_047,
# core/comms_listener.py _LISTENER_ADVISORY_LOCK_KEY 4_701_134_000_134,
# velpay/reader.py _READER_ADVISORY_LOCK_KEY 4_701_311_000_311,
# stream/places.py _PLACES_LOCK_KEY 4_220_422_000_001, which
# name this one back): any other advisory lock on this number would hold
# every admin drop while held. Five advisory locks exist in this database --
# those four and this one; a new one picks another number and says so in
# all five places. Beside them, in the two-int4 key space that Postgres
# keeps apart from this one, the finance lock of a company
# (finance/locks.py FINANCE_COMPANY_LOCK_CLASS 4_701_248, BE-248) and the
# readers of a connector's feed (stream/connectors/meet/feed.py
# _FEED_LOCK_CLASS 4_701_401).
ADMIN_ROSTER_LOCK_KEY = 4_701_202_000_202


async def take_admin_roster_lock(session: AsyncSession) -> None:
    """Take the admin roster lock for the rest of the transaction.

    The FIRST lock of every path that can drop an admin capability (LOCK
    ORDER, module header). Transaction-scoped: released at commit or
    rollback, never explicitly. Re-entrant within one transaction, so a
    seed that ensures several masters takes it once in effect.
    """
    await session.execute(
        select(func.pg_advisory_xact_lock(ADMIN_ROSTER_LOCK_KEY))
    )


def admin_capability_clause() -> ColumnElement[bool]:
    """The admin capability as SQL: role == admin OR the marker.

    The SQL twin of users/schemas.py has_admin_capability -- the set velo
    declares on the comms `support` roster.
    """
    return or_(
        User.role == UserRole.ADMIN.value,
        User.credentials["role_switch"]["home_role"].astext
        == UserRole.ADMIN.value,
    )


async def refuse_last_admin_drop(session: AsyncSession, user: User) -> None:
    """409 last_admin when nobody but `user` holds the admin capability.

    Called by a drop path on the branch where `user` is about to lose the
    capability, BEFORE the role or the marker is written. Counts the other
    holders under the admin roster lock, which the caller took as its first
    lock (LOCK ORDER, module header); without it the count is a picture,
    not a decision. The caller's transaction is rolled back on the raise
    (get_db_session for the routes; the scripts do not commit).
    """
    others = (
        await session.execute(
            select(func.count())
            .select_from(User)
            .where(admin_capability_clause(), User.id != user.id)
        )
    ).scalar_one()
    if others == 0:
        raise ConflictError(
            message="Cannot take the admin role from the last admin",
            code="last_admin",
        )


logger = structlog.get_logger()

# Fields that are not real columns and must be written into the
# credentials JSONB sandbox instead of via setattr.
#
# onboarding_completed: bool flag (welcome flow).
# master_onboarding_completed: bool flag (master-zone welcome flow, E15) --
#   the exact same lifecycle as onboarding_completed, persisted so the master
#   onboarding survives re-login.
# phone / bio: profile fields (schema-on-read). They allow an empty
#   string "" as a valid stored value (means "cleared"); None is still dropped
#   below, so clearing is done by sending "", not null. This reuses the
#   exact same write path as onboarding_completed -- no special-casing.
#   (The account's address is not here: it is the confirmed users.email
#   column since BE-265, and no PATCH writes it.)
# birth_date (FE-101 onboarding answer): same flat schema-on-read path, an
#   ISO "YYYY-MM-DD" string.
_JSONB_CREDENTIAL_FIELDS = frozenset(
    {
        "onboarding_completed",
        "master_onboarding_completed",
        "phone",
        "bio",
        "birth_date",
    }
)

# The client's request (BE-390): NOT the flat path. Its topics go through
# the one rule of topics (topics/service.py resolve_topic_ids, which needs
# what the person already holds -- read under the row lock), and an empty
# answer REMOVES its key rather than storing "" or [] (UserUpdate). null /
# not sent leave either untouched, as everywhere here.
_REQUEST_FIELDS = frozenset({REQUEST_TOPIC_IDS_KEY, REQUEST_TEXT_KEY})


async def _apply_request(
    session: AsyncSession,
    credentials: dict,
    sent: dict,
) -> None:
    """Write the sent parts of the request into `credentials` (a copy the
    caller hands to set_jsonb). Raises 422 topic_unavailable before the
    caller has written anything (update_user resolves the request first)."""
    topic_ids = sent.get(REQUEST_TOPIC_IDS_KEY)
    if topic_ids is not None:
        stored = await resolve_topic_ids(
            session,
            sent=topic_ids,
            held=request_topic_ids_of(credentials.get(REQUEST_TOPIC_IDS_KEY)),
            required=False,
        )
        if stored:
            credentials[REQUEST_TOPIC_IDS_KEY] = stored
        else:
            credentials.pop(REQUEST_TOPIC_IDS_KEY, None)
    text = sent.get(REQUEST_TEXT_KEY)
    if text is not None:
        if text:
            credentials[REQUEST_TEXT_KEY] = text
        else:
            credentials.pop(REQUEST_TEXT_KEY, None)


async def update_user(
    user: User,
    data: UserUpdate,
    session: AsyncSession,
) -> User:
    """Apply partial update to user profile.

    Only fields explicitly provided in the request body are updated.
    Uses model_dump(exclude_unset=True) to distinguish between
    "field not sent" and "field sent as null".

    Column fields (first_name, last_name, timezone, language) are applied
    via setattr. JSONB-backed fields (onboarding_completed) are merged into
    the credentials dict via set_jsonb() so the change is tracked.

    The user object must already be bound to the provided session
    (TD-029: ensured by get_current_user_write in the router).

    Args:
        user: Current user ORM object, bound to the write session.
        data: Validated update payload.
        session: Read-write database session (same session that loaded user).

    Returns:
        Updated user ORM object.
    """
    updates = data.model_dump(exclude_unset=True)

    if not updates:
        return user

    # BE-85: lock and refresh the row before reading credentials (module
    # header, ROW LOCK ON users). Refreshes `user` in place.
    await lock_user_row(session, user.id)

    # Split the flat JSONB-backed fields from plain column fields.
    #
    # None is dropped for JSONB fields, empty string is kept:
    #   - onboarding_completed: only true/false are meaningful; null would
    #     store {"onboarding_completed": null}, and bool(None) reads back as
    #     False, silently re-triggering onboarding.
    #   - phone / bio: "not sent" and null both mean "leave untouched"; an
    #     empty string "" is a real value meaning "cleared" and IS written.
    # So clearing phone/bio is done by sending "" (not null). This keeps the
    # single shared write path -- "" passes the `is not None` guard, null does
    # not.
    jsonb_updates = {
        field: value
        for field, value in updates.items()
        if field in _JSONB_CREDENTIAL_FIELDS and value is not None
    }
    request_updates = {
        field: value
        for field, value in updates.items()
        if field in _REQUEST_FIELDS and value is not None
    }
    column_updates = {
        field: value
        for field, value in updates.items()
        if field not in _JSONB_CREDENTIAL_FIELDS and field not in _REQUEST_FIELDS
    }

    # BE-390: the request first -- its refusal (422 topic_unavailable) comes
    # before anything of this PATCH is applied to the row.
    new_credentials = dict(user.credentials or {})
    if request_updates:
        await _apply_request(session, new_credentials, request_updates)

    # Apply plain column fields.
    for field, value in column_updates.items():
        setattr(user, field, value)

    # Apply JSONB-backed fields into credentials. We build a NEW dict (copy) and
    # hand it to set_jsonb, which reassigns + flag_modified()s the column.
    # Mutating user.credentials in place would not be detected by SQLAlchemy.
    #
    # T-26: TWO nested-object merges used to sit here, one per notification
    # store -- the four-key credentials["notifications"] (set 1) and the
    # nine-key credentials["master_notifications"] (set 2). Both are gone; both
    # stores live in comms now. A blob still holding either key is left alone:
    # this path neither reads nor writes them, so old data is inert rather than
    # a second source of truth. That leaves only flat fields here, which is why
    # the nested-merge machinery went with them.
    if jsonb_updates or request_updates:
        new_credentials.update(jsonb_updates)
        user.set_jsonb("credentials", new_credentials)

    await session.flush()

    # Phase 6 / T0: re-sync the comms identity projection when a field
    # of the user_upserted snapshot was SENT. Of the snapshot's fields
    # only `language` and `timezone` arrive through this PATCH (the
    # address does not, since BE-265). This filter only spares needless
    # sends; whether the snapshot CHANGED is the database's answer (the
    # snapshot_version trigger compares content): the same value sent
    # again leaves the version and reaches comms as a replay. Emitted in
    # THIS transaction
    # (ID-2); name/bio edits do not touch the projection and stay silent.
    if {"language", "timezone"} & updates.keys():
        await emit_user_upserted(session, user)

    logger.info(
        "user_profile_updated",
        user_id=str(user.id),
        fields=list(updates.keys()),
    )

    return user


async def switch_user_role(
    user: User,
    target_role: UserRole,
    session: AsyncSession,
) -> User:
    """Switch the caller's own role in place (capability-derived, A1=B).

    Authorization is derived, not seeded: derive_allowed_roles() (shared with
    UserResponse.role_switch -- single source of truth) computes the allowed
    target set from
      - the current role (an admin may take any of the three roles, including
        MASTER without a master profile -- №254 Q4=A),
      - master capability (a VERIFIED MasterProfile unlocks MASTER),
      - the switched-away-admin marker (see below).
    A target outside the derived set -> 403. In particular a non-admin can
    NEVER switch to ADMIN (admin is granted only via CLI/DB), and a switch to
    MASTER without capability is a plain 403 (the old 409
    master_profile_required is gone together with the seeded allow-lists).

    Round-trip marker: when an admin switches away, credentials.role_switch.
    home_role = "admin" is recorded so the derivation keeps ADMIN in their
    set and they can come back; the marker is cleared on the switch back.
    It is server-written only -- "role_switch" is not PATCHable.

    The role is rewritten directly on the User row (same mechanism as admin
    master-verify), so all existing role guards keep working unchanged.
    Switching to the current role is a harmless no-op (USER/own role is
    always in the set).

    The user object must already be bound to the provided write session
    (ensured by get_current_user_write in the router).

    BE-85: the row is locked first, whatever the branch -- the decision
    reads credentials and the role is written in every case (module
    header, ROW LOCK ON users). A refusal after the lock is rolled back by
    get_db_session (P-01), which releases it.
    """
    await lock_user_row(session, user.id)

    is_admin_home = has_admin_home(user.credentials)
    allowed = derive_allowed_roles(
        user.role,
        await user_has_master_capability(user, session),
        admin_home=is_admin_home,
    )

    if target_role not in allowed:
        raise ForbiddenError(
            "Role not allowed for this account",
            code="role_not_allowed",
        )

    # Maintain the admin round-trip marker (see docstring).
    was_admin = user.role == UserRole.ADMIN or is_admin_home
    if was_admin:
        new_credentials = dict(user.credentials or {})
        role_switch = dict(new_credentials.get("role_switch") or {})
        if target_role == UserRole.ADMIN:
            role_switch.pop("home_role", None)
        else:
            role_switch["home_role"] = UserRole.ADMIN.value
        if role_switch:
            new_credentials["role_switch"] = role_switch
        else:
            new_credentials.pop("role_switch", None)
        user.set_jsonb("credentials", new_credentials)

    user.role = target_role
    await session.flush()

    logger.info(
        "user_role_switched",
        user_id=str(user.id),
        new_role=target_role.value,
    )

    return user


async def reset_user_to_onboarding(
    user: User,
    session: AsyncSession,
) -> User:
    """MVP "delete account": send the user back through onboarding.

    PRODUCT DECISION (MVP): "Удалить аккаунт" does NOT erase data or
    deactivate the account. It clears the onboarding_completed flag in
    the credentials JSONB. On the next Telegram login the user is treated as
    if new (App.vue shows the welcome/onboarding flow again), while their old
    data (name, phone, bio, bookings) stays in place and resurfaces.

    is_active is intentionally NOT touched: login must still succeed so the
    user lands in onboarding rather than being locked out.

    FUTURE: real deletion / deactivation will change THIS function body only;
    the DELETE /users/me contract stays the same so the frontend does not move.

    Mechanism mirrors update_user's JSONB path: copy credentials, drop the
    flag, set_jsonb() so SQLAlchemy emits the UPDATE. The row is locked
    and refreshed first (BE-85, module header).

    MCP TOKENS ARE REVOKED (owner ruling, BE-138): the student's AI clients
    lose access with the account reset -- every live token, through the same
    path as a manual revocation, one audit row per token. It happens BEFORE
    lock_user_row: mcp_tokens rows are taken before the users row (ROW
    ORDER in app/modules/mcp/service.py -- an /mcp request writes its token
    row first and may lock this users row after). Imported here, not at the
    top: mcp/service.py imports lock_user_row from this module.

    THE AI CLIENTS' CONNECTIONS ARE REVOKED TOO (BE-325): they are comms'
    (comms-auth), and the person stays active -- no snapshot tells comms to
    revoke them. So comms is asked to, FIRST, before anything is written
    here: comms not answering refuses the whole reset (502 comms_unavailable,
    mcp/connections.py; the request's transaction rolls back) -- an account
    reset with an AI client still connected is worse than "try again later"
    (BE-325 gate, 2.4). comms revoking and this transaction failing after
    leaves the account as it was and its connections revoked -- the safe
    side. An access token already given works out its 10 minutes (comms'
    contract).

    EVERY SESSION IS CLOSED (BE-277): "delete" on one device must not leave
    another device inside the account -- the current session goes too
    (delete_sessions_except with nothing kept). The ways in (Telegram, the
    address, the password) are not touched: the next sign-in by any of them
    lands in onboarding. Closed BEFORE the request's transaction commits: a
    commit that fails afterwards leaves the account as it was and its
    sessions closed -- the person signs in again, the safe side.
    """
    from app.modules.mcp.connections import revoke_all_connections
    from app.modules.mcp.service import revoke_all_mcp_tokens

    await revoke_all_connections(user.id)
    await revoke_all_mcp_tokens(user, session)
    await lock_user_row(session, user.id)

    new_credentials = dict(user.credentials or {})
    new_credentials["onboarding_completed"] = False
    user.set_jsonb("credentials", new_credentials)

    await session.flush()

    closed = await delete_sessions_except(user.id, None)

    logger.info(
        "user_account_reset_to_onboarding",
        user_id=str(user.id),
        sessions_closed=closed,
    )

    return user


async def user_has_master_capability(
    user: User,
    session: AsyncSession,
) -> bool:
    """Whether the user has a VERIFIED MasterProfile (i.e. master capability).

    Used by GET /users/me to derive the role_switch block (it gated
    master_notifications too, until T-26 retired that). This is the "is
    effectively a master" check -- deliberately capability-based rather than
    role==MASTER, so an admin (role=ADMIN) who also has a verified MasterProfile
    is still offered MASTER as a switch target. A missing / pending / rejected
    profile -> False.

    Read-only: the caller passes a read session (get_db_reader in the router).
    """
    stmt = select(MasterProfile).where(MasterProfile.user_id == user.id)
    result = await session.execute(stmt)
    profile = result.scalar_one_or_none()
    if profile is None:
        return False
    return profile.data.get("account", {}).get("status") == "verified"


async def get_master_account(
    user: User,
    session: AsyncSession,
) -> dict | None:
    """Return the user's MasterProfile ``data.account`` block, or None (T5).

    One indexed SELECT (same shape as user_has_master_capability). The GET
    /users/me path uses this to derive BOTH master capability
    (status=="verified") AND the application state (status + rejection_reason)
    surfaced to a role='user' applicant, from a single profile load. None when
    the user has no MasterProfile.
    """
    stmt = select(MasterProfile).where(MasterProfile.user_id == user.id)
    result = await session.execute(stmt)
    profile = result.scalar_one_or_none()
    if profile is None:
        return None
    account = profile.data.get("account")
    return account if isinstance(account, dict) else None
