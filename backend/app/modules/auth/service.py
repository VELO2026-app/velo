# =============================================================================
# VELO Backend -- Auth Service (updated Phase 7.3, FIX 2.2 + 2.3, QW-1,
#                               HIGH-1, CRITICAL-4, NO-LITERALS)
# =============================================================================
#
# RESPONSIBILITIES:
#   1. Validate Telegram WebApp initData (HMAC-SHA256)
#   2. Create or update User on login
#   3. Manage sessions in Redis (create / get / delete / delete-all)
#
# TELEGRAM initData VALIDATION:
#   Telegram sends a query string signed with HMAC-SHA256.
#   We verify the signature using our bot token to ensure the data
#   is authentic and not forged. See:
#   https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
#
# SESSION FORMAT IN REDIS:
#   Key:   session:{token}
#   Value: JSON {"user_id": "uuid", "telegram_id": 123, "created_at": "iso",
#                "method": "...", "client": "..." | null,
#                "last_seen_at": "iso"}
#   TTL:   30 days (configurable via SESSION_TTL_DAYS)
#
#   method / client / last_seen_at (BE-275) are what the person's list of
#   sessions shows: how the session was opened (SESSION_METHODS), the
#   User-Agent it was opened from (cut to CLIENT_MAX_CHARS), and when it was
#   last used. A session opened before BE-275 has none of the three: Redis
#   keeps it until its own TTL, nothing rewrites it, and the list shows
#   method and client as null and last_seen_at as its creation until it is
#   next used (touch_session writes last_seen_at then).
#
# SESSION ID (BE-275): the token is never shown back, not even to its own
#   holder in a list -- a list entry is named by session_id(token), the
#   first 32 hex digits of the token's sha256. Closing one session takes
#   that id and finds the token among the person's own index.
#
# SESSION INDEX (W-06, FIX 2.3):
#   Key:   user_sessions:{user_id}
#   Type:  Redis ZSET (Sorted Set), score = the token's END (its creation
#          plus the TTL it was given -- BE-360: the TTL is the instance's
#          settings and may change between two sign-ins)
#   TTL:   The longest TTL of its tokens (create_session: NX, then GT)
#   Purpose: Reverse index for logout-all. Sorted Set allows efficient
#            GC of ended tokens via ZREMRANGEBYSCORE on each login.
#            Prevents unbounded memory growth from dead session entries.
#
# CRITICAL-4: Rate limiting for POST /auth/telegram.
#   Max AUTH_RATE_LIMIT_MAX_REQUESTS requests per AUTH_RATE_LIMIT_WINDOW_SECONDS
#   per telegram_id.
#   Key: auth_rate:{telegram_id}, TTL = auth_rate_limit_window_seconds.
#   Prevents Redis OOM via session flooding from a replayed valid initData.
# =============================================================================

import hashlib
import hmac
import json
import secrets
from dataclasses import dataclass
from datetime import UTC, datetime
from urllib.parse import parse_qs
from uuid import UUID

import structlog
from redis.exceptions import RedisError
from sqlalchemy import func, text
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.database import get_session_factory
from app.core.events import emit_user_upserted  # Phase 6 / T0
from app.core.exceptions import TooManyRequestsError
from app.core.instance_settings import read_instance_settings
from app.core.ratelimit import count_in_window, limitable_source
from app.core.redis import get_redis
from app.core.telegram_links import TELEGRAM_LINK_DOMAIN, normalize_telegram_url
from app.modules.users.models import User

logger = structlog.get_logger()

# Session key prefix in Redis.
_SESSION_PREFIX = "session:"

# Reverse index prefix: ZSET of tokens per user (W-06, FIX 2.3).
_USER_SESSIONS_PREFIX = "user_sessions:"

# BE-275: how a session was opened -- the values of the session's "method".
SESSION_METHOD_TELEGRAM_MINI_APP = "telegram_mini_app"
SESSION_METHOD_TELEGRAM_BROWSER = "telegram_browser"
# BE-271: a sign-in by address and password, and the session a sign-up by
# email opens once the code proved the mailbox.
SESSION_METHOD_PASSWORD = "password"
SESSION_METHOD_REGISTRATION = "registration"
SESSION_METHODS = frozenset(
    {
        SESSION_METHOD_TELEGRAM_MINI_APP,
        SESSION_METHOD_TELEGRAM_BROWSER,
        SESSION_METHOD_PASSWORD,
        SESSION_METHOD_REGISTRATION,
    }
)

# BE-275: the User-Agent a session keeps, cut to this many characters.
CLIENT_MAX_CHARS = 200

# BE-275: last_seen_at is rewritten at most once per this many seconds per
# session -- every authenticated request reads the session, and a write per
# request would be a Redis write per request for a field shown in a list.
LAST_SEEN_STEP_SECONDS = 5 * 60

# BE-275: the length of a session's public id (hex digits of sha256).
_SESSION_ID_HEX = 32

# HIGH-1: Maximum clock skew tolerance for auth_date (seconds).
# Sourced from settings.auth_clock_skew_seconds -- no hardcoded magic number.
# Rejects initData with auth_date more than N seconds in the future,
# which would bypass the initData expiry check.


async def _get_session_ttl() -> int:
    """Session TTL in seconds: the instance's settings' session_ttl_days at
    THIS sign-in (BE-360), read in a short session of its own -- the callers
    of create_session hold none. A session already open keeps the TTL it
    was given (create_session: the index outlives each of its tokens)."""
    async with get_session_factory()() as session:
        days = (await read_instance_settings(session)).session_ttl_days
    return days * 24 * 60 * 60


# ---------------------------------------------------------------------------
# Telegram initData validation
# ---------------------------------------------------------------------------


class TelegramValidationError(Exception):
    """Raised when initData signature or content is invalid."""


@dataclass(frozen=True)
class TelegramInitData:
    """What validated initData hands back to the login handler.

    user: the parsed `user` object from initData.
    has_signature: whether the client sent a non-empty `signature` field.
        The login handler records it per person (BE-201, signature_stats.py):
        the measurement for BE-183, which moves the Mini App login onto
        Telegram's public-key check.
    """

    user: dict
    has_signature: bool


def validate_telegram_init_data(init_data: str, bot_token: str) -> TelegramInitData:
    """Validate and parse Telegram WebApp initData.

    Args:
        init_data: Raw query string from Telegram WebApp.
        bot_token: Bot token from BotFather.

    Returns:
        The parsed user data dict from Telegram and whether initData
        carried a non-empty `signature` field.

    Raises:
        TelegramValidationError: If signature is invalid or data expired.
    """
    # Parse the query string into key-value pairs.
    parsed = parse_qs(init_data, keep_blank_values=True)

    # Extract hash -- Telegram includes it for verification.
    received_hash = parsed.pop("hash", [None])[0]
    if not received_hash:
        raise TelegramValidationError("Missing hash in initData")
    # BE-44: a real hash is 64 lowercase hex characters, but parse_qs
    # decodes percent-encoding, so hash=%C3%A9 arrives as "é". A non-ASCII
    # str used to reach compare_digest and raise TypeError -- a 500, not the
    # 400 every other bad signature gets. Refused here as what it is: a
    # signature that cannot match. (Percent-encoded surrogates do not get
    # this far as surrogates: parse_qs decodes with errors="replace".)
    if not received_hash.isascii():
        raise TelegramValidationError("Invalid initData signature")

    # Build the data-check-string: sorted key=value pairs joined by \n.
    # Each value is taken as-is (first element of the list from parse_qs).
    data_check_pairs = sorted(f"{k}={v[0]}" for k, v in parsed.items())
    data_check_string = "\n".join(data_check_pairs)

    # Compute HMAC-SHA256:
    # 1. secret_key = HMAC-SHA256("WebAppData", bot_token)
    # 2. hash = HMAC-SHA256(secret_key, data_check_string)
    secret_key = hmac.new(b"WebAppData", bot_token.encode(), hashlib.sha256).digest()
    computed_hash = hmac.new(
        secret_key, data_check_string.encode(), hashlib.sha256
    ).hexdigest()

    # Compare hashes (constant-time to prevent timing attacks). As bytes:
    # compare_digest refuses non-ASCII str with TypeError, and received_hash
    # is ASCII by the check above, so both sides encode losslessly.
    if not hmac.compare_digest(
        computed_hash.encode("ascii"), received_hash.encode("ascii")
    ):
        raise TelegramValidationError("Invalid initData signature")

    # Check auth_date is not too old (5 minutes).
    auth_date_str = parsed.get("auth_date", [None])[0]
    if not auth_date_str:
        raise TelegramValidationError("Missing auth_date")

    try:
        auth_date = int(auth_date_str)
    except ValueError:
        raise TelegramValidationError("Invalid auth_date format") from None

    now = int(datetime.now(UTC).timestamp())
    if now - auth_date > settings.auth_init_data_ttl_seconds:
        raise TelegramValidationError("initData expired")

    # HIGH-1: Reject auth_date from the future (clock skew tolerance from config).
    # Without this, an attacker can set auth_date far in the future,
    # making the token valid indefinitely (now - future_date < 0 < ttl).
    if auth_date > now + settings.auth_clock_skew_seconds:
        raise TelegramValidationError("initData auth_date is in the future")

    # Parse user JSON from the query string.
    user_data_str = parsed.get("user", [None])[0]
    if not user_data_str:
        raise TelegramValidationError("Missing user in initData")

    # ERR-03: guard against malformed JSON in user field.
    # Without this, a corrupted or forged user value causes an
    # unhandled JSONDecodeError -> 500 instead of a clean 400.
    #
    # T-47: parsed WITHOUT a second decoding pass, and that is the whole
    # point -- do not "restore" one here.
    #
    # parse_qs (above) already percent-decodes, so `parsed` holds decoded
    # values and the data-check-string built from them is what the HMAC was
    # computed over. Applying urllib's unquote() again at this line meant the
    # string whose signature we verified and the string we actually parsed
    # could be TWO DIFFERENT STRINGS: decoding is not idempotent, so for a
    # class of inputs the second pass changes the value AFTER the signature
    # check has already passed on the first one. Everything downstream --
    # including the telegram_id used to look a user up -- then came from
    # something Telegram never signed.
    #
    # The rule this restores: the value that was signed and the value that is
    # used must be the same object, not two values that usually agree. A
    # check that the second decode "did not change anything" would not do:
    # that keeps two values and adds a rule about them, when the fix is to
    # have one value.
    #
    # Consequence, stated plainly: initData whose `user` was percent-encoded
    # a second time by some client no longer parses. Such input was never
    # signed in the form we were reading it, so refusing it is correct.
    # Genuine Telegram initData is unaffected -- it is signed exactly as it
    # arrives after one decoding pass.
    try:
        user_data = json.loads(user_data_str)
    except json.JSONDecodeError:
        raise TelegramValidationError(
            "Invalid user data in initData"
        ) from None

    # T-47: the id must exist and be an integer before this value is handed
    # back. Found while writing the MISSING-field double for this handoff:
    # signed initData whose user JSON simply had no "id" passed validation,
    # and the caller's telegram_user["id"] then raised KeyError -- an
    # unhandled 500 on external input, the same class ERR-03 above closes
    # for malformed JSON. Telegram always sends an integer id, so nothing
    # legitimate is refused here.
    #
    # The isinstance(dict) check is not redundant with ERR-03: `[1,2,3]` and
    # `"text"` are perfectly valid JSON, so json.loads accepts them, and it
    # was .get() below that then raised AttributeError -- a 500 by another
    # route. Both shapes are refused here, together.
    #
    # bool is excluded deliberately: it is a subclass of int in Python, and
    # a JSON `true` reaching a telegram_id lookup is not a user id.
    if not isinstance(user_data, dict):
        raise TelegramValidationError("Invalid user data in initData")
    user_id = user_data.get("id")
    if not isinstance(user_id, int) or isinstance(user_id, bool):
        raise TelegramValidationError("Invalid user data in initData")

    # `signature` is read from the same `parsed` the hash check used, first
    # value of a repeated key -- exactly the value that went into the
    # data-check-string above, so the flag is covered by the HMAC. An empty
    # `signature=` counts as absent: a real signature is never empty.
    has_signature = bool(parsed.get("signature", [""])[0])

    return TelegramInitData(user=user_data, has_signature=has_signature)


# ---------------------------------------------------------------------------
# Auth security: rate limiting
# ---------------------------------------------------------------------------
#
# NOTE: an initData anti-replay key (SET NX on sha256(init_data)) used to live
# here. It was removed because it broke the legitimate logout -> re-login flow:
# Telegram keeps window.Telegram.WebApp.initData constant for the lifetime of
# an open Mini App, so a second login reused the same string and was rejected
# until the key expired. Replay within the validity window is already bounded
# by validate_telegram_init_data(), which rejects initData whose auth_date is
# older than auth_init_data_ttl_seconds (or set in the future), and abusive
# bursts are bounded by check_auth_rate_limit() below.


# T-47: the per-source limiter, applied BEFORE the signature is checked.
#
# The multiplier, not a new config key: config.py is a production gate this
# handoff deliberately does not touch, and a knob with no operator asking for
# it is not worth a new instance value. It rides the two settings that
# already exist (auth_rate_limit_max_requests / _window_seconds) so tuning
# the auth limits still moves both together.
#
# WHY SO MUCH LOOSER than the per-telegram_id limit. This key is an IP
# address, and Telegram clients sit behind carrier NAT -- one address can be
# an entire mobile network's worth of legitimate people opening the Mini App
# at once. The per-account limit stays tight because it names one account;
# this one only has to make signature grinding cost a counter instead of
# costing nothing, so it is set where a burst of real users never reaches it.
# The two limits are about different things and neither replaces the other.
_SOURCE_RATE_LIMIT_MULTIPLIER = 20


async def check_source_rate_limit(source: str | None) -> None:
    """Cheap per-source limit, checked BEFORE the HMAC verification.

    T-47: check_auth_rate_limit below keys on telegram_id, which is only
    known AFTER initData has been parsed -- so before this function existed,
    an attacker guessing signatures was bounded by nothing but the cost of a
    HMAC, and the counter they would eventually trip was one they never
    reached. This runs first, on something known at connection time.

    A missing source, a non-address, and every address that is not a
    routable public one are passed, not limited -- core/ratelimit.py's
    limitable_source(), whose module docstring carries the full reasoning
    (the 644-logins-from-127.0.0.1 lesson and the degradation-to-OFF it
    leaves). The per-telegram_id limiter below is unaffected either way,
    and it is the one that names a specific account.

    Redis failures propagate: this limiter fails CLOSED (the login answers
    500), unchanged by BE-66 -- the guest path chose differently and says
    why at its own call site.

    Args:
        source: Client address, already validated by the middleware.

    Raises:
        TooManyRequestsError: If the per-source limit is exceeded.
    """
    if not limitable_source(source):
        return

    count = await count_in_window(
        get_redis(),
        f"auth_rate_src:{source}",
        settings.auth_rate_limit_window_seconds,
    )

    limit = settings.auth_rate_limit_max_requests * _SOURCE_RATE_LIMIT_MULTIPLIER
    if count > limit:
        raise TooManyRequestsError(
            "Too many auth attempts. Please try again later."
        )


async def check_auth_rate_limit(telegram_id: int) -> None:
    """Rate limit auth attempts per telegram_id.

    CRITICAL-4: Max 5 requests per 60 seconds per telegram_id.
    Uses core/ratelimit.count_in_window: INCR and EXPIRE NX in one
    MULTI/EXEC (TTL set only on the first increment, so the window is not
    reset on each request; BE-44 made the pair atomic).

    Prevents Redis OOM from session flooding via a replayed valid initData
    within its 5-minute window.

    Args:
        telegram_id: Telegram user ID (from validated initData).

    Raises:
        TelegramValidationError: If rate limit is exceeded.
    """
    count = await count_in_window(
        get_redis(),
        f"auth_rate:{telegram_id}",
        settings.auth_rate_limit_window_seconds,
    )
    if count > settings.auth_rate_limit_max_requests:
        raise TelegramValidationError(
            "Too many auth attempts. Please try again later."
        )


# ---------------------------------------------------------------------------
# User upsert (create or update on login)
# ---------------------------------------------------------------------------


async def upsert_user_on_login(
    telegram_user: dict,
    session: AsyncSession,
) -> User:
    """Find user by telegram_id or create a new one. Update profile on login.

    Uses INSERT ... ON CONFLICT DO UPDATE (P-1) to avoid race conditions
    when two requests arrive simultaneously for a new user.

    BE-196: the language written is settings.language_of(language_code) --
    Telegram's code if the instance has that language on, else the
    instance's default language. Telegram's own code stays in credentials.

    FIX 2.2: language is set only on INSERT (new users). Returning users
    keep their language preference set via PATCH /users/me. So is the name
    (BE-127).

    Args:
        telegram_user: Parsed user dict from Telegram initData.
        session: Database session (read-write).

    Returns:
        User object (new or existing, updated).
    """
    telegram_id = telegram_user["id"]
    now = datetime.now(UTC)

    # Telegram hands us photo_url on a host that may be dead (t.me was pulled
    # at the registry level on 2026-07-13). Rewrite it onto the live host ONCE,
    # here, at the only point where an avatar enters the system -- so nothing
    # downstream (schemas, views, the DB) ever sees a dead host.
    # See app/core/telegram_links.py.
    photo_url = normalize_telegram_url(
        telegram_user.get("photo_url"), TELEGRAM_LINK_DOMAIN
    )

    credentials = {
        "telegram_username": telegram_user.get("username"),
        "telegram_photo_url": photo_url,
        "language_code": telegram_user.get("language_code"),
    }

    # BE-196: the instance's language for this person ("uk-UA" -> "uk" if
    # the instance has uk on; anything else -> the instance's default).
    normalized_lang = settings.language_of(telegram_user.get("language_code"))

    # Atomic upsert: INSERT or UPDATE in a single statement.
    # No race condition possible -- PostgreSQL locks the row on conflict.
    stmt = (
        pg_insert(User)
        .values(
            telegram_id=telegram_id,
            first_name=telegram_user.get("first_name"),
            last_name=telegram_user.get("last_name"),
            avatar_url=photo_url,
            language=normalized_lang,
            credentials=credentials,
            last_login_at=now,
        )
        .on_conflict_do_update(
            index_elements=["telegram_id"],
            # FIX 2.2: language removed from set_ -- preserve user edits
            # via PATCH /users/me. Language is set on INSERT (new users)
            # but not overwritten on UPDATE (returning users).
            # BE-127 (PM-13): first_name and last_name are likewise written
            # on INSERT only -- the name is the person's own afterwards.
            # avatar_url syncs from Telegram.
            #
            # ONBOARDING: credentials is MERGED, not overwritten, on UPDATE.
            # `coalesce(users.credentials, '{}') || fresh` (JSONB concat)
            # overlays the fresh Telegram fields on top of the existing blob
            # while preserving keys that are not part of `fresh` -- notably
            # onboarding_completed, which the welcome flow writes via
            # PATCH /users/me. A plain overwrite here would wipe that flag on
            # every login.
            # COALESCE guards the NULL edge case: in PostgreSQL
            # `NULL || x` evaluates to NULL, which would silently drop the
            # whole blob. The column has server_default '{}', so NULL should
            # never occur via the ORM, but a stray direct UPDATE could set it;
            # coalesce(..., '{}') makes the merge resilient regardless.
            # On INSERT (new users) credentials = fresh, with no flag -> the
            # UserResponse schema reads a missing flag as False.
            set_={
                "avatar_url": photo_url,
                "credentials": func.coalesce(
                    User.credentials, text("'{}'::jsonb")
                ).op("||")(credentials),
                "last_login_at": now,
            },
        )
        .returning(User)
    )

    result = await session.execute(stmt)
    user = result.scalar_one()

    # Phase 6 / T0: project the identity into comms on EVERY login
    # upsert -- creation is the mandatory point (a recipient must
    # exist before any addressing), and re-emitting the snapshot on
    # returning users self-heals any projection drift for the cost of
    # one outbox row per login. A returning login changes no snapshot
    # field (the upsert does not touch the email column, `language` is
    # not in set_), so the snapshot_version trigger leaves the version alone and
    # comms reads the re-emit as a replay. Same transaction (ID-2).
    await emit_user_upserted(session, user)

    logger.info(
        "user_upserted",
        user_id=str(user.id),
    )

    return user


# ---------------------------------------------------------------------------
# Session management (Redis)
# ---------------------------------------------------------------------------


def session_id(token: str) -> str:
    """The public name of a session (module header, SESSION ID)."""
    return hashlib.sha256(token.encode()).hexdigest()[:_SESSION_ID_HEX]


def _client(user_agent: str | None) -> str | None:
    """The User-Agent as the session keeps it: cut, blank -> None."""
    if user_agent is None:
        return None
    value = user_agent.strip()[:CLIENT_MAX_CHARS]
    return value or None


async def create_session(
    user: User, *, method: str, user_agent: str | None
) -> str:
    """Create a new session in Redis and return the token.

    BE-275: `method` is how the session is opened (SESSION_METHODS) and
    `user_agent` the request's User-Agent -- both shown in the person's list
    of sessions. Keyword-only and without defaults: a sign-in path that
    forgot to say what it is fails at once instead of opening a session the
    list cannot name.

    Token is a cryptographically random 64-char string.
    Also registers the token in the user's session index (W-06)
    so logout-all can find and invalidate all sessions.

    FIX 2.3: Session index uses Sorted Set (ZSET) with the token's end
    (BE-360: now + its TTL, not its creation) as score instead of plain
    SET. On each login, expired tokens are garbage-collected via
    ZREMRANGEBYSCORE to prevent unbounded memory growth.

    CRITICAL-05: All Redis writes (SET + ZADD + ZREMRANGEBYSCORE + EXPIRE)
    are executed in a single MULTI/EXEC pipeline for atomicity.
    Without this, a crash between SET and ZADD could create an
    orphan session not tracked by the index.
    """
    if method not in SESSION_METHODS:
        raise ValueError(f"unknown session method {method!r}")
    token = secrets.token_urlsafe(48)
    redis = get_redis()
    ttl = await _get_session_ttl()
    now = datetime.now(UTC)
    now_ts = now.timestamp()

    session_data = json.dumps(
        {
            "user_id": str(user.id),
            "telegram_id": user.telegram_id,
            "created_at": now.isoformat(),
            "method": method,
            "client": _client(user_agent),
            "last_seen_at": now.isoformat(),
        }
    )

    session_key = f"{_SESSION_PREFIX}{token}"
    index_key = f"{_USER_SESSIONS_PREFIX}{user.id}"

    # The index's score is the token's OWN end (now + its TTL), not its
    # birth: the TTL is the instance's setting and an admin may change it on
    # the fly (BE-360), so a token's end is not "birth + the TTL of now".
    # GC removes exactly the tokens past their end -- a token given a longer
    # TTL before a change stays in the index, and logout-all still finds it.
    expires_ts = now_ts + ttl
    cutoff = now_ts

    # CRITICAL-05: MULTI/EXEC pipeline for atomic session creation.
    # All four operations execute as a single atomic unit.
    pipe = redis.pipeline(transaction=True)
    pipe.set(session_key, session_data, ex=ttl)
    pipe.zadd(index_key, {token: expires_ts})
    pipe.zremrangebyscore(index_key, "-inf", cutoff)
    # The index lives as long as its longest token: a TTL for a new index
    # (NX), a longer one for an index whose tokens end sooner (GT) -- never
    # a shorter one, which would drop tokens a lowered TTL left alive.
    pipe.expire(index_key, ttl, nx=True)
    pipe.expire(index_key, ttl, gt=True)
    results = await pipe.execute()

    # results[2] is the count of removed expired tokens from GC.
    removed = results[2]
    if removed:
        logger.debug(
            "session_index_gc",
            user_id=str(user.id),
            removed=removed,
        )

    logger.info("session_created", user_id=str(user.id))
    return token


async def get_session(token: str) -> dict | None:
    """Retrieve session data from Redis by token.

    Returns parsed dict or None if session expired/doesn't exist.
    """
    redis = get_redis()
    data = await redis.get(f"{_SESSION_PREFIX}{token}")
    if data is None:
        return None
    return json.loads(data)


async def touch_session(token: str, data: dict) -> None:
    """Move the session's last_seen_at to now, at most once per
    LAST_SEEN_STEP_SECONDS (BE-275). `data` is what get_session returned.

    SET XX KEEPTTL: XX writes only over a key that still exists. Without
    it, a session closed between the read and this write (logout, close
    another, a password change) would be written back -- and KEEPTTL on a
    key that is not there sets none, so it would come back for good.

    A Redis failure here is logged and swallowed: the request was already
    authenticated by the read, and last_seen_at is what a list shows, not
    what lets anyone in. Failing the request for it would turn a cosmetic
    write into an outage of every authenticated endpoint.
    """
    now = datetime.now(UTC)
    seen = data.get("last_seen_at") or data.get("created_at")
    try:
        if seen is not None and (
            now - datetime.fromisoformat(seen)
        ).total_seconds() < LAST_SEEN_STEP_SECONDS:
            return
    except (TypeError, ValueError):
        pass  # an unreadable stamp is rewritten below
    try:
        await get_redis().set(
            f"{_SESSION_PREFIX}{token}",
            json.dumps({**data, "last_seen_at": now.isoformat()}),
            xx=True,
            keepttl=True,
        )
    except RedisError:
        logger.warning("session_touch_failed")


async def list_sessions(user_id: UUID) -> list[tuple[str, dict]]:
    """The person's live sessions as (token, data), newest use first.

    Read off the index (user_sessions:{user_id}); a token whose session
    key is gone (expired by TTL, the index not yet collected) is skipped.
    """
    redis = get_redis()
    tokens = await redis.zrange(f"{_USER_SESSIONS_PREFIX}{user_id}", 0, -1)
    if not tokens:
        return []
    raw = await redis.mget([f"{_SESSION_PREFIX}{t}" for t in tokens])
    out: list[tuple[str, dict]] = []
    for token, value in zip(tokens, raw, strict=True):
        if value is None:
            continue
        out.append((token, json.loads(value)))
    out.sort(
        key=lambda item: item[1].get("last_seen_at") or item[1]["created_at"],
        reverse=True,
    )
    return out


async def delete_session_by_id(user_id: UUID, public_id: str) -> bool:
    """Close the person's session named `public_id` (session_id).

    Looked up among the person's OWN index only, so an id of somebody
    else's session finds nothing -- the same answer as an id that never
    existed. Returns whether a session was closed.
    """
    redis = get_redis()
    tokens = await redis.zrange(f"{_USER_SESSIONS_PREFIX}{user_id}", 0, -1)
    for token in tokens:
        if session_id(token) == public_id:
            existed = await redis.exists(f"{_SESSION_PREFIX}{token}")
            await delete_session(token, user_id=user_id)
            return bool(existed)
    return False


async def delete_sessions_except(user_id: UUID, keep_token: str | None) -> int:
    """Close every session of the person except `keep_token` (BE-275).

    keep_token=None closes all of them (a password reset: there is no
    current session to keep). The index is read and the sessions deleted in
    one Lua script, for the reason delete_all_sessions gives (QW-1): a
    session created between a read and a delete outside the script would be
    lost from the index. The kept token stays in the index.

    Returns:
        The number of sessions closed.
    """
    redis = get_redis()
    lua_script = """
local index_key = KEYS[1]
local session_prefix = ARGV[1]
local keep = ARGV[2]
local tokens = redis.call('ZRANGE', index_key, 0, -1)
local closed = 0
for _, token in ipairs(tokens) do
    if token ~= keep then
        redis.call('DEL', session_prefix .. token)
        redis.call('ZREM', index_key, token)
        closed = closed + 1
    end
end
return closed
"""
    count = await redis.eval(
        lua_script,
        1,
        f"{_USER_SESSIONS_PREFIX}{user_id}",
        _SESSION_PREFIX,
        keep_token or "",
    )
    if count:
        logger.info(
            "sessions_closed_except_current",
            user_id=str(user_id),
            count=count,
            kept=keep_token is not None,
        )
    return int(count)


async def delete_session(token: str, user_id: UUID | None = None) -> None:
    """Delete a single session from Redis.

    FIX 2.3: Also removes token from user's Sorted Set index
    if user_id is provided. Prevents stale entries in the index.
    """
    redis = get_redis()
    await redis.delete(f"{_SESSION_PREFIX}{token}")

    # Clean up index entry if we know the user.
    if user_id is not None:
        index_key = f"{_USER_SESSIONS_PREFIX}{user_id}"
        await redis.zrem(index_key, token)

    logger.info("session_deleted")


async def delete_all_sessions(user_id: UUID) -> int:
    """Delete all sessions for a user (W-06: logout-all).

    FIX 2.3: Uses ZRANGE on Sorted Set index to find all tokens,
    then deletes session keys + index atomically via pipeline.

    QW-1 (CORRECTED): The original pipeline(transaction=True) approach
    had a race condition -- ZRANGE ran outside the pipeline, so a
    concurrent create_session could insert a new token between the
    ZRANGE read and the pipeline DELETE, losing that token from the
    index forever.

    Fix: Lua script executes ZRANGE + DEL atomically on the Redis
    server side. Redis is single-threaded in command execution, so
    no other command can interleave between ZRANGE and DEL within
    the Lua script.

    Returns:
        Number of sessions deleted.
    """
    redis = get_redis()
    index_key = f"{_USER_SESSIONS_PREFIX}{user_id}"
    session_prefix = _SESSION_PREFIX

    # Lua script: atomically read all tokens and delete index + sessions.
    # KEYS[1] = index_key (the ZSET)
    # ARGV[1] = session key prefix
    # Returns the number of sessions deleted.
    lua_script = """
local index_key = KEYS[1]
local session_prefix = ARGV[1]
local tokens = redis.call('ZRANGE', index_key, 0, -1)
if #tokens == 0 then
    return 0
end
local keys_to_delete = {index_key}
for _, token in ipairs(tokens) do
    table.insert(keys_to_delete, session_prefix .. token)
end
redis.call('DEL', unpack(keys_to_delete))
return #tokens
"""

    count = await redis.eval(lua_script, 1, index_key, session_prefix)

    if count:
        logger.info(
            "all_sessions_deleted",
            user_id=str(user_id),
            count=count,
        )

    return int(count)
