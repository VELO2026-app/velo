# =============================================================================
# VELO Backend -- Admin Users Service (Phase 3.2, updated F8-fix)
# =============================================================================
#
# Queries for admin user/master listings.
# All read-only -- use get_db_reader in router.
#
# USERS LIST:
#   Filters: role, is_active, q (admin/people_search.py), registered
#   Order: created_at DESC (newest first), id breaks a tie
#
# MASTERS LIST:
#   Joins User + MasterProfile, filters by JSONB account.status.
#   Shortcuts /pending and /rejected are just status filters.
#   Filters: q, direction (admin/taxonomy/usage.py), school_id (BE-254).
#
# COUNTERS (BE-254): the tabs of a list under the list's own filters, from
#   the same clauses (_user_clauses, _master_clauses); the tab chosen on the
#   screen is not one of them.
#
# F8-fix (W-1):
#   get_master_by_id() -- single master lookup by user_id.
#   Used by GET /admin/masters/{user_id} so the frontend review screen
#   can do a proper single-resource fetch instead of scanning 100 items.
# =============================================================================

import copy
from datetime import UTC, datetime, timedelta
from typing import Literal
from uuid import UUID

import structlog
from sqlalchemy import ColumnElement, func, literal, or_, select, union_all
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.events import (  # Phase 6 / T0
    GROUP_ADMINS,
    GROUP_MASTERS,
    sync_membership_delta,
)
from app.core.exceptions import BadRequestError, ConflictError, NotFoundError
from app.modules.admin.people_search import person_clause
from app.modules.admin.taxonomy.usage import master_of_direction
from app.modules.admin.users.schemas import (
    AdminMasterCounts,
    AdminMasterDetail,
    AdminMasterListItem,
    AdminUserCounts,
    AdminUserListItem,
    PaginatedMastersResponse,
    PaginatedUsersResponse,
)
from app.modules.bookings.models import Booking, BookingStatus
from app.modules.masters.documents_schemas import admin_document
from app.modules.masters.documents_service import list_sent_documents
from app.modules.masters.models import MasterProfile
from app.modules.masters.service import emit_master_verified
from app.modules.practices.models import Practice, PracticeStatus

# Model import only -- the schools module's own service is not
# touched from here (its helpers are private and stay that way).
from app.modules.schools.models import School, SchoolMember, SchoolMemberKind

# GT-15: the reader is imported, not re-implemented. The rule that an
# absent key and an explicit false are the same state has to be stated in
# ONE body, or the admin list will one day disagree with the gate about
# who may found a school.
from app.modules.schools.service import (
    announce_pending_master_offers,
    master_can_create_schools,
)
from app.modules.users.helpers import (
    MASTER_NAME,
    full_name,
    master_name_in,
    telegram_username,
)
from app.modules.users.models import User, UserRole
from app.modules.users.schemas import (
    credentials_without_admin_home,
    has_admin_home,
)
from app.modules.users.service import (
    lock_user_row,
    refuse_last_admin_drop,
    take_admin_roster_lock,
)

logger = structlog.get_logger()

# R8: countable practices for the list-card "Практик" stat -- mirrors
# masters/stats_service._NON_COUNTED_PRACTICE_STATUSES (drafts/deletes never
# ran, a cancelled practice did not take place). Duplicated locally rather
# than importing a private name across modules.
_NON_COUNTED_PRACTICE_STATUSES = (
    PracticeStatus.DRAFT.value,
    PracticeStatus.DELETED.value,
    PracticeStatus.CANCELLED.value,
)


# BE-254: how far back a registration lies, in days before now.
RegistrationPeriod = Literal["week", "month", "quarter"]
_PERIOD_DAYS: dict[RegistrationPeriod, int] = {"week": 7, "month": 30, "quarter": 90}


def _user_clauses(
    *,
    q: str | None,
    registered: RegistrationPeriod | None,
    is_active: bool | None,
) -> list[ColumnElement[bool]]:
    """The WHERE of the users list but its tab (the role) -- for the page, its
    total and the tabs' counters alike."""
    clauses: list[ColumnElement[bool]] = []
    person = person_clause(q, phone=User.credentials["phone"].astext)
    if person is not None:
        clauses.append(person)
    if registered is not None:
        since = datetime.now(UTC) - timedelta(days=_PERIOD_DAYS[registered])
        clauses.append(User.created_at >= since)
    if is_active is not None:
        clauses.append(User.is_active == is_active)
    return clauses


async def list_users(
    session: AsyncSession,
    *,
    limit: int = 20,
    offset: int = 0,
    role: str | None = None,
    is_active: bool | None = None,
    q: str | None = None,
    registered: RegistrationPeriod | None = None,
) -> PaginatedUsersResponse:
    """List all users with optional filters and pagination."""
    clauses = _user_clauses(q=q, registered=registered, is_active=is_active)
    if role is not None:
        try:
            role_enum = UserRole(role)
        except ValueError:
            raise BadRequestError(f"Invalid role: {role}") from None
        clauses.append(User.role == role_enum)

    total = (
        await session.execute(select(func.count(User.id)).where(*clauses))
    ).scalar_one()
    users = (
        await session.execute(
            select(User)
            .where(*clauses)
            .order_by(User.created_at.desc(), User.id.desc())
            .limit(limit)
            .offset(offset)
        )
    ).scalars().all()

    return PaginatedUsersResponse(
        items=[AdminUserListItem.model_validate(u) for u in users],
        total=total,
        limit=limit,
        offset=offset,
    )


async def count_users(
    session: AsyncSession,
    *,
    is_active: bool | None = None,
    q: str | None = None,
    registered: RegistrationPeriod | None = None,
) -> AdminUserCounts:
    """The tabs of the users list under its filters, one query."""

    def of(role: UserRole) -> ColumnElement[int]:
        return func.count(User.id).filter(User.role == role)

    row = (
        await session.execute(
            select(
                func.count(User.id).label("all"),
                of(UserRole.USER).label("user"),
                of(UserRole.MASTER).label("master"),
                of(UserRole.ADMIN).label("admin"),
            ).where(
                *_user_clauses(q=q, registered=registered, is_active=is_active)
            )
        )
    ).one()
    return AdminUserCounts(**row._mapping)


async def _practices_counts_for_masters(
    master_ids: list[UUID],
    session: AsyncSession,
) -> dict[UUID, int]:
    """Map master_id -> all-time countable-practice count, for a page.

    ONE bounded query regardless of page size (GROUP BY master_id), same
    read-model shape as practices/enrichment_service.py
    attendance_counts_for_practices. "Countable" mirrors
    masters/stats_service._count_practices: excludes
    draft/deleted/cancelled (never ran / not real sessions).
    """
    if not master_ids:
        return {}
    rows = (
        await session.execute(
            select(Practice.master_id, func.count(Practice.id))
            .where(
                Practice.master_id.in_(master_ids),
                Practice.status.notin_(_NON_COUNTED_PRACTICE_STATUSES),
            )
            .group_by(Practice.master_id)
        )
    ).all()
    return dict(rows)


async def _schools_counts_for_masters(
    master_ids: list[UUID],
    session: AsyncSession,
) -> dict[UUID, int]:
    """Map master_id -> number of schools they OWN, for a page.

    ONE bounded query regardless of page size (GROUP BY curator_user_id),
    same shape as the two counts around it.

    ACTIVE AND FROZEN SCHOOLS BOTH COUNT. A revoked master's schools do not
    disappear -- they stop being visible to their members (I-6) and stay
    attached to the person, which is exactly what an admin looking at that
    person needs to know. Filtering by the curator's current status here
    would make the number drop the moment it matters most.

    Ownership only: a master who merely teaches in somebody else's school
    is not counted, because school.curator_user_id is the single
    place ownership lives (I-2 keeps the curator out of the membership
    table).
    """
    if not master_ids:
        return {}
    rows = (
        await session.execute(
            select(School.curator_user_id, func.count(School.id))
            .where(School.curator_user_id.in_(master_ids))
            .group_by(School.curator_user_id)
        )
    ).all()
    return dict(rows)


async def _students_counts_for_masters(
    master_ids: list[UUID],
    session: AsyncSession,
) -> dict[UUID, int]:
    """Map master_id -> all-time DISTINCT attended-student count, for a page.

    ONE bounded query regardless of page size (GROUP BY master_id via the
    Practice join). A student is counted once per master even if they
    attended several of that master's practices.
    """
    if not master_ids:
        return {}
    rows = (
        await session.execute(
            select(
                Practice.master_id,
                func.count(func.distinct(Booking.user_id)),
            )
            .select_from(Booking)
            .join(Practice, Booking.practice_id == Practice.id)
            .where(
                Practice.master_id.in_(master_ids),
                Booking.status == BookingStatus.ATTENDED.value,
            )
            .group_by(Practice.master_id)
        )
    ).all()
    return dict(rows)


async def _school_names_for_masters(
    master_ids: list[UUID],
    session: AsyncSession,
) -> dict[UUID, list[str]]:
    """Map master_id -> the names of his schools, for a page (BE-254): the
    ones he runs first, then the ones he teaches in, each part by name. One
    query. A master blocked in a school has no member row there, so the school
    is not his (SchoolBlock)."""
    if not master_ids:
        return {}
    owned = select(
        School.curator_user_id.label("master_id"),
        School.name.label("name"),
        literal(0).label("part"),
    ).where(School.curator_user_id.in_(master_ids))
    taught = (
        select(SchoolMember.user_id, School.name, literal(1))
        .join(School, School.id == SchoolMember.school_id)
        .where(
            SchoolMember.user_id.in_(master_ids),
            SchoolMember.kind == SchoolMemberKind.MASTER.value,
        )
    )
    both = union_all(owned, taught).subquery()
    rows = (
        await session.execute(
            select(both.c.master_id, both.c.name).order_by(
                both.c.part, func.lower(both.c.name), both.c.name,
            )
        )
    ).all()
    names: dict[UUID, list[str]] = {}
    for master_id, name in rows:
        names.setdefault(master_id, []).append(name)
    return names


def _in_school(school_id: UUID) -> ColumnElement[bool]:
    """The MasterProfile of the query runs this school or teaches in it -- the
    rule of _school_names_for_masters. Nobody is in a school that is gone."""
    owns = (
        select(School.id)
        .where(
            School.id == school_id,
            School.curator_user_id == MasterProfile.user_id,
        )
        .correlate(MasterProfile)
        .exists()
    )
    teaches = (
        select(SchoolMember.id)
        .where(
            SchoolMember.school_id == school_id,
            SchoolMember.user_id == MasterProfile.user_id,
            SchoolMember.kind == SchoolMemberKind.MASTER.value,
        )
        .correlate(MasterProfile)
        .exists()
    )
    return or_(owns, teaches)


def _master_clauses(
    *,
    q: str | None,
    direction: str | None,
    school_id: UUID | None,
) -> list[ColumnElement[bool]]:
    """The WHERE of the masters list but its tab (the status) -- for the page,
    its total and the tabs' counters alike."""
    clauses: list[ColumnElement[bool]] = []
    profile = MasterProfile.data["profile"]
    person = person_clause(
        q,
        phone=profile["phone"].astext,
        names=[MASTER_NAME],
    )
    if person is not None:
        clauses.append(person)
    if direction is not None:
        clauses.append(master_of_direction(direction))
    if school_id is not None:
        clauses.append(_in_school(school_id))
    return clauses


def _of_status(status: str) -> ColumnElement[bool]:
    return MasterProfile.data["account"]["status"].astext == status


async def list_masters(
    session: AsyncSession,
    *,
    limit: int = 20,
    offset: int = 0,
    # L-04 fix: type aligned with router Literal (P-11).
    status: Literal["pending", "verified", "rejected"] | None = None,
    q: str | None = None,
    direction: str | None = None,
    school_id: UUID | None = None,
) -> PaginatedMastersResponse:
    """List masters (users with MasterProfile), newest profile first, by
    status and the filters of _master_clauses.

    Joins User + MasterProfile. Filters by JSONB data.account.status.
    Sequential scan on master_profiles (small table, no GIN index for MVP).

    R8: the rich-card fields on AdminMasterListItem cost a bounded number of
    extra queries for the WHOLE page (practices, students, schools -- each
    GROUP BY master_id -- and the schools' names; no N+1). methods, phone and
    available_cents are free: they come off the rows already in hand.
    """
    clauses = _master_clauses(q=q, direction=direction, school_id=school_id)
    if status is not None:
        clauses.append(_of_status(status))

    total = (
        await session.execute(
            select(func.count(MasterProfile.user_id))
            .join(User, User.id == MasterProfile.user_id)
            .where(*clauses)
        )
    ).scalar_one()
    rows = (
        await session.execute(
            select(User, MasterProfile)
            .join(MasterProfile, User.id == MasterProfile.user_id)
            .where(*clauses)
            .order_by(MasterProfile.created_at.desc(), MasterProfile.user_id.desc())
            .limit(limit)
            .offset(offset)
        )
    ).all()

    master_ids = [user.id for user, _profile in rows]
    practices_by_master = await _practices_counts_for_masters(
        master_ids, session
    )
    students_by_master = await _students_counts_for_masters(
        master_ids, session
    )
    schools_by_master = await _schools_counts_for_masters(
        master_ids, session
    )
    school_names = await _school_names_for_masters(master_ids, session)

    items = [
        AdminMasterListItem(
            id=user.id,
            telegram_id=user.telegram_id,
            account_email=user.email,  # BE-273
            display_name=master_name_in(profile.data),
            first_name=user.first_name,
            last_name=user.last_name,
            avatar_url=user.avatar_url,
            role=str(user.role),
            is_active=user.is_active,
            master_status=profile.data.get("account", {}).get(
                "status", "unknown"
            ),
            methods=profile.data.get("profile", {}).get("methods", []),
            practices_count=practices_by_master.get(user.id, 0),
            students_count=students_by_master.get(user.id, 0),
            schools_count=schools_by_master.get(user.id, 0),
            available_cents=profile.available_cents,
            can_create_schools=master_can_create_schools(profile.data),
            telegram_username=telegram_username(
                (user.credentials or {}).get("telegram_username")
            ),
            phone=profile.data.get("profile", {}).get("phone"),
            school_names=school_names.get(user.id, []),
        )
        for user, profile in rows
    ]

    return PaginatedMastersResponse(
        items=items,
        total=total,
        limit=limit,
        offset=offset,
    )


async def count_masters(
    session: AsyncSession,
    *,
    q: str | None = None,
    direction: str | None = None,
    school_id: UUID | None = None,
) -> AdminMasterCounts:
    """The tabs of the masters list under its filters, one query."""

    def of(status: str) -> ColumnElement[int]:
        return func.count(MasterProfile.user_id).filter(_of_status(status))

    row = (
        await session.execute(
            select(
                func.count(MasterProfile.user_id).label("all"),
                of("pending").label("pending"),
                of("verified").label("verified"),
                of("rejected").label("rejected"),
            )
            .join(User, User.id == MasterProfile.user_id)
            .where(*_master_clauses(q=q, direction=direction, school_id=school_id))
        )
    ).one()
    return AdminMasterCounts(**row._mapping)


async def get_master_by_id(
    user_id: UUID,
    session: AsyncSession,
) -> AdminMasterDetail:
    """Fetch a single master by user_id, with profile detail (T3).

    Joins User + MasterProfile. Raises NotFoundError if the user has
    no MasterProfile (i.e. never applied). Carries the review-screen profile
    fields (methods / experience_years / bio) read from data.profile — additive
    over the F8-fix (W-1) list-item shape, no migration.

    Used by GET /api/v1/admin/masters/{user_id}.
    """
    stmt = (
        select(User, MasterProfile)
        .join(MasterProfile, User.id == MasterProfile.user_id)
        .where(User.id == user_id)
    )
    result = await session.execute(stmt)
    row = result.one_or_none()

    if row is None:
        raise NotFoundError("Master not found")

    user, profile = row
    prof = profile.data.get("profile", {})
    return AdminMasterDetail(
        id=user.id,
        telegram_id=user.telegram_id,
        account_email=user.email,  # BE-273
        first_name=user.first_name,
        last_name=user.last_name,
        avatar_url=user.avatar_url,
        role=str(user.role),
        is_active=user.is_active,
        master_status=profile.data.get("account", {}).get("status", "unknown"),
        methods=prof.get("methods", []),
        experience_years=prof.get("experience_years", 0),
        bio=prof.get("bio"),
        display_name=master_name_in(profile.data),
        # Batch H: additional admin-editable fields (email/phone admin-only,
        # not public).
        email=prof.get("email"),
        phone=prof.get("phone"),
        languages=prof.get("languages", []),
        # BE-137: what was sent, never a draft.
        documents=[
            admin_document(row)
            for row in await list_sent_documents(session, user.id)
        ],
        topic_ids=prof.get("topic_ids", []),
        gender=prof.get("gender"),
        # GT-15: inherited from AdminMasterListItem, so it has to be filled
        # here too -- left to its default the detail screen would report
        # "no right" for every master, including the ones who have it.
        can_create_schools=master_can_create_schools(profile.data),
        # BE-254: inherited as well, and filled here for the same reason.
        telegram_username=telegram_username(
            (user.credentials or {}).get("telegram_username")
        ),
        school_names=(await _school_names_for_masters([user.id], session)).get(
            user.id, [],
        ),
    )


# ---------------------------------------------------------------------------
# Explicit admin make-master (PROMPT №292)
# ---------------------------------------------------------------------------
# Distinct from the application-approval path (admin/masters verify_master):
# this is a direct admin grant from the all-users screen, with no prior
# application: create/re-verify a MasterProfile and set role=master.
# Additive JSONB, no migration. The setrole CLI makes no masters (BE-384):
# this button and the approval are the paths that do.

# String stub for master-profile fields left blank on an admin grant; the
# admin can edit them later.
_MAKE_MASTER_EDIT = "Отредактировать"


def _make_master_verification(admin: User, notes: str) -> dict:
    """A FRESH verification block for a make-master grant (BE-104, 2).

    The same shape verify_master writes: verified_by is the granting admin's
    id, and which make-master path it was goes into notes -- verified_by
    names a person, not a code path.
    """
    return {
        "verified_at": datetime.now(UTC).isoformat(),
        "verified_by": str(admin.id),
        "notes": notes,
    }


def _admin_make_master_data(name: str, admin: User) -> dict:
    """Verified MasterProfile.data for an explicit admin make-master grant.

    The shape of masters/service._build_data with account.status pre-set
    to 'verified'.
    `name` is the account's whole name (BE-351: with the surname). Blank
    profile fields are stubbed; the master/admin edits them later.
    The verification block names the granting admin (_make_master_verification).
    """
    now_iso = datetime.now(UTC).isoformat()
    return {
        "account": {
            "status": "verified",
            "applied_at": now_iso,
            "verification": _make_master_verification(
                admin, "master granted via admin make-master",
            ),
            "rejections": [],
        },
        "profile": {
            "display_name": name,
            "email": None,
            "phone": None,
            "bio": _MAKE_MASTER_EDIT,
            "methods": [],
            "experience_years": 0,
        },
        "availability": {"is_accepting": True, "note": None},
        "settings": {
            "auto_confirm_bookings": True,
            "max_participants_default": 20,
        },
        "stats": {
            "total_practices": 0,
            "total_participants": 0,
            "avg_rating": None,
        },
        "seed": {"source": "admin_make_master", "granted_at": now_iso},
    }


async def make_master(
    user_id: UUID,
    admin: User,
    session: AsyncSession,
) -> MasterProfile:
    """Explicitly promote a user to master (admin button, PROMPT №292).

    If the user has no MasterProfile, create a verified one; if a
    non-verified profile exists, re-verify it in place; then set role=master
    and clear any switched-away-admin marker (R-1,
    credentials_without_admin_home). This is an EXPLICIT admin grant, distinct
    from verify_master (the application-approval path).

    Idempotent-reject: a user who is already a master -> 409 (already_master).
    The new profile takes the account's name; an account without one -> 409
    (account_name_missing, BE-127): a master is never nameless.
    Write session (get_db_session); the caller flushes (P-01, no commit here).

    BE-85: the users row is taken FOR NO KEY UPDATE first (after the admin
    roster lock, BE-202) and the already_master check reads it under that
    lock; the profile comes
    after it (app/core/lock_order.py, 4).

    BE-104: the profile is taken FOR UPDATE, not read. It used to be a
    plain session.get: verify_master / reject_master / apply_for_master
    hold the PROFILE (not the users row), so each of them and this
    function passed its own guard on one pending profile -- the person
    got master.verified twice (or master.rejected and master.verified for
    one application), and this function's stale copy overwrote what the
    other had written (verify_master's verification block and
    can_create_schools). Under the lock it waits, then reads the committed
    status: had_master is true after a verify that won the race, and the
    notification goes once. populate_existing: a locking SELECT does not
    refresh an instance the identity map already holds. No caller loads
    this profile into the session first today, so it is a belt for the
    next one, not a property the suite can turn red.

    master.verified (BE-104) goes ONLY when not had_master -- the same
    transition condition as announce_pending_master_offers below.

    BE-202: this path drops the admin capability of whoever holds it (role
    master, marker cleared), so it takes the admin roster lock first and
    refuses the last holder with 409 last_admin before writing anything --
    users/service.py, THE ADMIN ROSTER.
    """
    await take_admin_roster_lock(session)
    user = await lock_user_row(session, user_id)
    if user is None:
        raise NotFoundError("User not found")

    if user.role == UserRole.MASTER:
        raise ConflictError(
            message="User is already a master", code="already_master"
        )

    # Phase 6 / T0: admin capability BEFORE any write -- the role flip
    # and the cleared marker below ARE the drop. BE-202: the last holder
    # is refused here, while nothing is written yet.
    had_admin = (
        user.role == UserRole.ADMIN.value or has_admin_home(user.credentials)
    )
    if had_admin:
        await refuse_last_admin_drop(session, user)

    profile = (
        await session.execute(
            select(MasterProfile)
            .where(MasterProfile.user_id == user_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).scalar_one_or_none()
    # Phase 6 / T0: master capability BEFORE this grant -- an approved
    # applicant who never self-switched arrives here already verified
    # (capability held, no delta); everyone else gains it below.
    had_master = (
        profile is not None
        and (profile.data or {}).get("account", {}).get("status") == "verified"
    )
    if profile is None:
        name = full_name(user.first_name, user.last_name)
        if not name:
            raise ConflictError(
                "The account has no name: the person writes one in the "
                "profile first",
                code="account_name_missing",
            )
        profile = MasterProfile(
            user_id=user_id, data=_admin_make_master_data(name, admin)
        )
        session.add(profile)
    else:
        status = (profile.data or {}).get("account", {}).get("status")
        if status != "verified":
            # Re-verify an existing pending/rejected/cancelled_by_user/
            # suspended profile in place. The verification block is ASSIGNED,
            # not setdefault-ed (BE-104, 2): a pending/rejected profile carries
            # an explicit "verification": None (_build_data), which setdefault
            # kept, and a suspended one carries the block of an EARLIER
            # verification, which setdefault kept too -- another admin, another
            # date. No verification history is kept: the old block goes.
            data = copy.deepcopy(profile.data or {})
            acct = data.setdefault("account", {})
            acct["status"] = "verified"
            acct["verification"] = _make_master_verification(
                admin, "re-verified via admin make-master",
            )
            data.setdefault("availability", {})["is_accepting"] = True
            profile.set_jsonb("data", data)

    # Set role=master and clear the switched-away-admin marker (R-1): an
    # authoritative role change makes this the account's home role.
    # had_admin was read above, before the first write.
    user.role = UserRole.MASTER.value
    cleared = credentials_without_admin_home(user.credentials)
    if cleared != (user.credentials or {}):
        user.set_jsonb("credentials", cleared)

    # Phase 6 / T0: project both capability deltas into the comms
    # contact book, same transaction (ID-2). Master: only when the
    # profile was not verified before (see had_master above). Admin:
    # role is master now and the marker is gone -> capability is False;
    # emit iff it was held.
    await sync_membership_delta(
        session, user, group_key=GROUP_MASTERS, had=had_master, has=True
    )
    await sync_membership_delta(
        session, user, group_key=GROUP_ADMINS, had=had_admin, has=False
    )

    # BE-59: master capability gained HERE (not held before -- had_master)
    # is a verification like verify_master's, so every school waiting for
    # it asks "yes / no". An approved applicant who never self-switched
    # arrives verified already and was announced (and told, BE-104) by
    # verify_master then. The profile is held FOR UPDATE since it was
    # loaded (or, freshly created, by its INSERT, flushed by the autoflush
    # in front of the call) -- profile before offers
    # (app/core/lock_order.py, 3). BE-104: the person is told before the
    # schools ask.
    if not had_master:
        await emit_master_verified(session, user_id)
        await announce_pending_master_offers(user_id, session)

    logger.info(
        "admin_make_master",
        admin_id=str(admin.id),
        user_id=str(user_id),
    )
    return profile
