# =============================================================================
# VELO Backend -- a person's AI-client connections, comms' (BE-325)
# =============================================================================
#
# A connection is granted on comms' page and kept by comms (comms-auth,
# comms 4.6). The "AI connections" screen shows them beside the personal
# tokens and revokes them with the same button; velo asks comms (comms
# deploy/contract/openapi.json):
#   GET  /api/v1/oauth/connections?recipient_id=   -- the live ones, newest
#        first, paged;
#   POST /api/v1/oauth/connections/revoke          -- every connection of the
#        person to the client named, or to every client without one.
#
# ONE ROW PER CLIENT. comms keeps a connection per grant (two accounts of
# one client may connect one person twice) and revokes by the client, all of
# them at once. So the list shows one row per client: its rights joined, the
# earliest grant, the latest refresh. A row needs an id for the screen's
# revoke (POST .../{id}/revoke, a UUID) and comms gives a connection none:
# the row's id is uuid5(CONNECTION_NAMESPACE, client_id) -- the same client,
# the same id, every time; the revoke finds the client by it among the
# person's live connections.
#
# WHAT IS GONE FROM THE LIST: a revoked connection. comms lists the live
# ones only, so a revocation takes the row out (a personal token stays,
# revoked, as before). A second revoke of the same connection finds no row:
# 404, the answer for anything unknown (BE-325 gate, a change of behaviour).
#
# comms NOT ANSWERING: the list, the revoke and the account reset that
# revokes them all answer 502 comms_unavailable -- a timeout (comms_request's
# 504) too: a list without the connections would read "you have none", a
# reset without their revocation would leave them working (BE-325 gate, 2.4
# and 2.5).
# =============================================================================

from dataclasses import dataclass
from datetime import datetime
from typing import Any
from urllib.parse import urlsplit
from uuid import UUID, uuid5

from fastapi import HTTPException

from app.core.comms import comms_request
from app.core.exceptions import VeloError
from app.modules.mcp.models import McpScope

CONNECTIONS_PATH = "/api/v1/oauth/connections"
REVOKE_PATH = "/api/v1/oauth/connections/revoke"
# The namespace of a connection row's id (module header). A constant: it
# must never change, or every row's id would.
CONNECTION_NAMESPACE = UUID("6f3b0e9a-1c52-5d0e-9b6e-be3250c0ae11")
# comms' page size is its own; velo walks the pages to the end.
_PAGE = 100


@dataclass(frozen=True)
class Connection:
    """One client's connections of a person, joined (module header)."""

    id: UUID
    client_id: str
    name: str
    scopes: list[McpScope]
    created_at: datetime
    last_used_at: datetime


async def _comms(method: str, path: str, **kwargs: Any) -> Any:
    """comms_request, its failure as the one refusal (module header)."""
    try:
        return await comms_request(method, path, **kwargs)
    except HTTPException as exc:
        if exc.status_code < 500:
            raise
        raise VeloError(
            "The AI connections service is unavailable",
            code="comms_unavailable",
            status_code=502,
        ) from exc


def connection_id(client_id: str) -> UUID:
    return uuid5(CONNECTION_NAMESPACE, client_id)


def _name(item: dict[str, Any]) -> str:
    """The client's name from its document, else the host of its address,
    else the address itself."""
    name = item.get("client_name")
    if isinstance(name, str) and name.strip():
        return name.strip()
    host = urlsplit(item["client_id"]).hostname
    return host or item["client_id"]


async def _live(user_id: UUID) -> list[dict[str, Any]]:
    """Every live connection of the person, all pages."""
    items: list[dict[str, Any]] = []
    cursor: str | None = None
    while True:
        params: dict[str, Any] = {"recipient_id": str(user_id), "limit": _PAGE}
        if cursor is not None:
            params["cursor"] = cursor
        page = await _comms("GET", CONNECTIONS_PATH, params=params)
        items.extend(page["items"])
        cursor = page.get("next_cursor")
        if not cursor:
            return items


async def list_connections(user_id: UUID) -> list[Connection]:
    """The person's connections, one row per client, newest grant first."""
    by_client: dict[str, list[dict[str, Any]]] = {}
    for item in await _live(user_id):
        by_client.setdefault(item["client_id"], []).append(item)
    known = {s.value: s for s in McpScope}
    rows = []
    for client_id, grants in by_client.items():
        granted = {s for g in grants for s in g["scopes"]}
        rows.append(
            Connection(
                id=connection_id(client_id),
                client_id=client_id,
                name=_name(grants[0]),
                scopes=[known[s] for s in known if s in granted],
                created_at=min(datetime.fromisoformat(g["created_at"]) for g in grants),
                last_used_at=max(
                    datetime.fromisoformat(g["refreshed_at"]) for g in grants
                ),
            )
        )
    return sorted(rows, key=lambda r: r.created_at, reverse=True)


async def revoke_connection(user_id: UUID, row_id: UUID) -> Connection | None:
    """Revoke the person's connections of the client whose row is `row_id`;
    the row as it was, or None when the person has no such live row."""
    for row in await list_connections(user_id):
        if row.id == row_id:
            await _comms(
                "POST",
                REVOKE_PATH,
                json={"recipient_id": str(user_id), "client_id": row.client_id},
            )
            return row
    return None


async def revoke_all_connections(user_id: UUID) -> int:
    """Revoke every connection of the person, every client: how many comms
    revoked. comms not answering: 502 comms_unavailable, and the caller's
    whole operation is refused (BE-325 gate, 2.4)."""
    answer = await _comms(
        "POST", REVOKE_PATH, json={"recipient_id": str(user_id)}
    )
    return int(answer["revoked"])
