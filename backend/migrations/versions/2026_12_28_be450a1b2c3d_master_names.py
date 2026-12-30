"""BE-450: a master's profile without a name gets the name of his account.

Since BE-127 a master is named by his profile (data.profile.display_name), read
strictly: a profile without the name breaks every list his practice is in, one
with an empty name shows a master without a name. The writers refuse such a
name now; the rows of before them are filled here.

Up: every profile, of any status, whose name is not there (no `profile`, no
key, null) or is empty (blanks alone) gets the account's name whole, "First
Last", as make_master writes it -- longer than the 100 characters of an edit
too. A profile with a name, the other keys and updated_at are not touched.
Each filled profile is a line of the log: its user_id, its status and what was
missing, never the name.

STOPS when an account of such a profile has no name either: before the first
write, naming every one of them. An upgrade is ONE transaction for the whole
chain (env.py), so a stop here takes back the revisions before this one as
well: the database stays as it was before the rollout.

The rows are taken FOR UPDATE by user_id (app/core/lock_order.py, 1.13) and
read again under the lock: a name written meanwhile stays.

The old app works until the rollout replaces it, seconds after this step: an
empty name its writers take in between is not filled.

Down: does nothing. The code before BE-127 reads the same key, and which names
were filled here is not told afterwards.

Revision ID: be450a1b2c3d
Revises: be424a1b2c3d
Create Date: 2026-12-28
"""

import logging
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "be450a1b2c3d"
down_revision: str | None = "be424a1b2c3d"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

logger = logging.getLogger("alembic.runtime.migration")

_ALL = sa.text(
    "SELECT user_id, data #>> '{profile,display_name}' AS name FROM master_profiles"
)

_TAKEN = sa.text(
    """
    SELECT m.user_id,
           m.data #>> '{profile,display_name}' AS name,
           m.data #>> '{account,status}' AS status,
           u.first_name, u.last_name
    FROM master_profiles m JOIN users u ON u.id = m.user_id
    WHERE m.user_id = ANY(:ids)
    ORDER BY m.user_id
    FOR UPDATE OF m
    """
)

# `profile` is put together here and not by jsonb_set: with no `profile` to go
# into, jsonb_set changes nothing and says nothing.
_NAME = sa.text(
    """
    UPDATE master_profiles
    SET data = data || jsonb_build_object(
        'profile',
        CASE jsonb_typeof(data -> 'profile')
            WHEN 'object' THEN data -> 'profile' ELSE '{}'::jsonb
        END || jsonb_build_object('display_name', CAST(:name AS text)))
    WHERE user_id = :user_id
    """
)


def _missing(name: str | None) -> str | None:
    """What is wrong with a profile's name; None for a name."""
    if name is None:
        return "no name"
    return None if name.strip() else "empty name"


def _full_name(first_name: str | None, last_name: str | None) -> str:
    """The rule of the app (users/helpers.py full_name) as of this revision;
    "" for an account without a name."""
    parts = ((part or "").strip() for part in (first_name, last_name))
    return " ".join(part for part in parts if part)


def upgrade() -> None:
    bind = op.get_bind()
    ids = [row.user_id for row in bind.execute(_ALL) if _missing(row.name)]
    if not ids:
        return
    rows = [row for row in bind.execute(_TAKEN, {"ids": ids}) if _missing(row.name)]
    names = {row.user_id: _full_name(row.first_name, row.last_name) for row in rows}

    nameless = [row for row in rows if not names[row.user_id]]
    if nameless:
        listed = "\n".join(f"  {row.user_id} ({row.status or '-'})" for row in nameless)
        raise RuntimeError(
            f"be450a1b2c3d: {len(nameless)} master profile(s) have no name, and "
            f"neither have their accounts:\n{listed}\n"
            "Nothing is changed. An admin writes the name of each of these "
            "masters in his profile, then the rollout is run again."
        )

    for row in rows:
        bind.execute(_NAME, {"user_id": row.user_id, "name": names[row.user_id]})
        logger.info(
            "be450: master profile %s (%s) had %s: filled with the account's",
            row.user_id,
            row.status or "-",
            _missing(row.name),
        )


def downgrade() -> None:
    """Nothing: see the head of the file."""
