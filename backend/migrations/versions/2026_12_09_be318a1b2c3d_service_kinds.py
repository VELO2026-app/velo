"""service_kinds: the catalog of service kinds, a practice's kind, its snapshot

Revision ID: be318a1b2c3d
Revises: be311a1b2c3d
Create Date: 2026-12-09

BE-318: a session is sold as a service kind -- a consultation, a webinar,
group therapy, a training -- which is neither its direction (a school of
therapy) nor its practice_type (the format).
  - practice_service_kinds: the instance's catalog, kept by its admin;
    empty at creation (VELO has none, a client's admin enters its own);
  - practices.service_kind: the value a practice took, NULL for none;
  - session_outcomes.service_kind: the snapshot of it at the outcome.
No back-fill: every existing practice and outcome has no kind (owner,
BE-318 gate) -- a practice takes one on an edit, or from the admin.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "be318a1b2c3d"
down_revision: str | None = "be311a1b2c3d"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "practice_service_kinds",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column("value", sa.String(50), nullable=False),
        sa.Column("label", sa.String(100), nullable=False),
        sa.Column(
            "display_order", sa.Integer(), server_default="0", nullable=False,
        ),
        sa.Column(
            "is_active", sa.Boolean(), server_default="true", nullable=False,
        ),
        sa.Column(
            "created_at", sa.DateTime(timezone=True),
            server_default=sa.func.now(), nullable=False,
        ),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.UniqueConstraint("value", name="uq_practice_service_kinds_value"),
    )
    op.add_column(
        "practices", sa.Column("service_kind", sa.String(50), nullable=True),
    )
    op.add_column(
        "session_outcomes",
        sa.Column("service_kind", sa.String(50), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("session_outcomes", "service_kind")
    op.drop_column("practices", "service_kind")
    op.drop_table("practice_service_kinds")
