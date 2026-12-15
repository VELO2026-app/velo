"""BE-370: the master's reusable link into his students, and who came by it.

Owner's ruling 50 (15.12): one constant link of the master, any number of
joins; whoever comes by it is the master's student.

  - `master_student_invite` -- one row per master (UNIQUE master_id), the
    token stored raw (UNIQUE token), as group_invite's; a reset changes the
    token in place;
  - `master_student_join` -- one row per (master, student) who came by the
    link (UNIQUE pair, CHECK not the master himself); no reference to the
    invite: a reset does not touch who already came.

Both reference users.id ON DELETE CASCADE. Tables only, no data: no link
existed before BE-370. Down drops both -- and with them every link and
every join; whoever was a student only by a join stops being one.

Revision ID: be370a1b2c3d
Revises: be330a1b2c3d
Create Date: 2026-12-15
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "be370a1b2c3d"
down_revision: str | None = "be330a1b2c3d"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "master_student_invite",
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column(
            "master_id",
            sa.UUID(),
            sa.ForeignKey("users.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("token", sa.String(length=64), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "uq_master_student_invite_master",
        "master_student_invite",
        ["master_id"],
        unique=True,
    )
    op.create_index(
        "uq_master_student_invite_token",
        "master_student_invite",
        ["token"],
        unique=True,
    )
    op.create_table(
        "master_student_join",
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column(
            "master_id",
            sa.UUID(),
            sa.ForeignKey("users.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "student_user_id",
            sa.UUID(),
            sa.ForeignKey("users.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "joined_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.CheckConstraint(
            "master_id <> student_user_id",
            name="ck_master_student_join_not_self",
        ),
    )
    op.create_index(
        "uq_master_student_join_pair",
        "master_student_join",
        ["master_id", "student_user_id"],
        unique=True,
    )


def downgrade() -> None:
    op.drop_index("uq_master_student_join_pair", table_name="master_student_join")
    op.drop_table("master_student_join")
    op.drop_index(
        "uq_master_student_invite_token", table_name="master_student_invite",
    )
    op.drop_index(
        "uq_master_student_invite_master", table_name="master_student_invite",
    )
    op.drop_table("master_student_invite")
