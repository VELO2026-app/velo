"""BE-360: the instance's settings -- one row an admin changes on the fly.

Owner ruling 35 (12.12): the global values of velo are set by an admin on
the fly, not in the passport or the code. The values of the inventory's
section 1 move into `instance_settings` (app/core/instance_settings.py says
how they are read); the passport's PLATFORM_SHARE_PERCENT,
CANCELLATION_DEADLINE_HOURS and SUPPORT_LANGUAGE go with this release.

The starting values: the platform's share 0, the free cancellation 24
hours (owner, 12.12), the support language the instance's default_language
(ruling 37, read from the instance's settings at migrate time), the rest
the values the code held until now.

The bounds are CHECKs here and BOUNDS in app/modules/admin/settings/schemas.py
(a test compares the two). These are the numbers of this day: a bound
changed later is a new migration.

Revision ID: be360a1b2c3d
Revises: be325a1b2c3d
Create Date: 2026-12-12
"""
import uuid
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

from app.core.config import settings

revision: str = "be360a1b2c3d"
down_revision: str | None = "be325a1b2c3d"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# name -> (least, greatest, starting value)
_INTS: dict[str, tuple[int, int, int]] = {
    "platform_share_percent": (0, 100, 0),
    "cancellation_deadline_hours": (0, 720, 24),
    "min_withdrawal_cents": (1, 1_000_000_000, 5000),
    "withdrawal_fee_cents": (0, 1_000_000_000, 200),
    "practice_min_duration_minutes": (1, 1440, 5),
    "practice_max_duration_minutes": (1, 1440, 480),
    "practice_max_participants_limit": (1, 1_000_000, 10000),
    "practice_series_max_occurrences": (1, 366, 40),
    "practice_duration_long_min_minutes": (1, 1440, 60),
    "practice_time_night_start_hour": (0, 23, 0),
    "practice_time_morning_start_hour": (0, 23, 5),
    "practice_time_day_start_hour": (0, 23, 12),
    "practice_time_evening_start_hour": (0, 23, 17),
    "practice_autofinalize_buffer_minutes": (0, 1440, 0),
    "checkin_window_hours": (1, 720, 24),
    "feedback_window_hours": (1, 720, 72),
    "prompt_feedback_delay_seconds": (0, 604_800, 3600),
    "prompt_feedback_expiry_seconds": (60, 2_592_000, 259_200),
    "session_ttl_days": (1, 365, 30),
    "master_invite_ttl_seconds": (60, 2_592_000, 604_800),
    "mcp_tokens_max_active_per_user": (1, 100, 10),
    "mcp_read_calls_per_minute": (0, 10_000, 60),
    "mcp_action_calls_per_hour": (0, 10_000, 10),
    "mcp_diary_writes_per_hour": (0, 10_000, 30),
    "transcription_daily_limit": (0, 10_000, 60),
}
_DISCOUNTS = [5, 25, 50, 75, 100]


def upgrade() -> None:
    op.create_table(
        "instance_settings",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        *(sa.Column(name, sa.Integer(), nullable=False) for name in _INTS),
        sa.Column(
            "promo_allowed_discounts",
            postgresql.ARRAY(sa.SmallInteger()),
            nullable=False,
        ),
        sa.Column("support_language", sa.String(8), nullable=False),
        *(
            sa.CheckConstraint(
                f"{name} BETWEEN {low} AND {high}",
                name=f"ck_instance_settings_{name}",
            )
            for name, (low, high, _start) in _INTS.items()
        ),
        sa.CheckConstraint(
            "cardinality(promo_allowed_discounts) BETWEEN 1 AND 10"
            " AND 1 <= ALL(promo_allowed_discounts)"
            " AND 100 >= ALL(promo_allowed_discounts)",
            name="ck_instance_settings_promo_allowed_discounts",
        ),
        sa.CheckConstraint(
            "practice_min_duration_minutes <= practice_max_duration_minutes",
            name="ck_instance_settings_pair_duration",
        ),
        sa.CheckConstraint(
            "withdrawal_fee_cents < min_withdrawal_cents",
            name="ck_instance_settings_pair_withdrawal",
        ),
        sa.CheckConstraint(
            "prompt_feedback_delay_seconds < prompt_feedback_expiry_seconds",
            name="ck_instance_settings_pair_prompt",
        ),
        sa.CheckConstraint(
            "practice_time_night_start_hour < practice_time_morning_start_hour"
            " AND practice_time_morning_start_hour < practice_time_day_start_hour"
            " AND practice_time_day_start_hour < practice_time_evening_start_hour",
            name="ck_instance_settings_pair_day_parts",
        ),
    )
    # One row: a unique index on a constant.
    op.execute(
        "CREATE UNIQUE INDEX uq_instance_settings_one_row "
        "ON instance_settings ((true))"
    )
    table = sa.table(
        "instance_settings",
        sa.column("id", postgresql.UUID(as_uuid=True)),
        *(sa.column(name, sa.Integer()) for name in _INTS),
        sa.column("promo_allowed_discounts", postgresql.ARRAY(sa.SmallInteger())),
        sa.column("support_language", sa.String(8)),
    )
    op.bulk_insert(
        table,
        [
            {
                "id": uuid.uuid4(),
                **{name: start for name, (_low, _high, start) in _INTS.items()},
                "promo_allowed_discounts": _DISCOUNTS,
                "support_language": settings.default_language,
            }
        ],
    )


def downgrade() -> None:
    op.drop_table("instance_settings")
