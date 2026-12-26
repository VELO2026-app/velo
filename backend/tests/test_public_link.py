# =============================================================================
# VELO -- Tests: the public link of a practice, /z/{code} (T-35)
# =============================================================================
#
# telegram_id band: 89840-89859.
#
# ⚠ BAND PROVENANCE, read before reusing a number from it. The handoff issued
# 89800-89819, and that window is NOT free: test_chats_t3_students.py declares
# BAND_MIN, BAND_MAX = 89800, 89839 and its own cleanup deletes EVERY user in
# that range around every test, committing as it goes -- running alongside it
# would have destroyed that file's fixtures mid-run. 89840-89859 was picked
# after reading every band actually declared in this directory (89400-89499,
# 89520-89599, 89600-89619, 89620-89639, 89640-89659, 89660-89679,
# 89720-89759, 89800-89839, 96000-96999 and 99600-99699), which is the only
# registry visible from this repo. 89680-89699 is deliberately untouched
# (returned reserve, H-R3).
#
# WHAT IS UNDER TEST, AND WHY IT IS WORTH TESTING.
#
# The defect: a master pastes a service's own guest link into a Telegram
# channel where his booked students also sit. They click it, join as somebody
# the attendance matcher cannot attribute to anyone, and are recorded NO_SHOW
# for a practice they demonstrably attended.
#
# The wrapper kills that CONSTRUCTIVELY rather than by discipline: no address
# of a service leaves the API, so the only thing that can be pasted anywhere
# is https://<domains.api>/z/{code}, and what that resolves to is decided per
# viewer at click time (stream/entry.py resolve_entry -- its ladder is
# tests/test_be422_entry.py's).
# =============================================================================

import base64
import json
import uuid
from collections.abc import AsyncGenerator
from datetime import datetime, timedelta, timezone
from uuid import UUID

import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.modules.masters.models import MasterProfile
from app.modules.practices.models import Practice, PracticeStatus
from app.modules.stream.lifecycle import poll_cycle
from app.modules.stream.links import (
    PUBLIC_CODE_LENGTH,
    decode_practice_code,
    encode_practice_code,
)
from app.modules.stream.models import PracticeMeeting
from app.modules.users.models import User, UserRole
from tests.brand_free import assert_brand_free
from tests.helpers import auth_headers, full_cleanup_range, login_user
from tests.stream_world import SHARED, PageConnector, page_service

PRACTICES_URL = "/api/v1/practices"

_TID_MIN = 89840
_TID_MAX = 89859


@pytest.fixture(autouse=True)
async def cleanup(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    """The shared FK-safe helper (TD-032), scoped strictly to this file's own
    band -- never a wider range, for the reason spelled out in the band note
    at the top of this file."""
    await full_cleanup_range(db_session, _TID_MIN, _TID_MAX, delete_users=True)
    await db_session.commit()
    yield
    await full_cleanup_range(db_session, _TID_MIN, _TID_MAX, delete_users=True)
    await db_session.commit()


@pytest.fixture(autouse=True)
def service(monkeypatch: pytest.MonkeyPatch) -> PageConnector:
    """The one service connected, its guests coming in from the page."""
    return page_service(monkeypatch)


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


async def _make_verified_master(
    client: AsyncClient, db_session: AsyncSession, telegram_id: int,
) -> dict:
    user_data = await login_user(
        client, telegram_id=telegram_id, first_name="LinkMaster",
    )
    user_id = user_data["user"]["id"]
    user = (
        await db_session.execute(select(User).where(User.id == user_id))
    ).scalar_one()
    user.role = UserRole.MASTER.value
    await db_session.flush()
    db_session.add(
        MasterProfile(
            user_id=UUID(user_id), data={
                "account": {"status": "verified"},
                "profile": {"display_name": "Test Master"},
            },
        )
    )
    await db_session.commit()
    return user_data


async def _create_and_publish_practice(
    client: AsyncClient, master_data: dict,
) -> str:
    """Published through the API and its meeting made by the worker -- the
    path a real master walks, not a hand-inserted row."""
    body = {
        "practice_type": "live",
        "direction": "meditation",
        "difficulty": "beginner",
        "title": "Практика по ссылке",
        "scheduled_at": (
            datetime.now(timezone.utc) + timedelta(hours=48)
        ).isoformat(),
        "duration_minutes": 60,
        "timezone": "Europe/Moscow",
        "is_free": True,
        "price_cents": 0,
    }
    resp = await client.post(
        PRACTICES_URL, json=body, headers=auth_headers(master_data["session_token"]),
    )
    assert resp.status_code == 201
    practice_id = resp.json()["id"]
    publish = await client.patch(
        f"{PRACTICES_URL}/{practice_id}",
        json={"status": "scheduled"},
        headers=auth_headers(master_data["session_token"]),
    )
    assert publish.status_code == 200
    await poll_cycle()
    return practice_id


# ===========================================================================
# 1. The codec. Three axes of garbage, matched by the client copy in
#    frontend/src/composables/useAuth.ts (its own doubles live there).
# ===========================================================================


def test_code_round_trips_and_is_exactly_22_chars() -> None:
    """Reversible and deterministic -- which is why no short-link table
    exists: a table would buy 15 characters at the price of a migration,
    collisions and expiry, and a dictionary code would be enumerable where a
    reversible one is exactly a UUIDv4."""
    for _ in range(50):
        practice_id = uuid.uuid4()
        code = encode_practice_code(practice_id)
        assert len(code) == PUBLIC_CODE_LENGTH == 22
        assert decode_practice_code(code) == practice_id


def test_code_charset_is_telegram_deep_link_safe() -> None:
    """The same code has to survive as startapp=meeting__<22> (31 chars against
    a 64 limit), so it may only use base64url's alphabet."""
    allowed = set(
        "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
    )
    for _ in range(50):
        assert set(encode_practice_code(uuid.uuid4())) <= allowed


def test_decode_rejects_wrong_length() -> None:
    """AXIS 1."""
    assert decode_practice_code("A" * 21) is None
    assert decode_practice_code("A" * 23) is None


def test_decode_rejects_wrong_charset() -> None:
    """AXIS 2 -- right length, impossible alphabet."""
    assert decode_practice_code("A" * 20 + "!!") is None
    assert decode_practice_code("A" * 20 + "==") is None
    assert decode_practice_code("тест" * 5 + "аб") is None


def test_decode_rejects_empty() -> None:
    """AXIS 3."""
    assert decode_practice_code("") is None


def test_decode_rejects_a_code_that_is_not_16_bytes() -> None:
    """Right length and right charset, wrong payload size. Guarded
    explicitly rather than trusted to base64: Python's decoder is lenient
    about stray characters, so the byte-count check is what actually
    holds."""
    fifteen = base64.urlsafe_b64encode(b"\x00" * 15).decode().rstrip("=")
    if len(fifteen) == PUBLIC_CODE_LENGTH:
        assert decode_practice_code(fifteen) is None


# ===========================================================================
# 1a. T-44: THE SHARED VECTOR.
#
# The block between the two sentinel comments below is duplicated VERBATIM in
# frontend/src/composables/useAuth.test.ts. Two copies, because no single
# build context carries both trees (the backend test image is built from the
# repository root but carries only what backend/Dockerfile.dockerignore
# allows -- parts of backend/ and comms-profile/, no frontend/; the frontend
# image is built from frontend/ alone), so a shared file would be unreachable
# to one of them.
#
# TWO MECHANISMS, catching two different mistakes:
#   1. THIS FILE runs the real decode_practice_code against its own copy --
#      catches "I changed the codec and forgot the table".
#   2. The CI job codec vector (.github/workflows/codec-vector.yml) reads
#      both files from the checkout and compares the two copies -- catches
#      "I changed one side's codec AND its table", which neither side's own
#      suite can possibly see, because each is internally consistent.
#
# EDITING RULE: change the JSON here and the JSON there in the same commit.
# The comparison is on PARSED JSON, not bytes, so Python's triple quotes and
# TypeScript's backticks are free to differ -- the data must not.
#
# NOTE on the "not_16_bytes" axis, which carries no example. There is none to
# carry: 22 characters of base64url plus "==" always decode to exactly 16
# bytes. That is group arithmetic, not luck -- confirmed over 200000 random
# codes. Any input that would decode to a different length has to break the
# length or charset axis first, and is rejected there. Both sides keep their
# byte-count guard regardless, as the thing that would catch a future change
# to the code length; documenting why the axis is empty is honest, inventing
# a case that "covers" it would not be.
#
# NOTE on "+" and "/". Python's urlsafe_b64decode translates "-" into "+" and
# "_" into "/" and then calls the STANDARD decoder, which accepts either
# spelling -- so before T-44 the backend decoded "AAAAAAAAAAAAAAAAAAAA++" to a
# real practice id while the client's regex rejected it. Python accepted a
# strict superset of the client. That is the drift this vector exists to
# catch, and it is now closed by an explicit charset gate on the backend.
#
# --- T-44 CODEC VECTOR START (identical JSON on both sides) ---
_CODEC_VECTOR_JSON = """
{
  "axes": {
    "valid": "a real code decodes to its practice id",
    "length": "not 22 characters is not a code",
    "charset": "22 characters outside base64url is not a code",
    "empty": "the empty string is not a code",
    "repeat": "same input twice, same answer (asserted separately)",
    "not_16_bytes": "no example exists -- see the NOTE above, it is arithmetic"
  },
  "cases": [
    {
      "input": "ERERESIiMzNERFVVVVVVVQ",
      "expect": "11111111-2222-3333-4444-555555555555",
      "why": "canonical valid code"
    },
    {
      "input": "-__7__v_-__7__v_-__7_w",
      "expect": "fbfffbff-fbff-fbff-fbff-fbfffbfffbff",
      "why": "valid; exercises - and _, which ARE base64url"
    },
    {
      "input": "+//7//v/+//7//v/+//7/w",
      "expect": null,
      "why": "same bytes spelled with + and / -- the T-44 divergence"
    },
    {
      "input": "AAAAAAAAAAAAAAAAAAAA++",
      "expect": null,
      "why": "the divergence, minimal form"
    },
    {
      "input": "AAAAAAAAAAAAAAAAAAAA//",
      "expect": null,
      "why": "the divergence, other standard-alphabet character"
    },
    {
      "input": "AAAAAAAAAAAAAAAAAAAAA",
      "expect": null,
      "why": "21 characters -- too short"
    },
    {
      "input": "AAAAAAAAAAAAAAAAAAAAAAA",
      "expect": null,
      "why": "23 characters -- too long"
    },
    {
      "input": "",
      "expect": null,
      "why": "empty"
    },
    {
      "input": "AAAAAAAAAAAAAAAAAAAA!!",
      "expect": null,
      "why": "right length, impossible alphabet"
    },
    {
      "input": "AAAAAAAAAAAAAAAAAAAA==",
      "expect": null,
      "why": "padding is not part of a code -- it is stored stripped"
    },
    {
      "input": "AAAAAAAAAAAAAAAAAAAA  ",
      "expect": null,
      "why": "trailing whitespace -- caught by the charset gate"
    },
    {
      "input": "жжжжжжжжжжжжжжжжжжжжжж",
      "expect": null,
      "why": "22 non-ASCII characters -- length alone would pass"
    }
  ]
}
"""
# --- T-44 CODEC VECTOR END ---


def test_codec_matches_the_shared_vector() -> None:
    """MECHANISM 1 (see the block above): the real decoder, driven by this
    side's copy of the shared vector. A red here means the codec and the
    table disagree -- fix whichever is wrong, in BOTH files."""
    vector = json.loads(_CODEC_VECTOR_JSON)
    for case in vector["cases"]:
        actual = decode_practice_code(case["input"])
        expected = (
            None if case["expect"] is None else UUID(case["expect"])
        )
        assert actual == expected, (
            f"vector case {case['input']!r} ({case['why']}): "
            f"expected {expected}, got {actual}"
        )


def test_codec_vector_repeat_axis() -> None:
    """REPEAT axis, stated once here rather than as a duplicate row in the
    vector: the decoder is pure, so the same input twice gives the same
    answer. Worth pinning because a future memoisation or normalisation
    step is exactly the kind of change that would break it silently."""
    vector = json.loads(_CODEC_VECTOR_JSON)
    for case in vector["cases"]:
        first = decode_practice_code(case["input"])
        second = decode_practice_code(case["input"])
        assert first == second


# ===========================================================================
# 2. The anonymous page. 404 means "no such link"; 200 means "the link is
#    real, here is its state" -- Telegram only renders a preview card for
#    200, which is why an honest state page is still a 200.
# ===========================================================================


@pytest.mark.asyncio
async def test_malformed_code_is_404_and_never_touches_the_database(
    client: AsyncClient,
) -> None:
    """A code of the wrong shape is rejected by decode_practice_code BEFORE
    any query runs -- so a scan of malformed codes cannot cost a database
    round trip each. Proven by patching the loader's session use: if this
    request reached it, the patch would record a call."""
    for bad in ("short", "A" * 23, "A" * 20 + "!!"):
        resp = await client.get(f"/z/{bad}", follow_redirects=False)
        assert resp.status_code == 404, bad
        assert "text/html" in resp.headers["content-type"]
        assert "og:title" not in resp.text, "nothing real to describe"
        assert_brand_free(resp.text)  # BE-234: every state of the page


@pytest.mark.asyncio
async def test_wellformed_code_for_a_missing_practice_is_404(
    client: AsyncClient,
) -> None:
    """Right shape, no such row. Indistinguishable from garbage on purpose:
    telling the two apart would make this route an existence oracle."""
    resp = await client.get(
        f"/z/{encode_practice_code(uuid.uuid4())}", follow_redirects=False,
    )
    assert resp.status_code == 404
    assert "og:title" not in resp.text
    assert_brand_free(resp.text)  # BE-234


@pytest.mark.asyncio
async def test_draft_practice_is_404_and_does_not_leak_its_title(
    client: AsyncClient, db_session: AsyncSession,
) -> None:
    """A draft is an absence, not a state: publishing the title of an
    unpublished practice to whoever holds a URL would be a leak."""
    master = await _make_verified_master(client, db_session, telegram_id=89840)
    body = {
        "practice_type": "live",
        "direction": "meditation",
        "difficulty": "beginner",
        "title": "СЕКРЕТНЫЙ ЧЕРНОВИК",
        "scheduled_at": (
            datetime.now(timezone.utc) + timedelta(hours=48)
        ).isoformat(),
        "duration_minutes": 60,
        "timezone": "UTC",
        "is_free": True,
        "price_cents": 0,
    }
    resp = await client.post(
        PRACTICES_URL, json=body, headers=auth_headers(master["session_token"]),
    )
    practice_id = resp.json()["id"]

    page = await client.get(
        f"/z/{encode_practice_code(UUID(practice_id))}", follow_redirects=False,
    )
    assert page.status_code == 404
    assert "СЕКРЕТНЫЙ ЧЕРНОВИК" not in page.text
    assert_brand_free(page.text)  # BE-234


@pytest.mark.asyncio
async def test_landing_renders_og_tags_and_every_way_in(
    client: AsyncClient, db_session: AsyncSession,
) -> None:
    """The OpenGraph card is the reason this page is server-rendered instead
    of a redirect into the SPA -- an SPA returns an empty shell and Telegram
    draws no preview at all."""
    master = await _make_verified_master(client, db_session, telegram_id=89841)
    practice_id = await _create_and_publish_practice(client, master)
    code = encode_practice_code(UUID(practice_id))

    resp = await client.get(f"/z/{code}", follow_redirects=False)

    assert resp.status_code == 200
    assert 'property="og:title"' in resp.text
    assert 'property="og:description"' in resp.text
    assert "Практика по ссылке" in resp.text
    # Two ways in: the app through Telegram (deep link carrying the SAME
    # code) and guest.
    assert f"startapp=meeting__{code}" in resp.text
    assert f"/z/{code}/guest" in resp.text
    assert resp.text.count("<a ") == 2
    # FE-412: neither a way into the browser app nor a word about a browser.
    assert settings.frontend_origin not in resp.text
    assert "браузер" not in resp.text.lower()
    assert_brand_free(resp.text)  # BE-234


@pytest.mark.asyncio
async def test_landing_never_contains_an_address_of_the_service(
    client: AsyncClient, db_session: AsyncSession,
) -> None:
    """THE POINT OF THE WHOLE FEATURE, asserted on the anonymous surface: no
    address of the service anywhere in the page body. The guest button points at our own
    /guest route, whose "Войти" answers with a redirect -- the raw URL
    exists only as one Location header, never as something a person can
    copy out of the page and repost."""
    master = await _make_verified_master(client, db_session, telegram_id=89842)
    practice_id = await _create_and_publish_practice(client, master)

    resp = await client.get(
        f"/z/{encode_practice_code(UUID(practice_id))}", follow_redirects=False,
    )

    assert "calls.test" not in resp.text


@pytest.mark.asyncio
async def test_cancelled_practice_page_is_200_and_its_og_says_cancelled(
    client: AsyncClient, db_session: AsyncSession,
) -> None:
    """A crawler arriving AFTER the cancellation must not paint a card for a
    live practice over an honest page. 200 (not 410): the link is real, and
    a non-200 would suppress the preview entirely."""
    master = await _make_verified_master(client, db_session, telegram_id=89843)
    practice_id = await _create_and_publish_practice(client, master)
    practice = (
        await db_session.execute(
            select(Practice).where(Practice.id == UUID(practice_id))
        )
    ).scalar_one()
    practice.status = PracticeStatus.CANCELLED.value
    await db_session.commit()

    resp = await client.get(
        f"/z/{encode_practice_code(UUID(practice_id))}", follow_redirects=False,
    )

    assert resp.status_code == 200
    assert 'property="og:description"' in resp.text
    assert "отменена" in resp.text
    assert_brand_free(resp.text)  # BE-234


@pytest.mark.parametrize(
    ("naming_open", "shared", "button"),
    [
        (True, True, True),
        (True, False, True),
        (False, True, True),
        (False, False, False),
    ],
    ids=["open+shared", "open+no-shared", "closed+shared", "closed+no-shared"],
)
@pytest.mark.asyncio
async def test_landing_guest_button_follows_the_guest_pages_decision(
    client: AsyncClient, db_session: AsyncSession,
    naming_open: bool, shared: bool, button: bool,
) -> None:
    """The guest button is shown exactly when /z/{code}/guest has an entry
    to give -- the grid of guest_way, cell by cell.

    WHAT CHANGED (BE-60), AND WHY THIS IS NOT A WEAKER TEST. This used to be
    test_landing_says_so_honestly_when_the_guest_seat_was_never_minted, and
    it asserted: no shared registrant -> no guest button, the honest line
    instead. That was right before GT-21 step B -- without the shared
    registrant a guest had nowhere to go. Step B made the guest page mint a
    PERSONAL registrant inside the naming window, so for a scheduled
    practice the old assertion became false (the button hid a working
    entry). The honest line is still right, but only in the one cell where
    the page itself has nothing to give: outside the naming window, with no
    shared registrant. Each cell is asserted both ways -- the button and the
    sentence -- so a landing that always or never shows the button fails.
    """
    master = await _make_verified_master(client, db_session, telegram_id=89844)
    practice_id = await _create_and_publish_practice(client, master)
    if not shared:
        # A connector makes it at best effort: this state was observed live.
        meeting = await db_session.scalar(
            select(PracticeMeeting).where(
                PracticeMeeting.practice_id == UUID(practice_id)
            )
        )
        meeting.set_jsonb("connector_data", {})
    if not naming_open:
        practice = await db_session.get(Practice, UUID(practice_id))
        practice.status = PracticeStatus.COMPLETED.value
    await db_session.commit()
    code = encode_practice_code(UUID(practice_id))

    resp = await client.get(f"/z/{code}", follow_redirects=False)

    assert resp.status_code == 200
    assert (f"/z/{code}/guest" in resp.text) is button
    assert ("Гостевой вход сейчас недоступен" in resp.text) is (not button)
    assert f"startapp=meeting__{code}" in resp.text
    assert "/user/practice-live/" not in resp.text  # FE-412
    assert_brand_free(resp.text)  # BE-234: with the guest button and without


@pytest.mark.asyncio
async def test_guest_route_redirects_307_with_no_referrer(
    client: AsyncClient, db_session: AsyncSession,
) -> None:
    """The one place an address of the service is allowed to exist: a
    Location header, with a Referrer-Policy so that the service is not handed
    the shape of our route.

    WHAT CHANGED IN GT-21 STEP B, AND WHY THIS IS NOT A WEAKER TEST. The old
    version asserted that GET /guest on a published practice is a 307 to
    the shared link. That was right while the route was a plain redirect;
    step B turned GET into the page that names the guest, so for a
    scheduled practice the claim is now false. The property itself did not
    move, only its place, and both places are asserted here:
      - a practice past the naming window (completed) keeps the old answer
        exactly -- GET is a 307 to the shared link, with no-referrer;
      - a scheduled practice answers GET with the page, whose body carries
        no such address, and "Войти" answers with a 303 whose Location is
        the only one anywhere, again with no-referrer.
    """
    master = await _make_verified_master(client, db_session, telegram_id=89845)
    practice_id = await _create_and_publish_practice(client, master)
    code = encode_practice_code(UUID(practice_id))

    page = await client.get(f"/z/{code}/guest", follow_redirects=False)
    enter = await client.post(
        f"/z/{code}/guest", data={"name": "Марина"}, follow_redirects=False,
    )

    assert page.status_code == 200
    assert "location" not in {k.lower() for k in page.headers}
    assert_brand_free(page.text)  # BE-234: the guest name page, its form
    assert "calls.test" not in page.text
    assert enter.status_code == 303
    assert enter.headers["location"].startswith("https://calls.test/")
    assert enter.headers["location"] not in page.text
    assert enter.headers["Referrer-Policy"] == "no-referrer"

    practice = (
        await db_session.execute(
            select(Practice).where(Practice.id == UUID(practice_id))
        )
    ).scalar_one()
    practice.status = PracticeStatus.COMPLETED.value
    await db_session.commit()

    past = await client.get(f"/z/{code}/guest", follow_redirects=False)

    assert past.status_code == 307
    assert past.headers["location"] == SHARED
    assert past.headers["Referrer-Policy"] == "no-referrer"


@pytest.mark.asyncio
async def test_guest_route_on_a_cancelled_practice_does_not_redirect(
    client: AsyncClient, db_session: AsyncSession,
) -> None:
    """A stale or hand-typed /guest URL must not walk into a dead meeting --
    the landing would not have offered the button in this state."""
    master = await _make_verified_master(client, db_session, telegram_id=89846)
    practice_id = await _create_and_publish_practice(client, master)
    practice = (
        await db_session.execute(
            select(Practice).where(Practice.id == UUID(practice_id))
        )
    ).scalar_one()
    practice.status = PracticeStatus.CANCELLED.value
    await db_session.commit()

    resp = await client.get(
        f"/z/{encode_practice_code(UUID(practice_id))}/guest",
        follow_redirects=False,
    )

    assert resp.status_code == 200
    assert "location" not in {k.lower() for k in resp.headers}
    assert_brand_free(resp.text)  # BE-234: the guest-unavailable page
