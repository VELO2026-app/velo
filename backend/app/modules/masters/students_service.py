# =============================================================================
# VELO Backend -- Master Students Service (E5)
# =============================================================================
#
# Read-only CRM aggregate over bookings + practices + diary.
#
# LIST (GET /masters/me/students) -- "Мои ученики": a "student" here is a
# user with >= 1 ATTENDED booking on a practice owned by this master
# (owner-ruled, PROMPT №609: kept deliberately narrow, NOT unified with
# DETAIL below -- the two lists mean different things on purpose), PLUS --
# owner's ruling 54, 15.12 -- a user who joined by this master's link into
# his students (MasterStudentJoin, BE-370): he is on the list with 0
# practices. Nothing else of №609 moved: a cancelled booking, a
# conversation, a waitlist entry still put nobody here. Each person is one
# row whichever source or both; practices_count = number of attended
# practices (0 for a join without any). needs_attention = the
# student's MOST RECENT feedback on this master's practices is in the
# attention zones (rating <= ATTENTION_RATING_MAX, i.e. 1-4 -- BE-77),
# computed for the current page only via
# one DISTINCT ON query. Optional case-insensitive name search;
# offset/limit pagination.
#
# DETAIL (GET /masters/me/students/{id}) -- "Профиль ученика": the gate is
# groups_service.has_master_link(INTERNAL) (BE-46 FIX) -- the derived
# "Ученики" list's own sources (any booking, a conversation, a waitlist
# entry, a custom group) plus this master's own block marked
# blocked_with_link -- not ATTENDED-only. practices_count + hours
# (attended duration summed / 60),
# satisfaction_pct (round(avg(rating)*10) over the student's feedbacks on
# this master's practices), and the newest recent_checkins / feedbacks
# stay attended/feedback-only and degrade to honest zeros/empty for
# someone admitted with no attended history. 404 only for someone this
# master has no relationship to at all -- see get_master_student_detail's
# own docstring. email + companies (BE-397): the client's confirmed email
# and companies, under the instance's setting and only for one who has
# booked with this master -- bookings/client_contacts.py, the rule shared
# with the participants of a session; a card opened by a wider link shows
# null and [].
#
# SESSION RULES:
#   Read-only -- callers pass get_db_reader. No commit (P-01).
# =============================================================================

from uuid import UUID

import structlog
from sqlalchemy import func, select, union
from sqlalchemy.dialects.postgresql import distinct_on
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.exceptions import NotFoundError
from app.modules.bookings.client_contacts import client_contacts
from app.modules.bookings.models import Booking, BookingStatus
from app.modules.diary.insights_service import ATTENTION_RATING_MAX
from app.modules.diary.models import Checkin, Feedback
from app.modules.masters.groups_models import MasterStudent, MasterStudentJoin
from app.modules.masters.groups_service import MasterLinkAction, has_master_link
from app.modules.practices.models import Practice
from app.modules.users.helpers import display_name
from app.modules.users.models import User

logger = structlog.get_logger()

# Cap on the recent_checkins / feedbacks lists on the detail screen.
_RECENT_LIMIT = 10


async def _needs_attention_map(
    master_id: UUID,
    student_ids: list[UUID],
    session: AsyncSession,
) -> dict[UUID, bool]:
    """Map student_id -> whether their latest feedback needs attention.

    "Needs attention" is rating <= ATTENTION_RATING_MAX (1-4, zones bad and
    low -- diary.insights_service, BE-77).

    One DISTINCT ON query: ordering by (user_id, created_at DESC) makes the
    first row per user the most recent feedback. Only the current page of
    student ids is scanned. Students with no feedback are absent (default
    False at the call site).
    """
    if not student_ids:
        return {}

    stmt = (
        select(Feedback.user_id, Feedback.rating)
        .join(Practice, Feedback.practice_id == Practice.id)
        .where(
            Practice.master_id == master_id,
            Feedback.user_id.in_(student_ids),
        )
        .ext(distinct_on(Feedback.user_id))
        .order_by(Feedback.user_id, Feedback.created_at.desc())
    )
    rows = (await session.execute(stmt)).all()
    return {
        user_id: rating <= ATTENTION_RATING_MAX for user_id, rating in rows
    }


def my_students_select(master_id: UUID):
    """THE definition of «Мои ученики» (№609 + owner's ruling 54): the ids
    of the people who attended a practice of this master, and of those who
    joined by his link into his students -- one row each (UNION).

    Read by the list below and by the one other reader of the same
    question, the choice of the addressee of a «Личная» (BE-368,
    practices/one_on_one_service.py, owner's ruling 54: the addressee is
    chosen from this list) -- one definition, no second copy."""
    return union(
        select(Booking.user_id.label("user_id"))
        .join(Practice, Booking.practice_id == Practice.id)
        .where(
            Practice.master_id == master_id,
            Booking.status == BookingStatus.ATTENDED.value,
        ),
        select(MasterStudentJoin.student_user_id).where(
            MasterStudentJoin.master_id == master_id,
        ),
    )


async def is_my_student(
    master_id: UUID, user_id: UUID, session: AsyncSession,
) -> bool:
    """Is `user_id` on this master's «Мои ученики» (my_students_select)."""
    people = my_students_select(master_id).subquery()
    return (
        await session.execute(
            select(people.c.user_id).where(people.c.user_id == user_id).limit(1)
        )
    ).first() is not None


async def list_master_students(
    master_id: UUID,
    session: AsyncSession,
    *,
    search: str | None = None,
    limit: int = 20,
    offset: int = 0,
) -> tuple[list[dict], int]:
    """List the master's students: those who attended a practice of his,
    plus those who joined by his link (owner's ruling 54, module header).

    Returns (items, total). Each item is a dict ready for StudentListItem.
    """
    attended = (
        select(Booking.user_id.label("user_id"), func.count(Booking.id).label("n"))
        .join(Practice, Booking.practice_id == Practice.id)
        .where(
            Practice.master_id == master_id,
            Booking.status == BookingStatus.ATTENDED.value,
        )
        .group_by(Booking.user_id)
    ).subquery()
    # The people: the attended ones and the joined ones, one row each (the
    # UNION dedups, my_students_select); the count comes from `attended`
    # alone.
    people = my_students_select(master_id).subquery()
    practices_count = func.coalesce(attended.c.n, 0)
    base = (
        select(User, practices_count.label("practices_count"))
        .select_from(people)
        .join(User, User.id == people.c.user_id)
        .outerjoin(attended, attended.c.user_id == User.id)
    )

    if search:
        full_name = func.concat(
            func.coalesce(User.first_name, ""),
            " ",
            func.coalesce(User.last_name, ""),
        )
        base = base.where(full_name.ilike(f"%{search}%"))

    # Total = number of distinct students (drop ordering for the count).
    total = (
        await session.execute(
            select(func.count()).select_from(base.order_by(None).subquery())
        )
    ).scalar_one()

    # Most practices first, then a stable tiebreaker.
    rows = (
        await session.execute(
            base.order_by(practices_count.desc(), User.id)
            .limit(limit)
            .offset(offset)
        )
    ).all()

    page_ids = [user.id for user, _count in rows]
    attention = await _needs_attention_map(master_id, page_ids, session)

    items = [
        {
            "id": user.id,
            "name": display_name(user.first_name, user.last_name),
            "avatar_url": user.avatar_url,
            "practices_count": count,
            "needs_attention": attention.get(user.id, False),
        }
        for user, count in rows
    ]

    return items, total


async def get_master_student_detail(
    master_id: UUID,
    student_id: UUID,
    session: AsyncSession,
) -> dict:
    """Per-student aggregate for the detail screen.

    Returns a dict ready for StudentDetailResponse.

    Raises:
        NotFoundError: when `student_id` has no link to this master
            (has_master_link, INTERNAL -- BE-46 FIX below) -- the same 404,
            after the same single query, as for an id with no user behind it.

    practices_count/hours/satisfaction_pct/recent_checkins/feedbacks below
    are STILL attended-only / feedback-only, unchanged -- widening the
    GATE does not widen what these mean. For someone admitted via the
    group-membership branch with zero bookings at all, every aggregate
    below degrades to its own honest empty value (count=0 via COALESCE/
    a grouping-less COUNT, satisfaction_pct=None, both lists=[]) rather
    than crashing or fabricating history -- none of these queries assumed
    at least one row existed.

    T24-20 (PROMPT №638): the profile opens for a master's OWN blocked
    student too, showing "Разблокировать" instead of "Заблокировать" at the
    bottom -- the only place the frontend lifts a block. A ruling about
    this screen only: the derived "Ученики" list still excludes blocked
    students (_derived_students_base, MasterStudent.blocked_at IS NULL),
    and so does every practice-visibility check.

    BE-46 FIX (Dispatcher, 2026-10-31): the gate is has_master_link
    (INTERNAL) -- the derived list's four sources WITHOUT its blocked
    exclusion, plus this master's block marked blocked_with_link. The gate
    it replaced admitted ANY own blocked row through a separate query, so
    a block (or a tag) written before BE-46 on a guessed id opened that
    person's name and avatar. Now such a row answers exactly like a
    missing user: the same 404, after the same single query. A lawful
    block stays open even when the block removed the only link -- the
    group membership -- because block_student marks it. blocked_at is
    read only once the gate has passed.
    """
    if not await has_master_link(
        master_id, student_id, session, action=MasterLinkAction.INTERNAL,
    ):
        raise NotFoundError("Student not found")
    # BE-185: the gate of POST /masters/me/groups/{id}/members, asked as a
    # question instead of enforced. The dossier opens on the wider INTERNAL
    # link, so this is how the screen tells a contact it may put into a group
    # from one that would get the 404. Same function, same action as
    # add_group_member -- a second copy of the rule is how the button and the
    # endpoint would drift apart. The POST still checks for itself.
    can_add_to_group = await has_master_link(
        master_id, student_id, session, action=MasterLinkAction.GRANT_ACCESS,
    )
    blocked_at = await session.scalar(
        select(MasterStudent.blocked_at).where(
            MasterStudent.master_id == master_id,
            MasterStudent.student_user_id == student_id,
            MasterStudent.blocked_at.is_not(None),
        )
    )

    # practices_count + attended duration in one pass. Deliberately STILL
    # ATTENDED-only (see the docstring above) -- a widened-gate student
    # with no attended booking correctly gets practices_count=0/hours=0
    # here, not an error: COUNT/COALESCE(SUM) over zero matching rows in
    # a non-grouped aggregate still returns one row of zeros, never no
    # rows at all.
    practices_count, total_minutes = (
        await session.execute(
            select(
                func.count(Booking.id),
                func.coalesce(func.sum(Practice.duration_minutes), 0),
            )
            .join(Practice, Booking.practice_id == Practice.id)
            .where(
                Practice.master_id == master_id,
                Booking.user_id == student_id,
                Booking.status == BookingStatus.ATTENDED.value,
            )
        )
    ).one()

    # Identity for the detail header — same source as the list (StudentListItem):
    # the student's User record. Guaranteed present (the booking FK references it).
    student = await session.get(User, student_id)
    name = display_name(
        student.first_name if student else None,
        student.last_name if student else None,
    )
    avatar_url = student.avatar_url if student is not None else None

    hours = round(total_minutes / 60, 1)

    # satisfaction_pct = round(avg(rating) * 10); null when no feedback.
    avg_rating = (
        await session.execute(
            select(func.avg(Feedback.rating))
            .join(Practice, Feedback.practice_id == Practice.id)
            .where(
                Practice.master_id == master_id,
                Feedback.user_id == student_id,
            )
        )
    ).scalar_one()
    satisfaction_pct = (
        round(float(avg_rating) * 10) if avg_rating is not None else None
    )

    # Recent check-ins (newest first, capped).
    checkin_rows = (
        await session.execute(
            select(Checkin.mood, Checkin.comment, Checkin.created_at)
            .join(Practice, Checkin.practice_id == Practice.id)
            .where(
                Practice.master_id == master_id,
                Checkin.user_id == student_id,
            )
            .order_by(Checkin.created_at.desc())
            .limit(_RECENT_LIMIT)
        )
    ).all()

    # BE-397: the email and companies, under the setting, for one who booked;
    # BE-390: his request, under its own setting, by the same rule.
    contacts = (await client_contacts(session, master_id, [student_id]))[
        student_id
    ]

    # Feedbacks (newest first, capped).
    feedback_rows = (
        await session.execute(
            select(Feedback.rating, Feedback.comment, Feedback.created_at)
            .join(Practice, Feedback.practice_id == Practice.id)
            .where(
                Practice.master_id == master_id,
                Feedback.user_id == student_id,
            )
            .order_by(Feedback.created_at.desc())
            .limit(_RECENT_LIMIT)
        )
    ).all()

    return {
        "name": name,
        "avatar_url": avatar_url,
        "practices_count": practices_count,
        "hours": hours,
        "satisfaction_pct": satisfaction_pct,
        "recent_checkins": [
            {"mood": mood, "comment": comment, "created_at": created_at}
            for mood, comment, created_at in checkin_rows
        ],
        "feedbacks": [
            {"rating": rating, "comment": comment, "created_at": created_at}
            for rating, comment, created_at in feedback_rows
        ],
        "blocked": blocked_at is not None,
        "can_add_to_group": can_add_to_group,
        "email": contacts.email,
        "companies": contacts.companies,
        "request": contacts.request,
    }
