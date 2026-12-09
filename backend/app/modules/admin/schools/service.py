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
# its practices are paid (BE-302, set_school_share).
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

from uuid import UUID

from sqlalchemy import Select, case, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.sql.elements import ColumnElement

from app.core.audit import record_audit
from app.core.config import settings
from app.core.exceptions import NotFoundError, VeloError
from app.modules.admin.schools.schemas import (
    AdminSchoolCuratorRef,
    AdminSchoolListItem,
    PaginatedAdminSchoolsResponse,
    SchoolShareResponse,
    SetSchoolClosedResponse,
)
from app.modules.bookings.models import Booking, BookingStatus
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
) -> PaginatedAdminSchoolsResponse:
    """Every school, active or frozen, with its counters.

    No status filter and no hidden exclusion: a frozen school is reported
    with is_active=false rather than dropped, because the admin looking at
    this list is the person who has to explain why it went quiet.
    """
    total = (
        await session.execute(
            select(func.count()).select_from(School)
        )
    ).scalar_one()

    rows = (
        await session.execute(_base_query().limit(limit).offset(offset))
    ).all()
    items = await _items(rows, session)
    return PaginatedAdminSchoolsResponse(
        items=items,
        total=total,
        limit=limit,
        offset=offset,
    )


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
    await session.flush()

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

    The school row is locked for the write. The share and the platform's
    (the passport's PLATFORM_SHARE_PERCENT) are at most 100 together,
    checked before anything else -- the same share again included: a share
    the passport has since outgrown is refused again, not confirmed. The
    same share again then writes nothing, no audit either.

    It reaches the purchases made from now on (payments/purchase.py takes
    the share into each purchase); a purchase already made keeps its own.
    """
    school = await session.get(School, school_id, with_for_update=True)
    if school is None:
        raise NotFoundError("School not found", code="school_not_found")
    platform = settings.platform_share_percent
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
