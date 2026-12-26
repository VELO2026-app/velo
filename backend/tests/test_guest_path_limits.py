# =============================================================================
# VELO -- Tests: limits on the anonymous guest path (BE-66)
# =============================================================================
#
# telegram_id band: 60050-60099.
#
# BAND PROVENANCE. free_windows(space=(60050, 64999)) returned
# [(60050, 64999)] on 2026-09-24; 60100-64999 stays free.
#
# WHAT IS UNDER TEST
#
#   1. core/ratelimit.py: the TTL is set on the FIRST increment only, and a
#      source that is not a routable public address is passed, never keyed.
#   2. The two guest endpoints DEGRADE over the limit instead of refusing:
#      GET shows the page without a proposed name and writes nothing, POST
#      sends the guest to the shared address without calling the service.
#      Redis unreachable -> served unlimited (fail-open, guest path only).
#   3. The names ceiling per practice.
#   4. No pooled connection is held while the service is called, nor while the page
#      is drawn -- measured with pool.checkedout(), not assumed.
#   5. One rule for "is there a guest entry": a non-https shared URL no
#      longer shows a button that leads to "unavailable".
#
# ADDRESSES. The test client's peer is 127.0.0.1, which the middleware trusts
# as our proxy, so X-Real-IP carries the address (BE-40: X-Forwarded-For is
# no longer read, see core/middleware.py). It must be GLOBAL:
# the documentation ranges (203.0.113.0/24, 198.51.100.0/24) are not
# is_global and would be passed through, not limited.
# =============================================================================

import contextlib
from collections.abc import AsyncGenerator
from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest
from httpx import AsyncClient
from redis.exceptions import ConnectionError as RedisConnectionError
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from structlog.testing import capture_logs

from app.core import ratelimit
from app.core.config import settings
from app.core.database import get_engine
from app.core.ratelimit import count_in_window, limitable_source, over_source_limit
from app.core.redis import get_redis
from app.modules.masters.models import MasterProfile
from app.modules.practices import router as practices_router
from app.modules.practices.models import Practice, PracticeStatus
from app.modules.stream import guests
from app.modules.stream.entry import Entry, EntryKind, MeetingFacts
from app.modules.stream.guests import GuestDoor, guest_way
from app.modules.stream.lifecycle import poll_cycle
from app.modules.stream.links import encode_practice_code
from app.modules.stream.models import MeetingGuestName, PracticeMeeting
from app.modules.users.models import User, UserRole
from tests.helpers import auth_headers, full_cleanup_range, login_user
from tests.stream_world import SHARED as _SHARED
from tests.stream_world import PageConnector, page_service

PRACTICES_URL = "/api/v1/practices"
_TID_MIN = 60050
_TID_MAX = 60099


# Every address and probe key this file can make the limiter write. Cleanup
# DELETEs exactly these -- it used to SCAN the whole keyspace, three
# patterns, before and after every test: 1.3 s a call at 70 000 keys
# locally, linear in the key count, and the most likely cause of the stand's
# suite going from ~8 to ~24 minutes after BE-66.
_ADDRESSES = ("93.184.216.34", "1.1.1.1")
_RATE_KEYS = (
    *(f"{bucket}:{address}"
      for bucket in ("guest_view_src", "guest_enter_src")
      for address in _ADDRESSES),
    "be66_probe:ttl",
    "be66_probe:93.184.216.34",
    "be44_probe:cut",
    "be44_probe:eternal",
)


@pytest.fixture
async def rate_keys() -> AsyncGenerator[None, None]:
    """This file's limiter keys, removed by name before and after."""
    await get_redis().delete(*_RATE_KEYS)
    yield
    await get_redis().delete(*_RATE_KEYS)


@pytest.fixture
async def cleanup(
    db_session: AsyncSession, rate_keys: None,
) -> AsyncGenerator[None, None]:
    """The band's rows plus the limiter keys. NOT autouse: the pure tests
    below (address classification, the guest_way grid) touch neither the
    database nor Redis and should not pay for either. Every test that
    publishes a practice gets it through the `service` fixture."""
    await full_cleanup_range(db_session, _TID_MIN, _TID_MAX, delete_users=True)
    await db_session.commit()
    yield
    await full_cleanup_range(db_session, _TID_MIN, _TID_MAX, delete_users=True)
    await db_session.commit()


async def _keys_under(prefix: str) -> list[str]:
    """Every key under `prefix` -- a SCAN, kept for the two assertions that
    must see keys of ANY name (a limiter keying on the wrong thing would not
    use one of _RATE_KEYS). A large COUNT keeps it to a few round trips."""
    return [k async for k in get_redis().scan_iter(match=f"{prefix}*", count=10000)]


@pytest.fixture
def service(monkeypatch: pytest.MonkeyPatch, cleanup: None) -> PageConnector:
    return page_service(monkeypatch)


def _entered(service: PageConnector) -> list[str]:
    """The names the service was asked to let in."""
    return [name for _, (name, _guest_id) in service.asked("guest")]


def _from(address: str) -> dict[str, str]:
    return {"X-Real-IP": address}


async def _practice(
    client: AsyncClient, db_session: AsyncSession, telegram_id: int, service: PageConnector,
) -> tuple[str, str]:
    """Published through the API, its meeting made by the worker."""
    auth = await login_user(client, telegram_id=telegram_id, first_name="Host")
    user = await db_session.get(User, UUID(auth["user"]["id"]))
    user.role = UserRole.MASTER.value
    db_session.add(
        MasterProfile(user_id=user.id, data={
            "account": {"status": "verified"},
            "profile": {"display_name": "Test Master"},
        })
    )
    await db_session.commit()
    headers = auth_headers(auth["session_token"])
    resp = await client.post(PRACTICES_URL, headers=headers, json={
        "practice_type": "live", "direction": "meditation",
        "difficulty": "beginner", "title": "Лимиты",
        "scheduled_at": (datetime.now(UTC) + timedelta(hours=48)).isoformat(),
        "duration_minutes": 60, "timezone": "Europe/Moscow",
        "is_free": True, "price_cents": 0,
    })
    assert resp.status_code == 201, resp.text
    practice_id = resp.json()["id"]
    publish = await client.patch(
        f"{PRACTICES_URL}/{practice_id}", json={"status": "scheduled"},
        headers=headers,
    )
    assert publish.status_code == 200, publish.text
    await poll_cycle()
    service.calls.clear()
    return practice_id, encode_practice_code(UUID(practice_id))


async def _set_shared(
    db_session: AsyncSession, practice_id: str, shared: str | None,
) -> None:
    meeting = await db_session.scalar(
        select(PracticeMeeting).where(
            PracticeMeeting.practice_id == UUID(practice_id)
        )
    )
    meeting.set_jsonb("connector_data", {"shared": shared})
    await db_session.commit()


async def _row_count(db_session: AsyncSession, practice_id: str) -> int:
    db_session.expire_all()
    return (
        await db_session.execute(
            select(func.count()).select_from(MeetingGuestName).where(
                MeetingGuestName.practice_id == UUID(practice_id),
            )
        )
    ).scalar_one()


# ===========================================================================
# 1. core/ratelimit.py
# ===========================================================================


@pytest.mark.parametrize(
    "source",
    [None, "", "127.0.0.1", "::1", "10.0.0.5", "192.168.1.1", "172.16.0.9",
     "203.0.113.7", "198.51.100.4", "not-an-ip"],
)
def test_non_public_sources_are_not_limitable(source: str | None) -> None:
    """THE EMPTINESS AXIS: our own infrastructure, documentation ranges and
    non-addresses are passed, never keyed (the 644-logins lesson)."""
    assert limitable_source(source) is False


@pytest.mark.parametrize("source", ["93.184.216.34", "2606:4700:4700::1111"])
def test_public_sources_are_limitable(source: str) -> None:
    """Pair to the test above: the check is not vacuously False."""
    assert limitable_source(source) is True


@pytest.mark.usefixtures("rate_keys")
@pytest.mark.asyncio
async def test_ttl_is_set_on_the_first_increment_only() -> None:
    """Lesson 1: a later hit must not slide the window forward. The TTL is
    shortened by hand after the first hit; a second hit leaves it short."""
    redis = get_redis()
    key = "be66_probe:ttl"
    assert await count_in_window(redis, key, 600) == 1
    assert 590 <= await redis.ttl(key) <= 600
    await redis.expire(key, 50)

    assert await count_in_window(redis, key, 600) == 2
    assert await redis.ttl(key) <= 50


class _CutAfter:
    """Lets the first `allowed` Redis round trips through and fails every
    later one with a connection error -- a connection lost mid-sequence.

    Counted at the client: a plain command is one Redis.execute_command, a
    whole MULTI/EXEC is one Pipeline.execute (Pipeline overrides
    execute_command to queue locally, so queued commands are not counted)."""

    def __init__(self, monkeypatch: pytest.MonkeyPatch, allowed: int) -> None:
        from redis.asyncio.client import Pipeline, Redis

        self.trips = 0
        cut = self

        def wrap(real):
            async def guarded(self, *args, **kwargs):
                cut.trips += 1
                if cut.trips > allowed:
                    raise RedisConnectionError("connection lost (BE-44 test)")
                return await real(self, *args, **kwargs)
            return guarded

        monkeypatch.setattr(Redis, "execute_command", wrap(Redis.execute_command))
        monkeypatch.setattr(Pipeline, "execute", wrap(Pipeline.execute))


@pytest.mark.usefixtures("rate_keys")
@pytest.mark.asyncio
@pytest.mark.parametrize("allowed", [0, 1])
async def test_a_lost_connection_never_leaves_a_counter_without_a_ttl(
    monkeypatch: pytest.MonkeyPatch, allowed: int,
) -> None:
    """BE-44, the eternal limit: INCR and EXPIRE were two round trips, and a
    connection lost after the first left a counted key with no TTL -- a
    source limited for ever. Whatever round trip is cut, the key is either
    absent or carries a TTL; never present without one (TTL -1).

    allowed=0: the cut hits the first round trip -> nothing is written.
    allowed=1: the cut hits the second one, if there is a second one."""
    redis = get_redis()
    key = "be44_probe:cut"
    with monkeypatch.context() as m:
        _CutAfter(m, allowed)
        with contextlib.suppress(RedisConnectionError):
            await count_in_window(redis, key, 600)
    ttl = await redis.ttl(key)
    assert ttl != -1, "counter left without a TTL"
    if allowed == 0:
        assert ttl == -2  # key absent: all or nothing
    else:
        assert 590 <= ttl <= 600  # the one round trip went through whole


@pytest.mark.usefixtures("rate_keys")
@pytest.mark.asyncio
async def test_a_counter_left_without_a_ttl_gets_one_on_its_next_hit() -> None:
    """EXPIRE NX also heals a key the old two-command form left eternal: it
    has no TTL, so the next hit gives it one. Pair: the count continues --
    the key is healed, not reset."""
    redis = get_redis()
    key = "be44_probe:eternal"
    await redis.set(key, 5)
    assert await redis.ttl(key) == -1
    assert await count_in_window(redis, key, 600) == 6
    assert 590 <= await redis.ttl(key) <= 600


@pytest.mark.usefixtures("rate_keys")
@pytest.mark.asyncio
async def test_unlimitable_source_writes_no_key_and_a_public_one_does() -> None:
    redis = get_redis()

    assert await over_source_limit(
        "be66_probe", "127.0.0.1", limit=0, window_seconds=60,
    ) == (False, 0)
    assert await _keys_under("be66_probe:") == []

    assert await over_source_limit(
        "be66_probe", "93.184.216.34", limit=0, window_seconds=60,
    ) == (True, 1)
    assert await redis.get("be66_probe:93.184.216.34") == "1"


# ===========================================================================
# 2. The guest endpoints degrade over the limit.
# ===========================================================================


@pytest.mark.asyncio
async def test_views_over_the_limit_show_no_name_and_write_nothing(
    client: AsyncClient, db_session: AsyncSession, service: PageConnector,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """REPEAT: N views claim N names, the (N+1)th writes nothing, still 200,
    and says so in the log with the address and which limit."""
    monkeypatch.setattr(settings, "guest_view_rate_limit", 2)
    practice_id, code = await _practice(client, db_session, 60050, service)

    for _ in range(2):
        resp = await client.get(f"/z/{code}/guest", headers=_from("93.184.216.34"))
        assert "guest_name_id" in resp.text
    with capture_logs() as logs:
        past = await client.get(f"/z/{code}/guest", headers=_from("93.184.216.34"))

    assert past.status_code == 200
    assert "guest_name_id" not in past.text
    assert "name='name'" in past.text
    assert await _row_count(db_session, practice_id) == 2
    hit = [e for e in logs if e["event"] == "guest_rate_limited"]
    assert hit and hit[0]["limit"] == "view"
    # BE-190: the line names the practice, not the address -- a person's
    # data has no place in the journal (protocol 9.4). It used to carry the
    # address as `source`; the limit still counts per address (Redis).
    assert "source" not in hit[0]
    assert "93.184.216.34" not in repr(hit[0])
    assert hit[0]["practice_id"]
    assert hit[0]["log_level"] == "warning"


@pytest.mark.asyncio
async def test_another_address_has_its_own_bucket(
    client: AsyncClient, db_session: AsyncSession, service: PageConnector,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The limit names one source, not the practice."""
    monkeypatch.setattr(settings, "guest_view_rate_limit", 1)
    practice_id, code = await _practice(client, db_session, 60051, service)

    await client.get(f"/z/{code}/guest", headers=_from("93.184.216.34"))
    await client.get(f"/z/{code}/guest", headers=_from("93.184.216.34"))
    await client.get(f"/z/{code}/guest", headers=_from("1.1.1.1"))

    assert await _row_count(db_session, practice_id) == 2


@pytest.mark.asyncio
async def test_loopback_source_is_never_limited_and_never_keyed(
    client: AsyncClient, db_session: AsyncSession, service: PageConnector,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """THE EMPTINESS AXIS end to end. Pair: every view did its normal work."""
    monkeypatch.setattr(settings, "guest_view_rate_limit", 1)
    practice_id, code = await _practice(client, db_session, 60052, service)

    for _ in range(3):
        assert "guest_name_id" in (await client.get(f"/z/{code}/guest")).text

    assert await _row_count(db_session, practice_id) == 3
    assert await _keys_under("guest_view_src:") == []


@pytest.mark.asyncio
async def test_entries_over_the_limit_go_to_the_shared_address_without_a_call(
    client: AsyncClient, db_session: AsyncSession, service: PageConnector,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The typed name is lost on this path; the entry is not."""
    monkeypatch.setattr(settings, "guest_enter_rate_limit", 1)
    _, code = await _practice(client, db_session, 60053, service)

    first = await client.post(
        f"/z/{code}/guest", data={"name": "Марина"},
        headers=_from("93.184.216.34"), follow_redirects=False,
    )
    with capture_logs() as logs:
        second = await client.post(
            f"/z/{code}/guest", data={"name": "Марина"},
            headers=_from("93.184.216.34"), follow_redirects=False,
        )

    assert first.status_code == 303
    assert first.headers["location"] == "https://calls.test/1"
    assert second.status_code == 303
    assert second.headers["location"] == _SHARED
    assert _entered(service) == ["Марина"]
    hit = [e for e in logs if e["event"] == "guest_rate_limited"]
    assert hit and hit[0]["limit"] == "enter"


@pytest.mark.asyncio
async def test_entry_over_the_limit_with_no_shared_link_is_an_honest_page(
    client: AsyncClient, db_session: AsyncSession, service: PageConnector,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(settings, "guest_enter_rate_limit", 0)
    practice_id, code = await _practice(client, db_session, 60054, service)
    await _set_shared(db_session, practice_id, None)

    resp = await client.post(
        f"/z/{code}/guest", headers=_from("93.184.216.34"), follow_redirects=False,
    )

    assert resp.status_code == 200
    assert "Гостевой вход сейчас недоступен" in resp.text
    assert service.calls == []


class _DeadPipeline:
    """A MULTI/EXEC that never reaches the server: queuing is local and
    succeeds, the round trip is where a dead Redis shows (BE-44: the
    counter is one pipeline now, not a bare INCR)."""

    def incr(self, key: str) -> "_DeadPipeline":
        return self

    def expire(self, key: str, seconds: int, **kwargs: object) -> "_DeadPipeline":
        return self

    async def execute(self) -> list:
        raise RedisConnectionError("connection refused")


class _DeadRedis:
    def pipeline(self, transaction: bool = True) -> _DeadPipeline:
        return _DeadPipeline()


@pytest.mark.asyncio
async def test_unreachable_redis_serves_the_guest_unlimited(
    client: AsyncClient, db_session: AsyncSession, service: PageConnector,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """THE SHORTAGE AXIS: fail-open on the guest path. Pair: the view did
    claim, the entry did reach the service -- and the outage is in the log."""
    monkeypatch.setattr(ratelimit, "get_redis", lambda: _DeadRedis())
    practice_id, code = await _practice(client, db_session, 60055, service)

    with capture_logs() as logs:
        page = await client.get(f"/z/{code}/guest", headers=_from("93.184.216.34"))
        (shown,) = (
            await db_session.execute(
                select(MeetingGuestName).where(
                    MeetingGuestName.practice_id == UUID(practice_id),
                )
            )
        ).scalars().all()
        await db_session.commit()
        enter = await client.post(
            f"/z/{code}/guest", data={"guest_name_id": str(shown.id)},
            headers=_from("93.184.216.34"), follow_redirects=False,
        )

    assert "guest_name_id" in page.text
    assert await _row_count(db_session, practice_id) == 1
    assert enter.status_code == 303
    assert len(_entered(service)) == 1
    outages = [e for e in logs if e["event"] == "guest_rate_limit_unavailable"]
    assert {e["limit"] for e in outages} == {"view", "enter"}


@pytest.mark.asyncio
async def test_uninitialized_redis_is_a_programming_error_not_swallowed(
    client: AsyncClient, db_session: AsyncSession, service: PageConnector,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Only network failures fail open. get_redis() raising RuntimeError
    means the app never initialized its client -- that must surface."""
    _, code = await _practice(client, db_session, 60056, service)

    def not_initialized() -> None:
        raise RuntimeError("Redis client not initialized.")

    monkeypatch.setattr(ratelimit, "get_redis", not_initialized)

    with pytest.raises(RuntimeError, match="not initialized"):
        await client.get(f"/z/{code}/guest", headers=_from("93.184.216.34"))


# ===========================================================================
# 3. The names ceiling.
# ===========================================================================


@pytest.mark.asyncio
async def test_at_the_ceiling_an_empty_entry_takes_the_shared_address(
    client: AsyncClient, db_session: AsyncSession, service: PageConnector,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The page past the ceiling has no hidden id; an empty "Войти" from it
    cannot claim either, so it goes to the shared address without a call.
    Pair: a typed name from the same page still enters."""
    monkeypatch.setattr(settings, "guest_names_max_per_practice", 1)
    practice_id, code = await _practice(client, db_session, 60057, service)
    await client.get(f"/z/{code}/guest")

    with capture_logs() as logs:
        page = await client.get(f"/z/{code}/guest")
        empty = await client.post(f"/z/{code}/guest", follow_redirects=False)
    typed = await client.post(
        f"/z/{code}/guest", data={"name": "Марина"}, follow_redirects=False,
    )

    assert "guest_name_id" not in page.text
    assert empty.headers["location"] == _SHARED
    assert typed.headers["location"] == "https://calls.test/1"
    assert len(_entered(service)) == 1
    assert await _row_count(db_session, practice_id) == 1
    capped = [e for e in logs if e["event"] == "guest_name_cap_reached"]
    assert capped and capped[0]["issued"] == 1


# ===========================================================================
# 4. No pooled connection across the call to the service, nor across drawing the page.
# ===========================================================================


@pytest.mark.asyncio
async def test_no_connection_is_held_while_the_service_is_called(
    client: AsyncClient, db_session: AsyncSession, service: PageConnector,
) -> None:
    """Measured, not assumed: pool.checkedout() inside the call
    equals the count before the request. Pair: the entry did happen, and the
    row did get its id through the separate short session."""
    practice_id, code = await _practice(client, db_session, 60058, service)
    await client.get(f"/z/{code}/guest")
    (row,) = (
        await db_session.execute(
            select(MeetingGuestName).where(
                MeetingGuestName.practice_id == UUID(practice_id),
            )
        )
    ).scalars().all()
    await db_session.commit()
    baseline = get_engine().pool.checkedout()
    during: list[int] = []
    service.watch = lambda: during.append(get_engine().pool.checkedout())

    resp = await client.post(
        f"/z/{code}/guest", data={"guest_name_id": str(row.id)},
        follow_redirects=False,
    )

    assert resp.status_code == 303
    assert during == [baseline]
    db_session.expire_all()
    await db_session.refresh(row)
    assert row.external_id == f"g-{row.display_name}"


@pytest.mark.asyncio
async def test_the_name_is_committed_before_the_page_is_drawn(
    client: AsyncClient, db_session: AsyncSession, service: PageConnector,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The claim is committed before the form is drawn: get_db_session
    commits only when the endpoint returns (BE-83), after the drawing, so the
    endpoint commits itself (BE-66). While the form is drawn the request's
    connection is already back in the pool -- i.e. the claim was committed.
    Pair: the drawn form does carry a claimed name.

    The earlier wording ("get_db_session commits AFTER the response is
    sent") was right on FastAPI's request-scoped yield teardown; BE-83 moved
    the commit before the response, which made the reason stale but not the
    assertion: the form is drawn inside the endpoint, before either commit."""
    _, code = await _practice(client, db_session, 60059, service)
    await db_session.commit()
    baseline = get_engine().pool.checkedout()
    seen: list[int] = []
    original = practices_router._guest_name_form

    def spying(
        code_: str, guest_name: MeetingGuestName | None, second_word: str | None,
    ) -> str:
        seen.append(get_engine().pool.checkedout())
        assert guest_name is not None
        return original(code_, guest_name, second_word)

    monkeypatch.setattr(practices_router, "_guest_name_form", spying)

    resp = await client.get(f"/z/{code}/guest")

    assert resp.status_code == 200
    assert seen == [baseline]


@pytest.mark.asyncio
async def test_failed_record_after_a_successful_entry_still_enters(
    client: AsyncClient, db_session: AsyncSession, service: PageConnector,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """THE SHORTAGE AXIS after the commit: the guest gets his personal link
    even if writing it down fails; the row stays "issued, not entered"."""
    practice_id, code = await _practice(client, db_session, 60060, service)
    await client.get(f"/z/{code}/guest")
    (row,) = (
        await db_session.execute(
            select(MeetingGuestName).where(
                MeetingGuestName.practice_id == UUID(practice_id),
            )
        )
    ).scalars().all()
    await db_session.commit()

    def broken_factory():
        raise OSError("database went away")

    monkeypatch.setattr(guests, "get_session_factory", broken_factory)
    with capture_logs() as logs:
        resp = await client.post(
            f"/z/{code}/guest", data={"guest_name_id": str(row.id)},
            follow_redirects=False,
        )

    assert resp.status_code == 303
    assert resp.headers["location"] == "https://calls.test/1"
    db_session.expire_all()
    await db_session.refresh(row)
    assert row.external_id is None
    assert any(e["event"] == "guest_name_record_failed" for e in logs)


# ===========================================================================
# 5. One rule for "is there a guest entry".
# ===========================================================================


_PLAIN = "http://calls.test/x"


def _ladder(kind: EntryKind, shared: str | None) -> Entry:
    """The ladder's answer to nobody, with a meeting of this shared address."""
    row = PracticeMeeting(
        connection="main",
        connector="c-main",
        external_id="x",
        connector_data={"shared": shared},
    )
    return Entry(kind, MeetingFacts(row=row))


class _P:
    """A free public practice outside any school -- the cell where owner
    decision 72 (BE-396) lets a guest in, so the grid below still tests
    only what it always did: the naming window and the shared address.
    With no school, company_of_event answers None before any query."""

    def __init__(self, status: str) -> None:
        self.status = status
        self.is_free = True
        self.audience_kind = "public"
        self.school_id = None
        self.service_kind = None


@pytest.mark.parametrize(
    ("status", "url", "kind", "shared"),
    [
        (PracticeStatus.SCHEDULED.value, _SHARED, GuestDoor.NAMED, _SHARED),
        (PracticeStatus.SCHEDULED.value, None, GuestDoor.NAMED, None),
        (PracticeStatus.SCHEDULED.value, _PLAIN, GuestDoor.NAMED, None),
        (PracticeStatus.COMPLETED.value, _SHARED, GuestDoor.SHARED, _SHARED),
        (PracticeStatus.COMPLETED.value, None, GuestDoor.NONE, None),
        (PracticeStatus.COMPLETED.value, _PLAIN, GuestDoor.NONE, None),
    ],
    ids=["open+https", "open+none", "open+http", "closed+https", "closed+none",
         "closed+http"],
)
@pytest.mark.asyncio
async def test_guest_entry_grid(
    status: str, url: str | None, kind: GuestDoor, shared: str | None,
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Was right while the rule looked only at the naming window and the
    shared address; BE-396 (owner decision 72) added which practices let
    a guest in at all, so the rule became async with a session, and _P
    is a free public practice outside a school -- the cell where that rule
    lets a guest in. The grid and its expectations are unchanged."""
    page_service(monkeypatch)
    way = await guest_way(_P(status), _ladder(EntryKind.GUEST, url), db_session)
    assert way.door == kind
    assert way.shared_url == shared


@pytest.mark.parametrize(
    "kind", [k for k in EntryKind if k != EntryKind.GUEST],
)
@pytest.mark.asyncio
async def test_no_guest_entry_unless_the_resolver_says_guest(
    kind: EntryKind, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Was right while the rule looked only at the ladder's answer, the
    naming window and the shared registrant; BE-396 (owner decision 72)
    added which practices let a guest in at all, so the rule became
    async with a session, and _P is a free public practice outside a school
    -- the cell where that rule would let a guest in, so NONE here still
    comes from the ladder alone."""
    page_service(monkeypatch)
    way = await guest_way(
        _P(PracticeStatus.SCHEDULED.value), _ladder(kind, _SHARED), db_session,
    )
    assert way.door == GuestDoor.NONE


@pytest.mark.asyncio
async def test_non_https_shared_link_shows_no_button_and_no_dead_end(
    client: AsyncClient, db_session: AsyncSession, service: PageConnector,
) -> None:
    """The fifth cell, gone by construction: past the naming window with a
    non-https shared address, the landing and the guest page agree -- no button,
    and the guest page is the honest sentence, not a redirect."""
    practice_id, code = await _practice(client, db_session, 60061, service)
    await _set_shared(db_session, practice_id, "http://calls.test/plain")
    practice = await db_session.get(Practice, UUID(practice_id))
    practice.status = PracticeStatus.COMPLETED.value
    await db_session.commit()

    landing = await client.get(f"/z/{code}")
    guest = await client.get(f"/z/{code}/guest", follow_redirects=False)

    assert f"/z/{code}/guest" not in landing.text
    assert "Гостевой вход сейчас недоступен" in landing.text
    assert guest.status_code == 200
    assert "Гостевой вход сейчас недоступен" in guest.text
