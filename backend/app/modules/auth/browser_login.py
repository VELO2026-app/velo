# =============================================================================
# VELO Backend -- browser sign-in through Telegram (Standalone phase 3)
# =============================================================================
#
# The app opened in a browser or from the home screen has no initData. It
# signs in with "Log In With Telegram" (OpenID Connect, telegram_oidc.py):
#
#   1. start    -- the frontend asks for Telegram's URL. A fresh `state` is
#                  made here; what the callback will need (the PKCE verifier,
#                  the redirect URI, whether bot access was asked) is kept in
#                  Redis under that state, together with the sha256 of the
#                  browser's MARK -- a random string the frontend made and
#                  kept in its own storage;
#   2. Telegram  -- the person confirms; Telegram sends the browser back to
#                  the frontend's RETURN_PATH with `code` and `state`;
#   3. complete -- the frontend posts code, state and its mark. The state is
#                  TAKEN (GETDEL, once), the mark is compared with the stored
#                  hash BEFORE the code is exchanged, and only then Telegram
#                  is asked who this is.
#
# WHY THE MARK (login CSRF). Without it, someone could start a login with
# their own Telegram account, stop at the return, and hand the return link to
# a victim: the victim's browser would sign into the attacker's account and
# write their Diary there. The mark lives only in the browser that started
# the login, so a return opened anywhere else is refused -- here, and before
# any request to Telegram (the frontend refuses it too, without calling us).
#
# THE RETURN ADDRESS is the frontend's own origin, https://<domains.frontend>
# (see return_url). It is never taken from the client.
#
# SECRETS. The state, the mark, the code and the verifier are never logged.
# Redis keys hold the sha256 of the state; the value holds the sha256 of the
# mark, never the mark itself.
# =============================================================================

import hashlib
import hmac
import json
import secrets

from app.core.config import settings
from app.core.redis import get_redis
from app.modules.auth import telegram_oidc

# The frontend path Telegram sends the browser back to. The same literal is
# RETURN_PATH in frontend/src/platform/browser-login.ts; both must match the
# Redirect URI registered in BotFather (bot -> Login Widget -> Redirect URIs).
RETURN_PATH = "/auth/telegram/return"

# How long a started login waits for its return. Telegram's own page is the
# slow part (the person confirms in the Telegram app); ten minutes is the
# lifetime MCP OAuth gives the same leg.
LOGIN_TTL_SECONDS = 600

_KEY_PREFIX = "auth:browser_login:"


def return_url() -> str:
    """The redirect URI of the browser sign-in: the frontend's own origin
    (https://<domains.frontend>, BE-192) and RETURN_PATH.

    KNOWN CEILING -- one frontend per backend.
      1. Mechanics: the return address is built from the ONE frontend host of
         the instance (DOMAIN_FRONTEND). A second frontend on the same
         backend would be sent back to the first one's origin.
      2. Status: acknowledged by design.
      3. Task: none -- the Standalone phase 3 gate (dispatcher's answer, item
         1) fixed one frontend per server, and the passport has one
         domains.frontend.
      4. Unfreeze trigger: the passport gets a second frontend domain.
      5. Agreed fix: take the address from the Origin of the start request,
         check it against the instance's frontend hosts, and keep it under
         the state.
      6. Rejected: an address sent by the client and not checked -- the
         return address must never come from the client (module header).
    """
    return f"{settings.frontend_origin}{RETURN_PATH}"


def _key(state: str) -> str:
    return _KEY_PREFIX + hashlib.sha256(state.encode()).hexdigest()


def _mark_hash(mark: str) -> str:
    return hashlib.sha256(mark.encode()).hexdigest()


async def start(
    *, redirect_uri: str, mark: str, link_user_id: str | None = None
) -> tuple[str, str]:
    """Begin a sign-in for the browser holding `mark`, returning to
    `redirect_uri` (return_url(), checked by the caller).

    `link_user_id` (BE-270): the same Telegram sign-in started by a
    signed-in account to LINK Telegram to itself. Kept under the state, so
    a linking state is good only for the link's complete and a sign-in's
    state only for the sign-in's (is_link). The return address is the same
    one: BotFather knows one.

    Returns (Telegram URL, state). Bot access is always asked (owner ruling,
    Standalone §1 item 15.3): Telegram shows that consent on its own page.
    Raises RedisError.
    """
    state = secrets.token_urlsafe(32)
    login = telegram_oidc.start_login(
        redirect_uri=redirect_uri, state=state, bot_access=True
    )
    await get_redis().set(
        _key(state),
        json.dumps(
            {
                "redirect_uri": redirect_uri,
                "verifier": login.code_verifier,
                "bot_access": login.bot_access,
                "mark_hash": _mark_hash(mark),
                "link_user_id": link_user_id,
            }
        ),
        ex=LOGIN_TTL_SECONDS,
    )
    return login.url, state


async def take(state: str) -> dict | None:
    """The started sign-in under `state`, ONCE (GETDEL): a second taker --
    a reload, a double submit, another worker -- gets None. Raises
    RedisError."""
    raw = await get_redis().getdel(_key(state))
    return json.loads(raw) if raw is not None else None


def link_user_id(started: dict) -> str | None:
    """The account a started state links Telegram to (BE-270), or None for
    a sign-in's state."""
    return started.get("link_user_id")


def mark_matches(started: dict, mark: str) -> bool:
    """The browser presenting `mark` is the one that started the sign-in.
    Constant-time on the hashes."""
    return hmac.compare_digest(_mark_hash(mark), str(started.get("mark_hash", "")))
