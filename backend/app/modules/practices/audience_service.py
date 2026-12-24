# =============================================================================
# VELO Backend -- Practice Audience Service (Master GROUPS P5, PROMPT №594)
# =============================================================================
#
# ONE shared predicate for "can this viewer see/book/check into this
# practice" -- reused (not duplicated) by:
#   - practices/listing_service.py list_public_practices (SQL filter, via
#     viewer_audience_clause)
#   - bookings/service.py create_booking (the P1->P5 carried seam)
#   - waitlist/service.py confirm_waitlist (the OTHER booking-creation path
#     -- also closes the carried seam; a blocked/out-of-audience user must
#     not be able to convert a held waitlist notification into a booking
#     either)
#   - diary/checkins_service.py upsert_checkin -- via
#     assert_viewer_not_blocked ONLY (retroactive policy (B), H-R2-8):
#     a CONFIRMED booking grandfathers the holder through audience
#     narrowing; a personal block still refuses the check-in action
# via assert_viewer_can_access_practice below.
#
# RULE: viewer is NOT blocked by the practice's master (master_student.
# blocked_at) AND NOT blocked in the school the practice belongs to
# (school_block, BE-79) AND NOT isolated away from it by a closed school
# (BE-247, closed_school_clause) AND (audience=public) OR (audience=students
# AND (viewer holds >=1 booking in STUDENT_ENTITLEMENT_STATUSES on that
# master's practices OR joined by that master's link, BE-370)) OR
# (audience=groups AND viewer is a member of >=1 of the practice's target
# groups).
#
# T-20 (owner ruling 2026-08-13): "student" names TWO things and they are
# SPLIT here, not reconciled. DISPLAY (what a master sees in their students
# list -- groups_service._derived_students_base) is a CONTACT LIST and is
# deliberately WIDE: any non-cancelled booking. The RIGHT to enter an
# audience_kind=students practice is NARROW and lives in this module, in
# STUDENT_ENTITLEMENT_STATUSES below. This module used to borrow the
# display rule verbatim (`status != CANCELLED`); it no longer does. Widening
# the DISPLAY sources is T-37 and is NOT part of this file's job.
#
# BE-370 (owner's ruling 50, 15.12) -- A DELIBERATE WIDENING OF THE RIGHT:
# besides a booking in STUDENT_ENTITLEMENT_STATUSES, a join by the master's
# link into his students (masters/groups_models.py MasterStudentJoin) now
# gives the right to enter his students-only practices. The owner ruled
# that whoever comes by the master's link IS his student and sees those
# practices; until now only a booking gave the right. Nothing else was
# added: a conversation, a waitlist entry, a cancelled booking and a group
# membership still give no right to a students-only practice. A block
# deletes the join (block_student), and the block clause below refuses a
# blocked viewer first anyway.
#
# BE-368 (owner's rulings 49, 56, 57) -- THE FIFTH KIND, 'addressee', the
# audience of the format «Личная» (one_on_one) and of nothing else. Its
# viewers: the practice's addressee (Practice.addressee_user_id) and the
# holder of its one-time link until the master's decision
# (_addressee_clause). The master passes everywhere as the owner; the
# curator of the practice's school reads it through his own paths (the
# detail's curator pass, the school's screens) and an admin through the
# console (ruling 57) -- neither passes this predicate. For everyone else
# the practice DOES NOT EXIST: assert_viewer_can_access_practice answers
# 404 "Practice not found", the very answer of an id no practice has, and
# never one of the codes below -- a code would tell a stranger there is a
# practice he may not see (gate BE-368, R2). The blocks and the closed
# school are checked as for every kind, inside the same 404.
#
# The three _*_clause() functions are the single source of truth for each
# condition -- both viewer_audience_clause (composes all three into one SQL
# WHERE-clause boolean, correlated to the module-level Practice table) and
# assert_viewer_can_access_practice (evaluates them one at a time against an
# already-loaded practice, to raise the RIGHT specific error code) call the
# SAME functions. Nothing here is reimplemented twice.
# =============================================================================

from collections.abc import Collection
from uuid import UUID

from sqlalchemy import (
    ColumnElement,
    Select,
    and_,
    exists,
    false,
    or_,
    select,
    true,
)
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.core.config import settings
from app.core.exceptions import ForbiddenError, NotFoundError
from app.modules.bookings.models import Booking, BookingStatus
from app.modules.masters.groups_models import (
    MasterGroupMembership,
    MasterStudent,
    MasterStudentJoin,
)
from app.modules.masters.models import MasterProfile
from app.modules.practices.models import (
    AudienceKind,
    Practice,
    PracticeAudienceGroup,
    PracticeStatus,
)
from app.modules.practices.one_on_one_models import (
    OneOnOneLink,
    OneOnOneRequest,
    OneOnOneRequestStatus,
)
from app.modules.schools.models import (
    School,
    SchoolBlock,
    SchoolMember,
    SchoolMemberKind,
)

# Model imports only. schools/ is NOT imported here for its
# helpers -- see _curator_profile_verified below for why the predicate is
# written locally instead.
from app.modules.users.models import User, UserRole

# T-20: THE GATE's own booking-status set -- the single source for "does
# this booking make its holder a student of that booking's master, for the
# purpose of ENTERING an audience_kind=students practice".
#
#   CONFIRMED -- holds a seat. The entitlement itself.
#   ATTENDED  -- was there.
#   NO_SHOW   -- KEPT DELIBERATELY (owner ruling 2026-08-13): the person WAS
#                a student; entitlement is not revoked for missing one
#                session. Narrowing here would silently evict people whose
#                only sin is an absence the master themselves recorded.
#   PENDING   -- EXCLUDED. An intent, not an entitlement. Today nothing
#                creates PENDING (both booking-creation paths write
#                CONFIRMED explicitly: bookings/service.py create_booking
#                and waitlist/service.py confirm_waitlist), but Booking.
#                status carries BOTH default=PENDING and
#                server_default=PENDING (bookings/models.py), so ANY future
#                insert that omits status would otherwise mint a student
#                with access to every students-only practice by that master.
#                This set closes that latent hole by construction rather
#                than by relying on both creators continuing to be explicit.
#   CANCELLED -- EXCLUDED, unchanged.
#
# NOT an alias of practices/service.py's ZOOM_VISIBLE_BOOKING_STATUSES /
# _ACCESS_GRANTING_STATUSES, and the difference is the point: those two ARE
# each other (one is literally an alias of the other) because they answer
# the same PER-PRACTICE question -- "may this viewer see THIS practice's
# zoom link / read THIS restricted practice" -- where a NO_SHOW must not
# hand out a live meeting link. This set answers a PER-MASTER question:
# "is this person one of that master's students at all". Same reasoning
# about PENDING, different membership, different question; aliasing them
# would let a change to either silently move the other.
#
# NOT groups_service._derived_students_base's rule either -- see this
# module's header: that is the DISPLAY predicate, and display is wide on
# purpose.
STUDENT_ENTITLEMENT_STATUSES = {
    BookingStatus.CONFIRMED.value,
    BookingStatus.ATTENDED.value,
    BookingStatus.NO_SHOW.value,
}


def _blocked_clause(user_id: UUID) -> ColumnElement[bool]:
    """True iff `user_id` is blocked by the (correlated) Practice's master."""
    return (
        select(MasterStudent.id)
        .where(
            MasterStudent.master_id == Practice.master_id,
            MasterStudent.student_user_id == user_id,
            MasterStudent.blocked_at.is_not(None),
        )
        .exists()
    )


def _addressee_clause(user_id: UUID) -> ColumnElement[bool]:
    """True iff `user_id` may see the (correlated) «Личная» practice by
    the audience 'addressee' (BE-368, module header): he is its addressee,
    or he holds its one-time link -- spent by him, not revoked by a newer
    link -- and that link has no request that ended (declined, expired,
    cancelled; an accepted one made him the addressee). So the holder sees
    the practice from the moment he opens the link until the master's
    decision, and not a moment after a refusal."""
    ended_request = (
        select(OneOnOneRequest.id)
        .where(
            OneOnOneRequest.link_id == OneOnOneLink.id,
            OneOnOneRequest.status != OneOnOneRequestStatus.OPEN.value,
        )
        .correlate(OneOnOneLink)
    )
    holds_link = (
        select(OneOnOneLink.id)
        .where(
            OneOnOneLink.practice_id == Practice.id,
            OneOnOneLink.spent_by_user_id == user_id,
            OneOnOneLink.revoked_at.is_(None),
            ~exists(ended_request),
        )
        .correlate(Practice)
    )
    return or_(Practice.addressee_user_id == user_id, exists(holds_link))


def _school_blocked_clause(user_id: UUID) -> ColumnElement[bool]:
    """True iff `user_id` is blocked in the school the (correlated) Practice
    belongs to (BE-79, school_block).

    A practice without a school (school_id NULL) matches no block
    row, so the clause is false there by construction -- no separate
    branch. The block closes EVERY practice of the school, public ones
    included (gate ruling 1, 3 October): unlike the audience branches it
    is not a question of who the practice is for, but of who is shut out
    of the school.

    The same fact as schools/service.py::_blocked_in_school, written
    here as a correlated clause because this module imports models only.
    """
    return (
        select(SchoolBlock.id)
        .where(
            SchoolBlock.school_id == Practice.school_id,
            SchoolBlock.user_id == user_id,
        )
        .exists()
    )


def _has_student_entitlement_clause(user_id: UUID) -> ColumnElement[bool]:
    """True iff `user_id` holds >= 1 booking in STUDENT_ENTITLEMENT_STATUSES
    on ANY practice by the (correlated) Practice's master, OR joined by that
    master's link into his students (BE-370 -- the module header says why
    the right was widened, and by that source only).

    T-20 rename (was `_is_student_clause`): the old name claimed to answer
    "is this person a student", which is ALSO what the master's students
    LIST answers -- with a different, wider rule. This one answers only
    "does this person hold the RIGHT to enter this master's students-only
    practices". Two questions, two names, so no future reader reconciles
    them back into one by accident.

    Aliased self-join: the outer query already selects FROM Practice, so the
    "does this master have OTHER practices this user booked" lookup needs
    its own reference to avoid colliding with the outer one.
    """
    master_practice = aliased(Practice)
    booked = (
        select(Booking.id)
        .join(master_practice, Booking.practice_id == master_practice.id)
        .where(
            master_practice.master_id == Practice.master_id,
            Booking.user_id == user_id,
            Booking.status.in_(STUDENT_ENTITLEMENT_STATUSES),
        )
        .exists()
    )
    joined = (
        select(MasterStudentJoin.id)
        .where(
            MasterStudentJoin.master_id == Practice.master_id,
            MasterStudentJoin.student_user_id == user_id,
        )
        .exists()
    )
    return or_(booked, joined)


def _is_group_member_clause(user_id: UUID) -> ColumnElement[bool]:
    """True iff `user_id` is a member of at least one of the (correlated)
    Practice's target groups (practice_audience_group)."""
    return (
        select(PracticeAudienceGroup.id)
        .join(
            MasterGroupMembership,
            MasterGroupMembership.group_id == PracticeAudienceGroup.group_id,
        )
        .where(
            PracticeAudienceGroup.practice_id == Practice.id,
            MasterGroupMembership.student_user_id == user_id,
        )
        .exists()
    )


def _curator_profile_verified(user_id_col: ColumnElement) -> ColumnElement[bool]:
    """Correlated EXISTS: this user holds a verified MasterProfile right now.

    THIRD COPY OF THIS PREDICATE IN THE TREE, deliberately. The twins are
    schools/service.py::_verified_profile_exists (the schools module's
    own) and admin/schools/service.py::_profile_verified (ruled a
    considered duplicate in GT-9). Both are private to their modules, and
    importing a private helper across a module boundary would tie the
    audience gate -- the single predicate guarding every practice on the
    platform -- to the internals of two other modules. A copy is the cheaper
    trade; all three are named here so the next reader finds them together.

    Projects user_id, not id: MasterProfile's PRIMARY KEY *is* user_id
    (masters/models.py), and MasterProfile.id raises AttributeError while
    the query is being built.
    """
    return (
        select(MasterProfile.user_id)
        .where(
            MasterProfile.user_id == user_id_col,
            MasterProfile.data["account"]["status"].as_string() == "verified",
        )
        .exists()
    )


def _master_in_school_clause(
    master_id_col: ColumnElement,
) -> ColumnElement[bool]:
    """True iff this master still belongs to the (correlated) School.

    THE HEART OF THIS AUDIENCE (owner ruling, 2026-08-22). The other three
    audience kinds ask only about the VIEWER; this one also asks about the
    master, because a school's audience is lent to a teacher rather than
    given. A master who leaves the school, or is removed by its curator,
    stops broadcasting into a room that is no longer theirs -- and stops
    the moment the membership row goes, with nobody editing the practice.

    Belongs = curator of the school, OR a kind='master' member whose own
    profile is verified right now. The verification check is not
    decoration: a suspended master is already hidden from the school's
    roster (I-4), and a hidden teacher whose practices still reached the
    school would contradict the page one screen away.

    Correlated to School: the calling query must have school in
    its FROM.

    Its history-side twin is practice_in_school_clause below, which
    deliberately does NOT ask this question; the reasoning lives there.
    """
    return or_(
        School.curator_user_id == master_id_col,
        select(SchoolMember.id)
        .where(
            SchoolMember.school_id == School.id,
            SchoolMember.user_id == master_id_col,
            SchoolMember.kind == SchoolMemberKind.MASTER.value,
            _curator_profile_verified(master_id_col),
        )
        .exists(),
    )


def _viewer_in_school_clause(user_id: UUID) -> ColumnElement[bool]:
    """True iff this viewer belongs to the (correlated) School at all.

    ANY kind of membership counts, and so does being the curator -- the
    school sees its own practices whether you teach there or study there.
    Deliberately NOT symmetrical with the master clause above: the master
    side asks "is this person still entitled to use this room", the viewer
    side asks "is this person in the room". Two different questions that
    happen to touch the same table.

    No verification check here either: a student has no MasterProfile to
    verify, and a suspended master-member is still a member of the school
    (GT-1 kept their row and only hid them from the roster). Losing sight of
    the school's practices is not part of what suspension means.
    """
    return or_(
        School.curator_user_id == user_id,
        select(SchoolMember.id)
        .where(
            SchoolMember.school_id == School.id,
            SchoolMember.user_id == user_id,
        )
        .exists(),
    )


def _is_school_audience_clause(user_id: UUID) -> ColumnElement[bool]:
    """True iff `user_id` may see the (correlated) Practice through the
    school it BELONGS TO (Practice.school_id, BE-74).

    Three conditions on that school's row, all required:
      1. the school is ACTIVE -- its curator is verified right now (I-6),
         the same rule that makes an inactive school a 404 for its own
         members;
      2. the viewer belongs to that school;
      3. the practice's master still belongs to that school.

    EXISTS over school rather than a join: the conditions below are
    correlated to School, and the caller's query selects FROM
    Practice -- the EXISTS is what gives them a school row to stand on
    without adding one to the caller's FROM. A 'schools' practice
    always has a school (ck_practices_school_audience_has_school; one that
    loses its school is turned public, BE-74 migration trigger).

    THE SCHOOLS KILLSWITCH IS CHECKED HERE, AND HERE IS THE WHOLE READ
    SIDE OF IT (GT-19). One false() closes both consumers at once, because
    both reach the question through this clause:
      - viewer_audience_clause -- the SCHOOLS arm of its or_()
        evaluates false, so such a practice leaves every feed except its
        own master's (list_public_practices ORs in
        `Practice.master_id == user.id` separately);
      - assert_viewer_can_access_practice -- its SCHOOLS branch asks
        this same clause via _clause_true_for and raises not_in_audience
        when it is false.
    That is why neither of them grew an `if` of its own. A copy in each
    would be two places to keep in step for one fact, and the whole point
    of a killswitch is one check rather than fifteen.

    NOT GATED: the H-R2-8 read grandfather in practices/service.py, which
    runs BEFORE the audience assert -- somebody holding an access-granting
    booking keeps reading the practice they paid for. Switching a feature
    off must not retroactively remove access that already exists; this
    brake exists to stop the audience from cutting into other people's
    calendars, not to cancel purchases.
    """
    if not settings.option_schools:
        return false()

    return (
        select(School.id)
        .where(
            School.id == Practice.school_id,
            _curator_profile_verified(School.curator_user_id),
            _viewer_in_school_clause(user_id),
            _master_in_school_clause(Practice.master_id),
        )
        .exists()
    )


def _closed_school_student(
    member_user: UUID | ColumnElement,
) -> ColumnElement[bool]:
    """True iff the (correlated) School is closed and ACTIVE (curator
    verified, I-6) and `member_user` is its student (kind='student').
    `member_user` is a person's id or a column of the enclosing SELECT --
    the body of closed_schools_of_student and of
    closed_school_names_of_students below, the one definition in two
    shapes (BE-397)."""
    return and_(
        School.is_closed.is_(True),
        _curator_profile_verified(School.curator_user_id),
        select(SchoolMember.id)
        .where(
            SchoolMember.school_id == School.id,
            SchoolMember.user_id == member_user,
            SchoolMember.kind == SchoolMemberKind.STUDENT.value,
        )
        .exists(),
    )


def closed_schools_of_student(user_id: UUID) -> Select:
    """SELECT School.id of every closed, ACTIVE school (curator verified,
    I-6) where `user_id` is a student (kind='student'). The ONE definition
    of "a closed school's student": the isolation below reads it, and so
    does the decision whether the company pays a booking (BE-317,
    company_limits/service.py decide_payer), which the outcome's B2B
    snapshot then reads from the purchase -- what a student may see and
    what his company pays for cannot part ways.

    A person's id, not a column: as the inner SELECT of an IN, a column of
    an outer query does not reach the EXISTS two levels down -- it would
    stand there as a table of its own, "every closed school with any
    student" (gate BE-397). For many people at once:
    closed_school_names_of_students."""
    return select(School.id).where(_closed_school_student(user_id))


def closed_school_names_of_students(user_ids: Collection[UUID]) -> Select:
    """SELECT (User.id, School.name) -- the companies of each of `user_ids`
    by the definition of closed_schools_of_student, for a page of people at
    once (BE-397, a master's view of his clients: bookings/client_contacts.py).
    One row per person and company, ordered by the company's name then id,
    so each person's names come out in that order; a person with none has
    no row. The definition is the JOIN's condition: both correlations --
    the school and the person -- reach the EXISTS from this one SELECT."""
    return (
        select(User.id, School.name)
        .join(School, _closed_school_student(User.id))
        .where(User.id.in_(user_ids))
        .order_by(School.name, School.id)
    )


def closed_school_clause(user_id: UUID) -> ColumnElement[bool]:
    """True iff the (correlated) Practice is within what a CLOSED school
    leaves this viewer (BE-247).

    A student (kind='student') of a closed, active school -- the company of
    a B2B client -- sees and books ONLY the practices of his closed
    school(s): practice.school_id one of them. Everything else (practices
    outside any school, of other schools, of open schools he also belongs
    to) is hidden and refused, through every door this module serves. That
    is what makes a booking's company unambiguous: a closed school's
    student can only ever book his company's practices -- whether the
    company pays a booking is decided when it is made (BE-317,
    company_limits/service.py decide_payer).

    Not isolated, so the clause is true for them:
      - a person who is no closed school's student -- every school open
        (VELO), a master-member, a curator: the school as it always was;
      - an admin, even one who is a student of a closed school;
      - a student of a closed school that is not ACTIVE (its curator not
        verified right now, I-6) -- a frozen school does not hold its
        students in it;
      - everyone while the schools option is off -- the killswitch of
        _is_school_audience_clause: no schools, no closed schools.

    ONE MORE CONDITION OF THE ONE MECHANISM, not a second one: AND-ed into
    viewer_audience_clause (every feed) and asked by
    assert_viewer_can_access_practice (every gate) through _clause_true_for,
    as the blocks are. The read grandfather of practices/service.py (a
    booking already held) runs before the gate and is untouched: closing a
    school strips nobody of a practice already booked (policy B).
    """
    if not settings.option_schools:
        return true()
    closed_schools_of_viewer = closed_schools_of_student(user_id)
    viewer_is_admin = (
        select(User.id)
        .where(User.id == user_id, User.role == UserRole.ADMIN.value)
        .exists()
    )
    return or_(
        viewer_is_admin,
        ~closed_schools_of_viewer.exists(),
        Practice.school_id.in_(closed_schools_of_viewer),
    )


def master_broadcasts_to_school_clause(master_id: UUID) -> ColumnElement[bool]:
    """_master_in_school_clause for a literal master id (BE-30).

    The same body and the same question -- "does this school still accept
    this teacher's practices" -- reachable from outside this module. The
    private form takes a COLUMN because the audience query correlates it
    against Practice.master_id; a caller holding one id in hand would
    otherwise have to write the or_() again, and a second copy of the heart
    of this audience is exactly what the private one's docstring warns
    about.
    """
    return _master_in_school_clause(master_id)


def practice_in_school_clause(school_id: UUID) -> ColumnElement[bool]:
    """True iff the (correlated) Practice BELONGS TO this school (BE-74).

    THIS ONE ANSWERS "WHAT HAPPENED"; _master_in_school_clause above
    answers "what to show now", and the two are meant to disagree. Owner
    ruling, 2026-09-10: masters can be invited into a school for a season
    and collaboration between schools is normal, so a practice made in the
    school stays the school's after the teacher walks out -- the owner of a
    practice never changes, so neither does this answer.

    BELONGING IS NOT VISIBILITY IN THE SCHOOL'S FEEDBACK. Which of these
    practices the school's feedback shows is practice_in_school_feedback_
    clause below (BE-75): of a departed master, the conducted ones only.

    EVERY AUDIENCE COUNTS, public included (owner ruling, 2026-10-01, Q4):
    a public practice made in the school is the school's, and so is what
    its participants wrote. A practice whose school was deleted has no
    owner and belongs to no school's history -- there is no school left to
    read it.

    A plain equality on the practice's own column: no membership, no
    verification, no status of the practice, and nothing to deduplicate.
    Correlated to the module-level Practice table: the calling query must
    select FROM Practice, the same contract the clauses above state. NO
    KILLSWITCH CHECK HERE, unlike _is_school_audience_clause: this
    predicate's callers sit behind the curator router's router-level
    gate (_require_schools), and a flag answered in two places is a
    flag with a hole in it.
    """
    return Practice.school_id == school_id


def practice_in_school_feedback_clause(school_id: UUID) -> ColumnElement[bool]:
    """True iff the (correlated) Practice counts in this school's FEEDBACK
    -- the curator's check-in and review feeds, the all-time feedback
    aggregate of the school's analytics, a student's dossier (BE-75).

    THE SCHOOL'S PRACTICES (practice_in_school_clause), MINUS the
    practices a DEPARTED master never conducted. Owner ruling, 2026-10-03:
    what a departed master conducted is the school's history and stays
    (ruling of 2026-09-10); what they did not -- any status other than
    COMPLETED: draft, scheduled, live, cancelled, deleted -- leaves the
    school's feedback with them. One clause for every consumer, so the
    feeds, the aggregate and the dossier can never disagree on a number.

    DEPARTED = the practice's master is neither the school's curator nor
    holds a school_member row in it, of ANY kind, RIGHT NOW. That is
    exactly "left" (leave_school) or "removed by the curator"
    (remove_school_member) -- both delete the row. Not departed:
      - the curator, who has no row by design (I-2) -- hence the separate
        arm; a transfer's new curator lost their row and gained this arm,
        the previous one gained a kind='master' row;
      - a demoted master: demote_school_master keeps the row and
        only sets kind='student';
      - a master whose status the platform revoked: revoke_master does not
        touch the school's tables;
      - a master who left and was let back in: the state is read now, not
        from the journal.
    Deliberately NOT _master_in_school_clause: that one requires
    kind='master' and a verified profile, and would drop the demoted and the
    revoked -- both of whom the ruling keeps.

    The status arm is a no-op for reviews today, and it stays on them on
    purpose: a review is written only on a COMPLETED practice
    (diary/service.py upsert_feedback) and COMPLETED is terminal. The same
    holds for ATTENDED bookings, which are written only by the
    finalization that completes the practice. Applying one clause to all
    of them is what keeps "one rule" from becoming two the day either of
    those facts changes.

    Correlated to the module-level Practice table, like the clause above:
    the calling query must select FROM Practice. The membership and curator
    tests are correlated on the literal group id, not on
    Practice.school_id -- the first conjunct already pins the two
    together, and a test against "any school" would let a master who is
    still in school B keep their unconducted practices of school A.
    """
    master_is_curator = (
        select(School.id)
        .where(
            School.id == school_id,
            School.curator_user_id == Practice.master_id,
        )
        .exists()
    )
    master_is_member = (
        select(SchoolMember.id)
        .where(
            SchoolMember.school_id == school_id,
            SchoolMember.user_id == Practice.master_id,
        )
        .exists()
    )
    return and_(
        practice_in_school_clause(school_id),
        or_(
            Practice.status == PracticeStatus.COMPLETED.value,
            master_is_curator,
            master_is_member,
        ),
    )


def reachable_clause(user_id: UUID) -> ColumnElement[bool]:
    """True iff nothing PERSONAL keeps `user_id` from the (correlated)
    Practice whatever its audience: not blocked by its master, not blocked
    in its school, not isolated away from it by a closed school -- the
    three first conditions of viewer_audience_clause, the same clauses.
    BE-368: the check of a «Личная»'s addressee before he is named
    (practices/one_on_one_service.py) and of a link's opener."""
    return and_(
        ~_blocked_clause(user_id),
        ~_school_blocked_clause(user_id),
        closed_school_clause(user_id),
    )


async def clause_true_for(
    practice_id: UUID, clause: ColumnElement[bool], session: AsyncSession,
) -> bool:
    """_clause_true_for, for the modules beside this one (BE-368)."""
    return await _clause_true_for(practice_id, clause, session)


def viewer_audience_clause(user_id: UUID) -> ColumnElement[bool]:
    """SQL boolean expression correlated to the module-level Practice table
    -- the caller's query MUST select FROM Practice (directly, or via a
    JOIN that includes it). Used as a plain filters.append() entry, same
    shape as every other list_public_practices filter.
    """
    audience_ok = or_(
        Practice.audience_kind == AudienceKind.PUBLIC.value,
        and_(
            Practice.audience_kind == AudienceKind.STUDENTS.value,
            _has_student_entitlement_clause(user_id),
        ),
        and_(
            Practice.audience_kind == AudienceKind.GROUPS.value,
            _is_group_member_clause(user_id),
        ),
        and_(
            Practice.audience_kind == AudienceKind.SCHOOLS.value,
            _is_school_audience_clause(user_id),
        ),
        and_(
            Practice.audience_kind == AudienceKind.ADDRESSEE.value,
            _addressee_clause(user_id),
        ),
    )
    return and_(reachable_clause(user_id), audience_ok)


async def _clause_true_for(
    practice_id: UUID, clause: ColumnElement[bool], session: AsyncSession,
) -> bool:
    """Evaluate one of the _*_clause() expressions against a single,
    already-known practice_id (correlation target for the clause)."""
    row = (
        await session.execute(
            select(Practice.id).where(Practice.id == practice_id, clause).limit(1)
        )
    ).first()
    return row is not None


async def _refuse_school_blocked(
    user_id: UUID, practice: Practice, session: AsyncSession,
) -> None:
    """403 blocked_in_school if the viewer is blocked in this practice's
    school (BE-79). Shared by both gates below -- the full one and the
    check-in one -- so the code and message are one.

    ORDER (gate ruling, 3 October): after the master's own block and before
    any audience branch. Before the audience on purpose: a blocked person
    has no member row, so a 'schools' practice would otherwise
    answer not_in_audience and hide the real reason; the master's block
    first because it predates this one and its code is the one the
    frontend already maps.

    Callers that create something (create_booking, join_waitlist,
    confirm_waitlist) read this under the practice lock and AFTER taking
    the viewer's member row FOR KEY SHARE (lock_school_member_key_share
    below) -- that is what makes the read current against a concurrent
    block (K2).
    """
    if practice.school_id is None:
        return
    if await _clause_true_for(
        practice.id, _school_blocked_clause(user_id), session,
    ):
        raise ForbiddenError(
            "You are blocked in this school", code="blocked_in_school",
        )


async def lock_school_member_key_share(
    user_id: UUID, practice_id: UUID, session: AsyncSession,
) -> None:
    """K2 (BE-79): take the viewer's member row in the practice's school
    FOR KEY SHARE, BEFORE the caller locks the practice.

    Called by every path that creates a booking or a waitlist entry
    (create_booking, join_waitlist, confirm_waitlist). A school block
    DELETEs exactly this row first thing (block_school_member), and
    KEY SHARE conflicts with a DELETE and with nothing else a member row's
    writers do: a no-op UPDATE of _lock_member (transfers, offers) or a
    change of kind leaves the key alone. So the two serialise and nobody
    else queues behind a booking:
      - the block went first: this waits for it, finds no row, and the
        caller's gate then reads the committed block row -> 403;
      - this went first: the block's DELETE waits until the booking
        commits, and the block then finds that booking in its own re-read
        under the practice lock and cancels it.
    Order: member -> practice, the order of schools/service.py's
    header. A viewer with no member row (not in the school, or the
    curator) takes nothing -- a person who is not a member cannot be
    blocked by a concurrent call, the block of a non-member is a 404.

    The school is read off the practice WITHOUT a lock: the lock on the
    practice comes after this, by the order. school_id has one
    writer after creation -- delete_school, which NULLs it -- and
    a practice that lost its school between this read and the caller's
    lock has no school to be blocked in; the gate reads the locked row.
    """
    school_id = (
        await session.execute(
            select(Practice.school_id).where(Practice.id == practice_id)
        )
    ).scalar_one_or_none()
    if school_id is None:
        return
    await session.execute(
        select(SchoolMember.id)
        .where(
            SchoolMember.school_id == school_id,
            SchoolMember.user_id == user_id,
        )
        .with_for_update(key_share=True, read=True)
    )


async def assert_viewer_can_access_practice(
    user_id: UUID, practice: Practice, session: AsyncSession,
) -> None:
    """Raise ForbiddenError if `user_id` is blocked by the practice's master,
    blocked in the practice's school (BE-79), or outside the practice's
    configured audience. Same rules as
    viewer_audience_clause, evaluated per-case here so the caller (and, via
    the machine code, the frontend) can tell WHICH reason applies.

    Codes: "blocked_by_master", "blocked_in_school" (BE-79, see
    _refuse_school_blocked for the order), "school_closed" (BE-247: a
    closed school's student, outside it), "not_a_student",
    "not_in_audience" (the groups case, also the fail-closed default for an
    unrecognized audience_kind -- see below). Frontend maps each to its own Russian
    message -- see diary/checkins_service.py upsert_checkin's docstring for
    the exact strings and where they surface.

    OWNER BYPASS (P5 hardening, PROMPT №596): matches list_public_practices's
    own `or_(Practice.master_id == user.id, viewer_audience_clause(user.id))`
    filter (listing_service.py) -- so the gate and the feed filter agree by
    construction, not by caller discipline. VERIFIED INERT today: every call
    site already rejects a master acting on their OWN practice BEFORE ever
    reaching this function --
      - create_booking: `if practice.master_id == user.id: raise
        BadRequestError("Cannot book your own practice")`
        (bookings/service.py:240-241)
      - confirm_waitlist: unreachable transitively -- a Waitlist row can only
        exist via join_waitlist, which itself rejects `practice.master_id ==
        user.id` with "Cannot join waitlist for your own practice"
        (waitlist/service.py:136-137)
    So this bypass changes no live behavior; it removes the shared
    function's dependence on that caller discipline continuing to hold.

    RETROACTIVE POLICY (B) (H-R2-8): upsert_checkin is NO LONGER a caller
    of this FULL predicate. A CONFIRMED booking grandfathers the holder
    through audience NARROWING (an impersonal reconfiguration must not
    strip access already paid for -- the R2 symmetry), while a personal
    BLOCK (targeted moderation) still refuses the check-in ACTION.
    Check-in therefore calls assert_viewer_not_blocked below -- ONLY the
    blocked probe, with the audience branches structurally unreachable
    rather than flag-disabled. The four remaining callers of the full
    predicate (create_booking, join_waitlist, confirm_waitlist,
    assert_practice_readable's stranger gate) are byte-for-byte unchanged:
    the audience gate stays fully alive for NEW acquisitions.
    """
    if practice.master_id == user_id:
        return

    # BE-368: a «Личная» -- the whole predicate in one probe, and one
    # answer for every refusal: the practice is not there (module header).
    if practice.audience_kind == AudienceKind.ADDRESSEE.value:
        if not await _clause_true_for(
            practice.id, viewer_audience_clause(user_id), session,
        ):
            raise NotFoundError("Practice not found")
        return

    if await _clause_true_for(practice.id, _blocked_clause(user_id), session):
        raise ForbiddenError(
            "You are blocked by this practice's master", code="blocked_by_master",
        )

    await _refuse_school_blocked(user_id, practice, session)
    # BE-247: a closed school's student, outside his closed school(s).
    if not await _clause_true_for(
        practice.id, closed_school_clause(user_id), session,
    ):
        raise ForbiddenError(
            "Your school lets you book its own practices only",
            code="school_closed",
        )

    if practice.audience_kind == AudienceKind.PUBLIC.value:
        return

    if practice.audience_kind == AudienceKind.STUDENTS.value:
        if not await _clause_true_for(
            practice.id, _has_student_entitlement_clause(user_id), session,
        ):
            raise ForbiddenError(
                "This practice is only open to the master's students",
                code="not_a_student",
            )
        return

    if practice.audience_kind == AudienceKind.GROUPS.value:
        if not await _clause_true_for(
            practice.id, _is_group_member_clause(user_id), session,
        ):
            raise ForbiddenError(
                "You are not a member of this practice's target group(s)",
                code="not_in_audience",
            )
        return

    if practice.audience_kind == AudienceKind.SCHOOLS.value:
        # SAME machine code as the groups branch, on purpose: "you are not
        # in the audience" is one fact to the person refused, the frontend
        # already has a message for it, and a distinct code would tell a
        # stranger WHICH kind of restriction they hit -- i.e. which school
        # membership is worth probing for.
        #
        # ONE clause covers three failures indistinguishably: the school is
        # frozen, the viewer is not in it, or the MASTER has left it. The
        # third has no equivalent in any branch above, and it is the reason
        # this audience can go dark with nobody touching the practice.
        if not await _clause_true_for(
            practice.id, _is_school_audience_clause(user_id), session,
        ):
            raise ForbiddenError(
                "You are not a member of this practice's school",
                code="not_in_audience",
            )
        return

    # FAIL-CLOSED (P5 hardening, PROMPT №596): an unrecognized audience_kind
    # is DENIED, not silently allowed -- matches viewer_audience_clause's SQL
    # `or_`, which likewise matches none of its three explicit branches and
    # so evaluates false for anything else. AudienceKind has exactly four
    # members today (models.py), so this is unreachable in practice; it
    # exists so a future 5th value fails closed here too, instead of
    # silently falling through to the last rule above (the previous
    # implicit-else shape) or, worse, being allowed.
    #
    # GT-11: the 4th value this guard was written for has now ARRIVED and
    # has its own branch above. The guard stays. It was never about that
    # particular missing value -- it is about there always being one.
    # BE-368: so did a 5th ('addressee'), answered at the top as a 404.
    raise ForbiddenError(
        "Unrecognized audience_kind", code="not_in_audience",
    )


async def assert_viewer_not_blocked(
    user_id: UUID, practice: Practice, session: AsyncSession,
) -> None:
    """Raise ForbiddenError ONLY if `user_id` is personally blocked -- by the
    practice's master, or in the practice's school (BE-79) -- the blocked
    probes of the full predicate above, without the audience branches.

    The school block refuses the check-in of a PAST practice of the school
    as well (gate ruling R7, 3 October), as the master's block does since
    BE-92: the booking stays history (B6), the action is refused.

    RETROACTIVE POLICY (B) (H-R2-8): the dedicated entry point for
    diary/checkins_service.py upsert_checkin. It runs only for holders of
    a live (not cancelled) booking -- booking-first, NotFound without one;
    a check-in itself still needs CONFIRMED (BE-92) -- and decision (B)
    grandfathers that paid access through audience
    NARROWING: narrowing is an impersonal reconfiguration and must not
    retroactively strip access already bought. A personal BLOCK is
    targeted moderation and still refuses the ACTION. A separate
    function -- not a bool flag on the full predicate -- so the audience
    branches are structurally unreachable on this path, not merely
    switched off, and no future caller can "make it work" by passing
    True.

    Message and code are byte-for-byte the full predicate's blocked
    branch (frontend mapping unchanged). Same _blocked_clause / same
    _clause_true_for -- nothing reimplemented.

    OWNER BYPASS mirrored from the parent (P5 hardening, ПРОМТ №596),
    and the parent's old inertness argument for check-in lives HERE now:
    unreachable transitively -- upsert_checkin requires an existing live
    Booking, and a booking can only be created via the gated
    paths (create_booking / confirm_waitlist), both of which reject a
    master acting on their own practice. Kept anyway so this function,
    like its parent, does not depend on that caller discipline
    continuing to hold.

    FLOW NOTE (defense in depth, verified H-R2-8): the live block flow
    (groups_service.block_student) cancels+refunds the student's FUTURE
    confirmed bookings, and the check-in window closes AT scheduled_at
    -- so any practice still check-in-able is "future" and its booking
    is cancelled by the block itself, landing on the booking-first
    NotFound. Before the start this 403 is therefore reachable only if
    blocked_at and a CONFIRMED booking coexist (flow changes,
    re-confirmation after an unblock..re-block, or direct state) -- kept
    as the belt to that flow's suspenders, not dead code. After the start
    it is reachable directly (BE-92): the block leaves PAST bookings
    alone, and upsert_checkin now reaches this probe for any live booking
    (confirmed, attended, no_show), so a blocked viewer of a past practice
    gets this 403 rather than "window closed". The same holds before the
    start for a PENDING booking: the block cancels only CONFIRMED future
    ones, and a pending one now reaches this probe too (it used to stop
    at the booking-first NotFound).
    """
    if practice.master_id == user_id:
        return

    if await _clause_true_for(practice.id, _blocked_clause(user_id), session):
        raise ForbiddenError(
            "You are blocked by this practice's master", code="blocked_by_master",
        )

    await _refuse_school_blocked(user_id, practice, session)


async def count_stranded_active_bookings(
    practice: Practice,
    booker_ids: list[UUID],
    proposed_audience_kind: str,
    proposed_group_ids: list[UUID],
    session: AsyncSession,
) -> int:
    """Owner Q15 (PROMPT №613): how many of `booker_ids` (this practice's
    CURRENT active bookers -- the caller, practices/service.py, already owns
    that query and its own "active" definition, _ACTIVE_BOOKING_STATUSES)
    would fail assert_viewer_can_access_practice's own rule if the practice's
    audience were saved as (proposed_audience_kind, proposed_group_ids)
    instead of whatever it is stored as right now.

    Read-only, evaluates a HYPOTHETICAL audience -- nothing here writes to
    Practice or PracticeAudienceGroup.

    Reuses _blocked_clause/_has_student_entitlement_clause UNCHANGED:
    neither depends on audience_kind or target groups, so "is this user
    blocked" / "does this user hold student entitlement with this master"
    mean exactly the same whether the audience is saved or merely
    proposed.

    T-20 CONSEQUENCE, deliberate: "active booker" (the caller's
    _ACTIVE_BOOKING_STATUSES = {PENDING, CONFIRMED}) is no longer a SUBSET
    of "student" -- PENDING is active-for-capacity but no longer an
    entitlement. A PENDING-only booker would therefore now be COUNTED as
    stranded by a narrow-to-students preview. That is the honest answer,
    not a regression: under the new gate such a booker really would be
    refused. Unreachable today (nothing creates PENDING -- see
    STUDENT_ENTITLEMENT_STATUSES), so stranded_count is numerically
    unchanged for every booking this system can currently produce.

    SCHOOLS (P5/GT-11) is the GROUPS case again, against the
    practice's OWN school (BE-74): the school is not part of the proposal,
    because neither a preview nor a PATCH can change it -- proposing
    'schools' means "for the students of the school this practice
    belongs to". The caller has already refused the kind for a practice
    without a school (check_school_audience). ONE deliberate difference
    from GROUPS: the membership lookup also accepts the school's CURATOR.
    A curator holds no school_member row at all (I-2 -- ownership
    lives in school.curator_user_id and nowhere else), so a literal
    mirror of the query below would report a curator who booked their own
    school's practice as stranded by an audience they are the centre of.
    Named here because the next reader's instinct will be to "align" this
    with its model.

    WHAT THIS FUNCTION DELIBERATELY DOES NOT CHECK for that kind: whether
    the practice's MASTER still belongs to the school. That
    condition can black out the audience entirely, but it is not a
    consequence of the change being previewed -- the master is not editing
    their own membership here. Folding it in would answer a question nobody
    asked ("would this practice be visible at all") with a number the master
    reads as "this is what your edit costs", and alarm them at a moment when
    they have done nothing.

    The GROUPS case can't reuse
    _is_group_member_clause as-is -- that function joins through THIS
    practice's ALREADY-SAVED PracticeAudienceGroup rows, and a proposal
    that hasn't been saved has nothing there to join against -- so it
    checks MasterGroupMembership against the proposed group_ids directly:
    same table, same join key (student_user_id + group_id), just fed an
    explicit set instead of this practice's persisted rows. This is the
    one piece that couldn't be a literal function call; every other
    condition is the exact, unmodified predicate the real gate uses.
    """
    if not booker_ids:
        return 0

    proposed_member_ids: set[UUID] = set()
    if proposed_audience_kind == AudienceKind.GROUPS.value and proposed_group_ids:
        proposed_member_ids = set(
            (
                await session.execute(
                    select(MasterGroupMembership.student_user_id).where(
                        MasterGroupMembership.group_id.in_(proposed_group_ids),
                        MasterGroupMembership.student_user_id.in_(booker_ids),
                    )
                )
            )
            .scalars()
            .all()
        )

    school_id = practice.school_id
    proposed_school_member_ids: set[UUID] = set()
    if (
        proposed_audience_kind == AudienceKind.SCHOOLS.value
        and school_id is not None
    ):
        proposed_school_member_ids = set(
            (
                await session.execute(
                    select(SchoolMember.user_id).where(
                        SchoolMember.school_id == school_id,
                        SchoolMember.user_id.in_(booker_ids),
                    )
                )
            )
            .scalars()
            .all()
        )
        # The school's curator, added separately -- see the docstring: they
        # have no membership row to find.
        proposed_school_member_ids |= set(
            (
                await session.execute(
                    select(School.curator_user_id).where(
                        School.id == school_id,
                        School.curator_user_id.in_(booker_ids),
                    )
                )
            )
            .scalars()
            .all()
        )

    stranded = 0
    for user_id in booker_ids:
        # Already outside every audience today -- not this change's doing.
        # (Provably can't occur in practice: block_student already cancels
        # a blocked student's active bookings on this master's practices --
        # kept anyway for exact fidelity with assert_viewer_can_access_
        # practice's own precedence, not as a load-bearing branch.)
        if await _clause_true_for(practice.id, _blocked_clause(user_id), session):
            continue
        if proposed_audience_kind == AudienceKind.PUBLIC.value:
            continue
        if proposed_audience_kind == AudienceKind.STUDENTS.value:
            if await _clause_true_for(
                practice.id, _has_student_entitlement_clause(user_id), session,
            ):
                continue
            stranded += 1
            continue
        if proposed_audience_kind == AudienceKind.GROUPS.value:
            if user_id in proposed_member_ids:
                continue
            stranded += 1
            continue
        if proposed_audience_kind == AudienceKind.SCHOOLS.value:
            if user_id in proposed_school_member_ids:
                continue
            stranded += 1
            continue
        # Unrecognized kind -- fail closed, matches
        # assert_viewer_can_access_practice's own fail-closed default.
        stranded += 1

    return stranded


async def school_audience_is_dark(
    practice: Practice, session: AsyncSession,
) -> bool:
    """Does this practice reach NOBODY through its school?

    P5/GT-12. Answers the master's question, not a viewer's: "my practice is
    set to my school and nobody can see it -- why". True exactly when
    audience_kind is 'schools' and the school it belongs to is not
    usable -- frozen, left by the master, or schools switched off (GT-19,
    below) -- i.e. the practice is visible only to its own master and to whoever
    already holds a booking (H-R2-8 grandfather).

    NOT A NEGATION OF _is_school_audience_clause, and deliberately a
    separate function rather than a reuse of it: that clause asks about a
    VIEWER, and there is no viewer here. Two of its three conditions carry
    over (the school is active, the master still belongs to it) and the
    third -- "the viewer belongs to the school" -- has no meaning for this
    question. Rewriting the shared clause to take an optional viewer would
    have put an if inside the predicate that guards every practice on the
    platform; a second function reusing the same two bricks is cheaper and
    cannot change anyone's access.

    A dark practice whose school still exists has NOT lost its owner, and
    the name is still reported (see school_name_for_practice). The
    master needs both halves: the flag says "nobody sees this", the name
    says WHICH school it belongs to. Reporting the flag while blanking the
    name would tell them something is broken without telling them what to
    fix. A deleted school never reaches this function as a dark practice:
    a practice that loses its school stops being 'schools' in the
    same statement (BE-74 migration trigger, and the CHECK that forbids
    'schools' without a school).

    Always False for the other three audience kinds -- not None, not
    absent: a public practice's audience cannot become unavailable, and a
    tri-state here would make every consumer handle a case that does not
    exist.
    """
    if practice.audience_kind != AudienceKind.SCHOOLS.value:
        return False

    # GT-19: with the schools killswitch off the audience IS dark, and the
    # master is told so. This is the one place the flag is REPORTED rather
    # than merely enforced, and deliberately so: the owner of a practice
    # nobody can see needs to know that, and audience_unavailable already
    # means exactly "nobody sees this". It leaks nothing -- the field
    # reaches the owner and whoever is being refused, never a stranger,
    # because the audience gate answers first.
    if not settings.option_schools:
        return True

    usable = (
        await session.execute(
            select(School.id).where(
                School.id == practice.school_id,
                _curator_profile_verified(School.curator_user_id),
                _master_in_school_clause(practice.master_id),
            )
        )
    ).scalar_one_or_none()
    return usable is None
