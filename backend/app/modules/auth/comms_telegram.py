# =============================================================================
# VELO Backend -- the Telegram sign-in through comms' login module (BE-284)
# =============================================================================
#
# "Log In With Telegram" (OpenID Connect) is comms' universal mechanics
# (comms deploy/contract/openapi.json, POST /api/v1/login/start and
# /api/v1/login/complete, the option `login`): comms keeps the
# state and the PKCE verifier, exchanges the code with Telegram and verifies
# the id_token; velo decides what the proved Telegram means for an account.
# Two doors use it: the browser sign-in and the link from the profile
# (browser_login.py, auth/router.py, auth/account_router.py) and the
# Telegram leg of MCP OAuth (mcp/oauth.py).
#
#   start()    -> POST /api/v1/login/start: where to send the browser
#                 (comms' authorize_url) and comms' `state`, under which the
#                 caller keeps its own context until the return;
#   complete() -> POST /api/v1/login/complete with the state and Telegram's
#                 code: the proved Telegram user, as a TelegramIdentity.
#
# THE BOT is comms' (the client id is the id of TELEGRAM_BOT_TOKEN, comms
# app/api/login.py): BotFather of that bot lists the Redirect URIs of both
# doors -- browser_login.return_url() and mcp/oauth.py callback_url().
#
# THE BROWSER is the caller's to bind (§16, steps 4 and 6): comms never sees
# it. The browser sign-in binds it with its mark (browser_login.py); the MCP
# door names the account on its consent page (mcp/oauth.py, FORGED POSTS).
#
# REFUSALS of complete, by class (REFUSAL_STATUS): the attempt unknown,
# expired or already taken -> the person starts again (expired); Telegram
# refused the code, its id_token failed, or Telegram did not answer -> the
# sign-in failed (failed) -- the same answer velo gave while it asked
# Telegram itself. comms down -> 502, a timeout -> 504; any other refusal
# (validation, unauthorized, not_found -- the option `login` off) -> 502
# and an error in the log (core/comms.py, comms_login_request).
#
# THE TIMEOUT of complete is COMPLETE_TIMEOUT_SECONDS: comms asks Telegram
# twice, each up to 10 s, and the contract asks the product to wait at least
# 25 s. The frontend waits longer still (stores/auth.ts, api/users.ts).
#
# SECRETS. The state and the code are never logged.
# =============================================================================

from dataclasses import dataclass
from typing import Any

from app.core.comms import (
    CommsLoginRefusalError,
    comms_answer_unexpected,
    comms_login_request,
)

START_PATH = "/api/v1/login/start"
COMPLETE_PATH = "/api/v1/login/complete"

# comms waits up to 10 s for each of Telegram's two answers; §16 asks the
# product to wait at least 25 s for complete.
COMPLETE_TIMEOUT_SECONDS = 30.0

# The refusals of POST /api/v1/login/complete, each with its status (§16).
REFUSAL_STATUS: dict[str, int] = {
    "login_unknown": 404,
    "login_expired": 410,
    "login_replayed": 409,
    "provider_refused": 422,
    "id_token_invalid": 502,
    "provider_unavailable": 503,
}

# The classes that mean "start again": the attempt is not (or no longer)
# there to complete. Every other class of REFUSAL_STATUS is a failed sign-in.
_EXPIRED_CLASSES = frozenset({"login_unknown", "login_expired", "login_replayed"})


@dataclass(frozen=True)
class TelegramIdentity:
    """The Telegram user comms proved."""

    telegram_id: int
    first_name: str | None
    last_name: str | None
    username: str | None
    photo_url: str | None
    # This sign-in gave the bot the right to write to the person: asked for
    # (bot_access) and granted on Telegram's page (§16, bot_access_granted).
    bot_access_granted: bool


class TelegramSignInRefusedError(Exception):
    """comms refused to complete the sign-in. `expired`: the person starts
    again; otherwise Telegram did not prove a user. `error_class` is comms'
    class, a word for the log; the phrase the person sees is the caller's."""

    def __init__(self, error_class: str) -> None:
        super().__init__(error_class)
        self.error_class = error_class
        self.expired = error_class in _EXPIRED_CLASSES


async def start(*, redirect_uri: str, bot_access: bool) -> tuple[str, str]:
    """Begin a Telegram sign-in that returns to `redirect_uri`.

    Returns (the URL to send the browser to, comms' state). comms refuses
    nothing a caller of velo can cause here, so any refusal is a 502.

    Raises:
        HTTPException: 502 / 504 (core/comms.py, comms_login_request).
    """
    payload = await comms_login_request(
        START_PATH,
        {
            "provider": "telegram",
            "redirect_uri": redirect_uri,
            "bot_access": bot_access,
        },
        refusals={},
    )
    if isinstance(payload, dict):
        url = payload.get("authorize_url")
        state = payload.get("state")
        if isinstance(url, str) and url and isinstance(state, str) and state:
            return url, state
    comms_answer_unexpected(START_PATH, payload)


# The keys of comms' `telegram` object, every one always present (§16).
_IDENTITY_KEYS = frozenset(
    {"id", "first_name", "last_name", "username", "photo_url", "bot_access_granted"}
)


def _text(value: Any) -> str | None:
    """A profile field of comms' answer: a string or null (§16: every key is
    always there, an empty or unusable value is null)."""
    if value is None or isinstance(value, str):
        return value or None
    raise ValueError("not a string")


async def complete(*, state: str, code: str) -> TelegramIdentity:
    """Finish the sign-in under comms' `state` with Telegram's `code`.

    Raises:
        TelegramSignInRefusedError: comms refused it (REFUSAL_STATUS).
        HTTPException: 502 / 504 (core/comms.py, comms_login_request), or 502
            for an answer without the proved user.
    """
    try:
        payload = await comms_login_request(
            COMPLETE_PATH,
            {"state": state, "code": code},
            refusals=REFUSAL_STATUS,
            timeout_seconds=COMPLETE_TIMEOUT_SECONDS,
        )
    except CommsLoginRefusalError as exc:
        raise TelegramSignInRefusedError(exc.error_class) from None
    telegram = payload.get("telegram") if isinstance(payload, dict) else None
    if isinstance(telegram, dict) and telegram.keys() >= _IDENTITY_KEYS:
        telegram_id = telegram["id"]
        granted = telegram["bot_access_granted"]
        if (
            isinstance(telegram_id, int)
            and not isinstance(telegram_id, bool)
            and telegram_id > 0
            and isinstance(granted, bool)
        ):
            try:
                return TelegramIdentity(
                    telegram_id=telegram_id,
                    first_name=_text(telegram["first_name"]),
                    last_name=_text(telegram["last_name"]),
                    username=_text(telegram["username"]),
                    photo_url=_text(telegram["photo_url"]),
                    bot_access_granted=granted,
                )
            except ValueError:
                pass
    comms_answer_unexpected(
        COMPLETE_PATH, telegram if isinstance(telegram, dict) else payload
    )
