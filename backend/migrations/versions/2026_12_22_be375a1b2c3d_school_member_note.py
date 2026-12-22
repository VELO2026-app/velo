"""BE-392: an admin's note about a person of a company.

`school_member_note` -- one row per (school, person), apart from the
membership: an exclusion and a return swap the membership's row and leave the
note where it is. Starts empty.

BE-375 (the company's link for the admin) and BE-258 (the document of a method
change-request, an id in the request's JSON) change no schema.

Revision ID: be375a1b2c3d
Revises: be254a1b2c3d
Create Date: 2026-12-22
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "be375a1b2c3d"
down_revision: str | None = "be254a1b2c3d"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "school_member_note",
        sa.Column(
            "school_id",
            sa.Uuid(),
            sa.ForeignKey("school.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column(
            "user_id",
            sa.Uuid(),
            sa.ForeignKey("users.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column("note", sa.String(500), nullable=False),
        sa.Column(
            "updated_by_user_id",
            sa.Uuid(),
            sa.ForeignKey("users.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
    )
    op.create_index(
        "ix_school_member_note_user_id", "school_member_note", ["user_id"],
    )


def downgrade() -> None:
    op.drop_index("ix_school_member_note_user_id", table_name="school_member_note")
    op.drop_table("school_member_note")
