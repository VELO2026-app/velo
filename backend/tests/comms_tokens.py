"""comms' access tokens for the suite (BE-325).

An AI client's access token is comms-auth's: a JWT signed ES256 by a key
comms publishes (GET /api/v1/oauth/keys). The suite plays comms with a key of
its own: TEST_KID, its private part here, its public part handed to the
process's key set (app/modules/mcp/comms_access.py KEYS) as if comms had
published it -- or served by a fake of comms' keys read, for the tests of
the reading itself (keys_answer).

A token carries what comms puts in one (comms app/oauth/tokens.py _issue):
iss, aud, sub, client_id, scope, iat, exp, jti. comms_access_token builds a
good one for the test instance's settings; a test of a refusal passes the
claim it bends, or `drop` for the one it takes out.
"""

from __future__ import annotations

import base64
import secrets
import time
from typing import Any
from uuid import UUID

import jwt
from cryptography.hazmat.primitives.asymmetric import ec

from app.core.config import settings
from app.modules.mcp import comms_access
from app.modules.mcp.models import McpScope

TEST_KID = "velo-suite-key-1"
CLIENT_ID = "https://claude.ai/oauth/mcp-oauth-client-metadata"
ALL_SCOPES = [s.value for s in McpScope]

_PRIVATE = ec.generate_private_key(ec.SECP256R1())
# A second key: a signature by a key comms never published.
OTHER_PRIVATE = ec.generate_private_key(ec.SECP256R1())


def _b64(n: int) -> str:
    return base64.urlsafe_b64encode(n.to_bytes(32, "big")).decode().rstrip("=")


def jwk(private: ec.EllipticCurvePrivateKey = _PRIVATE, kid: str = TEST_KID) -> dict:
    """The public part as comms publishes it (openapi.json SigningKey)."""
    numbers = private.public_key().public_numbers()
    return {
        "kty": "EC",
        "crv": "P-256",
        "x": _b64(numbers.x),
        "y": _b64(numbers.y),
        "kid": kid,
        "use": "sig",
        "alg": "ES256",
    }


def keys_answer(*keys: dict) -> dict:
    """comms' answer of GET /api/v1/oauth/keys (openapi.json SigningKeys)."""
    return {"keys": list(keys) if keys else [jwk()]}


def hold_test_key() -> None:
    """The process holds the suite's key, as after a read of comms' set."""
    comms_access.KEYS.keys = {TEST_KID: _PRIVATE.public_key()}
    comms_access.KEYS.loaded = True
    comms_access.KEYS.read_at = time.monotonic()


def comms_access_token(
    user_id: UUID | str,
    *,
    scopes: list[str] | None = None,
    client_id: str = CLIENT_ID,
    private: ec.EllipticCurvePrivateKey = _PRIVATE,
    kid: str | None = TEST_KID,
    algorithm: str = "ES256",
    drop: tuple[str, ...] = (),
    hold: bool = True,
    **claims: Any,
) -> str:
    """A token as comms-auth signs one, good for this instance unless a
    claim is bent (claims=...) or taken out (drop=...). hold: the process
    holds the suite's key first (hold_test_key)."""
    if hold:
        hold_test_key()
    now = int(time.time())
    body: dict[str, Any] = {
        "iss": settings.auth_issuer,
        "aud": settings.mcp_resource_url,
        "sub": str(user_id),
        "client_id": client_id,
        "scope": " ".join(ALL_SCOPES if scopes is None else scopes),
        "iat": now,
        "exp": now + 600,
        "jti": secrets.token_urlsafe(16),
    }
    body.update(claims)
    for name in drop:
        body.pop(name, None)
    headers = {} if kid is None else {"kid": kid}
    return jwt.encode(body, private, algorithm=algorithm, headers=headers)


def budget_id_of(user_id: UUID | str, client_id: str = CLIENT_ID) -> str:
    """The rate budget's key of a person's comms connection of a client
    (comms_access.CommsAccess.budget_id, built the same way here)."""
    import hashlib

    digest = hashlib.sha256(client_id.encode("utf-8")).hexdigest()[:16]
    return f"oauth:{user_id}:{digest}"


class FakeConnections:
    """comms' connections of the AI clients, for the "AI connections"
    endpoints (app/modules/mcp/connections.py), at its comms_request seam.
    `items` per person (recipient_id -> list of comms_shapes.connection),
    every revoke recorded; `down` -- comms does not answer (502)."""

    def __init__(self) -> None:
        self.items: dict[str, list[dict]] = {}
        self.revokes: list[dict] = []
        self.down = False

    async def __call__(self, method: str, path: str, **kwargs: Any) -> Any:
        from fastapi import HTTPException

        from app.modules.mcp.connections import CONNECTIONS_PATH, REVOKE_PATH

        if self.down:
            raise HTTPException(status_code=502, detail="comms is down")
        if method == "GET" and path == CONNECTIONS_PATH:
            person = kwargs["params"]["recipient_id"]
            return {"items": list(self.items.get(person, [])), "next_cursor": None}
        if method == "POST" and path == REVOKE_PATH:
            body = kwargs["json"]
            self.revokes.append(body)
            held = self.items.get(body["recipient_id"], [])
            gone = [i for i in held if body.get("client_id") in (None, i["client_id"])]
            self.items[body["recipient_id"]] = [i for i in held if i not in gone]
            return {"revoked": len(gone)}
        raise AssertionError(f"FakeConnections: no fake for {method} {path}")


def install_fake_connections(monkeypatch) -> FakeConnections:
    fake = FakeConnections()
    monkeypatch.setattr("app.modules.mcp.connections.comms_request", fake)
    return fake
