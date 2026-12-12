# =============================================================================
# VELO Backend -- the "AI connections" endpoints for the app (BE-138, BE-325)
# =============================================================================
#
#   POST /api/v1/users/me/mcp-tokens                  -- mint; the token, once
#   GET  /api/v1/users/me/mcp-tokens                  -- list, never a secret
#   POST /api/v1/users/me/mcp-tokens/{token_id}/revoke -- revoke own
#
# The list holds two kinds of row (BE-325): the personal tokens the student
# minted here, and the connections their AI clients were granted on comms'
# page (app/modules/mcp/connections.py -- one row per client). The revoke
# takes either: a personal token by its id (idempotent, as before), a
# connection by its row's id (comms revokes it; a second revoke finds no
# live row -> 404). comms not answering -> 502 comms_unavailable
# (connections.py), for the list and for a connection's revoke.
#
# Any signed-in user mints tokens for themselves (owner ruling: what /mcp
# serves is the student's scenarios, whoever holds the account). A
# deactivated user gets get_current_user's 403 here, as everywhere. On on
# every server (BE-325: the option `mcp` went with the door on everywhere).
#
# Someone else's token or connection is a 404 on revoke, the same 404 as
# none at all, and never appears in the list: existence is not disclosed.
# =============================================================================

from datetime import UTC, datetime
from uuid import UUID

from fastapi import APIRouter, Depends, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db_reader, get_db_session
from app.core.exceptions import NotFoundError
from app.modules.auth.dependencies import get_current_user, get_current_user_write
from app.modules.mcp.connections import Connection, list_connections, revoke_connection
from app.modules.mcp.models import McpScope, McpToken, McpTokenKind, scope_label
from app.modules.mcp.schemas import (
    McpScopeLabel,
    McpTokenCreate,
    McpTokenCreated,
    McpTokenItem,
    McpTokenListResponse,
)
from app.modules.mcp.service import (
    create_mcp_token,
    list_mcp_tokens,
    revoke_mcp_token,
)
from app.modules.users.models import User

router = APIRouter(prefix="/api/v1/users/me/mcp-tokens", tags=["mcp"])


def _token_item(row: McpToken) -> McpTokenItem:
    return McpTokenItem(
        id=row.id,
        kind=McpTokenKind.PERSONAL,
        name=row.name,
        prefix=row.prefix,
        scopes=[McpScope(s) for s in row.scopes],
        created_at=row.created_at,
        last_used_at=row.last_used_at,
        revoked_at=row.revoked_at,
    )


def _connection_item(
    row: Connection, *, revoked_at: datetime | None = None
) -> McpTokenItem:
    """A connection's row; revoked_at only in the answer of its revoke --
    the list holds live connections alone."""
    return McpTokenItem(
        id=row.id,
        kind=McpTokenKind.OAUTH,
        name=row.name,
        prefix=None,
        scopes=row.scopes,
        created_at=row.created_at,
        last_used_at=row.last_used_at,
        revoked_at=revoked_at,
    )


@router.post(
    "",
    response_model=McpTokenCreated,
    status_code=status.HTTP_201_CREATED,
)
async def create_mcp_token_endpoint(
    body: McpTokenCreate,
    user: User = Depends(get_current_user_write),
    session: AsyncSession = Depends(get_db_session),
) -> McpTokenCreated:
    """Mint a personal token. The response is the only place it ever appears.

    409 mcp_token_limit_reached: the student already holds the maximum of
    live tokens (the instance's settings' mcp_tokens_max_active_per_user).
    409 mcp_token_name_taken: a live token of the student already has this
    name, ignoring case (BE-139).
    """
    token, row = await create_mcp_token(user, body, session)
    return McpTokenCreated(token=token, item=_token_item(row))


@router.get("", response_model=McpTokenListResponse)
async def list_mcp_tokens_endpoint(
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_reader),
) -> McpTokenListResponse:
    """The student's personal tokens, revoked included, and their AI
    clients' connections, newest first; no secret. comms not answering ->
    502 comms_unavailable: a list without the connections would read
    "none"."""
    items = [_token_item(r) for r in await list_mcp_tokens(user, session)]
    items += [_connection_item(c) for c in await list_connections(user.id)]
    items.sort(key=lambda i: (i.created_at, i.id), reverse=True)
    return McpTokenListResponse(
        items=items,
        # Always true (schemas.py says why the field stays).
        oauth_connect_available=True,
        scope_labels=[
            McpScopeLabel(scope=scope, label=scope_label(scope)) for scope in McpScope
        ],
    )


@router.post("/{token_id}/revoke", response_model=McpTokenItem)
async def revoke_mcp_token_endpoint(
    token_id: UUID,
    user: User = Depends(get_current_user_write),
    session: AsyncSession = Depends(get_db_session),
) -> McpTokenItem:
    """Revoke one of the student's own personal tokens or connections.

    A personal token: repeating it is not an error -- an already revoked own
    token comes back as it stands, with its original revoked_at. A
    connection: comms revokes every connection of that client, the row
    comes back with revoked_at now; it is no longer listed, so a repeat is
    the 404.
    404 mcp_token_not_found for anything else.
    """
    try:
        row = await revoke_mcp_token(user, token_id, session)
    except NotFoundError:
        connection = await revoke_connection(user.id, token_id)
        if connection is None:
            raise
        return _connection_item(connection, revoked_at=datetime.now(UTC))
    return _token_item(row)
