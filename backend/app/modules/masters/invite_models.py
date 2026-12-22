# =============================================================================
# VELO Backend -- Master invites: the one-time links into the application form
# (BE-298)
# =============================================================================
#
# One row per link an admin issued. The link is for whoever opens it first;
# opening it leads to the application form and makes nobody a master.
#
# token_hash: sha256 of the link's token -- the token itself is nowhere but
#   in the link the issue answered with.
# link_tail: the token's last LINK_TAIL characters, in the open: how the admin
#   tells his links apart. The token is 43 characters of base64url (256 bits);
#   what is left secret is 37 of them, some 220 bits.
# expires_at: from the instance's setting master_invite_ttl_seconds at the
#   issue (BE-360); a later change of the setting does not move it.
#
# STATUS IS NOT STORED: used -- used_at; revoked -- revoked_at; expired --
#   neither, and expires_at has come; active -- the rest. A stored word would
#   be wrong the moment a link expires.
# USED AND REVOKED NEVER BOTH (CHECK): the claim and the revocation are each
#   one conditional UPDATE of the row (masters/service.py claim_master_invite,
#   admin/masters/invites_service.py revoke_master_invite), so of two at once
#   the second finds its condition false.
#
# The three people are SET NULL: a link's history outlives an account.
# =============================================================================

from datetime import datetime
from uuid import UUID

from sqlalchemy import CheckConstraint, DateTime, ForeignKey, Index, String, func
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base
from app.core.mixins import UUIDMixin

LINK_TAIL = 6


class MasterInvite(UUIDMixin, Base):
    """One issued invite link (module header)."""

    __tablename__ = "master_invites"
    __table_args__ = (
        CheckConstraint(
            "used_at IS NULL OR revoked_at IS NULL",
            name="ck_master_invites_used_or_revoked",
        ),
        Index("uq_master_invites_token_hash", "token_hash", unique=True),
    )

    token_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    link_tail: Mapped[str] = mapped_column(String(LINK_TAIL), nullable=False)

    issued_by_user_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"),
    )
    issued_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False,
    )
    expires_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False,
    )

    used_by_user_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), default=None,
    )
    used_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), default=None,
    )

    revoked_by_user_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), default=None,
    )
    revoked_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), default=None,
    )
