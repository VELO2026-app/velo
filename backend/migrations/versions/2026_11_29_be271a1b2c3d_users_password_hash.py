"""users.password_hash: the password of an account that has an address

Revision ID: be271a1b2c3d
Revises: be265a1b2c3d
Create Date: 2026-11-29

BE-271: the password store (app/modules/auth/password.py, argon2). Model:
User.password_hash, which says what the constraint holds.

  - users.password_hash TEXT, NULL = the account has no password.
  - ck_users_password_needs_email: a password only beside an address --
    the address is what one signs in with, and "the password goes with
    the address" is then one UPDATE the schema cannot half-do.

No data: no account has a password before this revision.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "be271a1b2c3d"
down_revision: str | None = "be265a1b2c3d"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("users", sa.Column("password_hash", sa.Text(), nullable=True))
    op.create_check_constraint(
        "ck_users_password_needs_email",
        "users",
        "password_hash IS NULL OR email IS NOT NULL",
    )


def downgrade() -> None:
    op.drop_constraint("ck_users_password_needs_email", "users", type_="check")
    op.drop_column("users", "password_hash")
