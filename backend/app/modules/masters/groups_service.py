# =============================================================================
# VELO Backend -- Master Groups Service (P1, PROMPT №590)
# =============================================================================
#
# Group CRUD + membership + per-student tag/block. Two virtual groups
# ("students" / "deleted") are computed live, never rows -- see
# groups_models.py's module docstring.
#
# BLOCK -> REFUND (recon-first, per the PROMPT): reuses
# payments/refund.py's refund_booking() exactly as
# refund_all_bookings_for_practice() (a MASTER-initiated cancel) already
# does -- cancelled_by_master=True, unconditional 100% refund, no new
# money-movement code. bookings/service.py's recalculate_participants() is
# reused for the same reason cancel_booking() calls it.
#
# SESSION RULES: no session.commit() here (P-01) -- the router flushes.
#
# LOCK ORDER (the module's one record of it; every writer here follows it):
#
#   master_student_invite (the master's link row, BE-370; block_student
#   only of the writers below)
#     -> master_student (the (master, student) row)
#     -> Practice (by id) -> Booking -> users (the student's row)
#     -> master_profiles; a Waitlist row only under its Practice (BE-111)
#
#   master_student is taken by an upsert (_take_master_student), never by
#   read-then-insert: two writers of the same pair meet on the unique index
#   uq_master_student_master_student, the second waits for the first and
#   then takes the same row (BE-83 comment, found by BE-96). No path that
#   holds a Practice or Booking lock touches master_student -- booking and
#   audience code only read it, unlocked -- so taking it early cannot close
#   a cycle. block_student takes the link row before it (BE-368, below):
#   no writer takes master_student and then the link row.
#
#   master_student_invite (BE-370) is the meeting point of everyone who
#   writes or removes a join by the master's link (master_student_join):
#   join_student_invite holds it FOR SHARE from its token lookup to its
#   INSERT, block_student takes it FOR UPDATE right after master_student
#   and only then deletes the joins, reset_student_invite UPDATEs its token.
#   So a join and a block meet on one row in either order -- the block
#   waits and then deletes the committed join (its DELETE is a new
#   statement), or the join waits and then reads the committed block (403)
#   -- and a join that waited for a reset re-checks the row's new token and
#   finds none (404). Here because a join takes nothing before it and
#   nothing after it but its own INSERT (whose FK takes KEY SHARE on two
#   users rows -- no conflict with the NO KEY UPDATE a block takes later),
#   and no path holding a Practice, Booking, users or master_profiles lock
#   takes it. ITS REACH: it serializes the block with the writers that
#   take it -- the join through the link, and (BE-368, practices/
#   one_on_one_service.py) the request to the master's «Личная» and its
#   acceptance, which writes the join another way: both hold the row FOR
#   SHARE (hold_student_invite_share) FIRST, before the member row, the
#   practice and the rest of a booking's order -- so they and a block of
#   the same person meet here as a join and a block do; the row is made if
#   the master has none yet (as the block makes it). The block takes it
#   FIRST of all (BE-368): before the pair's row, whose upsert holds KEY
#   SHARE on the student's users row -- an acceptance this waited for wanted
#   that row FOR UPDATE (its purchase, until BE-419) and closed a cycle. A writer of
#   master_student_join by another way finds its own meeting point with
#   block_student; this row does not cover it.
#
#   "Practice (by id)" is the order recorded once for every writer of
#   several practices in practices/service.py (PRACTICE ROW ORDER).
#
#   Practice -> Booking -> master_profiles is BE-99's order, the one
#   cancel_booking (T-13) and the master's practice cancel already use;
#   block_student explains, at its booking step, why bookings-first was a
#   deadlock. The student's users row (FOR NO KEY UPDATE) comes before the
#   profiles, as a purchase takes its buyer before them: the refunds write
#   the student's row, and the profiles first closed a cycle with a
#   purchase by the student of another practice of this master (BE-353,
#   payments/service.py lock_people; taken by lock_refund_owners).
# =============================================================================

import enum
import secrets
from datetime import UTC, datetime
from uuid import UUID

import structlog
from sqlalchemy import and_, delete, exists, func, literal_column, or_, select, union
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased
from sqlalchemy.sql.elements import ColumnElement

from app.core.app_links import GROUP_INVITE, STUDENT_INVITE, invite_url
from app.core.config import settings
from app.core.exceptions import (
    BadRequestError,
    ConflictError,
    ForbiddenError,
    NotFoundError,
    VeloError,
)
from app.modules.bookings.models import Booking, BookingStatus
from app.modules.bookings.service import recalculate_participants
from app.modules.chats.models import ChatThread
from app.modules.masters.groups_models import (
    GroupInvite,
    MasterGroup,
    MasterGroupMembership,
    MasterStudent,
    MasterStudentInvite,
    MasterStudentJoin,
)
from app.modules.masters.service import is_master_verified
from app.modules.payments.refund import lock_refund_owners, refund_booking
from app.modules.payments.service import lock_people
from app.modules.practices.models import Practice, PracticeAudienceGroup, PracticeStatus
from app.modules.schools.models import (
    School,
    SchoolMember,
    SchoolMemberKind,
)
from app.modules.stream.people import person_leaves
from app.modules.users.helpers import display_name
from app.modules.users.models import User
from app.modules.waitlist.models import ACTIVE_STATUSES, Waitlist, WaitlistStatus

logger = structlog.get_logger()

SYSTEM_GROUP_STUDENTS = "students"
SYSTEM_GROUP_DELETED = "deleted"
_SYSTEM_SLUGS = frozenset({SYSTEM_GROUP_STUDENTS, SYSTEM_GROUP_DELETED})

_GROUP_NAME_STUDENTS = "Ученики"
_GROUP_NAME_DELETED = "Удалённые"


# ===========================================================================
# The master's link to a person (BE-46) -- the ONE rule for "may this master
# act on this person by id"
# ===========================================================================


class MasterLinkAction(enum.StrEnum):
    """What a master is about to do to a person addressed by id (BE-46).

    The owner split the actions in two (2026-10-31), and the chat adds one
    condition of its own:

      GRANT_ACCESS -- the action GIVES the person something: today only
          add_group_member (a group membership opens the master's
          group-audience practices). The strict link only: the person's
          OWN act toward this master.
      INTERNAL -- the action is the master's own bookkeeping about the
          person: set_student_tag, block_student, the dossier and the
          «Удалённые» list. The strict link OR an existing conversation of
          the pair OR his own block of this person marked
          blocked_with_link (BE-46 FIX).
      OPEN_CHAT -- the master opens a DM (POST /chats/students): INTERNAL,
          OR the person is a member of a school where the master is a
          master or the curator (BE-76 / BE-78 send school masters there).
    """

    GRANT_ACCESS = "grant_access"
    INTERNAL = "internal"
    OPEN_CHAT = "open_chat"


def master_link_clause(
    master_id: UUID,
    person_id: UUID | ColumnElement[UUID],
    *,
    action: MasterLinkAction,
) -> ColumnElement[bool]:
    """The link as one SQL condition (BE-46) -- THE place the rule lives.

    `person_id` is a value for a door (has_master_link below) or a column
    of the enclosing query for a list (_list_blocked_students correlates it
    to master_student.student_user_id row by row). The rule itself --
    which sources count for which action, and why -- is in
    has_master_link's docstring.
    """
    booking = exists().where(
        Booking.user_id == person_id,
        Booking.practice_id == Practice.id,
        Practice.master_id == master_id,
    )
    waitlist = exists().where(
        Waitlist.user_id == person_id,
        Waitlist.practice_id == Practice.id,
        Practice.master_id == master_id,
    )
    membership = exists().where(
        MasterGroupMembership.student_user_id == person_id,
        MasterGroupMembership.group_id == MasterGroup.id,
        MasterGroup.master_id == master_id,
    )
    joined = exists().where(
        MasterStudentJoin.master_id == master_id,
        MasterStudentJoin.student_user_id == person_id,
    )
    sources = [booking, waitlist, membership, joined]

    if action in (MasterLinkAction.INTERNAL, MasterLinkAction.OPEN_CHAT):
        sources.append(
            exists().where(
                ChatThread.client_user_id == person_id,
                ChatThread.operator_user_id == master_id,
            )
        )

    if action is MasterLinkAction.INTERNAL:
        # An alias, so that inside a query over master_student (the
        # «Удалённые» list) this is its own row lookup, not a correlation
        # to the outer row.
        own_block = aliased(MasterStudent, name="own_block")
        sources.append(
            exists().where(
                own_block.master_id == master_id,
                own_block.student_user_id == person_id,
                own_block.blocked_at.is_not(None),
                own_block.blocked_with_link.is_(True),
            )
        )

    if action is MasterLinkAction.OPEN_CHAT:
        person_school = SchoolMember.__table__.alias("person_school")
        master_school = SchoolMember.__table__.alias("master_school")
        sources.append(
            exists().where(
                person_school.c.user_id == person_id,
                or_(
                    exists().where(
                        master_school.c.school_id == person_school.c.school_id,
                        master_school.c.user_id == master_id,
                        master_school.c.kind == SchoolMemberKind.MASTER.value,
                    ),
                    exists().where(
                        School.id == person_school.c.school_id,
                        School.curator_user_id == master_id,
                    ),
                ),
            )
        )

    return or_(*sources)


async def has_master_link(
    master_id: UUID,
    person_id: UUID,
    session: AsyncSession,
    *,
    action: MasterLinkAction,
) -> bool:
    """True iff this master may act on `person_id` for `action` (BE-46).

    THE LINK. Without one, a master who knew -- or guessed -- an id could
    tell an existing account from a missing one by the answer, and through
    add_group_member put a stranger into the audience of his closed
    practices. Owner's rule (2026-10-31): the link is what the PERSON did
    toward this master, never something the master can manufacture alone:

      - a booking at ANY status on a practice whose master_id is this
        master -- cancelled included (the person chose this master once);
        a school's practice counts when this master is its master_id;
      - a waitlist entry at any status on such a practice -- the person's
        own act, like a booking;
      - membership of ANY of this master's custom groups -- the invite-link
        join is stored ONLY as this row (no source column on
        master_group_membership, no joiner on group_invite), so "came by
        the master's invite" reads as "is in one of his groups";
      - a join by the master's link into his students (master_student_join,
        BE-370, owner's ruling 50) -- the person opened the master's link
        and joined: his own act, so it counts for GRANT_ACCESS too (the
        master may pick him for a one-to-one practice, BE-368). A block
        deletes the row (block_student); an unblock does not bring it back.

    INTERNAL and OPEN_CHAT also accept an existing conversation of the pair
    with this master as its master: a chat_threads row with the person as
    client and this master as operator, whoever opened it -- the row the
    student's own open_chat and the master's open_student_chat both land
    on, and the source "Ученики" reads (_derived_students_base). The master
    already sees that person in his chats -- no oracle -- and cannot create
    such a row without a link: open_student_chat is the only master-side
    creator and is gated by this very function. The reverse row (this
    master as somebody else's client) is not his student's conversation
    and does not count; counted, it would let open_student_chat create the
    forward one. Never counts for GRANT_ACCESS: otherwise opening a chat
    would earn the right to grant access.

    INTERNAL alone also accepts this master's own block of the person
    marked blocked_with_link (BE-46 FIX). A block deletes the person's
    custom-group memberships; when that was the only link, the lawful block
    would otherwise vanish from his own dossier and «Удалённые» and could
    never be lifted (the frontend unblocks from the dossier only). The mark
    says the block was made with a link: block_student sets it -- since
    BE-46 every block is -- and revision be46a1b2c3d4 set it on older
    blocks linked at migration time. A block written on a stranger's id
    before BE-46 is unmarked and opens nothing. Not for OPEN_CHAT: the
    mark never lets a master start a new conversation with someone he
    blocked. Not for GRANT_ACCESS: a block gives nothing.

    OPEN_CHAT also accepts a shared school: the person has a member row
    (student or master) in a school where this master has a master row or
    is the curator. The curator is not a member row (schools/
    models.py, I-2), so the school's own curator_user_id is read for that.

    ONE STATEMENT, by design: every caller turns False into the same
    refusal it used to give for a missing user, so "no such user" and "no
    link" must not differ in the number of queries either. No user lookup
    is needed: every source row references users.id (FK), so a link implies
    the account exists.

    Reads only, unlocked. A booking or waitlist row is never deleted (no
    code path does; their FKs cascade only from a hard delete of a user or
    a practice, which nothing performs). A membership, a join by the link,
    a conversation or a school row can be removed concurrently; the caller
    then acts as if it had run just before that removal -- one of the two
    serial orders.
    """
    clause = master_link_clause(master_id, person_id, action=action)
    return bool(await session.scalar(select(clause)))


# ===========================================================================
# Derived ("Ученики") / blocked ("Удалённые") base queries
# ===========================================================================


def _derived_students_base(master_id: UUID):
    """"Ученики" is a CONTACT LIST (T-37, owner-ruled 2026-08-13/14; CANCELLED
    amendment owner-ruled 2026-08-14, PROMPT №707): the UNION of everyone who
    has made contact with this master, minus anyone MasterStudent.blocked_at'd.
    Five sources, each deduped-by-user_id via a SQL UNION (not UNION ALL --
    the dedup IS the union, no extra DISTINCT needed):
      - bookings: ANY booking status at all on one of this master's
        practices, INCLUDING CANCELLED -- owner-ruled 2026-08-14 (amendment):
        his reasoning is that he had already ruled the same way twice (group
        membership counts, a declined waitlist row counts) on one logic --
        a contact list must not lose someone the master had contact with --
        and an exception nobody can explain survives only until the first
        person who tidies it up. ⚠ THIS SOURCE (booking_contacts, below) IS
        DELIBERATELY A DIFFERENT QUERY FROM THE ONE THAT FEEDS
        practices_count (booking_for_count, below) -- see that variable's own
        comment for why they must never be merged back into one subquery.
      - chat threads (ChatThread.client_user_id) where this master is the
        operator -- opening a chat is contact even with zero bookings.
      - waitlist entries (Waitlist.user_id) on this master's practices, AT
        ANY STATUS -- owner-ruled 2026-08-14: a declined/expired/left row is
        still evidence of contact, same reasoning as the cancelled-booking
        case above.
      - custom-group membership (MasterGroupMembership.student_user_id) for
        ANY of this master's groups -- owner-ruled 2026-08-14 "option A":
        the schema cannot distinguish an invite-token join from the master
        hand-adding someone, so both count. Consequence stated and accepted:
        a hand-added member now also appears in the general "Ученики" list,
        not only their custom group.
      - a join by the master's link into his students (MasterStudentJoin,
        BE-370, owner's ruling 50): the person joined by his own act. A
        block deletes the row, so a blocked person is out of this source
        as well as out of the list.

    NOT the entitlement predicate (practices/audience_service.py
    STUDENT_ENTITLEMENT_STATUSES, untouched by this amendment -- CANCELLED
    stays excluded from the RIGHT to enter a students-only practice) and NOT
    students_service.list_master_students ("Мои ученики", owner-ruled №609:
    those who attended a practice of this master, plus -- owner's ruling 54
    -- those who joined by his link; deliberately NOT unified with this) --
    three different questions, kept separate on purpose; see
    audience_service.py's own header.

    practices_count is STILL a NON-CANCELLED-booking count on THIS master's
    practices (unchanged by the amendment -- see booking_for_count below),
    computed via a LEFT OUTER JOIN (not an inner join) so a chat/waitlist/
    group/cancelled-only contact with zero COUNTABLE bookings still appears
    in the result, with count=0 rather than being silently dropped. It is
    used ONLY for this query's own ORDER BY (most-active-first) -- no caller
    of this function currently exposes the number itself in an API response
    (GroupMemberItem has no such field), so widening it here changes no
    screen's shape; if a caller ever wants to show it, that is its own
    visible-change decision, not this one's.

    The outer join to MasterStudent + `blocked_at IS NULL` correctly covers
    BOTH "no master_student row at all" and "row exists but not blocked" --
    NULL from the outer join and a genuine NULL blocked_at both satisfy IS
    NULL.
    """
    # COUNT source: master-scoped, NON-CANCELLED bookings ONLY. Feeds
    # practices_count via the LEFT JOIN below, and NOTHING else. Kept
    # deliberately SEPARATE from booking_contacts (below) -- the pre-
    # amendment code reused ONE subquery for both the contact source and the
    # count, which is exactly how "cancelled becomes a contact" would have
    # silently also become "cancelled counts as a practice" if this single
    # subquery had simply had its status filter dropped. Two subqueries, two
    # roles, so widening one can never widen the other by accident.
    booking_for_count = (
        select(Booking.id.label("id"), Booking.user_id.label("user_id"))
        .join(Practice, Booking.practice_id == Practice.id)
        .where(
            Practice.master_id == master_id,
            Booking.status != BookingStatus.CANCELLED.value,
        )
    ).subquery()

    # CONTACT source: master-scoped bookings at ANY status, INCLUDING
    # CANCELLED (the 2026-08-14 amendment) -- feeds the union below, nothing
    # else. No status filter at all: every booking on this master's
    # practices, however it ended, means the person made contact.
    booking_contacts = (
        select(Booking.user_id.label("user_id"))
        .join(Practice, Booking.practice_id == Practice.id)
        .where(Practice.master_id == master_id)
    )
    chat_contacts = select(ChatThread.client_user_id.label("user_id")).where(
        ChatThread.operator_user_id == master_id,
    )
    waitlist_contacts = (
        select(Waitlist.user_id.label("user_id"))
        .join(Practice, Waitlist.practice_id == Practice.id)
        .where(Practice.master_id == master_id)
    )
    group_contacts = (
        select(MasterGroupMembership.student_user_id.label("user_id"))
        .join(MasterGroup, MasterGroup.id == MasterGroupMembership.group_id)
        .where(MasterGroup.master_id == master_id)
    )
    join_contacts = select(MasterStudentJoin.student_user_id.label("user_id")).where(
        MasterStudentJoin.master_id == master_id,
    )
    contact_ids = union(
        booking_contacts, chat_contacts, waitlist_contacts, group_contacts,
        join_contacts,
    ).subquery()

    return (
        select(User, func.count(booking_for_count.c.id).label("practices_count"))
        .select_from(contact_ids)
        .join(User, User.id == contact_ids.c.user_id)
        .outerjoin(booking_for_count, booking_for_count.c.user_id == User.id)
        .outerjoin(
            MasterStudent,
            and_(
                MasterStudent.master_id == master_id,
                MasterStudent.student_user_id == User.id,
            ),
        )
        .where(MasterStudent.blocked_at.is_(None))
        .group_by(User.id)
    )


async def _tags_map(
    master_id: UUID, student_ids: list[UUID], session: AsyncSession,
) -> dict[UUID, str | None]:
    """Batched student_id -> tag lookup for a page of results (mirrors
    students_service._needs_attention_map's shape)."""
    if not student_ids:
        return {}
    stmt = select(MasterStudent.student_user_id, MasterStudent.tag).where(
        MasterStudent.master_id == master_id,
        MasterStudent.student_user_id.in_(student_ids),
    )
    rows = (await session.execute(stmt)).all()
    return {sid: tag for sid, tag in rows}


async def count_derived_students(master_id: UUID, session: AsyncSession) -> int:
    """Total size of the virtual "Ученики" group."""
    stmt = select(func.count()).select_from(
        _derived_students_base(master_id).order_by(None).subquery()
    )
    return (await session.execute(stmt)).scalar_one()


def _shown_as_blocked(master_id: UUID) -> ColumnElement[bool]:
    """Which of this master's blocked rows «Удалённые» shows (BE-46 FIX):
    the same rule as the dossier -- master_link_clause(INTERNAL),
    correlated to the row's student. A lawful block is either still linked
    or marked blocked_with_link; a block written on a stranger's id before
    BE-46 is neither, and showing it would hand out that person's name and
    avatar. It stays in the table, still blocking, and shown nowhere."""
    return master_link_clause(
        master_id, MasterStudent.student_user_id, action=MasterLinkAction.INTERNAL,
    )


async def count_blocked_students(master_id: UUID, session: AsyncSession) -> int:
    """Total size of the virtual "Удалённые" group -- the same rows
    _list_blocked_students shows (BE-46 FIX: linked or marked only)."""
    stmt = select(func.count(MasterStudent.id)).where(
        MasterStudent.master_id == master_id,
        MasterStudent.blocked_at.is_not(None),
        _shown_as_blocked(master_id),
    )
    return (await session.execute(stmt)).scalar_one()


async def count_group_members(group_id: UUID, session: AsyncSession) -> int:
    """Membership count for one CUSTOM group."""
    stmt = select(func.count(MasterGroupMembership.id)).where(
        MasterGroupMembership.group_id == group_id,
    )
    return (await session.execute(stmt)).scalar_one()


async def _list_derived_students(
    master_id: UUID,
    session: AsyncSession,
    *,
    search: str | None,
    limit: int,
    offset: int,
) -> tuple[list[dict], int]:
    base = _derived_students_base(master_id)

    if search:
        full_name = func.concat(
            func.coalesce(User.first_name, ""), " ", func.coalesce(User.last_name, ""),
        )
        base = base.where(full_name.ilike(f"%{search}%"))

    total = (
        await session.execute(
            select(func.count()).select_from(base.order_by(None).subquery())
        )
    ).scalar_one()

    rows = (
        await session.execute(
            # T-37: order by the base query's OWN "practices_count" label
            # (referenced by name, not by a fresh func.count(Booking.id) --
            # that would count ALL of a user's bookings across every master,
            # not this master's, now that Booking is reached through a
            # master-scoped LEFT JOIN rather than the query's own inner join).
            base.order_by(literal_column("practices_count").desc(), User.id)
            .limit(limit)
            .offset(offset)
        )
    ).all()

    page_ids = [user.id for user, _count in rows]
    tags = await _tags_map(master_id, page_ids, session)

    items = [
        {
            "id": user.id,
            "name": display_name(user.first_name, user.last_name),
            "avatar_url": user.avatar_url,
            "tag": tags.get(user.id),
        }
        for user, _count in rows
    ]
    return items, total


async def _list_blocked_students(
    master_id: UUID,
    session: AsyncSession,
    *,
    search: str | None,
    limit: int,
    offset: int,
) -> tuple[list[dict], int]:
    base = (
        select(User, MasterStudent.tag, MasterStudent.blocked_at)
        .join(MasterStudent, MasterStudent.student_user_id == User.id)
        .where(
            MasterStudent.master_id == master_id,
            MasterStudent.blocked_at.is_not(None),
            _shown_as_blocked(master_id),
        )
    )

    if search:
        full_name = func.concat(
            func.coalesce(User.first_name, ""), " ", func.coalesce(User.last_name, ""),
        )
        base = base.where(full_name.ilike(f"%{search}%"))

    total = (
        await session.execute(
            select(func.count()).select_from(base.order_by(None).subquery())
        )
    ).scalar_one()

    rows = (
        await session.execute(
            base.order_by(MasterStudent.blocked_at.desc(), User.id)
            .limit(limit)
            .offset(offset)
        )
    ).all()

    items = [
        {
            "id": user.id,
            "name": display_name(user.first_name, user.last_name),
            "avatar_url": user.avatar_url,
            "tag": tag,
        }
        for user, tag, _blocked_at in rows
    ]
    return items, total


async def _list_custom_group_members(
    group: MasterGroup,
    master_id: UUID,
    session: AsyncSession,
    *,
    search: str | None,
    limit: int,
    offset: int,
) -> tuple[list[dict], int]:
    base = (
        select(User, MasterGroupMembership.added_at, MasterStudent.tag)
        .join(MasterGroupMembership, MasterGroupMembership.student_user_id == User.id)
        .outerjoin(
            MasterStudent,
            and_(
                MasterStudent.master_id == master_id,
                MasterStudent.student_user_id == User.id,
            ),
        )
        .where(MasterGroupMembership.group_id == group.id)
    )

    if search:
        full_name = func.concat(
            func.coalesce(User.first_name, ""), " ", func.coalesce(User.last_name, ""),
        )
        base = base.where(full_name.ilike(f"%{search}%"))

    total = (
        await session.execute(
            select(func.count()).select_from(base.order_by(None).subquery())
        )
    ).scalar_one()

    rows = (
        await session.execute(
            base.order_by(MasterGroupMembership.added_at.desc(), User.id)
            .limit(limit)
            .offset(offset)
        )
    ).all()

    items = [
        {
            "id": user.id,
            "name": display_name(user.first_name, user.last_name),
            "avatar_url": user.avatar_url,
            "tag": tag,
        }
        for user, _added_at, tag in rows
    ]
    return items, total


# ===========================================================================
# GET /masters/me/groups -- list (virtual + custom)
# ===========================================================================


async def list_master_groups(master_id: UUID, session: AsyncSession) -> list[dict]:
    """«Ученики» first (always present), custom groups by created_at,
    «Удалённые» LAST and omitted entirely when its count is 0."""
    items: list[dict] = []

    students_count = await count_derived_students(master_id, session)
    items.append(
        {
            "id": SYSTEM_GROUP_STUDENTS,
            "kind": "students",
            "name": _GROUP_NAME_STUDENTS,
            "members_count": students_count,
        }
    )

    custom_groups = (
        await session.execute(
            select(MasterGroup)
            .where(MasterGroup.master_id == master_id)
            .order_by(MasterGroup.created_at)
        )
    ).scalars().all()

    group_ids = [g.id for g in custom_groups]
    member_counts: dict[UUID, int] = {}
    if group_ids:
        rows = (
            await session.execute(
                select(
                    MasterGroupMembership.group_id,
                    func.count(MasterGroupMembership.id),
                )
                .where(MasterGroupMembership.group_id.in_(group_ids))
                .group_by(MasterGroupMembership.group_id)
            )
        ).all()
        member_counts = dict(rows)

    for g in custom_groups:
        items.append(
            {
                "id": str(g.id),
                "kind": "custom",
                "name": g.name,
                "members_count": member_counts.get(g.id, 0),
                "description": g.description,
            }
        )

    deleted_count = await count_blocked_students(master_id, session)
    if deleted_count > 0:
        items.append(
            {
                "id": SYSTEM_GROUP_DELETED,
                "kind": "deleted",
                "name": _GROUP_NAME_DELETED,
                "members_count": deleted_count,
            }
        )

    return items


# ===========================================================================
# Custom group CRUD
# ===========================================================================


async def _get_custom_group_or_404(
    master_id: UUID, group_id_str: str, session: AsyncSession,
) -> MasterGroup:
    """Resolve a path {id} to a CUSTOM group owned by this master.

    Rejects the two system slugs with BadRequestError (400) -- callers that
    accept a system slug (list_group_members) check for it BEFORE calling
    this helper, so reaching here always means "must be a real custom
    group".
    """
    if group_id_str in _SYSTEM_SLUGS:
        raise BadRequestError("This action is not allowed on a system group")
    try:
        group_id = UUID(group_id_str)
    except ValueError:
        raise NotFoundError("Group not found") from None

    # P-08: 404 (not the target master's group) -- never reveal existence
    # of another master's group.
    group = (
        await session.execute(
            select(MasterGroup).where(
                MasterGroup.id == group_id, MasterGroup.master_id == master_id,
            )
        )
    ).scalar_one_or_none()
    if group is None:
        raise NotFoundError("Group not found")
    return group


async def create_group(
    master_id: UUID,
    name: str,
    session: AsyncSession,
    description: str | None = None,
) -> MasterGroup:
    existing = (
        await session.execute(
            select(MasterGroup).where(
                MasterGroup.master_id == master_id, MasterGroup.name == name,
            )
        )
    ).scalar_one_or_none()
    if existing is not None:
        raise ConflictError(f"A group named '{name}' already exists")

    # Owner Q4 (PROMPT №610): blank/whitespace-only normalizes to NULL, never
    # stored as "" -- keeps "no description" a single, unambiguous DB state
    # for the frontend's own "no dead space when empty" display rule.
    normalized_description = (
        description.strip() if description and description.strip() else None
    )
    group = MasterGroup(
        master_id=master_id, name=name, description=normalized_description,
    )
    try:
        async with session.begin_nested():
            session.add(group)
            await session.flush()
    except IntegrityError:
        # Lost a concurrent create-with-the-same-name race -- the unique
        # index is the real guard, the SELECT above is just the fast path
        # (same discipline as practices/service.py's dup-guard).
        raise ConflictError(f"A group named '{name}' already exists") from None
    return group


async def rename_group(
    master_id: UUID,
    group_id_str: str,
    name: str,
    session: AsyncSession,
    *,
    description: str | None = None,
    description_provided: bool = False,
) -> MasterGroup:
    """Rename AND/OR edit description (owner Q10, PROMPT №611).

    `description_provided` is the router's own
    `"description" in body.model_dump(exclude_unset=True)` check -- partial
    update, same contract as groups_router.py's RenameGroupRequest docstring
    describes. Only touches `group.description` when True; a plain rename
    call (description_provided=False) leaves it byte-for-byte untouched --
    this is the regression the whole feature exists to prevent.
    """
    group = await _get_custom_group_or_404(master_id, group_id_str, session)

    if group.name != name:
        dup = (
            await session.execute(
                select(MasterGroup).where(
                    MasterGroup.master_id == master_id, MasterGroup.name == name,
                )
            )
        ).scalar_one_or_none()
        if dup is not None:
            raise ConflictError(f"A group named '{name}' already exists")
        group.name = name

    if description_provided:
        # Same blank/whitespace-only -> NULL normalization create_group()
        # already applies -- "no description" stays ONE unambiguous DB state.
        group.description = (
            description.strip() if description and description.strip() else None
        )

    try:
        async with session.begin_nested():
            await session.flush()
    except IntegrityError:
        raise ConflictError(f"A group named '{name}' already exists") from None
    return group


async def _sole_audience_practice_titles(
    group_id: UUID, session: AsyncSession,
) -> list[str]:
    """Titles of this master's practices for which `group_id` is the ONLY
    remaining target group -- deleting the group would drop
    practice_audience_group to zero rows for that practice while
    audience_kind stays 'groups' (fail-closed: invisible + unbookable to
    every new viewer, see audience_service.py's _is_group_member_clause).

    Fires on the group's presence, NOT on a bare audience_kind='groups'
    filter: PracticeAudienceGroup rows only ever exist for a groups-audience
    practice by construction (service.py's PATCH switch-matrix clears them
    the moment a practice switches away, so a stale row never lingers).

    Deliberately SCOPED to non-terminal practices (draft/scheduled/live).
    A completed/cancelled/deleted practice's audience is already inert: the
    only two things audience_kind gates are the public feed (time/status-
    filtered to upcoming scheduled/live already, listing_service.py) and
    new booking/waitlist/checkin writes (each independently blocked on a
    terminal practice by its OWN status check, before audience is ever
    consulted). Orphaning a finished practice's audience changes nothing
    reachable, so it must not block a cleanup the master is otherwise free
    to do.

    Deliberately NOT "any practice that merely references the group": a
    practice with two target groups loses one and keeps a valid (non-empty)
    audience -- exactly what a PATCH dropping that same group from
    group_ids is already allowed to do (service.py:1189-1193). Blocking
    that case would make group deletion stricter than editing the practice
    directly for the identical resulting state.
    """
    other_groups_count = (
        select(func.count(PracticeAudienceGroup.id))
        .where(
            PracticeAudienceGroup.practice_id == Practice.id,
            PracticeAudienceGroup.group_id != group_id,
        )
        .correlate(Practice)
        .scalar_subquery()
    )
    rows = (
        await session.execute(
            select(Practice.title)
            .join(
                PracticeAudienceGroup,
                PracticeAudienceGroup.practice_id == Practice.id,
            )
            .where(
                PracticeAudienceGroup.group_id == group_id,
                Practice.status.notin_(
                    [
                        PracticeStatus.COMPLETED.value,
                        PracticeStatus.CANCELLED.value,
                        PracticeStatus.DELETED.value,
                    ],
                ),
                other_groups_count == 0,
            )
            .order_by(Practice.scheduled_at)
        )
    ).scalars().all()
    return list(rows)


async def delete_group(
    master_id: UUID, group_id_str: str, session: AsyncSession,
) -> None:
    group = await _get_custom_group_or_404(master_id, group_id_str, session)

    # P5 orphan-audience guard (PROMPT №606, owner-ruled: BLOCK, never
    # auto-reassign or auto-unlist). group_ids is always validated as this
    # SAME master's own custom groups at write time
    # (_owned_group_ids_or_400), so every PracticeAudienceGroup row pointing
    # at this group already belongs to this master -- no extra master_id
    # filter needed on the practice side.
    blocking_titles = await _sole_audience_practice_titles(group.id, session)
    if blocking_titles:
        names = ", ".join(f"«{t}»" for t in blocking_titles)
        raise ConflictError(
            f"Cannot delete: this group is the only audience of {names}. "
            "Change that practice's audience first.",
            code="group_in_use",
        )

    await session.delete(group)
    await session.flush()


# ===========================================================================
# Membership
# ===========================================================================


async def list_group_members(
    master_id: UUID,
    group_id_str: str,
    session: AsyncSession,
    *,
    search: str | None = None,
    limit: int = 20,
    offset: int = 0,
) -> tuple[list[dict], int]:
    if group_id_str == SYSTEM_GROUP_STUDENTS:
        return await _list_derived_students(
            master_id, session, search=search, limit=limit, offset=offset,
        )
    if group_id_str == SYSTEM_GROUP_DELETED:
        return await _list_blocked_students(
            master_id, session, search=search, limit=limit, offset=offset,
        )
    group = await _get_custom_group_or_404(master_id, group_id_str, session)
    return await _list_custom_group_members(
        group, master_id, session, search=search, limit=limit, offset=offset,
    )


async def search_group_memberships(
    master_id: UUID,
    session: AsyncSession,
    *,
    search: str | None = None,
    limit: int = 20,
    offset: int = 0,
) -> tuple[list[dict], int]:
    """Cross-group people-search (P6, PROMPT №606, owner-ruled: ONE ROW PER
    MEMBERSHIP). Every (student, CUSTOM group) membership row for this
    master, optionally name-filtered -- a student in N groups yields N
    rows, each carrying which group. Never «Ученики»/«Удалённые»: neither
    is a MasterGroupMembership row (mirrors list_student_custom_groups's
    identical exclusion) -- this is a search over actual group ASSIGNMENTS,
    which the two virtuals, being computed rather than assigned, don't have.
    """
    full_name = func.concat(
        func.coalesce(User.first_name, ""), " ", func.coalesce(User.last_name, ""),
    )
    base = (
        select(
            User,
            MasterStudent.tag,
            MasterGroup.id.label("group_id"),
            MasterGroup.name.label("group_name"),
        )
        .select_from(MasterGroupMembership)
        .join(User, User.id == MasterGroupMembership.student_user_id)
        .join(MasterGroup, MasterGroup.id == MasterGroupMembership.group_id)
        .outerjoin(
            MasterStudent,
            and_(
                MasterStudent.master_id == master_id,
                MasterStudent.student_user_id == User.id,
            ),
        )
        .where(MasterGroup.master_id == master_id)
    )

    if search:
        base = base.where(full_name.ilike(f"%{search}%"))

    total = (
        await session.execute(
            select(func.count()).select_from(base.order_by(None).subquery())
        )
    ).scalar_one()

    rows = (
        await session.execute(
            # Grouped by PERSON first: the two rows a person-in-two-groups
            # produces land next to each other, matching the "a person
            # appears N times" reading the search is FOR, rather than
            # scattering them across a group-first ordering.
            base.order_by(
                func.coalesce(User.first_name, ""),
                func.coalesce(User.last_name, ""),
                User.id,
                MasterGroup.name,
            )
            .limit(limit)
            .offset(offset)
        )
    ).all()

    items = [
        {
            "student_user_id": user.id,
            "name": display_name(user.first_name, user.last_name),
            "avatar_url": user.avatar_url,
            "tag": tag,
            "group_id": group_id,
            "group_name": group_name,
        }
        for user, tag, group_id, group_name in rows
    ]
    return items, total


async def add_group_member(
    master_id: UUID, group_id_str: str, student_user_id: UUID, session: AsyncSession,
) -> None:
    """Add-access, not move (owner-settled): the student keeps every other
    group/virtual membership they already have.

    BE-46: only a person with the STRICT link to this master (a booking, a
    waitlist entry, or membership of one of his groups -- has_master_link,
    GRANT_ACCESS). Membership opens the master's group-audience practices,
    so it is never granted to someone who did nothing toward him. "No such
    user" and "no link" are ONE refusal: the same 404, the same body, the
    same single query.
    """
    group = await _get_custom_group_or_404(master_id, group_id_str, session)

    if not await has_master_link(
        master_id, student_user_id, session,
        action=MasterLinkAction.GRANT_ACCESS,
    ):
        raise NotFoundError("Student not found")

    existing = (
        await session.execute(
            select(MasterGroupMembership).where(
                MasterGroupMembership.group_id == group.id,
                MasterGroupMembership.student_user_id == student_user_id,
            )
        )
    ).scalar_one_or_none()
    if existing is not None:
        return  # already a member -- idempotent no-op

    membership = MasterGroupMembership(
        group_id=group.id, student_user_id=student_user_id,
    )
    try:
        async with session.begin_nested():
            session.add(membership)
            await session.flush()
    except IntegrityError:
        # Lost a concurrent add race -- already a member either way.
        pass


async def remove_group_member(
    master_id: UUID, group_id_str: str, student_user_id: UUID, session: AsyncSession,
) -> None:
    """Remove from a CUSTOM group. Removing from "Ученики" is BLOCK (a
    separate endpoint); "Удалённые" is UNBLOCK -- both rejected here via
    _get_custom_group_or_404's system-slug guard."""
    group = await _get_custom_group_or_404(master_id, group_id_str, session)
    await session.execute(
        delete(MasterGroupMembership).where(
            MasterGroupMembership.group_id == group.id,
            MasterGroupMembership.student_user_id == student_user_id,
        )
    )


# ===========================================================================
# Per-student tag
# ===========================================================================


async def _get_or_none_master_student(
    master_id: UUID, student_user_id: UUID, session: AsyncSession,
) -> MasterStudent | None:
    return (
        await session.execute(
            select(MasterStudent)
            .where(
                MasterStudent.master_id == master_id,
                MasterStudent.student_user_id == student_user_id,
            )
            .with_for_update()
        )
    ).scalar_one_or_none()


async def _take_master_student(
    master_id: UUID,
    student_user_id: UUID,
    session: AsyncSession,
    **values: object,
) -> MasterStudent:
    """Create-or-update this pair's row with `values`, and return it locked.

    ONE statement: INSERT ... ON CONFLICT (master_id, student_user_id)
    DO UPDATE ... RETURNING. A read-then-insert raced into IntegrityError ->
    500 when two writers of the same pair found no row and both inserted
    (BE-83 comment, found by BE-96). Here the second writer waits on the
    unique index for the first, then updates the row the first committed.

    Not DO NOTHING + re-read: under READ COMMITTED the re-read can come back
    EMPTY -- set_student_tag(tag=None) or unblock_student may delete the
    conflicting row between the two statements. DO UPDATE re-checks a
    conflicting row that was deleted meanwhile and inserts instead, so one
    statement always yields a row (tests/test_block_student_lock_order.py,
    the block-vs-tag-clear race).

    The row comes back locked by this transaction (DO UPDATE takes the row
    lock), the same strength the old SELECT ... FOR UPDATE gave callers.
    updated_at is set explicitly on the conflict branch: ORM onupdate does
    not fire for a Core upsert.

    P-01: this is the caller's FIRST mutation. If the caller refuses later
    (raises), the row -- insert or update -- survives only until
    get_db_session rolls the transaction back; that rollback, not this
    function, is what undoes it.
    """
    stmt = (
        pg_insert(MasterStudent)
        .values(master_id=master_id, student_user_id=student_user_id, **values)
        .on_conflict_do_update(
            # Inferred from the columns, not named:
            # uq_master_student_master_student is a unique INDEX (see the
            # MasterStudent docstring), and ON CONFLICT ON CONSTRAINT does
            # not accept an index name.
            index_elements=[
                MasterStudent.master_id, MasterStudent.student_user_id,
            ],
            set_={**values, "updated_at": func.now()},
        )
        .returning(MasterStudent)
    )
    return (
        await session.execute(
            select(MasterStudent)
            .from_statement(stmt)
            .execution_options(populate_existing=True)
        )
    ).scalar_one()


async def set_student_tag(
    master_id: UUID, student_user_id: UUID, tag: str | None, session: AsyncSession,
) -> str | None:
    """Upsert (or clear) the single tag for this (master, student) pair.

    ONE tag per student (owner Q1=A) -- this REPLACES, never appends.
    Clearing to null deletes the row entirely UNLESS the student is also
    blocked (the row must persist for the block to keep meaning anything).

    BE-46: only for a person linked to this master (has_master_link,
    INTERNAL -- the strict link or an existing conversation). Without one
    the answer is the same 404 a missing user gets, for setting and for
    clearing alike, and no master_student row is written.
    """
    if not await has_master_link(
        master_id, student_user_id, session, action=MasterLinkAction.INTERNAL,
    ):
        raise NotFoundError("Student not found")

    if tag is None:
        # Clearing never creates a row: nothing to clear is nothing to do.
        row = await _get_or_none_master_student(
            master_id, student_user_id, session,
        )
        if row is None:
            return None
        if row.blocked_at is not None:
            row.tag = None
            await session.flush()
            return None
        await session.delete(row)
        await session.flush()
        return None

    await _take_master_student(master_id, student_user_id, session, tag=tag)
    return tag


# ===========================================================================
# Block / unblock
# ===========================================================================


async def block_student(
    master_id: UUID, student_user_id: UUID, session: AsyncSession,
) -> dict:
    """Block a student: set blocked_at, drop them from every custom group
    and their join by the master's link (BE-370), cancel+refund their
    FUTURE confirmed bookings on this master's practices, and remove their
    ACTIVE waitlist entries for this master's practices (owner Q13, PROMPT
    №613).

    Money movement REUSES refund_booking() (payments/refund.py) exactly as
    refund_all_bookings_for_practice() already does for a master-initiated
    cancel -- cancelled_by_master=True, unconditional 100% refund. No new
    ledger-writing code.

    The meeting (BE-71, BE-96): each cancelled booking's registration with
    the service, where it registers people, is over from here on, by the same
    person_leaves cancel_booking calls; the service is told after the commit,
    and its failure never fails the block.

    Waitlist (owner Q13): WITHOUT this, process_waitlist (waitlist/
    service.py:439) would still notify a blocked student when their turn
    comes up -- they'd get a "spot available" push from the master who
    just blocked them, directly contradicting the block dialog's own
    promise ("перестанет получать ваши уведомления"), and hold the freed
    spot for the full confirm window before anyone downstream in the queue
    gets a turn. confirm_waitlist's own P5 guard (assert_viewer_can_access_
    practice) already stops them from converting that hold into a real
    booking -- the leak was never a booking, it was the notification +
    the held spot.

    BE-46: only for a person linked to this master (has_master_link,
    INTERNAL). A block row on a stranger's id used to open that person's
    dossier and «Удалённые» entry -- name and avatar of any id; both now
    ask the same question (BE-46 FIX), so a pre-BE-46 row opens nothing
    either. Without a link: the same 404 a missing user gets, and nothing
    is written. The check is a read, taken
    before the first lock, so LOCK ORDER (module header) is unchanged.
    """
    if not await has_master_link(
        master_id, student_user_id, session, action=MasterLinkAction.INTERNAL,
    ):
        raise NotFoundError("Student not found")

    now = datetime.now(UTC)

    # The master's link row FIRST -- the meeting point with a join in
    # flight and with a «Личная»'s request or acceptance (LOCK ORDER, module
    # header): one that holds it commits before this block goes on, and the
    # block then sees it (the join below, the request's practice in the
    # lock set); one that comes after waits here and then reads the block.
    # Before the pair's row (BE-368): that row's upsert takes KEY SHARE on
    # the student's users row, which a waiting acceptance's purchase took
    # FOR UPDATE until BE-419 -- held while this waited, it closed a cycle
    # (40P01).
    await _lock_student_invite_of(master_id, session)
    # The pair's row -- see LOCK ORDER in the module header.
    # A repeat block overwrites blocked_at, as it always has.
    # blocked_with_link (BE-46 FIX): the link was just checked above, and
    # this block is about to delete the custom-group memberships that may
    # be all of it -- the mark is what keeps the block visible after that.
    await _take_master_student(
        master_id, student_user_id, session,
        blocked_at=now, blocked_with_link=True,
    )
    # BE-370: the join by the master's link goes, as the memberships below
    # do; an unblock does not bring it back.
    await session.execute(
        delete(MasterStudentJoin).where(
            MasterStudentJoin.master_id == master_id,
            MasterStudentJoin.student_user_id == student_user_id,
        )
    )

    # Drop from ALL this master's custom groups.
    await session.execute(
        delete(MasterGroupMembership).where(
            MasterGroupMembership.student_user_id == student_user_id,
            MasterGroupMembership.group_id.in_(
                select(MasterGroup.id).where(MasterGroup.master_id == master_id)
            ),
        )
    )

    # Cancel + refund FUTURE CONFIRMED bookings on this master's practices.
    #
    # BE-99 lock order (LOCK ORDER, module header): Practice (by id) ->
    # Booking -> master_profiles -- the order cancel_booking (T-13) and the
    # master's practice cancel already use. Locking the bookings first was
    # a deadlock, measured into 40P01 with two independent sessions: this
    # path reaches the practice row twice AFTER its bookings --
    # refund_booking's INSERT into master_ledger takes FOR KEY SHARE on it
    # (master_ledger.practice_id is a FK), and recalculate_participants
    # takes FOR UPDATE on it. Crossed
    # with the student's own cancel_booking of the same booking (Practice,
    # then Booking), and with a second block of another student on a shared
    # practice (KEY SHARE held by both, FOR UPDATE wanted by both). Id
    # order keeps two blocks over several shared practices from crossing.
    #
    # Peek-then-lock-the-parent-first, as in cancel_booking: practice ids
    # are read unlocked, those practices locked, and the bookings selected
    # again under the lock with the same filters, restricted to the locked
    # practices -- one that stopped qualifying in between just drops out.
    filters = (
        Practice.master_id == master_id,
        Booking.user_id == student_user_id,
        Booking.status == BookingStatus.CONFIRMED.value,
        Practice.scheduled_at > now,
    )
    # BE-111: the practices of the student's places in the queue join it too,
    # and the entries are taken only under them (below) -- as every other
    # writer of a waitlist row does. Taken without its practice, an entry
    # closed a cycle with its own confirmation, which holds the practice and
    # the entry and comes to the student's row this block holds by then:
    # 40P01. The bookings are read after that wait, so a place confirmed
    # first is a booking this block cancels.
    #
    # KNOWN CEILING -- a practice the peek did not see:
    #   1. Mechanics: the practices are read without a lock and then taken in
    #      one statement. A booking or a place in the queue the student gets
    #      on ANOTHER practice of this master between the two -- his request
    #      passed the block check before this block committed -- is on a
    #      practice outside the set, and outlives the block.
    #   2. Status: acknowledged by design.
    #   3. Task: none. BE-443 merges this procedure with
    #      schools/service.py _close_school_practices_to, and the window is
    #      not in the copy: the school's block has none, for a booking in a
    #      school takes the member row the block deletes; a booking with a
    #      master takes no row of the pair.
    #   4. Trigger: a blocked student with a live future booking or an active
    #      queue entry on this master's practice, created before blocked_at.
    #   5. Agreed fix form: one row of the pair (master, student) that a
    #      booking and a queue entry take too, as the member row is taken in
    #      a school (practices/audience_service.py
    #      lock_school_member_key_share).
    #   6. Rejected: that lock now -- one more row on every booking for this
    #      window; and taking the missed practice after the statement --
    #      PRACTICE ROW ORDER (practices/service.py) forbids it, 40P01.
    queue_filters = (
        Practice.master_id == master_id,
        Waitlist.user_id == student_user_id,
        Waitlist.status.in_(ACTIVE_STATUSES),
    )
    # BE-368: the practices of the student's open requests to this master's
    # «Личная» join the same id-ordered lock -- a request is declined under
    # its practice, as a booking is cancelled under it.
    from app.modules.practices.one_on_one_service import (
        decline_requests_of,
        open_request_practice_ids,
    )
    request_practice_ids = await open_request_practice_ids(
        student_user_id, session, master_id=master_id,
    )
    practice_ids = sorted(
        set(
            (
                await session.execute(
                    select(Booking.practice_id)
                    .join(Practice, Booking.practice_id == Practice.id)
                    .where(*filters)
                    .distinct()
                )
            ).scalars().all()
        )
        | set(
            (
                await session.execute(
                    select(Waitlist.practice_id)
                    .join(Practice, Waitlist.practice_id == Practice.id)
                    .where(*queue_filters)
                )
            ).scalars().all()
        )
        | request_practice_ids
    )
    future_rows = []
    if practice_ids:
        await session.execute(
            select(Practice.id)
            .where(Practice.id.in_(practice_ids))
            .order_by(Practice.id)
            .with_for_update()
        )
        future_rows = (
            await session.execute(
                select(Booking, Practice)
                .join(Practice, Booking.practice_id == Practice.id)
                .where(Practice.id.in_(practice_ids), *filters)
                .order_by(Practice.id, Booking.id)
                .with_for_update(of=Booking)
            )
        ).all()

    cancelled_count = 0
    touched_practice_ids: set[UUID] = set()
    # Comms (T1): blocking cancels + refunds future bookings, so their
    # pending reminder series must be expired too -- otherwise a
    # refunded, blocked user still gets "Practice tomorrow". Cancelled by
    # the booking's "booking:<id>" envelope correlation (same per-booking
    # cancel as bookings/service.py::cancel_booking); rides this
    # transaction (ID-2). Lazy import keeps
    # masters -> core.events one-way at call time.
    from app.core.events.reminders import (
        cancel_booking_reminders,
        revoke_booking_state,
    )

    # BE-368: the student's users row before any owner's -- the hold of his
    # declined requests goes back to his wallet (one_on_one_service
    # decline_requests_of), and lock_refund_owners takes nothing when no
    # booking is refunded.
    if request_practice_ids:
        await lock_people(user_ids={student_user_id}, session=session)
    # BE-302, BE-353: the student's users row, then the ledgers' owners of
    # every refund below -- this master and the curators of the purchases
    # -- in one order, before the first (payments/purchase.py LOCKS).
    await lock_refund_owners(
        bookings=[b for b, _p in future_rows],
        practices=[p for _b, p in future_rows],
        session=session,
    )

    for booking, practice in future_rows:
        booking.status = BookingStatus.CANCELLED.value
        booking.cancelled_at = now
        booking.cancellation_reason = "Blocked by master"
        # BE-245: the booking's fate is final -- not billable.
        from app.modules.bookings.outcome_models import SessionOutcome
        from app.modules.bookings.outcome_service import record_session_outcome

        await record_session_outcome(
            session, booking, practice, SessionOutcome.NOT_BILLABLE,
        )
        await refund_booking(
            booking=booking,
            practice=practice,
            session=session,
            cancelled_by_master=True,
        )
        await cancel_booking_reminders(
            session,
            booking_id=str(booking.id),
            user_id=str(student_user_id),
        )
        # BE-171: the booking has ended -- its undelivered "you're booked"
        # and "checked in" go with it.
        await revoke_booking_state(session, booking_id=str(booking.id))
        await person_leaves(booking, session)
        touched_practice_ids.add(practice.id)
        cancelled_count += 1

    # BE-368 (gate В4): his open requests end declined -- the hold back, he
    # is told. Re-read under the practices' locks taken above.
    await decline_requests_of(
        student_user_id,
        request_practice_ids & set(practice_ids),
        session,
    )

    # Id order, as the practices were locked above. The rows are already
    # held, so this takes nothing new -- it keeps the order honest.
    for practice_id in sorted(touched_practice_ids):
        await recalculate_participants(practice_id, session)

    # Remove ACTIVE waitlist entries for THIS master's practices only --
    # scoped by the same Practice.master_id join as the booking cancel
    # above, never touching this student's waitlist standing with any
    # OTHER master. Terminal status (REMOVED), never a hard delete and
    # never a renumbering of `position`: process_waitlist already selects
    # the next entry via ORDER BY position + a status filter (ACTIVE_
    # STATUSES), so a gap left by a removed entry is the exact same,
    # already-established shape leave_waitlist's own LEFT/DECLINED
    # transitions leave behind -- position is never reassigned there
    # either. REMOVED is REJOINABLE (waitlist/models.py) so this student
    # can join this same practice's queue again, fresh, if later unblocked
    # -- see unblock_student's own docstring for why that queue spot is
    # NOT restored automatically. Only on the practices held (BE-111).
    waitlist_rows = (
        await session.execute(
            select(Waitlist)
            .join(Practice, Waitlist.practice_id == Practice.id)
            .where(Waitlist.practice_id.in_(practice_ids), *queue_filters)
            .order_by(Waitlist.id)
            .with_for_update(of=Waitlist)
        )
    ).scalars().all()

    notified_practice_ids = {
        row.practice_id
        for row in waitlist_rows
        if row.status == WaitlistStatus.NOTIFIED.value
    }
    removed_waitlist_count = len(waitlist_rows)
    for row in waitlist_rows:
        row.status = WaitlistStatus.REMOVED.value

    await session.flush()

    # A removed NOTIFIED entry was holding a spot for THIS student -- promote
    # the next real person immediately instead of leaving it held until the
    # confirm window times out on its own (same trigger leave_waitlist
    # already uses for its own NOTIFIED -> DECLINED transition, waitlist/
    # service.py:277-278). Lazy import: mirrors bookings/service.py's own
    # process_waitlist import (cancel_booking) -- avoids a module-level
    # import cycle between groups_service and waitlist/service.
    if notified_practice_ids:
        from app.modules.waitlist.service import process_waitlist

        for practice_id in notified_practice_ids:
            await process_waitlist(practice_id, session)

    logger.info(
        "master_student_blocked",
        master_id=str(master_id),
        student_user_id=str(student_user_id),
        cancelled_bookings_count=cancelled_count,
        removed_waitlist_count=removed_waitlist_count,
    )

    return {"blocked_at": now, "cancelled_bookings_count": cancelled_count}


async def unblock_student(
    master_id: UUID, student_user_id: UUID, session: AsyncSession,
) -> None:
    """Clear blocked_at. The student returns to «Ученики» automatically
    (derived). Custom-group memberships are NOT restored (owner-settled).
    The tag is kept -- the row is only deleted if there is no tag either.

    Waitlist (owner Q13, PROMPT №613): deliberately does NOT restore any
    entry block_student removed. Their old queue position is gone for
    good -- the same "no restoration" rule custom-group membership already
    follows above, for the same reason: silently handing back a spot in
    a queue of real people who moved up while they were blocked would bump
    someone who did nothing wrong. If they want back in, they join the
    waitlist again like anyone else, landing at the end -- REMOVED is a
    REJOINABLE status precisely so that path stays open (waitlist/
    models.py), it just never fast-forwards them back to where they were.
    """
    row = await _get_or_none_master_student(master_id, student_user_id, session)
    if row is None or row.blocked_at is None:
        raise NotFoundError("Student is not blocked")

    row.blocked_at = None
    # The mark belongs to the block (ck_master_student_link_needs_block):
    # it goes with it. A tag kept on the row gives no link of its own.
    row.blocked_with_link = False
    if row.tag is None:
        await session.delete(row)
    await session.flush()

    logger.info(
        "master_student_unblocked",
        master_id=str(master_id),
        student_user_id=str(student_user_id),
    )


# ===========================================================================
# P3 addenda (PROMPT №592): tag palette + a student's custom groups
# ===========================================================================


async def list_distinct_tags(master_id: UUID, session: AsyncSession) -> list[str]:
    """GET /masters/me/tags -- every distinct tag this master has used,
    alphabetical. Closes the P2 palette-source gap (AddTagSheet used to
    derive its palette from whatever page of members happened to be
    loaded)."""
    stmt = (
        select(MasterStudent.tag)
        .where(
            MasterStudent.master_id == master_id,
            MasterStudent.tag.is_not(None),
        )
        .distinct()
        .order_by(MasterStudent.tag)
    )
    return list((await session.execute(stmt)).scalars().all())


async def list_student_custom_groups(
    master_id: UUID, student_user_id: UUID, session: AsyncSession,
) -> list[MasterGroup]:
    """GET /masters/me/students/{id}/groups -- the CUSTOM groups this
    student is in for this master (powers the profile's group chips).
    Never includes the two virtuals -- they aren't membership rows."""
    stmt = (
        select(MasterGroup)
        .join(
            MasterGroupMembership,
            MasterGroupMembership.group_id == MasterGroup.id,
        )
        .where(
            MasterGroup.master_id == master_id,
            MasterGroupMembership.student_user_id == student_user_id,
        )
        .order_by(MasterGroup.name)
    )
    return list((await session.execute(stmt)).scalars().all())


# ===========================================================================
# P4 addenda (PROMPT №593): group invite links
# ===========================================================================


async def get_or_create_group_invite(
    master_id: UUID, group_id_str: str, session: AsyncSession,
) -> str:
    """Create-or-return the group's reusable invite link. CUSTOM groups
    only (400 on a system slug, via _get_custom_group_or_404). Idempotent:
    a repeat call for the same group returns the SAME url -- the master
    tapping «Пригласить» again expects the link they already shared to
    still work, not a fresh one that invalidates it.

    Raises:
        VeloError 503 (bot_url_not_configured): telegram_bot_url unset
            (same guard/code as admin/masters/service.py's
            issue_master_invite -- composing a link with an empty prefix
            would be broken, not just unconfigured-looking).
    """
    if not settings.telegram_bot_url:
        raise VeloError(
            message="telegram_bot_url is not configured",
            code="bot_url_not_configured",
            status_code=503,
        )

    group = await _get_custom_group_or_404(master_id, group_id_str, session)

    existing = (
        await session.execute(
            select(GroupInvite).where(GroupInvite.group_id == group.id)
        )
    ).scalar_one_or_none()

    if existing is None:
        token = secrets.token_urlsafe(32)
        invite = GroupInvite(group_id=group.id, token=token)
        try:
            async with session.begin_nested():
                session.add(invite)
                await session.flush()
        except IntegrityError:
            # Lost a concurrent create race -- the winner's row is the
            # answer, same discipline as create_group's dup-guard.
            existing = (
                await session.execute(
                    select(GroupInvite).where(GroupInvite.group_id == group.id)
                )
            ).scalar_one()
            token = existing.token
    else:
        token = existing.token

    # BE-267: the /i/ page (core/app_links.py) -- Telegram or the browser.
    return invite_url(GROUP_INVITE, token)


async def join_group_by_token(
    joiner_id: UUID, token: str, session: AsyncSession,
) -> dict:
    """Resolve a group-invite token and add the joiner to that group.

    403 if the joiner is currently blocked by that group's master
    (master_student.blocked_at set) -- a block must not be bypassable by
    re-joining through an old invite link the joiner already had open.
    Idempotent: already-a-member re-joins as a silent success (same
    discipline as add_group_member).

    404 (never 403) for an unknown/garbage token -- same "don't reveal
    which case it was" posture as _get_custom_group_or_404.
    """
    invite = (
        await session.execute(select(GroupInvite).where(GroupInvite.token == token))
    ).scalar_one_or_none()
    if invite is None:
        raise NotFoundError("Invite not found")

    group = await session.get(MasterGroup, invite.group_id)
    if group is None:
        # Orphaned row -- impossible under ondelete=CASCADE, but treat
        # exactly like an unknown token rather than 500ing.
        raise NotFoundError("Invite not found")

    master = await session.get(User, group.master_id)
    if master is None:
        raise NotFoundError("Invite not found")

    blocked = (
        await session.execute(
            select(MasterStudent.blocked_at).where(
                MasterStudent.master_id == group.master_id,
                MasterStudent.student_user_id == joiner_id,
                MasterStudent.blocked_at.is_not(None),
            )
        )
    ).scalar_one_or_none()
    if blocked is not None:
        raise ForbiddenError("This master has restricted your access")

    existing = (
        await session.execute(
            select(MasterGroupMembership).where(
                MasterGroupMembership.group_id == group.id,
                MasterGroupMembership.student_user_id == joiner_id,
            )
        )
    ).scalar_one_or_none()
    if existing is None:
        membership = MasterGroupMembership(group_id=group.id, student_user_id=joiner_id)
        try:
            async with session.begin_nested():
                session.add(membership)
                await session.flush()
        except IntegrityError:
            pass  # lost a concurrent join race -- already a member either way

    return {
        "group_id": group.id,
        "group_name": group.name,
        "master_name": display_name(master.first_name, master.last_name),
    }


# ===========================================================================
# BE-370: the master's reusable link into his students
# ===========================================================================


def _student_invite_url(token: str) -> str:
    return invite_url(STUDENT_INVITE, token)


def _require_bot_url() -> None:
    """503 bot_url_not_configured without telegram_bot_url -- the guard of
    get_or_create_group_invite: the /i/ page's one button leads into the
    bot, and a link to an unconfigured bot would be broken."""
    if not settings.telegram_bot_url:
        raise VeloError(
            message="telegram_bot_url is not configured",
            code="bot_url_not_configured",
            status_code=503,
        )


async def get_or_create_student_invite(
    master_id: UUID, session: AsyncSession,
) -> str:
    """The master's link into his students -- created on the first call,
    the SAME url on every later one (owner's ruling 50: one constant link,
    shared anywhere). Returns the full url (the /i/ page).

    Whether `master_id` is a verified master is the caller's question: the
    master's own route asks it through get_current_master, an admin route
    (BE-373) for its own target. 503 bot_url_not_configured without
    telegram_bot_url. Two first calls at once: one INSERT wins on the
    unique master_id, the other inserts nothing and reads the winner's
    token. No commit (P-01).
    """
    _require_bot_url()
    await session.execute(
        pg_insert(MasterStudentInvite)
        .values(master_id=master_id, token=secrets.token_urlsafe(32))
        .on_conflict_do_nothing(index_elements=[MasterStudentInvite.master_id])
    )
    return _student_invite_url(await _student_invite_token(master_id, session))


async def _student_invite_token(master_id: UUID, session: AsyncSession) -> str:
    """The token of the master's link -- his own row's, or the winner's of a
    concurrent first call (its INSERT waited for that one and did nothing)."""
    return await session.scalar(
        select(MasterStudentInvite.token).where(
            MasterStudentInvite.master_id == master_id,
        )
    )


async def reset_student_invite(master_id: UUID, session: AsyncSession) -> str:
    """A new token for the master's link: the old url stops resolving (404
    on a join), everyone who already came by it stays a student (their
    joins do not reference the token). Without a link yet -- one is made.
    Returns the new full url.

    One upsert of the master's row: the token is changed IN PLACE, so the
    row stays the meeting point a join and a block lock (LOCK ORDER, module
    header); a join holding it FOR SHARE makes this wait, and a join that
    waited for this finds the new token and not its own. No commit (P-01).
    """
    _require_bot_url()
    token = secrets.token_urlsafe(32)
    await session.execute(
        pg_insert(MasterStudentInvite)
        .values(master_id=master_id, token=token)
        .on_conflict_do_update(
            index_elements=[MasterStudentInvite.master_id],
            set_={"token": token},
        )
    )
    return _student_invite_url(token)


async def _take_student_invite_row(master_id: UUID, session: AsyncSession) -> None:
    """Make sure the master's link row exists (BE-368): the meeting point of
    LOCK ORDER (module header) must be there for EVERY writer of
    master_student_join and for the block -- the acceptance of a «Личная»
    request (practices/one_on_one_service.py) writes a join without any
    link. A master without a row gets one with a fresh token, as his first
    call of get_or_create_student_invite would give him; two first callers
    meet on the unique master_id -- the second INSERT waits for the first
    and does nothing."""
    await session.execute(
        pg_insert(MasterStudentInvite)
        .values(master_id=master_id, token=secrets.token_urlsafe(32))
        .on_conflict_do_nothing(index_elements=[MasterStudentInvite.master_id])
    )


async def hold_student_invite_share(
    master_id: UUID, session: AsyncSession,
) -> None:
    """The step of LOCK ORDER for a writer of master_student_join by
    another way than the link (BE-368, the acceptance of a «Личная»
    request): the master's link row, made if missing, FOR SHARE -- as
    join_student_invite holds it. A block takes it FOR UPDATE: the two
    meet on it in either order (module header)."""
    await _take_student_invite_row(master_id, session)
    await session.execute(
        select(MasterStudentInvite.id)
        .where(MasterStudentInvite.master_id == master_id)
        .with_for_update(read=True)
    )


async def _lock_student_invite_of(master_id: UUID, session: AsyncSession) -> None:
    """block_student's step of LOCK ORDER (module header): the master's
    link row FOR UPDATE. BE-368: made first when the master has none --
    a join can now be in flight without a link (the acceptance of a
    «Личная» request, hold_student_invite_share), and a row inserted by
    such a writer and not yet committed is invisible to a plain SELECT:
    the INSERT meets it on the unique index and waits."""
    await _take_student_invite_row(master_id, session)
    await session.execute(
        select(MasterStudentInvite.id)
        .where(MasterStudentInvite.master_id == master_id)
        .with_for_update()
    )


async def _lock_student_invite(token: str, session: AsyncSession) -> UUID | None:
    """join_student_invite's step of LOCK ORDER: the link row of `token`
    FOR SHARE, held to the join's INSERT; its master, or None for a token
    no link has (never had, or a reset replaced). A reset committed while
    this waited leaves the row with another token: the locking read
    re-checks the condition on the new row version and returns None."""
    return await session.scalar(
        select(MasterStudentInvite.master_id)
        .where(MasterStudentInvite.token == token)
        .with_for_update(read=True)
    )


async def join_student_invite(
    joiner_id: UUID, token: str, session: AsyncSession,
) -> dict:
    """The person comes by the master's link and becomes his student
    (owner's ruling 50): a master_student_join row, read by the four rules
    of "who is his student" -- master_link_clause (every action),
    _derived_students_base («Ученики»), the right to his students-only
    practices (practices/audience_service.py) and «Мои ученики»
    (students_service.list_master_students, owner's ruling 54).

    Answers {master_id, master_name}, the same on a repeat -- a second join
    changes nothing (one row per pair) and is no error. A person already a
    student otherwise (a booking, a group) gets the row too.

    Refusals:
      404 -- a token no link has (unknown, or replaced by a reset), and the
            link of someone who is no longer a verified master (by his
            profile's status, not by the role he browses in): the same
            answer, as for a group invite;
      403 -- the master has blocked this person: a link does not bring
            anyone back from «Удалённые»;
      409 own_invite -- the master by his own link; no row is written.

    The link row is held FOR SHARE from the lookup to the INSERT (LOCK
    ORDER, module header), so a block or a reset of this master meets this
    join on it in either order. No commit (P-01).
    """
    master_id = await _lock_student_invite(token, session)
    if master_id is None or not await is_master_verified(master_id, session):
        raise NotFoundError("Invite not found")
    if master_id == joiner_id:
        raise ConflictError(
            "This is your own link", code="own_invite",
        )
    blocked = await session.scalar(
        select(MasterStudent.blocked_at).where(
            MasterStudent.master_id == master_id,
            MasterStudent.student_user_id == joiner_id,
            MasterStudent.blocked_at.is_not(None),
        )
    )
    if blocked is not None:
        raise ForbiddenError("This master has restricted your access")
    await session.execute(
        pg_insert(MasterStudentJoin)
        .values(master_id=master_id, student_user_id=joiner_id)
        .on_conflict_do_nothing(
            index_elements=[
                MasterStudentJoin.master_id, MasterStudentJoin.student_user_id,
            ],
        )
    )
    return {
        "master_id": master_id,
        "master_name": await _master_name(master_id, session),
    }


async def _master_name(master_id: UUID, session: AsyncSession) -> str:
    """The joiner's answer names the master ("Вы теперь ученик <имя>")."""
    master = await session.get(User, master_id)
    return display_name(master.first_name, master.last_name)
