# =============================================================================
# VELO Backend — User Model
# =============================================================================
#
# Central user entity. Every person in the system (student, master, admin)
# is a single User row. Role determines permissions, not separate tables.
#
# AUTH STRATEGY:
#   - telegram_id: indexed column for fast lookup on every login.
#   - email: the account's CONFIRMED address (BE-265), a column: unique,
#     looked up by. NULL = no address. See the column below.
#   - credentials: JSONB sandbox for evolving auth data (telegram username,
#     photo_url, etc.). No password is kept: every sign-in is through
#     Telegram (initData in the Mini App, OpenID Connect in a browser --
#     auth/browser_login.py).
#   Rule: search by column, store in JSONB.
#
# BALANCE (Phase 6.1, TD-033):
#   balance_cents is a cached value in minor units computed from user_ledger.
#   Updated by ledger listeners (Phase 6.2). Do NOT modify directly.
# =============================================================================

import enum
from datetime import datetime

import structlog
from sqlalchemy import (
    BigInteger,
    CheckConstraint,
    DateTime,
    Integer,
    String,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy import inspect as sa_inspect
from sqlalchemy.dialects.postgresql import ARRAY, JSONB
from sqlalchemy.exc import NoInspectionAvailable
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base
from app.core.mixins import JSONBMixin, TimestampMixin, UUIDMixin

logger = structlog.get_logger()


class UserRole(enum.StrEnum):
    """User roles in the platform.

    USER:   default role, can browse and book practices.
    MASTER: verified facilitator, can create and host practices.
    ADMIN:  platform operator, can manage users and content.
    """

    USER = "user"
    MASTER = "master"
    ADMIN = "admin"


class User(JSONBMixin, UUIDMixin, TimestampMixin, Base):
    """Platform user — student, master, or admin.

    One row per person regardless of role. Role upgrades (user -> master)
    happen in place, no separate tables.
    """

    __tablename__ = "users"
    # Names as migration be265a1b2c3d creates them; what each holds is
    # said at the email column below.
    __table_args__ = (
        UniqueConstraint("email", name="uq_users_email"),
        CheckConstraint("email <> ''", name="ck_users_email_not_blank"),
        CheckConstraint(
            "(email IS NULL) = (email_verified_at IS NULL)",
            name="ck_users_email_verified_pair",
        ),
        CheckConstraint(
            "password_hash IS NULL OR email IS NOT NULL",
            name="ck_users_password_needs_email",
        ),
        # Migration be324a1b2c3d; what it holds is said at comms_roles.
        CheckConstraint(
            "comms_roles @> ARRAY['user']::text[] "
            "AND comms_roles <@ ARRAY['admin', 'master', 'user']::text[]",
            name="ck_users_comms_roles",
        ),
    )

    # -- Auth --
    # Telegram user ID -- unique, indexed, used for login lookup.
    # BigInteger because Telegram IDs can exceed 2^31.
    telegram_id: Mapped[int | None] = mapped_column(
        BigInteger,
        unique=True,
        index=True,
    )

    # JSONB sandbox for auth-related data that doesn't need fast lookup.
    # TD-024: JSONBMixin added -- use set_jsonb("credentials", value) for mutations.
    # Keys and who writes them (read from the writers' bodies, 14.10.2026):
    #   telegram_username, telegram_photo_url, language_code
    #       -- every sign-in, auth/service.py upsert_user_on_login (merged
    #          into the stored dict, `||`);
    #   onboarding_completed, master_onboarding_completed, phone, bio,
    #       birth_date -- the profile edit and the welcome onboarding
    #       answers, users/service.py update_user
    #       (_JSONB_CREDENTIAL_FIELDS); account deletion resets
    #       onboarding_completed to False;
    #   request_topic_ids, request_text -- the client's request (BE-390),
    #       update_user's own branch (_apply_request); absent when empty;
    #       read by users/schemas.py request_topic_ids_of / request_text_of
    #       only;
    #   role_switch.home_role -- server-written by users/service.py
    #       switch_user_role; dropped by credentials_without_admin_home
    #       (admin/users, admin/masters services).
    credentials: Mapped[dict] = mapped_column(
        JSONB,
        default=dict,
        server_default="{}",
    )

    # The account's address (BE-265). ONLY A CONFIRMED ADDRESS IS KEPT:
    # email and email_verified_at are both set or both NULL
    # (ck_users_email_verified_pair) -- an unconfirmed address has no place
    # in the schema, so nothing downstream (the comms snapshot, a meeting) can
    # take one. NULL = the account has no address. Unique (uq_users_email),
    # never blank (ck_users_email_not_blank).
    #
    # STORED AS GIVEN, NOT NORMALISED HERE. The one normalisation is comms'
    # `subject` (form v4.4.0 §1.4: the whole address lower-cased), and the
    # writer stores the subject comms returns. velo does not lower-case on
    # its own, and the schema does not require lower case: comms' email
    # channel admits non-ASCII addresses, and Postgres' lower() and
    # Python's str.lower() part ways on some of them, so a CHECK
    # email = lower(email) could refuse a subject comms produced.
    # KNOWN CEILING (users.email case):
    #   1. mechanics: uq_users_email compares the stored strings, so two
    #      addresses that differ only in case are two different values to
    #      the database; "no two accounts differ only in case" holds only
    #      while every writer stores comms' lower-cased subject;
    #   2. status: acknowledged by design;
    #   3. task: none -- BE-265 has no writer of this column; the first one
    #      comes with the address confirmation (BE-270), which stores the
    #      subject;
    #   4. trigger: a writer of users.email whose value is not the subject
    #      comms returned, or comms' email channel admitting ASCII only;
    #   5. fix: on ASCII only -- CHECK (email = lower(email)); otherwise the
    #      new writer normalises with comms' own rule before it writes;
    #   6. rejected: CHECK (email = lower(btrim(email))) and a unique index
    #      on lower(email) -- both put Postgres' lower() in the place of
    #      comms' rule, refusing or merging addresses comms keeps apart.
    email: Mapped[str | None] = mapped_column(String(254))
    email_verified_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
    )

    # The password (BE-271): an argon2 hash (auth/password.py), never the
    # password. NULL = no password -- a Telegram account, or one that has
    # an address but never set a password. ONLY BESIDE AN ADDRESS
    # (ck_users_password_needs_email): the address is what one signs in
    # with, so removing the address removes the password in the same
    # UPDATE, or the schema refuses it. Never part of any response schema.
    password_hash: Mapped[str | None] = mapped_column(Text)

    # -- Role --
    role: Mapped[UserRole] = mapped_column(
        String(20),
        default=UserRole.USER,
        server_default=UserRole.USER.value,
    )

    # -- Profile --
    first_name: Mapped[str | None] = mapped_column(String(100))
    last_name: Mapped[str | None] = mapped_column(String(100))
    avatar_url: Mapped[str | None] = mapped_column(String(500))
    timezone: Mapped[str] = mapped_column(
        String(50),
        default="UTC",
        server_default="UTC",
    )
    language: Mapped[str] = mapped_column(
        String(5),
        default="en",
        server_default="en",
    )

    # -- Status --
    is_active: Mapped[bool] = mapped_column(
        default=True,
        server_default="true",
    )

    # -- Comms snapshot version (comms 3.0.0) --
    # WRITTEN BY THE DATABASE, NOT BY CODE: a BEFORE UPDATE trigger
    # (migration cm21a1b2c3d4; since be265a1b2c3d it watches the email
    # column) raises it by one whenever a field of the comms identity
    # snapshot changes -- telegram_id, language, timezone, is_active,
    # email, comms_roles (since be324a1b2c3d) -- and pins it otherwise, so a value
    # assigned here is overwritten. comms applies a snapshot only when its
    # version is higher than the stored one. The ORM value goes stale after
    # any UPDATE; core/events/sync.py re-reads it from the row together with
    # the snapshot's fields before every send.
    snapshot_version: Mapped[int] = mapped_column(
        BigInteger,
        default=1,
        server_default="1",
    )

    # -- Comms roles (BE-324, comms 4.6) --
    # The person's roles as the comms snapshot carries them (`roles` of
    # user_upserted): the CAPABILITIES, not the switchable mode in `role`
    # (owner, 12.12) -- `user` always, `master` while the master profile is
    # verified, `admin` while the admin capability is held (role admin or
    # the switched-away-admin marker). Sorted, each once; never without
    # `user` and never another name (ck_users_comms_roles).
    # WRITTEN IN ONE PLACE: core/events/sync.py sync_membership_delta, the
    # place every change of a capability already passes for its group --
    # the roles and the groups move together. The trigger of snapshot_version
    # compares this column, so a change of roles raises the version.
    comms_roles: Mapped[list[str]] = mapped_column(
        ARRAY(Text),
        nullable=False,
        server_default=text("'{user}'"),
    )

    # -- Balance (Phase 6.1, TD-033) --
    # Cached value in minor units of the instance's currency (BE-295),
    # computed from user_ledger: 1500 = 15.00. Do NOT modify directly --
    # use ledger transactions.
    balance_cents: Mapped[int] = mapped_column(
        Integer,
        default=0,
        server_default="0",
    )

    # -- Timestamps (extra) --
    # last_login_at is NOT in TimestampMixin because it's domain-specific.
    last_login_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
    )

    def __repr__(self) -> str:
        return (
            f"<User id={self.id} "
            f"tg={self.telegram_id} "
            f"role={self.role.value}>"
        )

    # -- Balance guard (Phase 6.2) --
    # Warns if balance_cents is set directly instead of via
    # record_user_ledger(). Does NOT block -- just logs a warning.
    _GUARDED_FIELDS = frozenset({"balance_cents"})

    def __setattr__(self, name: str, value: object) -> None:
        if name in self._GUARDED_FIELDS and not getattr(self, '_ledger_update', False):
            # M-06: only warn for persistent objects (already loaded from DB).
            # Skips ORM hydration (constructor defaults on SELECT) and
            # initial object creation, preventing log spam.
            try:
                if sa_inspect(self).persistent:
                    logger.warning(
                        "direct_balance_write",
                        field=name,
                        hint="Use record_user_ledger() instead",
                    )
            except NoInspectionAvailable:
                # Not yet tracked by SQLAlchemy (during __init__).
                pass
        super().__setattr__(name, value)
