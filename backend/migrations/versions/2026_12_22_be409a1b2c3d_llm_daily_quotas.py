"""BE-409: the daily quotas of a user's support translations and of a
master's «О себе» versions.

Owner's ruling (BE-409): both quotas are admin settings changed on the fly,
0 turns that translation off, the day is UTC (core/llm_quota.py).

  - `instance_settings.support_translation_daily_limit` (start 50, 0..10000)
    and `instance_settings.bio_translation_daily_versions` (start 5,
    0..100) -- their bounds a CHECK here and in
    app/modules/admin/settings/schemas.py BOUNDS (a test compares the two);
  - `llm_daily_quotas` -- one row per person and kind: the UTC day it
    counts and what was used on it;
  - `support_translation_jobs.outcome` may be `quota`: a user's message
    over the quota, stored with no job behind it.

DOWNGRADE turns every `quota` row into `failed`: the old code has no
`quota`, and `failed` is what it means there -- a row exists, so the
feed's catch-up does not queue it (deleting the rows would let it: a paid
call for every message once over the quota), and an admin may retry it.

Revision ID: be409a1b2c3d
Revises: be400a1b2c3d
Create Date: 2026-12-22
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "be409a1b2c3d"
down_revision: str | None = "be400a1b2c3d"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# (least, greatest, starting value) of each new setting.
_SETTINGS = {
    "support_translation_daily_limit": (0, 10_000, 50),
    "bio_translation_daily_versions": (0, 100, 5),
}

_OUTCOMES_BEFORE = "'variant', 'not_needed', 'declined', 'failed', 'retried'"
_OUTCOMES_AFTER = f"{_OUTCOMES_BEFORE}, 'quota'"


def _outcome_check(values: str) -> None:
    op.drop_constraint(
        "ck_support_translation_jobs_outcome",
        "support_translation_jobs",
        type_="check",
    )
    op.create_check_constraint(
        "ck_support_translation_jobs_outcome",
        "support_translation_jobs",
        f"outcome IS NULL OR outcome IN ({values})",
    )


def upgrade() -> None:
    for name, (low, high, start) in _SETTINGS.items():
        op.add_column(
            "instance_settings",
            sa.Column(name, sa.Integer(), nullable=False, server_default=str(start)),
        )
        # The start fills the one row; the value is the admin's after.
        op.alter_column("instance_settings", name, server_default=None)
        op.create_check_constraint(
            f"ck_instance_settings_{name}",
            "instance_settings",
            f"{name} BETWEEN {low} AND {high}",
        )

    op.create_table(
        "llm_daily_quotas",
        sa.Column(
            "subject_id",
            sa.Uuid(),
            sa.ForeignKey("users.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column("kind", sa.String(16), primary_key=True),
        sa.Column("day", sa.Date(), nullable=False),
        sa.Column("used", sa.Integer(), nullable=False),
        sa.CheckConstraint(
            "kind IN ('support', 'bio')", name="ck_llm_daily_quotas_kind",
        ),
        sa.CheckConstraint("used >= 0", name="ck_llm_daily_quotas_used"),
    )

    _outcome_check(_OUTCOMES_AFTER)


def downgrade() -> None:
    op.execute(
        "UPDATE support_translation_jobs SET outcome = 'failed' "
        "WHERE outcome = 'quota'"
    )
    _outcome_check(_OUTCOMES_BEFORE)
    op.drop_table("llm_daily_quotas")
    for name in reversed(_SETTINGS):
        op.drop_constraint(
            f"ck_instance_settings_{name}", "instance_settings", type_="check",
        )
        op.drop_column("instance_settings", name)
