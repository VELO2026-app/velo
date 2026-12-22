# =============================================================================
# VELO Backend -- Schools Models (P1, tz-curator-groups.md 3.1)
# =============================================================================
#
# Four tables land in ONE migration, but only the first two have a writer in
# this delivery. That is deliberate and not a "dead branch": the writers of
# school_invite (GT-3) and school_transfer (GT-4) are named and
# scheduled, and one migration per line is cheaper than three.
#
# The curator is NOT a school_member row (I-2): their relation is
# DERIVED from school.curator_user_id. Storing it twice would mean two
# places to keep in step, and the first divergence would be silent -- the same
# reasoning that keeps «Ученики»/«Удалённые» out of master_group.
#
# A pending transfer is a ROW, not a pair of nullable columns on the school
# (3.1): "no offer" is "no row", cancelling is a DELETE, and there is no
# half-NULL state anyone has to interpret.
# =============================================================================

import enum
from datetime import date, datetime
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    ColumnElement,
    Date,
    DateTime,
    ForeignKey,
    Identity,
    Index,
    Integer,
    String,
    Text,
    func,
)
from sqlalchemy import false as sa_false
from sqlalchemy import text as sa_text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.dialects.postgresql import UUID as PGUUID
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base
from app.core.mixins import TimestampMixin, UUIDMixin


class SessionLimitPeriod(enum.StrEnum):
    """The calendar period of a company's session limit (BE-317): days of
    the instance's time zone, the owner's 10.12 -- a calendar month;
    January-June and July-December; a year from January 1."""

    MONTH = "month"
    HALF_YEAR = "half_year"
    YEAR = "year"


class SchoolMemberKind(enum.StrEnum):
    """What kind of relation one membership row describes.

    Types school_member.kind and nothing else. Until GT-27 this enum
    also served school_invite.kind -- one enum for two columns, since
    the value sets were identical and a second spelling would have been a
    copy. That column is gone with the second invite link: everyone joins as
    a student and a curator appoints masters by offer.

    Stored as String(10), never a PG ENUM -- same choice as
    Practice.audience_kind (practices/models.py): a PG ENUM needs a migration
    to gain a value, a varchar does not.
    """

    MASTER = "master"
    STUDENT = "student"


class SchoolMasterOfferState(enum.StrEnum):
    """Where a pending school-master offer stands, as its curator sees it.

    NOT A COLUMN (BE-59). SchoolMasterOffer stays "a row is the
    offer", and this is computed from the candidate's live verification
    (schools/service.py::_master_offer_state_expr): a verification
    or a revocation moves every offer of the person without a write here,
    and a stored copy would be one more thing to keep in step with
    master_profiles. "No offer" is the absence of a value, not a third
    member -- there is nothing pending to describe.
    """

    AWAITING_VERIFICATION = "awaiting_verification"
    AWAITING_ANSWER = "awaiting_answer"


# The longest note of an admin about a person of a company (BE-392).
MEMBER_NOTE_LENGTH = 500


class School(UUIDMixin, TimestampMixin, Base):
    """A school/community owned by one Master-Curator.

    UNIQUE (curator_user_id, name) -- names are unique WITHIN one curator,
    not globally (I-7): two different curators may both run a school called
    «Школа дыхания» and neither blocks the other. Enforced at the DB level,
    pre-checked in the service for a clean 409 and backstopped by catching
    the IntegrityError -- same three-part discipline as create_group()
    in masters/groups_service.py.

    description is Text, not String(N): the 500-char cap lives at the schema
    layer (SchoolDescriptionStr), same split as MasterGroup.description
    and Practice.description.

    avatar_url (GT-17) BREAKS THAT SPLIT ON PURPOSE -- String(500), not
    Text with a schema cap. The cap is in the column because the column is
    what the value has to fit: a URL is normalised on the way in (punycode
    host, percent-encoded path), and the normalised form can be several
    times longer than what was typed. The schema therefore has to check the
    length of the STORED string against this exact number, so the number
    has to be here, once, rather than implied by a Text column with no
    limit at all. See SchoolAvatarUrl in schemas.py.

    Mirrors User.avatar_url (users/models.py:86) in every other respect:
    String(500), nullable, an EXTERNAL url, no index. Not indexed because
    nothing queries by it and never will -- it is a value to render, not to
    find rows by.

    NO FALLBACK LIVES HERE OR ANYWHERE ON THE BACKEND. The frontend's
    VAvatar.vue already falls back to initials on @error and resets that
    flag when `url` changes; its own comment records why (t.me was pulled
    at the registry level and every Telegram userpic died with it, so a url
    can be valid in the database and dead on the network). Do not add a
    reachability check here: fetching an arbitrary user-supplied URL from
    the backend is an SSRF surface opened for a problem the client already
    solved.
    """

    __tablename__ = "school"
    # The uniqueness of the name is uq_school_curator_name_key, an
    # EXPRESSION index declared right after this class (it needs the
    # column objects): see school_name_key.
    __table_args__ = (
        CheckConstraint(
            "share_percent BETWEEN 0 AND 100", name="ck_school_share_percent",
        ),
        # BE-317: the session limit and its period (SessionLimitPeriod).
        CheckConstraint(
            "(session_limit IS NULL) = (session_limit_period IS NULL)",
            name="ck_school_session_limit_with_period",
        ),
        CheckConstraint(
            "session_limit >= 0", name="ck_school_session_limit_non_negative",
        ),
        CheckConstraint(
            "session_limit_period IN ('month', 'half_year', 'year')",
            name="ck_school_session_limit_period",
        ),
        CheckConstraint(
            "is_closed OR (session_limit IS NULL AND session_limit_period IS NULL)",
            name="ck_school_session_limit_closed",
        ),
    )

    curator_user_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
        # Declared here so the model names the index the database has
        # (BE-90 step 2); it was created by a migration and left out.
        index=True,
    )
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    description: Mapped[str | None] = mapped_column(Text, default=None)
    avatar_url: Mapped[str | None] = mapped_column(String(500), default=None)

    # BE-247: a CLOSED school isolates its students -- a person who is a
    # student (kind='student') of a closed, active school sees and books the
    # practices of his closed school(s) only (practices/audience_service.py,
    # _closed_school_clause). Set by an admin (PATCH /admin/schools/{id}).
    # False is the school as it always was: an open school changes nothing.
    is_closed: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=sa_false(),
    )

    # BE-302: the school's share of every paid practice of the school, whole
    # percent of what the participant paid. Set by an admin (PUT
    # /admin/schools/{id}/share), never by the curator. The school's share
    # and the platform's (instance settings, BE-360) are at most 100 together
    # when the admin sets it; the purchase takes both, and the curator of
    # that moment as the receiver, into itself (payments/purchase.py). 0 is
    # a school that takes nothing.
    share_percent: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default="0",
    )

    # BE-317: the consultations the company pays per employee and calendar
    # period (company_limits/service.py): N sessions a month, a half-year
    # (January-June, July-December) or a year. Both NULL -- no limit, the
    # company pays every consultation; a limit of 0 is a value -- it pays
    # none, only its events. Set by an admin (PUT
    # /admin/schools/{id}/session-limit); held by a CLOSED school only:
    # opening one clears it (admin/schools/service.py set_school_closed,
    # owner 10.12), and ck_school_session_limit_closed makes a forgotten
    # clearing an error of the database rather than a silent limit.
    session_limit: Mapped[int | None] = mapped_column(
        Integer, nullable=True, default=None,
    )
    session_limit_period: Mapped[str | None] = mapped_column(
        String(10), nullable=True, default=None,
    )

    # BE-365: the requisites a company is written down with -- the address
    # of its contact person, the number and the day of its contract. Set by
    # an admin, all three at once (PUT /admin/schools/{id}/requisites,
    # admin/schools/service.py set_school_requisites, where their rules
    # live: the address by the account's rule, check_address; empty ->
    # NULL), never by the curator. NULL -- not written down. Any school may
    # hold them, and opening a company keeps them: a contract does not end
    # because the school was opened (BE-398 gate, ruling B9); the console
    # shows them for a company only.
    # The address's column is the account's (users.email, String(254) --
    # check_address's ADDRESS_MAX_CHARS): what the rule accepts fits.
    contact_email: Mapped[str | None] = mapped_column(
        String(254), nullable=True, default=None,
    )
    contract_number: Mapped[str | None] = mapped_column(
        String(100), nullable=True, default=None,
    )
    contract_date: Mapped[date | None] = mapped_column(
        Date, nullable=True, default=None,
    )

    def __repr__(self) -> str:
        return (
            f"<School id={self.id} "
            f"curator_user_id={self.curator_user_id} name={self.name!r}>"
        )


# ---------------------------------------------------------------------------
# The school name's identity (BE-48 / BE-49, owner decisions 2026-10-03)
# ---------------------------------------------------------------------------
#
# Two names of ONE curator are the same school name when they match ignoring
# case and with whitespace collapsed: «Школа Йоги», «школа йоги» and
# «Школа  Йоги» are one name. The name is STORED as typed (after the schema's
# strip); only the comparison is normalised.
#
# THE RULE LIVES IN SQL ONLY, in this one builder. Python does not normalise:
# measured on the stand's locale (en_US.utf8), Python and Postgres disagree on
# what whitespace is (Python's \s takes U+00A0, Postgres's does not) and on
# lower('İ'), so a Python copy of the rule would be a second, different rule.
# The unique index below and the three pre-checks in service.py (create,
# rename, accepting a transfer) call this builder; the migration that created
# the index carries its literal as DDL history, and
# tests/test_school_name_rule.py holds the two to the same answers.
#
#   whitespace: Postgres's \s (space, tab, newlines, U+2003, U+3000 ...)
#               PLUS U+00A0 explicitly -- a no-break space pasted from a
#               phone must not make a different name;
#   case:       Postgres lower() under the cluster locale (Cyrillic and Ё
#               fold; locale guarded by test_custom_activity_names);
#   ё / е:      different letters (no owner decision says otherwise).
_NAME_WHITESPACE_RUN = "[\\s\u00a0]+"


def school_name_key(value: ColumnElement[str] | str) -> ColumnElement[str]:
    """SQL expression: the comparison key of a school name.

    lower(btrim(regexp_replace(value, '[\\s<U+00A0>]+', ' ', 'g'))) -- every
    run of whitespace becomes one space, the edges are trimmed, the case is
    folded. Accepts the column or a plain string (bound as a parameter), so a
    pre-check compares key(column) with key(new name) and Postgres normalises
    BOTH sides with the same expression.
    """
    return func.lower(
        func.btrim(func.regexp_replace(value, _NAME_WHITESPACE_RUN, " ", "g"))
    )


# One curator, one school per name KEY. Replaces the exact-match
# uq_curator_group_curator_name (BE-48 migration).
Index(
    "uq_school_curator_name_key",
    School.curator_user_id,
    school_name_key(School.name),
    unique=True,
)


class SchoolMember(UUIDMixin, Base):
    """One person's membership in one school.

    UNIQUE (group_id, user_id) -- ONE relation per pair, with `kind` inside
    it (I-2). Not UNIQUE (group_id, user_id, kind): that would permit the
    same person to hold BOTH a master and a student row in one school, and
    every counter, roster and predicate downstream would then have to decide
    which one wins.

    ondelete=CASCADE on both FKs: deleting the school drops its memberships,
    deleting the user drops theirs -- nothing else to reconcile, and the test
    cleanup relies on the user-side cascade rather than a step of its own.
    """

    __tablename__ = "school_member"
    __table_args__ = (
        Index(
            "uq_school_member_school_user",
            "school_id", "user_id",
            unique=True,
        ),
    )

    school_id: Mapped[UUID] = mapped_column(
        ForeignKey("school.id", ondelete="CASCADE"),
        nullable=False,
    )
    user_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
        # Declared here so the model names the index the database has
        # (BE-90 step 2); it was created by a migration and left out.
        index=True,
    )
    kind: Mapped[str] = mapped_column(String(10), nullable=False)
    joined_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
    )

    def __repr__(self) -> str:
        return (
            f"<SchoolMember school_id={self.school_id} "
            f"user_id={self.user_id} kind={self.kind!r}>"
        )


class SchoolBlock(UUIDMixin, Base):
    """A person the curator blocked in this school (BE-79).

    BLOCKING DELETES THE MEMBERSHIP ROW AND WRITES THIS ONE IN ITS PLACE, in
    one transaction; unblocking does the reverse. Every rule that asks "is
    this person in the school" reads school_member, so a blocked
    person is, to all of them at once, somebody who is not in the school --
    the roster, the counters, "my schools", the audience, the departed
    master rule of the school's feedback (BE-75) -- with none of them
    edited. Only the places that must tell "blocked" from "never was here"
    read this table: joining by the link and its preview, access to the
    school's practices, a blocked master editing his school practices, and
    the curator's "Блок" tab.

    kind and joined_at are COPIED from the deleted membership row, so an
    unblock restores the same relation from the same day -- "as it was",
    with no second join and no second verification (owner, 3 October).

    ONE OF THE TWO, NEVER BOTH -- a member row and a block row for the same
    (school, user). The database cannot say that across two tables; the
    writers do. Block and unblock swap the rows inside one transaction, and
    the one path that inserts a member row for a person who may be blocked
    -- joining by the link -- re-reads this table after its INSERT
    (join_school_by_token, K1). No trigger: the rule would then live
    in two places.

    UNIQUE (group_id, user_id), the same pair as the membership's.
    kind carries no CHECK, exactly like school_member.kind (read from
    pg_constraint, not assumed): the two columns hold the same values and
    one must not be stricter than the other.

    ondelete: CASCADE from the school and from the blocked user -- nothing
    to keep once either is gone. SET NULL from the curator who blocked:
    the block outlives the account that made it.
    """

    __tablename__ = "school_block"
    __table_args__ = (
        Index(
            "uq_school_block_school_user",
            "school_id", "user_id",
            unique=True,
        ),
    )

    school_id: Mapped[UUID] = mapped_column(
        ForeignKey("school.id", ondelete="CASCADE"),
        nullable=False,
    )
    user_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    kind: Mapped[str] = mapped_column(String(10), nullable=False)
    joined_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False,
    )
    blocked_by_user_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
    )
    blocked_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
        nullable=False,
    )

    def __repr__(self) -> str:
        return (
            f"<SchoolBlock school_id={self.school_id} "
            f"user_id={self.user_id} kind={self.kind!r}>"
        )


class SchoolMemberNote(Base):
    """What an admin wrote about a person of a company (BE-392): "a relative
    of Ivan Petrov".

    BY THE PAIR (school, person), not a column of the membership: an
    exclusion swaps the member row for a block row and a return swaps it back
    (SchoolBlock), and the note must outlive both. No writer of the
    memberships touches this table.

    THE ADMIN'S ALONE. It is in no answer to the curator, to the masters or
    to the person, and it is never written to the school's journal
    (SchoolEvent), which the curator reads.

    No note is no row: an emptied note is a DELETE. Its one writer is
    admin/schools/service.py set_employee_note.
    """

    __tablename__ = "school_member_note"

    school_id: Mapped[UUID] = mapped_column(
        ForeignKey("school.id", ondelete="CASCADE"), primary_key=True,
    )
    user_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True, index=True,
    )
    note: Mapped[str] = mapped_column(String(MEMBER_NOTE_LENGTH), nullable=False)
    updated_by_user_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True,
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False,
    )


class SchoolInvite(UUIDMixin, Base):
    """A school's ONE reusable join link. Everyone who opens it joins as a
    student.

    UNIQUE (group_id) -- one live link per school, so create-or-return is a
    plain select-then-insert against the constraint.
    UNIQUE (token) -- the join-time lookup key.

    THERE USED TO BE TWO LINKS, one per kind, and the constraint used to be
    UNIQUE (group_id, kind): a master link promoted an existing student to
    kind='master' on join. That path was cancelled by owner ruling (GT-27) --
    a school master is now APPOINTED by the curator and the appointment only
    takes effect once the appointee confirms it (SchoolMasterOffer
    below). Removed rather than left as a second way in: two ways to become a
    school master is exactly the shape "no legacy" forbids. Migration
    gt27a1b2c3d4 dropped the column and the master rows with it.

    Raw token, not a hash: mirrors group_invite's own reasoning -- the link
    only grants "join this school", is revocable by the curator at any time
    (and changed by an admin, for a company: BE-375),
    and must keep resolving for whoever opens it days later.
    """

    __tablename__ = "school_invite"
    __table_args__ = (
        Index("uq_school_invite_school", "school_id", unique=True),
        Index("uq_school_invite_token", "token", unique=True),
    )

    school_id: Mapped[UUID] = mapped_column(
        ForeignKey("school.id", ondelete="CASCADE"),
        nullable=False,
    )
    token: Mapped[str] = mapped_column(String(64), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
    )

    def __repr__(self) -> str:
        return f"<SchoolInvite school_id={self.school_id}>"


class SchoolTransfer(UUIDMixin, Base):
    """A pending offer to hand the school to a master member (GT-4 writes it).

    UNIQUE (group_id) -- at most one pending offer per school (I-10). A second
    offer is a 409 rather than a silent overwrite, and that is enforceable
    here rather than only in code.

    NO WRITER IN THIS DELIVERY -- see SchoolInvite.
    """

    __tablename__ = "school_transfer"
    __table_args__ = (
        Index("uq_school_transfer_school", "school_id", unique=True),
    )

    school_id: Mapped[UUID] = mapped_column(
        ForeignKey("school.id", ondelete="CASCADE"),
        nullable=False,
    )
    to_user_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
        # Declared here so the model names the index the database has
        # (BE-90 step 2); it was created by a migration and left out.
        index=True,
    )
    requested_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
    )

    def __repr__(self) -> str:
        return (
            f"<SchoolTransfer school_id={self.school_id} "
            f"to_user_id={self.to_user_id}>"
        )


class SchoolMasterOffer(UUIDMixin, Base):
    """A pending offer to make a school member a MASTER of that school (GT-27).

    A ROW IS THE OFFER, same shape as SchoolTransfer above: accepting
    and declining both DELETE it, so there is no status column to interpret
    and no half-NULL pair on the membership row. It is a separate table and
    not a `pending_master` flag on school_member for the reason that
    flag would blur: the candidate ALREADY has a membership row, and putting
    the offer on it would mix "what this person is now" with "what they were
    offered".

    UNIQUE (group_id, to_user_id), NOT UNIQUE (group_id) -- and that is the
    one place this differs from the transfer it mirrors. A school hands
    itself over once, so a transfer is one per school; appointments are
    normal and several can be outstanding at the same time. Repeating an
    offer to the SAME person is therefore idempotent rather than a 409.

    NOTHING HERE CHANGES member.kind. The promotion happens on confirmation,
    in accept_school_master_offer, and the member_promoted journal
    line is written by the FACT OF CONSENT rather than by the appointment --
    which is why appointing somebody who never answers leaves no trace in
    the roster.

    The candidate's master capability is checked twice, at offer and at
    consent, because verification can be revoked in between; see the accept
    path for why a lapsed candidate is refused WITHOUT the offer being
    deleted.
    """

    __tablename__ = "school_master_offer"
    __table_args__ = (
        Index(
            "uq_school_master_offer_school_user",
            "school_id", "to_user_id",
            unique=True,
        ),
    )

    school_id: Mapped[UUID] = mapped_column(
        ForeignKey("school.id", ondelete="CASCADE"),
        nullable=False,
    )
    to_user_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
        # Declared here so the model names the index the database has
        # (BE-90 step 2); it was created by a migration and left out.
        index=True,
    )
    offered_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
    )

    def __repr__(self) -> str:
        return (
            f"<SchoolMasterOffer school_id={self.school_id} "
            f"to_user_id={self.to_user_id}>"
        )


class SchoolEventKind(enum.StrEnum):
    """What happened in a school. The vocabulary of its journal (GT-16).

    Stored as String(50), never a PG ENUM -- same choice as
    SchoolMemberKind above and Practice.audience_kind: this set is
    EXPECTED to grow (notifications land on it next, practice publication
    after that), and a varchar gains a value without a migration.

    GT-27 adds master_offered and master_offer_declined -- and deliberately
    NOT master_offer_accepted. A taken appointment already has a line:
    member_promoted, which until GT-27 was written by the join path when a
    master link upgraded a student and is now written by the fact of
    consent. Two lines for one outcome would make the roster's history
    depend on which one a reader trusted.

    PRACTICE_CANCELLED (BE-21) is the first arrival on that promise, and it
    is deliberately NOT "practice_cancelled_by_curator": _record_school_event
    stamps actor_name into every row, so naming the actor in the value too
    would say it twice and would read wrong the day a second kind of actor
    can cancel. It also sits in the pair the paragraph above predicts, next
    to a future practice_published.

    PRACTICE_PUBLISHED (BE-30) is the second half of the pair predicted
    above, and it is written ONLY where the practice's audience still
    accepts its master: a teacher who left the school stops broadcasting
    into it (_master_in_school_clause), so a line here about a
    practice the school can no longer see would be a journal entry with
    nothing behind it. A SERIES leaves ONE line, on the root -- forty
    occurrences are one decision to open a course, not forty arrivals.

    MASTER_OFFER_CANCELLED (BE-59) is the curator withdrawing an
    appointment -- an offer has no expiry, it waits until the curator
    takes it back. The admin's side of the same offer is NOT here: a
    verification announcing it and a rejection closing it are decisions
    about a person, made by somebody outside the school, and a journal row
    would stamp an admin's name into it. Those reach the school as
    notifications only.

    MEMBER_DEMOTED (BE-59 B1) is member_promoted's reverse: the curator
    made a master of the school a student of it again. Written by the fact
    of the demotion and only when there was a master to demote -- a second
    demotion of the same person writes nothing.

    A DELETED SCHOOL HAS NO "school deleted" EVENT and never will. The
    journal cascades with the school, so the row would be written and
    dropped inside one transaction -- a value here for it would be a
    vocabulary entry no reader can ever meet.
    """

    SCHOOL_CREATED = "school_created"
    SCHOOL_RENAMED = "school_renamed"
    SCHOOL_DESCRIPTION_CHANGED = "school_description_changed"
    SCHOOL_AVATAR_CHANGED = "school_avatar_changed"
    MEMBER_JOINED = "member_joined"
    MEMBER_PROMOTED = "member_promoted"
    MEMBER_DEMOTED = "member_demoted"
    MEMBER_REMOVED = "member_removed"
    MEMBER_LEFT = "member_left"
    MEMBER_BLOCKED = "member_blocked"
    MEMBER_UNBLOCKED = "member_unblocked"
    INVITE_CREATED = "invite_created"
    INVITE_REVOKED = "invite_revoked"
    TRANSFER_OFFERED = "transfer_offered"
    TRANSFER_ACCEPTED = "transfer_accepted"
    TRANSFER_DECLINED = "transfer_declined"
    TRANSFER_CANCELLED = "transfer_cancelled"
    PRACTICE_CANCELLED = "practice_cancelled"
    PRACTICE_PUBLISHED = "practice_published"
    MASTER_OFFERED = "master_offered"
    MASTER_OFFER_DECLINED = "master_offer_declined"
    MASTER_OFFER_CANCELLED = "master_offer_cancelled"


# The keys of SchoolEvent.data, spelled ONCE. JSONB has no model
# behind it, so a mistyped key does not fail -- it writes a key nobody
# reads and the journal quietly loses the half of the sentence it was
# supposed to carry. Only the keys written from MORE THAN ONE place are
# named here; a key with a single writer cannot drift from itself.
# GT-27: invite_created / invite_revoked used to carry it too, back when
# a link had a kind. One link now, so the key would always say the same
# word and was dropped from both rather than frozen at "student".
EVENT_DATA_KIND = "kind"                  # join, promote, remove, leave
EVENT_DATA_ACTOR_NAME = "actor_name"      # all twelve
# target_user_id / target_name: remove, offer, accept, decline, cancel, demote
EVENT_DATA_TARGET_USER_ID = "target_user_id"
EVENT_DATA_TARGET_NAME = "target_name"


class SchoolEvent(Base):
    """One thing that happened in one school, for its curator to read.

    NOT audit_logs, and the difference is not stylistic. audit_logs is a
    legal record: admin and finance actions, five-year retention, deletion
    forbidden by code, and NOTHING in app/modules ever selects from it --
    it is a write-only desk. This is a read table with pagination and
    ownership, it records what MEMBERS did, and it dies with the school.
    That last one settles it on its own: audit_logs has no ON DELETE and
    must not have one, while this table's whole lifetime is the school's.

    What IS borrowed from AuditLog is its shape -- indexed `event` string,
    an `actor_id` with no ForeignKey, and a JSONB `data` for context.

    == WHY actor_id CARRIES NO FOREIGN KEY ==

    Same as AuditLog.actor_id, and for the same reason: the row must
    outlive the person. A FK with ON DELETE SET NULL would reach the same
    place, but at the price of a constraint whose only job is to erase
    history, and then "who did this" would be answerable only while the
    actor still has an account. Instead the actor's NAME is copied into
    `data` at write time (see below) and the id is kept as a plain column.

    THIS IS A DELIBERATE DENORMALISATION. Do not "fix" it by adding a
    ForeignKey, and do not replace the stored name with a join to users:
    the journal is history, and "Мария удалила Петра" has to keep saying
    Мария even after Мария has renamed herself or left. A live join turns
    a record of the past into a retelling in the present tense. The same
    freezing applies to the OTHER side of the sentence -- see
    EVENT_DATA_TARGET_NAME: four events have an actor and a target who are
    different people, and a frozen actor beside a live target would leave
    "Мария удалила 9f3c..." exactly as useless as the reverse.

    actor_id is NOT NULL. All thirteen event kinds are somebody's action;
    a nullable column would be a column for a state no writer can produce.
    System-generated events (notifications may bring some) get a migration
    when they arrive -- the database is disposable and there is no legacy.

    == WHY THERE IS A `seq` NEXT TO THE UUID KEY ==

    Ordering is `ORDER BY seq DESC` and nothing else. Not created_at: in
    Postgres now() is the TRANSACTION timestamp, so two events written by
    one request (renaming a school and changing its description in one
    PATCH) carry a byte-identical created_at, and a tie-break on a random
    uuid4 would put them in an arbitrary relative order. Not
    clock_timestamp() either -- an order derived from a clock is an order
    by coincidence, correct only until somebody changes how time is
    stored. A monotonic integer IS order.

    That argument is not ours: core/events/models.py made it first for the
    outbox, whose relay publishes strictly in id order. THE DIFFERENCE
    HERE, and the reason seq is a separate column instead of replacing the
    key: the outbox id never leaves the backend, while this table's id is
    returned to a human. A globally monotonic integer in one curator's
    feed is a counter of platform-wide activity -- read the feed twice a
    day apart and the gap tells you how many events every other school
    had. So identity stays a UUID like its four neighbours and goes out in
    the response; ORDER lives in seq, which does not.

    created_at answers WHEN. seq answers IN WHAT ORDER. Those are
    different questions and this table answers them with different
    columns.

    SEQ IS AN ORDER AND NOT A COUNT. The sequence is shared by every
    school and does not roll back, so a failed action (a 409 on a
    duplicate school name) consumes a value and leaves a gap. Gaps are
    normal. The difference between two seq values counts NOTHING -- not
    events in this school, not events anywhere; anyone building "how many
    were there" on it is reading a guarantee that was never made.

    SEQ IS INSERT ORDER, NOT COMMIT ORDER. Two concurrent transactions can
    take 5 and 6 and commit in the opposite order. Harmless for a school's
    feed, where one curator's actions are sequential -- but written down,
    because the next reader will otherwise infer a guarantee this column
    does not give. The outbox lives with the same property.

    == WHAT THE NEW CURATOR SEES AFTER A TRANSFER ==

    Everything, including the previous curator's actions -- who they
    removed, who walked out. THIS IS A DECISION, not a side effect of the
    row hanging off group_id: a school is handed over WITH its history,
    because an owner who cannot see what they inherited cannot run it. If
    a future change wants to narrow this, it has to argue against that
    sentence rather than discover the behaviour.

    == data, PER EVENT KIND ==

    Written once here because JSONB has no schema and this contract is
    what the notification work will be built from. `data` is never NULL;
    an event with no context stores {}.

    | event                     | data keys                              |
    |---------------------------|----------------------------------------|
    | school_created             | actor_name                             |
    | school_renamed             | actor_name, old_name, new_name         |
    | school_description_changed | actor_name                             |
    | school_avatar_changed      | actor_name, had_avatar_before          |
    | member_joined             | actor_name, kind                       |
    | member_promoted           | actor_name                             |
    | member_removed            | actor_name, kind, target_user_id,      |
    |                           | target_name[, transfer_cancelled]      |
    | member_left               | actor_name, kind[, transfer_cancelled] |
    | member_blocked            | actor_name, kind, target_user_id,      |
    |                           | target_name[, transfer_cancelled]      |
    | member_unblocked          | actor_name, kind, target_user_id,      |
    |                           | target_name                            |
    | invite_created            | actor_name, kind                       |
    | invite_revoked            | actor_name, kind                       |
    | transfer_offered          | actor_name, target_user_id, target_name|
    | transfer_accepted         | actor_name, target_user_id, target_name|
    | transfer_declined         | actor_name, target_user_id, target_name|
    | transfer_cancelled        | actor_name, target_user_id, target_name|

    NO AVATAR URL IS STORED IN data EITHER, and for a reason of its own
    (GT-17): a url dies while the journal lives forever, so "set the
    picture to <this>" would decay into a dead link sitting in a feed, and
    the first reader to render `data` as an <img> would ship a broken
    image. had_avatar_before carries what the entry actually needs -- it
    separates "attached a picture for the first time" from "changed or
    removed one". It deliberately does NOT separate removal from
    replacement: for a notification those read the same ("the curator
    changed the school's picture"), and a second flag can be added the day
    they need to differ.

    NO INVITE TOKEN IS EVER STORED IN data, in any form, for any reason.
    The token is a raw secret (secrets.token_urlsafe(32)) and this is a
    paginated feed. Today only the curator reads it and the curator
    already holds the token -- but the feed will outlive that: the
    notification work is built from these same rows, and widening who may
    read them is under discussion. The invite events record the link's
    KIND, never its value. Adding the token "for debugging" would put a
    live credential into a readable list.

    On the four transfer events target_* is the OTHER party, and on
    transfer_accepted specifically that is the PREVIOUS curator -- by the
    time the row is written the school already belongs to the actor, so
    reading "the school's curator" there would record the actor twice.

    == WHY NOT UUIDMixin / TimestampMixin ==

    Both are declared by hand for the same reason AuditLog declares its
    own: seq has to sit next to the key it does not replace, and there is
    no updated_at -- the journal is append-only, so a column that could
    only ever equal created_at would invite an UPDATE that must not
    happen.
    """

    __tablename__ = "school_event"
    __table_args__ = (
        # The ONE query this table serves: one school's feed, newest first,
        # limit/offset. group_id equality then seq descending -- the index
        # answers both the ordering and the COUNT(*) without touching the
        # heap.
        Index(
            "ix_school_event_school_seq",
            "school_id",
            sa_text("seq DESC"),
        ),
    )

    id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True),
        primary_key=True,
        default=uuid4,
    )

    # Order. See the header for why this exists beside id and why it is
    # not created_at.
    seq: Mapped[int] = mapped_column(
        BigInteger,
        Identity(always=False),
        nullable=False,
        unique=True,
    )

    school_id: Mapped[UUID] = mapped_column(
        ForeignKey("school.id", ondelete="CASCADE"),
        nullable=False,
    )

    # Who did it. No ForeignKey -- see the header. Not indexed: nothing
    # queries the journal by actor, and an index for a query nobody makes
    # is a write cost with no reader.
    actor_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True),
        nullable=False,
    )

    event: Mapped[str] = mapped_column(String(50), nullable=False)

    data: Mapped[dict[str, Any]] = mapped_column(
        JSONB,
        nullable=False,
        default=dict,
        server_default=sa_text("'{}'::jsonb"),
    )

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
        nullable=False,
    )

    def __repr__(self) -> str:
        return (
            f"<SchoolEvent seq={self.seq} school_id={self.school_id} "
            f"event={self.event!r}>"
        )
