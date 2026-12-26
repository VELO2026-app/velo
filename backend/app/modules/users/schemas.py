# =============================================================================
# VELO Backend — User Schemas
# =============================================================================
#
# Pydantic models for user profile endpoints.
#
# UserResponse lives here (not in auth/) because it belongs to the users
# domain. auth/schemas.py imports it from here.
#
# ONBOARDING (welcome flow):
#   onboarding_completed is NOT a DB column. It lives inside the
#   credentials JSONB sandbox (key "onboarding_completed"), following the
#   "schema-on-read until it stabilizes, then extract to a column" pattern.
#   - UserResponse exposes it as a top-level bool (computed from credentials),
#     so the frontend never sees the raw credentials blob.
#   - UserUpdate accepts it so the welcome carousel can mark it done via
#     PATCH /users/me. The service writes it back into credentials.
#
# USER NOTIFICATION PREFERENCES ARE NOT HERE ANY MORE (T-26, owner-ruled
# 2026-08-13). The four-key credentials["notifications"] store (push /
# practice_reminders / master_messages / support_messages) is RETIRED from
# this API: it was write-only -- nothing downstream ever read it, so the user
# muted and was not muted. Delivery is decided by the comms service, by
# CATEGORY, and that is now the single source of truth. The student's screen
# reads and writes it through the proxy (GET/PUT /api/v1/notifications/prefs,
# app/modules/comms_proxy/router.py). Deliberately NOT kept as a cache: a
# second place of truth is exactly what the ruling forbade.
#
# MASTER NOTIFICATION PREFERENCES ARE NOT HERE EITHER (T-26 set 2, 2026-08-14).
# credentials["master_notifications"] -- nine toggles plus a delivery schedule
# -- is retired for a different reason than the user store above: it was ORPHAN.
# The master screen moved to comms on 2026-08-07 (df77e4e4) and stopped writing
# it, but PATCH /users/me kept accepting it and GET /users/me kept serving it --
# a store no client wrote and the API still published. Same board rule either
# way: never a third place of truth.
#
# WHAT SURVIVED THIS AND MUST KEEP SURVIVING: `master_capability_in`. It gated
# the master_notifications block, but it ALSO feeds `role_switch`, and the
# router sets it in the same pass that carries `master_application`. Deleting
# the carrier with the block would silently break self role-switch.
# =============================================================================

import re
from datetime import date, datetime
from uuid import UUID

from pydantic import BaseModel, Field, computed_field, field_validator

from app.core.config import settings
from app.core.text import PersonName
from app.core.timezones import UnknownTimezoneError, canonical_timezone
from app.modules.masters.schemas import TOPICS_PER_SAVE
from app.modules.users.models import UserRole

# BE-390: the client's request -- what he comes with (owner's ruling 77).
# Topics of the instance's list (topics/*), by id, and his own text; kept in
# the credentials JSONB under these two keys, written by PATCH /users/me
# (users/service.py, its own branch). No request is no key: an empty answer
# removes the key, so "nothing" has one form in the blob.
REQUEST_TOPIC_IDS_KEY = "request_topic_ids"
REQUEST_TEXT_KEY = "request_text"
# The own text's bound, counted after the trim (UserUpdate below).
REQUEST_TEXT_MAX = 1000


def request_topic_ids_of(value: object) -> list[UUID]:
    """The topic ids of a stored request, read tolerantly.

    THE ONE READER of the stored value: the person's own UserResponse and
    the master's view (bookings/client_contacts.py) both go through here.
    Like every answer of the profile in UserResponse (phone, bio,
    birth_date), a value of the wrong shape -- a blob edited by hand -- is
    skipped rather than 500 the GET: not a list -> [], an item that is not
    a UUID string -> dropped. A repeated id counts once.
    """
    if not isinstance(value, list):
        return []
    ids: dict[UUID, None] = {}
    for item in value:
        if not isinstance(item, str):
            continue
        try:
            ids.setdefault(UUID(item))
        except ValueError:
            continue
    return list(ids)


def request_text_of(value: object) -> str | None:
    """The own text of a stored request, read tolerantly (as above): not a
    string, or an empty one, is no text."""
    return value if isinstance(value, str) and value else None


_BIRTH_DATE_SHAPE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


class RoleSwitchInfo(BaseModel):
    """Self role-switch capability (capability-derived, A1=B).

    Present in GET /users/me when the derived set contains more than just
    USER (i.e. there is actually something to switch to). The list is the
    set of roles this account may switch itself to via POST /users/me/role,
    derived by derive_allowed_roles() -- the single source of truth shared
    with the write path. Null when the user can only be a plain user.
    """

    allowed_roles: list[UserRole]


def has_admin_home(credentials: dict | None) -> bool:
    """Whether this account is a switched-away admin (round-trip marker).

    When an admin switches their own role away via POST /users/me/role, the
    service records credentials.role_switch.home_role = "admin" so the
    derivation keeps ADMIN in their allowed set and they can switch back.
    The marker is server-written only: "role_switch" is not in the PATCH
    whitelist (_JSONB_CREDENTIAL_FIELDS), so clients cannot grant it.
    """
    role_switch = (credentials or {}).get("role_switch")
    if not isinstance(role_switch, dict):
        return False
    return role_switch.get("home_role") == "admin"


def has_admin_capability(role: str, credentials: dict | None) -> bool:
    """Whether the account holds the admin capability (BE-202, BE-219).

    role == admin OR the switched-away-admin marker -- the set velo declares
    on the comms `support` roster and in group:admins. The SQL twin is
    users/service.py admin_capability_clause; the two read the same rows
    the same way (tests/test_be202_last_admin.py pins them together).
    """
    return role == UserRole.ADMIN or has_admin_home(credentials)


def credentials_without_admin_home(credentials: dict | None) -> dict:
    """Return a copy of credentials with the switched-away-admin marker cleared.

    Drops credentials.role_switch.home_role (and the whole role_switch block if
    it becomes empty). Used by the setrole CLI (scripts/set_role.py) whenever it
    writes a role: an authoritative CLI role change makes that role the
    account's new home, so a stale home_role="admin" must not survive. Without
    this, a demoted ex-admin (role -> user) would keep the marker and could
    self-restore admin via POST /users/me/role, since derive_allowed_roles
    honours the marker (R-1).

    Pure: input is not mutated; content is returned unchanged when no marker is
    present, so callers may write it back unconditionally.
    """
    new_credentials = dict(credentials or {})
    role_switch = new_credentials.get("role_switch")
    if isinstance(role_switch, dict) and "home_role" in role_switch:
        role_switch = dict(role_switch)
        role_switch.pop("home_role", None)
        if role_switch:
            new_credentials["role_switch"] = role_switch
        else:
            new_credentials.pop("role_switch", None)
    return new_credentials


def derive_allowed_roles(
    role: UserRole | str,
    has_master_capability: bool,
    *,
    admin_home: bool = False,
) -> list[UserRole]:
    """Single source of truth for the self role-switch policy (A1=B).

    allowed(user) =
      {USER}
      ∪ {MASTER}                iff the user has master capability
                                     (a VERIFIED MasterProfile)
      ∪ {USER, MASTER, ADMIN}   iff the user is an admin (current role ADMIN,
                                     or a switched-away admin -- admin_home)

    Hard rule ADMIN-NEVER-TARGET: a non-admin can never reach ADMIN here --
    the admin role is granted only via CLI/DB. An admin may switch to MASTER
    even without a master profile (№254 Q4=A): the master zone then shows
    its honest empty/onboarding state.

    Used by BOTH the write path (service.switch_user_role) and the read path
    (UserResponse.role_switch) so the two can never drift.
    """
    if role == UserRole.ADMIN or admin_home:
        return [UserRole.USER, UserRole.MASTER, UserRole.ADMIN]
    if has_master_capability:
        return [UserRole.USER, UserRole.MASTER]
    return [UserRole.USER]


class MasterApplicationInfo(BaseModel):
    """The user's master-application state, read from MasterProfile.data.account.

    Surfaced on UserResponse (T5) so a role='user' applicant can see the verdict
    of their application (pending / verified / rejected + the rejection reason)
    without the master-only GET /masters/me endpoint. Set by the GET /users/me
    router from the same MasterProfile load used for master capability.
    """

    status: str  # "pending" | "verified" | "rejected"
    rejection_reason: str | None = None


class UserResponse(BaseModel):
    """User representation in API responses.

    onboarding_completed is derived from the credentials JSONB sandbox
    rather than a dedicated column (schema-on-read pattern). The raw
    credentials blob is pulled in only to compute that single boolean and
    is never serialized -- see _credentials below.

    Mechanism (kept deliberately simple -- one carrier field + one
    computed_field): _credentials is filled from the ORM object's
    `credentials` attribute via validation_alias under from_attributes,
    but excluded from output; onboarding_completed reads from it.
    """

    id: UUID
    telegram_id: int | None
    # The account's CONFIRMED address (BE-265), read off the users.email
    # column; null = the account has no address. The schema keeps no
    # unconfirmed one (User.email), so this is never an address awaiting
    # confirmation. No longer written by PATCH /users/me (UserUpdate).
    email: str | None
    role: UserRole
    first_name: str | None
    last_name: str | None
    avatar_url: str | None
    timezone: str
    # The person's language ON THIS INSTANCE (BE-196): settings.language_of
    # of the stored users.language -- the validator below. The stored value
    # is never rewritten; a language the instance has off reads as its
    # default.
    language: str
    is_active: bool
    balance_cents: int
    created_at: datetime
    last_login_at: datetime | None

    # Input-only carrier for the raw credentials dict. Filled from the ORM
    # object's `credentials` column (validation_alias) and excluded from the
    # serialized output (exclude=True), so the blob never reaches API clients.
    # onboarding_completed is computed from it below. Underscore-prefixed name
    # signals "internal, do not read directly".
    credentials_in: dict = Field(
        default_factory=dict,
        validation_alias="credentials",
        exclude=True,
    )

    # BE-270: whether the account has a password -- the screens ask "set"
    # or "change" by it. Filled from the ORM's password_hash and turned into
    # a bool AT ONCE (the validator below), so the hash never sits in a
    # response model, not even excluded. Excluded from output; has_password
    # below is what is sent.
    password_set_in: bool = Field(
        default=False,
        validation_alias="password_hash",
        exclude=True,
    )

    @field_validator("password_set_in", mode="before")
    @classmethod
    def _password_set(cls, value: object) -> bool:
        return value is not None

    @computed_field  # type: ignore[prop-decorator]
    @property
    def has_password(self) -> bool:
        """Whether the account has a password (BE-270)."""
        return self.password_set_in

    # Input-only carrier for "this account has a VERIFIED MasterProfile". NOT
    # read from the ORM (no validation_alias) -- the GET /users/me router sets
    # it explicitly after model_validate, because deciding it requires a
    # MasterProfile lookup this schema cannot do. Excluded from output.
    #
    # ⚠ DO NOT DELETE THIS WITH THE BLOCK IT WAS BORN FOR. It was introduced to
    # gate `master_notifications`, and that block is gone (T-26 set 2). It is
    # STILL LOAD-BEARING: `role_switch` below derives the allowed-role set from
    # it, so removing it would silently stop offering MASTER as a switch target
    # to every verified master -- a capability regression with no error and no
    # failing type. Defaults to False, so a UserResponse built OUTSIDE the
    # /users/me routers (e.g. an admin user list) under-derives role_switch
    # rather than over-deriving it.
    master_capability_in: bool = Field(default=False, exclude=True)

    # T5: the user's master-application state (status + rejection reason), so a
    # rejected/pending role='user' applicant sees the verdict without the
    # master-only /masters/me endpoint. Set by the GET /users/me router after
    # model_validate (needs a MasterProfile lookup); None when never applied.
    master_application: MasterApplicationInfo | None = None

    @field_validator("language")
    @classmethod
    def _instance_language(cls, v: str) -> str:
        """The stored users.language as this instance shows it (BE-196)."""
        return settings.language_of(v)

    @computed_field  # type: ignore[prop-decorator]
    @property
    def onboarding_completed(self) -> bool:
        """Whether the user has finished the welcome onboarding flow.

        Stored inside credentials JSONB under "onboarding_completed".
        Missing key (new users) -> False.
        """
        return bool(self.credentials_in.get("onboarding_completed", False))

    @computed_field  # type: ignore[prop-decorator]
    @property
    def master_onboarding_completed(self) -> bool:
        """Whether the user has finished the master-zone onboarding flow (E15).

        Same schema-on-read pattern as onboarding_completed, stored inside
        credentials JSONB under "master_onboarding_completed". Missing key
        (never onboarded as master) -> False.
        """
        return bool(
            self.credentials_in.get("master_onboarding_completed", False)
        )

    @computed_field  # type: ignore[prop-decorator]
    @property
    def phone(self) -> str | None:
        """User's contact phone, stored in the credentials JSONB sandbox.

        Same schema-on-read pattern as onboarding_completed (key "phone").
        Missing key -> None. An empty string means the user cleared it
        (see UserUpdate: empty string is an allowed "clear" value, unlike
        first_name which uses null to clear).
        """
        value = self.credentials_in.get("phone")
        return value if isinstance(value, str) else None

    @computed_field  # type: ignore[prop-decorator]
    @property
    def bio(self) -> str | None:
        """User's short "about me" text, stored in the credentials JSONB.

        Schema-on-read (key "bio"). Missing key -> None. Empty string is an
        allowed cleared value.
        """
        value = self.credentials_in.get("bio")
        return value if isinstance(value, str) else None

    @computed_field  # type: ignore[prop-decorator]
    @property
    def birth_date(self) -> str | None:
        """User's birth date (FE-101 onboarding), ISO ``YYYY-MM-DD`` string.

        Same schema-on-read pattern as phone/bio (key "birth_date" in the
        credentials JSONB), including the "" (cleared) reads-as-"" semantics
        the family keeps: a cleared value and an unset one both mean "no
        date", but the stored distinction is not hidden from the client.
        """
        value = self.credentials_in.get("birth_date")
        return value if isinstance(value, str) else None

    @computed_field  # type: ignore[prop-decorator]
    @property
    def request_topic_ids(self) -> list[UUID]:
        """The topics of the person's request (BE-390), by id.

        Read without the database: hidden topics he still holds are here
        too -- the screens show the ids that GET /topics lists and pass over
        the rest; the writer carries them over (topics/service.py
        resolve_topic_ids). Tolerant reading: request_topic_ids_of.
        """
        return request_topic_ids_of(self.credentials_in.get(REQUEST_TOPIC_IDS_KEY))

    @computed_field  # type: ignore[prop-decorator]
    @property
    def request_text(self) -> str | None:
        """The person's own words of his request (BE-390), or null."""
        return request_text_of(self.credentials_in.get(REQUEST_TEXT_KEY))

    @computed_field  # type: ignore[prop-decorator]
    @property
    def role_switch(self) -> RoleSwitchInfo | None:
        """Self role-switch capability, or None when there is nothing to
        switch to.

        Derived by derive_allowed_roles() from the current role, the master
        capability (master_capability_in -- set by the router) and the
        switched-away-admin marker. The old seeded
        credentials.role_switch.allowed_roles lists are IGNORED: capability,
        not seeding, decides (A1=B).

        This is now the ONLY consumer of master_capability_in -- T-26 retired
        the master_notifications block the carrier was originally built for.
        The carrier's caveat is therefore this block's caveat: a UserResponse
        built outside the /users/me routers reports master_capability_in=False
        and may under-derive.
        """
        allowed = derive_allowed_roles(
            self.role,
            self.master_capability_in,
            admin_home=has_admin_home(self.credentials_in),
        )
        if len(allowed) == 1:
            return None
        return RoleSwitchInfo(allowed_roles=allowed)

    model_config = {"from_attributes": True, "populate_by_name": True}


class UserUpdate(BaseModel):
    """PATCH /api/v1/users/me — updatable profile fields.

    All fields are optional. Only provided fields are updated.
    avatar_url is excluded — managed by Telegram (future: Bot API).

    Empty strings are rejected (min_length=1), a name of blanks too. To clear
    a field, send null explicitly: {"last_name": null}. first_name is not
    cleared: null is a 422 (BE-127), an account keeps a name.

    timezone and language are NOT NULL in DB — sending null for them
    is rejected by _reject_null_for_required_fields (mode="before").

    onboarding_completed is written into the credentials JSONB by the
    service layer (not a column). null is meaningless here, so only
    true/false are accepted; "not sent" leaves it untouched.

    phone and bio also live in the credentials JSONB (schema-on-read, same
    pattern). Unlike the name fields, they allow an EMPTY STRING as a valid
    value: sending "" clears the field (stored as "" in credentials). They
    have no min_length for that reason -- only a max_length cap. "Not sent"
    leaves them untouched; null is treated the same as "not sent" by the
    service (dropped), so use "" (not null) to clear.
    """

    first_name: PersonName = Field(default=None)
    last_name: PersonName | None = Field(default=None)
    timezone: str | None = Field(default=None, min_length=1, max_length=50)
    language: str | None = Field(default=None, min_length=1, max_length=5)
    onboarding_completed: bool | None = Field(default=None)
    # Master-zone onboarding flag (E15). Same JSONB write path and null
    # semantics as onboarding_completed: only true/false accepted, "not
    # sent" / null leave it untouched.
    master_onboarding_completed: bool | None = Field(default=None)
    # Empty string allowed (clear). Cap only; soft format check below.
    phone: str | None = Field(default=None, max_length=20)
    bio: str | None = Field(default=None, max_length=2000)
    # Birth date (FE-101 onboarding). ISO "YYYY-MM-DD" stored in the
    # credentials JSONB. Same "" clears / null untouched semantics as
    # phone/bio; hard-validated below (a date is either right or garbage).
    birth_date: str | None = Field(default=None, max_length=10)
    # The client's request (BE-390), written by its own branch of
    # update_user, not the flat path above (users/service.py):
    #   request_topic_ids -- the SHOWN topics he picks; a hidden topic he
    #     already holds is carried over, so [] takes off every shown one;
    #     a hidden or unknown id -> 422 topic_unavailable, nothing written.
    #   request_text -- his own words, trimmed; "" or blanks remove it.
    # null / not sent leave either untouched. An empty result removes the key.
    request_topic_ids: list[UUID] | None = Field(
        default=None, max_length=TOPICS_PER_SAVE,
    )
    request_text: str | None = Field(default=None)
    # NOTE: `email` is deliberately ABSENT from this model (BE-265). The
    # account's address is a confirmed one in its own column (User.email),
    # never a free profile field; no PATCH writes it. Like the notification
    # stores below, a client that still sends the key is SILENTLY IGNORED
    # (no extra="forbid"): a cached Mini App bundle whose edit screen still
    # carries the old E-mail field saves the rest of the form, and the
    # address goes nowhere.
    # NOTE: BOTH notification stores are deliberately ABSENT from this model.
    # `notifications` (the four-key user store) went with T-26 set 1;
    # `master_notifications` (nine toggles + schedule) with set 2 -- the master
    # screen stopped writing it on 2026-08-07 and this endpoint kept accepting
    # writes nothing read. Both live in comms now, written through
    # PUT /api/v1/notifications/prefs, never here.
    # This model does NOT set extra="forbid" (nothing in this file does), so a
    # stale cached frontend that still PATCHes either key is SILENTLY IGNORED
    # rather than 422'd. Stated because it is load-bearing for a Mini App whose
    # bundle is cached on the device: the old screen degrades to a no-op instead
    # of erroring, and nothing is written anywhere.

    @field_validator("phone")
    @classmethod
    def validate_phone(cls, v: str | None) -> str | None:
        """Soft, international-friendly phone validation.

        Intentionally permissive: we serve users across many timezones, not
        only one country, so we do not enforce a single national format. We
        only guard against obviously bad input.

        Rules (applied to a non-empty value):
          - allowed characters: digits, spaces, and + ( ) -
          - must contain at least 5 digits (a plausible phone)
          - length is already capped at 20 by the Field max_length

        An empty string is allowed and means "clear the phone".
        None means "not provided" and is left untouched by the service.
        """
        if v is None or v == "":
            return v
        allowed = set("0123456789 +()-")
        if not set(v).issubset(allowed):
            raise ValueError(
                "Phone may contain only digits, spaces and + ( ) - characters"
            )
        digit_count = sum(ch.isdigit() for ch in v)
        if digit_count < 5:
            raise ValueError("Phone must contain at least 5 digits")
        return v

    @field_validator("birth_date")
    @classmethod
    def validate_birth_date(cls, v: str | None) -> str | None:
        """FE-101: hard-validate the onboarding birth date.

        Semantics follow phone/bio: None = not sent (untouched), "" = clear.
        A non-empty value must be a strict ISO ``YYYY-MM-DD`` CALENDAR date
        (the shape regex runs first: Python 3.11's fromisoformat also accepts
        "20011014" and ISO week forms, which are NOT what the wheel picker
        sends), not before 1900-01-01 (older than any living player of this
        product) and not in the future (a birth date that has not happened
        yet). Normalized via date.isoformat() so the stored spelling is
        always canonical.
        """
        if v is None or v == "":
            return v
        if not _BIRTH_DATE_SHAPE.match(v):
            raise ValueError("birth_date must be an ISO date, YYYY-MM-DD")
        try:
            parsed = date.fromisoformat(v)
        except ValueError:
            raise ValueError("birth_date is not a real calendar date") from None
        if parsed.year < 1900:
            raise ValueError("birth_date cannot be earlier than 1900")
        if parsed > date.today():
            raise ValueError("birth_date cannot be in the future")
        return parsed.isoformat()

    @field_validator("request_text")
    @classmethod
    def validate_request_text(cls, v: str | None) -> str | None:
        """BE-390: the own text, trimmed; its bound counts AFTER the trim.

        Field(max_length) would count the blanks around it, so the bound
        is checked here. "" after the trim stays "" -- the service reads it
        as "remove". A NUL is refused: the credentials column is JSONB, and
        Postgres refuses \\u0000 in it (a 500 otherwise).
        """
        if v is None:
            return v
        text = v.strip()
        if len(text) > REQUEST_TEXT_MAX:
            raise ValueError(
                f"request_text must be at most {REQUEST_TEXT_MAX} characters"
            )
        if "\x00" in text:
            raise ValueError("request_text must not contain a NUL character")
        return text

    @field_validator("timezone", "language", mode="before")
    @classmethod
    def _reject_null_for_required_fields(cls, v: str | None) -> str | None:
        """Reject explicit null for NOT NULL DB columns.

        timezone and language have server defaults ("UTC", "en") but
        cannot be set to NULL. Sending null would cause IntegrityError.
        """
        if v is None:
            raise ValueError("This field cannot be set to null")
        return v

    @field_validator("timezone")
    @classmethod
    def validate_timezone(cls, v: str | None) -> str | None:
        """Accept a known IANA name and return the name to store.

        Old spellings are stored canonical ("Asia/Katmandu" ->
        "Asia/Kathmandu"); the rules live in app/core/timezones.py.
        Runs after _reject_null_for_required_fields (mode="before"),
        so v is guaranteed to be a non-None string here.
        """
        if v is None:
            return v
        try:
            return canonical_timezone(v)
        except UnknownTimezoneError:
            raise ValueError(
                f"Invalid IANA timezone: '{v}'. "
                "Examples: 'UTC', 'Europe/Moscow', 'America/New_York'"
            ) from None

    @field_validator("language")
    @classmethod
    def validate_language(cls, v: str | None) -> str | None:
        """Accept exactly one of the instance's languages (BE-196;
        BE-188 held it to the product's).

        Strict, not normalized: a code the instance has off, or anything
        else -- "de", "EN", "en-US", " " -- is a client error and answers 422
        rather than being quietly stored as something the client did not
        send. Runs after _reject_null_for_required_fields (mode="before").
        """
        if v is None:
            return v
        if v not in settings.languages:
            raise ValueError(
                f"Unknown language: {v!r}. "
                f"Allowed: {', '.join(settings.languages)}"
            )
        return v


class TimezoneLabel(BaseModel):
    """Russian names of a zone from CLDR (app/core/timezone_catalog.py)."""

    city_ru: str | None
    country_ru: str | None


class TimezoneCatalogResponse(BaseModel):
    """GET /api/v1/users/timezones -- what the timezone picker is built from.

    names: every name PATCH /users/me stores unchanged; aliases: every other
    accepted spelling -> the name stored for it; labels: Russian city/country
    per name, where CLDR has one. See app/core/timezone_catalog.py.
    """

    names: list[str]
    aliases: dict[str, str]
    labels: dict[str, TimezoneLabel]


class RoleSwitchRequest(BaseModel):
    """POST /api/v1/users/me/role — target role to switch into.

    A production endpoint (always on; A1=B). Pydantic validates `role` against
    UserRole (user/master/admin); anything else is a 422. Whether the caller
    may actually switch to it is enforced in the service via
    derive_allowed_roles() -- the capability-derived policy (own role + a
    VERIFIED MasterProfile + the switched-away-admin marker), the single source
    of truth shared with the GET /users/me read path. Legacy seeded
    credentials.role_switch.allowed_roles lists grant nothing.
    """

    role: UserRole
