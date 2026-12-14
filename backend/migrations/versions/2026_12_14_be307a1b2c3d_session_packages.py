"""BE-307: packages of sessions -- N sessions of a psychologist, in advance.

Owner's ruling 43 (14.12): a client buys from the wallet N sessions of one
psychologist at the price of his practice; a booking of a paid session of
this psychologist at that price takes one of them instead of the wallet's
money; the session is written off by its outcome; what is left goes back
to the wallet by an admin's hand only (app/modules/packages/models.py).

  - `session_packages` -- the packages, their CHECKs and one package per
    press of one person (UNIQUE (user_id, idempotency_key));
  - `purchases.package_id` -- the package that pays a session, with the
    CHECK that such a purchase is the whole price, of no company and no
    promo;
  - `instance_settings.package_max_sessions` -- the most sessions of one
    package (ruling 35: an admin's setting), starting at 20, its bounds a
    CHECK here and in app/modules/admin/settings/schemas.py BOUNDS (a test
    compares the two).

The company ledger's new type `package` needs nothing here: the column is
String(20) without a CHECK.

Revision ID: be307a1b2c3d
Revises: be360a1b2c3d
Create Date: 2026-12-14
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "be307a1b2c3d"
down_revision: str | None = "be360a1b2c3d"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# (least, greatest, starting value) of package_max_sessions.
_MAX_SESSIONS = (1, 1000, 20)


def upgrade() -> None:
    op.create_table(
        "session_packages",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column(
            "user_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("users.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column(
            "master_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("users.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column(
            "practice_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("practices.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("price_cents", sa.Integer(), nullable=False),
        sa.Column("sessions_bought", sa.Integer(), nullable=False),
        sa.Column("sessions_available", sa.Integer(), nullable=False),
        sa.Column(
            "status",
            sa.String(20),
            nullable=False,
            server_default="active",
        ),
        sa.Column("idempotency_key", sa.String(200), nullable=False),
        sa.Column("refunded_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("refunded_by", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint("price_cents > 0", name="ck_session_packages_price"),
        sa.CheckConstraint(
            "sessions_bought >= 1",
            name="ck_session_packages_bought",
        ),
        sa.CheckConstraint(
            "sessions_available BETWEEN 0 AND sessions_bought",
            name="ck_session_packages_available",
        ),
        sa.CheckConstraint(
            "status IN ('active', 'refunded')",
            name="ck_session_packages_status",
        ),
        sa.CheckConstraint(
            "status = 'active' OR (sessions_available = 0 "
            "AND refunded_at IS NOT NULL AND refunded_by IS NOT NULL)",
            name="ck_session_packages_refunded_is_empty",
        ),
        sa.UniqueConstraint(
            "user_id",
            "idempotency_key",
            name="uq_session_packages_idempotency_key",
        ),
    )
    op.create_index(
        "ix_session_packages_user_id_master_id",
        "session_packages",
        ["user_id", "master_id"],
    )

    op.add_column(
        "purchases",
        sa.Column(
            "package_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey(
                "session_packages.id",
                ondelete="RESTRICT",
                name="fk_purchases_package_id",
            ),
            nullable=True,
        ),
    )
    op.create_check_constraint(
        "ck_purchases_package_pays_the_price",
        "purchases",
        "package_id IS NULL OR (company_school_id IS NULL AND "
        "promo_id IS NULL AND discount_cents = 0 AND "
        "paid_cents = amount_cents AND paid_cents > 0)",
    )
    op.create_index(
        "ix_purchases_package_id",
        "purchases",
        ["package_id"],
        postgresql_where=sa.text("package_id IS NOT NULL"),
    )

    low, high, start = _MAX_SESSIONS
    op.add_column(
        "instance_settings",
        sa.Column(
            "package_max_sessions",
            sa.Integer(),
            nullable=False,
            server_default=str(start),
        ),
    )
    # The start fills the one row; the value is the admin's after.
    op.alter_column("instance_settings", "package_max_sessions", server_default=None)
    op.create_check_constraint(
        "ck_instance_settings_package_max_sessions",
        "instance_settings",
        f"package_max_sessions BETWEEN {low} AND {high}",
    )


def downgrade() -> None:
    op.drop_constraint(
        "ck_instance_settings_package_max_sessions",
        "instance_settings",
        type_="check",
    )
    op.drop_column("instance_settings", "package_max_sessions")
    op.drop_index("ix_purchases_package_id", table_name="purchases")
    op.drop_constraint(
        "ck_purchases_package_pays_the_price",
        "purchases",
        type_="check",
    )
    op.drop_column("purchases", "package_id")
    op.drop_index(
        "ix_session_packages_user_id_master_id",
        table_name="session_packages",
    )
    op.drop_table("session_packages")
