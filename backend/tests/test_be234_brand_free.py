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
#      where they are built (test_public_link.py, test_be422_routes.py).
#   2. THE NAMES IN A MEETING: one rule, names_of, by role -- what a service
#      registers a person under and what the call shows of him are one name.
#      That it is sent, on a first attempt and on a repeat alike, is
#      test_be422_people.py's; the shared registration of a connector that
#      has one -- its own tests'.
#   3. THE MCP DOOR: the server's name and instructions, every tool and
#      every prompt the server lists (not a list of ours), every prompt's
#      text, the protected resource metadata.
# GET / is held in test_root.py.
#
# "No brand" is tests/brand_free.py -- one definition of the forms.
# =============================================================================
import json
from collections.abc import AsyncGenerator
from uuid import UUID

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.app_links import INVITE_KINDS
from app.core.public_page import not_a_link_page, public_page
from app.modules.masters.models import MasterProfile
from app.modules.mcp.server import PRM_PATH, build_mcp_app
from app.modules.stream.models import MeetingParticipant
from app.modules.stream.people import names_of, person_of
from app.modules.users.models import User
from tests.brand_free import assert_brand_free, brand_forms_in
from tests.helpers import full_cleanup_range, login_user

BAND_MIN, BAND_MAX = 80980, 81019

PRACTICES_URL = "/api/v1/practices"
BOOKINGS_URL = "/api/v1/bookings"

HOST = "host"
STUDENT = "student"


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
        og_description="14 августа в 19:30. Ведёт Анна.",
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
# 2. The names in a meeting
# ---------------------------------------------------------------------------


async def _assert_named(
    user: User, role: str, expected: tuple[str, str], session: AsyncSession
) -> None:
    """The rule and the person of his registration -- on every attempt -- are
    the same two parts, by the ROW's role; neither is empty."""
    assert await names_of(user, is_host=role == HOST, session=session) == expected
    row = MeetingParticipant(role=role, contact_email="a@b.c")
    person = await person_of(row, user, session)
    assert (person.first_name, person.last_name) == expected
    assert person.display_name == " ".join(expected)
    assert all(expected)
    assert_brand_free(" ".join(expected))


@pytest.mark.parametrize(
    ("first", "last", "expected"),
    [
        ("Анна", "Смирнова", ("Анна", "Смирнова")),
        ("Анна", None, ("Анна", "User")),
        (None, "Смирнова", ("Student", "Смирнова")),
        (None, None, ("Student", "User")),
        ("", "", ("Student", "User")),
    ],
)
async def test_a_student_without_a_part_has_a_word_of_the_role(
    db_session: AsyncSession,
    first: str | None,
    last: str | None,
    expected: tuple[str, str],
) -> None:
    """Each part of the account on its own; an empty string is a missing one."""
    user = User(id=UUID(int=1), first_name=first, last_name=last)
    await _assert_named(user, STUDENT, expected, db_session)


@pytest.mark.parametrize(
    ("in_profile", "expected"),
    [
        ("Иван Петров", ("Иван", "Петров")),
        ("Анна Мария Ковальчук", ("Анна", "Мария Ковальчук")),
        ("Иван", ("Иван", "Master")),
    ],
)
async def test_the_host_is_named_by_his_profile_in_two_parts(
    client: AsyncClient,
    db_session: AsyncSession,
    in_profile: str,
    expected: tuple[str, str],
) -> None:
    """The host is there as a master (BE-127): the first word of his
    profile's name, then the rest; for one word the last name is the owner's
    word for him. The rule used to fill the account's missing parts with
    "Host" and "Master": the account is not asked any more, and a profile's
    name always has a first word."""
    auth = await login_user(client, telegram_id=BAND_MIN + 9, first_name="Account")
    user = await db_session.get(User, UUID(auth["user"]["id"]))
    db_session.add(
        MasterProfile(
            user_id=user.id,
            data={
                "account": {"status": "verified"},
                "profile": {"display_name": in_profile},
            },
        )
    )
    await db_session.commit()
    await _assert_named(user, HOST, expected, db_session)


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
