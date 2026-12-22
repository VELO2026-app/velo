"""BE-225: the consents to the legal documents.

`legal_consents` -- one row per person, document and version: who accepted
what, in which language and when (app/modules/legal/models.py). Starts empty:
nothing recorded a consent before. The documents themselves are the brand's
(texts/legal/), not a table.

DOWNGRADE drops the table and every consent in it: the code before has
nowhere to keep them.

Revision ID: be225a1b2c3d
Revises: be372a1b2c3d
Create Date: 2026-12-22
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "be225a1b2c3d"
down_revision: str | None = "be372a1b2c3d"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "legal_consents",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column(
            "user_id",
            sa.Uuid(),
            sa.ForeignKey("users.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column("document", sa.String(64), nullable=False),
        sa.Column("version", sa.String(9), nullable=False),
        sa.Column("language", sa.String(8), nullable=False),
        sa.Column(
            "accepted_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.UniqueConstraint(
            "user_id", "document", "version", name="uq_legal_consents_once",
        ),
        sa.CheckConstraint(
            "document ~ '^[a-z][a-z0-9-]{0,63}$'",
            name="ck_legal_consents_document",
        ),
        sa.CheckConstraint(
            r"version ~ '^(0|[1-9][0-9]{0,3})\.(0|[1-9][0-9]{0,3})$'",
            name="ck_legal_consents_version",
        ),
    )
    op.create_index(
        "ix_legal_consents_document_version",
        "legal_consents",
        ["document", "version"],
    )


def downgrade() -> None:
    op.drop_table("legal_consents")
