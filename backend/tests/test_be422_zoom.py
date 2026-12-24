# =============================================================================
# E21, BE-407, BE-422 -- the connector of Zoom
# (app/modules/stream/connectors/zoom), against a fake (tests/zoom_stub.py)
# =============================================================================
#
# What is pinned here:
#   1. the token: one per account, kept; no key, no body and no address of a
#      person in an error;
#   2. a meeting: its creation with the shared registration, a new time with
#      the ways in read again (every page of them), its end;
#   3. Zoom's answers in the core's words;
#   4. people: registered, taken back; entering as a participant and as the
#      host; the signature by RFC 7515 and by Zoom's claims;
#   5. guests: a registration of their own each, a two-part name;
#   6. the report: every page or none, the richer variant; the ladder of
#      recognition, the host left out, a made-up address never a key; whom the
#      report can speak of;
#   7. the recording; the licence.
# =============================================================================

import base64
import hashlib
import hmac
import json
from collections.abc import AsyncGenerator
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import httpx
import pytest

from app.core.database import get_session_factory
from app.core.exceptions import VeloError
from app.modules.practices.models import Practice
from app.modules.stream.connectors.zoom import client as zoom
from app.modules.stream.connectors.zoom.connector import (
    CONNECTOR,
    entry_token,
    split_guest_name,
)
from app.modules.stream.connectors.zoom.sdk import SdkRole, hs256_sign, signature
from app.modules.stream.contract import (
    Made,
    Person,
    ServiceDownError,
    ServiceRefusedError,
    Terms,
)
from app.modules.stream.models import MeetingParticipant
from tests.stream_world import World
from tests.zoom_stub import SETTINGS, FakeZoom, service

STARTS = datetime(2030, 1, 2, 3, 4, 5, tzinfo=UTC)


@pytest.fixture
def fake(monkeypatch: pytest.MonkeyPatch) -> FakeZoom:
    stub = FakeZoom()
    monkeypatch.setattr(zoom, "_transport", stub.transport())
    monkeypatch.setattr(zoom, "_tokens", {})
    return stub


@pytest.fixture
async def world() -> AsyncGenerator[World, None]:
    made = World()
    await made.begin()
    yield made
    await made.end()


def _terms(**more: object) -> Terms:
    given = {
        "practice_id": uuid4(),
        "generation": 2,
        "title": "Ранок",
        "starts_at": STARTS,
        "duration_minutes": 60,
        "timezone": "Europe/Kyiv",
        "places": 12,
    }
    return Terms(**{**given, **more})


def _person(**more: object) -> Person:
    given = {
        "user_id": uuid4(),
        "is_host": False,
        "first_name": "Олена",
        "last_name": "К",
        "display_name": "Олена К",
        "email": "olena@example.com",
    }
    return Person(**{**given, **more})


def _registration(**more: object) -> MeetingParticipant:
    given = {
        "id": uuid4(),
        "role": "student",
        "contact_email": "olena@example.com",
        "external_id": "reg-1",
        "entry_url": "https://z.test/w/1?tk=the-token",
    }
    return MeetingParticipant(**{**given, **more})


async def _refused(call) -> ServiceRefusedError:
    with pytest.raises(ServiceRefusedError) as refused:
        await call
    return refused.value


# -- 1. The token, and what an error says ----------------------------------------


async def test_one_token_serves_the_calls(fake: FakeZoom) -> None:
    await CONNECTOR.create(service(), _terms())
    await CONNECTOR.occupied(service("the same account"))
    assert fake.tokens == 1


async def test_an_error_names_the_code_and_nothing_else(
    fake: FakeZoom, monkeypatch: pytest.MonkeyPatch
) -> None:
    made = await CONNECTOR.create(service(), _terms())
    secret = "olena@example.com is not allowed, an-invented-secret"
    fake.answers["POST", f"/meetings/{made.external_id}/registrants"] = httpx.Response(
        400, json={"code": 300, "message": secret}
    )
    error = await _refused(CONNECTOR.register(service(), made, _person()))
    assert error.reason == "register a person: 400 code 300"

    def broken(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError(f"cannot reach {request.url}", request=request)

    monkeypatch.setattr(zoom, "_transport", httpx.MockTransport(broken))
    monkeypatch.setattr(zoom, "_tokens", {})
    with pytest.raises(ServiceDownError) as down:
        await CONNECTOR.create(service(), _terms())
    assert down.value.reason == "oauth: ConnectError"


# -- 2. A meeting ----------------------------------------------------------------


async def test_a_meeting_is_made_with_its_shared_registration(fake: FakeZoom) -> None:
    terms = _terms()
    made = await CONNECTOR.create(service(), terms)
    (body,) = fake.asked("POST", "/users/me/meetings")
    assert (body["topic"], body["duration"]) == ("Ранок", 60)
    assert body["start_time"] == "2030-01-02T03:04:05+00:00"
    assert body["timezone"] == "Europe/Kyiv"
    settings = body["settings"]
    assert (settings["approval_type"], settings["join_before_host"]) == (0, False)
    assert settings["auto_recording"] == "cloud"
    assert made.data == {
        "host_id": "host-1",
        "shared_id": "reg-0",
        "shared_url": "https://z.test/w/1?tk=tk-reg-0",
    }
    (shared,) = fake.asked("POST", "/registrants")
    assert shared["email"] == f"shared-{terms.practice_id}-2@meetings.velo.invalid"
    assert CONNECTOR.shared_url(made) == made.data["shared_url"]


async def test_a_meeting_stands_without_the_shared_registration(
    fake: FakeZoom,
) -> None:
    refusal = httpx.Response(429, json={"code": 429})
    fake.answers["POST", "/meetings/8000000000/registrants"] = refusal
    made = await CONNECTOR.create(service(), _terms())
    assert made == Made("8000000000", {"host_id": "host-1"})
    assert CONNECTOR.shared_url(made) is None


async def test_a_new_time_reads_the_ways_in_again(fake: FakeZoom) -> None:
    """Every page of them: one read in part would leave the rest with an
    address that may open nothing."""
    fake.page = 2
    made = await CONNECTOR.create(service(), _terms())
    for number in range(4):
        await CONNECTOR.register(service(), made, _person(email=f"{number}@b.c"))
    for person in fake.registrants[made.external_id].values():
        person["join_url"] += "-new"
    changed = await CONNECTOR.change(
        service(),
        made,
        _terms(starts_at=STARTS + timedelta(days=1), duration_minutes=90),
    )
    (patch,) = fake.asked("PATCH", made.external_id)
    assert patch == {"start_time": "2030-01-03T03:04:05+00:00", "duration": 90}
    assert changed.data == {
        **made.data,
        "shared_url": "https://z.test/w/1?tk=tk-reg-0-new",
    }
    assert set(changed.entry_urls) == {f"reg-{n}" for n in range(1, 5)}
    assert all(url.endswith("-new") for url in changed.entry_urls.values())


async def test_a_new_time_is_told_though_the_ways_in_are_not_read(
    fake: FakeZoom,
) -> None:
    made = await CONNECTOR.create(service(), _terms())
    fake.answers["GET", f"/meetings/{made.external_id}/registrants"] = httpx.Response(
        500
    )
    changed = await CONNECTOR.change(service(), made, _terms())
    assert changed.data is None and not changed.entry_urls


async def test_the_end(fake: FakeZoom) -> None:
    made = await CONNECTOR.create(service(), _terms())
    await CONNECTOR.close(service(), made)
    assert fake.meetings == {}
    assert (await _refused(CONNECTOR.close(service(), made))).gone is True


# -- 3. The answers --------------------------------------------------------------


@pytest.mark.parametrize(
    ("status", "down", "later", "gone"),
    [
        (500, True, False, False),
        (503, True, False, False),
        (429, False, True, False),
        (404, False, False, True),
        (400, False, False, False),
        (401, False, False, False),
    ],
)
async def test_zooms_answers(
    status: int, down: bool, later: bool, gone: bool, fake: FakeZoom
) -> None:
    answer = httpx.Response(status, json={"code": 1})
    fake.answers["POST", "/users/me/meetings"] = answer
    with pytest.raises((ServiceDownError, ServiceRefusedError)) as error:
        await CONNECTOR.create(service(), _terms())
    assert isinstance(error.value, ServiceDownError) is down
    if not down:
        assert (error.value.later, error.value.gone) == (later, gone)


@pytest.mark.parametrize(
    "answer",
    [
        httpx.Response(201, json={"host_id": "h"}),
        httpx.Response(201, json=[]),
        httpx.Response(201, text="not json"),
    ],
)
async def test_an_answer_without_a_meeting(
    answer: httpx.Response, fake: FakeZoom
) -> None:
    fake.answers["POST", "/users/me/meetings"] = answer
    with pytest.raises((ServiceDownError, ServiceRefusedError)):
        await CONNECTOR.create(service(), _terms())


# -- 4. People -------------------------------------------------------------------


async def test_a_person_is_registered_and_taken_back(fake: FakeZoom) -> None:
    made = await CONNECTOR.create(service(), _terms())
    person = _person()
    first = await CONNECTOR.register(service(), made, person)
    assert await CONNECTOR.register(service(), made, person) == first
    assert (first.external_id, first.entry_url) == (
        "reg-1",
        "https://z.test/w/1?tk=tk-reg-1",
    )
    assert fake.asked("POST", "/registrants")[-1] == {
        "email": "olena@example.com",
        "first_name": "Олена",
        "last_name": "К",
    }
    await CONNECTOR.unregister(service(), made, "reg-1", person.email)
    assert fake.asked("PUT", "/registrants/status") == [
        {
            "action": "cancel",
            "registrants": [{"id": "reg-1", "email": "olena@example.com"}],
        }
    ]


@pytest.mark.parametrize(
    ("url", "token"),
    [
        ("https://z.test/w/1?tk=abc&pwd=x", "abc"),
        (None, None),
        ("", None),
        ("https://z.test/w/1", None),
        ("https://z.test/w/1?tk=", None),
        ("https://z.test/w/1?tk=%20", None),
        ("https://z.test/w/1?tk=a&tk=b", None),
        ("https://z.test/w/1?TK=a", None),
    ],
)
def test_a_way_in_is_its_token(url: str | None, token: str | None) -> None:
    assert entry_token(url) == token
    assert CONNECTOR.can_enter(_registration(entry_url=url)) is (token is not None)


async def test_a_participant_enters_with_his_token(fake: FakeZoom) -> None:
    made = await CONNECTOR.create(service(), _terms())
    entry = await CONNECTOR.enter(
        service(), made, _person(registration=_registration())
    )
    assert _claims(entry["signature"])["role"] == 0
    del entry["signature"]
    assert entry == {
        "sdk_key": "an-invented-sdk-client",
        "meeting_number": made.external_id,
        "password": "123",
        "user_name": "Олена К",
        "role": 0,
        "tk": "the-token",
        "user_email": "olena@example.com",
        "zak": None,
    }
    assert fake.asked("GET", "/token") == []
    assert not any(secret in str(entry) for secret in _SECRETS)


_SECRETS = [v for k, v in SETTINGS.items() if k != "sdk_client_id"]


async def test_the_host_enters_with_a_short_lived_key(fake: FakeZoom) -> None:
    made = await CONNECTOR.create(service(), _terms())
    entry = await CONNECTOR.enter(service(), made, _person(is_host=True))
    assert (entry["role"], entry["zak"]) == (1, "zak-of-h-2")
    assert (entry["tk"], entry["user_email"]) == (None, None)
    assert fake.asked("GET", "/token") == [{"type": "zak", "ttl": "300"}]
    # Zoom does not name the host now: the one of the creation.
    path = f"/meetings/{made.external_id}"
    fake.answers["GET", path] = httpx.Response(200, json={"password": None})
    entry = await CONNECTOR.enter(service(), made, _person(is_host=True))
    assert (entry["zak"], entry["password"]) == ("zak-of-host-1", "")


@pytest.mark.parametrize("missing", ["no host", "refused", "empty"])
async def test_no_key_for_the_host_is_said_to_him(missing: str, fake: FakeZoom) -> None:
    made = await CONNECTOR.create(service(), _terms())
    if missing == "no host":
        fake.answers["GET", f"/meetings/{made.external_id}"] = httpx.Response(
            200, json={}
        )
        made = Made(made.external_id)
    else:
        fake.answers["GET", "/users/h-2/token"] = (
            httpx.Response(400, json={"code": 4711})
            if missing == "refused"
            else httpx.Response(200, json={"token": ""})
        )
    with pytest.raises(VeloError) as refused:
        await CONNECTOR.enter(service(), made, _person(is_host=True))
    assert refused.value.code == "meeting_host_unavailable"
    assert refused.value.status_code == 502


async def test_a_meeting_gone_is_told_as_gone(fake: FakeZoom) -> None:
    made = Made("1")
    person = _person(registration=_registration())
    assert (await _refused(CONNECTOR.enter(service(), made, person))).gone is True


def test_the_signature_meets_rfc_7515_appendix_a1() -> None:
    """Byte for byte: the vector's header and payload carry CRLFs."""
    header = "eyJ0eXAiOiJKV1QiLA0KICJhbGciOiJIUzI1NiJ9"
    payload = (
        "eyJpc3MiOiJqb2UiLA0KICJleHAiOjEzMDA4MTkzODAsDQogImh0dHA6Ly9leGFt"
        "cGxlLmNvbS9pc19yb290Ijp0cnVlfQ"
    )
    key = base64.urlsafe_b64decode(
        "AyM1SysPpbyDfgZld3umj1qzKObwVMkoqQ-EstJQLr_T-1qS0gZH75"
        "aKtMN3Yj0iPS4hcgUuTwjAzZr1Z9CAow=="
    )
    assert (
        hs256_sign(f"{header}.{payload}".encode(), key)
        == "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"
    )


def _claims(token: str) -> dict:
    part = token.split(".")[1]
    return json.loads(base64.urlsafe_b64decode(part + "=" * (-len(part) % 4)))


def test_the_claims_are_zooms() -> None:
    token = signature(
        client_id="id",
        client_secret="secret",
        meeting_number="42",
        role=SdkRole.HOST,
        now=1_000_000,
    )
    assert _claims(token) == {
        "appKey": "id",
        "sdkKey": "id",
        "mn": "42",
        "role": 1,
        "iat": 999_970,
        "exp": 1_001_800,
        "tokenExp": 1_001_800,
    }
    signed, _, seal = token.rpartition(".")
    for secret, good in ((b"secret", True), (b"another", False)):
        mac = hmac.new(secret, signed.encode(), hashlib.sha256).digest()
        assert (base64.urlsafe_b64encode(mac).rstrip(b"=").decode() == seal) is good


# -- 5. Guests -------------------------------------------------------------------


async def test_each_guest_is_a_registration_of_his_own(fake: FakeZoom) -> None:
    made = await CONNECTOR.create(service(), _terms())
    first = await CONNECTOR.enter_guest(service(), made, "Пылающий Шива 12", None)
    second = await CONNECTOR.enter_guest(service(), made, "Иван", None)
    assert (first.external_id, second.external_id) == ("reg-1", "reg-2")
    assert first.url == "https://z.test/w/1?tk=tk-reg-1" and first.data == {}
    one, two = fake.asked("POST", "/registrants")[1:]
    assert (one["first_name"], one["last_name"]) == ("Пылающий", "Шива 12")
    assert (two["first_name"], two["last_name"]) == ("Иван", "Гость")
    assert one["email"] != two["email"]
    assert all(g["email"].endswith("@meetings.velo.invalid") for g in (one, two))
    assert split_guest_name("Иван") == ("Иван", CONNECTOR.guest_second_word)


# -- 6. The report ---------------------------------------------------------------


async def _made(fake: FakeZoom, rows: list[dict] | None) -> Made:
    made = await CONNECTOR.create(service(), _terms())
    if rows is not None:
        fake.reports[made.external_id] = rows
    return made


async def test_the_report_is_read_to_its_end(fake: FakeZoom) -> None:
    fake.page = 2
    rows = [{"registrant_id": f"r{n}", "duration": n} for n in range(5)]
    made = await _made(fake, rows)
    assert await CONNECTOR.report(service(), made) == rows
    variants = [q.get("include_fields") for q in fake.asked("GET", "/participants")]
    assert variants == ["registrant_id"] * 3 + [None] * 3


async def test_a_report_read_in_part_is_none(
    fake: FakeZoom, monkeypatch: pytest.MonkeyPatch
) -> None:
    made = await _made(fake, None)
    path = f"/report/meetings/{made.external_id}/participants"
    page = {"participants": [{"registrant_id": "r"}], "next_page_token": "again"}
    fake.answers["GET", path] = httpx.Response(200, json=page)
    with pytest.raises(ServiceDownError):
        await CONNECTOR.report(service(), made)
    monkeypatch.setattr(zoom, "MAX_PAGES", 2)
    fake.answers["GET", path] = [
        httpx.Response(200, json={**page, "next_page_token": str(n)}) for n in range(9)
    ]
    with pytest.raises(ServiceDownError):
        await CONNECTOR.report(service(), made)


async def test_the_variant_that_knows_more_people_is_kept(fake: FakeZoom) -> None:
    made = await _made(fake, None)
    known = [{"registrant_id": "r1"}, {"registrant_id": "r2"}]
    vague = [{"registrant_id": ""}, {"registrant_id": "r2"}]
    path = f"/report/meetings/{made.external_id}/participants"
    for variants in ([known, vague], [vague, known]):
        fake.answers["GET", path] = [
            httpx.Response(200, json={"participants": rows}) for rows in variants
        ]
        assert await CONNECTOR.report(service(), made) == known


async def test_nobody_came_is_not_a_report(fake: FakeZoom) -> None:
    made = await _made(fake, None)
    assert (await _refused(CONNECTOR.report(service(), made))).reason.endswith("3001")
    fake.reports[made.external_id] = []
    assert await CONNECTOR.report(service(), made) == []


def test_whom_a_row_is_recognized_as() -> None:
    host = _registration(
        role="host", external_id="r-h", contact_email="host@example.com"
    )
    olena = _registration(external_id="r-1", contact_email="Olena@Example.com")
    bare = _registration(external_id="r-2", contact_email="user-1@users.velo.invalid")
    twin = _registration(external_id="r-3", contact_email="user-2@users.velo.invalid")
    rows = {
        "id": {"registrant_id": "r-1", "user_email": "other@example.com"},
        "email": {"registrant_id": "", "user_email": " olena@example.com "},
        "host id": {"registrant_id": "r-h"},
        "host email": {"registrant_id": "r-1", "user_email": "HOST@example.com"},
        "made up": {"user_email": "user-1@users.velo.invalid"},
        "nobody": {"registrant_id": "r-9", "user_email": "x@example.com"},
        "empty": {},
    }
    there = CONNECTOR.presence(list(rows.values()), [olena, bare, twin, host])
    got = {
        name: (p.participant_id, p.match_method)
        for name, p in zip(rows, there, strict=True)
    }
    assert got == {
        "id": (olena.id, "registrant_id"),
        "email": (olena.id, "email"),
        "host id": (host.id, "host"),
        "host email": (host.id, "host"),
        "made up": (None, "unmatched"),
        "nobody": (None, "unmatched"),
        "empty": (None, "unmatched"),
    }


def test_a_row_is_kept_as_it_came() -> None:
    row = {
        "registrant_id": "r",
        "user_email": "a@b.c",
        "join_time": "2026-12-22T10:00:00Z",
        "leave_time": "not a time",
        "duration": "61",
        "anything": [1],
    }
    (kept,) = CONNECTOR.presence([row], [])
    assert kept.raw_row == row
    assert (kept.external_participant_id, kept.contact_email) == ("r", "a@b.c")
    assert kept.joined_at == datetime(2026, 12, 22, 10, tzinfo=UTC)
    assert (kept.left_at, kept.duration_seconds) == (None, 61)


async def test_the_time_of_those_zoom_could_see(world: World) -> None:
    mine = await world.meeting(
        connection="reserve", connector="zoom", status="active", external_id="1"
    )
    practice = (await world.row(mine)).practice_id
    people: dict[str, tuple[UUID, UUID]] = {}
    way_in = "https://z.test/w/1?tk=t"
    async with get_session_factory()() as session:
        for name, columns in {
            "back twice": {"external_id": "a", "entry_url": way_in},
            "never came": {"external_id": "b", "entry_url": way_in},
            "no way in": {"external_id": "c"},
            "not known": {"entry_url": way_in},
            "host": {"external_id": "h", "entry_url": way_in, "role": "host"},
        }.items():
            user = await world.person()
            row = MeetingParticipant(
                meeting_id=mine, user_id=user, contact_email="a@b.c", **columns
            )
            session.add(row)
            await session.flush()
            people[name] = (user, row.id)
        rows = [
            {"registrant_id": who, "duration": seconds}
            for who, seconds in (("a", 100), ("a", 23), ("c", 9), ("h", 500), ("x", 1))
        ]
        found = [
            await session.get(MeetingParticipant, row_id)
            for _, row_id in people.values()
        ]
        for presence in CONNECTOR.presence(rows, found):
            presence.meeting_id = mine
            session.add(presence)
        await session.commit()
        there = await CONNECTOR.seconds(
            await world.rows_of(mine), await session.get(Practice, practice), session
        )
    assert there == {people["back twice"][0]: 123, people["never came"][0]: 0}
    assert CONNECTOR.counts_everybody is False
    assert CONNECTOR.report_after == timedelta(minutes=15)


# -- 7. The recording; the licence -----------------------------------------------


@pytest.mark.parametrize(
    ("answer", "url"),
    [
        (
            {"share_url": "https://z.test/r", "recording_play_passcode": "p"},
            "https://z.test/r?pwd=p",
        ),
        ({"share_url": "https://z.test/r", "password": "q"}, "https://z.test/r?pwd=q"),
        ({"share_url": "https://z.test/r"}, "https://z.test/r"),
        ({"share_url": "http://z.test/r"}, None),
        ({}, None),
        (None, None),
    ],
)
async def test_the_recording(answer: dict | None, url: str | None, fake: FakeZoom):
    made = await _made(fake, None)
    if answer is not None:
        path = f"/meetings/{made.external_id}/recordings"
        fake.answers["GET", path] = httpx.Response(200, json=answer)
    assert await CONNECTOR.recording(service(), made) == url


async def test_a_recording_that_could_not_be_asked_for(fake: FakeZoom) -> None:
    made = await _made(fake, None)
    path = f"/meetings/{made.external_id}/recordings"
    fake.answers["GET", path] = httpx.Response(500)
    with pytest.raises(ServiceDownError):
        await CONNECTOR.recording(service(), made)


@pytest.mark.parametrize(
    ("live", "limit", "busy"),
    [(0, 1, False), (1, 1, True), (1, 2, False), (2, 2, True), (3, None, False)],
)
async def test_the_licence_is_busy_with_what_runs_on_it(
    live: int, limit: int | None, busy: bool, fake: FakeZoom
) -> None:
    fake.live = [{"id": n} for n in range(live)]
    assert await CONNECTOR.occupied(service(limit=limit)) is busy
    assert fake.asked("GET", "/users/me/meetings")[0]["type"] == "live"


async def test_a_licence_that_could_not_be_asked_about(fake: FakeZoom) -> None:
    fake.answers["GET", "/users/me/meetings"] = httpx.Response(503)
    with pytest.raises(ServiceDownError):
        await CONNECTOR.occupied(service())
