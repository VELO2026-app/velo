"""BE-394: the stored translations of a master's «О себе».

Owner's decisions (BE-394): one profile for all languages, «О себе» shown to
a client in the language of their interface by auto-translation, made in
advance and stored; while there is none, the original.

  - `master_bio_translations` -- one row per (master, language): the digest
    of the text it was made for, the generation and attempt of its job (the
    job key is built from them), the outcome (NULL -- in work) and the
    translation (only with the outcome `text`).

The table starts empty: the listener's sweep (masters/bio_translation.py)
fills it for every verified master with a text, the first pass after the
rollout -- no data migration.

Revision ID: be394a1b2c3d
Revises: be390a1b2c3d
Create Date: 2026-12-22
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "be394a1b2c3d"
down_revision: str | None = "be390a1b2c3d"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "master_bio_translations",
        sa.Column(
            "master_id",
            sa.Uuid(),
            sa.ForeignKey("master_profiles.user_id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column("locale", sa.String(8), primary_key=True),
        sa.Column("source_digest", sa.String(64), nullable=False),
        sa.Column("generation", sa.Uuid(), nullable=False),
        sa.Column("attempt", sa.Integer(), nullable=False),
        sa.Column("outcome", sa.String(16), nullable=True),
        sa.Column("translation", sa.Text(), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.CheckConstraint(
            "outcome IS NULL OR outcome IN "
            "('text', 'not_needed', 'declined', 'exhausted')",
            name="ck_master_bio_translations_outcome",
        ),
        sa.CheckConstraint(
            "(outcome IS NOT DISTINCT FROM 'text') = (translation IS NOT NULL)",
            name="ck_master_bio_translations_translation",
        ),
        sa.CheckConstraint(
            "attempt >= 1",
            name="ck_master_bio_translations_attempt",
        ),
        sa.CheckConstraint(
            "char_length(source_digest) = 64",
            name="ck_master_bio_translations_digest",
        ),
    )


def downgrade() -> None:
    op.drop_table("master_bio_translations")
