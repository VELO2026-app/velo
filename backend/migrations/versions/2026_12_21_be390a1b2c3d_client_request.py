"""BE-390: the client's request replaces the onboarding's goals.

Owner's ruling 77 (21.12): what a client comes with is picked from the
instance's list of topics (BE-314) plus his own words -- the request,
credentials["request_topic_ids"] and credentials["request_text"] (users/*).
The goals sewn into VELO's onboarding go WHOLE, with no legacy: no field, no
key, no fallback.

  - `instance_settings.master_sees_client_request` -- boolean, NOT NULL,
    starting at false on every server. On, a master sees the request of a
    person who has booked with him at least once
    (app/modules/bookings/client_contacts.py). The default fills the one row
    and is dropped right after, as BE-397 did: the value is the admin's from
    then on. No CHECK: a boolean has no bounds.
  - The stored goals are DELETED: the keys "goals" and "goals_custom" leave
    every users.credentials that holds either, in one UPDATE. Nothing else
    of the blob is touched. They are not carried into the request: a slug
    of the sewn list names no topic of any instance's list (the admin fills
    the list by hand, ruling 77 -- no seed, no data migration).

DOWNGRADE DOES NOT RESTORE THE GOALS. It drops the setting's column; the
deleted keys are gone for good, and the code of the revision below reads
their absence as "no goals picked" (its UserResponse default). This is the
one-way part of the revision, said here so that nobody expects a round trip.

Revision ID: be390a1b2c3d
Revises: be365a1b2c3d
Create Date: 2026-12-21
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "be390a1b2c3d"
down_revision: str | None = "be365a1b2c3d"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# The goals' keys this revision deletes (the module docstring).
GOAL_KEYS: tuple[str, ...] = ("goals", "goals_custom")


def upgrade() -> None:
    op.add_column(
        "instance_settings",
        sa.Column(
            "master_sees_client_request",
            sa.Boolean(),
            nullable=False,
            server_default=sa.false(),
        ),
    )
    # The start fills the one row; the value is the admin's after.
    op.alter_column(
        "instance_settings",
        "master_sees_client_request",
        server_default=None,
    )
    keys = "ARRAY[" + ", ".join(f"'{key}'" for key in GOAL_KEYS) + "]"
    op.execute(
        f"UPDATE users SET credentials = credentials - {keys} "
        f"WHERE credentials ?| {keys}"
    )


def downgrade() -> None:
    op.drop_column("instance_settings", "master_sees_client_request")
