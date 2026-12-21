"""BE-397: the instance's setting "a master sees his client's email and company".

Owner's rulings 76 (21.12) and 35 (12.12): a setting an admin changes on the
fly. On, a master sees -- at the participants of his session and on his
client's card -- the confirmed email and the companies of a person who has
booked with him at least once (app/modules/bookings/client_contacts.py).

  - `instance_settings.master_sees_client_email` -- boolean, NOT NULL,
    starting at false on every server (GooDo's admin turns it on). The
    default fills the one row and is dropped right after, as BE-307 did with
    package_max_sessions: the value is the admin's from then on, and the
    start has one source -- this revision. No CHECK: a boolean has no bounds
    (admin/settings/schemas.py FLAGS).

Revision ID: be397a1b2c3d
Revises: be368a1b2c3d
Create Date: 2026-12-21
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "be397a1b2c3d"
down_revision: str | None = "be368a1b2c3d"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "instance_settings",
        sa.Column(
            "master_sees_client_email",
            sa.Boolean(),
            nullable=False,
            server_default=sa.false(),
        ),
    )
    # The start fills the one row; the value is the admin's after.
    op.alter_column(
        "instance_settings",
        "master_sees_client_email",
        server_default=None,
    )


def downgrade() -> None:
    op.drop_column("instance_settings", "master_sees_client_email")
