# =============================================================================
# VELO Backend -- the links velo hands a person (BE-267)
# =============================================================================
#
# A link velo builds for a person is a page on the public API host, and the
# page leads into the app through Telegram:
#
#   - an invite (master, group, school, students) is
#     https://<domains.api>/i/<startapp>:
#     a page with one button, "Открыть в Telegram" (the bot with that
#     startapp, the Mini App as before);
#   - a practice's /z/{code} pages (practices/router.py) carry the same button
#     for the practice-live screen.
#
# NO BUTTON INTO THE BROWSER APP (FE-412, owner, 11 December): there is no
# user mode in the browser for now. The browser app's own routes are as they
# were; these pages only stop linking to them.
#
# THE STARTAPP VALUE IS BUILT HERE ONLY (start_param): Telegram opens a Mini
# App only for at most 64 characters of [A-Za-z0-9_-], so a value that would
# not open is refused where it is made, and tests/test_deeplink_limits.py
# measures every kind below. comms builds the notification buttons itself
# (`<action>__<param>`), not from here.
#
# THE /i/ PAGE IS ANONYMOUS AND READS NOTHING: no database, no Redis. It
# checks the FORM of the value only (a kind below and a token of the startapp
# alphabet, within Telegram's 64) -- whether the token is live, spent or
# someone else's is answered by the screen it leads to, exactly as when the
# bot's link is opened directly. Looking the token up here would turn the page
# into an oracle of which tokens are live, and a page anyone can fetch must
# not burn or extend a one-time master invite.
# =============================================================================
import re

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
# BE-370: the master's one reusable link into his students ("students__" +
# 43 = 53).
STUDENT_INVITE = "students__"
PRACTICE_MEETING = "meeting__"
# BE-368: the one-time link of a «Личная» (one_on_one) practice
# ("personal__" + 43 = 53). Spent by the first signed-in person who opens
# it in the app (practices/one_on_one_service.py open_link) -- never by
# this page, which reads nothing (header): a messenger's preview fetches
# the page and spends nothing.
PERSONAL_INVITE = "personal__"
KINDS = (
    MASTER_INVITE,
    GROUP_INVITE,
    SCHOOL_INVITE,
    STUDENT_INVITE,
    PRACTICE_MEETING,
    PERSONAL_INVITE,
)

# The kinds the /i/ page opens.
INVITE_KINDS = (
    MASTER_INVITE, GROUP_INVITE, SCHOOL_INVITE, STUDENT_INVITE, PERSONAL_INVITE,
)

# The invite page, mounted at the root like /z/ (main.py).
INVITE_PAGE = "/i/"

LABEL_TELEGRAM = "Открыть в Telegram"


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


def parse_invite(param: str) -> tuple[str, str] | None:
    """(kind, token) of an invite startapp, or None for any other value."""
    for kind in INVITE_KINDS:
        if param.startswith(kind):
            try:
                start_param(kind, param[len(kind):])
            except ValueError:
                return None
            return kind, param[len(kind):]
    return None


INVITATION_TITLE = "Приглашение"
INVITATION_MESSAGE = "Вас пригласили. Откройте приглашение в Telegram."


def invitation_page(param: str) -> HTMLResponse:
    """The page that says an invitation and nothing of what it is to: an
    invite's (below), and a practice for its master's own people (BE-402,
    practices/router.py). One button, into Telegram with `param`."""
    return public_page(
        title=INVITATION_TITLE,
        message=INVITATION_MESSAGE,
        status_code=status.HTTP_200_OK,
        og_title=INVITATION_TITLE,
        og_description=INVITATION_MESSAGE,
        buttons=[(telegram_url(param), LABEL_TELEGRAM)],
    )


links_router = APIRouter(tags=["public"])


@links_router.get(INVITE_PAGE + "{param}")
async def invite_page_endpoint(param: str) -> HTMLResponse:
    """The page of an invite link: its way into Telegram (header).

    ANONYMOUS AND READ-NOTHING BY CONSTRUCTION: no session, no Redis -- the
    route has no dependency to reach them. 404 for a value that is not an
    invite's startapp; 200 for every well-formed one, live or not.
    """
    if parse_invite(param) is None:
        return not_a_link_page(
            "Эта ссылка не работает. Возможно, она скопирована не полностью."
        )
    return invitation_page(param)
