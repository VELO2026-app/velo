# =============================================================================
# VELO Backend -- Tests: BE-325 -- the AI clients' connections, comms'
# =============================================================================
#
# telegram_id band: 80190-80199 (of BE-325's 80180-80219). Every test has
# its own ids.
#
# app/modules/mcp/connections.py and the "AI connections" endpoints
# (mcp/router.py): the list shows comms' live connections beside the
# personal tokens, one row per client; the revoke takes either; the account
# reset revokes them all first. comms is faked at its comms_request seam
# (tests/comms_tokens.py FakeConnections), checked against comms' contract
# by the suite's guard.
#
# Coverage:
#   - the list: a client's grants joined into one row (rights, earliest
#     grant, latest refresh), the row's id stable, the name's fallbacks,
#     sorted among the personal tokens, every page walked, none at all;
#   - comms not answering: the list, a connection's revoke and the account
#     reset are 502 comms_unavailable, the reset changing nothing;
#   - the revoke: the client's connections revoked in comms, a repeat 404
#     (the change of behaviour BE-325 names), someone else's the same 404,
#     a personal token's revoke not asking comms;
#   - the account reset: every connection, every client, revoked in comms.
# =============================================================================

from collections.abc import AsyncGenerator
from typing import Any
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_session_factory
from app.modules.mcp.connections import (
    CONNECTION_NAMESPACE,
    CONNECTIONS_PATH,
    connection_id,
)
from app.modules.mcp.models import McpToken
from tests import comms_shapes
from tests.comms_tokens import (
    CLIENT_ID,
    FakeConnections,
    install_fake_connections,
)
from tests.helpers import auth_headers, full_cleanup_range, login_user

_TID_MIN = 80190
_TID_MAX = 80199

TOKENS_URL = "/api/v1/users/me/mcp-tokens"
REVOKE_URL = TOKENS_URL + "/{row_id}/revoke"
OTHER_CLIENT = "https://chat.other.invalid/oauth/client.json"

_ITEM_KEYS = {
    "id",
    "kind",
    "name",
    "prefix",
    "scopes",
    "created_at",
    "last_used_at",
    "revoked_at",
}


@pytest.fixture(autouse=True)
async def cleanup(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    await full_cleanup_range(db_session, _TID_MIN, _TID_MAX, delete_users=True)
    await db_session.commit()
    yield
    await full_cleanup_range(db_session, _TID_MIN, _TID_MAX, delete_users=True)
    await db_session.commit()


@pytest.fixture(autouse=True)
def comms(monkeypatch: pytest.MonkeyPatch) -> FakeConnections:
    return install_fake_connections(monkeypatch)


async def _person(client: AsyncClient, tid: int) -> tuple[str, dict]:
    auth = await login_user(client, telegram_id=tid, first_name="Ученик")
    return auth["user"]["id"], auth_headers(auth["session_token"])


def _grant(client_id: str = CLIENT_ID, **fields: Any) -> dict:
    return comms_shapes.connection(client_id=client_id, **fields)


async def _items(client: AsyncClient, headers: dict) -> list[dict]:
    resp = await client.get(TOKENS_URL, headers=headers)
    assert resp.status_code == 200, resp.text
    return resp.json()["items"]


# ---------------------------------------------------------------------------
# The list
# ---------------------------------------------------------------------------


async def test_a_clients_grants_are_one_row_among_the_tokens(
    client: AsyncClient, comms: FakeConnections
) -> None:
    user_id, headers = await _person(client, 80190)
    token = (
        await client.post(TOKENS_URL, json={"name": "дома"}, headers=headers)
    ).json()["item"]
    comms.items[user_id] = [
        # Two grants of one client (two of its accounts), newest first as
        # comms lists them; a right velo does not know in the second.
        _grant(
            scopes=["read", "diary:write", "admin"],
            created_at="2026-09-10T10:00:00+00:00",
            refreshed_at="2026-09-20T10:00:00+00:00",
        ),
        _grant(
            OTHER_CLIENT,
            client_name=None,
            scopes=["bookings:write"],
            created_at="2026-10-01T10:00:00+00:00",
            refreshed_at="2026-10-01T10:00:00+00:00",
        ),
        _grant(
            scopes=["read"],
            created_at="2026-09-01T10:00:00+00:00",
            refreshed_at="2026-09-25T10:00:00+00:00",
        ),
    ]

    items = await _items(client, headers)
    # Newest first, the personal token (minted now) among them.
    assert [i["id"] for i in items] == [
        token["id"],
        str(connection_id(OTHER_CLIENT)),
        str(connection_id(CLIENT_ID)),
    ]
    assert all(set(i) == _ITEM_KEYS for i in items)
    assert items[0]["kind"] == "personal" and items[0]["prefix"]

    other, claude = items[1], items[2]
    assert claude == {
        "id": str(connection_id(CLIENT_ID)),
        "kind": "oauth",
        "name": "Claude",
        "prefix": None,
        # The rights of both grants, in the canonical order; `admin` dropped.
        "scopes": ["read", "diary:write"],
        "created_at": "2026-09-01T10:00:00Z",
        "last_used_at": "2026-09-25T10:00:00Z",
        "revoked_at": None,
    }
    assert other["name"] == "chat.other.invalid"  # no name: the host
    assert other["scopes"] == ["bookings:write"]

    # The same client, the same id, every time.
    assert [i["id"] for i in await _items(client, headers)] == [i["id"] for i in items]
    assert connection_id(CLIENT_ID) == connection_id(CLIENT_ID)
    assert UUID("6f3b0e9a-1c52-5d0e-9b6e-be3250c0ae11") == CONNECTION_NAMESPACE


@pytest.mark.parametrize(
    ("client_id", "client_name", "shown"),
    [
        (CLIENT_ID, "  ", "claude.ai"),  # a blank name: the host
        ("urn:velo:suite-client", None, "urn:velo:suite-client"),  # no host
    ],
)
async def test_a_name_falls_back_to_the_host_then_to_the_address(
    client: AsyncClient,
    comms: FakeConnections,
    client_id: str,
    client_name: str | None,
    shown: str,
) -> None:
    user_id, headers = await _person(client, 80191)
    comms.items[user_id] = [_grant(client_id, client_name=client_name)]
    [row] = await _items(client, headers)
    assert row["name"] == shown


async def test_every_page_of_comms_is_walked(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    user_id, headers = await _person(client, 80192)
    pages = {
        None: ([_grant("https://a.invalid/c", client_name=None)], "p2"),
        "p2": ([_grant("https://b.invalid/c", client_name=None)], "p3"),
        "p3": ([_grant("https://c.invalid/c", client_name=None)], None),
    }
    asked: list[dict] = []

    async def paged(method: str, path: str, **kwargs: Any) -> Any:
        assert (method, path) == ("GET", CONNECTIONS_PATH)
        asked.append(kwargs["params"])
        items, cursor = pages[kwargs["params"].get("cursor")]
        return {"items": items, "next_cursor": cursor}

    monkeypatch.setattr("app.modules.mcp.connections.comms_request", paged)
    assert {i["name"] for i in await _items(client, headers)} == {
        "a.invalid",
        "b.invalid",
        "c.invalid",
    }
    assert asked == [
        {"recipient_id": user_id, "limit": 100},
        {"recipient_id": user_id, "limit": 100, "cursor": "p2"},
        {"recipient_id": user_id, "limit": 100, "cursor": "p3"},
    ]


async def test_no_token_and_no_connection_is_an_empty_list(
    client: AsyncClient,
) -> None:
    _, headers = await _person(client, 80193)
    body = (await client.get(TOKENS_URL, headers=headers)).json()
    assert body["items"] == []
    assert set(body) == {"items", "oauth_connect_available", "scope_labels"}


async def test_comms_down_the_list_is_502_comms_unavailable(
    client: AsyncClient, comms: FakeConnections
) -> None:
    """A list without the connections would read "you have none"."""
    _, headers = await _person(client, 80193)
    await client.post(TOKENS_URL, json={"name": "t"}, headers=headers)
    comms.down = True
    resp = await client.get(TOKENS_URL, headers=headers)
    assert resp.status_code == 502
    assert resp.json()["error"] == "comms_unavailable"


# ---------------------------------------------------------------------------
# The revoke
# ---------------------------------------------------------------------------


async def test_revoking_a_connection_revokes_its_client_and_a_repeat_is_404(
    client: AsyncClient, comms: FakeConnections
) -> None:
    user_id, headers = await _person(client, 80194)
    comms.items[user_id] = [
        _grant(scopes=["read"]),
        _grant(scopes=["diary:write"]),
        _grant(OTHER_CLIENT),
    ]
    row_id = str(connection_id(CLIENT_ID))

    resp = await client.post(REVOKE_URL.format(row_id=row_id), headers=headers)
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["id"] == row_id and body["kind"] == "oauth"
    assert body["revoked_at"] is not None and body["prefix"] is None
    assert comms.revokes == [{"recipient_id": user_id, "client_id": CLIENT_ID}]
    # Both grants of the client went; the other client stays.
    assert [i["id"] for i in await _items(client, headers)] == [
        str(connection_id(OTHER_CLIENT))
    ]

    # BE-325: a second revoke finds no live row -- the 404 of anything
    # unknown, and comms is not asked again.
    again = await client.post(REVOKE_URL.format(row_id=row_id), headers=headers)
    unknown = await client.post(REVOKE_URL.format(row_id=uuid4()), headers=headers)
    assert again.status_code == unknown.status_code == 404
    assert again.json() == unknown.json()
    assert again.json()["error"] == "mcp_token_not_found"
    assert len(comms.revokes) == 1


async def test_someone_elses_connection_is_the_same_404(
    client: AsyncClient, comms: FakeConnections
) -> None:
    owner, _ = await _person(client, 80195)
    _, headers = await _person(client, 80196)
    comms.items[owner] = [_grant()]
    resp = await client.post(
        REVOKE_URL.format(row_id=connection_id(CLIENT_ID)), headers=headers
    )
    assert resp.status_code == 404
    assert comms.revokes == []
    assert len(comms.items[owner]) == 1


async def test_a_personal_token_is_revoked_without_comms_and_an_unknown_row_needs_it(
    client: AsyncClient, comms: FakeConnections
) -> None:
    """A personal token is velo's: comms down changes nothing for it. A row
    velo does not hold may be a connection: with comms down that cannot be
    known -- 502, not 404."""
    _, headers = await _person(client, 80197)
    item = (await client.post(TOKENS_URL, json={"name": "t"}, headers=headers)).json()[
        "item"
    ]
    comms.down = True
    resp = await client.post(REVOKE_URL.format(row_id=item["id"]), headers=headers)
    assert resp.status_code == 200 and resp.json()["revoked_at"] is not None
    unknown = await client.post(REVOKE_URL.format(row_id=uuid4()), headers=headers)
    assert unknown.status_code == 502
    assert unknown.json()["error"] == "comms_unavailable"
    assert comms.revokes == []


async def test_comms_down_a_connections_revoke_is_502(
    client: AsyncClient, comms: FakeConnections
) -> None:
    user_id, headers = await _person(client, 80197)
    comms.items[user_id] = [_grant()]
    comms.down = True
    resp = await client.post(
        REVOKE_URL.format(row_id=connection_id(CLIENT_ID)), headers=headers
    )
    assert resp.status_code == 502
    assert resp.json()["error"] == "comms_unavailable"


# ---------------------------------------------------------------------------
# The account reset
# ---------------------------------------------------------------------------


async def _live_tokens(user_id: str) -> int:
    async with get_session_factory()() as s:
        rows = (
            await s.execute(
                select(McpToken).where(
                    McpToken.user_id == UUID(user_id), McpToken.revoked_at.is_(None)
                )
            )
        ).scalars()
        return len(list(rows))


async def test_the_account_reset_revokes_every_connection_of_every_client(
    client: AsyncClient, comms: FakeConnections
) -> None:
    user_id, headers = await _person(client, 80198)
    other_id, _ = await _person(client, 80199)
    await client.post(TOKENS_URL, json={"name": "t"}, headers=headers)
    comms.items[user_id] = [_grant(), _grant(OTHER_CLIENT)]
    comms.items[other_id] = [_grant()]

    assert (await client.delete("/api/v1/users/me", headers=headers)).status_code == 204
    # One call, every client (no client_id), this person only.
    assert comms.revokes == [{"recipient_id": user_id}]
    assert comms.items[user_id] == [] and len(comms.items[other_id]) == 1
    assert await _live_tokens(user_id) == 0


async def test_comms_down_the_account_reset_is_refused_and_changes_nothing(
    client: AsyncClient, comms: FakeConnections
) -> None:
    user_id, headers = await _person(client, 80198)
    await client.patch(
        "/api/v1/users/me", json={"onboarding_completed": True}, headers=headers
    )
    await client.post(TOKENS_URL, json={"name": "t"}, headers=headers)
    comms.down = True

    resp = await client.delete("/api/v1/users/me", headers=headers)
    assert resp.status_code == 502
    assert resp.json()["error"] == "comms_unavailable"
    # Nothing was written: the session the request came with still works,
    # onboarding stays done, the personal token stays live.
    me = await client.get("/api/v1/users/me", headers=headers)
    assert me.status_code == 200
    assert me.json()["onboarding_completed"] is True
    assert await _live_tokens(user_id) == 1
