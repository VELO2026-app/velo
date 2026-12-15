"""BE-368: the format «Личная» (one_on_one) -- one person, secret, one-time link.

Owner's rulings 49, 56, 57 (15.12). A one_on_one practice is for ONE
person, its addressee; nobody else sees it (practices/audience_service.py).

  - practices.addressee_user_id -- the person (FK users, ON DELETE SET
    NULL), NULL while the practice waits for its link;
  - three CHECKs on practices: the format and its audience 'addressee' go
    together both ways; a one_on_one practice has one seat and no series
    parent; only a one_on_one practice has an addressee;
  - one_on_one_link -- the one-time links of a practice, the token kept as
    its sha256 only, at most one live link per practice;
  - one_on_one_request -- the request of a link's holder, at most one open
    per practice, one per link; it can hold money (RESTRICT).

DATA. One_on_one practices of before this revision had no addressee and
no secrecy: people could see and book them as any other. Each becomes
'live' -- what people saw stays what they see (gate BE-368, ruling 12 of
the handoff) -- and its audience stays what it was. The number is written
to the migration's log.

Down: REFUSED while an open request holds a person's money (its hold
lives in the request's row: dropping the table would keep the money taken
with nothing to give it back) -- decide or cancel those first. Else the
tables and the column go, the practices turned 'live' stay so (nothing
tells them apart any more), and every one_on_one practice made after this
revision keeps its format and its secret the one way the code of before
can read: the audience 'groups' with no group -- nobody sees it but its
master and the curator of its school. 'public' would show every one of
them to everybody.

Revision ID: be368a1b2c3d
Revises: be370a1b2c3d
Create Date: 2026-12-15
"""

import logging
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "be368a1b2c3d"
down_revision: str | None = "be370a1b2c3d"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

logger = logging.getLogger("alembic.runtime.migration")


def upgrade() -> None:
    converted = op.get_bind().execute(
        sa.text(
            "UPDATE practices SET practice_type = 'live' "
            "WHERE practice_type = 'one_on_one'"
        )
    ).rowcount
    logger.info(
        "BE-368: %s one_on_one practice(s) of before the format turned 'live'",
        converted,
    )

    op.add_column(
        "practices",
        sa.Column(
            "addressee_user_id",
            sa.UUID(),
            sa.ForeignKey(
                "users.id",
                ondelete="SET NULL",
                name="fk_practices_addressee_user_id_users",
            ),
            nullable=True,
        ),
    )
    op.create_index(
        "ix_practices_addressee_user_id", "practices", ["addressee_user_id"],
    )
    op.create_check_constraint(
        "ck_practices_one_on_one_audience",
        "practices",
        "(practice_type = 'one_on_one') = (audience_kind = 'addressee')",
    )
    op.create_check_constraint(
        "ck_practices_one_on_one_single",
        "practices",
        "practice_type <> 'one_on_one' OR "
        "(max_participants = 1 AND parent_practice_id IS NULL)",
    )
    op.create_check_constraint(
        "ck_practices_addressee_one_on_one",
        "practices",
        "addressee_user_id IS NULL OR practice_type = 'one_on_one'",
    )

    op.create_table(
        "one_on_one_link",
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column(
            "practice_id",
            sa.UUID(),
            sa.ForeignKey("practices.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("token_sha256", sa.String(length=64), nullable=False),
        sa.Column("issued_by_user_id", sa.UUID(), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("spent_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "spent_by_user_id",
            sa.UUID(),
            sa.ForeignKey("users.id", ondelete="CASCADE"),
            nullable=True,
        ),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.PrimaryKeyConstraint("id"),
        sa.CheckConstraint(
            "(spent_at IS NULL) = (spent_by_user_id IS NULL)",
            name="ck_one_on_one_link_spent_pair",
        ),
    )
    op.create_index(
        "ix_one_on_one_link_practice_id", "one_on_one_link", ["practice_id"],
    )
    op.create_index(
        "ix_one_on_one_link_spent_by_user_id",
        "one_on_one_link",
        ["spent_by_user_id"],
    )
    op.create_index(
        "uq_one_on_one_link_token",
        "one_on_one_link",
        ["token_sha256"],
        unique=True,
    )
    op.create_index(
        "uq_one_on_one_link_live",
        "one_on_one_link",
        ["practice_id"],
        unique=True,
        postgresql_where=sa.text("spent_at IS NULL AND revoked_at IS NULL"),
    )

    op.create_table(
        "one_on_one_request",
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column(
            "practice_id",
            sa.UUID(),
            sa.ForeignKey("practices.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column(
            "link_id",
            sa.UUID(),
            sa.ForeignKey("one_on_one_link.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column(
            "user_id",
            sa.UUID(),
            sa.ForeignKey("users.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column(
            "status",
            sa.String(length=20),
            server_default="open",
            nullable=False,
        ),
        sa.Column(
            "held_cents", sa.Integer(), server_default="0", nullable=False,
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("decided_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("decided_by_user_id", sa.UUID(), nullable=True),
        sa.PrimaryKeyConstraint("id"),
        sa.CheckConstraint(
            "status IN ('open', 'accepted', 'declined', 'expired', "
            "'cancelled')",
            name="ck_one_on_one_request_status",
        ),
        sa.CheckConstraint(
            "held_cents >= 0", name="ck_one_on_one_request_held",
        ),
        sa.CheckConstraint(
            "(status = 'open') = (decided_at IS NULL)",
            name="ck_one_on_one_request_decided",
        ),
    )
    op.create_index(
        "ix_one_on_one_request_practice_id",
        "one_on_one_request",
        ["practice_id"],
    )
    op.create_index(
        "ix_one_on_one_request_user_id", "one_on_one_request", ["user_id"],
    )
    op.create_index(
        "uq_one_on_one_request_link",
        "one_on_one_request",
        ["link_id"],
        unique=True,
    )
    op.create_index(
        "uq_one_on_one_request_open",
        "one_on_one_request",
        ["practice_id"],
        unique=True,
        postgresql_where=sa.text("status = 'open'"),
    )


def downgrade() -> None:
    holding = op.get_bind().execute(
        sa.text(
            "SELECT count(*) FROM one_on_one_request "
            "WHERE status = 'open' AND held_cents > 0"
        )
    ).scalar_one()
    if holding:
        raise RuntimeError(
            f"BE-368 down refused: {holding} open one_on_one request(s) hold "
            "money -- decide or cancel them first."
        )
    op.drop_index("uq_one_on_one_request_open", table_name="one_on_one_request")
    op.drop_index("uq_one_on_one_request_link", table_name="one_on_one_request")
    op.drop_index("ix_one_on_one_request_user_id", table_name="one_on_one_request")
    op.drop_index(
        "ix_one_on_one_request_practice_id", table_name="one_on_one_request",
    )
    op.drop_table("one_on_one_request")
    op.drop_index("uq_one_on_one_link_live", table_name="one_on_one_link")
    op.drop_index("uq_one_on_one_link_token", table_name="one_on_one_link")
    op.drop_index(
        "ix_one_on_one_link_spent_by_user_id", table_name="one_on_one_link",
    )
    op.drop_index("ix_one_on_one_link_practice_id", table_name="one_on_one_link")
    op.drop_table("one_on_one_link")
    op.drop_constraint(
        "ck_practices_addressee_one_on_one", "practices", type_="check",
    )
    op.drop_constraint("ck_practices_one_on_one_single", "practices", type_="check")
    op.drop_constraint(
        "ck_practices_one_on_one_audience", "practices", type_="check",
    )
    op.drop_index("ix_practices_addressee_user_id", table_name="practices")
    op.drop_column("practices", "addressee_user_id")
    op.execute(
        "UPDATE practices SET audience_kind = 'groups' "
        "WHERE practice_type = 'one_on_one'"
    )
