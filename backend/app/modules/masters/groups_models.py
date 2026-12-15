# =============================================================================
# VELO Backend -- Master Groups Models (P1, PROMPT №590)
# =============================================================================
#
# Three tables. "Ученики" / "Удалённые" are NOT rows here -- they are DERIVED
# (see groups_service.py's virtual-group queries):
#   - "Ученики"   = users with >= 1 non-CANCELLED booking on this master's
#                   practices, minus anyone MasterStudent.blocked_at'd.
#   - "Удалённые" = MasterStudent rows with blocked_at set.
#
# MasterGroup / MasterGroupMembership only ever describe CUSTOM groups.
# MasterStudent is the per-(master, student) annotation (tag and/or block) --
# a row exists ONLY when the master has tagged or blocked that student.
#
# BE-370: MasterStudentInvite (the master's one reusable link into his
# students) and MasterStudentJoin (a person came by it) -- see their
# docstrings below.
#
# Mirrors the master-scope FK pattern already proven by
# TaxonomyDirection.master_id (practices/taxonomy_models.py:42).
# =============================================================================

from datetime import datetime
from uuid import UUID

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    String,
    Text,
    func,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base
from app.core.mixins import UUIDMixin


class MasterGroup(UUIDMixin, Base):
    """A master-created custom student group.

    UNIQUE (master_id, name) -- no two custom groups of the same master may
    share a name (case-sensitive; enforced at the DB level, pre-checked in
    the service for a clean 409 and backstopped by catching the resulting
    IntegrityError, same discipline as practices/service.py's dup-guard).
    """

    __tablename__ = "master_group"
    __table_args__ = (
        Index("uq_master_group_master_name", "master_id", "name", unique=True),
    )

    master_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
    )
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    # Owner Q4 (PROMPT №610): optional free-text blurb, set at create time only
    # -- rename_group() never touches it (see groups_service.py). Additive +
    # nullable, no server_default, no backfill -- safe on a live prod table
    # (matches taxonomy_models.py's own additive-column discipline). Text,
    # not String(N), same choice as Practice.description -- the 500-char cap
    # lives at the schema layer (groups_schemas.py's GroupDescriptionStr),
    # not the column.
    description: Mapped[str | None] = mapped_column(Text, default=None)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
    )

    def __repr__(self) -> str:
        return (
            f"<MasterGroup id={self.id} master_id={self.master_id} "
            f"name={self.name!r}>"
        )


class MasterGroupMembership(UUIDMixin, Base):
    """One student's membership in one CUSTOM group.

    UNIQUE (group_id, student_user_id) -- a student appears at most once per
    group; POST .../members is idempotent-safe against this constraint.
    ondelete=CASCADE on group_id: deleting a group drops its memberships --
    the student falls back to the derived "Ученики", nothing else to do.
    """

    __tablename__ = "master_group_membership"
    __table_args__ = (
        Index(
            "uq_master_group_membership_group_student",
            "group_id", "student_user_id",
            unique=True,
        ),
    )

    group_id: Mapped[UUID] = mapped_column(
        ForeignKey("master_group.id", ondelete="CASCADE"),
        nullable=False,
    )
    student_user_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
    )
    added_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
    )

    def __repr__(self) -> str:
        return (
            f"<MasterGroupMembership group_id={self.group_id} "
            f"student_user_id={self.student_user_id}>"
        )


class GroupInvite(UUIDMixin, Base):
    """A CUSTOM group's reusable join link (P4, PROMPT №593).

    REUSABLE + STABLE by design -- unlike the single-use, Redis-only,
    sha256'd master_onboarding invite (admin/masters/service.py), the master
    pastes this into a channel and taps «Пригласить» repeatedly expecting the
    SAME link back every time, and it must still resolve on join whenever a
    follower opens it days later. Storing the raw token (not a hash) is
    acceptable here: a group invite only grants "join this contact group"
    (low-sensitivity, and master-reversible any time by removing the member),
    unlike the master_onboarding invite which grants a master-role
    application slot.

    UNIQUE group_id: ONE active invite per group -- create-or-return
    (groups_service.get_or_create_group_invite) is a plain select-then-insert
    against this constraint.
    """

    __tablename__ = "group_invite"

    group_id: Mapped[UUID] = mapped_column(
        ForeignKey("master_group.id", ondelete="CASCADE"),
        nullable=False,
        unique=True,
    )
    token: Mapped[str] = mapped_column(String(64), nullable=False, unique=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
    )

    def __repr__(self) -> str:
        return f"<GroupInvite id={self.id} group_id={self.group_id}>"


class MasterStudent(UUIDMixin, Base):
    """Per-(master, student) annotation: a single tag and/or a block.

    A row exists ONLY when the master has tagged OR blocked this student --
    a plain derived "Ученик" with neither has no row. ONE tag per student
    (owner Q1=A): a second PUT .../tag overwrites, it does not append.
    A unique INDEX on (master_id, student_user_id) enforces "one row per
    pair" and is the upsert target (groups_service._take_master_student,
    ON CONFLICT inferred from those two columns).

    Declared here as an Index, not a UniqueConstraint, because that is what
    the schema has: the migration (2026_07_24_5e6a7b8c9d0e) builds it with
    op.create_index(..., unique=True), so pg_indexes lists it and
    pg_constraint does not. ON CONFLICT ON CONSTRAINT cannot name it.

    blocked_with_link (BE-46 FIX): the block was made while the student had
    a link to this master. Every block since BE-46 does (block_student
    requires one); revision be46a1b2c3d4 marked the older blocks that still
    had one. It is what keeps a lawful block visible once the block itself
    has removed the student's only link -- custom-group membership --
    while a block written on a stranger's id before BE-46 stays unmarked
    and opens nothing (has_master_link). Only a blocked row can carry it
    (the CHECK); unblock_student clears it with blocked_at.
    """

    __tablename__ = "master_student"
    __table_args__ = (
        Index(
            "uq_master_student_master_student",
            "master_id", "student_user_id",
            unique=True,
        ),
        CheckConstraint(
            "NOT blocked_with_link OR blocked_at IS NOT NULL",
            name="ck_master_student_link_needs_block",
        ),
    )

    master_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
    )
    student_user_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
    )
    tag: Mapped[str | None] = mapped_column(String(100), default=None)
    blocked_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), default=None,
    )
    blocked_with_link: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default="false",
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
    )
    updated_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), onupdate=func.now(),
    )

    def __repr__(self) -> str:
        return (
            f"<MasterStudent master_id={self.master_id} "
            f"student_user_id={self.student_user_id} "
            f"blocked={self.blocked_at is not None}>"
        )


class MasterStudentInvite(UUIDMixin, Base):
    """The master's one reusable link into his students (BE-370, owner's
    ruling 50).

    ONE ROW PER MASTER (UNIQUE master_id), as group_invite is one per group:
    the master shares it anywhere -- a Telegram group of his people -- and
    asks for it again expecting the same link. A reset changes the token IN
    PLACE (groups_service.reset_student_invite): the old token stops
    resolving, the row and everyone who already came by it stay. The raw
    token is stored, as group_invite's is: it grants a link to this master,
    which he can take back by a block.

    THE ROW IS ALSO THE MEETING POINT of the writers it serves (LOCK ORDER,
    groups_service.py header): a join holds it FOR SHARE, a block FOR
    UPDATE, a reset updates it.
    """

    __tablename__ = "master_student_invite"
    __table_args__ = (
        Index("uq_master_student_invite_master", "master_id", unique=True),
        Index("uq_master_student_invite_token", "token", unique=True),
    )

    master_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
    )
    token: Mapped[str] = mapped_column(String(64), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
    )

    def __repr__(self) -> str:
        return f"<MasterStudentInvite id={self.id} master_id={self.master_id}>"


class MasterStudentJoin(UUIDMixin, Base):
    """A person became this master's student by his own act (BE-370).

    Written when the person comes by the master's link (MasterStudentInvite):
    owner's rule 31.10 -- a link to a master is what the PERSON did toward
    him. NOT on MasterStudent: a master_student row exists only for a tag
    or a block (its docstring above), and this is neither.

    One row per pair (UNIQUE): a second join by the same person is the
    same row. No reference to the invite: a reset changes the token, not
    who came by it. A block deletes the row (block_student), an unblock does
    not bring it back -- only a new join does.
    """

    __tablename__ = "master_student_join"
    __table_args__ = (
        Index(
            "uq_master_student_join_pair",
            "master_id", "student_user_id",
            unique=True,
        ),
        CheckConstraint(
            "master_id <> student_user_id",
            name="ck_master_student_join_not_self",
        ),
    )

    master_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
    )
    student_user_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
    )
    joined_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
    )

    def __repr__(self) -> str:
        return (
            f"<MasterStudentJoin master_id={self.master_id} "
            f"student_user_id={self.student_user_id}>"
        )
