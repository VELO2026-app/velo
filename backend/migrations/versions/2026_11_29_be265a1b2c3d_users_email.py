"""users.email + users.email_verified_at: the account's address as data

Revision ID: be265a1b2c3d
Revises: be201a1b2c3d
Create Date: 2026-11-29

BE-265: the address of the account moves out of the free profile field
`credentials['email']` into two columns, and only a CONFIRMED address is
kept. Model: User (app/modules/users/models.py), which says what each
constraint holds.

  - users.email VARCHAR(254), NULL = the account has no address. UNIQUE
    (uq_users_email) and not blank (ck_users_email_not_blank).
  - users.email_verified_at TIMESTAMPTZ, when the address was confirmed.
    ck_users_email_verified_pair: both set or both NULL -- an address that
    is not confirmed has no place to live.

THE OLD ADDRESSES ARE NOT CARRIED OVER (owner's decision): the key `email`
is deleted from `credentials` on every row, and the person confirms an
address again. Nothing is copied into the new column.

THE ORDER OF THE TWO DATA STEPS IS THE POINT OF THIS REVISION. comms keeps
the address book and applies a snapshot only when its version is higher
than the one it holds; an equal version with other content is a conflict
and is NOT applied (cm21a1b2c3d4). The key is deleted while the trigger
still watches `credentials -> 'email'`, so every row that had it gets a
higher snapshot_version; only then is the function switched to the column.
The other way round the key would vanish without a rise, the next snapshot
(email null) would reach comms at the version comms already has -- a
conflict -- and comms would keep the unconfirmed address for good.

comms learns the null on the person's next snapshot: every login emits one
(auth/service.py), or the owner's `pridem verb backfill-comms` sends all of
them at once.

Downgrade restores the function on `credentials -> 'email'` and drops the
constraints and the columns. The addresses are not written back: there is
no old data to restore (par0 §4).
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "be265a1b2c3d"
down_revision: str | None = "be201a1b2c3d"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_FUNCTION = "users_bump_snapshot_version"


def _function(email_expr: str) -> str:
    """The trigger function of cm21a1b2c3d4 with the email taken from
    `email_expr` (OLD./NEW. prefixed in place). The trigger itself is
    untouched: it calls the function by name."""
    new = email_expr.format(row="NEW")
    old = email_expr.format(row="OLD")
    return f"""
        CREATE OR REPLACE FUNCTION {_FUNCTION}() RETURNS trigger
        LANGUAGE plpgsql AS $$
        BEGIN
            IF (NEW.telegram_id, NEW.language, NEW.timezone, NEW.is_active,
                {new})
               IS DISTINCT FROM
               (OLD.telegram_id, OLD.language, OLD.timezone, OLD.is_active,
                {old})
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


def upgrade() -> None:
    op.add_column("users", sa.Column("email", sa.String(254), nullable=True))
    op.add_column(
        "users",
        sa.Column("email_verified_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_unique_constraint("uq_users_email", "users", ["email"])
    op.create_check_constraint(
        "ck_users_email_not_blank",
        "users",
        "email <> ''",
    )
    op.create_check_constraint(
        "ck_users_email_verified_pair",
        "users",
        "(email IS NULL) = (email_verified_at IS NULL)",
    )

    # 1. Under the OLD function: every row that had the key gets a higher
    #    snapshot_version (module docstring).
    op.execute(
        "UPDATE users SET credentials = credentials - 'email' "
        "WHERE credentials ? 'email'"
    )
    # 2. Only now the function watches the column.
    op.execute(_function("{row}.email"))


def downgrade() -> None:
    op.execute(_function("{row}.credentials -> 'email'"))
    op.drop_constraint("ck_users_email_verified_pair", "users", type_="check")
    op.drop_constraint("ck_users_email_not_blank", "users", type_="check")
    op.drop_constraint("uq_users_email", "users", type_="unique")
    op.drop_column("users", "email_verified_at")
    op.drop_column("users", "email")
