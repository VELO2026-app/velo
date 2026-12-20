# =============================================================================
# VELO Backend -- Tests: BE-234 -- no brand in what the backend shows
# =============================================================================
# Band 80980-81019 (the BE-234 handoff, telegram_id_bands.py).
#
# Owner ruling 20.12 (variant 1): every instance -- GooDo too -- is served by
# this backend, so what it shows a person or an AI client carries neither a
# brand's name nor its sign, and nothing stands in their place. Held here:
#   1. THE PUBLIC PAGE: public_page with every part it has and
#      not_a_link_page; every kind of /i/ invite. The states of /z/ are held
#      where they are built (test_zoom_public_link.py,
#      test_zoom_guest_entry.py).
#   2. THE NAMES IN ZOOM: one rule, registrant_names, by role -- the table
#      itself, then every place that sends a name: the host and the shared
#      link at publishing, a student at booking, the retry poller's
#      re-attempt of a host row and of a student row. The name sent and
#      meeting_display_name are one name for the same person.
#   3. THE MCP DOOR: the server's name and instructions, every tool and
#      every prompt the server lists (not a list of ours), every prompt's
#      text, the protected resource metadata.
# GET / is held in test_root.py.
#
# "No brand" is tests/brand_free.py -- one definition of the forms.
# =============================================================================
import json
from collections.abc import AsyncGenerator
from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest
from httpx import AsyncClient
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.app_links import INVITE_KINDS
from app.core.public_page import not_a_link_page, public_page
from app.modules.masters.models import MasterProfile
from app.modules.mcp.server import PRM_PATH, build_mcp_app
from app.modules.users.models import User, UserRole
from app.modules.zoom import retry_poller
from app.modules.zoom import service as zoom_service
from app.modules.zoom.models import (
    ZoomMeeting,
    ZoomRegistrant,
    ZoomRegistrantRole,
    ZoomRegistrantStatus,
)
from app.modules.zoom.service import meeting_display_name, registrant_names
from tests.brand_free import assert_brand_free, brand_forms_in
from tests.helpers import auth_headers, full_cleanup_range, login_user

BAND_MIN, BAND_MAX = 80980, 81019

PRACTICES_URL = "/api/v1/practices"
BOOKINGS_URL = "/api/v1/bookings"

HOST = ZoomRegistrantRole.HOST.value
STUDENT = ZoomRegistrantRole.STUDENT.value


@pytest.fixture(autouse=True)
async def _band(db_session: AsyncSession) -> AsyncGenerator[None, None]:
    await full_cleanup_range(db_session, BAND_MIN, BAND_MAX, delete_users=True)
    await db_session.commit()
    yield
    await full_cleanup_range(db_session, BAND_MIN, BAND_MAX, delete_users=True)
    await db_session.commit()


def test_the_check_sees_every_form_it_names() -> None:
    """The check itself: each form the backend ever wrote is found, and a
    plain Russian page is clean -- a check that finds nothing proves
    nothing."""
    for text, form in (
        ("VELO API", "VELO"),
        ("Дневник Velo", "Velo"),
        ("в приложении velo", "velo"),
        ("<h1 class='title'>VEL\u0398</h1>", "Θ"),
        ("<h1 class='title'>VEL\\u0398</h1>", "\\u0398"),
        ("<svg class='mark'></svg>", "<svg"),
        ("<h1>x</h1>", "<h1"),
        ("icons/velo-word-blue.svg", "velo-word"),
    ):
        assert form in brand_forms_in(text), text
    assert brand_forms_in("Вас пригласили. Откройте приглашение в Telegram.") == []


# ---------------------------------------------------------------------------
# 1. The public page
# ---------------------------------------------------------------------------

_CSP_NO_FORMS = (
    "default-src 'none'; "
    "style-src 'unsafe-inline' https://fonts.googleapis.com; "
    "font-src https://fonts.gstatic.com; "
    "img-src 'self' data:; "
    "form-action 'none'; base-uri 'none'"
)


def _body(html: str) -> str:
    return html.split("<body>", 1)[1]


def test_the_page_with_every_part_has_no_mark_and_no_name() -> None:
    """Every part public_page draws -- og tags, a primary and a secondary
    button, the hint, a form: no brand form, no mark, no title. The message
    is the first thing in <body>, and the CSS of the mark and the title is
    gone with them; the CSP is the one the page had."""
    resp = public_page(
        title="Практика",
        message="Практика\n14 августа в 19:30",
        status_code=200,
        og_title="Практика",
        og_description="14 августа в 19:30. Мастер: Анна.",
        buttons=[("https://t.me/bot?startapp=x", "Открыть в Telegram"),
                 ("/z/abc/guest", "Войти гостем")],
        hint="Подсказка.",
        form_html="<form method='post'><button class='btn'>Войти</button></form>",
        form_action="'self'",
        no_store=True,
    )
    html = resp.body.decode()
    assert_brand_free(html)
    assert _body(html).startswith("<p class='msg'>Практика\n14 августа в 19:30</p>")
    assert ".mark{" not in html and ".title{" not in html
    assert "<form method='post'>" in html
    assert 'property="og:title"' in html
    assert resp.headers["content-security-policy"] == _CSP_NO_FORMS.replace(
        "form-action 'none'", "form-action 'self'"
    )
    assert resp.headers["cache-control"] == "no-store"


def test_the_page_with_nothing_but_a_message_starts_with_it() -> None:
    """PUSTOTA: the 404 page -- no og, no buttons, no hint, no form. Its
    body is the message alone."""
    resp = not_a_link_page("Эта ссылка не работает.")
    html = resp.body.decode()
    assert resp.status_code == 404
    assert_brand_free(html)
    assert _body(html) == "<p class='msg'>Эта ссылка не работает.</p></body></html>"
    assert resp.headers["content-security-policy"] == _CSP_NO_FORMS


@pytest.mark.parametrize("kind", INVITE_KINDS)
async def test_every_invite_kind_is_a_page_without_a_brand(
    client: AsyncClient, kind: str
) -> None:
    resp = await client.get(f"/i/{kind}abcDEF123")
    assert resp.status_code == 200
    assert_brand_free(resp.text)
    assert _body(resp.text).startswith("<p class='msg'>Вас пригласили.")


async def test_a_value_that_is_no_invite_is_the_404_page_without_a_brand(
    client: AsyncClient,
) -> None:
    resp = await client.get("/i/unknown__abc")
    assert resp.status_code == 404
    assert_brand_free(resp.text)


# ---------------------------------------------------------------------------
# 2. The names in Zoom
# ---------------------------------------------------------------------------


class _Person:
    """The two attributes registrant_names reads, without a database."""

    def __init__(self, first: str | None, last: str | None) -> None:
        self.first_name = first
        self.last_name = last


@pytest.mark.parametrize(
    ("role", "first", "last", "expected"),
    [
        (HOST, "Иван", "Петров", ("Иван", "Петров")),
        (HOST, "Иван", None, ("Иван", "Master")),
        (HOST, None, "Петров", ("Host", "Петров")),
        (HOST, None, None, ("Host", "Master")),
        (HOST, "", "", ("Host", "Master")),
        (STUDENT, "Анна", "Смирнова", ("Анна", "Смирнова")),
        (STUDENT, "Анна", None, ("Анна", "User")),
        (STUDENT, None, "Смирнова", ("Student", "Смирнова")),
        (STUDENT, None, None, ("Student", "User")),
        (STUDENT, "", "", ("Student", "User")),
    ],
)
def test_the_rule_fills_a_missing_part_with_a_word_of_the_role(
    role: str, first: str | None, last: str | None, expected: tuple[str, str]
) -> None:
    """Each part on its own; an empty string is a missing part; both parts
    are never empty; meeting_display_name is the same two parts."""
    person = _Person(first, last)
    assert registrant_names(person, role) == expected
    assert meeting_display_name(person, role) == " ".join(expected)
    assert all(expected)
    assert_brand_free(" ".join(expected))


class _ZoomRecorder:
    """create_registrant, recorded: every name the backend sends Zoom."""

    def __init__(self) -> None:
        self.calls: list[dict] = []

    async def __call__(self, **kwargs) -> dict:
        self.calls.append(kwargs)
        n = len(self.calls)
        return {"registrant_id": f"be234-{n}", "join_url": f"https://zoom.us/w/{n}"}

    def names_for(self, email: str) -> tuple[str, str]:
        (call,) = [c for c in self.calls if c["email"] == email]
        return call["first_name"], call["last_name"]


@pytest.fixture
def zoom(monkeypatch: pytest.MonkeyPatch) -> _ZoomRecorder:
    recorder = _ZoomRecorder()
    monkeypatch.setattr(zoom_service, "create_registrant", recorder)
    monkeypatch.setattr(retry_poller, "create_registrant", recorder)
    return recorder


async def _person(
    client: AsyncClient,
    db_session: AsyncSession,
    tid: int,
    *,
    first: str | None,
    last: str | None,
    master: bool = False,
) -> tuple[dict, User]:
    """A signed-in person whose name parts are exactly `first`/`last`."""
    auth = await login_user(client, telegram_id=tid, first_name="x")
    uid = UUID(auth["user"]["id"])
    values: dict = {"first_name": first, "last_name": last}
    if master:
        values["role"] = UserRole.MASTER.value
        db_session.add(
            MasterProfile(user_id=uid, data={"account": {"status": "verified"}})
        )
    await db_session.execute(update(User).where(User.id == uid).values(**values))
    await db_session.commit()
    user = (
        await db_session.execute(
            select(User).where(User.id == uid).execution_options(
                populate_existing=True
            )
        )
    ).scalar_one()
    return auth, user


async def _published_practice(client: AsyncClient, master_auth: dict) -> str:
    body = {
        "practice_type": "live",
        "direction": "meditation",
        "difficulty": "beginner",
        "title": "Практика без имени",
        "scheduled_at": (datetime.now(UTC) + timedelta(hours=72)).isoformat(),
        "duration_minutes": 60,
        "timezone": "UTC",
        "is_free": True,
        "price_cents": 0,
    }
    headers = auth_headers(master_auth["session_token"])
    resp = await client.post(PRACTICES_URL, json=body, headers=headers)
    assert resp.status_code == 201, resp.text
    practice_id = resp.json()["id"]
    resp = await client.patch(
        f"{PRACTICES_URL}/{practice_id}", json={"status": "scheduled"},
        headers=headers,
    )
    assert resp.status_code == 200, resp.text
    return practice_id


async def _meeting(db_session: AsyncSession, practice_id: str) -> ZoomMeeting:
    return (
        await db_session.execute(
            select(ZoomMeeting)
            .where(ZoomMeeting.practice_id == UUID(practice_id))
            .execution_options(populate_existing=True)
        )
    ).scalar_one()


async def _row(
    db_session: AsyncSession, meeting: ZoomMeeting, user: User
) -> ZoomRegistrant:
    return (
        await db_session.execute(
            select(ZoomRegistrant)
            .where(
                ZoomRegistrant.zoom_meeting_id == meeting.id,
                ZoomRegistrant.user_id == user.id,
            )
            .execution_options(populate_existing=True)
        )
    ).scalar_one()


async def test_publishing_sends_the_host_and_the_shared_link_without_a_brand(
    client: AsyncClient, db_session: AsyncSession, zoom: _ZoomRecorder
) -> None:
    """A master with no name at all: his host registrant is "Host Master",
    the name meeting_display_name gives him; the shared link is "Guest
    Link". Until BE-234 these were "VELO Master" and "VELO Guest Link"."""
    master_auth, master = await _person(
        client, db_session, BAND_MIN, first=None, last=None, master=True
    )
    practice_id = await _published_practice(client, master_auth)
    meeting = await _meeting(db_session, practice_id)
    host_row = await _row(db_session, meeting, master)

    host = zoom.names_for(host_row.registration_email)
    assert host == ("Host", "Master")
    assert " ".join(host) == meeting_display_name(master, HOST)
    shared_email = zoom_service._shared_registration_email_for(meeting)
    assert zoom.names_for(shared_email) == ("Guest", "Link")
    for call in zoom.calls:
        assert_brand_free(f"{call['first_name']} {call['last_name']}")


async def test_booking_sends_the_student_without_a_brand(
    client: AsyncClient, db_session: AsyncSession, zoom: _ZoomRecorder
) -> None:
    """A student with a last name only: "Student Смирнова", sent at booking
    and given by meeting_display_name alike."""
    master_auth, _ = await _person(
        client, db_session, BAND_MIN + 1, first="Анна", last=None, master=True
    )
    practice_id = await _published_practice(client, master_auth)
    student_auth, student = await _person(
        client, db_session, BAND_MIN + 2, first=None, last="Смирнова"
    )
    resp = await client.post(
        BOOKINGS_URL, json={"practice_id": practice_id},
        headers=auth_headers(student_auth["session_token"]),
    )
    assert resp.status_code in (200, 201), resp.text
    row = await _row(db_session, await _meeting(db_session, practice_id), student)

    sent = zoom.names_for(row.registration_email)
    assert sent == ("Student", "Смирнова")
    assert " ".join(sent) == meeting_display_name(student, STUDENT)


@pytest.mark.parametrize(
    ("role", "first", "last", "expected"),
    [
        (HOST, "Иван", None, ("Иван", "Master")),
        (STUDENT, None, None, ("Student", "User")),
    ],
)
async def test_the_retry_sends_the_rule_of_the_rows_own_role(
    client: AsyncClient,
    db_session: AsyncSession,
    zoom: _ZoomRecorder,
    role: str,
    first: str | None,
    last: str | None,
    expected: tuple[str, str],
) -> None:
    """POVTOR: a create_failed row re-attempted by the retry poller sends
    the name its first attempt would have -- by the ROW's role. The host
    row is the case the poller got wrong before BE-234: it re-sent every
    row with the student's stand-in ("… User"), while meeting_display_name
    gave the host "… Master"."""
    master_auth, master = await _person(
        client, db_session, BAND_MIN + 3,
        first=first if role == HOST else "Анна",
        last=last if role == HOST else None,
        master=True,
    )
    practice_id = await _published_practice(client, master_auth)
    meeting = await _meeting(db_session, practice_id)
    if role == HOST:
        person = master
    else:
        student_auth, person = await _person(
            client, db_session, BAND_MIN + 4, first=first, last=last
        )
        resp = await client.post(
            BOOKINGS_URL, json={"practice_id": practice_id},
            headers=auth_headers(student_auth["session_token"]),
        )
        assert resp.status_code in (200, 201), resp.text
    row = await _row(db_session, meeting, person)
    row.status = ZoomRegistrantStatus.CREATE_FAILED.value
    row.zoom_registrant_id = None
    row.join_url = None
    await db_session.commit()
    zoom.calls.clear()

    assert await retry_poller._retry_registrant_one(row.id) is True

    assert zoom.names_for(row.registration_email) == expected
    assert " ".join(expected) == meeting_display_name(person, role)


# ---------------------------------------------------------------------------
# 3. The MCP door
# ---------------------------------------------------------------------------


async def test_the_server_says_what_it_does_not_whose_it_is() -> None:
    """The name and the instructions a client receives at initialize."""
    server = build_mcp_app().server
    assert server.name == "Practices and diary"
    assert server.instructions.startswith("A practice and diary app.")
    for text in (server.name, server.instructions, server.title or ""):
        assert_brand_free(text)


async def test_every_tool_and_prompt_the_server_lists_is_brand_free() -> None:
    """NEKHVATKA by construction: what the server LISTS, not a list of
    ours -- a tool added later is held too. Every tool whole (name, title,
    description, the input schema with its field descriptions,
    annotations), every prompt whole, and the text each prompt renders."""
    server = build_mcp_app().server
    tools = await server.list_tools()
    prompts = await server.list_prompts()
    assert tools and prompts
    for tool in tools:
        assert_brand_free(json.dumps(tool.model_dump(mode="json"), ensure_ascii=False))
    for prompt in prompts:
        assert_brand_free(
            json.dumps(prompt.model_dump(mode="json"), ensure_ascii=False)
        )
        rendered = await server.get_prompt(prompt.name, {})
        assert_brand_free(
            json.dumps(rendered.model_dump(mode="json"), ensure_ascii=False)
        )


async def test_two_builds_are_one_name() -> None:
    """POVTOR: main.py builds one server per process, tests one per test --
    the name is the same."""
    assert build_mcp_app().server.name == build_mcp_app().server.name


async def test_the_protected_resource_has_no_brand_name(client: AsyncClient) -> None:
    """The metadata an AI client reads to find where to sign in: its
    resource_name is the server's name."""
    resp = await client.get(PRM_PATH)
    assert resp.status_code == 200
    assert resp.json()["resource_name"] == "Practices and diary"
    assert_brand_free(resp.json()["resource_name"])
