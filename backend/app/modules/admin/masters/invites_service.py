# =============================================================================
# VELO Backend -- Master invites: issue, list, revoke (Batch-INVITE, BE-298)
# =============================================================================
#
# The link's row and its states: masters/invite_models.py. The claim -- the
# one other writer of the row -- is the person's: masters/service.py
# claim_master_invite.
#
# SESSION RULES: no commit (P-01).
# =============================================================================

import secrets
from datetime import UTC, datetime, timedelta
from uuid import UUID

import structlog
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.core.app_links import MASTER_INVITE, invite_url
from app.core.audit import record_audit
from app.core.config import settings
from app.core.exceptions import ConflictError, NotFoundError, VeloError
from app.core.instance_settings import read_instance_settings
from app.modules.admin.masters.schemas import (
    AdminMasterInvite,
    AdminMasterInvitesPage,
    InviteMasterResponse,
)
from app.modules.masters.invite_models import LINK_TAIL, MasterInvite
from app.modules.masters.service import invite_token_hash
from app.modules.users.helpers import display_name
from app.modules.users.models import User

logger = structlog.get_logger()


async def issue_master_invite(
    admin: User, session: AsyncSession,
) -> InviteMasterResponse:
    """Issue a generic one-time master invite link.

    No target: the link works for any signed-in opener until it is opened
    once, revoked, or its time comes -- master_invite_ttl_seconds of the
    instance's settings at this issue (BE-44, BE-360; a later change does not
    move it). Only the token's sha256 and its tail are kept; the token itself
    is in the answered link alone -- the /i/ page of core/app_links.py, which
    opens the claim in Telegram.

    Raises:
        VeloError 503 (bot_url_not_configured): telegram_bot_url unset --
            nothing is written.
    """
    if not settings.telegram_bot_url:
        raise VeloError(
            message="telegram_bot_url is not configured",
            code="bot_url_not_configured",
            status_code=503,
        )
    ttl = (await read_instance_settings(session)).master_invite_ttl_seconds
    token = secrets.token_urlsafe(32)
    issued_at = datetime.now(UTC)
    invite = MasterInvite(
        token_hash=invite_token_hash(token),
        link_tail=token[-LINK_TAIL:],
        issued_by_user_id=admin.id,
        issued_at=issued_at,
        expires_at=issued_at + timedelta(seconds=ttl),
    )
    session.add(invite)
    await session.flush()
    # The token itself is never logged and never in the audit.
    await _audit("master_invite_issued", invite.id, admin, session)
    return InviteMasterResponse(
        invite_link=invite_url(MASTER_INVITE, token), issued_at=issued_at,
    )


async def _audit(
    event: str, invite_id: UUID, admin: User, session: AsyncSession,
) -> None:
    await record_audit(
        event=event,
        actor_id=admin.id,
        actor_type="admin",
        target_type="master_invite",
        target_id=invite_id,
        session=session,
    )
    logger.info(event, invite_id=str(invite_id), admin_id=str(admin.id))


def _status(invite: MasterInvite, now: datetime) -> str:
    if invite.used_at is not None:
        return "used"
    if invite.revoked_at is not None:
        return "revoked"
    return "active" if invite.expires_at > now else "expired"


def _with_people():
    issuer, opener = aliased(User), aliased(User)
    return (
        select(
            MasterInvite,
            issuer.id,
            issuer.first_name,
            issuer.last_name,
            opener.id,
            opener.first_name,
            opener.last_name,
        )
        .outerjoin(issuer, issuer.id == MasterInvite.issued_by_user_id)
        .outerjoin(opener, opener.id == MasterInvite.used_by_user_id)
    )


def _response(row, now: datetime) -> AdminMasterInvite:
    invite, issuer, issuer_first, issuer_last, opener, first, last = row
    return AdminMasterInvite(
        id=invite.id,
        link_tail=invite.link_tail,
        status=_status(invite, now),
        issued_by_name=(
            None if issuer is None else display_name(issuer_first, issuer_last)
        ),
        issued_at=invite.issued_at,
        expires_at=invite.expires_at,
        used_by_name=None if opener is None else display_name(first, last),
        used_at=invite.used_at,
        revoked_at=invite.revoked_at,
    )


async def list_master_invites(
    session: AsyncSession, *, limit: int, offset: int,
) -> AdminMasterInvitesPage:
    """Every issued link, in any state, newest first."""
    now = datetime.now(UTC)
    total = (await session.execute(select(func.count(MasterInvite.id)))).scalar_one()
    rows = (
        await session.execute(
            _with_people()
            .order_by(MasterInvite.issued_at.desc(), MasterInvite.id.desc())
            .limit(limit)
            .offset(offset)
        )
    ).all()
    return AdminMasterInvitesPage(
        items=[_response(row, now) for row in rows],
        total=total,
        limit=limit,
        offset=offset,
    )


async def revoke_master_invite(
    invite_id: UUID, admin: User, session: AsyncSession,
) -> AdminMasterInvite:
    """Switch an active link off: opened after, it is invite_invalid.

    One conditional UPDATE: of a revocation and a claim at once the second
    waits for the row and finds its condition false (invite_models.py).

    Raises:
        NotFoundError (invite_not_found): no such link.
        ConflictError (invite_closed): used, revoked or expired already.
    """
    now = datetime.now(UTC)
    revoked = await session.scalar(
        update(MasterInvite)
        .where(
            MasterInvite.id == invite_id,
            MasterInvite.used_at.is_(None),
            MasterInvite.revoked_at.is_(None),
            MasterInvite.expires_at > now,
        )
        .values(revoked_at=now, revoked_by_user_id=admin.id)
        .returning(MasterInvite.id)
    )
    if revoked is None:
        known = await session.scalar(
            select(MasterInvite.id).where(MasterInvite.id == invite_id)
        )
        if known is None:
            raise NotFoundError("Invite not found", code="invite_not_found")
        raise ConflictError(
            "Invite is used, revoked or expired", code="invite_closed",
        )
    await _audit("master_invite_revoked", invite_id, admin, session)
    row = (
        await session.execute(
            _with_people()
            .where(MasterInvite.id == invite_id)
            .execution_options(populate_existing=True)
        )
    ).one()
    return _response(row, now)
