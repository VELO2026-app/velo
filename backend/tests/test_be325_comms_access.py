# =============================================================================
# VELO Backend -- Tests: BE-325 -- an AI client's access token, comms'
# =============================================================================
#
# telegram_id band: 80180-80189 (BE-325's band is 80180-80219; this file
# holds its first ten). Every test has its own ids.
#
# app/modules/mcp/comms_access.py: the token is a JWT comms-auth signed
# ES256; /mcp checks it by itself with comms' keys, read through comms'
# internal API (GET /api/v1/oauth/keys) and held by the process.
#
# Coverage:
#   - every state of a token, one refusal each, by the reason in the log --
#     and the one answer whatever the reason; the refusals that need no key
#     read none;
#   - what a good token gives: the person, the client, the rights velo
#     knows (repeated, unknown, empty, absent, not a string);
#   - the keys: the first token reads them, once; an unknown kid reads them
#     again once per interval; a change of keys; comms not answering with
#     and without a set held; keys of another form left out; an answer out
#     of shape; two calls meeting on one unknown kid read once;
#   - at the gate: 503 with Retry-After when the token cannot be judged, the
#     one 401 with its WWW-Authenticate for every bad token, and a token
#     with no right opens the door while every tool refuses.
#
# NOT BUILT, deliberately: `exp` at the very second -- the clock cannot be
# held still across encode and decode; a token a second past its `exp`
# (refused, leeway 0) and one valid for a few seconds more (accepted) bound
# it from both sides.
# =============================================================================

import asyncio
import base64
import json
import time
from collections.abc import AsyncGenerator
from typing import Any
from uuid import UUID, uuid4

import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import ec
from fastapi import HTTPException
from httpx import AsyncClient
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession
from structlog.testing import capture_logs

from app.core.config import settings
from app.core.database import get_session_factory
from app.core.exceptions import UnauthorizedError
from app.modules.mcp import comms_access
from app.modules.mcp.comms_access import (
    KEYS,
    KeysUnavailableError,
    verify_comms_token,
)
from app.modules.mcp.models import McpScope
from app.modules.mcp.server import PRM_PATH
from app.modules.users.models import User
from tests.comms_tokens import (
    CLIENT_ID,
    OTHER_PRIVATE,
    TEST_KID,
    budget_id_of,
    comms_access_token,
    jwk,
    keys_answer,
)
from tests.helpers import full_cleanup_range, login_user
from tests.test_mcp_server import _call, _rpc, mcp  # noqa: F401 -- `mcp`: a fixture

_TID_MIN = 80180
_TID_MAX = 80189

# A key comms publishes in a change of keys.
_NEXT_PRIVATE = ec.generate_private_key(ec.SECP256R1())
_NEXT_KID = "velo-suite-key-2"


# ---------------------------------------------------------------------------
# Fixtures and local helpers
# ---------------------------------------------------------------------------


class FakeKeys:
    """comms' GET /api/v1/oauth/keys at comms_access's comms_request seam:
    `answer` as comms gives it, `down` -- comms does not answer, `reads` --
    how many times it was asked, `delay` -- how long an answer takes."""

    def __init__(self) -> None:
        self.answer: Any = keys_answer()
        self.down = False
        self.reads = 0
        self.delay = 0.0

    async def __call__(self, method: str, path: str, **kwargs: Any) -> Any:
        assert (method, path) == ("GET", comms_access.KEYS_PATH), (method, path)
        self.reads += 1
        if self.delay:
            await asyncio.sleep(self.delay)
        if self.down:
            raise HTTPException(status_code=502, detail="comms is down")
        return self.answer


@pytest.fixture(autouse=True)
async def cleanup(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    await full_cleanup_range(db_session, _TID_MIN, _TID_MAX, delete_users=True)
    await db_session.commit()
    yield
    await full_cleanup_range(db_session, _TID_MIN, _TID_MAX, delete_users=True)
    await db_session.commit()


@pytest.fixture(autouse=True)
def keys(monkeypatch: pytest.MonkeyPatch):
    """The process holds no key at the start of a test, and none after it:
    each test sees the reads it causes."""
    KEYS.reset()
    fake = FakeKeys()
    monkeypatch.setattr("app.modules.mcp.comms_access.comms_request", fake)
    yield fake
    KEYS.reset()


async def _person(client: AsyncClient, tid: int) -> UUID:
    auth = await login_user(client, telegram_id=tid, first_name="Ученик")
    return UUID(auth["user"]["id"])


def _token(user_id: UUID | str, **kw: Any) -> str:
    """A token comms-auth would sign, the process holding no key for it."""
    return comms_access_token(user_id, hold=False, **kw)


async def _verify(raw: str):
    async with get_session_factory()() as session:
        return await verify_comms_token(raw, session)


def _body(user_id: UUID | str) -> dict:
    return jwt.decode(_token(user_id), options={"verify_signature": False})


def _with_header(raw: str, **fields: Any) -> str:
    """The token with its header's fields changed."""
    header = jwt.get_unverified_header(raw) | fields
    encoded = base64.urlsafe_b64encode(json.dumps(header).encode()).rstrip(b"=")
    return ".".join([encoded.decode(), *raw.split(".")[1:]])


def _reasons(logs: list[dict]) -> list[str]:
    return [e["reason"] for e in logs if e["event"] == "mcp_comms_token_rejected"]


# ---------------------------------------------------------------------------
# Every state of a token
# ---------------------------------------------------------------------------

# name -> (the token, from the person's id; the reason in the log). Only one
# thing differs from a good token in each.
_REFUSED = {
    "not_a_jwt": (lambda u: "a.b.c", "malformed"),
    "alg_none": (
        lambda u: jwt.encode(
            _body(u), None, algorithm="none", headers={"kid": TEST_KID}
        ),
        "algorithm",
    ),
    "alg_hs256": (
        lambda u: jwt.encode(
            _body(u),
            "a-shared-secret-" * 2,
            algorithm="HS256",
            headers={"kid": TEST_KID},
        ),
        "algorithm",
    ),
    "alg_es384": (
        lambda u: jwt.encode(
            _body(u),
            ec.generate_private_key(ec.SECP384R1()),
            algorithm="ES384",
            headers={"kid": TEST_KID},
        ),
        "algorithm",
    ),
    "no_kid": (lambda u: _token(u, kid=None), "no_kid"),
    "empty_kid": (lambda u: _token(u, kid=""), "no_kid"),
    # PyJWT will not sign one: the header is swapped after signing. PyJWT
    # refuses it when reading the header already (a kid must be a string),
    # so it is `malformed`; the module's own check catches the empty one.
    "kid_not_a_string": (lambda u: _with_header(_token(u), kid=7), "malformed"),
    "unknown_kid": (lambda u: _token(u, kid="never-published"), "unknown_kid"),
    "foreign_signature": (
        lambda u: _token(u, private=OTHER_PRIVATE),
        "signature_or_form",
    ),
    "expired_a_second_ago": (
        lambda u: _token(u, iat=int(time.time()) - 601, exp=int(time.time()) - 1),
        "expired",
    ),
    "issued_in_the_future": (
        lambda u: _token(u, iat=int(time.time()) + 3600, exp=int(time.time()) + 4200),
        "signature_or_form",
    ),
    "issuer_with_trailing_slash": (
        lambda u: _token(u, iss=settings.auth_issuer + "/"),
        "issuer",
    ),
    "issuer_other": (lambda u: _token(u, iss="https://auth.other.invalid"), "issuer"),
    "audience_with_trailing_slash": (
        lambda u: _token(u, aud=settings.mcp_resource_url + "/"),
        "audience",
    ),
    "audience_the_api_origin": (
        lambda u: _token(u, aud=settings.api_origin),
        "audience",
    ),
    "audience_list_without_mcp": (
        lambda u: _token(u, aud=[settings.api_origin]),
        "audience",
    ),
    **{
        f"no_{claim}": (
            (lambda c: lambda u: _token(u, drop=(c,)))(claim),
            "missing_claim",
        )
        for claim in ("exp", "iat", "iss", "aud", "sub", "client_id")
    },
    "client_id_empty": (lambda u: _token(u, client_id=""), "client_id"),
    "client_id_a_number": (lambda u: _token(u, client_id=7), "client_id"),
    "sub_not_a_uuid": (lambda u: _token(u, sub="not-a-uuid"), "subject"),
    "sub_nobody": (lambda u: _token(u, sub=str(uuid4())), "unknown_subject"),
}

# Refused on the header alone: no key is looked at, comms is not asked.
_BEFORE_ANY_KEY = {"malformed", "algorithm", "no_kid"}


@pytest.mark.parametrize("case", sorted(_REFUSED))
async def test_every_bad_token_is_the_one_refusal_with_its_reason(
    client: AsyncClient, keys: FakeKeys, case: str
) -> None:
    build, reason = _REFUSED[case]
    user_id = await _person(client, 80180)
    raw = build(user_id)

    with capture_logs() as logs, pytest.raises(UnauthorizedError) as refused:
        await _verify(raw)
    assert refused.value.message == "Invalid token"
    assert _reasons(logs) == [reason]
    assert keys.reads == (0 if reason in _BEFORE_ANY_KEY else 1)
    # The log names a reason, never the token or a piece of it.
    blob = repr(logs)
    for form in (raw, *[part for part in raw.split(".") if len(part) > 8]):
        assert form not in blob


async def test_an_inactive_person_is_refused_and_an_active_one_is_not(
    client: AsyncClient,
) -> None:
    user_id = await _person(client, 80181)
    raw = _token(user_id)
    assert (await _verify(raw)).user.id == user_id

    async with get_session_factory()() as s:
        await s.execute(update(User).where(User.id == user_id).values(is_active=False))
        await s.commit()
    with capture_logs() as logs, pytest.raises(UnauthorizedError):
        await _verify(raw)
    assert _reasons(logs) == ["user_inactive"]


async def test_a_good_token_is_its_person_its_client_and_its_rights(
    client: AsyncClient, keys: FakeKeys
) -> None:
    user_id = await _person(client, 80182)
    access = await _verify(_token(user_id))
    assert access.user.id == user_id
    assert access.client_id == CLIENT_ID
    assert access.scopes == frozenset(McpScope)
    assert access.budget_id == budget_id_of(user_id)
    # Another client of the same person: another budget.
    other = await _verify(_token(user_id, client_id="https://chat.other.invalid/c"))
    assert other.budget_id != access.budget_id
    assert keys.reads == 1


@pytest.mark.parametrize(
    ("scope", "rights"),
    [
        ("read diary:write bookings:write", set(McpScope)),
        ("bookings:write read", {McpScope.READ, McpScope.BOOKINGS_WRITE}),
        ("read read", {McpScope.READ}),
        ("read admin offline_access", {McpScope.READ}),
        ("", set()),
        (None, set()),  # no claim
        (["read"], set()),  # not a string: comms sends one
    ],
)
async def test_the_rights_are_the_known_ones_granted(
    client: AsyncClient, scope: Any, rights: set
) -> None:
    user_id = await _person(client, 80183)
    if scope is None:
        raw = _token(user_id, drop=("scope",))
    elif isinstance(scope, str):
        raw = _token(user_id, scopes=scope.split())
    else:
        raw = _token(user_id, scope=scope)
    assert (await _verify(raw)).scopes == frozenset(rights)


async def test_an_audience_list_holding_mcp_and_a_token_about_to_expire_pass(
    client: AsyncClient,
) -> None:
    user_id = await _person(client, 80184)
    listed = _token(user_id, aud=[settings.api_origin, settings.mcp_resource_url])
    assert (await _verify(listed)).user.id == user_id
    soon = _token(user_id, exp=int(time.time()) + 5)
    assert (await _verify(soon)).user.id == user_id


# ---------------------------------------------------------------------------
# The keys
# ---------------------------------------------------------------------------


def _interval_passed() -> None:
    """As if the last read were one interval ago."""
    KEYS.read_at = time.monotonic() - settings.mcp_comms_keys_refresh_seconds - 1


async def test_the_first_token_reads_the_keys_and_the_next_ones_do_not(
    client: AsyncClient, keys: FakeKeys
) -> None:
    user_id = await _person(client, 80185)
    assert KEYS.loaded is False and keys.reads == 0
    for _ in range(3):
        await _verify(_token(user_id))
    assert keys.reads == 1
    assert set(KEYS.keys) == {TEST_KID}


async def test_an_unknown_kid_reads_again_once_per_interval_and_a_change_of_keys_lands(
    client: AsyncClient, keys: FakeKeys
) -> None:
    user_id = await _person(client, 80185)
    await _verify(_token(user_id))
    assert keys.reads == 1
    new = _token(user_id, private=_NEXT_PRIVATE, kid=_NEXT_KID)

    # The first load was a moment ago: no second read, refused.
    with pytest.raises(UnauthorizedError):
        await _verify(new)
    assert keys.reads == 1

    # comms changes its keys: the next one is published beside the current.
    keys.answer = keys_answer(jwk(), jwk(_NEXT_PRIVATE, _NEXT_KID))
    with pytest.raises(UnauthorizedError):  # still within the interval
        await _verify(new)
    assert keys.reads == 1

    _interval_passed()
    assert (await _verify(new)).user.id == user_id
    assert keys.reads == 2
    # The current key still verifies: one read gave both.
    assert (await _verify(_token(user_id))).user.id == user_id
    assert keys.reads == 2

    # A forged kid right after: refused with no read.
    with pytest.raises(UnauthorizedError):
        await _verify(_token(user_id, kid="forged"))
    assert keys.reads == 2


async def test_comms_down_with_no_key_held_cannot_judge_and_does_not_hammer(
    client: AsyncClient, keys: FakeKeys
) -> None:
    user_id = await _person(client, 80186)
    keys.down = True
    raw = _token(user_id)
    with pytest.raises(KeysUnavailableError):
        await _verify(raw)
    with pytest.raises(KeysUnavailableError):
        await _verify(raw)
    assert keys.reads == 1 and KEYS.loaded is False

    _interval_passed()
    keys.down = False
    assert (await _verify(raw)).user.id == user_id
    assert keys.reads == 2


async def test_comms_down_with_keys_held_refuses_an_unknown_kid_and_keeps_the_set(
    client: AsyncClient, keys: FakeKeys
) -> None:
    user_id = await _person(client, 80186)
    await _verify(_token(user_id))
    keys.down = True
    _interval_passed()
    with capture_logs() as logs, pytest.raises(UnauthorizedError):
        await _verify(_token(user_id, private=_NEXT_PRIVATE, kid=_NEXT_KID))
    assert keys.reads == 2
    assert _reasons(logs) == ["unknown_kid"]
    assert any(e["event"] == "mcp_comms_keys_unavailable" for e in logs)
    assert (await _verify(_token(user_id))).user.id == user_id


async def test_keys_of_another_form_are_left_out(
    client: AsyncClient, keys: FakeKeys
) -> None:
    good = jwk()
    keys.answer = keys_answer(
        good,
        good | {"kid": "rsa-labelled", "kty": "RSA"},
        good | {"kid": "p384", "crv": "P-384"},
        good | {"kid": "es384", "alg": "ES384"},
        good | {"kid": ""},
        good | {"kid": "broken-point", "x": "AAAA"},
    )
    user_id = await _person(client, 80187)
    assert (await _verify(_token(user_id))).user.id == user_id
    assert set(KEYS.keys) == {TEST_KID}


@pytest.mark.comms_off_contract(
    "an answer of comms' keys out of its shape: velo holds no key from it"
)
@pytest.mark.parametrize("answer", [{}, {"keys": "not a list"}])
async def test_an_answer_out_of_shape_is_no_key_set(
    client: AsyncClient, keys: FakeKeys, answer: dict
) -> None:
    keys.answer = answer
    user_id = await _person(client, 80187)
    with pytest.raises(KeysUnavailableError):
        await _verify(_token(user_id))
    assert KEYS.loaded is False


async def test_two_calls_meeting_on_one_unknown_kid_read_once(
    client: AsyncClient, keys: FakeKeys
) -> None:
    user_id = await _person(client, 80188)
    await _verify(_token(user_id))
    keys.answer = keys_answer(jwk(), jwk(_NEXT_PRIVATE, _NEXT_KID))
    _interval_passed()
    keys.delay = 0.05
    new = _token(user_id, private=_NEXT_PRIVATE, kid=_NEXT_KID)
    first, second = await asyncio.gather(_verify(new), _verify(new))
    assert first.user.id == second.user.id == user_id
    assert keys.reads == 2  # the first load, then ONE read for both


# ---------------------------------------------------------------------------
# At the gate
# ---------------------------------------------------------------------------


@pytest.mark.usefixtures("mcp")
async def test_the_gate_answers_503_with_retry_after_when_it_cannot_judge(
    client: AsyncClient,
    keys: FakeKeys,
) -> None:
    user_id = await _person(client, 80189)
    keys.down = True
    resp = await _rpc(client, "tools/list", token=_token(user_id))
    assert resp.status_code == 503
    assert resp.json()["error"] == "temporarily_unavailable"
    assert resp.headers["retry-after"] == str(
        settings.mcp_comms_keys_retry_after_seconds
    )
    assert "www-authenticate" not in resp.headers


@pytest.mark.usefixtures("mcp")
async def test_every_bad_token_at_the_gate_is_the_one_401(
    client: AsyncClient,
) -> None:
    user_id = await _person(client, 80189)
    await _verify(_token(user_id))  # the keys held: no 503 in the way
    bad = [
        "a.b.c",
        "velo_xyz_0123456789abcdef_" + "A" * 43,
        _token(user_id, private=OTHER_PRIVATE),
        _token(user_id, iat=int(time.time()) - 601, exp=int(time.time()) - 1),
        _token(user_id, aud=settings.api_origin),
        _token(user_id, sub=str(uuid4())),
        _token(user_id, kid="never-published"),
    ]
    answers = set()
    for raw in bad:
        resp = await _rpc(client, "tools/list", token=raw)
        assert resp.status_code == 401, raw
        challenge = resp.headers["www-authenticate"]
        assert f'resource_metadata="{settings.api_origin}{PRM_PATH}"' in challenge
        answers.add((resp.text, challenge))
    assert len(answers) == 1


@pytest.mark.usefixtures("mcp")
async def test_a_token_with_no_right_opens_the_door_and_every_tool_refuses(
    client: AsyncClient,
) -> None:
    user_id = await _person(client, 80189)
    raw = _token(user_id, scopes=[])
    listed = await _rpc(client, "tools/list", token=raw)
    assert listed.status_code == 200
    names = [tool["name"] for tool in listed.json()["result"]["tools"]]
    assert names
    args = {
        "get_practice": {"practice_id": str(uuid4())},
        "book_practice": {"practice_id": str(uuid4())},
        "cancel_my_booking": {"booking_id": str(uuid4())},
        "save_to_diary": {"content": "c"},
    }
    for name in names:
        is_error, body = await _call(client, raw, name, args.get(name, {}))
        assert is_error and body["error"] == "scope_missing", name
        assert "consent page" in body["message"], name
