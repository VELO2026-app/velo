# =============================================================================
# VELO Backend -- Schools Service (P1, tz-curator-groups.md 5.2/5.4)
# =============================================================================
#
# OWNERSHIP IS THE ONLY AUTHORIZATION HERE. There is no get_current_curator
# and no is_curator flag (I-1, 3.3): the router's get_current_master already
# guarantees "verified master", and every function below re-resolves the
# school by (id, curator_user_id). A school belonging to somebody else and a
# school that does not exist both raise 404 with the same message (P-08) --
# a 403 on the former would confirm that the id is real.
#
# P-01: nothing here commits. The router flushes; get_db_session commits.
#
# LOCK ORDER (BE-95). THE ONE PLACE IT IS WRITTEN; everything below that
# depends on it points here. The isolation level is READ COMMITTED. The
# module's own rows are locked by the writes themselves and by the one FOR
# SHARE named below; the one SELECT ... FOR UPDATE here is the school
# block's, on practices and the rows under them (BE-79, below). Every
# writer takes its locks in ONE order:
#
#     member -> master profile -> transfer -> master offer -> invite
#            -> practice -> school
#
# THE SCHOOL BLOCK ROW (BE-79) sits with the member row it replaces: block
# takes member then block, unblock takes block then member. The two are
# never held in opposite orders on ONE person, because that person has one
# of the two rows, never both (SchoolBlock).
#
# THE SCHOOL BLOCK REACHES BELOW THE PRACTICE (BE-79 (1b),
# _close_school_practices_to): after the offer it takes the practices it
# touches in one statement by id, then the person's bookings and queue
# entries on them, and then each booked practice's MASTER PROFILE FOR
# UPDATE (payments/refund.py::lock_refund_owners) -- master profile AFTER
# practice, the one writer here that takes it on that side; the cancellation
# of a practice (practices/cancel_service.py, below) is the other, outside
# this module. It closes no cycle with the writers that take the profile before a
# practice (FOR SHARE: a curator publishing a master's draft, creating for
# a master, offering mastership): to wait on such a writer while holding a
# practice it wants, the block would have to hold that writer's practice
# -- a draft or a new practice of the master whose profile it refunds into
# -- and the block holds only practices with this person's booking or
# queue entry, which a draft never has, plus this person's own practices,
# whose master is this person: a publication for HIM takes his member row
# first and meets the block's DELETE there. Measured, both start orders,
# block x publication of another draft of the same master
# (tests/test_be79_school_block_access.py). The bookers' side is K2: a
# booking or a queue entry in a school takes the viewer's member row FOR
# KEY SHARE before the practice (member -> practice), so it serialises
# with the block's DELETE.
#
# THE PRACTICE (BE-74) IS THE SECOND ROW HERE THIS MODULE DOES NOT OWN.
# practices.school_id names the school a practice belongs to, and
# the writers that meet both rows take the practice first: update_practice
# and cancel_practice (practices/) hold it FOR UPDATE and then write a
# journal row -- KEY SHARE on the school -- or, cancelling as the curator,
# lock the school as its owner (_lock_school_as_owner) before writing
# anything. That cancellation refunds, and takes every row of the money
# BEFORE the school: practice -> booking -> users -> master profile ->
# school (BE-116, _lock_money_of), as the block above does. The profile
# after the school closed a cycle with every writer that takes it on the way
# to the school -- creating or publishing for a master, offering mastership:
# 40P01. A writer of SEVERAL practices takes them all before the school,
# in the one order recorded in practices/service.py (PRACTICE ROW ORDER):
# the series cancellation, update_practice changing a series root's
# audience (the root and its children, before the school) and this
# module's delete_school follow it. delete_school clears
# its practices' owner (an UPDATE of practices) before it deletes the
# school, so it waits for those writers
# instead of holding the school they are waiting for. It replaced the
# "practice audience" table at the same place in the order, for the same
# reason. Of the module's own rows TWO practice writers take one, and
# both before any practice row: create_practice for another master
# (BE-102, _effective_master_id_or_4xx) and a curator publishing a master's
# draft (BE-63, update_practice) read that master's member row and then
# their master profile FOR SHARE (_lock_school_master_or_400); the first
# then, for a series child, takes the parent practice FOR SHARE (its
# INSERT will wait on the parent's holder: BE-103 N1), locks the school as
# its owner and INSERTs the practice; the second takes the practice FOR
# UPDATE and then the school as its owner -- member -> master profile ->
# practice -> school, the order above. A
# curator's edit and delete (BE-63/BE-64, update_practice, delete_practice)
# take the practice and then the school as its owner, before any journal
# row (_relock_school_or_404 in practices/service.py). Every other practice
# writer takes none of member .. invite, so the position before the school
# closes no cycle with them.
#
# THE MASTER PROFILE (BE-59) IS THE ONE ROW HERE THIS MODULE DOES NOT OWN,
# and the one lock THIS MODULE takes by a read: offer_school_master
# reads the candidate's master_profiles row FOR SHARE (_lock_master_profile).
# The offer decides between "ask them to answer" and "ask them to get
# verified" by that row, and the admin paths that move it -- verify_master,
# reject_master, make_master, self-provision -- hold it FOR UPDATE
# (or by their UPDATE) while they read this person's offers
# (announce_pending_master_offers, close_pending_master_offers). Without the
# shared lock an offer and a verification landing together each read the
# other as not-yet-there, and the "become a master of this school?" prompt
# went to nobody. A FOR SHARE and not a no-op UPDATE: that idiom rewrites a
# column, and this module does not write rows of masters/. The admin side
# never takes a member row, so the position after member closes no cycle
# it could open. JUST BEFORE THE PROFILE, THE PERSON'S USERS ROW (BE-357,
# payments/service.py lock_people): users -> master_profiles
# (users/service.py ORDER). The offer's INSERT references the candidate
# (an FK's KEY SHARE); taken after the profile, it closed a cycle with a
# purchase by the candidate where he owns a ledger (a curator buying in
# his own school: his row, FOR UPDATE until BE-419, then his profile). The
# same row is
# what serialises the offer with the writers that CREATE a profile --
# make_master and the self-provision take it FOR NO KEY UPDATE before
# their INSERT -- where there is no profile row to lock (_lock_master_
# profile). It comes after the member row, not before: a purchase of this
# school's practice takes the member row (KEY SHARE) before its buyer's
# row, and the offer's member lock would meet it the other way round.
#
# THE JOIN BY LINK INTO A CLOSED SCHOOL TAKES THE JOINER'S USERS ROW FOR
# SHARE (BE-316, join_school_by_token, _company_email_or_409). A company
# admits a new person only with a confirmed address, and
# auth/account.py remove_email refuses to drop the address of a closed
# school's student. Each decides on the other's row -- the join on
# users.email, the removal on school_members -- so without a lock both
# take, a join and a removal landing together each read the other as
# not-yet-there: a student of a company with no address. The removal holds
# the row FOR UPDATE (lock_user_row, for_key); FOR SHARE conflicts with it,
# so whichever comes second waits for the first to commit and then reads
# what it committed -- the removal finds the new member row, the join finds
# no address (both start orders measured, tests/test_be316_company_email.py).
# Its place: after the membership read and BEFORE the INSERT of the member
# row, which is a new key and waits for nobody (below). Two joins of one
# person into two companies at once do not wait for each other: FOR SHARE
# is compatible with itself. Only that path takes it -- an open school or
# an existing member takes nothing more than before. Rejected: KEY SHARE,
# which waits for a FOR UPDATE alone: the check would hang on the strength
# the removal happens to take; FOR NO KEY UPDATE in the join, which conflicts with
# itself and would make one person's joins queue behind each other.
#
# THE SCHOOL ROW COMES AFTER THE CHILD ROWS A FUNCTION LOCKS OR DELETES, AND
# EACH FUNCTION TAKES IT ONCE, AT THE STRENGTH IT ENDS UP NEEDING. Inserting
# a child row or a journal event locks the school too -- the FK check takes
# KEY SHARE -- so "once" counts that lock as well: a function that will also
# lock the school harder (_lock_school_as_owner, an UPDATE of the school) does
# so BEFORE it inserts, never after. A KEY SHARE taken by an insert and
# upgraded later deadlocks against anybody who took the school in between --
# measured, an appointment against a rename, in the first form of this
# order. Inserting a NEW child row after the school lock is safe: a fresh key
# waits for nobody, and the FK check is covered by the lock already held.
#
# ONE FUNCTION UPGRADES, and it is the only one allowed to.
# update_school locks the school to read what it is about to change,
# and a rename then needs the stronger lock (name is in a UNIQUE index).
# It holds no other row, and every other writer, once it has the school,
# waits for nothing further -- so the upgrade may wait for them, and they
# never wait for it in return.
#
# WHY CHILDREN FIRST AND NOT THE SCHOOL FIRST. The takers -- remove, leave,
# revoke, cancel, both declines -- already take their child row first and
# write the journal last. Group-first would have to lock every one of them
# on the school before its claim, which serialises every writer of a school.
# The functions that were out of order were delete_school (school,
# then the cascade) and the two accepts (claim, then the member row), and
# each was a deadlock against a taker -- a 500 to one side, measured in both
# start orders before this was written (BE-95 F2, BE-97).
#
# WHERE THERE IS NOTHING TO CLAIM, THE LOCK IS A NO-OP UPDATE ... RETURNING
# that rewrites a column with its own value (_lock_member, _lock_school_as_owner).
# It IS a row lock, of FOR NO KEY UPDATE strength; it is spelled as an UPDATE
# rather than as SELECT ... FOR UPDATE by decision, and it obeys the order
# above like any other lock.
#
# OWNERSHIP IS RE-CHECKED UNDER THE SCHOOL LOCK (_lock_school_as_owner), in
# the place the order gives it: after the child rows the function locks,
# before the rows it inserts. A refusal there can arrive after the function
# has already written, and those writes are undone only because
# get_db_session rolls the request back on an exception (P-01). That is a
# dependency of the functions that use it, not a property of them.
#
# THE ADMIN'S DOOR (BE-315): exclude_company_student and
# bind_company_student act for the admin, who owns no school. In the place
# of _lock_school_as_owner they take _lock_company -- the same no-op UPDATE
# of the school row at the same place of the order, with "still a company"
# (is_closed) as its condition instead of the curator: set_school_closed
# holds that row FOR UPDATE while it opens the school, so an opening and an
# admin's write serialise on it, and a write that finds the school open
# there refuses (409 school_not_closed) and is rolled back. The exclusion
# is the block's core (_block_member_core) with kind='student'; a binding
# of an excluded person is the unblock's core; a new binding takes the
# school before it INSERTs the member row and the journal. The company's
# link (BE-375) has the same two doors: company_invite and
# rotate_company_invite for the admin.
#
# =============================================================================

import secrets
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime
from typing import Any, Literal
from uuid import UUID, uuid4

from sqlalchemy import (
    ColumnElement,
    Select,
    and_,
    case,
    delete,
    func,
    null,
    or_,
    select,
    update,
)
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.app_links import SCHOOL_INVITE, invite_url
from app.core.config import settings
from app.core.events.notify import emit_notification  # BE-25
from app.core.events.reminders import practice_correlation  # BE-171
from app.core.exceptions import (
    ConflictError,
    ForbiddenError,
    NotFoundError,
    VeloError,
)
from app.modules.bookings.models import Booking, BookingStatus

# Read, not written: MasterStudent carries the curator's block (I-9), and
# the same row is what join_group_by_token checks in masters/. Importing a
# model does not modify its module.
from app.modules.masters.groups_models import MasterStudent
from app.modules.masters.models import MasterProfile

# Imported, never restated: "draft and deleted do not count" must have one
# home, or the roster and GET /masters/{id} will disagree about the same
# master. Reading from masters/service.py does not modify it -- six other
# modules already import from there, and there is no cycle.
from app.modules.masters.service import _NON_COUNTABLE_PRACTICE_STATUSES
from app.modules.payments.service import lock_people
from app.modules.practices.audience_service import (
    master_broadcasts_to_school_clause,
)
from app.modules.practices.models import (
    Practice,
    PracticeStatus,
    PracticeType,
)
from app.modules.schools.models import (
    EVENT_DATA_ACTOR_NAME,
    EVENT_DATA_KIND,
    EVENT_DATA_TARGET_NAME,
    EVENT_DATA_TARGET_USER_ID,
    School,
    SchoolBlock,
    SchoolEvent,
    SchoolEventKind,
    SchoolInvite,
    SchoolMasterOffer,
    SchoolMasterOfferState,
    SchoolMember,
    SchoolMemberKind,
    SchoolTransfer,
    school_name_key,
)
from app.modules.users.helpers import display_name
from app.modules.users.models import User
from app.modules.waitlist.models import ACTIVE_STATUSES, Waitlist, WaitlistStatus

_NAME_TAKEN_CODE = "school_name_taken"
_NO_CREATE_RIGHT_CODE = "school_creation_not_allowed"

# GT-15. THE ONE SPELLING of the admin-granted right, for the reason
# masters/models.py gives about its own JSONB: data is a dict with no model
# behind it, so a mistyped key does not fail -- it reads back as None and the
# gate silently opens or silently shuts. Written here once and imported by
# every writer (admin/masters verify + toggle, scripts/seed) and every reader
# (this module's gate, admin/users' list, the router's list response).
CAN_CREATE_SCHOOLS_KEY = "can_create_schools"


def master_can_create_schools(data: dict | None) -> bool:
    """Does this profile carry the admin-granted right to found a school?

    ABSENT AND false ARE THE SAME STATE and this function is the single
    place that says so. Verification writes the key only when the admin
    ticked the box, the admin toggle writes an explicit boolean either way,
    and a profile created by any other path (master apply, admin
    make-master, an older seed) has no key at all -- three origins, one
    meaning, no caller that has to remember which is which.

    Takes the dict, not the profile, so a caller holding a row from a join
    (admin/users' list) and a caller holding the ORM object (the router)
    ask the same question through the same body.
    """
    account = (data or {}).get("account") or {}
    return bool(account.get(CAN_CREATE_SCHOOLS_KEY))


def _can_create_schools_exists(
    user_id_col: ColumnElement | UUID,
) -> ColumnElement[bool]:
    """The same question as master_can_create_schools, asked in SQL.

    Twin of _verified_profile_exists below, and shaped like it on purpose:
    a boolean CLAUSE drops into a WHERE unchanged, and the gate needs the
    answer inside the writer's transaction without pulling the profile row
    into Python just to read one key.

    NULL-safe by construction: a profile with no such key extracts to NULL,
    CAST(NULL AS BOOLEAN) is NULL, and IS TRUE turns that into false. So
    "no key" and "false" answer identically here too -- the SQL half of the
    rule master_can_create_schools states in Python.

    Projects user_id, NOT id: MasterProfile's PRIMARY KEY IS user_id and it
    has no surrogate key at all.
    """
    return (
        select(MasterProfile.user_id)
        .where(
            MasterProfile.user_id == user_id_col,
            MasterProfile.data["account"][CAN_CREATE_SCHOOLS_KEY]
            .as_boolean()
            .is_(True),
        )
        .exists()
    )


def _verified_profile_exists(
    user_id_col: ColumnElement | UUID,
) -> ColumnElement[bool]:
    """Correlated EXISTS: this user has a verified MasterProfile RIGHT NOW.

    ONE place where the JSONB path to the account status is spelled out, for
    the reason 5.4 gives: the same question is asked by the roster, by the
    masters_count, and (GT-2) by _active_school_clause over the school's
    curator. Three hand-written copies of
    data->'account'->>'status' = 'verified' would drift the day the status
    lives somewhere else.

    Written as a correlated EXISTS rather than an outer join to
    master_profiles on purpose: an EXISTS is a boolean CLAUSE, so it can be
    dropped into a WHERE, a CASE, or a counter's aggregate unchanged, which
    a join cannot. Cost is the same -- one bounded subquery per statement,
    never a query per row.

    The JSONB comparison mirrors admin/users/service.py::list_masters, which
    filters master rows by the identical expression.

    Projects user_id, NOT id: MasterProfile has no surrogate key -- its
    PRIMARY KEY IS user_id (masters/models.py), which is how the one-to-one
    with users is enforced at the database level. `MasterProfile.id` raises
    AttributeError at query-build time, i.e. inside the request, not at
    import.

    Takes a COLUMN or a plain id. Given a column it correlates to the outer
    query, which is how the roster, the counters and _active_school_clause
    use it; given a UUID it is a self-contained EXISTS that can be selected
    on its own, which is what the capability check (GT-3) needs. One
    predicate, two shapes, still one JSONB path.
    """
    return (
        select(MasterProfile.user_id)
        .where(
            MasterProfile.user_id == user_id_col,
            MasterProfile.data["account"]["status"].as_string() == "verified",
        )
        .exists()
    )


async def _get_school_or_404(
    curator_user_id: UUID, school_id: UUID, session: AsyncSession,
) -> School:
    """Resolve {id} to a school owned by THIS curator, or 404.

    No system-slug guard: unlike master_group, schools have no
    virtual members of the family ("Ученики"/"Удалённые" are a master_group
    concept), so {id} is always a real UUID and FastAPI has already rejected
    anything that is not one with a 422.
    """
    school = (
        await session.execute(
            select(School).where(
                School.id == school_id,
                School.curator_user_id == curator_user_id,
            )
        )
    ).scalar_one_or_none()
    if school is None:
        raise NotFoundError("School not found")
    return school


async def _lock_school_as_owner(
    curator_user_id: UUID, school_id: UUID, session: AsyncSession,
) -> bool:
    """Lock the school row IF it is still this curator's; True if it was.

    The school's place in the module's order (see the header): after the
    child rows the writer locks, before any row it inserts -- so that the
    school is taken once, at this strength, and never upgraded.
    _get_school_or_404 at the top of the same function is the fast path that
    produces the 404 for a stranger; this is the check that still holds when
    a transfer committed in between and the school changed hands.

    A NO-OP UPDATE, and the column it rewrites is chosen: updated_at, with
    its own value. An UPDATE needs a SET clause, and naming updated_at
    explicitly is also what keeps the mixin's onupdate from stamping it with
    now() -- which would record an edit nobody made every time a writer
    merely confirmed it still owned the school.
    """
    row = (
        await session.execute(
            update(School)
            .where(
                School.id == school_id,
                School.curator_user_id == curator_user_id,
            )
            .values(updated_at=School.updated_at)
            .returning(School.id)
            .execution_options(synchronize_session=False)
        )
    ).first()
    return row is not None


async def _lock_member(
    school_id: UUID,
    user_id: UUID,
    session: AsyncSession,
    *,
    kind: str | None = None,
) -> bool:
    """Lock this member row (of this kind, if given); True if there was one.

    The first lock of the module's order (see the header). A row that is
    gone, or whose kind has changed, answers False -- after waiting for
    whoever held it, because a concurrent writer's lock is waited out and
    the predicate is re-evaluated against what that writer committed. That
    re-evaluation is the whole point: a plain SELECT would have answered
    from the row as it was before the competitor's commit.
    """
    conditions = [
        SchoolMember.school_id == school_id,
        SchoolMember.user_id == user_id,
    ]
    if kind is not None:
        conditions.append(SchoolMember.kind == kind)
    row = (
        await session.execute(
            update(SchoolMember)
            .where(*conditions)
            .values(kind=SchoolMember.kind)
            .returning(SchoolMember.id)
            .execution_options(synchronize_session=False)
        )
    ).first()
    return row is not None


async def _counts_for_schools(
    school_ids: list[UUID], session: AsyncSession,
) -> dict[UUID, tuple[int, int]]:
    """(masters_count, students_count) for many schools in ONE query.

    One statement for the whole page, not one per school: the lesson of
    practices_count in admin/users/service.py::list_masters, where the
    per-row shape would have turned a 20-row page into 20 round trips.

    Returns a dict keyed by school id; a school with no rows at all is simply
    absent, and callers read it through .get(gid, (0, 0)) -- an empty school
    reports zeros rather than disappearing from the list.
    """
    if not school_ids:
        return {}

    is_visible_master = (
        SchoolMember.kind == SchoolMemberKind.MASTER.value
    ) & _verified_profile_exists(SchoolMember.user_id)

    rows = (
        await session.execute(
            select(
                SchoolMember.school_id,
                func.coalesce(
                    func.sum(case((is_visible_master, 1), else_=0)), 0,
                ),
                func.coalesce(
                    func.sum(
                        case(
                            (
                                SchoolMember.kind
                                == SchoolMemberKind.STUDENT.value,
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


def _school_payload(
    school: School,
    counts: tuple[int, int],
    transfer: dict | None = None,
) -> dict:
    """ORM row + its counts -> the dict the router validates into a schema."""
    masters_count, students_count = counts
    return {
        "id": school.id,
        "name": school.name,
        "description": school.description,
        "avatar_url": school.avatar_url,
        "masters_count": masters_count,
        "students_count": students_count,
        "transfer": transfer,
        "created_at": school.created_at,
    }


# ===========================================================================
# The school journal (GT-16)
#
# THIRTEEN kinds of event, written from twelve functions below. Everything
# that decides WHAT a record looks like lives here and in the model's
# docstring; the call sites decide only WHEN.
# ===========================================================================


def _record_school_event(
    school_id: UUID,
    actor: User,
    event: SchoolEventKind,
    session: AsyncSession,
    *,
    data: dict[str, Any] | None = None,
) -> SchoolEvent:
    """Append one event to a school's journal, in the caller's transaction.

    SYNCHRONOUS AND IN THE SAME TRANSACTION as the action it records, not
    an outbox row and not a background task. An event written separately
    would survive a rollback that the action itself did not, and a journal
    that reports things which did not happen is worse than no journal --
    the reader has no way to tell which entries to distrust. The cost is
    one INSERT on operations that happen a handful of times in a school's
    life.

    NOT AWAITED, and that is not an oversight: this is session.add, which
    is synchronous. The INSERT goes out with the caller's flush, which is
    also what puts it inside the caller's transaction and inside any
    savepoint the caller opened.

    ONE function rather than twelve copies of session.add. Twelve copies
    would be twelve places to forget actor_name -- and a missing
    actor_name does not fail, it just leaves the journal saying that
    somebody did something.

    actor_name is stamped HERE, for every event, from the User the caller
    already holds: every one of the twelve call sites sits behind
    get_current_user or get_current_master, so the actor is in hand and no
    call site needs to look one up. See the model docstring for why the
    name is frozen into data instead of joined at read time.

    P-01: no commit. The caller's endpoint owns the transaction.

    WHY THE TWELVE WRITERS GAINED A KEYWORD-ONLY `actor: User` INSTEAD OF
    HAVING THEIR EXISTING UUID PARAMETER RETYPED. Retyping was the tidier
    shape -- one value instead of an id beside the object that contains
    it -- and it was measured and rejected: it means 53 substitutions
    inside eleven functions, two of which (accept_school_transfer,
    join_school_by_token) carry lost-race branches, in a delivery
    whose suite cannot be run where it is written. The redundancy that
    remains is bounded: `actor` and the acting id come off the same object
    one line apart at every call site, and the acting id is what each
    function's own ownership check already uses -- a mismatch would
    surface as a 404 long before it surfaced in the journal.
    """
    payload: dict[str, Any] = {
        EVENT_DATA_ACTOR_NAME: display_name(
            actor.first_name, actor.last_name,
        ),
    }
    if data:
        payload.update(data)

    # The id is minted HERE, not left to the column default: the default
    # only fires at flush, and a caller that notifies about this event
    # names the notification by the journal row (see _notify_school_event)
    # before anything is flushed. Returned so it can.
    row = SchoolEvent(
        id=uuid4(),
        school_id=school_id,
        actor_id=actor.id,
        event=event.value,
        data=payload,
    )
    session.add(row)
    return row


async def _notify_school_event(
    session: AsyncSession,
    *,
    type: str,
    journal_event_id: UUID,
    recipient_id: UUID,
    school_id: UUID,
    school_name: str,
    actor_name: str,
    action: str | None = None,
) -> None:
    """Queue one school notification, in the caller's transaction (BE-25).

    journal_event_id: the _record_school_event row of the same action. It
    is the fact's identity and so the notification's idempotency key --
    every one of these events has exactly one addressee, so the event is
    the whole key.

    THE COMPANION OF _record_school_event, and deliberately shaped like it:
    same transaction, same call sites, no background task. A notification
    that outlived a rollback would tell somebody their school changed hands
    when it did not -- the same failure the journal avoids, with a worse
    audience, because a journal line is read on purpose and a notification
    arrives uninvited.

    ADDRESSED TO ONE PERSON, always: target_type="user" with a real user id,
    never a school key. Every BE-25 recipient is a party to the event itself
    -- the addressee of an offer, the curator who lost the school, the
    curator whose school gained a member, the member who was removed -- so
    nobody learns that a school exists from one of these. That is what makes
    it safe not to gate these on the school being ACTIVE (I-6): the fact has
    already happened to a person who already knew the school.

    NO ACTIVITY CHECK, per the above, and no branch for one. A school whose
    curator lost verification goes dark for reads, but an accept that landed
    before that must still reach the previous owner: silence there is not
    privacy, it is losing the only signal that your school is gone.

    open_school is a NEW action verb, and the inbox does not know it
    yet. That is safe by the inbox's own contract: "an unmapped action or a
    missing/malformed id falls back to mark-read-only -- honest, never a
    broken route" (UserInboxView.vue). Naming the intent now is what lets
    the frontend card map it later without touching velo again.
    """
    await _notify_school(
        session,
        idempotency_key=f"school-event:{journal_event_id}",
        type=type,
        recipient_id=recipient_id,
        school_id=school_id,
        variables={"school_name": school_name, "actor_name": actor_name},
        # None -> the shared school verb (defined below this function).
        action=action or _OPEN_SCHOOL,
    )


_OPEN_SCHOOL = "open_school"
# BE-59: a NEW action verb, on the same contract as open_school was
# when it arrived: an unmapped action falls back to mark-read-only in the
# inbox, so naming the intent now lets the frontend map it to
# /master/apply later without touching velo again.
_OPEN_MASTER_APPLICATION = "open_master_application"
# school.master_offered (Links, 3 October): the front maps it to the
# consent screen, school-master-offer, with school_id.
_OPEN_MASTER_OFFER = "open_master_offer"


async def _notify_school(
    session: AsyncSession,
    *,
    idempotency_key: str,
    type: str,
    recipient_id: UUID,
    school_id: UUID,
    variables: dict[str, str],
    action: str = _OPEN_SCHOOL,
) -> None:
    """Queue one notification about a school to one person, in-transaction.

    The body of _notify_school_event, with the key and the action named by
    the caller. BE-59 needs both: the admin side of an appointment
    (announce_pending_master_offers, close_pending_master_offers) writes NO
    journal row -- the actor there is an admin, and _record_school_event
    would stamp an admin's name into a school's journal -- so it has no
    journal id to key on and keys on the offer instead; and the prompt to
    get verified points at the master application, not at the school.

    Everything _notify_school_event's docstring says about the transaction,
    the single addressee and the absent activity check holds here
    unchanged: it is the same call.
    """
    await emit_notification(
        session,
        idempotency_key=idempotency_key,
        type=type,
        target_type="user",
        target_value=str(recipient_id),
        action_data={
            "action": action,
            "params": {"school_id": str(school_id)},
            **variables,
        },
    )


async def _frozen_name(user_id: UUID, session: AsyncSession) -> str:
    """The display name of the OTHER party, read once to be frozen.

    Four events name two different people -- who removed whom, who offered
    the school to whom, who accepted it from whom, whose offer was
    declined. The actor's name is free (the caller holds the User), but
    the target's is not: nothing in school_member or
    school_transfer stores a name, so it has to be fetched.

    ONE SELECT BY PRIMARY KEY, and it is bought on purpose. The
    alternative is storing target_user_id alone, which leaves the journal
    reading "Мария удалила 9f3c..." -- exactly as useless as the reverse
    case that made the actor's name get frozen in the first place. These
    are operations that happen a few times in a school's life.

    display_name(first, last), NOT the master-profile lookup
    _curator_display_name uses. The tree holds two naming rules and this
    is a deliberate pick between them, the same one SchoolTransferRef
    made and for the same reason: a journal entry is about a PERSON, not a
    public master card, and the profile-based rule can return None -- which
    would put "Мария удалила —" in the feed. display_name always yields
    something, falling back to the neutral «Участник».

    A user who no longer exists yields that same fallback rather than an
    error: the journal would rather say «Участник» than refuse to record
    what happened.
    """
    row = (
        await session.execute(
            select(User.first_name, User.last_name).where(
                User.id == user_id
            )
        )
    ).first()
    if row is None:
        return display_name(None, None)
    return display_name(row.first_name, row.last_name)


def _target_data(user_id: UUID, name: str) -> dict[str, Any]:
    """The frozen other-party pair, spelled once for its four writers."""
    return {
        EVENT_DATA_TARGET_USER_ID: str(user_id),
        EVENT_DATA_TARGET_NAME: name,
    }


# ===========================================================================
# Reading the journal (GT-16)
# ===========================================================================


async def list_school_events(
    curator_user_id: UUID,
    school_id: UUID,
    session: AsyncSession,
    *,
    limit: int = 20,
    offset: int = 0,
) -> tuple[list[dict], int]:
    """One school's journal, newest first, for its curator only.

    THE CURATOR AND NOBODY ELSE. Not the master members, not the students:
    the feed says who was removed and who walked out, which is management
    information about people rather than a chronicle for the community to
    read about itself. Enforced by _get_school_or_404 on curator_user_id, so
    a member asking gets 404 and not 403 -- the same shape every curator
    endpoint uses (P-08), and 403 would confirm the school exists.

    ORDER BY seq DESC AND NOTHING ELSE. No tie-break, because seq is
    unique and there is nothing to break: a tie-break exists to rescue a
    sort key that is not an order, and the lesson from GT-9's shifting
    pages is better spent on not sorting by one. created_at is not in the
    ORDER BY at all -- two events from one PATCH share it to the byte (see
    the model docstring).

    total is a COUNT on every page request. Free today; see the delivery
    report's observations for why it will not stay free forever.
    """
    school = await _get_school_or_404(curator_user_id, school_id, session)

    base = select(SchoolEvent).where(
        SchoolEvent.school_id == school.id
    )

    total = (
        await session.execute(
            select(func.count()).select_from(base.subquery())
        )
    ).scalar_one()

    rows = (
        await session.execute(
            base.order_by(SchoolEvent.seq.desc())
            .limit(limit)
            .offset(offset)
        )
    ).scalars().all()

    # NO JOIN TO users, deliberately -- see the model docstring. The
    # actor's name comes out of the row's own data, frozen when the thing
    # happened, so a person who has since renamed themselves or been
    # deleted still appears as they were. actor is never None: actor_id is
    # NOT NULL and every event kind is somebody's action.
    return (
        [
            {
                "id": row.id,
                "event": row.event,
                "actor": {
                    "user_id": row.actor_id,
                    "display_name": (row.data or {}).get(
                        EVENT_DATA_ACTOR_NAME
                    )
                    or display_name(None, None),
                },
                "data": row.data or {},
                "created_at": row.created_at,
            }
            for row in rows
        ],
        total,
    )


# ===========================================================================
# School CRUD
# ===========================================================================


async def list_schools(
    curator_user_id: UUID, session: AsyncSession,
) -> list[dict]:
    """Every school this master curates, newest first.

    A master who curates nothing gets an empty list, never a 404: "you have
    no schools" is a legitimate answer for any verified master, since
    curatorship is not granted (I-1) and so has no "not a curator" state to
    report.
    """
    schools = list(
        (
            await session.execute(
                select(School)
                .where(School.curator_user_id == curator_user_id)
                .order_by(School.created_at.desc(), School.id)
            )
        )
        .scalars()
        .all()
    )
    school_ids = [g.id for g in schools]
    counts = await _counts_for_schools(school_ids, session)
    transfers = await _transfer_refs_for_schools(school_ids, session)
    return [
        _school_payload(g, counts.get(g.id, (0, 0)), transfers.get(g.id))
        for g in schools
    ]


async def create_school(
    curator_user_id: UUID,
    name: str,
    session: AsyncSession,
    description: str | None = None,
    *,
    actor: User,
) -> School:
    """Create a school and thereby become its curator (I-1).

    GT-15: THE ONE GATE ON THE RIGHT TO FOUND A SCHOOL. The flag means
    exactly "may found a NEW school", never "may own one" -- accepting a
    transfer still makes a flagless master a curator, deliberately, because
    a curator who wants to hand their school over must have someone to hand
    it to, and gating the transfer would leave schools locked to owners who
    want out with deletion as the only exit. The other nine curator
    endpoints do not ask this question at all: they are about a school that
    already exists.

    Nor does the flag freeze anything. Revoking it closes this function and
    nothing else; the admin lever that freezes what a master already built
    is revoke_master, which exists and is proven, and a second way to do
    the same thing would be two mechanisms obliged to agree.

    ASKED BEFORE THE NAME IS LOOKED UP, not after: a master with no right
    must not be able to learn from the status code whether some name is
    already taken under their own account.

    The pre-check is the fast path that produces a clean 409; the UNIQUE
    index is the actual guard, and the IntegrityError backstop is what makes
    two simultaneous creates of the same name resolve to "one row, one 409"
    instead of a 500. Same three parts as create_group() in
    masters/groups_service.py -- and the reason all three exist is that the
    SELECT and the INSERT are not one atomic step.
    """
    allowed = (
        await session.execute(
            select(_can_create_schools_exists(curator_user_id))
        )
    ).scalar()
    if not allowed:
        # Deliberately NOT master_profile_not_verified: this master IS
        # verified, and the frontend owes them a different sentence.
        raise ForbiddenError(
            "Creating schools is not allowed for this master",
            code=_NO_CREATE_RIGHT_CODE,
        )

    # BE-48: the same name means the same name KEY (school_name_key)
    # -- case and whitespace do not make a new school name.
    existing = (
        await session.execute(
            select(School).where(
                School.curator_user_id == curator_user_id,
                school_name_key(School.name)
                == school_name_key(name),
            )
        )
    ).scalar_one_or_none()
    if existing is not None:
        raise ConflictError(
            f"A school named '{name}' already exists",
            code=_NAME_TAKEN_CODE,
        )

    school = School(
        curator_user_id=curator_user_id,
        name=name,
        description=_normalized_description(description),
    )
    try:
        async with session.begin_nested():
            session.add(school)
            await session.flush()
    except IntegrityError:
        raise ConflictError(
            f"A school named '{name}' already exists",
            code=_NAME_TAKEN_CODE,
        ) from None

    # GT-16. AFTER the savepoint closes, not inside it. Inside, a name
    # collision would roll the event back with the school -- the correct
    # outcome, and what the twin asserts -- but writing it here means the
    # entry cannot outlive its subject even if the savepoint's shape
    # changes later.
    _record_school_event(
        school.id, actor, SchoolEventKind.SCHOOL_CREATED, session,
    )
    return school


def _normalized_description(description: str | None) -> str | None:
    """Blank or whitespace-only -> NULL, never "".

    Keeps "no description" a single unambiguous DB state, so no consumer has
    to treat "" and NULL as the same thing and no consumer can forget to.
    """
    return description.strip() if description and description.strip() else None


async def update_school(
    curator_user_id: UUID,
    school_id: UUID,
    name: str,
    session: AsyncSession,
    *,
    description: str | None = None,
    description_provided: bool = False,
    avatar_url: str | None = None,
    avatar_url_provided: bool = False,
    actor: User,
) -> School:
    """Rename and/or edit the description or the avatar of one of my schools.

    description_provided comes from the router's own exclude_unset check --
    see UpdateSchoolRequest. When it is False the column is not
    touched at all, byte for byte. avatar_url_provided (GT-17) is the same
    mechanism for the same reason.

    THE AVATAR ARRIVES HERE AS A str, ALREADY NORMALISED AND VALIDATED.
    The schema owns the url rules -- https only, and a length check against
    what the column actually holds -- so this function has no "is it a
    url" branch and no "did it fit" branch. Neither state can reach it.
    The router does the str() conversion, because what the schema hands it
    is a Pydantic AnyUrl and the column takes text.

    Renaming to the school's CURRENT name is a no-op, not a self-conflict:
    the duplicate lookup runs only when the name actually changes, so the
    school's own row can never be mistaken for a competitor.

    GT-16, EXTENDED BY GT-17: UP TO THREE SEPARATE EVENTS, not one "school
    updated". One PATCH can change all three fields, and they are not the
    same news: a rename is something the school's members may need to be
    told about, a description edit is not, and an avatar change is its own
    third thing. One combined event would force the
    notification work to reopen `data` and re-derive which of the two
    happened -- a decision this function already has in hand and can
    simply record. Each is written only if that field ACTUALLY changed,
    so renaming to the current name (the no-op above) writes nothing.

    They land in one transaction and therefore share created_at to the
    byte; their relative order in the feed comes from seq, which is why
    seq exists (see the model docstring). That order carries no meaning
    between them -- the three changes are independent.
    """
    # BE-95: LOCKED FIRST, READ SECOND. The old_* values below are what the
    # journal says the field changed FROM; read before the lock, two tabs of
    # the same curator each recorded "from" the value they had loaded, and
    # the second rename said "old -> N2" about a school that was called N1.
    # The school is the only row this function locks, so taking it first
    # keeps the module's order (header). The same lock is why a concurrent
    # delete now waits for this edit instead of meeting a vanished row
    # mid-flush (StaleDataError, a 500), and why a curator who handed the
    # school over cannot edit it after the new owner took it.
    #
    # THE MODULE'S ONE LOCK UPGRADE (header): a rename below needs a
    # stronger lock than this one, because name is in a UNIQUE index. It is
    # safe only because this function holds no other row -- keep it so.
    if not await _lock_school_as_owner(curator_user_id, school_id, session):
        raise NotFoundError("School not found")
    school = (
        await session.execute(
            select(School)
            .where(School.id == school_id)
            .execution_options(populate_existing=True)
        )
    ).scalar_one()
    old_name = school.name
    old_description = school.description
    old_avatar_url = school.avatar_url

    if school.name != name:
        # BE-48: clashes by name KEY with ANOTHER school of this curator; the
        # school itself is excluded, so renaming «Школа йоги» to «школа  ЙОГИ»
        # is allowed and stores the new spelling (BE-49).
        dup = (
            await session.execute(
                select(School).where(
                    School.curator_user_id == curator_user_id,
                    School.id != school.id,
                    school_name_key(School.name)
                    == school_name_key(name),
                )
            )
        ).scalar_one_or_none()
        if dup is not None:
            raise ConflictError(
                f"A school named '{name}' already exists",
                code=_NAME_TAKEN_CODE,
            )
        school.name = name

    if description_provided:
        school.description = _normalized_description(description)

    if avatar_url_provided:
        # No normalisation step of its own: the schema already turned ""
        # and whitespace into None, so what arrives is either a validated
        # url or the absence of one. _normalized_description exists because
        # a description is free text the schema cannot judge; a url is not.
        school.avatar_url = avatar_url

    try:
        async with session.begin_nested():
            await session.flush()
    except IntegrityError:
        raise ConflictError(
            f"A school named '{name}' already exists",
            code=_NAME_TAKEN_CODE,
        ) from None

    # GT-16. Recorded from the values captured BEFORE the assignments
    # above -- after them the old name exists nowhere, and a journal entry
    # whose old_name equals its new_name says nothing happened.
    if old_name != school.name:
        _record_school_event(
            school.id, actor, SchoolEventKind.SCHOOL_RENAMED, session,
            data={"old_name": old_name, "new_name": school.name},
        )
    if old_description != school.description:
        _record_school_event(
            school.id,
            actor,
            SchoolEventKind.SCHOOL_DESCRIPTION_CHANGED,
            session,
        )
    if old_avatar_url != school.avatar_url:
        # Written on any real change, INCLUDING removal -- taking the
        # picture down is a change the curator made and may want to see.
        # Not written when the same url is sent again, and this is the one
        # comparison that only works because the schema stores the
        # NORMALISED form: "https://example.com" and
        # "https://example.com/" are the same picture, and if raw text were
        # stored they would compare unequal and the feed would report a
        # change that did not happen.
        _record_school_event(
            school.id,
            actor,
            SchoolEventKind.SCHOOL_AVATAR_CHANGED,
            session,
            data={"had_avatar_before": old_avatar_url is not None},
        )
    return school


async def delete_school(
    curator_user_id: UUID, school_id: UUID, session: AsyncSession,
) -> None:
    """Delete a school: its children explicitly, in the module's order, then it.

    NEVER blocked (I-11) -- explicitly unlike delete_group() in
    masters/groups_service.py, which raises 409 group_in_use when the group
    is the sole audience of a practice. That ruling (2026-07-25) stands for
    student groups and is deliberately NOT carried over here: it would hand
    a member's practice a veto over the curator's own school.

    BE-95: THE CHILDREN ARE DELETED BY HAND, NOT LEFT TO ondelete=CASCADE.
    The cascade runs after the school row is already locked, so it took the
    school first and the children second -- the reverse of every taker in the
    module (header). A remove, a decline or an accept holding one child row
    and about to write its journal event (KEY SHARE on the school) met this
    function holding the school and waiting for that child: a deadlock, and
    a 500 to one of them. Deleting the children first, in the header's
    order, makes this function wait for the taker instead. The FK cascade
    still stands behind it, for rows a concurrent join or event inserted
    after the explicit deletes ran; those writers lock the school last, so
    nothing they hold is something this function is waiting for. The block
    rows are among them since BE-116: an unblock deletes its row and then
    comes to the school, and the cascade met it there.

    BE-74: THE SCHOOL'S PRACTICES LOSE THEIR OWNER, BY HAND, BEFORE THE
    SCHOOL. They are not the school's children to delete -- a practice is its
    master's -- but practices.school_id points here, and leaving it
    to ondelete="SET NULL" would lock those rows after the school: the order
    the BE-95 paragraph above removed for the child tables, now against
    update_practice and cancel_practice, which hold a practice and then
    write a journal row (KEY SHARE on the school). So they are cleared here,
    in the header's place for `practice`, and the FK action stays behind it
    for a practice created after this UPDATE ran and committed before the
    DELETE below. What losing the school means for them (owner ruling,
    2026-10-01): every one becomes or stays an ordinary public practice of
    its master. That rule is NOT written here -- this UPDATE sets only the
    column, and the trigger of migration be74a1b2c3d4 turns a practice for
    the school's students public in the same statement, on this path and on
    the FK's alike. Nobody is notified of that change: the school it was
    announced to is the thing being deleted.

    No Practice object is read after this UPDATE in this session, so the
    audience_kind the trigger rewrote behind the ORM's back is never seen
    stale: nothing above loads a practice, and the router answers 204.

    THE SCHOOL ITSELF IS TAKEN BY OWNER, NOT BY id. A delete by id alone let
    a curator who had just handed the school over delete it from under its
    new owner -- the accept had answered 200 and its notification had gone
    out. If the school changed hands in between, nothing matches, the
    children deleted above are restored by the rollback (P-01), and the
    answer is the same 404 a stranger gets.
    """
    school = await _get_school_or_404(curator_user_id, school_id, session)
    for child in (
        SchoolMember,
        SchoolTransfer,
        SchoolMasterOffer,
        SchoolInvite,
        SchoolBlock,
    ):
        await session.execute(delete(child).where(child.school_id == school.id))
    # The school's practices are LOCKED FIRST, in one statement by id
    # (PRACTICE ROW ORDER, practices/service.py), and only then cleared.
    # The UPDATE alone locks them in scan order, and against a writer that
    # takes practices by id that is a 40P01: each holds a row the other
    # needs next (BE-64 follow-up, O1/G7).
    await session.execute(
        select(Practice.id)
        .where(Practice.school_id == school.id)
        .order_by(Practice.id)
        .with_for_update()
    )
    await session.execute(
        update(Practice)
        .where(Practice.school_id == school.id)
        .values(school_id=None)
        .execution_options(synchronize_session=False)
    )
    deleted = (
        await session.execute(
            delete(School)
            .where(
                School.id == school.id,
                School.curator_user_id == curator_user_id,
            )
            .returning(School.id)
            .execution_options(synchronize_session=False)
        )
    ).first()
    if deleted is None:
        raise NotFoundError("School not found")
    session.expunge(school)


# ===========================================================================
# Members
# ===========================================================================


def _member_base_query(school_id: UUID) -> Select:
    """Roster rows joined to their users, with live visibility computed.

    is_visible is a CASE, not a post-hoc Python flag: a student is visible
    unconditionally (they have no MasterProfile to check), a master is
    visible exactly when _verified_profile_exists says so. Computing it in
    SQL is what lets masters_count and this column come from one predicate.

    NO User.is_active FILTER. The precedent roster
    (_list_custom_group_members, masters/groups_service.py) does not filter
    on it either -- read from its body, not assumed. Adding one here would
    be inventing a rule the codebase does not have, and inventing it in the
    place least likely to be noticed.

    master_offer (BE-59) is the state of a pending appointment of this
    member, computed the same way, in SQL (_master_offer_state_expr). This
    is the CURATOR's query (_get_school_or_404 in front of it); the school's
    masters read _roster_base_query, which carries neither column.
    """
    return (
        select(
            User,
            SchoolMember.kind,
            SchoolMember.joined_at,
            case(
                (
                    SchoolMember.kind == SchoolMemberKind.STUDENT.value,
                    True,
                ),
                else_=_verified_profile_exists(SchoolMember.user_id),
            ).label("is_visible"),
            _master_offer_state_expr(
                SchoolMember.school_id, SchoolMember.user_id,
            ).label("master_offer"),
        )
        .join(SchoolMember, SchoolMember.user_id == User.id)
        .where(SchoolMember.school_id == school_id)
    )


async def _roster_page(
    base: Select,
    session: AsyncSession,
    *,
    kind: str | None,
    search: str | None,
    limit: int,
    offset: int,
) -> tuple[list, int]:
    """Filter, count and page a roster query -- ONE copy for both viewers.

    `base` selects FROM school_member joined to users (either
    _member_base_query or _roster_base_query). kind is an exact match,
    search an ilike over "first last", order newest membership first with
    User.id as the tiebreak, total counted over the same filtered query.
    """
    if kind is not None:
        base = base.where(SchoolMember.kind == kind)
    if search:
        full_name = func.concat(
            func.coalesce(User.first_name, ""),
            " ",
            func.coalesce(User.last_name, ""),
        )
        base = base.where(full_name.ilike(f"%{search}%"))

    total = (
        await session.execute(
            select(func.count()).select_from(base.order_by(None).subquery())
        )
    ).scalar_one()

    rows = (
        await session.execute(
            base.order_by(SchoolMember.joined_at.desc(), User.id)
            .limit(limit)
            .offset(offset)
        )
    ).all()
    return rows, total


async def list_school_members(
    curator_user_id: UUID,
    school_id: UUID,
    session: AsyncSession,
    *,
    kind: str | None = None,
    search: str | None = None,
    limit: int = 20,
    offset: int = 0,
) -> tuple[list[dict], int]:
    """Paginated roster of one of my schools.

    A suspended master is a row with is_visible=false, NOT an omission: the
    curator needs to see that the person is still in the school but
    currently in the shadow, and re-verification brings them back without
    anyone touching a row (I-4).
    """
    school = await _get_school_or_404(curator_user_id, school_id, session)
    rows, total = await _roster_page(
        _member_base_query(school.id),
        session,
        kind=kind,
        search=search,
        limit=limit,
        offset=offset,
    )
    items = [
        {
            "user_id": user.id,
            "name": display_name(user.first_name, user.last_name),
            "avatar_url": user.avatar_url,
            "kind": kind_value,
            "joined_at": joined_at,
            "is_visible": bool(is_visible),
            "master_offer": master_offer,
        }
        for user, kind_value, joined_at, is_visible, master_offer in rows
    ]
    return items, total


def _roster_base_query(school_id: UUID) -> Select:
    """The school's roster as its MASTERS see it (BE-76).

    The same rows as _member_base_query minus the masters who are not
    verified right now -- the predicate _visible_master_ids and the page's
    master list use (_verified_profile_exists), so the roster, the school
    page and the counters cannot disagree about who is in the shadow
    (owner decision 2). No is_visible, no master_offer: both are the
    curator's working fields.
    """
    return (
        select(User, SchoolMember.kind, SchoolMember.joined_at)
        .join(SchoolMember, SchoolMember.user_id == User.id)
        .where(
            SchoolMember.school_id == school_id,
            or_(
                SchoolMember.kind == SchoolMemberKind.STUDENT.value,
                _verified_profile_exists(SchoolMember.user_id),
            ),
        )
    )


async def list_school_roster(
    viewer_id: UUID,
    school_id: UUID,
    session: AsyncSession,
    *,
    kind: str | None = None,
    search: str | None = None,
    limit: int = 20,
    offset: int = 0,
) -> tuple[list[dict], int]:
    """Paginated roster of a school, for a MASTER OF THAT SCHOOL (BE-76).

    Who may read it (owner decision 1): the school is active
    (_active_school_clause -- its curator is verified now) AND the viewer
    belongs to it as a master -- master_broadcasts_to_school_clause, the
    public form of the audience rule (curator, or a kind='master' member
    with a verified profile). Everything else is the same NotFoundError
    (P-08): a master outside the school, another school's curator, a
    verified master who is a STUDENT here, a school whose curator was
    suspended. The verified-master gate itself is the endpoint's
    dependency (get_current_master: a suspended master, a student and a
    plain user are a 403 before this runs).
    """
    school = (
        await session.execute(
            select(School).where(
                School.id == school_id,
                _active_school_clause(),
                master_broadcasts_to_school_clause(viewer_id),
            )
        )
    ).scalar_one_or_none()
    if school is None:
        raise NotFoundError("School not found")

    rows, total = await _roster_page(
        _roster_base_query(school.id),
        session,
        kind=kind,
        search=search,
        limit=limit,
        offset=offset,
    )
    items = [
        {
            "user_id": user.id,
            "name": display_name(user.first_name, user.last_name),
            "avatar_url": user.avatar_url,
            "kind": kind_value,
            "joined_at": joined_at,
        }
        for user, kind_value, joined_at in rows
    ]
    return items, total


async def remove_school_member(
    curator_user_id: UUID,
    school_id: UUID,
    user_id: UUID,
    session: AsyncSession,
    *,
    actor: User,
) -> None:
    """Remove a member. Idempotent -- no 404 on a miss.

    Same shape as remove_group_member() in masters/groups_service.py: the
    caller asked for "this person is not in this school", and that is the
    state afterwards whether or not a row was there to delete.

    Passing the CURATOR's own user_id deletes nothing and still returns
    success -- the curator is not a member row (I-2), so there is no special
    branch for it. A branch would exist only to produce a different status
    code for a request that changes nothing either way.

    GT-16: THE DELETE NOW RETURNS `kind`, WHICH IS WHY IT IS NOT A BARE
    DELETE ANY MORE. The idempotence above is unchanged -- a miss is still
    success -- but the journal needs two things this function used to
    throw away: whether a row died at all (or a second removal of the same
    person would write a second "member removed" for somebody who was
    already gone) and what kind of member it was (which lives only in the
    row being deleted). RETURNING answers both inside the same statement,
    so nothing extra is queried.
    """
    school = await _get_school_or_404(curator_user_id, school_id, session)
    removed = (
        await session.execute(
            delete(SchoolMember)
            .where(
                SchoolMember.school_id == school.id,
                SchoolMember.user_id == user_id,
            )
            .returning(SchoolMember.kind)
        )
    ).first()

    # GT-4: one of the TWO points where a pending transfer dies with its
    # addressee (TZ 3.4). Removing the person you offered the school to
    # retracts the offer in the same transaction -- otherwise it would sit
    # there addressed to somebody no longer in the school.
    transfer_cancelled = await _drop_pending_transfer_for(
        school.id, user_id, session,
    )

    if removed is None:
        # Nothing was there. No event: the journal records what happened,
        # and nothing happened.
        return

    data = {
        EVENT_DATA_KIND: removed.kind,
        **_target_data(user_id, await _frozen_name(user_id, session)),
    }
    if transfer_cancelled:
        data["transfer_cancelled"] = True
    # GT-27: a pending appointment dies with the membership it was going to
    # change. Left behind it would be an orphan the appointee cannot act on
    # (consent goes through _relation_or_404 and they have no relation any
    # more) and which would spring back to life if they ever re-joined --
    # an appointment from before they were removed, granted by a decision
    # nobody made twice.
    await session.execute(
        delete(SchoolMasterOffer).where(
            SchoolMasterOffer.school_id == school.id,
            SchoolMasterOffer.to_user_id == user_id,
        )
    )
    # OWNERSHIP RE-CHECKED UNDER THE SCHOOL LOCK, once, after the child rows
    # this function took and before the journal row's INSERT (header). The
    # school can change hands between _get_school_or_404 above and here, and
    # until this check a former curator removed people from the NEW owner's
    # school: the journal INSERT did wait on the school (its FK check's KEY
    # SHARE meets the handover's key update of curator_user_id), but waiting
    # re-reads nothing (test_school_lock_order.py, the BE-59 B1 finding).
    # The refusal arrives after the member, the transfer and the offer were
    # deleted; they come back only because get_db_session rolls the request
    # back on the exception (P-01) -- a dependency, not a property of this
    # function. A miss above never gets here: nothing was taken, nothing is
    # written, and the idempotent 204 needs no lock.
    if not await _lock_school_as_owner(curator_user_id, school.id, session):
        raise NotFoundError("School not found")
    journal = _record_school_event(
        school.id, actor, SchoolEventKind.MEMBER_REMOVED, session,
        data=data,
    )
    # BE-25: to the person removed. Only this branch notifies -- leaving on
    # your own (member_left) does not, because you were the one who did it.
    # The recipient was a member until a moment ago, so the school is not
    # news to him; what is news is that its practices have stopped being
    # visible, and nothing else would tell him.
    await _notify_school_event(
        session,
        journal_event_id=journal.id,
        type="school.member_removed",
        recipient_id=user_id,
        school_id=school.id,
        school_name=school.name,
        actor_name=display_name(actor.first_name, actor.last_name),
    )


async def _blocked_in_school(
    school_id: UUID,
    user_id: UUID,
    session: AsyncSession,
    *,
    kind: str | None = None,
) -> bool:
    """True iff this person is blocked in this school (BE-79) -- blocked
    as a member of this kind, if given (BE-315: the admin's exclusion is a
    block of a student only).

    NOT _blocked_by_curator: that one reads MasterStudent.blocked_at -- the
    curator blocking somebody as a MASTER, in their own practice, which
    happens to be checked at the same door. This is the school's own block,
    written by block_school_member.
    """
    conditions = [
        SchoolBlock.school_id == school_id,
        SchoolBlock.user_id == user_id,
    ]
    if kind is not None:
        conditions.append(SchoolBlock.kind == kind)
    return (
        await session.execute(
            select(select(SchoolBlock.id).where(*conditions).exists())
        )
    ).scalar_one()


def _blocked_in_school_error() -> ForbiddenError:
    """The one refusal for a person blocked in this school (BE-79)."""
    return ForbiddenError(
        "You are blocked in this school", code="blocked_in_school",
    )


# Live bookings the block cancels (gate ruling B3). PENDING is in the set
# as the ruling has it; no path creates a PENDING booking today
# (create_booking and confirm_waitlist both write CONFIRMED), so nothing
# here is built or tested for it.
_SCHOOL_BLOCK_CANCELLED_STATUSES = (
    BookingStatus.CONFIRMED.value,
    BookingStatus.PENDING.value,
)


async def _close_school_practices_to(
    school_id: UUID, user_id: UUID, session: AsyncSession,
) -> None:
    """The practice side of a school block (BE-79, gate rulings 2 and K3).

    Follows masters/groups_service.py::block_student step for step -- the
    refund (refund_booking, cancelled_by_master=True: an unconditional
    100%), the reminders, the registration with the service, the participant count, the
    waitlist entry set to REMOVED and the queue moved on for a held spot --
    with three points of its own, each a gate ruling:

      - the scope is the SCHOOL's practices (practices.school_id),
        not one master's; only FUTURE bookings, the past stays history
        (B6); CONFIRMED and PENDING (B3);
      - THE PRACTICES OF THE QUEUE ARE TAKEN TOO (R1), in the one statement
        with the bookings' ones: every writer of a waitlist row holds the
        row's practice first (block_student too, since BE-111);
      - THE BLOCKED PERSON'S OWN PRACTICES IN THE SCHOOL ARE TAKEN TOO (K3)
        and left untouched: every one he could still write -- anything but
        'deleted', which is what update_practice refuses. update_practice
        and the series-child path of create_practice read the block on
        their own lock of the same row, so an edit either commits before
        this block or sees it. Cancelling and deleting them stays his
        (B2); those writers wait here and proceed.

    LOCK ORDER. All practices in ONE statement, ORDER BY id (PRACTICE ROW
    ORDER, practices/service.py), then bookings, then queue entries, then,
    before the first refund (payments/refund.py lock_refund_owners), the
    student's users row FOR NO KEY UPDATE and the MASTERS' PROFILES FOR
    UPDATE with the curators' (payments/purchase.py LOCKS), then -- inside
    each refund_booking -- the purchase, then (the caller) the school. The
    student's row before the profiles, as a purchase takes its buyer: the
    refunds write that row, and the profiles first closed a cycle with a
    purchase by the student of a practice of the same master outside the
    school (BE-353). The profile after the practice is the one place this
    module takes master_profiles later than the header's "member -> master
    profile -> practice" line; the header says why it closes no cycle, and
    the race test measures it.

    Peek-then-lock, as block_student: ids read unlocked, the rows
    re-selected under the lock with the same filters -- a booking cancelled
    meanwhile, or a practice that lost its school (delete_school),
    drops out.

    No notification of its own for a cancelled booking (gate ruling R6):
    block_student sends none either; the block's own notification tells
    the person the school's practices are closed to them.
    """
    now = datetime.now(UTC)
    booking_filters = (
        Practice.school_id == school_id,
        Practice.scheduled_at > now,
        Booking.user_id == user_id,
        Booking.status.in_(_SCHOOL_BLOCK_CANCELLED_STATUSES),
    )
    waitlist_filters = (
        Practice.school_id == school_id,
        Waitlist.user_id == user_id,
        Waitlist.status.in_(ACTIVE_STATUSES),
    )
    own_filters = (
        Practice.school_id == school_id,
        Practice.master_id == user_id,
        Practice.status != PracticeStatus.DELETED.value,
    )
    practice_ids = sorted(
        set(
            (
                await session.execute(
                    select(Booking.practice_id)
                    .join(Practice, Booking.practice_id == Practice.id)
                    .where(*booking_filters)
                )
            ).scalars().all()
        )
        | set(
            (
                await session.execute(
                    select(Waitlist.practice_id)
                    .join(Practice, Waitlist.practice_id == Practice.id)
                    .where(*waitlist_filters)
                )
            ).scalars().all()
        )
        | set(
            (
                await session.execute(select(Practice.id).where(*own_filters))
            ).scalars().all()
        )
    )
    # BE-368: the school's «Личная» where he has an open request -- in the
    # same one statement; the requests are declined under them (below).
    from app.modules.practices.one_on_one_service import (
        decline_requests_of,
        open_request_practice_ids,
    )
    request_practice_ids = await open_request_practice_ids(
        user_id, session, school_id=school_id,
    )
    practice_ids = sorted(set(practice_ids) | request_practice_ids)
    if not practice_ids:
        return

    await session.execute(
        select(Practice.id)
        .where(Practice.id.in_(practice_ids))
        .order_by(Practice.id)
        .with_for_update()
    )
    booking_rows = (
        await session.execute(
            select(Booking, Practice)
            .join(Practice, Booking.practice_id == Practice.id)
            .where(Practice.id.in_(practice_ids), *booking_filters)
            .order_by(Practice.id, Booking.id)
            .with_for_update(of=Booking)
            .execution_options(populate_existing=True)
        )
    ).all()
    waitlist_rows = (
        await session.execute(
            select(Waitlist)
            .join(Practice, Waitlist.practice_id == Practice.id)
            .where(Practice.id.in_(practice_ids), *waitlist_filters)
            .order_by(Waitlist.id)
            .with_for_update(of=Waitlist)
            .execution_options(populate_existing=True)
        )
    ).scalars().all()

    # Lazy imports, the shape block_student and cancel_booking use: these
    # services import back into modules that import this one.
    from app.core.events.reminders import (
        cancel_booking_reminders,
        revoke_booking_state,
    )
    from app.modules.bookings.service import recalculate_participants
    from app.modules.payments.refund import lock_refund_owners, refund_booking
    from app.modules.stream.people import person_leaves

    # BE-368: his users row before any owner's -- the hold of his declined
    # requests goes back to his wallet; lock_refund_owners takes nothing
    # when no booking is refunded.
    if request_practice_ids:
        from app.modules.payments.service import lock_people
        await lock_people(user_ids={user_id}, session=session)
    # BE-302, BE-353: the student's users row, then the ledgers' owners of
    # every refund below -- the masters of the school's practices and the
    # curators of the purchases -- in one order, before the first
    # (payments/purchase.py LOCKS). Until BE-302 each refund took its
    # master's profile in the order of this loop.
    await lock_refund_owners(
        bookings=[b for b, _p in booking_rows],
        practices=[p for _b, p in booking_rows],
        session=session,
    )

    touched_practice_ids: set[UUID] = set()
    for booking, practice in booking_rows:
        booking.status = BookingStatus.CANCELLED.value
        booking.cancelled_at = now
        booking.cancellation_reason = "Blocked in school"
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
            session, booking_id=str(booking.id), user_id=str(user_id),
        )
        # BE-171: the booking has ended -- its undelivered "you're booked"
        # and "checked in" go with it.
        await revoke_booking_state(session, booking_id=str(booking.id))
        await person_leaves(booking, session)
        touched_practice_ids.add(practice.id)
    # BE-368 (gate В4): his open requests on the school's «Личная» end
    # declined -- the hold back, he is told. Re-read under the locks above.
    await decline_requests_of(
        user_id, request_practice_ids & set(practice_ids), session,
    )
    # Id order, as the practices were locked; the rows are already held.
    for practice_id in sorted(touched_practice_ids):
        await recalculate_participants(practice_id, session)

    notified_practice_ids = sorted(
        {
            row.practice_id
            for row in waitlist_rows
            if row.status == WaitlistStatus.NOTIFIED.value
        }
    )
    for row in waitlist_rows:
        row.status = WaitlistStatus.REMOVED.value
    await session.flush()
    # A removed NOTIFIED entry held a spot for this person: the next one in
    # the queue gets it now, as block_student does.
    if notified_practice_ids:
        from app.modules.waitlist.service import process_waitlist

        for practice_id in notified_practice_ids:
            await process_waitlist(practice_id, session)


async def block_school_member(
    curator_user_id: UUID,
    school_id: UUID,
    user_id: UUID,
    session: AsyncSession,
    *,
    actor: User,
) -> None:
    """Block a member of either kind in my school (BE-79).

    THE MEMBERSHIP ROW IS SWAPPED FOR A BLOCK ROW (SchoolBlock says
    why), in this transaction: DELETE ... RETURNING kind, joined_at, then
    INSERT the block carrying both. Everything else follows
    remove_school_member step for step and for the same reasons -- the transfer
    offered to this person and their pending appointment die with the
    membership, ownership is re-checked under the school lock before the
    journal row, the person is notified.

    Outcomes (owner ruling via the gate, 3 October):
      - the curator himself            -> 409 cannot_block_curator;
      - a member                       -> blocked, journal, notification;
      - already blocked                -> 204, nothing written: a second
                                          block is the state the caller
                                          asked for, and a second message
                                          would announce nothing new;
      - neither a member nor blocked   -> 404 -- unlike removal, which is
                                          idempotent on a miss: a block of
                                          nobody would answer "done" about
                                          a person this school never had.

    Two blocks of the same member at once: the second DELETE waits on the
    first's row lock and then finds nothing; its next statement already sees
    the first's block row (READ COMMITTED), so it ends in the idempotent 204
    rather than in a 404.

    The school's practices close to this person in the same transaction
    (_close_school_practices_to, BE-79 (1b)): future bookings cancelled and
    refunded, queue places removed, his own practices here held against
    an edit racing the block.

    LOCK ORDER (module header): member (the DELETE) -> transfer -> master
    offer -> practices (one statement, by id) -> bookings -> queue entries
    -> master profiles (the refunds) -> school (the owner re-check, then the
    KEY SHARE of the block row and the journal). A booking or a queue entry
    racing this block took the member row FOR KEY SHARE first (K2,
    practices/audience_service.py::lock_school_member_key_share), so the
    DELETE here and that creation serialise. The block row is new; nothing
    else writes it but unblock, which takes it first and the member row
    after -- the two never wait on each other's rows in opposite orders,
    because a block row and a member row of one person never both exist.
    """
    school = await _get_school_or_404(curator_user_id, school_id, session)

    async def relock() -> None:
        # The same re-check, at the same place, for the same reason as in
        # remove_school_member; the rollback of the swap on refusal is
        # get_db_session's, as there.
        if not await _lock_school_as_owner(curator_user_id, school.id, session):
            raise NotFoundError("School not found")

    await _block_member_core(
        school,
        user_id,
        session,
        actor=actor,
        relock=relock,
        missing=lambda: NotFoundError("Member not found"),
    )


async def _block_member_core(
    school: School,
    user_id: UUID,
    session: AsyncSession,
    *,
    actor: User,
    relock: Callable[[], Awaitable[None]],
    missing: Callable[[], VeloError],
    kind: str | None = None,
) -> bool:
    """The school block (BE-79) after the caller's door: the member row
    deleted, the transfer and the offer gone, the school's practices closed to
    the person, the school re-locked, the block row in the member row's
    place, the journal and the notification. True when it blocked; False when the
    person was already blocked (as a member of `kind`, if given) and
    nothing was written; `missing` raised for a person who is neither.

    TWO DOORS (BE-315). The curator's (block_school_member) re-checks his
    ownership of the school in `relock`; the admin's
    (exclude_company_student) re-checks that the school is still a company
    (_lock_company) at the same place of the order, and passes
    kind='student': an employee is a student, a master of the school is not
    one -- without the filter the DELETE would have blocked him as a
    master.
    """
    if school.curator_user_id == user_id:
        raise ConflictError(
            "The curator cannot be blocked in his own school",
            code="cannot_block_curator",
        )

    conditions = [
        SchoolMember.school_id == school.id,
        SchoolMember.user_id == user_id,
    ]
    if kind is not None:
        conditions.append(SchoolMember.kind == kind)
    removed = (
        await session.execute(
            delete(SchoolMember)
            .where(*conditions)
            .returning(SchoolMember.kind, SchoolMember.joined_at)
        )
    ).first()
    if removed is None:
        if await _blocked_in_school(school.id, user_id, session, kind=kind):
            return False
        raise missing()

    transfer_cancelled = await _drop_pending_transfer_for(
        school.id, user_id, session,
    )
    await session.execute(
        delete(SchoolMasterOffer).where(
            SchoolMasterOffer.school_id == school.id,
            SchoolMasterOffer.to_user_id == user_id,
        )
    )

    # The school's practices close to this person (gate ruling 2): future
    # bookings cancelled and refunded, queue places removed, and -- for a
    # master -- his practices here held until this commits (K3). After the
    # offer, before the school: the order of the module header.
    await _close_school_practices_to(school.id, user_id, session)

    data = {
        EVENT_DATA_KIND: removed.kind,
        **_target_data(user_id, await _frozen_name(user_id, session)),
    }
    if transfer_cancelled:
        data["transfer_cancelled"] = True
    await relock()
    # The block row HERE, after the school and not beside the DELETE (BE-116,
    # module header: the school is taken once, before the first row that
    # references it). Nobody misses it in between: whoever asks whether this
    # person is blocked reads committed rows.
    session.add(
        SchoolBlock(
            school_id=school.id,
            user_id=user_id,
            kind=removed.kind,
            joined_at=removed.joined_at,
            blocked_by_user_id=actor.id,
        )
    )
    await session.flush()
    journal = _record_school_event(
        school.id, actor, SchoolEventKind.MEMBER_BLOCKED, session,
        data=data,
    )
    # DRAFT TEXT (owner, 3 October): to be reworded by the owner later.
    await _notify_school_event(
        session,
        journal_event_id=journal.id,
        type="school.member_blocked",
        recipient_id=user_id,
        school_id=school.id,
        school_name=school.name,
        actor_name=display_name(actor.first_name, actor.last_name),
    )
    return True


async def unblock_school_member(
    curator_user_id: UUID,
    school_id: UUID,
    user_id: UUID,
    session: AsyncSession,
    *,
    actor: User,
) -> None:
    """Lift a block: the membership comes back as it was (BE-79).

    DELETE the block ... RETURNING kind, joined_at, then INSERT the member
    row with both -- the same relation from the same day, no second join,
    no second verification (owner, 3 October). A master whose profile was
    revoked while blocked comes back as kind='master' all the same; whether
    they are visible is the existing verified rule's business, as for any
    member.

    404 for somebody who is not blocked here (gate ruling) -- including the
    loser of two simultaneous unblocks, whose DELETE waits for the winner
    and then finds nothing.

    Nobody else can have put a member row in between: joining by the link
    refuses a blocked person and re-reads the block after its INSERT (K1),
    and the other two writers of member rows -- accepting a transfer and an
    appointment -- act on offers the block deleted.
    """
    school = await _get_school_or_404(curator_user_id, school_id, session)

    async def relock() -> None:
        if not await _lock_school_as_owner(curator_user_id, school.id, session):
            raise NotFoundError("School not found")

    if not await _unblock_member_core(
        school, user_id, session, actor=actor, relock=relock,
    ):
        raise NotFoundError("Blocked member not found")


async def _unblock_member_core(
    school: School,
    user_id: UUID,
    session: AsyncSession,
    *,
    actor: User,
    relock: Callable[[], Awaitable[None]],
    kind: str | None = None,
) -> bool:
    """Lifting a block after the caller's door: the block row deleted, the
    school re-locked, the member row back as it was, the journal and the
    notification. False -- nothing written -- when the person is not
    blocked here (as a member of `kind`, if given).

    TWO DOORS (BE-315), as _block_member_core: the curator's
    (unblock_school_member) and the admin's binding of an excluded employee
    (restore_company_student, kind='student' -- a block of a master is the
    curator's to lift, not the binding's).
    """
    conditions = [
        SchoolBlock.school_id == school.id,
        SchoolBlock.user_id == user_id,
    ]
    if kind is not None:
        conditions.append(SchoolBlock.kind == kind)
    lifted = (
        await session.execute(
            delete(SchoolBlock)
            .where(*conditions)
            .returning(SchoolBlock.kind, SchoolBlock.joined_at)
        )
    ).first()
    if lifted is None:
        return False

    # The school BEFORE the member row that references it (BE-116, module
    # header).
    await relock()
    session.add(
        SchoolMember(
            school_id=school.id,
            user_id=user_id,
            kind=lifted.kind,
            joined_at=lifted.joined_at,
        )
    )
    await session.flush()

    journal = _record_school_event(
        school.id, actor, SchoolEventKind.MEMBER_UNBLOCKED, session,
        data={
            EVENT_DATA_KIND: lifted.kind,
            **_target_data(user_id, await _frozen_name(user_id, session)),
        },
    )
    # DRAFT TEXT (owner, 3 October): to be reworded by the owner later.
    await _notify_school_event(
        session,
        journal_event_id=journal.id,
        type="school.member_unblocked",
        recipient_id=user_id,
        school_id=school.id,
        school_name=school.name,
        actor_name=display_name(actor.first_name, actor.last_name),
    )
    return True


# ===========================================================================
# The admin's door to a company's students (BE-315)
#
# A company is a closed school (BE-247). The admin -- the owner of the
# platform, not of the school (owner ruling 25) -- excludes a student and
# binds a person to the company by mail. Both go through the cores of the
# block above; what replaces the curator's ownership is _lock_company: the
# school row locked at the same place of the order, with "still a company"
# as its condition.
# ===========================================================================


def _school_not_closed() -> ConflictError:
    """The one refusal for a school that is no company (BE-317's code)."""
    return ConflictError(
        "The school is not closed: it is no company", code="school_not_closed",
    )


async def _company_or_error(school_id: UUID, session: AsyncSession) -> School:
    """The school, if it is a company: 404 school_not_found, 409
    school_not_closed. The fast path; _lock_company re-checks under the
    school's lock."""
    school = await session.get(School, school_id)
    if school is None:
        raise NotFoundError("School not found", code="school_not_found")
    if not school.is_closed:
        raise _school_not_closed()
    return school


async def _lock_company(school_id: UUID, session: AsyncSession) -> None:
    """Lock the school row IF it is still a company; the admin's
    _lock_school_as_owner (module header, THE ADMIN'S DOOR).

    The same no-op UPDATE at the same place of the order -- after the child
    rows the writer locks -- with is_closed instead of the curator as its
    condition. set_school_closed holds the row FOR UPDATE while it opens
    the school, so an opening and an exclusion serialise: the exclusion
    either commits first or finds the school open here and refuses, rolled
    back with everything it wrote (P-01).
    """
    row = (
        await session.execute(
            update(School)
            .where(School.id == school_id, School.is_closed.is_(True))
            .values(updated_at=School.updated_at)
            .returning(School.id)
            .execution_options(synchronize_session=False)
        )
    ).first()
    if row is not None:
        return
    exists = (
        await session.execute(select(School.id).where(School.id == school_id))
    ).first()
    if exists is None:
        raise NotFoundError("School not found", code="school_not_found")
    raise _school_not_closed()


async def exclude_company_student(
    school_id: UUID,
    user_id: UUID,
    session: AsyncSession,
    *,
    actor: User,
) -> bool:
    """The admin excludes an employee -- a student -- of a company
    (BE-315): the school block of BE-79, its practices closed to the person
    -- future bookings cancelled and refunded in full, what the company paid
    being 0 -- and the queue left (owner ruling 40 (1)).

    True when excluded now; False when already excluded (a block of a
    student), nothing written. 404 employee_not_found for anybody else --
    a master of the school included; 409 cannot_block_curator; 404
    school_not_found, 409 school_not_closed.
    """
    school = await _company_or_error(school_id, session)
    return await _block_member_core(
        school,
        user_id,
        session,
        actor=actor,
        relock=lambda: _lock_company(school.id, session),
        missing=lambda: NotFoundError(
            "Employee not found", code="employee_not_found",
        ),
        kind=SchoolMemberKind.STUDENT.value,
    )


async def restore_company_student(
    school: School,
    user_id: UUID,
    session: AsyncSession,
    *,
    actor: User,
) -> bool:
    """An excluded employee bound again (BE-315): the block of a student
    lifted, the membership back as it was -- the journal's member_unblocked
    and the person's school.member_unblocked, as when the curator lifts it.
    False when there is no such block."""
    return await _unblock_member_core(
        school,
        user_id,
        session,
        actor=actor,
        relock=lambda: _lock_company(school.id, session),
        kind=SchoolMemberKind.STUDENT.value,
    )


async def bind_company_student(
    school_id: UUID,
    user_id: UUID,
    session: AsyncSession,
    *,
    actor: User,
) -> str:
    """The admin binds a person to a company as its student (BE-315) --
    the person the caller found by a confirmed email. Answers "joined",
    "already_member" or "restored".

      - the curator                      -> 409 own_school;
      - a master of the school           -> 409 already_master: making a
                                            master a student is the
                                            curator's appointment (BE-59);
      - a student already                -> already_member, nothing written;
      - blocked here as a master         -> 409 blocked_as_master: lifting
                                            that block brings back a master,
                                            the curator's decision (BE-79);
      - excluded (blocked as a student)  -> restored: the block lifted;
      - anybody else                     -> joined: member_joined by the
                                            admin, no notification (no new
                                            type, BE-315).

    The curator's block of a master in his own practices (MasterStudent,
    blocked_by_curator) is no bar: it is about the curator's master, not
    the company; a student of another company neither (a booking's payer
    is the practice's school, company_limits decide_payer).

    LOCK ORDER (module header): the block row (restored), else the school
    (_lock_company) and then the new member row and the journal. A join
    by the link racing this binding INSERTs the same (school, person): the
    loser catches the unique index and answers with the winner's row, as
    join_school_by_token does.
    """
    school = await _company_or_error(school_id, session)
    if school.curator_user_id == user_id:
        raise ConflictError("This is the school's curator", code="own_school")

    member = await _membership_row(school.id, user_id, session)
    if member is not None:
        if member.kind != SchoolMemberKind.STUDENT.value:
            raise _already_master()
        return "already_member"

    if await _blocked_in_school(
        school.id, user_id, session, kind=SchoolMemberKind.MASTER.value,
    ):
        raise ConflictError(
            "Blocked in this school as a master", code="blocked_as_master",
        )
    if await restore_company_student(school, user_id, session, actor=actor):
        return "restored"

    await _lock_company(school.id, session)
    try:
        async with session.begin_nested():
            session.add(
                SchoolMember(
                    school_id=school.id,
                    user_id=user_id,
                    kind=SchoolMemberKind.STUDENT.value,
                )
            )
            await session.flush()
    except IntegrityError:
        winner = await _membership_row(school.id, user_id, session)
        if winner is None:
            raise NotFoundError(
                "School not found", code="school_not_found",
            ) from None
        if winner.kind != SchoolMemberKind.STUDENT.value:
            raise _already_master() from None
        return "already_member"
    _record_school_event(
        school.id,
        actor,
        SchoolEventKind.MEMBER_JOINED,
        session,
        data={EVENT_DATA_KIND: SchoolMemberKind.STUDENT.value},
    )
    await session.flush()
    return "joined"


def _already_master() -> ConflictError:
    return ConflictError(
        "Already a master of this school", code="already_master",
    )


async def list_school_blocks(
    curator_user_id: UUID,
    school_id: UUID,
    session: AsyncSession,
    *,
    limit: int = 20,
    offset: int = 0,
) -> tuple[list[dict], int]:
    """The curator's "Блок" tab: who is blocked in my school (BE-79).

    Newest block first, User.id as the tiebreak -- the roster's order with
    blocked_at in place of joined_at. Curator only (_get_school_or_404).
    """
    school = await _get_school_or_404(curator_user_id, school_id, session)
    base = (
        select(User, SchoolBlock)
        .join(SchoolBlock, SchoolBlock.user_id == User.id)
        .where(SchoolBlock.school_id == school.id)
    )
    total = (
        await session.execute(
            select(func.count()).select_from(base.subquery())
        )
    ).scalar_one()
    rows = (
        await session.execute(
            base.order_by(SchoolBlock.blocked_at.desc(), User.id)
            .limit(limit)
            .offset(offset)
        )
    ).all()
    items = [
        {
            "user_id": user.id,
            "name": display_name(user.first_name, user.last_name),
            "avatar_url": user.avatar_url,
            "kind": block.kind,
            "joined_at": block.joined_at,
            "blocked_at": block.blocked_at,
        }
        for user, block in rows
    ]
    return items, total


async def demote_school_master(
    curator_user_id: UUID,
    school_id: UUID,
    user_id: UUID,
    session: AsyncSession,
    *,
    actor: User,
) -> None:
    """Make a master of this school a student of it again (BE-59 B1).

    THE CURATOR'S DECISION ALONE, no consent: owner ruling. The person
    STAYS in the school -- they may have been invited to sessions as a
    student -- and is told. Their platform verification is untouched: this
    is a role inside one school, not a judgement about the teacher.

    IDEMPOTENT 204 WITH NOTHING WRITTEN when there is no master of this
    school by that id -- already a student (owner ruling: a second demotion
    is a 204 without journal or notification), or not a member at all. The
    shape of remove_school_member: the caller asserts "this person
    is not a master of my school", and that is the state afterwards either
    way. A stranger's school is the only 404 (P-08).

    THE MEMBER ROW IS TAKEN, NOT READ, first in the module's order
    (header): a no-op UPDATE ... RETURNING whose predicate is kind='master'
    is the check, and the kind is written only on a row it took. A plain
    read first would answer from the row as it was before a concurrent
    removal, leave or promotion committed; the predicate is re-evaluated
    against what they committed.

    THE PRACTICES ARE NOT TOUCHED HERE (B1). They stop reaching the school
    by themselves the moment kind is 'student': the school's audience is
    lent to its masters only while they are masters of it
    (practices/audience_service.py::master_broadcasts_to_school_clause).
    Handing the future ones to the curator is BE-59 B2.
    """
    school = await _get_school_or_404(curator_user_id, school_id, session)

    if not await _lock_member(
        school.id, user_id, session, kind=SchoolMemberKind.MASTER.value,
    ):
        # No master row to take: a student, a non-member, or somebody a
        # concurrent removal / leave / handover just took away. Nothing to
        # demote, nothing to record.
        return
    await session.execute(
        update(SchoolMember)
        .where(
            SchoolMember.school_id == school.id,
            SchoolMember.user_id == user_id,
        )
        .values(kind=SchoolMemberKind.STUDENT.value)
        .execution_options(synchronize_session=False)
    )

    # A school is handed only to one of its visible masters
    # (offer_school_transfer); a pending handover to the person who
    # just stopped being one would be an offer its own rule refuses. The
    # same helper and the same journal flag as remove and leave.
    transfer_cancelled = await _drop_pending_transfer_for(
        school.id, user_id, session,
    )

    # OWNERSHIP RE-CHECKED UNDER THE SCHOOL LOCK, once, before the journal
    # row's INSERT (header): the school can change hands between
    # _get_school_or_404 and here, and a former curator must not demote
    # anybody in the new owner's school. The rollback (P-01) puts the kind
    # and the transfer back.
    if not await _lock_school_as_owner(curator_user_id, school.id, session):
        raise NotFoundError("School not found")

    data = _target_data(user_id, await _frozen_name(user_id, session))
    if transfer_cancelled:
        data["transfer_cancelled"] = True
    journal = _record_school_event(
        school.id, actor, SchoolEventKind.MEMBER_DEMOTED, session,
        data=data,
    )
    actor_name = display_name(actor.first_name, actor.last_name)
    await _notify_school_event(
        session,
        journal_event_id=journal.id,
        type="school.member_demoted",
        recipient_id=user_id,
        school_id=school.id,
        school_name=school.name,
        actor_name=actor_name,
    )


async def get_school_counts(
    school_id: UUID, session: AsyncSession,
) -> tuple[int, int]:
    """(masters_count, students_count) for ONE school -- create/patch replies."""
    counts = await _counts_for_schools([school_id], session)
    return counts.get(school_id, (0, 0))


# ===========================================================================
# Member-facing reads (GT-2, tz-curator-groups.md 5.2 "Участник")
#
# EVERYTHING below is gated on the school being ACTIVE (I-6): a school whose
# curator is not verified right now is, for every member, indistinguishable
# from one that never existed. No row is touched to make that happen and
# none is touched to undo it -- re-verifying the curator brings the whole
# school back exactly as it was.
#
# The one deliberate exception is leave_school: see its docstring.
# ===========================================================================


def _active_school_clause() -> ColumnElement[bool]:
    """True iff the (correlated) School's curator is verified NOW.

    This is I-6 in one expression, and it is the SAME expression the roster
    and the counters already use -- _verified_profile_exists, applied to the
    school's owner instead of to a member. The JSONB path to the account
    status stays written down exactly once in the tree.

    Correlated to the module-level School table: the calling query
    must select FROM School, the same contract
    practices/audience_service.py's clauses state for Practice.

    The CURATOR-facing endpoints (GT-1) deliberately do NOT call this:
    get_current_master already guarantees the caller is verified, so asking
    again would be a second answer to a settled question.
    """
    return _verified_profile_exists(School.curator_user_id)


async def curated_school_id_for_practice(
    practice: Practice,
    user_id: UUID,
    session: AsyncSession,
) -> UUID | None:
    """The practice's school, if THIS user curates it right now (BE-21).

    The entitlement behind "a curator may cancel a practice of their own
    school": the id of the school the practice BELONGS TO (BE-74), when its
    curator is this user and is verified NOW; None otherwise, and the
    caller turns None into the same 404 a stranger gets -- never a distinct
    code (P-08: the answer must not reveal that the practice exists, that
    it is a school practice, or that the school is somebody else's).

    ONE id, not a list: a practice belongs to exactly one school (owner
    ruling, 2026-10-01). The answer covers every practice of the school,
    public ones included (BE-64): the curator may cancel any of them.

    A READ, AND THEREFORE NOT THE LAST WORD. The school can change hands
    between this answer and the cancellation's writes; cancel_practice
    re-checks ownership under the school lock (_lock_school_as_owner) before
    it writes anything. This function is the fast path to the 404.

    Verification is _active_school_clause, not a hand-written check: the
    JSONB path to the account status stays spelled out once (I-6). A
    curator whose verification was revoked has no school and therefore no
    lever -- although in practice they are stopped earlier, by
    get_current_master on the endpoint.

    THE KILLSWITCH IS READ HERE, NOT ONLY ON THE ROUTER (BE-43). This is
    the entitlement itself, and cancel_service.py asks it directly -- so
    with schools switched off a curator kept the right to cancel another
    master's practice, because the flag was only ever checked by the
    dependency on the two school routers. A killswitch on the routers
    guards the surface, not the mechanism.

    Reads only. No commit, no flush (P-01).
    """
    if not settings.option_schools:
        return None
    if practice.school_id is None:
        return None
    return (
        await session.execute(
            select(School.id).where(
                School.id == practice.school_id,
                School.curator_user_id == user_id,
                _active_school_clause(),
            )
        )
    ).scalar_one_or_none()


# The relation value for someone who OWNS the school. A literal, because it
# is not a school_member.kind: the curator has no row (I-2), so this
# string exists only in the CASE below and in the response schema's Literal.
CURATOR_RELATION = "curator"


def _relation_expr(user_id: UUID) -> ColumnElement:
    """SQL CASE: this viewer's tie to the correlated school.

    'curator' when they own it, otherwise the kind on their membership row,
    otherwise NULL -- and NULL is exactly "no relation", which the callers
    turn into a 404.

    The curator branch comes first and does not consult the membership
    table at all: I-2 keeps the curator out of school_member, so
    there is no row to find and no chance of two answers for one person.
    """
    return case(
        (School.curator_user_id == user_id, CURATOR_RELATION),
        else_=SchoolMember.kind,
    )


def _membership_outerjoin(user_id: UUID):
    """The (school, this user) membership row, or nothing -- as a join."""
    return (
        SchoolMember,
        and_(
            SchoolMember.school_id == School.id,
            SchoolMember.user_id == user_id,
        ),
    )


async def _relation_or_404(
    school_id: UUID, user_id: UUID, session: AsyncSession,
) -> tuple[School, str]:
    """Resolve (school, my relation) in ONE query, or 404.

    Three different reasons to refuse -- the school does not exist, it is
    inactive, the caller has no tie to it -- collapse into one NotFoundError
    on purpose (P-08). Telling them apart would let anyone probe which school
    ids are real and which curators are currently suspended.

    One query rather than "load the school, then check membership": the
    second shape needs a 404 branch in each of the four read endpoints, and
    four branches drift. This one is called first thing by all four.
    """
    member_model, member_on = _membership_outerjoin(user_id)
    row = (
        await session.execute(
            select(School, _relation_expr(user_id).label("relation"))
            .outerjoin(member_model, member_on)
            .where(School.id == school_id, _active_school_clause())
        )
    ).one_or_none()

    if row is None or row[1] is None:
        raise NotFoundError("School not found")
    return row[0], row[1]


def _curator_display_name(profile_data: dict | None, first_name: str | None):
    """Master display name: profile field, else the user's first name.

    Same lookup order as get_master_public (masters/service.py) -- read from
    its body, not guessed. Returns None when both are empty, which is what
    MasterPublicResponse.display_name already allows; the neutral «Участник»
    fallback in users/helpers.py is a rule about PARTICIPANTS and is
    deliberately not applied to masters.
    """
    prof = (profile_data or {}).get("profile", {})
    return prof.get("display_name") or first_name


async def _curator_refs(
    curator_ids: list[UUID], session: AsyncSession,
) -> dict[UUID, dict]:
    """Public reference for many curators in ONE query."""
    if not curator_ids:
        return {}
    rows = (
        await session.execute(
            select(User.id, User.first_name, User.avatar_url, MasterProfile.data)
            .outerjoin(MasterProfile, MasterProfile.user_id == User.id)
            .where(User.id.in_(curator_ids))
        )
    ).all()
    return {
        uid: {
            "user_id": uid,
            "display_name": _curator_display_name(data, first_name),
            "avatar_url": avatar_url,
        }
        for uid, first_name, avatar_url, data in rows
    }


async def list_my_schools(
    user_id: UUID, session: AsyncSession,
) -> list[dict]:
    """Every ACTIVE school this user belongs to, curated ones first.

    Two queries plus the shared counter, not a UNION: the two sides live in
    different tables and carry different order keys (a curated school has no
    joined_at -- the curator never joined, they created it). A UNION would
    have to invent a column to sort by and would read worse for a list this
    short.

    A user who curates a school while suspended does not see it either: the
    school is inactive for EVERYONE including its owner, which is what makes
    "inactive" a property of the school rather than a per-viewer rule.
    """
    curated = list(
        (
            await session.execute(
                select(School)
                .where(
                    School.curator_user_id == user_id,
                    _active_school_clause(),
                )
                .order_by(School.created_at.desc(), School.id)
            )
        )
        .scalars()
        .all()
    )

    joined = (
        await session.execute(
            select(School, SchoolMember.kind)
            .join(
                SchoolMember,
                SchoolMember.school_id == School.id,
            )
            .where(
                SchoolMember.user_id == user_id,
                _active_school_clause(),
            )
            .order_by(SchoolMember.joined_at.desc(), School.id)
        )
    ).all()

    schools = curated + [g for g, _kind in joined]
    school_ids = [g.id for g in schools]
    counts = await _counts_for_schools(school_ids, session)
    refs = await _curator_refs([g.curator_user_id for g in schools], session)
    transfers = await _transfer_refs_for_schools(school_ids, session)

    def _item(school: School, relation: str) -> dict:
        masters_count, students_count = counts.get(school.id, (0, 0))
        offer = transfers.get(school.id)
        return {
            "id": school.id,
            "name": school.name,
            "description": school.description,
            "avatar_url": school.avatar_url,
            "curator": refs[school.curator_user_id],
            "masters_count": masters_count,
            "students_count": students_count,
            "relation": relation,
            # True only for the person the school is being offered TO. The
            # curator sees False on their own pending offer: this flag says
            # "somebody is waiting on you", and nobody is waiting on them.
            "transfer_offered": (
                offer is not None and offer["to_user_id"] == user_id
            ),
        }

    return [_item(g, CURATOR_RELATION) for g in curated] + [
        _item(g, kind) for g, kind in joined
    ]


async def get_school_page(
    school_id: UUID, user_id: UUID, session: AsyncSession,
) -> dict:
    """One school, as a member of it sees it."""
    school, relation = await _relation_or_404(school_id, user_id, session)
    masters_count, students_count = await get_school_counts(school.id, session)
    refs = await _curator_refs([school.curator_user_id], session)
    return {
        "id": school.id,
        "name": school.name,
        "description": school.description,
        "avatar_url": school.avatar_url,
        "curator": refs[school.curator_user_id],
        "masters_count": masters_count,
        "students_count": students_count,
        "viewer": {"relation": relation},
        "transfer": await _transfer_for_viewer(school, user_id, session),
        "created_at": school.created_at,
    }


async def _visible_master_ids(
    school_id: UUID, session: AsyncSession,
) -> list[UUID]:
    """Member masters who are verified RIGHT NOW, newest membership first.

    Same visibility rule as masters_count and as GT-1's is_visible: one
    predicate, so the roster, the counter and the practice feed cannot tell
    three different stories about the same person.
    """
    rows = (
        await session.execute(
            select(SchoolMember.user_id)
            .where(
                SchoolMember.school_id == school_id,
                SchoolMember.kind == SchoolMemberKind.MASTER.value,
                _verified_profile_exists(SchoolMember.user_id),
            )
            .order_by(
                SchoolMember.joined_at.desc(), SchoolMember.user_id,
            )
        )
    ).all()
    return [uid for (uid,) in rows]


async def _practices_counts(
    master_ids: list[UUID], session: AsyncSession,
) -> dict[UUID, int]:
    """Public practice count per master, ONE query for the whole page.

    get_master_public runs this same count for a single master and says in
    its own comment that the sequential shape is fine on a cold path
    (opening one profile). A roster page is not that path: one query per row
    would make the page cost grow with limit. Same lesson as practices_count
    in admin/users/service.py::list_masters.

    _NON_COUNTABLE_PRACTICE_STATUSES is IMPORTED, not restated: a second
    copy of "draft and deleted do not count" would drift, and then the
    roster and GET /masters/{id} would disagree about the same master.
    """
    if not master_ids:
        return {}
    rows = (
        await session.execute(
            select(Practice.master_id, func.count(Practice.id))
            .where(
                Practice.master_id.in_(master_ids),
                Practice.status.notin_(_NON_COUNTABLE_PRACTICE_STATUSES),
                # BE-368: as GET /masters/{id} -- a «Личная» is not counted.
                Practice.practice_type != PracticeType.ONE_ON_ONE.value,
            )
            .group_by(Practice.master_id)
        )
    ).all()
    return {mid: int(n) for mid, n in rows}


async def _master_items(
    master_ids: list[UUID],
    curator_id: UUID,
    session: AsyncSession,
) -> list[dict]:
    """Roster rows for an explicit, already-ordered list of master ids."""
    if not master_ids:
        return []
    rows = (
        await session.execute(
            select(User.id, User.first_name, User.avatar_url, MasterProfile.data)
            .outerjoin(MasterProfile, MasterProfile.user_id == User.id)
            .where(User.id.in_(master_ids))
        )
    ).all()
    by_id = {uid: (first, avatar, data) for uid, first, avatar, data in rows}
    counts = await _practices_counts(master_ids, session)

    items = []
    for uid in master_ids:
        first_name, avatar_url, data = by_id.get(uid, (None, None, None))
        prof = (data or {}).get("profile", {})
        items.append(
            {
                "user_id": uid,
                "display_name": _curator_display_name(data, first_name),
                "avatar_url": avatar_url,
                "methods": prof.get("methods", []),
                "experience_years": prof.get("experience_years"),
                "practices_count": counts.get(uid, 0),
                "is_curator": uid == curator_id,
            }
        )
    return items


async def list_school_masters(
    school_id: UUID,
    user_id: UUID,
    session: AsyncSession,
    *,
    limit: int = 20,
    offset: int = 0,
) -> tuple[list[dict], int]:
    """The school's masters: the curator first, then visible members.

    THE CURATOR IS NOT A ROW. They are not in school_member (I-2), so
    they are prepended here and counted in `total` -- which makes
    total == masters_count + 1 by construction, since masters_count counts
    exactly the member masters this function shows after the curator.

    PAGINATION treats the curator as index 0 of a virtual list. On the first
    page they take one slot and the page carries limit-1 members; on any
    later page the member window is shifted by one and the curator is NOT
    repeated. Getting this wrong duplicates a person across pages, which is
    the kind of bug that only shows up on a roster long enough to paginate.
    """
    school, _relation = await _relation_or_404(school_id, user_id, session)

    member_ids = await _visible_master_ids(school.id, session)
    total = len(member_ids) + 1

    if offset == 0:
        page_ids = [school.curator_user_id, *member_ids[: max(limit - 1, 0)]]
    else:
        start = offset - 1
        page_ids = member_ids[start : start + limit]

    return await _master_items(page_ids, school.curator_user_id, session), total


async def list_school_practice_master_ids(
    school_id: UUID, user_id: UUID, session: AsyncSession,
) -> list[UUID]:
    """Whose practices the school's feed shows: curator + visible masters.

    The SAME set the roster displays. A suspended master-member contributes
    nothing here for the same reason they vanish from the roster -- if the
    two rules were written separately, one page would list a master whose
    practices the page below refuses to show.

    Returned as a list for list_public_practices rather than resolved into
    practices here: this module writes NO query against `practices`. The
    feed already carries the status/time gate, the audience clause with its
    owner-bypass, the block clause, is_booked/is_paid, taxonomy, sorting and
    pagination -- any local re-implementation would reproduce a subset of
    that and drift the day the audience rules change, which is already
    scheduled (GT-11).
    """
    school, _relation = await _relation_or_404(school_id, user_id, session)
    visible = await _visible_master_ids(school.id, session)
    return [school.curator_user_id, *visible]


async def leave_school(
    school_id: UUID,
    user_id: UUID,
    session: AsyncSession,
    *,
    actor: User,
) -> None:
    """Leave a school. Idempotent, and NOT gated on the school being active.

    THE MISSING ACTIVITY CHECK IS THE POINT, not an oversight. I-5 gives
    every member the right to leave at any moment without anyone else's
    consent. Routing this through _relation_or_404 would answer 404 while
    the curator is suspended -- and the member would be stuck in a school
    they cannot leave until an admin re-verifies somebody else. The exit is
    therefore resolved by school id alone.

    Three outcomes, no fourth: my row exists -> deleted, 204; no row (never
    joined, already left, or no such school) -> 204; I am the curator -> 409.

    The curator cannot leave because leaving would orphan the school: the
    ways out are transferring it (GT-4) or deleting it (GT-1).

    GT-16: the actor and the member are THE SAME PERSON here, so this
    event carries no target pair -- "X left" is a whole sentence. Written
    only when a row actually died, for the same reason as member_removed.
    """
    school = (
        await session.execute(
            select(School).where(School.id == school_id)
        )
    ).scalar_one_or_none()

    if school is None:
        # Nothing to leave. Not a 404: that would reveal which school ids
        # exist to anyone willing to try them.
        return

    if school.curator_user_id == user_id:
        raise ConflictError(
            "A curator cannot leave their own school",
            code="curator_cannot_leave",
        )

    left = (
        await session.execute(
            delete(SchoolMember)
            .where(
                SchoolMember.school_id == school.id,
                SchoolMember.user_id == user_id,
            )
            .returning(SchoolMember.kind)
        )
    ).first()

    # GT-4: the OTHER of the two points (TZ 3.4). Note this runs even
    # though the function above deliberately never checked whether the
    # school is active -- walking out of an inactive school still retracts
    # the offer made to you. Auto-cancel follows the membership, not the
    # school's visibility.
    transfer_cancelled = await _drop_pending_transfer_for(
        school.id, user_id, session,
    )

    if left is None:
        return

    # GT-27: same as removal -- walking out takes your pending appointment
    # with you. See remove_school_member for why it is deleted at the
    # source rather than found dangling at consent.
    await session.execute(
        delete(SchoolMasterOffer).where(
            SchoolMasterOffer.school_id == school.id,
            SchoolMasterOffer.to_user_id == user_id,
        )
    )
    data: dict[str, Any] = {EVENT_DATA_KIND: left.kind}
    if transfer_cancelled:
        data["transfer_cancelled"] = True
    _record_school_event(
        school.id, actor, SchoolEventKind.MEMBER_LEFT, session,
        data=data,
    )


# ===========================================================================
# Invite links and joining (GT-3, tz-curator-groups.md 3.4 / 5.2)
#
# A school has TWO reusable links, one per kind, held apart by
# UNIQUE (group_id, kind). Everything below is the master_group invite
# machinery parameterised by that kind -- read from the body of
# get_or_create_group_invite / join_group_by_token, not from their names.
# ===========================================================================


async def _has_master_capability(user_id: UUID, session: AsyncSession) -> bool:
    """Does this account hold master CAPABILITY right now?

    Capability, not role: a verified master browsing in user mode
    (role=user) still joins a master link as a master, because the profile
    is what makes them a teacher and the role is only which zone of the app
    they happen to be looking at.

    users/service.py::user_has_master_capability answers the same question
    in a different layer -- it takes a loaded User and runs its own SELECT
    for the /users/me role-switch block. This is NOT a duplicate of it: it
    reuses _verified_profile_exists, so the JSONB path to the account status
    is still written down exactly once in this module, and it runs inside
    the caller's transaction alongside the other join checks rather than
    opening its own read.
    """
    return bool(
        (
            await session.execute(select(_verified_profile_exists(user_id)))
        ).scalar()
    )


async def _lock_master_profile(user_id: UUID, session: AsyncSession) -> None:
    """Hold this person's master_profiles row FOR SHARE, if there is one.

    The "master profile" position of the module's order (header). Taken by
    offer_school_master after the candidate's member row and before
    it reads their verification, so that the read and every admin path that
    moves the status are serialised on one row: a verification either
    committed before this lock (the offer then sees "verified" and asks the
    candidate to answer) or waits for this transaction (and then finds the
    offer and announces it). A rejection is serialised the same way and
    then closes the offer it finds.

    Returns nothing on purpose. The status is then read by
    _has_master_capability, so the JSONB path to it is still written down
    once in this module (_verified_profile_exists), and under this lock that
    plain read sees the last committed state of a row nobody can be
    changing.

    With no master_profiles row FOR SHARE locks nothing, and the profile
    that does not exist yet is the one make_master and apply_for_master's
    self-provision CREATE, verified, by INSERT. That case is held by the
    row that always exists: offer_school_master takes the candidate's
    users row (payments/service.py lock_people, FOR NO KEY UPDATE) before
    this lock, and both creating writers take it FOR NO KEY UPDATE before
    their INSERT (lock_user_row). A creation either commits first -- the
    read under this lock sees "verified" -- or waits for the offer's commit
    and its announce_pending_master_offers then finds the offer (BE-357;
    measured by tests/test_be357_lock_order_outside_refunds.py).
    """
    await session.execute(
        select(MasterProfile.user_id)
        .where(MasterProfile.user_id == user_id)
        .with_for_update(read=True)
    )


async def _blocked_by_curator(
    curator_user_id: UUID, user_id: UUID, session: AsyncSession,
) -> bool:
    """Has the curator blocked this person (I-9)?

    Same row and same question as join_group_by_token's own block guard: a
    block must not be walked around by re-opening an invite link the person
    already had in a chat.
    """
    row = (
        await session.execute(
            select(MasterStudent.id).where(
                MasterStudent.master_id == curator_user_id,
                MasterStudent.student_user_id == user_id,
                MasterStudent.blocked_at.is_not(None),
            )
        )
    ).scalar_one_or_none()
    return row is not None


async def _membership_row(
    school_id: UUID, user_id: UUID, session: AsyncSession,
) -> SchoolMember | None:
    return (
        await session.execute(
            select(SchoolMember).where(
                SchoolMember.school_id == school_id,
                SchoolMember.user_id == user_id,
            )
        )
    ).scalar_one_or_none()


async def _has_email(user_id: UUID, session: AsyncSession) -> bool:
    """Whether the account has an address. A stored address is always a
    confirmed one (ck_users_email_verified_pair)."""
    email = (
        await session.execute(select(User.email).where(User.id == user_id))
    ).scalar_one_or_none()
    return email is not None


async def _company_email_or_409(user_id: UUID, session: AsyncSession) -> None:
    """The join's fifth step (BE-316): a closed school -- a company -- admits
    a new person only with a confirmed address on the account, any address.

    The address is read from the users row taken FOR SHARE, not from the
    User the auth dependency loaded: that copy was read before this
    statement, and a removal committed since would pass unseen. The lock
    and its place are in the module header (LOCK ORDER).
    """
    email = (
        await session.execute(
            select(User.email)
            .where(User.id == user_id)
            .with_for_update(read=True)
        )
    ).scalar_one_or_none()
    if email is None:
        raise ConflictError(
            "Confirm an email address on your account to join this company.",
            code="email_required",
        )


def _refuse_without_bot_url() -> None:
    """Asked FIRST by everybody who hands a link out, before the school is
    even resolved -- same order as get_or_create_group_invite, and for the
    same reason: composing a link with an empty prefix produces a broken url
    that looks like a working one, which is worse than an honest 503. And a
    change must not kill the old link for a url it cannot give."""
    if not settings.telegram_bot_url:
        raise VeloError(
            message="telegram_bot_url is not configured",
            code="bot_url_not_configured",
            status_code=503,
        )


async def _invite_token(school_id: UUID, session: AsyncSession) -> str | None:
    return (
        await session.execute(
            select(SchoolInvite.token).where(SchoolInvite.school_id == school_id)
        )
    ).scalar_one_or_none()


def _mint_invite(school_id: UUID, actor: User, session: AsyncSession) -> str:
    """Write the school's link. The caller holds the school's lock and has
    seen under it that there is none.

    GT-16: the journal line goes with the row -- a link was actually minted.
    THE TOKEN IS NOT RECORDED, HERE OR ANYWHERE. It is a raw secret and the
    journal is a readable, paginated list. GT-27: the link's kind used to be
    the one thing that DID go in -- with one link there is nothing left to
    record but the fact, so the event carries no data at all. Do not add the
    token for debugging -- see the model docstring.
    """
    token = secrets.token_urlsafe(32)
    session.add(SchoolInvite(school_id=school_id, token=token))
    _record_school_event(
        school_id, actor, SchoolEventKind.INVITE_CREATED, session,
    )
    return token


async def _get_or_create_invite(
    school_id: UUID,
    session: AsyncSession,
    *,
    actor: User,
    relock: Callable[[], Awaitable[None]],
) -> tuple[str, bool]:
    """The school's ONE link after the caller's door: (token, was it made
    now).

    TWO DOORS (BE-375), as the block's core: the curator's
    (get_or_create_school_invite) re-checks his ownership in `relock`, the
    admin's (company_invite) that the school is still a company.

    An existing link is returned without a lock and writes nothing -- the
    second press of «Пригласить» adds no line to the feed.

    THE LINK IS LOOKED FOR AGAIN UNDER THE SCHOOL LOCK, and every INSERT of a
    link stands behind that look (rotate_company_invite's as well): two
    creators go one after another and the second finds the first's row, so no
    INSERT ever meets a row. It used to insert blindly and read the winner
    from the IntegrityError; with a rotation, which holds the link's row and
    then asks for the school, that INSERT -- the school held, waiting for
    the row -- closed a deadlock.
    """
    token = await _invite_token(school_id, session)
    if token is not None:
        return token, False
    await relock()
    token = await _invite_token(school_id, session)
    if token is not None:
        return token, False
    token = _mint_invite(school_id, actor, session)
    await session.flush()
    return token, True


async def get_or_create_school_invite(
    curator_user_id: UUID,
    school_id: UUID,
    session: AsyncSession,
    *,
    actor: User,
) -> dict:
    """Create-or-return the school's ONE link. Everyone joins as a student.

    IT USED TO TAKE A `kind` and there used to be two links per school, the
    master one promoting a student on join. Cancelled by owner ruling
    (GT-27): school masters are appointed with confirmation, so the second
    link and the parameter naming it are gone rather than defaulted.

    Idempotent by design, not by accident: the curator taps «Пригласить»
    again expecting the link they already pasted into a channel to keep
    working, not a fresh one that silently kills it. Rotating is a separate,
    explicit action (revoke, then create; for a company, the admin's
    rotate_company_invite as well).

    Raises:
        VeloError 503 (bot_url_not_configured): telegram_bot_url unset.
        NotFoundError: the school is not this curator's, or does not exist.
    """
    _refuse_without_bot_url()
    school = await _get_school_or_404(curator_user_id, school_id, session)

    async def relock() -> None:
        # BE-95: ownership re-checked under the school lock, before the
        # INSERT (header) -- only where something is about to be written.
        if not await _lock_school_as_owner(curator_user_id, school.id, session):
            raise NotFoundError("School not found")

    token, _created = await _get_or_create_invite(
        school.id, session, actor=actor, relock=relock,
    )
    # BE-267: the /i/ page (core/app_links.py) -- Telegram or the browser;
    # the school kind and why it is the short one live there too.
    return {"invite_url": invite_url(SCHOOL_INVITE, token)}


async def company_invite(
    school_id: UUID, session: AsyncSession, *, actor: User,
) -> tuple[str, bool]:
    """The admin's door to a company's link (BE-375): the very link its
    curator has, made when there is none. (url, was it made now).

    A frozen company's link is given as well: nobody joins by it until the
    curator is verified again (_resolve_invite_or_404), and then it works.

    Raises: 503 bot_url_not_configured; 404 school_not_found; 409
    school_not_closed -- an open school's link is its curator's alone.
    """
    _refuse_without_bot_url()
    school = await _company_or_error(school_id, session)
    token, created = await _get_or_create_invite(
        school.id,
        session,
        actor=actor,
        relock=lambda: _lock_company(school.id, session),
    )
    return invite_url(SCHOOL_INVITE, token), created


async def rotate_company_invite(
    school_id: UUID, session: AsyncSession, *, actor: User,
) -> tuple[str, Literal["rotated", "created"] | None]:
    """The admin changes a company's link (BE-375): the old one stops
    working, everybody who joined stays. (url, what was done).

    THE TOKEN IS CHANGED IN THE ROW ITSELF, so there is no moment with two
    links or with none. The link's row first, the school after it -- the
    module's order, revoke_school_invite's too. Of two changes at once the
    second waits for the first and replaces its link: one lives, the last.

    "rotated" -- the journal gets both lines, the old link's end and the new
    one: the curator reads there why his link died. "created" -- there was
    none. None -- there was none, and somebody made one while this request
    waited for the school: nobody has the old link to be cut off, so that
    one is the answer.

    A join that read the old link before this committed is a join by a live
    link; a curator who asks at the same moment gets the old one or the new
    one, as if a moment earlier or later.

    Raises: as company_invite; a refusal leaves the old link working.
    """
    _refuse_without_bot_url()
    school = await _company_or_error(school_id, session)
    token = secrets.token_urlsafe(32)
    rotated = (
        await session.execute(
            update(SchoolInvite)
            .where(SchoolInvite.school_id == school.id)
            .values(token=token, created_at=func.now())
            .returning(SchoolInvite.id)
            .execution_options(synchronize_session=False)
        )
    ).first()
    await _lock_company(school.id, session)
    change: Literal["rotated", "created"] | None
    if rotated is not None:
        change = "rotated"
        _record_school_event(
            school.id, actor, SchoolEventKind.INVITE_REVOKED, session,
        )
        _record_school_event(
            school.id, actor, SchoolEventKind.INVITE_CREATED, session,
        )
    else:
        made_meanwhile = await _invite_token(school.id, session)
        if made_meanwhile is not None:
            change = None
            token = made_meanwhile
        else:
            change = "created"
            token = _mint_invite(school.id, actor, session)
    await session.flush()
    return invite_url(SCHOOL_INVITE, token), change


async def revoke_school_invite(
    curator_user_id: UUID,
    school_id: UUID,
    session: AsyncSession,
    *,
    actor: User,
) -> None:
    """Drop the school's link. Idempotent.

    IT USED TO TAKE A `kind` and drop one of two links, leaving the other
    working -- the endpoint was DELETE /invites/{kind}. GT-27 removed the
    second link, so there is one thing to revoke and no path parameter to
    choose it with.

    After this the next create mints a NEW token, and the old link stops
    resolving everywhere -- preview and join alike, since both go through
    the same row. That is the whole rotation story: there is no revocation
    list, because a revoked link has no row to find.

    GT-16: recorded, and this is one of the two events the journal exists
    for most plainly -- "why did the link I handed out stop working" has
    no other answer once the row is gone. Only when a row actually died:
    revoking a link that was never minted changes nothing.
    """
    school = await _get_school_or_404(curator_user_id, school_id, session)
    revoked = (
        await session.execute(
            delete(SchoolInvite)
            .where(SchoolInvite.school_id == school.id)
            .returning(SchoolInvite.id)
        )
    ).first()
    if revoked is not None:
        # OWNERSHIP RE-CHECKED UNDER THE SCHOOL LOCK, after the take and before
        # the journal row (header), for the reason remove_school_member
        # gives: a former curator mid-handover would otherwise revoke the new
        # owner's link. The link comes back on the refusal only because
        # get_db_session rolls the request back (P-01).
        if not await _lock_school_as_owner(curator_user_id, school.id, session):
            raise NotFoundError("School not found")
        _record_school_event(
            school.id,
            actor,
            SchoolEventKind.INVITE_REVOKED,
            session,
        )


async def _resolve_invite_or_404(
    token: str, session: AsyncSession,
) -> tuple[SchoolInvite, School]:
    """Token -> (invite, school), or 404.

    FOUR different failures collapse into one answer: the token was never
    real, it was revoked, the school is inactive (I-6), or the school is gone.
    Telling them apart would let anyone holding an old link watch a
    curator's verification status change.

    Deleted schools need no branch of their own -- ON DELETE CASCADE removed
    the invite row along with the school, so a token from a deleted school is
    indistinguishable from garbage at the storage level, not just in the
    response.
    """
    row = (
        await session.execute(
            select(SchoolInvite, School)
            .join(School, School.id == SchoolInvite.school_id)
            .where(SchoolInvite.token == token, _active_school_clause())
        )
    ).one_or_none()
    if row is None:
        raise NotFoundError("Invite not found", code="invite_not_found")
    return row[0], row[1]


async def preview_school_invite(
    token: str, user_id: UUID, session: AsyncSession,
) -> dict:
    """What the person sees before deciding, and why they cannot, if so.

    PREVIEW IS A HINT, JOIN IS THE GATE. Everything checked here is checked
    again by join, because the world moves between opening the card and
    tapping the button: the curator can be revoked, the link revoked, the
    person blocked. Preview exists so the screen can explain a refusal, not
    so join can skip one.

    The refusal order mirrors join's exactly (see join_school_by_token
    for why it is that order); the only difference is that this function
    returns the reason and that one raises it. That includes the fifth
    step (BE-316): email_required, for a new person and a closed school
    only, so the screen can lead them through confirming an address before
    they tap the button. The address is read without a lock -- a hint.
    """
    _invite, school = await _resolve_invite_or_404(token, session)
    masters_count, students_count = await get_school_counts(school.id, session)
    refs = await _curator_refs([school.curator_user_id], session)

    member = await _membership_row(school.id, user_id, session)
    relation = member.kind if member is not None else None
    reason: str | None = None

    if school.curator_user_id == user_id:
        reason = "own_school"
    elif await _blocked_by_curator(school.curator_user_id, user_id, session):
        reason = "blocked_by_curator"
    elif await _blocked_in_school(school.id, user_id, session):
        # BE-79: blocked in THIS school by its curator. A member row and a
        # block row never coexist (SchoolBlock), so this branch and
        # already_member below cannot both be true.
        reason = "blocked_in_school"
    elif member is not None:
        # Already inside, and with one link there is nothing left for it to
        # do. Until GT-27 a student holding a MASTER link fell through with
        # reason=None, because opening it would still promote them; that
        # link is gone, so being a member is now the whole answer.
        reason = "already_member"
    elif school.is_closed and not await _has_email(user_id, session):
        # BE-316: a company admits a new person only with a confirmed
        # address. Last, as in join: a member is answered as a member.
        reason = "email_required"

    return {
        "school": {
            "id": school.id,
            "name": school.name,
            "description": school.description,
            # GT-17. THE MOST LOAD-BEARING PLACE THE AVATAR GOES, and the
            # only one a grep for "school" would miss: this is the card a
            # person reads before deciding whether to join, where a picture
            # says more than the name does. It is also a NESTED dict passed
            # to a nested model by **, which the AST check over
            # `Schema(...)` kwargs cannot see into -- so losing this key
            # would fail nowhere. Covered by its own test, not by a line in
            # a list of places.
            "avatar_url": school.avatar_url,
            "curator_name": refs[school.curator_user_id]["display_name"],
            "masters_count": masters_count,
            "students_count": students_count,
        },
        "can_join": reason is None,
        "reason": reason,
        "relation": relation,
    }


async def join_school_by_token(
    token: str,
    user_id: UUID,
    session: AsyncSession,
    *,
    actor: User,
) -> dict:
    """Join a school by invite token, or say why not.

    THE ORDER OF THE CHECKS IS A DECISION, not the order they happened to
    be written in, because the answer for someone who trips two of them at
    once depends on it:

      1. token / activity -- 404, and it hides everything below it
      2. own_school (409)  -- BEFORE the block check, so a curator's answer
         cannot depend on whether a stale master_student row happens to
         exist for them
      3. blocked (403)    -- a block is about THIS school: first the
         curator's block as a master (blocked_by_curator, MasterStudent),
         then the block in this school (blocked_in_school, BE-79)
      4. membership       -- it decides what to write, not whether to: a
         member gets already_member, whatever else is true of them
      5. the address (409 email_required, BE-316) -- only when 4 found no
         row and the school is closed (a company): a new person needs a
         confirmed address on the account, any address. LAST because it
         decides whether to let a NEW person in, never whether to keep
         an old one: a member without an address -- one who joined while
         the school was open, a demoted master, an unblocked student --
         stays already_member; and because a curator's or a blocked
         person's answer must not depend on their address. The address is
         read under a FOR SHARE lock on the users row, which serialises
         this step with an address being removed (LOCK ORDER, module
         header).

    THERE USED TO BE A CAPABILITY STEP between 3 and 4, refusing a master
    link to an unverified account with master_required, and the ordering
    note above used to explain why a block had to be answered before it.
    Both went with the master link (GT-27). Master capability is still
    checked -- twice -- but on the appointment path, not here: a link makes
    students, and a student needs no verification.

    Idempotent. Joining twice returns the same row, and the second call
    reports already_member=true without touching joined_at.

    KNOWN CAVEAT on a lost race: two simultaneous first joins by one person
    both observe "no row", one wins the insert and the other catches the
    IntegrityError. Both then report already_member=false, though only one
    of them created anything. The row is correct either way -- the flag is
    computed from what the request observed before writing, which is what
    its docstring in the schema says it means, and no caller does anything
    destructive with it.

    GT-16 / GT-27: ONE event kind is written here now -- member_joined, on a
    first join, carrying kind='student' because that is the only thing a
    link can make anybody.

    THIS FUNCTION USED TO PROMOTE. A second, master-flavoured link existed,
    and opening it either created a master row outright or upgraded an
    existing student, writing member_promoted. Cancelled by owner ruling
    (GT-27): a school master is appointed by the curator and the appointment
    takes effect only on the appointee's consent, so member_promoted is now
    written by accept_school_master_offer and by nothing else. The
    upgrade branches, the master_required refusal and the _is_upgrade
    predicate went with the link rather than staying as unreachable code.

    THE LOST-RACE BRANCH STAYS -- the race did not go anywhere. What left it
    is the promotion it used to apply: the loser of a race now has nothing
    to add, because the winner's row already says everything true about this
    person's membership.
    """
    _invite, school = await _resolve_invite_or_404(token, session)

    if school.curator_user_id == user_id:
        raise ConflictError(
            "This is your own school", code="own_school",
        )

    if await _blocked_by_curator(school.curator_user_id, user_id, session):
        raise ForbiddenError(
            "The curator has restricted your access",
            code="blocked_by_curator",
        )

    if await _blocked_in_school(school.id, user_id, session):
        raise _blocked_in_school_error()

    member = await _membership_row(school.id, user_id, session)

    if member is None:
        if school.is_closed:
            await _company_email_or_409(user_id, session)
        row = SchoolMember(
            school_id=school.id,
            user_id=user_id,
            kind=SchoolMemberKind.STUDENT.value,
        )
        try:
            async with session.begin_nested():
                session.add(row)
                await session.flush()
                # BE-79, K1: THE BLOCK IS READ AGAIN, AFTER THE INSERT. The
                # check above ran on an earlier statement's snapshot; a
                # block that committed between it and _membership_row made
                # the row vanish and left no block visible to that check, so
                # this INSERT would put a blocked person back in. Under READ
                # COMMITTED this statement sees every block committed before
                # it -- and the INSERT could only succeed once that block's
                # DELETE of the old row had committed. Raising inside the
                # savepoint rolls the row back with it.
                if await _blocked_in_school(school.id, user_id, session):
                    raise _blocked_in_school_error()
            relation = SchoolMemberKind.STUDENT.value
            journal = _record_school_event(
                school.id,
                actor,
                SchoolEventKind.MEMBER_JOINED,
                session,
                data={EVENT_DATA_KIND: SchoolMemberKind.STUDENT.value},
            )
            # BE-25: to the curator. This is the ONE school notification
            # that scales with the size of a school, which is why its type
            # carries the schools category and the other four carry
            # none -- see comms-profile/types.yaml.
            #
            # No "did the curator join his own school" guard, because he
            # cannot: own_school above (and in the invite preview, and in
            # leave) keeps a curator out of his own roster, so actor and
            # recipient are never the same person here. A branch for it
            # would document a state no caller can reach.
            await _notify_school_event(
                session,
                journal_event_id=journal.id,
                type="school.member_joined",
                recipient_id=school.curator_user_id,
                school_id=school.id,
                school_name=school.name,
                actor_name=display_name(actor.first_name, actor.last_name),
            )
        except IntegrityError:
            # Lost a concurrent join. The winner's row is the answer and
            # this request writes nothing: it changed nothing. Before GT-27
            # this branch also re-applied the promotion a master link
            # granted, so that the loser of a race was not silently denied
            # it; with one link there is no promotion for a link to grant.
            winner = await _membership_row(school.id, user_id, session)
            if winner is None:
                # BE-95: NOT A LOST RACE, A VANISHED SCHOOL. IntegrityError
                # covers the FK as well as the UNIQUE; a winner exists only
                # in the second case. With no row there is nothing this
                # person joined, and answering 200 "student" here told them
                # they were in a school that had just been deleted.
                raise NotFoundError(
                    "Invite not found", code="invite_not_found",
                ) from None
            relation = winner.kind
        already_member = False
    else:
        already_member = True
        relation = member.kind

    return {
        "school_id": school.id,
        "relation": relation,
        "already_member": already_member,
    }


# ===========================================================================
# Transfer of ownership (GT-4, tz-curator-groups.md 3.4 / 3.5)
#
# school_transfer has held one invariant since GT-1 and no writer:
# UNIQUE (group_id) -- at most one pending offer per school. This section is
# that writer. A row IS the offer: cancelling is a DELETE, declining is a
# DELETE, and "no offer" is the absence of a row rather than a state anyone
# has to interpret.
# ===========================================================================


async def _pending_transfer(
    school_id: UUID, session: AsyncSession,
) -> SchoolTransfer | None:
    return (
        await session.execute(
            select(SchoolTransfer).where(
                SchoolTransfer.school_id == school_id
            )
        )
    ).scalar_one_or_none()


async def _transfer_refs_for_schools(
    school_ids: list[UUID], session: AsyncSession,
) -> dict[UUID, dict]:
    """Pending offers for many schools in ONE query, keyed by school.

    Batched for the same reason the counters are: the curator's list can
    hold any number of schools, and a lookup per row would turn one page
    into N round trips. Schools without an offer are simply absent, and
    callers read the dict through .get() -- "no offer" is the absence of a
    row, here as in the table.

    to_display_name comes from users/helpers.py::display_name, NOT the
    master-profile rule -- see SchoolTransferRef's docstring.
    """
    if not school_ids:
        return {}
    rows = (
        await session.execute(
            select(
                SchoolTransfer.school_id,
                SchoolTransfer.to_user_id,
                SchoolTransfer.requested_at,
                User.first_name,
                User.last_name,
            )
            .outerjoin(User, User.id == SchoolTransfer.to_user_id)
            .where(SchoolTransfer.school_id.in_(school_ids))
        )
    ).all()
    return {
        gid: {
            "to_user_id": to_user_id,
            "to_display_name": display_name(first_name, last_name),
            "requested_at": requested_at,
        }
        for gid, to_user_id, requested_at, first_name, last_name in rows
    }


async def _transfer_ref(
    transfer: SchoolTransfer | None, session: AsyncSession,
) -> dict | None:
    """One offer in the shape the responses report, or None."""
    if transfer is None:
        return None
    refs = await _transfer_refs_for_schools([transfer.school_id], session)
    return refs.get(transfer.school_id)


async def get_school_transfer_ref(
    school_id: UUID, session: AsyncSession,
) -> dict | None:
    """This school's pending offer, or None -- for the curator's own replies.

    Public because the router builds SchoolResponse by hand on create
    and patch; every other caller goes through the batched form, which is
    what the list endpoint needs. No viewer filter here: the two callers are
    curator-only endpoints behind get_current_master with ownership already
    resolved. The page endpoint, which IS read by non-owners, goes through
    _transfer_for_viewer instead.
    """
    refs = await _transfer_refs_for_schools([school_id], session)
    return refs.get(school_id)


async def _drop_pending_transfer_for(
    school_id: UUID, user_id: UUID, session: AsyncSession,
) -> bool:
    """Drop the offer if it was addressed to this person leaving the school.

    TZ 3.4 named two points where an offer disappears because its addressee
    is gone -- leave and remove_member. BE-59 B1 adds the third: demotion
    (demote_school_master), because a school is handed only to one
    of its masters and the addressee just stopped being one. This helper is
    why there are three call sites and not three copies; a copy would be
    the one that gets forgotten when the rule changes.

    Scoped to (school, addressee): somebody else walking out of the same
    school must not cancel a pending offer they have nothing to do with.

    RETURNS WHETHER AN OFFER ACTUALLY DIED, and THE RESULT HAS A READER --
    the journal (GT-16). The departure event carries transfer_cancelled
    only when there was something to cancel; without this return value the
    call site would have to either guess or run its own SELECT. Do not
    narrow this back to None on the grounds that nothing uses it.

    The retraction is deliberately NOT an event of its own: it has no
    actor. Nobody cancelled the offer -- it stopped having an addressee,
    which is a consequence of the departure and belongs inside that
    departure's record.
    """
    result = await session.execute(
        delete(SchoolTransfer).where(
            SchoolTransfer.school_id == school_id,
            SchoolTransfer.to_user_id == user_id,
        )
    )
    return bool(result.rowcount)


async def offer_school_transfer(
    curator_user_id: UUID,
    school_id: UUID,
    to_user_id: UUID,
    session: AsyncSession,
    *,
    actor: User,
) -> dict:
    """Offer the school to a visible master member of it.

    THE ELIGIBLE SET IS EXACTLY THE ROSTER (I-10): kind='master' and
    verified right now. Reusing _visible_master_ids rather than writing a
    second membership query is what keeps "who can receive this school" and
    "who is shown as a teacher of this school" from ever disagreeing.

    A student, a stranger, a suspended master and the curator themselves all
    get the SAME 404 -- the curator already knows who is in their school, so
    distinguishing the cases would buy nothing and would leak the
    verification status of a member who is currently in the shadow.

    A second offer while one is pending is a 409, never a silent overwrite:
    the first addressee may already be looking at the banner, and replacing
    the offer under them would retract it without anyone saying so.
    """
    school = await _get_school_or_404(curator_user_id, school_id, session)

    if await _pending_transfer(school.id, session) is not None:
        raise ConflictError(
            "This school already has a pending transfer",
            code="transfer_pending",
        )

    if to_user_id not in await _visible_master_ids(school.id, session):
        raise NotFoundError(
            "Transfer target is not a member of this school",
            code="transfer_target_not_member",
        )

    # BE-95: THE ADDRESSEE'S MEMBER ROW IS LOCKED BEFORE THE OFFER IS
    # WRITTEN, for the reason offer_school_master gives: a leave or a
    # remove landing between the read above and the INSERT found no offer to
    # retract, and the school was left with a pending transfer to a
    # non-member -- blocking every new transfer with 409 and acceptable the
    # day they re-join. First lock of the module's order (header).
    if not await _lock_member(
        school.id, to_user_id, session, kind=SchoolMemberKind.MASTER.value,
    ):
        raise NotFoundError(
            "Transfer target is not a member of this school",
            code="transfer_target_not_member",
        )

    # BE-95: OWNERSHIP RE-CHECKED UNDER THE SCHOOL LOCK, before the INSERT
    # (header). Between _get_school_or_404 and the pending check above, a
    # previous transfer could be accepted and committed: the pending check
    # then saw nothing, and a curator who no longer owned the school offered
    # it to a third person.
    if not await _lock_school_as_owner(curator_user_id, school.id, session):
        raise NotFoundError("School not found")

    transfer = SchoolTransfer(school_id=school.id, to_user_id=to_user_id)
    try:
        async with session.begin_nested():
            session.add(transfer)
            await session.flush()
    except IntegrityError:
        # Lost a race with another offer on the same school. UNIQUE
        # (group_id) is the real guard; the pre-check above is the fast
        # path that produces a clean 409 instead of a 500.
        raise ConflictError(
            "This school already has a pending transfer",
            code="transfer_pending",
        ) from None

    # Re-read rather than hand-building the dict: the row was just flushed,
    # so this reports what the table holds, not what we meant to put there.
    refs = await _transfer_refs_for_schools([school.id], session)

    # GT-16: the addressee's frozen name comes FREE here -- the re-read
    # above already computed it for the reply, by the same
    # display_name(first, last) rule the journal uses. This is the one
    # target of four that costs no extra query.
    journal = _record_school_event(
        school.id,
        actor,
        SchoolEventKind.TRANSFER_OFFERED,
        session,
        data=_target_data(to_user_id, refs[school.id]["to_display_name"]),
    )
    # BE-25: the addressee could previously sit on an offer for weeks
    # without knowing it existed -- the banner only appears if you open the
    # app. The recipient is the offer's target, who is a master OF THIS
    # SCHOOL by _visible_master_ids above, so this tells nobody about a
    # school they did not already belong to.
    await _notify_school_event(
        session,
        journal_event_id=journal.id,
        type="school.transfer_offered",
        recipient_id=to_user_id,
        school_id=school.id,
        school_name=school.name,
        actor_name=display_name(actor.first_name, actor.last_name),
    )
    return refs[school.id]


async def cancel_school_transfer(
    curator_user_id: UUID,
    school_id: UUID,
    session: AsyncSession,
    *,
    actor: User,
) -> None:
    """Withdraw the pending offer. Idempotent: no offer -> still 204.

    GT-16: RETURNING carries the addressee out of the row being deleted --
    after the DELETE nothing remembers who the offer was for, and the
    journal entry has to say. It also answers whether there was an offer
    at all, so cancelling nothing writes nothing.

    Distinct from the auto-retraction inside leave/remove, which is not an
    event: that one has no actor. This one does -- the curator changed
    their mind.
    """
    school = await _get_school_or_404(curator_user_id, school_id, session)
    cancelled = (
        await session.execute(
            delete(SchoolTransfer)
            .where(SchoolTransfer.school_id == school.id)
            .returning(SchoolTransfer.to_user_id)
        )
    ).first()
    if cancelled is not None:
        # BE-95: OWNERSHIP RE-CHECKED AFTER THE TAKE, last in the module's
        # order (header). The DELETE matches by school alone; if the school
        # changed hands since _get_school_or_404, it would have withdrawn the
        # NEW owner's offer. The rollback (P-01) puts that offer back.
        if not await _lock_school_as_owner(curator_user_id, school.id, session):
            raise NotFoundError("School not found")
        _record_school_event(
            school.id,
            actor,
            SchoolEventKind.TRANSFER_CANCELLED,
            session,
            data=_target_data(
                cancelled.to_user_id,
                await _frozen_name(cancelled.to_user_id, session),
            ),
        )


async def _transfer_for_viewer(
    school: School, viewer_id: UUID, session: AsyncSession,
) -> dict | None:
    """The offer as THIS viewer is allowed to see it (TZ 5.2).

    Two people see it: the curator, who made it, and the addressee, who has
    to answer it. Everyone else gets None -- not a redacted object, not a
    missing key. A member who is not part of the deal does not learn that
    one is under way.
    """
    transfer = await _pending_transfer(school.id, session)
    if transfer is None:
        return None
    if viewer_id not in (school.curator_user_id, transfer.to_user_id):
        return None
    return await _transfer_ref(transfer, session)


async def accept_school_transfer(
    school_id: UUID,
    user_id: UUID,
    session: AsyncSession,
    *,
    actor: User,
) -> dict:
    """Become the curator of this school. One transaction, seven steps.

    THE STEPS. TZ 3.5 describes their RESULT -- one transaction, all or
    nothing -- and that has not changed. Their ORDER is this module's lock
    order (see the header), and it has changed twice: BE-42 moved the claim
    of the offer first, BE-95 put the caller's own member row ahead of it.

      1. the school is active and the caller has a relation to it (a read)
      2. THE CALLER'S OWN MEMBER ROW IS TAKEN -- deleted and returned. I-2
         says a curator is not a member of their own school, so the row goes
         anyway; taking it first is what lets a concurrent removal or leave
         of the same person meet this transaction on the same row instead
         of deadlocking against it (BE-97, see the body)
      3. THE OFFER IS CLAIMED -- deleted and returned, the check and the
         mutation in one statement (BE-42, see the body)
      4. the caller is a verified master right now; the caller has no school
         of their own by this name
      5. curator_user_id := caller -- the school row, taken once (header)
      6. the previous curator gets a member row, kind='master', joined_at
         = now() -- a new key, after the school row
      7. invite links and every other membership are left alone -- the
         tokens already in people's chats keep working
      8. the reply is the school page as the NEW curator sees it

    EVERY REFUSAL FROM STEP 3 ON ARRIVES AFTER A WRITE and leaves nothing
    behind only because get_db_session rolls the request back on an
    exception (P-01). Until BE-42 this docstring said "every check happens
    BEFORE the first mutation". One check -- "is this offer still mine to
    take" -- can only be answered by taking it, and since BE-95 the member
    row is taken before even that.

    THE NAME COLLISION IS CHECKED, AND CAUGHT AS WELL. The check at step 4
    turns the ordinary clash into a clean 409. It is a read, though, taken
    before the school row is locked: a rename of the school committing in
    between can still make step 5 collide on UNIQUE (curator_user_id,
    name). That used to escape as a 500; step 5 now runs in a savepoint and
    answers the same 409 (BE-95 F6). On either refusal the claim rolls back
    with everything else, and the offer is still there afterwards.

    STEP 6 CREATES A kind='master' ROW WITHOUT A CAPABILITY GATE, unlike
    join, which insists on it (I-3). That is deliberate and not an
    oversight: the previous curator's verified status was the precondition
    for the school being ACTIVE, and an inactive school never gets past
    step 1 -- so by the time step 6 runs, their capability has just been
    proven by the call itself. I-3 governs joining by link; a transfer is
    not a join.

    404 covers "no offer", "not addressed to you" and "school inactive"
    alike: accept changes who owns a school, so it must not confirm that an
    offer exists to somebody probing school ids.

    GT-16: the event's target is THE PREVIOUS CURATOR, and it is read from
    previous_curator_id -- the local captured BEFORE the assignment at
    step 5. This is the one place in the module where that matters
    enough to say out loud: after `school.curator_user_id = user_id` the
    previous owner exists nowhere in this function's reach, so taking "the
    school's curator" at record time would write the ACTOR as the target
    and the feed would read "Пётр принял школу от Петра". The capture is
    not a convenience; moving the record above it, or re-reading the school
    instead, silently produces that sentence.
    """
    school, _relation = await _relation_or_404(school_id, user_id, session)

    # BE-97: THE CALLER'S OWN MEMBER ROW FIRST -- the first lock of the
    # module's order (header). Until BE-95 the claim below came first and
    # the member row near the end, while remove and leave take the member
    # row first and the transfer second. A removal of the heir landing
    # between the two held the member row and waited for the transfer; this
    # function then asked for the member row -- a deadlock, a 500 to one of
    # the two, measured in both start orders. The BE-42 race tests could
    # not see it: their competitor ran to completion inside a pause of this
    # function, so the two never waited at the same time.
    #
    # Nothing to take means the caller is no member here. Past
    # _relation_or_404 that is a removal or a leave that committed in
    # between, and the answer is the same 404 as "no offer".
    taken = (
        await session.execute(
            delete(SchoolMember)
            .where(
                SchoolMember.school_id == school.id,
                SchoolMember.user_id == user_id,
            )
            .returning(SchoolMember.id)
        )
    ).first()
    if taken is None:
        raise NotFoundError("Transfer not found", code="transfer_not_found")

    # BE-42: THE OFFER IS CLAIMED, NOT READ -- deleted and returned in one
    # statement, which is both the check and the mutation. A plain SELECT
    # here left a window between reading the offer and deleting it at the
    # end: cancel_school_transfer, remove_school_member and
    # leave_school all drop the same row, and any of them landing
    # inside that window used to leave accept finishing anyway -- the
    # school changed hands after its offer had been withdrawn. Two
    # simultaneous accepts by one heir were worse: both read the offer, both
    # inserted the previous curator's member row, and the second died on
    # uq_school_member_school_user -- a 500 where a 404 belongs. Since
    # BE-95 the second of those blocks already on the member row above, and
    # finds nothing there.
    #
    # THE WHERE CHECKS TWO THINGS, as the read it replaced did: an offer
    # for this school, addressed to this caller. Both answer the same 404
    # with the same code.
    claimed = (
        await session.execute(
            delete(SchoolTransfer)
            .where(
                SchoolTransfer.school_id == school.id,
                SchoolTransfer.to_user_id == user_id,
            )
            .returning(SchoolTransfer.id)
        )
    ).first()
    if claimed is None:
        raise NotFoundError("Transfer not found", code="transfer_not_found")

    if not await _has_master_capability(user_id, session):
        raise ForbiddenError(
            "Only a verified master can take over a school",
            code="master_required",
        )

    school_name = school.name
    clash = (
        await session.execute(
            # BE-48: by name KEY, the rule the unique index enforces.
            select(School.id).where(
                School.curator_user_id == user_id,
                school_name_key(School.name)
                == school_name_key(school_name),
            )
        )
    ).scalar_one_or_none()
    if clash is not None:
        raise ConflictError(
            f"You already curate a school named '{school_name}'",
            code=_NAME_TAKEN_CODE,
        )

    previous_curator_id = school.curator_user_id

    # BE-95 F6: THE SCHOOL ROW, taken once (header). See the docstring's
    # name-collision paragraph for why a clash can still arrive here and
    # why it is caught.
    try:
        async with session.begin_nested():
            school.curator_user_id = user_id
            await session.flush()
    except IntegrityError:
        raise ConflictError(
            f"You already curate a school named '{school_name}'",
            code=_NAME_TAKEN_CODE,
        ) from None

    # The previous curator's member row: a NEW key, written after the school
    # row, which the header allows -- (this school, the previous curator) has
    # no row (I-2), so the INSERT waits for nobody.
    session.add(
        SchoolMember(
            school_id=school.id,
            user_id=previous_curator_id,
            kind=SchoolMemberKind.MASTER.value,
        )
    )

    journal = _record_school_event(
        school.id,
        actor,
        SchoolEventKind.TRANSFER_ACCEPTED,
        session,
        data=_target_data(
            previous_curator_id,
            await _frozen_name(previous_curator_id, session),
        ),
    )
    # BE-25: to the PREVIOUS curator, from previous_curator_id captured
    # before the assignment above -- the same local the journal target uses,
    # and for the same reason: after `school.curator_user_id = user_id` the
    # former owner is unreachable from the school row, and reading "the
    # school's curator" here would notify the acceptor about his own click.
    # The acceptor gets nothing: he is the actor.
    await _notify_school_event(
        session,
        journal_event_id=journal.id,
        type="school.transfer_accepted",
        recipient_id=previous_curator_id,
        school_id=school.id,
        school_name=school.name,
        actor_name=display_name(actor.first_name, actor.last_name),
    )

    await session.flush()

    return await get_school_page(school.id, user_id, session)


async def decline_school_transfer(
    school_id: UUID,
    user_id: UUID,
    session: AsyncSession,
    *,
    actor: User,
) -> None:
    """Refuse the offer. Idempotent, and silent about offers not yours.

    DECLINE ANSWERS 204 WHERE ACCEPT ANSWERS 404, and the asymmetry is the
    point. Accept changes who owns a school, so it has to tell "there is no
    offer" apart from "the offer is not yours" -- and it refuses to, which
    is what closes off probing. Decline changes nothing: refusing something
    that was never offered to you leaves the world in the state you asked
    for, so reporting success is honest and reveals nothing about whether an
    offer existed.

    Not gated on the school being active, for the same reason leave is not:
    an answer the addressee is entitled to give must not depend on somebody
    else's verification status.

    GT-16: THIS FUNCTION DELIBERATELY NEVER LOADED THE SCHOOL, and the
    journal needs it to -- but only after the DELETE reports that an offer
    really died. school_transfer has three columns (group_id,
    to_user_id, requested_at) and no from_user_id: whoever offered is
    IMPLICITLY the school's curator, so the target of this event cannot be
    read out of the row being deleted. Hence one SELECT, and it runs only
    on the path that writes -- declining an offer that was never made
    still costs nothing and still answers 204.

    The 204-vs-404 asymmetry above is untouched: the SELECT decides what
    to record, never what to answer.
    """
    declined = (
        await session.execute(
            delete(SchoolTransfer)
            .where(
                SchoolTransfer.school_id == school_id,
                SchoolTransfer.to_user_id == user_id,
            )
            .returning(SchoolTransfer.school_id)
        )
    ).first()
    if declined is None:
        return

    # BE-25: the school's name comes back in the SAME row as the curator
    # id -- the notification body needs it and a second SELECT for a string
    # already on the way would be pure waste.
    offer_row = (
        await session.execute(
            select(School.curator_user_id, School.name).where(
                School.id == declined.school_id
            )
        )
    ).first()
    offered_by = offer_row[0] if offer_row is not None else None
    declined_school_name = offer_row[1] if offer_row is not None else ""
    if offered_by is None:
        # The school vanished under us -- the FK would refuse the event
        # anyway, and there is no school left to hold a journal.
        return

    journal = _record_school_event(
        declined.school_id,
        actor,
        SchoolEventKind.TRANSFER_DECLINED,
        session,
        data=_target_data(
            offered_by, await _frozen_name(offered_by, session),
        ),
    )
    # BE-25: to the curator who made the offer. Unlike accept, decline does
    # not change ownership, so `offered_by` -- already read above for the
    # journal -- is still the current curator and needs no second query.
    # The decliner gets nothing: he is the actor.
    await _notify_school_event(
        session,
        journal_event_id=journal.id,
        type="school.transfer_declined",
        recipient_id=offered_by,
        school_id=declined.school_id,
        school_name=declined_school_name,
        actor_name=display_name(actor.first_name, actor.last_name),
    )


# ===========================================================================
# Advisory previews (P5/GT-12, tz-curator-groups.md 8.5)
#
# Three read-only counts behind three confirm dialogs. NOTHING HERE BLOCKS
# ANYTHING: leave, remove_school_member and delete_school are
# byte-for-byte unchanged, and a caller who never asks these questions gets
# the same behaviour as before. The point is that the person doing something
# irreversible sees its price first.
# ===========================================================================


_UPCOMING_PRACTICE_STATUSES = (
    PracticeStatus.SCHEDULED.value,
    PracticeStatus.LIVE.value,
)


async def _upcoming_practices_targeting_school(
    school_id: UUID,
    master_ids: list[UUID],
    session: AsyncSession,
) -> int:
    """Upcoming practices by these masters that target this school.

    "UPCOMING" IS THE FEED'S OWN DEFINITION, read from the body of
    list_public_practices rather than reinvented: status in
    {scheduled, live} AND scheduled_at strictly in the future. Strictly --
    a practice starting this instant is not upcoming, and the feed says so
    with `>` rather than `>=`.

    A DRAFT IS NOT COUNTED. It is visible to nobody but its author, so its
    audience is nobody's business yet; counting it would inflate the number
    in the dialog with practices that were never reaching the school in the
    first place.

    Each occurrence of a series counts on its own -- every child carries its
    own owner and its own date, so the number is a count of sessions, not
    of series.

    BE-74: "TARGETING THIS SCHOOL" IS "BELONGING TO IT", and public ones
    count (owner ruling, 2026-10-01, Q4): a practice of the school leaves
    the school's page when its master leaves, whichever audience it has.

    An empty master list yields 0 without a query: the school has nobody who
    could be pointing a practice at it.
    """
    if not master_ids:
        return 0
    return (
        await session.execute(
            select(func.count(Practice.id))
            .where(
                Practice.school_id == school_id,
                Practice.master_id.in_(master_ids),
                Practice.status.in_(_UPCOMING_PRACTICE_STATUSES),
                Practice.scheduled_at > datetime.now(UTC),
            )
        )
    ).scalar_one()


async def leave_preview(
    school_id: UUID, user_id: UUID, session: AsyncSession,
) -> dict:
    """What this person switches off by leaving the school.

    Resolved through _relation_or_404, so a stranger gets the same 404 the
    school page gives them, and an INACTIVE school gives 404 too. That last
    part is asymmetric with leave() itself, which deliberately does not
    check activity (I-5: a member of a frozen school must still be able to
    walk out). The asymmetry is a decision, not an oversight: an advisory
    does not have to be reachable wherever the action is, and a second,
    softer resolver here would be a copy of the access rule that drifts from
    the original. Practical consequence for the frontend: on a frozen school
    the exit dialog shows no advice while the button still works.

    THE CURATOR GETS A NUMBER, not a 409. They cannot leave (the school would
    be orphaned), but they are the one person who might hand the school over
    instead, and seeing the price of walking away is exactly the input for
    that decision. Refusing to answer would hide from the owner facts about
    their own school.
    """
    school, _relation = await _relation_or_404(school_id, user_id, session)
    count = await _upcoming_practices_targeting_school(
        school.id, [user_id], session,
    )
    return {"upcoming_practices_targeting_school": count}


async def remove_member_preview(
    curator_user_id: UUID,
    school_id: UUID,
    user_id: UUID,
    session: AsyncSession,
) -> dict:
    """What the curator switches off by removing this member.

    404 only for a school that is not this curator's -- never for the member.
    remove_school_member answers 204 for somebody who is not in the
    school, and an advisory that refused the same target would be stricter
    than the action it is advising about.
    """
    school = await _get_school_or_404(curator_user_id, school_id, session)
    count = await _upcoming_practices_targeting_school(
        school.id, [user_id], session,
    )
    return {"upcoming_practices_targeting_school": count}


async def delete_school_preview(
    curator_user_id: UUID, school_id: UUID, session: AsyncSession,
) -> dict:
    """What deleting the school costs -- people and practices.

    The practice count spans EVERY master of the school: the visible member
    masters plus the curator, who holds no membership row (I-2) and would be
    missed by a literal read of the roster. Their own practices go dark with
    the school like anyone else's.

    masters_count / students_count come from get_school_counts, the same
    helper the school page uses, so the dialog cannot report a different
    school size than the page behind it.
    """
    school = await _get_school_or_404(curator_user_id, school_id, session)
    masters_count, students_count = await get_school_counts(school.id, session)
    master_ids = [
        school.curator_user_id,
        *await _visible_master_ids(school.id, session),
    ]
    count = await _upcoming_practices_targeting_school(
        school.id, master_ids, session,
    )
    return {
        "masters_count": masters_count,
        "students_count": students_count,
        "upcoming_practices_targeting_school": count,
    }


# ===========================================================================
# Appointing a school master (GT-27, items 3-4)
#
# THE PATH THE SECOND INVITE LINK USED TO BE. A link could make somebody a
# school master by itself; now a curator offers and the appointee confirms.
# Two consequences worth stating once here rather than three times below:
#
#   * member.kind changes on CONSENT, never on the offer. An appointment
#     nobody answered leaves the roster exactly as it was, which is why
#     member_promoted is written by accept and by nothing else.
#   * master capability GATES ONLY CONSENT (BE-59). Until BE-59 it was
#     checked at the offer too and an unverified candidate was refused
#     there; the owner's model makes that offer the first step of the flow
#     instead -- the candidate is asked to get verified, the admin's
#     decision carries it on. Consent still re-checks, because
#     verification can be revoked between the offer and the answer, and
#     a revocation leaves the offer where it is (owner ruling, BE-59).
#
# THE STATE OF AN OFFER IS NOT STORED. A row is the offer; whether it is
# awaiting the candidate's verification or their answer is the live
# verification of the candidate, computed where it is shown
# (_master_offer_state_expr). Verification and revocation therefore move
# every offer of the person without a write in this module.
# ===========================================================================


_MASTER_OFFERED_TYPE = "school.master_offered"


def _master_offer_state_expr(
    school_id_col: ColumnElement | UUID,
    user_id_col: ColumnElement | UUID,
) -> ColumnElement:
    """SQL CASE: the state of this person's offer in this school, or NULL.

    NULL when there is no offer; otherwise awaiting_answer when the
    candidate is a verified master right now, awaiting_verification when
    not -- through _verified_profile_exists, so the JSONB path to the
    status is still written once. One bounded EXISTS per statement, as
    with is_visible.
    """
    has_offer = (
        select(SchoolMasterOffer.id)
        .where(
            SchoolMasterOffer.school_id == school_id_col,
            SchoolMasterOffer.to_user_id == user_id_col,
        )
        .exists()
    )
    return case(
        (~has_offer, null()),
        (
            _verified_profile_exists(user_id_col),
            SchoolMasterOfferState.AWAITING_ANSWER.value,
        ),
        else_=SchoolMasterOfferState.AWAITING_VERIFICATION.value,
    )


async def _master_offer_row(
    school_id: UUID, user_id: UUID, session: AsyncSession,
) -> SchoolMasterOffer | None:
    """The pending appointment for (school, user), or None."""
    return (
        await session.execute(
            select(SchoolMasterOffer).where(
                SchoolMasterOffer.school_id == school_id,
                SchoolMasterOffer.to_user_id == user_id,
            )
        )
    ).scalar_one_or_none()


async def offer_school_master(
    curator_user_id: UUID,
    school_id: UUID,
    to_user_id: UUID,
    session: AsyncSession,
    *,
    actor: User,
) -> None:
    """Offer a member of this school the role of its master.

    THE CANDIDATE MUST BE A MEMBER OF THIS SCHOOL; BEING A VERIFIED MASTER
    OF THE PLATFORM DECIDES WHAT HAPPENS NEXT, NOT WHETHER (BE-59). The two
    are separate facts and neither implies the other -- a verified master
    who never joined is a stranger to this school, and a student who is not
    a master yet is somebody the curator may still want to teach in it.
    So the offer is kept either way, and the candidate hears one of two
    things:

      * verified -> school.master_offered, "become a master of this
        school? yes / no" -- the offer is awaiting their answer;
      * not verified -> school.master_verification_required, a
        prompt to get verified as a master through the application -- the
        offer is awaiting their verification. One text for every status
        that is not "verified" (no application, pending, rejected,
        withdrawn, suspended): each of them can reach verification from
        where it stands, and the prompt says "apply, or wait for the
        decision on the one you made" (owner ruling, BE-59 gate).

    The second branch is carried forward by the admin, not by this school:
    verifying the person announces every offer waiting for them
    (announce_pending_master_offers), rejecting their application closes
    every one and tells each curator (close_pending_master_offers).
    can_create_schools is NOT consulted: that right is about founding
    schools, not about teaching in someone else's.

    A NON-CURATOR GETS 404, not 403, and so does a request naming a
    stranger: "no such school", "not your school", "school is dark" and
    "that person is not in it" are one answer (P-08). The one refusal that
    DOES speak -- already a master -- is only reached by the curator of the
    school, who already knows that fact about their own roster.

    REPEATING THE OFFER TO THE SAME PERSON IS A NO-OP, not a 409. The
    constraint is (group_id, to_user_id), so several appointments may be
    outstanding at once; pressing the button twice on one person is the
    curator re-sending, not a conflict to report. This is the one place
    this differs from transfer, which is UNIQUE (group_id) and answers 409.

    Raises:
        NotFoundError: not this curator's school, or the candidate is not
            a member of it.
        ConflictError already_master: the candidate is already a master
            here -- there is nothing to appoint.
    """
    school = await _get_school_or_404(curator_user_id, school_id, session)

    member = await _membership_row(school.id, to_user_id, session)
    if member is None:
        raise NotFoundError(
            "School not found",
        )
    if member.kind == SchoolMemberKind.MASTER.value:
        raise ConflictError(
            "This member is already a master of the school",
            code="already_master",
        )
    # BE-95: THE CANDIDATE'S MEMBER ROW IS LOCKED BEFORE THE OFFER IS
    # WRITTEN -- the first lock of the module's order (header). The reads
    # above answered from the row as it was; between them and the INSERT a
    # remove or a leave could delete the membership, find no offer yet to
    # take with it, and commit -- leaving an appointment addressed to a
    # non-member, which springs back to life if they ever re-join (GT-27
    # deletes it at the source precisely so that cannot happen). Measured.
    # Holding the row makes the departure wait for this offer and then take
    # it, and makes this offer wait for a departure and then find nothing.
    # The same lock closes the other half: an accept that has just made them
    # a master leaves kind='master', the predicate fails, and the curator
    # gets the honest 409 instead of a second appointment of a master.
    if not await _lock_member(
        school.id, to_user_id, session, kind=SchoolMemberKind.STUDENT.value,
    ):
        if await _membership_row(school.id, to_user_id, session) is None:
            raise NotFoundError("School not found")
        raise ConflictError(
            "This member is already a master of the school",
            code="already_master",
        )

    # BE-357: THE CANDIDATE'S USERS ROW, before the profile (header, THE
    # MASTER PROFILE): the offer's INSERT below references him, and the
    # writers that create a profile wait for this row.
    await lock_people(user_ids={to_user_id}, session=session)
    # BE-59: THE CANDIDATE'S MASTER PROFILE, FOR SHARE, AND ONLY THEN THEIR
    # VERIFICATION -- the second position of the module's order (header).
    # Read before this lock, the status could be the one a verification was
    # replacing at that moment, and the verification would then announce
    # an offer set that did not include this one yet.
    await _lock_master_profile(to_user_id, session)
    verified = await _has_master_capability(to_user_id, session)

    if await _master_offer_row(school.id, to_user_id, session) is not None:
        # Already offered. Nothing to write and nothing to send: a second
        # notification about the same pending offer is noise, and a second
        # journal line would say the curator acted twice when they decided
        # once.
        return

    # BE-95: OWNERSHIP RE-CHECKED UNDER THE SCHOOL LOCK, before the INSERT
    # (header): the school can change hands between _get_school_or_404 above
    # and here, and the INSERT's own FK lock on the school must not come
    # first and be upgraded by this one.
    if not await _lock_school_as_owner(curator_user_id, school.id, session):
        raise NotFoundError("School not found")

    offer = SchoolMasterOffer(school_id=school.id, to_user_id=to_user_id)
    try:
        async with session.begin_nested():
            session.add(offer)
            await session.flush()
    except IntegrityError:
        # Lost a race with the curator's own double tap. The winner's row is
        # the offer; this request has nothing to add.
        #
        # BE-95: THE OTHER IntegrityError -- the FK, a school deleted under
        # the request -- used to land here too and answer 204 "offered"
        # about a school that was gone. It cannot any more, and that is why
        # there is no branch for it: this function holds the candidate's
        # member row (above), and delete_school deletes members
        # before the school, so a delete waits for this transaction instead
        # of committing in the middle of it.
        return

    target_name = await _frozen_name(to_user_id, session)
    journal = _record_school_event(
        school.id,
        actor,
        SchoolEventKind.MASTER_OFFERED,
        session,
        data=_target_data(to_user_id, target_name),
    )
    actor_name = display_name(actor.first_name, actor.last_name)
    if verified:
        await _notify_school_event(
            session,
            journal_event_id=journal.id,
            type=_MASTER_OFFERED_TYPE,
            recipient_id=to_user_id,
            school_id=school.id,
            school_name=school.name,
            actor_name=actor_name,
            # Links (3 October): its OWN verb. The Telegram button carries no
            # notification type, so the shared open_school could only
            # ever open the school page -- this one opens the offer screen.
            action=_OPEN_MASTER_OFFER,
        )
        return
    await _notify_school(
        session,
        idempotency_key=f"school-event:{journal.id}",
        type="school.master_verification_required",
        recipient_id=to_user_id,
        school_id=school.id,
        variables={"school_name": school.name, "actor_name": actor_name},
        action=_OPEN_MASTER_APPLICATION,
    )


async def accept_school_master_offer(
    school_id: UUID,
    user_id: UUID,
    session: AsyncSession,
    *,
    actor: User,
) -> None:
    """Consent to becoming a master of this school.

    THE INVARIANT "NOTHING IS WRITTEN INTO A DARK SCHOOL" HOLDS HERE NOT
    BECAUSE THE GATE IS EVERYWHERE, BUT BECAUSE THIS PATH GOES THROUGH
    _relation_or_404, WHICH CARRIES IT. The curator-side write helpers do
    not: _get_school_or_404 filters on id and owner only. Move consent onto a
    curator-side path and the invariant disappears silently -- the code will
    keep working and will start writing into schools that are dark.

    A dark school therefore refuses with the same 404 as everything else
    about it, AND THE OFFER IS NOT DELETED. The condition is temporary: the
    curator's verification can come back, and with it the ability to accept
    something that was genuinely offered. Deleting it would punish the
    appointee for somebody else's status.

    THE CAPABILITY CHECK RUNS AGAIN HERE, and for the same shape of reason:
    an appointee whose verification lapsed between the offer and this call
    is refused, the offer survives, and re-verifying restores the ability to
    accept. Checking only at the offer would let the gate be walked around
    by waiting a week.

    member_promoted IS WRITTEN HERE, by the fact of consent. Until GT-27 it
    was written by the join path, when a master link upgraded a student.

    Raises:
        NotFoundError: no offer for you in this school, or the school is
            not visible to you (dark, deleted, or never yours).
        ForbiddenError master_required: your master verification is not
            current.
    """
    school, _relation = await _relation_or_404(school_id, user_id, session)

    # BE-97: THE APPOINTEE'S MEMBER ROW IS LOCKED FIRST, the offer claimed
    # second -- the module's order (header). Until BE-95 the claim came
    # first and the membership write last, while remove and leave take the
    # member row first and the offer second. A removal landing between the
    # two held the member row and waited for the offer; this function then
    # asked for the member row -- a deadlock, a 500 to one of the two,
    # measured in both start orders. BE-81's race tests could not see it:
    # their competitor ran to completion inside a pause of this function,
    # so the two transactions never waited at the same time.
    #
    # The competitors BE-81 named, and what decides each now -- a statement,
    # never a read:
    #   remove_school_member, leave_school -- they take the
    #     member row first too, so one of the two waits for the other at the
    #     very first lock. Committed before this: no row, 404 here.
    #   decline_school_master_offer -- touches only the offer, so it
    #     is the CLAIM below that meets it, as in BE-81: the refusal and the
    #     promotion cannot both commit.
    if not await _lock_member(school.id, user_id, session):
        raise NotFoundError("Offer not found", code="master_offer_not_found")

    # BE-81: THE OFFER IS CLAIMED, NOT READ -- DELETE ... RETURNING is "took
    # it and confirmed it was mine to take" in one statement, the idiom of
    # decline_school_master_offer one screen below.
    #
    # THE DOCSTRING'S PROMISE THAT A REFUSED OFFER SURVIVES DEPENDS ON THE
    # TRANSACTION, NOT ON THIS ORDER: the offer is deleted before the
    # capability check and survives a 403 only because get_db_session rolls
    # the request back on an exception (P-01). This function does not hold
    # that invariant by itself; test_school_master_offer_race.py pins it.
    #
    # A dark school is refused earlier still, by _relation_or_404, before
    # either statement runs at all.
    claimed = (
        await session.execute(
            delete(SchoolMasterOffer)
            .where(
                SchoolMasterOffer.school_id == school.id,
                SchoolMasterOffer.to_user_id == user_id,
            )
            .returning(SchoolMasterOffer.id)
        )
    ).first()
    if claimed is None:
        raise NotFoundError("Offer not found", code="master_offer_not_found")

    if not await _has_master_capability(user_id, session):
        raise ForbiddenError(
            "Only a verified master can accept",
            code="master_required",
        )

    # NO "removed while the offer was pending" BRANCH: the member row is
    # held from the first statement, so it cannot vanish under this write.
    await session.execute(
        update(SchoolMember)
        .where(
            SchoolMember.school_id == school.id,
            SchoolMember.user_id == user_id,
        )
        .values(kind=SchoolMemberKind.MASTER.value)
        .execution_options(synchronize_session=False)
    )

    journal = _record_school_event(
        school.id,
        actor,
        SchoolEventKind.MEMBER_PROMOTED,
        session,
    )
    await _notify_school_event(
        session,
        journal_event_id=journal.id,
        type="school.master_offer_accepted",
        recipient_id=school.curator_user_id,
        school_id=school.id,
        school_name=school.name,
        actor_name=display_name(actor.first_name, actor.last_name),
    )


async def decline_school_master_offer(
    school_id: UUID,
    user_id: UUID,
    session: AsyncSession,
    *,
    actor: User,
) -> None:
    """Refuse the appointment. Idempotent, and silent about offers not yours.

    204 WHERE ACCEPT ANSWERS 404, the same asymmetry transfer already uses:
    accept changes the roster and so must not tell "no offer" apart from
    "not your offer"; declining something never offered leaves the world in
    the state you asked for, so success is honest and reveals nothing.

    Not gated on the school being active, for the same reason leaving is
    not: an answer the appointee is entitled to give must not depend on
    somebody else's verification status. Note the asymmetry with accept --
    that one IS gated, because it WRITES into the school.
    """
    declined = (
        await session.execute(
            delete(SchoolMasterOffer)
            .where(
                SchoolMasterOffer.school_id == school_id,
                SchoolMasterOffer.to_user_id == user_id,
            )
            .returning(SchoolMasterOffer.school_id)
        )
    ).first()
    if declined is None:
        return

    row = (
        await session.execute(
            select(School.curator_user_id, School.name).where(
                School.id == school_id
            )
        )
    ).first()
    if row is None:
        # The school vanished under us; the FK would have taken the offer
        # with it and there is no journal left to write into.
        return
    curator_id, school_name = row

    journal = _record_school_event(
        school_id,
        actor,
        SchoolEventKind.MASTER_OFFER_DECLINED,
        session,
        data=_target_data(curator_id, await _frozen_name(curator_id, session)),
    )
    await _notify_school_event(
        session,
        journal_event_id=journal.id,
        type="school.master_offer_declined",
        recipient_id=curator_id,
        school_id=school_id,
        school_name=school_name,
        actor_name=display_name(actor.first_name, actor.last_name),
    )


async def cancel_school_master_offer(
    curator_user_id: UUID,
    school_id: UUID,
    to_user_id: UUID,
    session: AsyncSession,
    *,
    actor: User,
) -> None:
    """Withdraw an appointment. Idempotent: no such offer -> still 204.

    THE ONLY END OF AN OFFER NOBODY ANSWERED (BE-59). An offer has no
    expiry -- owner: it waits until the curator takes it back -- and this
    is the taking back, in either state, awaiting verification or awaiting
    an answer. Shaped on cancel_school_transfer: the DELETE is both
    the check and the take, and cancelling nothing writes nothing.

    THE CANDIDATE IS NOT NOTIFIED, by decision: an appointment withdrawn is
    the absence of a role nobody had yet, and the accept they might still
    press answers the honest 404 master_offer_not_found. The journal does
    record it, with the person as its target: the curator changed their
    mind, which is an act in the school.

    A stranger to the school gets the same 404 as everywhere else (P-08);
    a request naming somebody with no offer here -- never offered, already
    answered, left -- is the idempotent 204, which says nothing about them
    that the curator's own roster does not.
    """
    school = await _get_school_or_404(curator_user_id, school_id, session)
    cancelled = (
        await session.execute(
            delete(SchoolMasterOffer)
            .where(
                SchoolMasterOffer.school_id == school.id,
                SchoolMasterOffer.to_user_id == to_user_id,
            )
            .returning(SchoolMasterOffer.to_user_id)
        )
    ).first()
    if cancelled is None:
        return
    # OWNERSHIP RE-CHECKED AFTER THE TAKE, last in the module's order
    # (header) -- as in cancel_school_transfer: if the school changed
    # hands since _get_school_or_404, this would have withdrawn the NEW
    # owner's appointment. The rollback (P-01) puts it back.
    if not await _lock_school_as_owner(curator_user_id, school.id, session):
        raise NotFoundError("School not found")
    _record_school_event(
        school.id,
        actor,
        SchoolEventKind.MASTER_OFFER_CANCELLED,
        session,
        data=_target_data(
            cancelled.to_user_id,
            await _frozen_name(cancelled.to_user_id, session),
        ),
    )


async def _offer_schools(
    school_ids: list[UUID], session: AsyncSession,
) -> dict[UUID, tuple[UUID, str, str]]:
    """{group_id: (curator_user_id, school name, curator's name)} -- now.

    The CURRENT curator, read at the moment of the admin's decision, not
    the one who made the offer: the offer does not record its author, and
    a school handed over since belongs, with its pending appointments, to
    whoever holds it now. They are who the candidate will be teaching
    under, and who the outcome is news to.
    """
    rows = (
        await session.execute(
            select(
                School.id,
                School.curator_user_id,
                School.name,
                User.first_name,
                User.last_name,
            )
            .join(User, User.id == School.curator_user_id)
            .where(School.id.in_(school_ids))
        )
    ).all()
    return {
        gid: (curator_id, name, display_name(first, last))
        for gid, curator_id, name, first, last in rows
    }


async def announce_pending_master_offers(
    user_id: UUID, session: AsyncSession,
) -> int:
    """This person just became a verified master: ask every waiting school.

    CALLED BY EVERY PATH THAT GRANTS MASTER CAPABILITY, and only on the
    transition -- verify_master (pending -> verified), make_master when
    the profile was not verified before, and apply_for_master's
    self-provision (no profile -> verified). seed does
    not call it: a seeded database has no pending appointments. Each offer
    of the person gets school.master_offered, "become a master of
    this school? yes / no", named after the school's CURRENT curator
    (_offer_schools). Returns how many were announced.

    NOT INSIDE sync_membership_delta, though every caller makes that call
    a line away: core/events would then import the school module, and the
    contact book would start deciding who gets asked to teach.

    THE OFFERS ARE LOCKED, NOT READ -- a no-op UPDATE ... RETURNING, the
    module's idiom, in the "master offer" position of the order (header),
    after the profile row the caller already holds. A decline or a
    withdrawal landing at the same instant either commits first (the row
    is gone, nothing is announced) or waits for this transaction (and
    removes an offer that was, honestly, announced). The callers hold the
    profile by a FOR UPDATE or by their own UPDATE of it; for the latter
    that UPDATE is flushed by the autoflush in front of this statement, so
    the profile is still taken before the offers.

    THE IDEMPOTENCY KEY CARRIES A transition_id MINTED HERE, one uuid4 per
    call, shared by every offer of the call. NOT verified_at: the key has to
    name the TRANSITION, and a uuid4 per call does that by construction,
    while a data stamp does it only for as long as every caller keeps
    writing a fresh one. (Until BE-104 delivery 2 and BE-106, make_master
    and set_role re-verified with setdefault and kept an EARLIER block --
    a key built from the stamp would then repeat across two verifications,
    and comms would silently drop the second prompt, the case the key
    exists to tell apart.) A uuid4 per call is a new
    key exactly per transition, and it does not send twice: a request
    that rolls back takes its outbox rows with it (same transaction), and
    a request repeated after a commit meets the profile already verified
    -- 409 on every caller, before this is reached.
    """
    taken = (
        await session.execute(
            update(SchoolMasterOffer)
            .where(SchoolMasterOffer.to_user_id == user_id)
            .values(offered_at=SchoolMasterOffer.offered_at)
            .returning(
                SchoolMasterOffer.id,
                SchoolMasterOffer.school_id,
                SchoolMasterOffer.offered_at,
            )
            .execution_options(synchronize_session=False)
        )
    ).all()
    if not taken:
        return 0

    schools = await _offer_schools([row.school_id for row in taken], session)
    transition_id = uuid4()
    for offer_id, school_id, _offered_at in sorted(
        taken, key=lambda row: (row.offered_at, row.id),
    ):
        _curator_id, school_name, curator_name = schools[school_id]
        await _notify_school(
            session,
            idempotency_key=(
                f"school-master-offer-ready:{offer_id}:{transition_id}"
            ),
            type=_MASTER_OFFERED_TYPE,
            recipient_id=user_id,
            school_id=school_id,
            variables={"school_name": school_name, "actor_name": curator_name},
            action=_OPEN_MASTER_OFFER,  # Links: the offer screen, not the school
        )
    return len(taken)


async def close_pending_master_offers(
    user_id: UUID, session: AsyncSession,
) -> int:
    """This person's master application was rejected: close their offers.

    CALLED BY reject_master, after it has written the rejection, while it
    holds the profile FOR UPDATE -- the "master profile" position, so the
    DELETE below is the "master offer" one (header). Every offer waiting
    for this person's verification is deleted, and each school's CURRENT
    curator (_offer_schools) is told the appointment is closed and why.
    Returns how many.

    ONLY OFFERS AWAITING VERIFICATION CAN BE HERE. reject_master acts on a
    pending profile only, so the person is not verified, and an offer of
    theirs is by definition waiting for that -- there is no
    awaiting_answer offer for this to close by mistake.

    THE PERSON MAY APPLY AGAIN (apply_for_master accepts a rejected
    profile), and that does not revive anything: the flow the owner
    described closes here, and a new appointment is the curator's new
    decision. NO JOURNAL ROW, for the reason the event vocabulary gives
    (models.py, MASTER_OFFER_CANCELLED): the decision is an admin's, about a
    person. The key is the offer itself -- one offer is closed once.
    """
    closed = (
        await session.execute(
            delete(SchoolMasterOffer)
            .where(SchoolMasterOffer.to_user_id == user_id)
            .returning(
                SchoolMasterOffer.id,
                SchoolMasterOffer.school_id,
                SchoolMasterOffer.offered_at,
            )
        )
    ).all()
    if not closed:
        return 0

    schools = await _offer_schools([row.school_id for row in closed], session)
    candidate_name = await _frozen_name(user_id, session)
    for offer_id, school_id, _offered_at in sorted(
        closed, key=lambda row: (row.offered_at, row.id),
    ):
        curator_id, school_name, _curator_name = schools[school_id]
        await _notify_school(
            session,
            idempotency_key=f"school-master-offer-closed:{offer_id}",
            type="school.master_offer_closed",
            recipient_id=curator_id,
            school_id=school_id,
            variables={
                "school_name": school_name,
                "target_name": candidate_name,
            },
        )
    return len(closed)


# ===========================================================================
# BE-30 -- the school learns about a new practice
# ===========================================================================


async def announce_published_practice(
    practice: Practice,
    actor: User,
    session: AsyncSession,
) -> tuple[int, int]:
    """Journal + notify the school this practice belongs to, on publication.

    BE-74: THE TRIGGER IS OWNERSHIP, NOT AUDIENCE. A practice created in a
    school is announced to it whether it is for the school's students or
    for everyone -- a public practice of a school is shown on its page,
    and its people hear about it like about any other. A practice without
    a school announces nothing. ONE school, never several: a practice
    belongs to exactly one (owner ruling, 2026-10-01).

    THE PAIR IS COUNTED BY SCHOOL, NOT BY PERSON: a school with no members
    gets its journal line and nobody gets a notification. Either half
    happens or neither does, and a rollback of the publication takes both
    -- everything here rides the caller's transaction, the journal
    synchronously and the notifications through the outbox.

    ONE ANNOUNCEMENT PER PUBLICATION, NOT PER OCCURRENCE. The caller hooks
    the draft -> scheduled branch, which a series ROOT passes once and its
    generated children never pass at all (they are born scheduled inside
    generate_series_occurrences). GT-30's master reminder deliberately
    hooks both, because forty sessions are forty things to be reminded of;
    this is one decision to open a course, and hooking both here would
    turn two hundred members and forty occurrences into eight thousand
    messages from one button.

    THE SCHOOL IS FILTERED BY master_broadcasts_to_school_clause -- the same
    predicate the audience and the school page use. A master who left the
    school since the draft was written keeps the practice's owner (it never
    changes), but the school can no longer see his practices, so announcing
    one would be an arrival nobody can open.

    NO "SCHOOL VANISHED" BRANCH, and none is missing. The caller,
    update_practice, holds the practice row FOR UPDATE, and
    delete_school clears its practices' owner BEFORE it deletes the
    school (header: practice before school). A deletion that started first
    has already cleared this row's owner (and turned it public, BE-74
    migration trigger); update_practice reads that after waiting on it --
    the row is that session's first load of the practice, so it is read
    fresh, not from an identity map -- and does not call this function at
    all, because it calls only for a practice that has a school. One that
    starts later waits on this row. Either way the school
    read below still exists when its journal row is inserted -- the BE-95
    savepoint that used to catch a deleted school here guarded a state the
    lock order now excludes. The one other way a school goes, the CASCADE
    from its curator's users row, takes the school before the practice and
    meets this function as a lock wait, not as a missing row -- a savepoint
    would not catch it either (BE-74 report, observations).

    NO ACTIVITY CHECK ON THE SCHOOL, and none is missing: a school whose
    curator lost verification goes dark for reads, but publishing into one
    still succeeds, and verification coming back makes both the school and
    the practice visible again. The notification is early, not wrong. A
    member of a dark school can receive it and find a 404 behind it today
    -- named, not fixed here.

    THE AUDIENCE IS EVERY MEMBERSHIP ROW plus the curator, minus the
    person who pressed the button. Membership, NOT the roster: a suspended
    master is hidden from the roster (I-4) but still sees the school's
    practices (_viewer_in_school_clause says so in as many words),
    so hiding this from him would contradict the screen he can open. The
    curator holds no membership row at all (I-2) and is added explicitly.

    Args:
        practice: The freshly published practice.
        actor: The master who published it -- excluded from the fan-out.
        session: The caller's write session; no commit here (P-01).

    Returns:
        (schools_announced, people_notified) -- schools_announced is 0 or
        1. Returned rather than logged alone so the caller and the tests can
        assert the counts that the pair invariant is stated in.
    """
    # BE-43: schools off means there is nobody to tell. Without this the
    # fan-out ran on a path no router guards: a journal line in the school
    # and a notification to every member, about a practice the school page
    # and the audience predicate then hide from all of them.
    if not settings.option_schools:
        return (0, 0)

    school = (
        await session.execute(
            select(School).where(
                School.id == practice.school_id,
                master_broadcasts_to_school_clause(actor.id),
            )
        )
    ).scalar_one_or_none()
    if school is None:
        return (0, 0)

    _record_school_event(
        school.id,
        actor,
        SchoolEventKind.PRACTICE_PUBLISHED,
        session,
        data={
            "practice_id": str(practice.id),
            "practice_title": practice.title,
        },
    )

    member_ids = set(
        (
            await session.execute(
                select(SchoolMember.user_id).where(
                    SchoolMember.school_id == school.id,
                )
            )
        ).scalars().all()
    )
    # BE-368: a «Личная» exists for none of the members -- the curator
    # alone hears of it (he manages it); the journal line stays, as for any
    # practice of the school.
    if practice.practice_type == PracticeType.ONE_ON_ONE.value:
        member_ids = set()
    recipients = member_ids | {school.curator_user_id}
    recipients.discard(actor.id)

    actor_name = display_name(actor.first_name, actor.last_name)
    for recipient_id in sorted(recipients, key=str):
        await emit_notification(
            session,
            idempotency_key=f"school-practice-published:{practice.id}:{recipient_id}",
            type="school.practice_published",
            target_type="user",
            target_value=str(recipient_id),
            # BE-171: revoked, if undelivered, when the practice is cancelled.
            correlation=practice_correlation(str(practice.id)),
            action_data={
                # open_practice, not open_school: the message is
                # about a practice, and a link to the school page would
                # leave the person hunting for it. Same choice, same
                # reason, as practice.cancelled_by_curator (BE-21).
                "action": "open_practice",
                "params": {"practice_id": str(practice.id)},
                "practice_title": practice.title,
                "school_name": school.name,
                "actor_name": actor_name,
            },
        )

    return (1, len(recipients))
