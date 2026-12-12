"""users.comms_roles: the person's roles travel in the comms snapshot

Revision ID: be324a1b2c3d
Revises: be344a1b2c3d
Create Date: 2026-12-12

BE-324: comms 4.6 takes `roles` in user_upserted -- the roles of its AI
clients' door, each once; a snapshot replaces the roles stored before.
velo's roles are its CAPABILITIES, not the switchable mode in users.role
(owner, 12.12): `user` for everyone, `master` for a verified master
profile, `admin` for the admin capability (role admin or the
switched-away-admin marker, users/schemas.py has_admin_capability). The
model (app/modules/users/models.py) says what the column holds and who
writes it.

WHY A COLUMN. The snapshot's version is raised only by the trigger of
cm21a1b2c3d4, and only when a column it compares changes. The master
capability lives in master_profiles, which the trigger cannot see; and the
version cannot be raised by hand -- the function pins it on every write
that leaves its columns alone. So the roles are kept on the row, and the
function compares them too.

WHY EVERY VERSION RISES HERE. comms orders snapshots by version: an equal
version with other bytes is a conflict and is not applied. Every person
now has at least `user`, so every next snapshot differs from the one comms
holds; sent at the version comms already has, it would be refused. The
column is therefore added EMPTY (NULL), the function is switched to watch
it, and only then filled from the capabilities: NULL -> a list is a change
on every row, and the trigger raises every version once. Only then does
the column become NOT NULL with its default -- the order of be265a1b2c3d.

The fill reads the capabilities as the live code does: the verified
profile as scripts/backfill_comms_sync.py reads it, the admin capability
as users/service.py admin_capability_clause does.

comms learns the roles on the person's next snapshot. Sending them all is
BE-325's (it turns the door on); until then a role gives no right.

Downgrade puts the function back on its five fields and drops the column.
The versions are not lowered: comms keeps the roles it was sent until the
person's next change raises the version past the conflict.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "be324a1b2c3d"
down_revision: str | None = "be344a1b2c3d"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_FUNCTION = "users_bump_snapshot_version"
_CHECK = "ck_users_comms_roles"


def _function(*extra: str) -> str:
    """The trigger function of be265a1b2c3d, comparing `extra` columns too.
    The trigger itself is untouched: it calls the function by name."""
    fields = ["telegram_id", "language", "timezone", "is_active", "email", *extra]
    new = ", ".join(f"NEW.{name}" for name in fields)
    old = ", ".join(f"OLD.{name}" for name in fields)
    return f"""
        CREATE OR REPLACE FUNCTION {_FUNCTION}() RETURNS trigger
        LANGUAGE plpgsql AS $$
        BEGIN
            IF ({new})
               IS DISTINCT FROM
               ({old})
            THEN
                NEW.snapshot_version := OLD.snapshot_version + 1;
            ELSE
                -- A write that leaves the snapshot's fields alone never
                -- moves the version, whatever it asked for.
                NEW.snapshot_version := OLD.snapshot_version;
            END IF;
            RETURN NEW;
        END;
        $$
        """


# The roles of one row from its capabilities, sorted, `user` always.
_FILL = """
    UPDATE users AS u SET comms_roles = ARRAY(
        SELECT r FROM unnest(ARRAY[
            'user',
            CASE WHEN EXISTS (
                SELECT 1 FROM master_profiles AS mp
                WHERE mp.user_id = u.id
                  AND mp.data -> 'account' ->> 'status' = 'verified'
            ) THEN 'master' END,
            CASE WHEN u.role = 'admin'
                   OR u.credentials -> 'role_switch' ->> 'home_role' = 'admin'
                 THEN 'admin' END
        ]) AS r
        WHERE r IS NOT NULL
        ORDER BY r COLLATE "C"
    )
    """


def upgrade() -> None:
    op.add_column(
        "users",
        sa.Column("comms_roles", postgresql.ARRAY(sa.Text()), nullable=True),
    )
    # 1. The function watches the column while every row still holds NULL.
    op.execute(_function("comms_roles"))
    # 2. NULL -> a list on every row: the trigger raises every version.
    op.execute(_FILL)
    # 3. Only now the column's form.
    op.alter_column("users", "comms_roles", nullable=False)
    op.alter_column("users", "comms_roles", server_default=sa.text("'{user}'"))
    op.create_check_constraint(
        _CHECK,
        "users",
        "comms_roles @> ARRAY['user']::text[] "
        "AND comms_roles <@ ARRAY['admin', 'master', 'user']::text[]",
    )


def downgrade() -> None:
    op.execute(_function())
    op.drop_constraint(_CHECK, "users", type_="check")
    op.drop_column("users", "comms_roles")
