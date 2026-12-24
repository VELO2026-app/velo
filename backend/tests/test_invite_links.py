# =============================================================================
# VELO Backend -- Tests: the page of an invite link (BE-267, FE-412)
# =============================================================================
#
# core/app_links.py: an invite is https://<domains.api>/i/<startapp>, a page
# with one button -- the bot with the SAME startapp (the Mini App). Nothing on
# it leads to or speaks of the browser app (FE-412). The page reads nothing: a
# well-formed value is 200 whether its token is live or not, a malformed one
# is the 404 page.
# =============================================================================
import inspect
import secrets

import pytest
from httpx import AsyncClient

from app.core import app_links
from app.core.app_links import (
    GROUP_INVITE,
    MASTER_INVITE,
    PRACTICE_MEETING,
    SCHOOL_INVITE,
    invite_url,
    parse_invite,
)
from app.core.config import settings
from tests.brand_free import assert_brand_free

BOT_URL = "https://telegram.me/velo_test_bot"

INVITES = (MASTER_INVITE, GROUP_INVITE, SCHOOL_INVITE)


@pytest.fixture(autouse=True)
def _bot_url(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "telegram_bot_url", BOT_URL)


def test_an_invite_link_is_the_page_on_the_api_host() -> None:
    token = secrets.token_urlsafe(32)
    for kind in INVITES:
        assert invite_url(kind, token) == f"{settings.api_origin}/i/{kind}{token}"


def test_parse_invite_round_trips_what_invite_url_builds() -> None:
    token = secrets.token_urlsafe(32)
    for kind in INVITES:
        param = invite_url(kind, token).rsplit("/i/", 1)[1]
        assert parse_invite(param) == (kind, token)


@pytest.mark.parametrize(
    "param",
    [
        "group_invite__",  # the kind alone
        "unknown__abc",  # no such kind
        f"{PRACTICE_MEETING}{'a' * 22}",  # a kind, but not an invite's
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
@pytest.mark.parametrize("kind", INVITES)
async def test_the_page_offers_telegram_alone(
    client: AsyncClient, kind: str,
) -> None:
    """A token nobody issued: 200 all the same -- the page does not look.

    No brand anywhere on the page (BE-234). This used to be held only
    AFTER the "</h1>": the page carried the VELO wordmark and its "VELΘ"
    title on every instance, and only its words below were held free of
    the name. The owner's ruling 20.12 took the mark and the title off, so
    the whole page is held now."""
    token = secrets.token_urlsafe(32)
    param = f"{kind}{token}"

    resp = await client.get(f"/i/{param}", follow_redirects=False)

    assert resp.status_code == 200
    # One link on the page: the bot, as the primary button.
    telegram = f'class="btn btn--primary" href="{BOT_URL}?startapp={param}"'
    assert telegram in resp.text
    assert resp.text.count("<a ") == 1
    assert "Открыть в Telegram" in resp.text
    # FE-412: neither a way into the browser app nor a word about a browser.
    assert settings.frontend_origin not in resp.text
    assert "браузер" not in resp.text.lower()
    assert 'property="og:title"' in resp.text
    assert "default-src 'none'" in resp.headers["content-security-policy"]
    # The page is shared by every instance: no brand name, no mark.
    assert_brand_free(resp.text)


@pytest.mark.asyncio
async def test_the_same_link_twice_is_the_same_page(client: AsyncClient) -> None:
    param = f"{GROUP_INVITE}{secrets.token_urlsafe(32)}"
    first = await client.get(f"/i/{param}")
    second = await client.get(f"/i/{param}")
    assert first.status_code == second.status_code == 200
    assert first.text == second.text
    assert_brand_free(first.text)  # BE-234


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "param",
    [
        "school__",
        "unknown__abc",
        f"{PRACTICE_MEETING}{'a' * 22}",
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
    assert_brand_free(resp.text)  # BE-234: the 404 page is shared too
