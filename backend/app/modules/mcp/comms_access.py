# =============================================================================
# VELO Backend -- an AI client's access token, comms' (BE-325)
# =============================================================================
#
# The authorization server of the AI clients is comms 4.6's comms-auth
# (auth.<domain>): the person signs in and grants rights on comms' page,
# comms keeps the connection and signs its access tokens. /mcp is the
# resource server; this module checks such a token, every call, by itself
# -- comms is asked for its keys, never for a token (comms
# deploy/contract/openapi.json, GET /api/v1/oauth/keys: "HOW THE PRODUCT'S
# MCP CHECKS AN ACCESS TOKEN").
#
# THE TOKEN: a JWT signed ES256. Refused unless ALL of:
#   - the header's `alg` is ES256 (none, HS256 -- a public key used as a
#     secret --, RS256: refused before any key is looked at) and it names a
#     `kid`;
#   - the signature verifies with the key of that `kid`;
#   - `iss` is settings.auth_issuer: OAUTH_ISSUER without its trailing `/`
#     (comms app/auth.py _issuer);
#   - `aud` is settings.mcp_resource_url, OAUTH_RESOURCE_URL exactly (a
#     list must hold it);
#   - `exp` is in the future, no leeway: comms and velo share a box's clock;
#   - `iat`, `sub`, `client_id` are there; `sub` is the id of a person of
#     velo who is active.
# `scope` is the rights granted, separated by spaces: the ones velo knows
# (McpScope) are kept, an unknown one dropped. None left -- the door still
# opens, and every tool refuses with scope_missing (owner ruling BE-148,
# server.py): a tool runs only when its right is there.
# Every refusal is ONE UnauthorizedError, whatever failed: no oracle. The
# reason goes to the log as a word -- never the token, never a claim.
#
# THE KEYS come from comms' internal API (no egress), kept in the process:
#   - none at the start; the first token loads the set;
#   - a `kid` the set lacks reads it again ONCE, and not more often than
#     settings.mcp_comms_keys_refresh_seconds per process -- else forged
#     `kid`s would make every call a call to comms; a `kid` still unknown
#     is a refusal;
#   - comms not answering the read: the set held stays; with none held at
#     all the token cannot be judged -- KeysUnavailableError, which the gate
#     answers 503 with Retry-After (a 401 would send the client to sign in
#     again for nothing);
#   - the set holds comms' current key, its next and each previous one
#     while it may still verify a token: a change of keys is a new `kid`,
#     one read.
# An access token is never revoked before its `exp` (10 minutes): a
# connection revoked in comms gets no new one, the last works out its time
# -- comms' contract, not a gap of velo's.
# =============================================================================

import asyncio
import hashlib
import time
from dataclasses import dataclass
from typing import Any, NoReturn
from uuid import UUID

import jwt
import structlog
from fastapi import HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.comms import comms_request
from app.core.config import settings
from app.core.exceptions import UnauthorizedError
from app.modules.mcp.models import McpScope
from app.modules.users.models import User

logger = structlog.get_logger()

ALGORITHM = "ES256"
KEYS_PATH = "/api/v1/oauth/keys"
_REQUIRED_CLAIMS = ["exp", "iat", "iss", "aud", "sub", "client_id"]
_KNOWN_SCOPES = {s.value: s for s in McpScope}


class KeysUnavailableError(Exception):
    """No key set is held and comms did not give one: the token cannot be
    judged either way."""


@dataclass(frozen=True)
class CommsAccess:
    """A comms access token that passed, and whose it is."""

    user: User
    client_id: str
    scopes: frozenset[McpScope]

    @property
    def budget_id(self) -> str:
        """The rate budget of this person's connection of this client. The
        token names no connection (comms' claims: iss aud sub client_id
        scope iat exp jti), and `jti` changes every 10 minutes -- a budget
        by it would reset with every token. The client's address goes in
        hashed: it is public, but long."""
        digest = hashlib.sha256(self.client_id.encode("utf-8")).hexdigest()[:16]
        return f"oauth:{self.user.id}:{digest}"


def looks_like_jwt(raw: str) -> bool:
    """Three non-empty parts separated by dots -- the form a JWT takes. The
    gate's way to tell a comms token from a personal one (velo_pat_...),
    nothing more: what is inside is judged by verify_comms_token."""
    parts = raw.split(".")
    return len(parts) == 3 and all(parts)


def _refuse(reason: str) -> NoReturn:
    logger.info("mcp_comms_token_rejected", reason=reason)
    raise UnauthorizedError("Invalid token")


# ---------------------------------------------------------------------------
# The keys
# ---------------------------------------------------------------------------


class _KeySet:
    """The keys of comms-auth held by this process (module header)."""

    def __init__(self) -> None:
        self.keys: dict[str, Any] = {}
        self.loaded = False
        self.read_at: float | None = None
        self.lock = asyncio.Lock()

    def reset(self) -> None:
        self.keys, self.loaded, self.read_at = {}, False, None


KEYS = _KeySet()


async def _read_keys() -> dict[str, Any]:
    """comms' published keys, by kid; only those of ES256 on P-256. A key
    of another form is left out, not refused: the set may grow kinds velo
    does not verify."""
    try:
        answer = await comms_request("GET", KEYS_PATH)
    except HTTPException as exc:
        raise KeysUnavailableError from exc
    if not isinstance(answer, dict) or not isinstance(answer.get("keys"), list):
        raise KeysUnavailableError
    keys: dict[str, Any] = {}
    for jwk in answer["keys"]:
        if not (
            isinstance(jwk, dict)
            and jwk.get("kty") == "EC"
            and jwk.get("crv") == "P-256"
            and jwk.get("alg") == ALGORITHM
            and isinstance(jwk.get("kid"), str)
            and jwk["kid"]
        ):
            continue
        try:
            keys[jwk["kid"]] = jwt.PyJWK(jwk, algorithm=ALGORITHM).key
        except jwt.PyJWTError:
            continue
    return keys


async def _key(kid: str) -> Any:
    """The key of `kid`, reading the set again at most once per interval.
    Refuses an unknown kid; KeysUnavailableError when no set is held and
    comms gives none."""
    if kid in KEYS.keys:
        return KEYS.keys[kid]
    async with KEYS.lock:
        if kid in KEYS.keys:  # another call read it meanwhile
            return KEYS.keys[kid]
        now = time.monotonic()
        if (
            KEYS.read_at is not None
            and now - KEYS.read_at < settings.mcp_comms_keys_refresh_seconds
        ):
            # Read a moment ago: no second read. Nothing held at all yet --
            # comms did not answer that read -- cannot judge the token.
            if not KEYS.loaded:
                raise KeysUnavailableError
            _refuse("unknown_kid")
        KEYS.read_at = now
        try:
            KEYS.keys = await _read_keys()
            KEYS.loaded = True
        except KeysUnavailableError:
            logger.warning("mcp_comms_keys_unavailable", held=len(KEYS.keys))
            if not KEYS.loaded:
                raise
        if kid not in KEYS.keys:
            _refuse("unknown_kid")
        return KEYS.keys[kid]


# ---------------------------------------------------------------------------
# The token
# ---------------------------------------------------------------------------


async def verify_comms_token(raw: str, session: AsyncSession) -> CommsAccess:
    """A comms access token -> who and what, or UnauthorizedError;
    KeysUnavailableError when it cannot be judged (module header). Reads
    the person; writes nothing."""
    try:
        header = jwt.get_unverified_header(raw)
    except jwt.PyJWTError:
        _refuse("malformed")
    if header.get("alg") != ALGORITHM:
        _refuse("algorithm")
    kid = header.get("kid")
    if not isinstance(kid, str) or not kid:
        _refuse("no_kid")

    key = await _key(kid)
    try:
        claims = jwt.decode(
            raw,
            key,
            algorithms=[ALGORITHM],
            audience=settings.mcp_resource_url,
            issuer=settings.auth_issuer,
            leeway=0,
            options={"require": _REQUIRED_CLAIMS},
        )
    except jwt.ExpiredSignatureError:
        _refuse("expired")
    except jwt.InvalidAudienceError:
        _refuse("audience")
    except jwt.InvalidIssuerError:
        _refuse("issuer")
    except jwt.MissingRequiredClaimError:
        _refuse("missing_claim")
    except jwt.PyJWTError:
        _refuse("signature_or_form")

    client_id = claims["client_id"]
    if not isinstance(client_id, str) or not client_id:
        _refuse("client_id")
    try:
        person = UUID(str(claims["sub"]))
    except ValueError:
        _refuse("subject")
    user = await session.get(User, person)
    if user is None:
        _refuse("unknown_subject")
    if not user.is_active:
        _refuse("user_inactive")

    scope = claims.get("scope")
    granted = scope.split() if isinstance(scope, str) else []
    return CommsAccess(
        user=user,
        client_id=client_id,
        scopes=frozenset(_KNOWN_SCOPES[s] for s in granted if s in _KNOWN_SCOPES),
    )
