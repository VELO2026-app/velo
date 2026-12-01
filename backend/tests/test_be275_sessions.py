# =============================================================================
# VELO -- Tests: the person's sessions (BE-275)
# =============================================================================
#
# telegram_id band: 72040-72059.
#
# BAND PROVENANCE. On 2026-11-29 72040-72059 opened the free window
# 72040-72769 of free_windows() over ALLOWED_SPACE.
#
# What is pinned (auth/service.py, SESSION FORMAT IN REDIS / SESSION ID):
#   - a session says how it was opened, from what client, when last used;
#     the list names it by an id, never by its token, and marks the current;
#   - closing one by id, closing all but the current; an id that is not one
#     of the person's live sessions is 404 and closes nothing;
#   - last_seen_at moves at most once per step, keeps the TTL, never brings
#     back a closed session, and a failure to write it fails no request;
#   - a session opened before BE-275 (no method, client, last_seen_at) is
#     listed and still lets its holder in.
# The browser sign-in's method is pinned in test_auth_browser_login.py.
# =============================================================================

import json
from collections.abc import AsyncGenerator
from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest
from httpx import AsyncClient
from redis.exceptions import RedisError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.redis import get_redis
from app.modules.auth import service as auth_service
from app.modules.auth.service import (
    CLIENT_MAX_CHARS,
    LAST_SEEN_STEP_SECONDS,
    SESSION_METHOD_TELEGRAM_MINI_APP,
    create_session,
    delete_sessions_except,
    session_id,
    touch_session,
)
from app.modules.users.models import User
from tests.helpers import auth_headers, full_cleanup_range, login_user

_TID_MIN = 72040
_TID_MAX = 72059

SESSIONS = "/api/v1/auth/sessions"
ME = "/api/v1/users/me"


@pytest.fixture(autouse=True)
async def cleanup(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    await full_cleanup_range(db_session, _TID_MIN, _TID_MAX, delete_users=True)
    await db_session.commit()
    yield
    await full_cleanup_range(db_session, _TID_MIN, _TID_MAX, delete_users=True)
    await db_session.commit()


async def _login(client: AsyncClient, tid: int) -> tuple[str, str]:
    """(token, user id) of a fresh Mini App sign-in."""
    data = await login_user(client, telegram_id=tid)
    return data["session_token"], data["user"]["id"]


async def _alive(client: AsyncClient, token: str) -> bool:
    resp = await client.get(ME, headers=auth_headers(token))
    assert resp.status_code in (200, 401), resp.text
    return resp.status_code == 200


async def _data(token: str) -> dict | None:
    raw = await get_redis().get(f"session:{token}")
    return None if raw is None else json.loads(raw)


async def _age(token: str, seconds: int) -> None:
    """Move the session's last use `seconds` into the past."""
    data = await _data(token)
    assert data is not None
    stamp = (datetime.now(UTC) - timedelta(seconds=seconds)).isoformat()
    await get_redis().set(
        f"session:{token}",
        json.dumps({**data, "last_seen_at": stamp}),
        keepttl=True,
    )


# ===========================================================================
# What a session keeps and how it is listed
# ===========================================================================


async def test_a_mini_app_sign_in_names_its_session(client: AsyncClient) -> None:
    token, _ = await _login(client, _TID_MIN + 1)
    data = await _data(token)
    assert data["method"] == SESSION_METHOD_TELEGRAM_MINI_APP
    assert data["client"].startswith("python-httpx/")
    assert data["last_seen_at"] == data["created_at"]

    resp = await client.get(SESSIONS, headers=auth_headers(token))
    assert resp.status_code == 200, resp.text
    (item,) = resp.json()
    assert item["id"] == session_id(token)
    assert item["current"] is True
    assert item["method"] == SESSION_METHOD_TELEGRAM_MINI_APP
    assert token not in resp.text


async def test_the_list_marks_only_the_current_and_puts_the_latest_use_first(
    client: AsyncClient,
) -> None:
    older, _ = await _login(client, _TID_MIN + 2)
    newer, _ = await _login(client, _TID_MIN + 2)
    await _age(older, 3600)

    items = (await client.get(SESSIONS, headers=auth_headers(newer))).json()
    assert [i["id"] for i in items] == [session_id(newer), session_id(older)]
    assert [i["current"] for i in items] == [True, False]


async def test_a_client_is_cut_and_a_blank_one_is_none(client: AsyncClient) -> None:
    _, uid = await _login(client, _TID_MIN + 3)
    user = User(id=UUID(uid), telegram_id=_TID_MIN + 3)
    long = await create_session(
        user, method=SESSION_METHOD_TELEGRAM_MINI_APP, user_agent="x" * 1000
    )
    blank = await create_session(
        user, method=SESSION_METHOD_TELEGRAM_MINI_APP, user_agent="   "
    )
    none = await create_session(
        user, method=SESSION_METHOD_TELEGRAM_MINI_APP, user_agent=None
    )
    assert (await _data(long))["client"] == "x" * CLIENT_MAX_CHARS
    assert (await _data(blank))["client"] is None
    assert (await _data(none))["client"] is None


async def test_an_unknown_method_opens_no_session() -> None:
    """The unknown method was "password" until BE-271 made it a method (the
    sign-in by password); a name no sign-in path has stands in for it."""
    user = User(id=UUID(int=_TID_MIN), telegram_id=_TID_MIN)
    with pytest.raises(ValueError, match="unknown session method"):
        await create_session(user, method="carrier_pigeon", user_agent=None)
    assert await get_redis().zcard(f"user_sessions:{user.id}") == 0


async def test_a_session_from_before_be275_is_listed_and_lets_in(
    client: AsyncClient,
) -> None:
    """Redis keeps the sessions opened before this delivery: no method, no
    client, no last_seen_at. Listed with nulls and its creation as its
    last use; it still authenticates (and is touched then, later)."""
    current, uid = await _login(client, _TID_MIN + 4)
    created = (datetime.now(UTC) - timedelta(minutes=1)).isoformat()
    old = "pre-be275-session-token"
    redis = get_redis()
    await redis.set(
        f"session:{old}",
        json.dumps(
            {"user_id": uid, "telegram_id": _TID_MIN + 4, "created_at": created}
        ),
        ex=3600,
    )
    await redis.zadd(f"user_sessions:{uid}", {old: datetime.now(UTC).timestamp()})

    items = (await client.get(SESSIONS, headers=auth_headers(current))).json()
    (item,) = [i for i in items if i["id"] == session_id(old)]
    assert (item["method"], item["client"]) == (None, None)
    assert item["last_seen_at"] == item["created_at"]
    assert await _alive(client, old)


# ===========================================================================
# Closing
# ===========================================================================


async def test_closing_another_session_by_its_id(client: AsyncClient) -> None:
    """Pair: the closed one is out, the current one is in."""
    current, _ = await _login(client, _TID_MIN + 5)
    other, _ = await _login(client, _TID_MIN + 5)

    resp = await client.delete(
        f"{SESSIONS}/{session_id(other)}", headers=auth_headers(current)
    )
    assert resp.status_code == 204, resp.text
    assert not await _alive(client, other)
    assert await _alive(client, current)

    # POVTOR: the same id again is not a live session any more.
    resp = await client.delete(
        f"{SESSIONS}/{session_id(other)}", headers=auth_headers(current)
    )
    assert resp.status_code == 404


async def test_closing_the_current_session_is_a_logout(client: AsyncClient) -> None:
    current, _ = await _login(client, _TID_MIN + 6)
    resp = await client.delete(
        f"{SESSIONS}/{session_id(current)}", headers=auth_headers(current)
    )
    assert resp.status_code == 204
    assert not await _alive(client, current)


@pytest.mark.parametrize("whose", ["someone-else", "made-up"])
async def test_an_id_that_is_not_ones_own_live_session_is_404(
    client: AsyncClient, whose: str
) -> None:
    """NEHVATKA: another person's session id, and an id of nothing -- the
    same 404. Pair: the other person's session lives on."""
    mine, _ = await _login(client, _TID_MIN + 7)
    theirs, _ = await _login(client, _TID_MIN + 8)
    target = session_id(theirs) if whose == "someone-else" else "0" * 32

    resp = await client.delete(f"{SESSIONS}/{target}", headers=auth_headers(mine))
    assert resp.status_code == 404
    assert resp.json()["error"] == "session_not_found"
    assert await _alive(client, theirs)


async def test_close_others_keeps_only_the_current(client: AsyncClient) -> None:
    current, uid = await _login(client, _TID_MIN + 9)
    others = [(await _login(client, _TID_MIN + 9))[0] for _ in range(2)]

    resp = await client.post(f"{SESSIONS}/close-others", headers=auth_headers(current))
    assert resp.status_code == 200, resp.text
    assert resp.json() == {"closed": 2}
    for token in others:
        assert not await _alive(client, token)
    assert await _alive(client, current)
    assert await get_redis().zrange(f"user_sessions:{uid}", 0, -1) == [current]

    # POVTOR / PUSTOTA: nothing left to close.
    resp = await client.post(f"{SESSIONS}/close-others", headers=auth_headers(current))
    assert resp.json() == {"closed": 0}


async def test_closing_all_without_a_kept_one(client: AsyncClient) -> None:
    """keep_token=None: what a password reset will call -- every session.
    Pair: another person's session is untouched."""
    a, uid = await _login(client, _TID_MIN + 10)
    b, _ = await _login(client, _TID_MIN + 10)
    stranger, _ = await _login(client, _TID_MIN + 11)

    assert await delete_sessions_except(UUID(uid), None) == 2
    assert not await _alive(client, a)
    assert not await _alive(client, b)
    assert await _alive(client, stranger)


# ===========================================================================
# last_seen_at
# ===========================================================================


async def test_last_seen_moves_once_per_step_and_keeps_the_ttl(
    client: AsyncClient,
) -> None:
    token, _ = await _login(client, _TID_MIN + 12)

    await _age(token, LAST_SEEN_STEP_SECONDS - 60)
    before = (await _data(token))["last_seen_at"]
    assert await _alive(client, token)
    assert (await _data(token))["last_seen_at"] == before

    await _age(token, LAST_SEEN_STEP_SECONDS + 60)
    stale = (await _data(token))["last_seen_at"]
    assert await _alive(client, token)
    fresh = (await _data(token))["last_seen_at"]
    assert fresh > stale
    assert await get_redis().ttl(f"session:{token}") > 0


async def test_a_touch_never_brings_back_a_closed_session(
    client: AsyncClient,
) -> None:
    """The read happened, then the session was closed, then the write came:
    the write must not recreate it (SET XX)."""
    token, _ = await _login(client, _TID_MIN + 13)
    await _age(token, LAST_SEEN_STEP_SECONDS + 60)
    data = await _data(token)
    await get_redis().delete(f"session:{token}")

    await touch_session(token, data)
    assert await _data(token) is None


async def test_a_failed_touch_fails_no_request(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    token, _ = await _login(client, _TID_MIN + 14)
    await _age(token, LAST_SEEN_STEP_SECONDS + 60)
    real = auth_service.get_redis

    class Broken:
        def __init__(self, inner):
            self._inner = inner

        async def set(self, *args, **kwargs):
            raise RedisError("down for the write")

        def __getattr__(self, name):
            return getattr(self._inner, name)

    monkeypatch.setattr(auth_service, "get_redis", lambda: Broken(real()))
    assert await _alive(client, token)


async def test_an_expired_session_still_in_the_index_is_404_and_leaves_it(
    client: AsyncClient,
) -> None:
    """The index outlives a session: Redis drops the session key at its
    TTL, the index entry stays until the next sign-in collects it. Such an
    id is not a live session -- 404 -- and the stale entry goes."""
    current, uid = await _login(client, _TID_MIN + 15)
    expired = "expired-session-token"
    await get_redis().zadd(
        f"user_sessions:{uid}", {expired: datetime.now(UTC).timestamp()}
    )

    resp = await client.delete(
        f"{SESSIONS}/{session_id(expired)}", headers=auth_headers(current)
    )
    assert resp.status_code == 404
    assert expired not in await get_redis().zrange(f"user_sessions:{uid}", 0, -1)
    assert await _alive(client, current)
