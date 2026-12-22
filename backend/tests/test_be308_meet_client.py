# =============================================================================
# BE-308 -- the option `meet`, its three values, and the client of meet
# =============================================================================
#
# What is pinned here:
#   - the option's values are checked at start only while it is on (gate
#     В3): MEET_API_URL is https://<host> and nothing more -- no path (not
#     even /v1, velo's), no trailing slash, query, fragment, port or
#     userinfo, the host lowercase; MEET_CALLS_DOMAIN a bare lowercase host
#     (uppercase is refused, not lowered); MEET_API_KEY not blank. The pair:
#     https://api.zzzz.stream and zzzz.stream pass;
#   - off, the values are not read: the machine's literal passes;
#   - the client by contract MEET API v1 1.4 (tests/meet_stub.py): Bearer
#     key, the version /v1 in velo's code, wait_for_host true on create and
#     never sent on PATCH, time as RFC 3339 UTC with Z, fields meet adds
#     ignored, meet's refusals as (status, code, facts), 503 / no answer /
#     an answer not of the contract's form as "unavailable";
#   - with the option off the client refuses before any request.
#
# Twins (ПОВТОР / ПУСТОТА / НЕХВАТКА) of every value:
#   URL      -- a doubled slash, empty and blanks, no scheme / http;
#   domain   -- a doubled dot, empty, no dot is a host (one label passes,
#               as _HOST_RE has it), a scheme and a port;
#   key      -- blanks only, empty;
#   answers  -- 200 on a repeated creation key, {} and not-JSON, an error
#               without its code.
#
# telegram_id band: 82480-82519 (no person is made here).
# =============================================================================

from datetime import UTC, datetime, timedelta

import httpx
import pytest
from pydantic import ValidationError

from app.core.config import settings
from app.modules.meet import client as meet
from tests.meet_stub import FakeMeet
from tests.settings_instance import build_settings


@pytest.fixture
def fake(monkeypatch: pytest.MonkeyPatch) -> FakeMeet:
    stub = FakeMeet()
    monkeypatch.setattr(settings, "option_meet", True)
    monkeypatch.setattr(meet, "_transport", stub.transport())
    return stub


def _later(hours: int = 3) -> datetime:
    return datetime.now(UTC) + timedelta(hours=hours)


# -- the values at start (gate В3) ------------------------------------------------


@pytest.mark.parametrize(
    "url",
    [
        "https://api.zzzz.stream/v1",  # the version is velo's
        "https://api.zzzz.stream/",  # a trailing slash
        "https://api.zzzz.stream//",  # ПОВТОР
        "https://api.zzzz.stream?x=1",
        "https://api.zzzz.stream#x",
        "https://api.zzzz.stream:8443",
        "https://u:p@api.zzzz.stream",
        "https://API.zzzz.stream",
        "http://api.zzzz.stream",  # НЕХВАТКА: not https
        "api.zzzz.stream",  # НЕХВАТКА: no scheme
        "",  # ПУСТОТА
        "   ",
    ],
)
def test_the_api_url_is_https_host_and_nothing_more(
    monkeypatch: pytest.MonkeyPatch,
    url: str,
) -> None:
    with pytest.raises(ValidationError, match=r"MEET_API_URL"):
        build_settings(monkeypatch, meet_api_url=url)


@pytest.mark.parametrize(
    "domain",
    [
        "Zzzz.stream",  # refused, not lowered
        "zzzz..stream",  # ПОВТОР
        "https://zzzz.stream",
        "zzzz.stream:443",
        "zzzz.stream/x",
        ".zzzz.stream",
        "",  # ПУСТОТА
    ],
)
def test_the_calls_domain_is_a_bare_lowercase_host(
    monkeypatch: pytest.MonkeyPatch,
    domain: str,
) -> None:
    with pytest.raises(ValidationError, match="MEET_CALLS_DOMAIN"):
        build_settings(monkeypatch, meet_calls_domain=domain)


@pytest.mark.parametrize("key", ["", "   "])
def test_the_key_is_not_blank(monkeypatch: pytest.MonkeyPatch, key: str) -> None:
    with pytest.raises(ValidationError, match="MEET_API_KEY"):
        build_settings(monkeypatch, meet_api_key=key)


def test_the_production_values_pass_and_are_kept_as_they_are(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The pair of every refusal above: the values the owner named pass."""
    s = build_settings(
        monkeypatch,
        meet_api_url="https://api.zzzz.stream",
        meet_calls_domain="zzzz.stream",
        meet_api_key="minted",
    )
    assert (s.meet_api_url, s.meet_calls_domain, s.meet_api_key) == (
        "https://api.zzzz.stream",
        "zzzz.stream",
        "minted",
    )
    assert "meet" in s.enabled_options


def test_off_the_values_are_not_read(monkeypatch: pytest.MonkeyPatch) -> None:
    """With the option off the machine passes its literal for each value."""
    literal = "primer-switched-off"
    s = build_settings(
        monkeypatch,
        option_meet="false",
        meet_api_url=literal,
        meet_calls_domain=literal,
        meet_api_key=literal,
    )
    assert s.option_meet is False
    assert "meet" not in s.enabled_options


# -- the client: off ------------------------------------------------------------


async def test_off_the_client_sends_nothing(
    fake: FakeMeet,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(settings, "option_meet", False)
    with pytest.raises(meet.MeetOffError):
        await meet.create_meeting(
            closes_at=_later(), max_participants=5, creation_key="k"
        )
    with pytest.raises(meet.MeetOffError):
        await meet.read_events(after=None, limit=10, wait=0)
    assert fake.calls == []


# -- the client: the requests ---------------------------------------------------


async def test_create_sends_the_contracts_body_with_the_key_under_v1(
    fake: FakeMeet,
) -> None:
    closes = datetime(2030, 1, 2, 3, 4, 5, 678, tzinfo=UTC)
    created = await meet.create_meeting(
        closes_at=closes, max_participants=12, creation_key="p:1"
    )

    [(method, path, body)] = fake.created()
    assert (method, path) == ("POST", "/v1/meetings")
    assert body == {
        "closes_at": "2030-01-02T03:04:05Z",
        "max_participants": 12,
        "wait_for_host": True,
        "creation_key": "p:1",
    }
    assert created.id in fake.meetings
    assert created.max_participants == 12


async def test_a_repeated_key_is_the_same_meeting_and_other_parameters_are_refused(
    fake: FakeMeet,
) -> None:
    """ПОВТОР: 200 and the same meeting; the same key, another body -> 409."""
    closes = _later()
    first = await meet.create_meeting(
        closes_at=closes, max_participants=5, creation_key="p:1"
    )
    again = await meet.create_meeting(
        closes_at=closes, max_participants=5, creation_key="p:1"
    )
    assert again.id == first.id
    assert len(fake.meetings) == 1
    with pytest.raises(meet.MeetRefusalError) as refused:
        await meet.create_meeting(
            closes_at=closes, max_participants=6, creation_key="p:1"
        )
    assert (refused.value.status, refused.value.code) == (409, "creation_key_reused")


async def test_patch_sends_time_and_places_and_never_wait_for_host(
    fake: FakeMeet,
) -> None:
    created = await meet.create_meeting(
        closes_at=_later(), max_participants=5, creation_key="k"
    )
    later = _later(5)
    await meet.patch_meeting(created.id, closes_at=later, max_participants=9)

    [(_m, path, body)] = fake.calls_to("PATCH", "/v1/meetings/")
    assert path == f"/v1/meetings/{created.id}"
    assert set(body) == {"closes_at", "max_participants"}
    assert fake.meetings[created.id]["max_participants"] == 9


async def test_close_is_repeatable(fake: FakeMeet) -> None:
    created = await meet.create_meeting(
        closes_at=_later(), max_participants=5, creation_key="k"
    )
    await meet.close_meeting(created.id)
    await meet.close_meeting(created.id)
    assert fake.meetings[created.id]["closed_by"] == "consumer"


async def test_an_entry_comes_back_whole_with_fields_velo_does_not_know(
    fake: FakeMeet,
) -> None:
    created = await meet.create_meeting(
        closes_at=_later(), max_participants=5, creation_key="k"
    )
    entry = await meet.create_entry(
        created.id,
        participant_id="u1",
        role="participant",
        display_name="A B",
    )
    assert entry["a_field_velo_does_not_know"] == 1
    assert entry["service_url"].startswith(f"https://{settings.meet_calls_domain}/")
    [(_m, _p, body)] = fake.calls_to("POST", f"/v1/meetings/{created.id}/entries")
    assert body == {
        "participant_id": "u1",
        "role": "participant",
        "display_name": "A B",
    }


async def test_the_feed_is_read_from_the_bookmark(fake: FakeMeet) -> None:
    fake.event("entered", "m1", participant="u1", at="2026-12-22T10:00:00Z")
    fake.event("left", "m1", participant="u1", at="2026-12-22T10:30:00Z")
    page = await meet.read_events(after=None, limit=1, wait=0)
    assert [e["kind"] for e in page.events] == ["entered"]
    page = await meet.read_events(after=page.cursor, limit=10, wait=7)
    assert [e["kind"] for e in page.events] == ["left"]
    empty = await meet.read_events(after=page.cursor, limit=10, wait=0)
    assert (empty.events, empty.cursor) == ([], page.cursor)
    params = fake.calls_to("GET", "/v1/events")[1][2]
    assert params == {"limit": "10", "wait": "7", "after": "c1"}


# -- the client: the three outcomes ------------------------------------------------


async def test_a_wrong_key_is_meets_refusal(
    fake: FakeMeet, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "meet_api_key", "not-the-key")
    calls_before = len(fake.calls)
    with pytest.raises(meet.MeetRefusalError) as refused:
        await meet.close_meeting("x")
    assert (refused.value.status, refused.value.code) == (401, "unauthorized")
    assert len(fake.calls) == calls_before + 1


async def test_refusals_carry_their_facts(fake: FakeMeet) -> None:
    created = await meet.create_meeting(
        closes_at=_later(), max_participants=5, creation_key="k"
    )
    fake.opens[created.id] = "2030-01-01T00:00:00Z"
    with pytest.raises(meet.MeetRefusalError) as refused:
        await meet.create_entry(
            created.id, participant_id="u", role="host", display_name="M"
        )
    assert refused.value.code == "too_early"
    assert refused.value.facts == {"opens_at": "2030-01-01T00:00:00Z"}
    with pytest.raises(meet.MeetRefusalError) as refused:
        await meet.create_meeting(
            closes_at=datetime.now(UTC) - timedelta(minutes=1),
            max_participants=5,
            creation_key="old",
        )
    assert (refused.value.status, refused.value.facts) == (422, {"field": "closes_at"})


@pytest.mark.parametrize(
    "answer",
    [
        httpx.Response(503, json={"error": {"code": "unavailable"}}),
        httpx.Response(503, text="gateway"),
        httpx.Response(200, text="not json"),  # ПУСТОТА of form
        httpx.Response(200, json={}),
        httpx.Response(201, json={"id": ""}),
        httpx.Response(409, json={"error": {}}),  # НЕХВАТКА: no code
        httpx.Response(500, text="boom"),
    ],
)
async def test_what_is_not_the_contract_is_unavailable(
    fake: FakeMeet, answer: httpx.Response
) -> None:
    fake.queued.append(answer)
    with pytest.raises(meet.MeetUnavailableError):
        await meet.create_meeting(
            closes_at=_later(), max_participants=5, creation_key="k"
        )


async def test_no_answer_is_unavailable(monkeypatch: pytest.MonkeyPatch) -> None:
    def broken(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectTimeout("no answer", request=request)

    monkeypatch.setattr(settings, "option_meet", True)
    monkeypatch.setattr(meet, "_transport", httpx.MockTransport(broken))
    with pytest.raises(meet.MeetUnavailableError) as gone:
        await meet.read_events(after=None, limit=10, wait=0)
    assert gone.value.reason == "unreachable"


async def test_a_feed_page_without_its_cursor_is_unavailable(fake: FakeMeet) -> None:
    fake.queued.append(httpx.Response(200, json={"events": [], "cursor": ""}))
    with pytest.raises(meet.MeetUnavailableError):
        await meet.read_events(after=None, limit=10, wait=0)
