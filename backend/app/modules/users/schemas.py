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
from app.core.timezones import UnknownTimezoneError, canonical_timezone
from app.modules.users.models import OPERATOR_ROLES, UserRole

# FE-101: the onboarding goal catalog. Canonical SLUGS, never display labels
# -- labels live in the frontend catalogs (auth.onboarding.goals.options.*).
# The frontend keeps its own ordered copy (the order is UI copy); this set is
# only the membership check, so the two cannot drift into an invalid payload.
# "custom" marks the «Свой вариант» free-text answer, carried by goals_custom.
USER_GOAL_OPTIONS = frozenset(
    {
        "less_anxiety",
        "better_sleep",
        "more_energy",
        "calm_mind",
        "self_understanding",
        "curious_to_try",
        "custom",
    }
)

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


def operator_home(credentials: dict | None) -> UserRole | None:
    """The operator role this account switched away from (round-trip marker).

    When an admin or an owner switches their own role away via POST
    /users/me/role, the service records credentials.role_switch.home_role =
    "admin" | "owner" so the derivation keeps that role in their allowed set
    and they can switch back. The marker is server-written only:
    "role_switch" is not in the PATCH whitelist (_JSONB_CREDENTIAL_FIELDS),
    so clients cannot grant it. Any other value is no home.
    """
    role_switch = (credentials or {}).get("role_switch")
    if not isinstance(role_switch, dict):
        return None
    value = role_switch.get("home_role")
    return UserRole(value) if value in OPERATOR_ROLES else None


def has_admin_home(credentials: dict | None) -> bool:
    """Whether this account is a switched-away operator (admin or owner)."""
    return operator_home(credentials) is not None


def has_admin_capability(role: str, credentials: dict | None) -> bool:
    """Whether the account holds the admin capability (BE-202, BE-219, BE-301).

    role in {admin, owner} OR the switched-away-operator marker -- the set
    velo declares on the comms `support` roster and in group:admins. The
    SQL twin is users/service.py admin_capability_clause; the two read the
    same rows the same way (tests/test_be202_last_admin.py pins them
    together).
    """
    return role in OPERATOR_ROLES or has_admin_home(credentials)


def has_owner_role(role: str, credentials: dict | None) -> bool:
    """Whether the account is an owner, in owner mode or switched away.

    Not the financial access -- that is role == owner in the current mode
    (auth/dependencies.py get_current_owner). This is the account's home:
    the role nobody changes in the app (BE-301, owner ruling 08.12), only
    the setrole verb.
    """
    return role == UserRole.OWNER or operator_home(credentials) == UserRole.OWNER


def credentials_without_admin_home(credentials: dict | None) -> dict:
    """Return a copy of credentials with the switched-away-admin marker cleared.

    Drops credentials.role_switch.home_role (and the whole role_switch block if
    it becomes empty). Used by the setrole CLI (scripts/set_role.py) whenever it
    writes a role: an authoritative CLI role change makes that role the
    account's new home, so a stale home_role (admin or owner) must not survive. Without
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
    home: UserRole | None = None,
) -> list[UserRole]:
    """Single source of truth for the self role-switch policy (A1=B).

    allowed(user) =
      {USER}
      ∪ {MASTER}                iff the user has master capability
                                     (a VERIFIED MasterProfile)
      ∪ {USER, MASTER, X}       iff the user is an operator X (admin or
                                     owner): current role X, or switched
                                     away from X -- home (operator_home)

    Hard rule OPERATOR-NEVER-TARGET: nobody reaches an operator role here
    but its own holder coming home -- admin and owner are granted only via
    the setrole verb. So an owner never switches to ADMIN, nor an admin to
    OWNER (BE-301: the owner's switch is the admin's, eyes of a student or
    a master). An operator may switch to MASTER even without a master
    profile (№254 Q4=A): the master zone then shows its honest
    empty/onboarding state.

    Used by BOTH the write path (service.switch_user_role) and the read path
    (UserResponse.role_switch) so the two can never drift.
    """
    operator = role if role in OPERATOR_ROLES else home
    if operator is not None:
        return [UserRole.USER, UserRole.MASTER, UserRole(operator)]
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
    def goals(self) -> list[str]:
        """Onboarding goal picks (FE-101), canonical slugs from
        USER_GOAL_OPTIONS.

        Schema-on-read (key "goals"). Missing key / wrong shape -> [] (a
        plain default, never an error: GET must not 500 on a hand-edited
        blob). Duplicates are removed by the write path, not here.
        """
        value = self.credentials_in.get("goals")
        if not isinstance(value, list):
            return []
        return [g for g in value if isinstance(g, str)]

    @computed_field  # type: ignore[prop-decorator]
    @property
    def goals_custom(self) -> str | None:
        """Free-text answer behind the «Свой вариант» goal pick (FE-101).

        Schema-on-read (key "goals_custom"), same semantics as phone/bio
        ("" reads as ""): meaningful only together with the "custom" slug
        in `goals`.
        """
        value = self.credentials_in.get("goals_custom")
        return value if isinstance(value, str) else None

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
            home=operator_home(self.credentials_in),
        )
        if len(allowed) == 1:
            return None
        return RoleSwitchInfo(allowed_roles=allowed)

    model_config = {"from_attributes": True, "populate_by_name": True}


class UserUpdate(BaseModel):
    """PATCH /api/v1/users/me — updatable profile fields.

    All fields are optional. Only provided fields are updated.
    avatar_url is excluded — managed by Telegram (future: Bot API).

    Empty strings are rejected (min_length=1). To clear a field,
    send null explicitly: {"last_name": null}.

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

    first_name: str | None = Field(default=None, min_length=1, max_length=100)
    last_name: str | None = Field(default=None, min_length=1, max_length=100)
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
    # Goal picks (FE-101 onboarding): canonical slugs from USER_GOAL_OPTIONS.
    # An empty list is a real value ("nothing selected in the end") and IS
    # written; null / not sent leave the stored list untouched.
    goals: list[str] | None = Field(default=None)
    # Free text behind the "custom" goal slug. Same "" clears / null
    # untouched semantics as phone/bio.
    goals_custom: str | None = Field(default=None, max_length=200)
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

    @field_validator("goals")
    @classmethod
    def validate_goals(cls, v: list[str] | None) -> list[str] | None:
        """FE-101: every goal must be a canonical slug; duplicates collapse.

        Membership is checked against USER_GOAL_OPTIONS -- the same set the
        frontend picker offers -- so a stale/hand-built client cannot store
        arbitrary strings that no reader (analytics, profile) would ever
        recognise. Order is preserved (first pick first); duplicates are
        removed here rather than trusted from the client.
        """
        if v is None:
            return v
        unknown = [g for g in v if g not in USER_GOAL_OPTIONS]
        if unknown:
            raise ValueError(
                f"Unknown goal(s): {', '.join(unknown)}. "
                f"Allowed: {', '.join(sorted(USER_GOAL_OPTIONS))}"
            )
        return list(dict.fromkeys(v))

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
    UserRole (user/master/admin/owner); anything else is a 422. Whether the
    caller may actually switch to it is enforced in the service via
    derive_allowed_roles() -- the capability-derived policy (own role + a
    VERIFIED MasterProfile + the switched-away-operator marker), the single source
    of truth shared with the GET /users/me read path. Legacy seeded
    credentials.role_switch.allowed_roles lists grant nothing.
    """

    role: UserRole
