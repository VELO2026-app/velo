# =============================================================================
# VELO Backend -- Tests: an invite link opens with Telegram and without (BE-267)
# =============================================================================
#
# core/app_links.py: an invite is https://<domains.api>/i/<startapp>, a page
# with two buttons -- the bot with the SAME startapp (the Mini App) and the
# invite's route of the browser app on https://<domains.frontend>. The page
# reads nothing: a well-formed value is 200 whether its token is live or
# not, a malformed one is the 404 page.
# =============================================================================
import inspect
import secrets
from uuid import uuid4

import pytest
from httpx import AsyncClient

from app.core import app_links
from app.core.app_links import (
    GROUP_INVITE,
    MASTER_INVITE,
    PRACTICE_ZOOM,
    SCHOOL_INVITE,
    invite_browser_url,
    invite_url,
    parse_invite,
    practice_browser_url,
)
from app.core.config import settings

BOT_URL = "https://telegram.me/velo_test_bot"

ROUTES = {
    MASTER_INVITE: "/master/invite/",
    GROUP_INVITE: "/groups/join/",
    SCHOOL_INVITE: "/schools/join/",
}


@pytest.fixture(autouse=True)
def _bot_url(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "telegram_bot_url", BOT_URL)


def test_an_invite_link_is_the_page_on_the_api_host() -> None:
    token = secrets.token_urlsafe(32)
    for kind in ROUTES:
        assert invite_url(kind, token) == f"{settings.api_origin}/i/{kind}{token}"


def test_the_browser_routes_are_the_frontends() -> None:
    """The routes of frontend/src/router/routes/master.ts and user.ts, on
    the frontend's own origin -- the screens parseStartParam lands on."""
    token = secrets.token_urlsafe(32)
    for kind, route in ROUTES.items():
        expected = f"{settings.frontend_origin}{route}{token}"
        assert invite_browser_url(kind, token) == expected
    practice_id = uuid4()
    assert practice_browser_url(practice_id) == (
        f"{settings.frontend_origin}/user/practice-live/{practice_id}"
    )
    assert settings.frontend_origin != settings.api_origin


def test_parse_invite_round_trips_what_invite_url_builds() -> None:
    token = secrets.token_urlsafe(32)
    for kind in ROUTES:
        param = invite_url(kind, token).rsplit("/i/", 1)[1]
        assert parse_invite(param) == (kind, token)


@pytest.mark.parametrize(
    "param",
    [
        "group_invite__",  # the kind alone
        "unknown__abc",  # no such kind
        f"{PRACTICE_ZOOM}{'a' * 22}",  # a kind, but not an invite's
        f"{GROUP_INVITE}{'a' * (64 - len(GROUP_INVITE) + 1)}",  # 65
        f"{SCHOOL_INVITE}a+b",  # outside [A-Za-z0-9_-]
        f"{SCHOOL_INVITE}a.b",
    ],
)
def test_parse_invite_refuses_what_is_not_an_invite(param: str) -> None:
    assert parse_invite(param) is None


def test_the_page_has_no_way_to_the_database_or_redis() -> None:
    """Read-nothing by construction: the endpoint takes the value and
    nothing else -- no session, no dependency (module header)."""
    params = inspect.signature(app_links.invite_page_endpoint).parameters
    assert list(params) == ["param"]


@pytest.mark.asyncio
@pytest.mark.parametrize("kind", list(ROUTES))
async def test_the_page_offers_telegram_and_the_browser(
    client: AsyncClient, kind: str,
) -> None:
    """A token nobody issued: 200 all the same -- the page does not look."""
    token = secrets.token_urlsafe(32)
    param = f"{kind}{token}"

    resp = await client.get(f"/i/{param}", follow_redirects=False)

    assert resp.status_code == 200
    # Telegram first, as the primary button; the browser second.
    telegram = f'class="btn btn--primary" href="{BOT_URL}?startapp={param}"'
    browser = (
        f'class="btn btn--secondary" '
        f'href="{settings.frontend_origin}{ROUTES[kind]}{token}"'
    )
    assert telegram in resp.text and browser in resp.text
    assert resp.text.index(telegram) < resp.text.index(browser)
    assert "Открыть в Telegram" in resp.text and "Открыть в браузере" in resp.text
    assert 'property="og:title"' in resp.text
    assert "default-src 'none'" in resp.headers["content-security-policy"]
    # The page is shared by every instance: no brand name in its words.
    assert "VELO" not in resp.text.split("</h1>", 1)[1]


@pytest.mark.asyncio
async def test_the_same_link_twice_is_the_same_page(client: AsyncClient) -> None:
    param = f"{GROUP_INVITE}{secrets.token_urlsafe(32)}"
    first = await client.get(f"/i/{param}")
    second = await client.get(f"/i/{param}")
    assert first.status_code == second.status_code == 200
    assert first.text == second.text


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "param",
    [
        "school__",
        "unknown__abc",
        f"{PRACTICE_ZOOM}{'a' * 22}",
        f"{MASTER_INVITE}{'a' * 64}",
        f"{GROUP_INVITE}a.b",
    ],
)
async def test_a_malformed_value_is_the_404_page(
    client: AsyncClient, param: str,
) -> None:
    resp = await client.get(f"/i/{param}")

    assert resp.status_code == 404
    assert "Ссылка не найдена" in resp.text
    assert "og:title" not in resp.text
    assert "startapp" not in resp.text
    assert settings.frontend_origin not in resp.text
