"""the AI clients' door moves to comms: velo's OAuth server goes; comms_resyncs

Revision ID: be325a1b2c3d
Revises: be324a1b2c3d
Create Date: 2026-12-12

BE-325 (owner, 06.12): the authorization server of the AI clients is comms
4.6's (comms-auth, auth.<domain>); velo keeps the resource server, /mcp,
which takes comms' access tokens and velo's personal tokens (BE-138). So
what be141a1b2c3d made for velo's own OAuth goes, whole:

  - the OAuth grants -- mcp_tokens rows with oauth_client_id: DELETED. A
    live connection of claude.ai or ChatGPT ends here; nobody would take
    its tokens any more, and the person connects again through comms
    (accepted by the dispatcher, said to the owner, 12.12);
  - mcp_tokens' four OAuth columns, their CHECK, foreign key and unique
    constraint;
  - mcp_oauth_clients.

uq_mcp_tokens_live_name stays: it is the personal tokens' guard too.

comms_resyncs (new): a request that every person's snapshot be sent to
comms again, and how far that has gone. The app does it at its start
(core/events/resync.py) -- the rollout is one button (plan, ruling 25), no
operator's step. This migration asks for one: `be325-roles` -- comms learns
every person's roles (BE-324) before anyone signs in at comms-auth, where an
AI client's rights are the connection's met with the rights of the
person's roles (comms app/oauth/tokens.py).

Downgrade gives the dropped schema back EMPTY: the grants and the clients
are not restored -- they were deleted, and their tokens are refused by
nothing velo still has. comms_resyncs goes with its rows.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "be325a1b2c3d"
down_revision: str | None = "be324a1b2c3d"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# The request of this rollout (core/events/resync.py names it too).
RESYNC_REASON = "be325-roles"


def upgrade() -> None:
    op.execute("DELETE FROM mcp_tokens WHERE oauth_client_id IS NOT NULL")
    op.drop_constraint(
        "ck_mcp_tokens_oauth_columns_together", "mcp_tokens", type_="check"
    )
    op.drop_constraint("mcp_tokens_access_prefix_key", "mcp_tokens", type_="unique")
    op.drop_constraint(
        "mcp_tokens_oauth_client_id_fkey", "mcp_tokens", type_="foreignkey"
    )
    op.drop_column("mcp_tokens", "access_expires_at")
    op.drop_column("mcp_tokens", "access_hash")
    op.drop_column("mcp_tokens", "access_prefix")
    op.drop_column("mcp_tokens", "oauth_client_id")
    op.drop_table("mcp_oauth_clients")

    op.create_table(
        "comms_resyncs",
        sa.Column("reason", sa.Text(), nullable=False),
        sa.Column(
            "requested_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("cursor", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("sent", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("done_at", sa.DateTime(timezone=True), nullable=True),
        sa.PrimaryKeyConstraint("reason", name="comms_resyncs_pkey"),
        sa.CheckConstraint("btrim(reason) <> ''", name="ck_comms_resyncs_reason"),
        sa.CheckConstraint("sent >= 0", name="ck_comms_resyncs_sent"),
    )
    op.execute(
        sa.text("INSERT INTO comms_resyncs (reason) VALUES (:reason)").bindparams(
            reason=RESYNC_REASON
        )
    )


def downgrade() -> None:
    op.drop_table("comms_resyncs")
    op.create_table(
        "mcp_oauth_clients",
        sa.Column("client_id", sa.Text(), nullable=False),
        sa.Column(
            "client_info",
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=False,
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("fetched_at", sa.DateTime(timezone=True), nullable=True),
        sa.PrimaryKeyConstraint("client_id", name="mcp_oauth_clients_pkey"),
    )
    op.add_column("mcp_tokens", sa.Column("oauth_client_id", sa.Text(), nullable=True))
    op.add_column(
        "mcp_tokens", sa.Column("access_prefix", sa.String(length=16), nullable=True)
    )
    op.add_column(
        "mcp_tokens", sa.Column("access_hash", sa.String(length=64), nullable=True)
    )
    op.add_column(
        "mcp_tokens",
        sa.Column("access_expires_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_foreign_key(
        "mcp_tokens_oauth_client_id_fkey",
        "mcp_tokens",
        "mcp_oauth_clients",
        ["oauth_client_id"],
        ["client_id"],
        ondelete="RESTRICT",
    )
    op.create_unique_constraint(
        "mcp_tokens_access_prefix_key", "mcp_tokens", ["access_prefix"]
    )
    op.create_check_constraint(
        "ck_mcp_tokens_oauth_columns_together",
        "mcp_tokens",
        "(oauth_client_id IS NULL) = (access_prefix IS NULL)"
        " AND (access_prefix IS NULL) = (access_hash IS NULL)"
        " AND (access_hash IS NULL) = (access_expires_at IS NULL)",
    )
