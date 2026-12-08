"""school.is_closed: a closed school isolates its students

Revision ID: be247a1b2c3d
Revises: be296a1b2c3d
Create Date: 2026-12-08

BE-247: a student (school_member.kind = 'student') of a closed, active school
sees and books the practices of his closed school(s) only
(practices/audience_service.py, _closed_school_clause). The admin sets it.

  - school.is_closed BOOLEAN NOT NULL DEFAULT false: every school that
    exists is open, as it always was -- nothing changes until an admin
    closes one.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "be247a1b2c3d"
down_revision: str | None = "be296a1b2c3d"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "school",
        sa.Column(
            "is_closed", sa.Boolean(), nullable=False, server_default=sa.false(),
        ),
    )


def downgrade() -> None:
    op.drop_column("school", "is_closed")
