# =============================================================================
# VELO Backend -- the links velo hands a person (BE-267)
# =============================================================================
#
# Every link velo builds for a person opens with Telegram AND without it:
#
#   - an invite (master, group, school) is https://<domains.api>/i/<startapp>:
#     a page with two buttons -- "Открыть в Telegram" (the bot with that
#     startapp, the Mini App as before) and "Открыть в браузере" (the
#     invite's route of the browser app on https://<domains.frontend>);
#   - a practice's /z/{code} pages (practices/router.py) carry the same two
#     buttons for the practice-live screen.
#
# THE STARTAPP VALUE IS BUILT HERE ONLY (start_param): Telegram opens a Mini
# App only for at most 64 characters of [A-Za-z0-9_-], so a value that would
# not open is refused where it is made, and tests/test_deeplink_limits.py
# measures every kind below. comms builds the notification buttons itself
# (`<action>__<param>`), not from here.
#
# THE BROWSER ROUTES are the frontend's (frontend/src/router/routes/
# master.ts: /master/invite/:token, /groups/join/:token, /schools/join/:token;
# routes/user.ts: /user/practice-live/:practiceId) -- the same screens
# parseStartParam (router/deepLinks.ts) lands a startapp on. A browser that
# is not signed in shows the sign-in first and returns to this path after it
# (loginDestination, platform/browser-login.ts) -- the path is the whole
# contract: the token in a path segment, no query, no fragment.
#
# THE /i/ PAGE IS ANONYMOUS AND READS NOTHING: no database, no Redis. It
# checks the FORM of the value only (a kind below and a token of the startapp
# alphabet, within Telegram's 64) -- whether the token is live, spent or
# someone else's is answered by the screen it leads to, exactly as when the
# link is opened in Telegram. Looking the token up here would turn the page
# into an oracle of which tokens are live, and a page anyone can fetch must
# not burn or extend a one-time master invite.
# =============================================================================
import re
from uuid import UUID

from fastapi import APIRouter, status
from fastapi.responses import HTMLResponse

from app.core.config import settings
from app.core.public_page import not_a_link_page, public_page

# The startapp limits of Telegram (tests/test_deeplink_limits.py).
START_PARAM_MAX = 64
_START_PARAM_ALPHABET = re.compile(r"^[A-Za-z0-9_-]+$")

# The kinds of startapp velo builds. The school kind is the short one on
# purpose (owner, 3 October): token_urlsafe(32) is 43 characters, "school__"
# + 43 = 51; the former "curator_group_invite__" made 65 and did not open.
MASTER_INVITE = "master_onboarding__"
GROUP_INVITE = "group_invite__"
SCHOOL_INVITE = "school__"
PRACTICE_ZOOM = "zoom__"
KINDS = (MASTER_INVITE, GROUP_INVITE, SCHOOL_INVITE, PRACTICE_ZOOM)

# The browser app's route of each invite kind (header).
INVITE_ROUTES = {
    MASTER_INVITE: "/master/invite/",
    GROUP_INVITE: "/groups/join/",
    SCHOOL_INVITE: "/schools/join/",
}
PRACTICE_LIVE_ROUTE = "/user/practice-live/"

# The invite page, mounted at the root like /z/ (main.py).
INVITE_PAGE = "/i/"

LABEL_TELEGRAM = "Открыть в Telegram"
LABEL_BROWSER = "Открыть в браузере"


def start_param(kind: str, value: str) -> str:
    """The startapp value of `kind` for `value`; ValueError for one Telegram
    would not open -- an unknown kind, an empty value, a character outside
    [A-Za-z0-9_-] or more than 64 characters in all."""
    param = f"{kind}{value}"
    if (
        kind not in KINDS
        or not value
        or len(param) > START_PARAM_MAX
        or not _START_PARAM_ALPHABET.match(param)
    ):
        raise ValueError(f"not a startapp Telegram opens: {param!r}")
    return param


def telegram_url(param: str) -> str:
    """The bot's link that opens the Mini App with `param`."""
    return f"{settings.telegram_bot_url}?startapp={param}"


def invite_url(kind: str, token: str) -> str:
    """The link of an invite: the /i/ page on the public API host."""
    return f"{settings.api_origin}{INVITE_PAGE}{start_param(kind, token)}"


def invite_browser_url(kind: str, token: str) -> str:
    """The invite's screen in the browser app."""
    return f"{settings.frontend_origin}{INVITE_ROUTES[kind]}{token}"


def practice_browser_url(practice_id: UUID) -> str:
    """The practice-live screen of a practice in the browser app."""
    return f"{settings.frontend_origin}{PRACTICE_LIVE_ROUTE}{practice_id}"


def parse_invite(param: str) -> tuple[str, str] | None:
    """(kind, token) of an invite startapp, or None for any other value."""
    for kind in INVITE_ROUTES:
        if param.startswith(kind):
            try:
                start_param(kind, param[len(kind):])
            except ValueError:
                return None
            return kind, param[len(kind):]
    return None


links_router = APIRouter(tags=["public"])


@links_router.get(INVITE_PAGE + "{param}")
async def invite_page_endpoint(param: str) -> HTMLResponse:
    """The page of an invite link: Telegram or the browser (header).

    ANONYMOUS AND READ-NOTHING BY CONSTRUCTION: no session, no Redis -- the
    route has no dependency to reach them. 404 for a value that is not an
    invite's startapp; 200 for every well-formed one, live or not.
    """
    invite = parse_invite(param)
    if invite is None:
        return not_a_link_page(
            "Эта ссылка не работает. Возможно, она скопирована не полностью."
        )
    kind, token = invite
    message = "Вас пригласили. Откройте приглашение в Telegram или в браузере."
    return public_page(
        title="Приглашение",
        message=message,
        status_code=status.HTTP_200_OK,
        og_title="Приглашение",
        og_description=message,
        buttons=[
            (telegram_url(param), LABEL_TELEGRAM),
            (invite_browser_url(kind, token), LABEL_BROWSER),
        ],
    )
