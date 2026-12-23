# =============================================================================
# VELO Backend -- the instance's settings, set by an admin on the fly (BE-360)
# =============================================================================
#
# Owner ruling 35 (12.12): "everything must be set by the Admin's hands on the
# fly without rebuilding the code ... as ALL the global variables are". The
# values of the inventory's section 1 (claude/settings-inventory-2026-12-12.md)
# live in ONE row of `instance_settings`, one typed column each -- not in the
# passport, not in config.py, not in a constant. The currency, the time zone,
# the languages, the domains and the options stay in the passport (ruling 35).
#
# READ AT THE MOMENT OF USE. Every place that uses a value reads the row then
# (read_instance_settings), in its own transaction: no cache in the process,
# so the next request of ANY process -- a worker, a background task, a second
# instance -- sees what the admin set. A background task reads on every pass.
# A place with no session at hand opens a short one (get_session_factory).
# The row is one SELECT by a unique index; it costs what a session read costs.
#
# ONE ROW. The migration (be360a1b2c3d) creates it with the starting values
# and a unique index on a constant, so a second row cannot be written; the
# API changes it and never inserts or deletes. A missing row is not a state
# the code handles: scalar_one() fails as it should.
#
# BOUNDS. Every whole-number value has its bounds as a CHECK of the migration,
# and the same numbers in ONE table of the code, admin/settings/schemas.py
# BOUNDS, from which the admin's PATCH builds its Field(ge, le) -- a value out
# of bounds is a 422 naming it, not a 500 from the CHECK.
# tests/test_be360_instance_settings.py compares the two (pg_constraint
# against BOUNDS): a drift is red. A yes/no value (schemas.py FLAGS, BE-397)
# has no bounds and no CHECK.
#
# What a value changes in what is already made is said where it is read:
# nothing already made is recomputed (a session, an invite link, a queued
# prompt, a series, a promo code, a withdrawal request keep their own).
# =============================================================================
from datetime import datetime
from typing import Any, Literal
from uuid import UUID

from sqlalchemy import (
    ARRAY,
    Boolean,
    DateTime,
    Integer,
    SmallInteger,
    String,
    func,
    select,
)
from sqlalchemy.dialects.postgresql import UUID as PGUUID
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


def _whole() -> Any:
    """A whole-number value of the row; its bounds: module header."""
    return mapped_column(Integer, nullable=False)


class InstanceSettings(Base):
    """The one row of the instance's settings (module header)."""

    __tablename__ = "instance_settings"

    # The target of the audit rows (core/audit.py takes a UUID).
    id: Mapped[UUID] = mapped_column(PGUUID(as_uuid=True), primary_key=True)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now(),
    )

    # -- Money --
    # The platform's share of every paid practice, whole percent of what the
    # participant paid (BE-302). A purchase takes it when it is made and keeps
    # it (payments/purchase.py); with any school's share at most 100 (ruling
    # 36.1: admin/settings/service.py, admin/schools/service.py).
    platform_share_percent: Mapped[int] = _whole()
    # Hours before a practice after which a cancellation refunds nothing and
    # the session is billable (BE-245). At the moment of the cancellation --
    # bookings made under another value included.
    cancellation_deadline_hours: Mapped[int] = _whole()
    # The discounts a new promo code may have, whole percent, ascending.
    promo_allowed_discounts: Mapped[list[int]] = mapped_column(
        ARRAY(SmallInteger), nullable=False,
    )
    # A master's withdrawal: the least amount and the fee, minor units. BE-305
    # removes both when withdrawals move to velpay (ruling 36.2).
    min_withdrawal_cents: Mapped[int] = _whole()
    withdrawal_fee_cents: Mapped[int] = _whole()

    # -- Practices --
    practice_min_duration_minutes: Mapped[int] = _whole()
    practice_max_duration_minutes: Mapped[int] = _whole()
    practice_max_participants_limit: Mapped[int] = _whole()
    practice_series_max_occurrences: Mapped[int] = _whole()
    # The catalog's filters: a "long" practice, and the starts of the parts of
    # the day (practices/listing_service.py).
    practice_duration_long_min_minutes: Mapped[int] = _whole()
    practice_time_night_start_hour: Mapped[int] = _whole()
    practice_time_morning_start_hour: Mapped[int] = _whole()
    practice_time_day_start_hour: Mapped[int] = _whole()
    practice_time_evening_start_hour: Mapped[int] = _whole()
    # Minutes after a practice's end before the autofinalizer closes it and
    # settles its money (bookings/autofinalize.py).
    practice_autofinalize_buffer_minutes: Mapped[int] = _whole()

    # -- The diary's windows and the feedback prompt --
    checkin_window_hours: Mapped[int] = _whole()
    feedback_window_hours: Mapped[int] = _whole()
    prompt_feedback_delay_seconds: Mapped[int] = _whole()
    prompt_feedback_expiry_seconds: Mapped[int] = _whole()

    # -- Access --
    session_ttl_days: Mapped[int] = _whole()
    master_invite_ttl_seconds: Mapped[int] = _whole()

    # -- Support --
    # The ONE language support admins read and write (BE-166); one of the
    # product's languages (core/i18n.py SUPPORTED_LANGUAGES), not necessarily
    # one the instance has on (ruling 37). Its start: the instance's
    # default_language.
    support_language: Mapped[str] = mapped_column(String(8), nullable=False)

    # -- The meetings' platforms (BE-372) --
    # Where the list of platforms "meet, then Zoom" starts: a practice's
    # meeting is made on the first platform of the list from here whose
    # option is on, the next one if meet is down at the creation
    # (practices/meeting_platform.py). 'meet' | 'zoom', a CHECK of the
    # migration; starts 'meet'. Changed only by its own route
    # (admin/settings/meeting_platform.py), which can move the scheduled
    # practices too -- never by the PATCH of the settings.
    meeting_platform_start: Mapped[str] = mapped_column(String(8), nullable=False)

    # -- The AI clients and the AI --
    mcp_tokens_max_active_per_user: Mapped[int] = _whole()
    # 0 closes the action to every AI client (ruling 38).
    mcp_read_calls_per_minute: Mapped[int] = _whole()
    mcp_action_calls_per_hour: Mapped[int] = _whole()
    mcp_diary_writes_per_hour: Mapped[int] = _whole()
    # Voice-to-text transcriptions per person per UTC day (BE-67); 0 closes
    # them (ruling 38).
    transcription_daily_limit: Mapped[int] = _whole()
    # A user's messages in support translated for the admins, per person per
    # UTC day; over it the message goes in as written (BE-409,
    # core/llm_quota.py). 0 turns the translation off.
    support_translation_daily_limit: Mapped[int] = _whole()
    # Versions of a master's «О себе» translated, per master per UTC day;
    # over it the page shows the original (BE-409). 0 turns it off.
    bio_translation_daily_versions: Mapped[int] = _whole()

    # -- Packages of sessions --
    # The most sessions one package may buy (BE-307, ruling 35), read at
    # the purchase of a package.
    package_max_sessions: Mapped[int] = _whole()

    # -- What a master sees of his clients --
    # On: at the participants of his session and on his client's card, a
    # master sees the confirmed email and the companies of a person who has
    # booked with him at least once (BE-397, ruling 76;
    # bookings/client_contacts.py). Starts false on every server.
    master_sees_client_email: Mapped[bool] = mapped_column(
        Boolean, nullable=False,
    )

    # -- The master's fields (BE-314, BE-393; rulings 77, 78) --
    # A master names at least one shown topic (topics/service.py).
    master_topics_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False)
    # A master states his gender, and clients see it -- in his public profile
    # and in the catalog's filter; off, both see none (masters/service.py,
    # practices/listing_service.py).
    master_gender_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False)

    # -- What a master sees of his client's request (BE-390, ruling 77) --
    # A master sees the request (topics and own words) of a person who has
    # booked with him at least once -- its own switch, apart from the email
    # (bookings/client_contacts.py). Starts false on every server.
    master_sees_client_request: Mapped[bool] = mapped_column(
        Boolean, nullable=False,
    )

    # -- Education documents of a master (BE-338, ruling 92) --
    # An application is refused without a document of education
    # (masters/service.py apply_for_master). Starts false on every server.
    education_document_required: Mapped[bool] = mapped_column(
        Boolean, nullable=False,
    )
    # A client sees a master's VERIFIED documents of education and opens
    # them; off, he is shown none (masters/documents_service.py). Starts
    # false on every server.
    education_documents_public: Mapped[bool] = mapped_column(
        Boolean, nullable=False,
    )

    # -- A late change by the master (BE-319, ruling 92) --
    # A practice with bookings, closer to its start than
    # cancellation_deadline_hours, is cancelled or moved by its master or
    # its school's curator only with "agreed with the client" and a reason
    # (practices/late_changes.py). Starts false on every server.
    late_master_change_requires_reason: Mapped[bool] = mapped_column(
        Boolean, nullable=False,
    )

    # -- A closed practice before a stranger (BE-374, ruling 98) --
    # On: a person outside the audience is told why and whose practice it
    # is (403); off: that there is no such practice (404)
    # (practices/service.py closed_practice_refusal). Starts false on every
    # server.
    closed_practice_reveals_master: Mapped[bool] = mapped_column(
        Boolean, nullable=False,
    )


async def read_instance_settings(
    session: AsyncSession,
    *,
    lock: Literal["update", "share"] | None = None,
) -> InstanceSettings:
    """The row as the database has it now (module header: no cache).

    populate_existing: a row this session already holds is read again, not
    served from the identity map. `lock` -- FOR UPDATE for a writer of a
    value, FOR SHARE for a writer that must see a value stand until its own
    commit (admin/schools/service.py set_school_share)."""
    stmt = select(InstanceSettings).execution_options(populate_existing=True)
    if lock == "update":
        stmt = stmt.with_for_update()
    elif lock == "share":
        stmt = stmt.with_for_update(read=True)
    return (await session.execute(stmt)).scalar_one()
