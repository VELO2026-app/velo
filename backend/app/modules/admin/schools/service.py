# =============================================================================
# VELO Backend -- Admin Schools Service (P4, GT-9)
# =============================================================================
#
# Oversight of every school on the platform. There is no create, no rename
# and no delete here by decision (TZ 1, Q-ADMINDEL): a school belongs to its
# curator, and an admin who could rename or dissolve one would be a second
# owner nobody agreed to. TWO writes, taken on purpose (owner 07.12), the
# platform's decisions about a school, not the curator's about his school:
# whether it is CLOSED (BE-247, set_school_closed), and its SHARE of what
# its practices are paid (BE-302, set_school_share). A closed school, a
# company, holds a third (BE-317, set_school_session_limit): how many
# consultations it pays per employee and period; opening the school clears
# it.
#
# THE READS (BE-331): the list, searched and filtered -- by kind (a company
# is a closed school) and by is_active -- and one school by id, in the shape
# of the list's row, built by the same _items.
#
# ON THE DUPLICATED PREDICATE. _verified_profile_exists in
# app/modules/schools/service.py answers exactly the question
# _profile_verified below answers, and this module deliberately does NOT
# import it: the underscore is not decoration, and reaching across a module
# boundary for a private helper would tie the admin panel to the internals
# of schools for good. The twin is named here so the next reader
# finds both and knows the copy is a decision rather than an oversight.
#
# Inside THIS file the predicate is written once and applied twice -- to the
# curator for is_active and to the members for masters_count. A copy across
# the boundary is a considered trade; a copy in the same file would just be
# sloppiness.
# =============================================================================

from datetime import date
from uuid import UUID

from sqlalchemy import Select, case, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.sql.elements import ColumnElement

from app.core.audit import record_audit
from app.core.exceptions import ConflictError, NotFoundError, VeloError
from app.core.instance_settings import read_instance_settings
from app.modules.admin.schools.schemas import (
    AdminSchoolCuratorRef,
    AdminSchoolKind,
    AdminSchoolListItem,
    PaginatedAdminSchoolsResponse,
    PaginatedSessionLimitEmployees,
    SchoolSessionLimitResponse,
    SchoolShareResponse,
    SessionLimitEmployee,
    SessionLimitUsageResponse,
    SetSchoolClosedResponse,
)
from app.modules.bookings.models import Booking, BookingStatus
from app.modules.company_limits.service import (
    period_days,
    remaining_of,
    used_sessions,
)
from app.modules.masters.models import MasterProfile
from app.modules.practices.models import Practice
from app.modules.schools.models import School, SchoolMember, SchoolMemberKind
from app.modules.users.helpers import display_name
from app.modules.users.models import User

_MEMBER_KIND_MASTER = "master"
_MEMBER_KIND_STUDENT = "student"


def _profile_verified(user_id_col: ColumnElement) -> ColumnElement[bool]:
    """Correlated EXISTS: this user has a verified MasterProfile right now.

    Projects user_id rather than id -- MasterProfile has no surrogate key,
    its PRIMARY KEY *is* user_id (masters/models.py), and reaching for
    MasterProfile.id raises AttributeError while the query is being built,
    i.e. inside the request.

    Twin: schools/service.py::_verified_profile_exists. Same question,
    same JSONB path, deliberately not shared -- see this module's header.
    """
    return (
        select(MasterProfile.user_id)
        .where(
            MasterProfile.user_id == user_id_col,
            MasterProfile.data["account"]["status"].as_string() == "verified",
        )
        .exists()
    )


async def _member_counts(
    school_ids: list[UUID], session: AsyncSession,
) -> dict[UUID, tuple[int, int]]:
    """(masters_count, students_count) for a page of schools in ONE query.

    One statement for the whole page rather than one per school -- the shape
    _practices_counts_for_masters uses next door, and the lesson the curator
    line has now paid for twice.

    masters_count applies the visibility rule (I-4): a member whose master
    profile lapsed stops being counted while their row stays put, which is
    what the school's own page reports too.
    """
    if not school_ids:
        return {}

    visible_master = (
        SchoolMember.kind == _MEMBER_KIND_MASTER
    ) & _profile_verified(SchoolMember.user_id)

    rows = (
        await session.execute(
            select(
                SchoolMember.school_id,
                func.coalesce(
                    func.sum(case((visible_master, 1), else_=0)), 0
                ),
                func.coalesce(
                    func.sum(
                        case(
                            (
                                SchoolMember.kind
                                == _MEMBER_KIND_STUDENT,
                                1,
                            ),
                            else_=0,
                        )
                    ),
                    0,
                ),
            )
            .where(SchoolMember.school_id.in_(school_ids))
            .group_by(SchoolMember.school_id)
        )
    ).all()

    return {gid: (int(masters), int(students)) for gid, masters, students in rows}


def _base_query() -> Select:
    """Schools joined to their curators, newest first.

    created_at DESC matches every other admin listing that has a natural
    time order (masters, participants, promos, reports, users) -- read from
    their bodies, not assumed. The id tie-break is not decoration: without
    it two schools created in the same millisecond could swap places between
    two pages of the same listing, and a row would be shown twice or not at
    all.
    """
    return (
        select(School, User)
        .join(User, User.id == School.curator_user_id)
        .order_by(School.created_at.desc(), School.id)
    )


def _telegram_username(credentials: dict | None) -> str | None:
    """The curator's Telegram username as users.credentials holds it (auth/
    service.py upsert_user_on_login writes what Telegram gave): trimmed,
    without "@"; null when absent, blank or not a string -- read as
    support/service.py reads it."""
    username = (credentials or {}).get("telegram_username")
    if not isinstance(username, str):
        return None
    username = username.strip().lstrip("@").strip()
    return username or None


def _curator_full_name() -> ColumnElement[str]:
    """ "first last" of the curator, as the school's roster searches its
    people (schools/service.py, the member and roster lists). A curator
    with no name is shown as display_name's placeholder, and is not found
    by that word: the placeholder is not in the row."""
    return func.concat(
        func.coalesce(User.first_name, ""),
        " ",
        func.coalesce(User.last_name, ""),
    )


def _filters(
    *,
    search: str | None,
    kind: AdminSchoolKind | None,
    is_active: bool | None,
) -> list[ColumnElement[bool]]:
    """The WHERE of the list (BE-331), for the page and its total alike.

    search -- trimmed; empty or blank is no search. Case-insensitive, a
    part of the school's name OR of the curator's name; %, _ and the escape
    character are matched as themselves (autoescape), not as wildcards.
    kind -- a company is a closed school (BE-247). is_active -- the same
    _profile_verified of the curator that _items reports is_active with,
    written once in this file (header).
    """
    clauses: list[ColumnElement[bool]] = []
    needle = (search or "").strip()
    if needle:
        clauses.append(
            or_(
                School.name.icontains(needle, autoescape=True),
                _curator_full_name().icontains(needle, autoescape=True),
            )
        )
    if kind is not None:
        clauses.append(School.is_closed.is_(kind == AdminSchoolKind.COMPANY))
    if is_active is not None:
        verified = _profile_verified(School.curator_user_id)
        clauses.append(verified if is_active else ~verified)
    return clauses


async def _items(rows, session: AsyncSession) -> list[AdminSchoolListItem]:
    """The list items of (School, curator) rows, with their counters."""
    school_ids = [school.id for school, _curator in rows]
    counts = await _member_counts(school_ids, session)
    active_ids = set(
        (
            await session.execute(
                select(School.id).where(
                    School.id.in_(school_ids),
                    _profile_verified(School.curator_user_id),
                )
            )
        )
        .scalars()
        .all()
    )
    return [
        AdminSchoolListItem(
            id=school.id,
            name=school.name,
            curator=AdminSchoolCuratorRef(
                user_id=curator.id,
                display_name=display_name(
                    curator.first_name, curator.last_name
                ),
                telegram_username=_telegram_username(curator.credentials),
            ),
            masters_count=counts.get(school.id, (0, 0))[0],
            students_count=counts.get(school.id, (0, 0))[1],
            is_active=school.id in active_ids,
            is_closed=school.is_closed,
            created_at=school.created_at,
        )
        for school, curator in rows
    ]


async def list_schools_for_admin(
    session: AsyncSession,
    *,
    limit: int = 20,
    offset: int = 0,
    search: str | None = None,
    kind: AdminSchoolKind | None = None,
    is_active: bool | None = None,
) -> PaginatedAdminSchoolsResponse:
    """Every school, active or frozen, with its counters.

    No hidden exclusion: a frozen school is reported with is_active=false
    rather than dropped, because the admin looking at this list is the
    person who has to explain why it went quiet. The filters (BE-331) are
    the admin's own choice -- search, kind, is_active (_filters) -- and
    total counts the schools that pass them, not every school.
    """
    clauses = _filters(search=search, kind=kind, is_active=is_active)
    total = (
        await session.execute(
            select(func.count(School.id))
            .join(User, User.id == School.curator_user_id)
            .where(*clauses)
        )
    ).scalar_one()

    rows = (
        await session.execute(
            _base_query().where(*clauses).limit(limit).offset(offset)
        )
    ).all()
    items = await _items(rows, session)
    return PaginatedAdminSchoolsResponse(
        items=items,
        total=total,
        limit=limit,
        offset=offset,
    )


async def get_school_for_admin(
    school_id: UUID, session: AsyncSession,
) -> AdminSchoolListItem:
    """One school or company by id, active or frozen (BE-331): the list's
    row, built by the same _items, so the two cannot disagree about the
    same school. 404 school_not_found."""
    row = (
        await session.execute(_base_query().where(School.id == school_id))
    ).one_or_none()
    if row is None:
        raise NotFoundError("School not found", code="school_not_found")
    (item,) = await _items([row], session)
    return item


async def set_school_closed(
    school_id: UUID,
    is_closed: bool,
    admin: User,
    session: AsyncSession,
) -> SetSchoolClosedResponse:
    """Close or open a school (BE-247). The school row is locked for the
    write; closing a closed school or opening an open one changes nothing
    and is not an error.

    bookings_outside counts what closing leaves behind: confirmed, future
    bookings of this school's students on practices that are not this
    school's (outside any school, or another school's). They stay -- a
    booking already held is not taken away (policy B) -- the students just
    cannot make new ones there.
    """
    school = await session.get(School, school_id, with_for_update=True)
    if school is None:
        raise NotFoundError("School not found")
    was_closed = school.is_closed
    school.is_closed = is_closed
    # BE-317: opening a school clears its session limit (owner 10.12) -- an
    # open school is no company, and a school closed again has none until
    # an admin sets one. Under the same lock, in the same flush:
    # ck_school_session_limit_closed refuses an open school with a limit.
    cleared = _limit_of(school) if not is_closed else None
    if cleared is not None:
        school.session_limit = None
        school.session_limit_period = None
    await session.flush()
    if cleared is not None:
        await _audit_session_limit(
            session, admin, school_id, cleared, None, reason="school_opened",
        )

    bookings_outside = 0
    if is_closed:
        students = select(SchoolMember.user_id).where(
            SchoolMember.school_id == school_id,
            SchoolMember.kind == SchoolMemberKind.STUDENT.value,
        )
        bookings_outside = (
            await session.execute(
                select(func.count(Booking.id))
                .join(Practice, Practice.id == Booking.practice_id)
                .where(
                    Booking.user_id.in_(students),
                    Booking.status == BookingStatus.CONFIRMED.value,
                    Practice.scheduled_at > func.now(),
                    or_(
                        Practice.school_id.is_(None),
                        Practice.school_id != school_id,
                    ),
                )
            )
        ).scalar_one()

    await record_audit(
        event="school_closed_set",
        actor_id=admin.id,
        actor_type="admin",
        target_type="school",
        target_id=school_id,
        data={
            "is_closed": is_closed,
            "was_closed": was_closed,
            "bookings_outside": bookings_outside,
        },
        session=session,
    )
    curator = await session.get(User, school.curator_user_id)
    (item,) = await _items([(school, curator)], session)
    return SetSchoolClosedResponse(school=item, bookings_outside=bookings_outside)


async def set_school_share(
    school_id: UUID,
    share_percent: int,
    admin: User,
    session: AsyncSession,
) -> SchoolShareResponse:
    """Set the school's share of its paid practices (BE-302).

    The share and the platform's (the instance's settings, BE-360) are at
    most 100 together, checked before anything else -- the same share again
    included. The same share again then writes nothing, no audit either.

    Locks, in the order of every writer of the two (ruling 36.1): the row of
    the instance's settings FOR SHARE, then the school FOR UPDATE. The
    platform's share cannot change until this commits -- its writer takes
    the settings FOR UPDATE and checks every school
    (admin/settings/service.py) -- so the share written here is checked
    against the platform's share that stands.

    It reaches the purchases made from now on (payments/purchase.py takes
    the share into each purchase); a purchase already made keeps its own.
    """
    instance = await read_instance_settings(session, lock="share")
    school = await session.get(School, school_id, with_for_update=True)
    if school is None:
        raise NotFoundError("School not found", code="school_not_found")
    platform = instance.platform_share_percent
    if share_percent + platform > 100:
        raise VeloError(
            f"The school's share and the platform's ({platform}%) are "
            "over 100% together",
            code="share_over_100",
            status_code=422,
        )
    was = school.share_percent
    if share_percent != was:
        school.share_percent = share_percent
        await session.flush()
        await record_audit(
            event="school_share_set",
            actor_id=admin.id,
            actor_type="admin",
            target_type="school",
            target_id=school_id,
            data={
                "share_percent": share_percent,
                "was_share_percent": was,
                "platform_share_percent": platform,
            },
            session=session,
        )
    return SchoolShareResponse(
        school_id=school_id,
        share_percent=share_percent,
        platform_share_percent=platform,
    )


# -- The session limit of a company (BE-317) --


def _limit_of(school: School) -> dict | None:
    """The school's limit as the audit writes it; None -- no limit."""
    if school.session_limit is None:
        return None
    return {
        "session_limit": school.session_limit,
        "period": school.session_limit_period,
    }


async def _audit_session_limit(
    session: AsyncSession,
    admin: User,
    school_id: UUID,
    was: dict | None,
    now: dict | None,
    *,
    reason: str | None = None,
) -> None:
    """school_session_limit_set {from, to} -- the one kind of event of a
    limit's history: set, changed, removed by an admin, cleared by the
    opening of the school (reason school_opened)."""
    data: dict = {"from": was, "to": now}
    if reason is not None:
        data["reason"] = reason
    await record_audit(
        event="school_session_limit_set",
        actor_id=admin.id,
        actor_type="admin",
        target_type="school",
        target_id=school_id,
        data=data,
        session=session,
    )


async def _closed_school(
    session: AsyncSession, school_id: UUID, *, lock: bool,
) -> School:
    """The school of a session limit: 404 school_not_found; an open school
    is no company, 409 school_not_closed."""
    school = await session.get(School, school_id, with_for_update=lock)
    if school is None:
        raise NotFoundError("School not found", code="school_not_found")
    if not school.is_closed:
        raise ConflictError(
            "An open school is no company: it has no session limit",
            code="school_not_closed",
        )
    return school


async def set_school_session_limit(
    school_id: UUID,
    session_limit: int | None,
    period: str | None,
    admin: User,
    session: AsyncSession,
) -> SchoolSessionLimitResponse:
    """Set, change or remove the company's session limit (BE-317).

    The pair is both or neither, 422 limit_period_mismatch, before
    anything else. The school row is locked for the write, the lock its
    opening takes (set_school_closed): a limit and an opening never pass
    each other. The same limit
    again writes nothing, no audit either. It reaches the bookings made
    from now on (company_limits/service.py); a booking made keeps what it
    was decided.
    """
    if (session_limit is None) != (period is None):
        raise VeloError(
            "A session limit and its period are set together or removed "
            "together",
            code="limit_period_mismatch",
            status_code=422,
        )
    school = await _closed_school(session, school_id, lock=True)
    was = _limit_of(school)
    if (school.session_limit, school.session_limit_period) != (
        session_limit,
        period,
    ):
        school.session_limit = session_limit
        school.session_limit_period = period
        await session.flush()
        await _audit_session_limit(
            session, admin, school_id, was, _limit_of(school),
        )
    return SchoolSessionLimitResponse(
        school_id=school_id, session_limit=session_limit, period=period,
    )


async def get_school_session_limit(
    school_id: UUID,
    on: date,
    session: AsyncSession,
    *,
    limit: int,
    offset: int,
) -> SessionLimitUsageResponse:
    """The company's limit and its employees' use of it in the period of
    the day `on` (BE-317).

    The employees are the school's students now, and those who are not any
    more but hold a seat of the period (is_student false) -- by name. used
    is what the count gives, above the limit included (company_limits/
    service.py used_sessions, KNOWN CEILING); remaining is never below 0.
    Without a limit there is no period: its bounds and the counts are null.
    """
    school = await _closed_school(session, school_id, lock=False)
    students = select(SchoolMember.user_id).where(
        SchoolMember.school_id == school_id,
        SchoolMember.kind == SchoolMemberKind.STUDENT.value,
    )
    first = last = None
    used: dict[UUID, int] = {}
    if school.session_limit is not None:
        first, last = period_days(school.session_limit_period, on)
        used = await used_sessions(session, school_id, first, last)
    student_ids = set((await session.execute(students)).scalars().all())
    ids = student_ids | set(used)
    total = len(ids)
    rows = (
        await session.execute(
            select(User.id, User.first_name, User.last_name)
            .where(User.id.in_(ids))
            .order_by(User.first_name, User.last_name, User.id)
            .limit(limit)
            .offset(offset)
        )
    ).all() if ids else []
    items = [
        SessionLimitEmployee(
            user_id=row.id,
            display_name=display_name(row.first_name, row.last_name),
            is_student=row.id in student_ids,
            used=used.get(row.id, 0) if school.session_limit is not None else None,
            remaining=(
                remaining_of(school.session_limit, used.get(row.id, 0))
                if school.session_limit is not None
                else None
            ),
        )
        for row in rows
    ]
    return SessionLimitUsageResponse(
        school_id=school_id,
        session_limit=school.session_limit,
        period=school.session_limit_period,
        period_start=first,
        period_end=last,
        employees=PaginatedSessionLimitEmployees(
            items=items, total=total, limit=limit, offset=offset,
        ),
    )
