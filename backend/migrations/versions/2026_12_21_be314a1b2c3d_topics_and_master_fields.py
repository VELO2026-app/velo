"""BE-314 + BE-393: the list of topics and the two settings of the master's
fields.

Owner's rulings 77 and 78 (21.12): one mechanism on every instance, switched
on by the admin's settings, not by "this is GooDo".
  - `topics` -- the instance's list of topics (app/modules/topics/models.py):
    a label unique without regard to case (`uq_topics_label_lower`), the
    admin's order, hiding instead of deleting. No rows: the admin keeps the
    list in the console;
  - `instance_settings.master_topics_enabled` -- a master names at least one
    topic in his application and keeps at least one;
  - `instance_settings.master_gender_enabled` -- a master states his gender,
    and clients see it in his profile and in the catalog's filter.
Both settings start false on every server (ruling 35: the start is the
migration's, the value the admin's after); no permanent default.

A master's topics and gender live in master_profiles.data.profile (JSONB,
schema-on-read): nothing to migrate.

Revision ID: be314a1b2c3d
Revises: be397a1b2c3d
Create Date: 2026-12-21
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "be314a1b2c3d"
down_revision: str | None = "be397a1b2c3d"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_FLAGS = ("master_topics_enabled", "master_gender_enabled")


def upgrade() -> None:
    op.create_table(
        "topics",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column("label", sa.String(100), nullable=False),
        sa.Column(
            "display_order",
            sa.Integer(),
            nullable=False,
            server_default="0",
        ),
        sa.Column(
            "is_active",
            sa.Boolean(),
            nullable=False,
            server_default="true",
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index(
        "uq_topics_label_lower",
        "topics",
        [sa.text("lower(label)")],
        unique=True,
    )
    for name in _FLAGS:
        op.add_column(
            "instance_settings",
            sa.Column(name, sa.Boolean(), nullable=False, server_default="false"),
        )
        # The start fills the one row; the value is the admin's after.
        op.alter_column("instance_settings", name, server_default=None)


def downgrade() -> None:
    for name in reversed(_FLAGS):
        op.drop_column("instance_settings", name)
    op.drop_index("uq_topics_label_lower", table_name="topics")
    op.drop_table("topics")
