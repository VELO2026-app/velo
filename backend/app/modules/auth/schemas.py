# =============================================================================
# VELO Backend — Auth Schemas
# =============================================================================
#
# Pydantic models for auth request/response validation.
# FastAPI auto-generates OpenAPI docs from these.
#
# NOTE: UserResponse lives in users/schemas.py (moved in Phase 1.4).
# Imported here for AuthResponse backward compatibility.
# =============================================================================

from datetime import datetime
from typing import Annotated

from pydantic import BaseModel, Field

from app.core.text import PersonName
from app.modules.users.schemas import UserResponse


class TelegramAuthRequest(BaseModel):
    """POST /api/v1/auth/telegram — request body."""

    init_data: str = Field(
        ...,
        description="Raw initData string from Telegram WebApp",
        min_length=1,
    )


class AuthResponse(BaseModel):
    """POST /api/v1/auth/telegram — response body."""

    user: UserResponse
    session_token: str


# -- Browser sign-in through Telegram (Standalone phase 3) --------------------
#
# The MARK is a random string the browser keeps while the person is away at
# Telegram (modules/auth/browser_login.py, WHY THE MARK). The frontend makes
# it with 32 random bytes in base64url (43 characters); the bounds below leave
# room and refuse anything that is not that alphabet.

Mark = Annotated[str, Field(min_length=32, max_length=128, pattern=r"^[A-Za-z0-9_-]+$")]


class BrowserLoginStartRequest(BaseModel):
    """POST /api/v1/auth/telegram/browser/start -- request body."""

    mark: Mark


class BrowserLoginStartResponse(BaseModel):
    """Where to send the browser, and the state the frontend keeps next to
    its mark until the return."""

    url: str
    state: str


class BrowserLoginCompleteRequest(BaseModel):
    """POST /api/v1/auth/telegram/browser/complete -- request body.

    `code` and `state` are what Telegram put on the return address; `mark` is
    the browser's own. `language` is the browser's language tag: untrusted,
    optional, bounded here, and used only through settings.language_of and only
    when the account is created (auth/service.py, upsert_user_on_login).
    """

    code: str = Field(..., min_length=1, max_length=512)
    state: str = Field(..., min_length=1, max_length=256)
    mark: Mark
    language: str | None = Field(default=None, max_length=35)


class BrowserLoginResponse(AuthResponse):
    """POST /api/v1/auth/telegram/browser/complete -- response body: the same
    as POST /auth/telegram, plus whether THIS sign-in gave the bot the right
    to write to the person (comms' bot_access_granted, comms_telegram.py)."""

    bot_access_granted: bool


class SessionItem(BaseModel):
    """GET /api/v1/auth/sessions -- one of the person's live sessions
    (BE-275). `id` names it for DELETE /auth/sessions/{id}; the token is
    never shown. `method` and `client` are null for a session opened before
    BE-275 (auth/service.py, SESSION FORMAT IN REDIS)."""

    id: str
    method: str | None
    client: str | None
    created_at: datetime
    last_seen_at: datetime
    current: bool


class SessionsClosedResponse(BaseModel):
    """POST /api/v1/auth/sessions/close-others -- how many were closed."""

    closed: int


# ---------------------------------------------------------------------------
# Sign-up, sign-in and reset by email (BE-271)
# ---------------------------------------------------------------------------

# The code comms sends: six digits (form v4.4). Checked here, before any
# branch, so a malformed code is refused alike for a real flow and a decoy.
_CODE_PATTERN = r"^[0-9]{6}$"

# The password field bounds the BODY only; the policy is check_password
# (auth/password.py), which names the rule a password breaks.
_PASSWORD_BODY_MAX = 1024


class EmailRegisterStartRequest(BaseModel):
    """POST /api/v1/auth/email/register/start."""

    address: str = Field(min_length=1, max_length=320)
    password: str = Field(max_length=_PASSWORD_BODY_MAX)
    first_name: PersonName
    # The browser's language tag and IANA zone; absent -> the instance's
    # default language, UTC.
    language: str | None = Field(default=None, max_length=35)
    timezone: str | None = Field(default=None, min_length=1, max_length=50)


class EmailStartResponse(BaseModel):
    """202 of every start: the same for any address (email_login.py)."""

    attempt: str
    expires_at: datetime


class EmailCodeRequest(BaseModel):
    """POST /api/v1/auth/email/register/complete."""

    attempt: str = Field(min_length=1, max_length=200)
    code: str = Field(pattern=_CODE_PATTERN)


class EmailLoginRequest(BaseModel):
    """POST /api/v1/auth/email/login."""

    address: str = Field(min_length=1, max_length=320)
    password: str = Field(max_length=_PASSWORD_BODY_MAX)


class EmailResetStartRequest(BaseModel):
    """POST /api/v1/auth/email/reset/start. No language: the letter goes
    in the account's own (email_login.reset_start)."""

    address: str = Field(min_length=1, max_length=320)


class EmailResetCompleteRequest(EmailCodeRequest):
    """POST /api/v1/auth/email/reset/complete: the code and the new
    password."""

    password: str = Field(max_length=_PASSWORD_BODY_MAX)


# ---------------------------------------------------------------------------
# The ways into the signed-in account (BE-270)
# ---------------------------------------------------------------------------


class EmailAddressRequest(BaseModel):
    """POST /api/v1/users/me/email/start -- the address to confirm."""

    address: str = Field(min_length=1, max_length=320)


class PasswordSetRequest(BaseModel):
    """PUT /api/v1/users/me/password -- the first password."""

    password: str = Field(max_length=_PASSWORD_BODY_MAX)


class PasswordChangeRequest(BaseModel):
    """POST /api/v1/users/me/password/change."""

    current: str = Field(max_length=_PASSWORD_BODY_MAX)
    new: str = Field(max_length=_PASSWORD_BODY_MAX)


class PasswordChangedResponse(BaseModel):
    """How many other sessions the change closed."""

    closed: int


class TelegramLinkCompleteRequest(BaseModel):
    """POST /api/v1/users/me/telegram/complete -- what Telegram put on the
    return address, and the browser's mark (browser_login.py)."""

    code: str = Field(..., min_length=1, max_length=512)
    state: str = Field(..., min_length=1, max_length=256)
    mark: Mark


# ---------------------------------------------------------------------------
# A Telegram the instance does not know (BE-272)
# ---------------------------------------------------------------------------


class TelegramPendingRequest(BaseModel):
    """POST /api/v1/auth/telegram/pending/new -- the token of the held
    Telegram, from the door's 409 telegram_unknown."""

    pending: str = Field(min_length=1, max_length=200)


class TelegramPendingLinkStartRequest(TelegramPendingRequest):
    """POST /api/v1/auth/telegram/pending/link/start."""

    address: str = Field(min_length=1, max_length=320)
