# ruff: noqa: E501 -- pg_dump's own lines
"""The base of the chain: the whole schema as of this revision (BE-422).

The chain starts here. Everything before was folded into this one step: the
schema of a database at be368a1b2c3d, without the tables and the column of
the first call service, which the product does not have any more.

THE NUMBER IS KEPT ON PURPOSE. Alembic finds a database's place in the chain
by its revision's number alone. The servers stood at be368a1b2c3d,
be394a1b2c3d and be319a1b2c3d when the chain was folded; each of the three
numbers is still in it, so each server goes on from where it stands, and a
new database starts here. What a server's database still has of the old
service is removed by be422a1b2c3d.

A database older than this revision (a dump of before v1.0.6) is not
known to the chain, and alembic refuses it: it goes through v1.0.6 first.

The statements are pg_dump's of a database the old chain had built, in
pg_dump's order. DATA: the rows the old chain wrote into an empty
database -- the instance's settings, the directions and styles of
practices, the request of the people's roles for comms.

Revision ID: be368a1b2c3d
Revises: nothing
Create Date: 2026-12-15
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

from app.core.config import settings

revision: str = "be368a1b2c3d"
down_revision: str | None = None
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# (value, label), in the order they are shown.
_DIRECTIONS = (
    ("meditation", "Медитация"),
    ("yoga", "Йога"),
    ("breathwork", "Дыхательные практики"),
    ("somatic", "Соматика"),
    ("tantra", "Тантра"),
    ("circles", "Круги"),
    ("sound_healing", "Саундхиллинг"),
    ("art", "Арт-практики"),
    ("narrative", "Нарративные практики"),
    ("movement", "Движение"),
)

# (direction, value, label), in the order they are shown.
_STYLES = (
    ("meditation", "silence", "Медитация молчания"),
    ("meditation", "presence", "Медитация присутствия"),
    ("meditation", "sound", "Звуковая медитация"),
    ("meditation", "taoist", "Даосская медитация"),
    ("yoga", "nidra", "Йога-нидра"),
    ("yoga", "yin", "Инь-йога"),
    ("yoga", "hatha", "Хатха-йога"),
    ("yoga", "vinyasa", "Виньяса"),
    ("yoga", "kundalini", "Кундалини-йога"),
    ("yoga", "ashtanga", "Аштанга-йога"),
    ("circles", "womens", "Женский круг"),
    ("circles", "mens", "Мужской круг"),
    ("circles", "sharing", "Круг шеринга"),
)

_INSTANCE_SETTINGS = {
    "id": "gen_random_uuid()",
    "updated_at": "now()",
    "platform_share_percent": "0",
    "cancellation_deadline_hours": "24",
    "min_withdrawal_cents": "5000",
    "withdrawal_fee_cents": "200",
    "practice_min_duration_minutes": "5",
    "practice_max_duration_minutes": "480",
    "practice_max_participants_limit": "10000",
    "practice_series_max_occurrences": "40",
    "practice_duration_long_min_minutes": "60",
    "practice_time_night_start_hour": "0",
    "practice_time_morning_start_hour": "5",
    "practice_time_day_start_hour": "12",
    "practice_time_evening_start_hour": "17",
    "practice_autofinalize_buffer_minutes": "0",
    "checkin_window_hours": "24",
    "feedback_window_hours": "72",
    "prompt_feedback_delay_seconds": "3600",
    "prompt_feedback_expiry_seconds": "259200",
    "session_ttl_days": "30",
    "master_invite_ttl_seconds": "604800",
    "mcp_tokens_max_active_per_user": "10",
    "mcp_read_calls_per_minute": "60",
    "mcp_action_calls_per_hour": "10",
    "mcp_diary_writes_per_hour": "30",
    "transcription_daily_limit": "60",
    "promo_allowed_discounts": "'{5,25,50,75,100}'",
    "support_language": ":support_language",
    "package_max_sessions": "20",
}

_SCHEMA: tuple[str, ...] = (
    """
CREATE FUNCTION practices_school_lost_goes_public() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
        BEGIN
            IF OLD.school_id IS NOT NULL
               AND NEW.school_id IS NULL
               AND NEW.audience_kind = 'schools' THEN
                NEW.audience_kind := 'public';
            END IF;
            RETURN NEW;
        END
        $$
    """,
    """
CREATE FUNCTION users_bump_snapshot_version() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
        BEGIN
            IF (NEW.telegram_id, NEW.language, NEW.timezone, NEW.is_active, NEW.email, NEW.comms_roles)
               IS DISTINCT FROM
               (OLD.telegram_id, OLD.language, OLD.timezone, OLD.is_active, OLD.email, OLD.comms_roles)
            THEN
                NEW.snapshot_version := OLD.snapshot_version + 1;
            ELSE
                -- A write that leaves the snapshot's fields alone never
                -- moves the version, whatever it asked for.
                NEW.snapshot_version := OLD.snapshot_version;
            END IF;
            RETURN NEW;
        END;
        $$
    """,
    """
CREATE TABLE audit_logs (
    id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    event character varying(100) NOT NULL,
    actor_id uuid,
    actor_type character varying(20) NOT NULL,
    target_type character varying(50) NOT NULL,
    target_id uuid NOT NULL,
    data jsonb DEFAULT '{}'::jsonb NOT NULL,
    ip_address character varying(45),
    user_agent character varying(500),
    trace_id character varying(36)
)
    """,
    """
CREATE TABLE bookings (
    id uuid NOT NULL,
    practice_id uuid NOT NULL,
    user_id uuid NOT NULL,
    status character varying(20) DEFAULT 'pending'::character varying NOT NULL,
    purchase_id uuid,
    cancelled_at timestamp with time zone,
    cancellation_reason text,
    joined_at timestamp with time zone,
    left_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    checkin_skipped boolean DEFAULT false NOT NULL,
    attendance_decided_via character varying(20)
)
    """,
    """
CREATE TABLE chat_threads (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    comms_thread_id uuid NOT NULL,
    client_user_id uuid NOT NULL,
    operator_user_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone
)
    """,
    """
CREATE TABLE checkins (
    id uuid NOT NULL,
    practice_id uuid NOT NULL,
    user_id uuid NOT NULL,
    booking_id uuid NOT NULL,
    mood integer NOT NULL,
    comment text,
    check_type character varying(10) DEFAULT 'pre'::character varying NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    CONSTRAINT ck_checkin_check_type CHECK ((check_type IN ('pre', 'post'))),
    CONSTRAINT ck_checkin_mood CHECK (((mood >= 1) AND (mood <= 10)))
)
    """,
    """
CREATE TABLE comms_feed_cursors (
    consumer character varying(64) NOT NULL,
    cursor character varying(2048),
    updated_at timestamp with time zone DEFAULT now() NOT NULL
)
    """,
    """
CREATE TABLE comms_resyncs (
    reason text NOT NULL,
    requested_at timestamp with time zone DEFAULT now() NOT NULL,
    cursor uuid,
    sent integer DEFAULT 0 NOT NULL,
    done_at timestamp with time zone,
    CONSTRAINT ck_comms_resyncs_reason CHECK ((btrim(reason) <> ''::text)),
    CONSTRAINT ck_comms_resyncs_sent CHECK ((sent >= 0))
)
    """,
    """
CREATE TABLE company_ledger (
    id uuid NOT NULL,
    amount_cents integer NOT NULL,
    type character varying(20) NOT NULL,
    status character varying(20) DEFAULT 'done'::character varying NOT NULL,
    reason character varying(200) NOT NULL,
    reference_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL
)
    """,
    """
CREATE TABLE diary_entries (
    id uuid NOT NULL,
    user_id uuid NOT NULL,
    practice_id uuid,
    title character varying(200),
    content text NOT NULL,
    mood integer,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    entry_type character varying(10) DEFAULT 'note'::character varying NOT NULL,
    practice_phase character varying(10),
    is_deleted boolean DEFAULT false NOT NULL,
    created_via character varying(10) DEFAULT 'app'::character varying NOT NULL,
    request_id character varying(128),
    CONSTRAINT ck_diary_entry_created_via CHECK ((created_via IN ('app', 'mcp'))),
    CONSTRAINT ck_diary_entry_mood CHECK (((mood IS NULL) OR ((mood >= 1) AND (mood <= 10)))),
    CONSTRAINT ck_diary_entry_phase CHECK (((practice_phase IS NULL) OR (practice_phase IN ('before', 'after')))),
    CONSTRAINT ck_diary_entry_request_id_not_empty CHECK (((request_id IS NULL) OR (length((request_id)::text) > 0))),
    CONSTRAINT ck_diary_entry_type CHECK ((entry_type IN ('note', 'dream')))
)
    """,
    """
CREATE TABLE diary_events (
    id uuid NOT NULL,
    user_id uuid NOT NULL,
    kind character varying(40) NOT NULL,
    occurred_at timestamp with time zone NOT NULL,
    source_type character varying(20) NOT NULL,
    source_id uuid NOT NULL,
    snapshot jsonb DEFAULT '{}'::jsonb NOT NULL,
    text_search text,
    is_hidden boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    CONSTRAINT ck_diary_event_kind CHECK ((kind IN ('booking_confirmed', 'booking_cancelled_by_user', 'practice_rescheduled', 'practice_cancelled_by_master', 'practice_outcome', 'checkin', 'feedback', 'note', 'dream', 'thread_started', 'external_activity'))),
    CONSTRAINT ck_diary_event_source_type CHECK ((source_type IN ('booking', 'practice', 'checkin', 'feedback', 'diary_entry', 'thread', 'external_activity')))
)
    """,
    """
CREATE TABLE external_activities (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    occurred_at timestamp with time zone NOT NULL,
    activity_type character varying(30) NOT NULL,
    custom_activity_name character varying(120),
    mood integer NOT NULL,
    thoughts text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    CONSTRAINT ck_external_activity_custom CHECK ((((activity_type)::text = 'custom'::text) = (custom_activity_name IS NOT NULL))),
    CONSTRAINT ck_external_activity_mood CHECK (((mood >= 1) AND (mood <= 10))),
    CONSTRAINT ck_external_activity_type CHECK ((activity_type IN ('vocal', 'nail_standing', 'meditation', 'massage', 'yoga', 'dance', 'custom')))
)
    """,
    """
CREATE TABLE feedbacks (
    id uuid NOT NULL,
    practice_id uuid NOT NULL,
    user_id uuid NOT NULL,
    booking_id uuid NOT NULL,
    rating integer NOT NULL,
    comment text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    CONSTRAINT ck_feedback_rating CHECK (((rating >= 1) AND (rating <= 10)))
)
    """,
    """
CREATE TABLE finance_event_terms (
    practice_id uuid NOT NULL,
    price_cents integer,
    rate_cents integer,
    set_by_user_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    CONSTRAINT ck_event_terms_not_empty CHECK (((price_cents IS NOT NULL) OR (rate_cents IS NOT NULL))),
    CONSTRAINT ck_event_terms_price CHECK (((price_cents IS NULL) OR ((price_cents >= 0) AND (price_cents <= 1000000000)))),
    CONSTRAINT ck_event_terms_rate CHECK (((rate_cents IS NULL) OR ((rate_cents >= 0) AND (rate_cents <= 1000000000))))
)
    """,
    """
CREATE TABLE finance_prices (
    id uuid NOT NULL,
    kind character varying(32) NOT NULL,
    target_id uuid,
    effective_from date NOT NULL,
    amount_cents integer NOT NULL,
    set_by_user_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    CONSTRAINT ck_finance_price_amount CHECK (((amount_cents >= 0) AND (amount_cents <= 1000000000))),
    CONSTRAINT ck_finance_price_kind CHECK ((kind IN ('company_price', 'default_master_rate', 'default_practice_price', 'master_rate'))),
    CONSTRAINT ck_finance_price_target CHECK (((kind IN ('company_price', 'master_rate')) = (target_id IS NOT NULL)))
)
    """,
    """
CREATE TABLE group_invite (
    id uuid NOT NULL,
    group_id uuid NOT NULL,
    token character varying(64) NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
)
    """,
    """
CREATE TABLE instance_settings (
    id uuid NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    platform_share_percent integer NOT NULL,
    cancellation_deadline_hours integer NOT NULL,
    min_withdrawal_cents integer NOT NULL,
    withdrawal_fee_cents integer NOT NULL,
    practice_min_duration_minutes integer NOT NULL,
    practice_max_duration_minutes integer NOT NULL,
    practice_max_participants_limit integer NOT NULL,
    practice_series_max_occurrences integer NOT NULL,
    practice_duration_long_min_minutes integer NOT NULL,
    practice_time_night_start_hour integer NOT NULL,
    practice_time_morning_start_hour integer NOT NULL,
    practice_time_day_start_hour integer NOT NULL,
    practice_time_evening_start_hour integer NOT NULL,
    practice_autofinalize_buffer_minutes integer NOT NULL,
    checkin_window_hours integer NOT NULL,
    feedback_window_hours integer NOT NULL,
    prompt_feedback_delay_seconds integer NOT NULL,
    prompt_feedback_expiry_seconds integer NOT NULL,
    session_ttl_days integer NOT NULL,
    master_invite_ttl_seconds integer NOT NULL,
    mcp_tokens_max_active_per_user integer NOT NULL,
    mcp_read_calls_per_minute integer NOT NULL,
    mcp_action_calls_per_hour integer NOT NULL,
    mcp_diary_writes_per_hour integer NOT NULL,
    transcription_daily_limit integer NOT NULL,
    promo_allowed_discounts smallint[] NOT NULL,
    support_language character varying(8) NOT NULL,
    package_max_sessions integer NOT NULL,
    CONSTRAINT ck_instance_settings_cancellation_deadline_hours CHECK (((cancellation_deadline_hours >= 0) AND (cancellation_deadline_hours <= 720))),
    CONSTRAINT ck_instance_settings_checkin_window_hours CHECK (((checkin_window_hours >= 1) AND (checkin_window_hours <= 720))),
    CONSTRAINT ck_instance_settings_feedback_window_hours CHECK (((feedback_window_hours >= 1) AND (feedback_window_hours <= 720))),
    CONSTRAINT ck_instance_settings_master_invite_ttl_seconds CHECK (((master_invite_ttl_seconds >= 60) AND (master_invite_ttl_seconds <= 2592000))),
    CONSTRAINT ck_instance_settings_mcp_action_calls_per_hour CHECK (((mcp_action_calls_per_hour >= 0) AND (mcp_action_calls_per_hour <= 10000))),
    CONSTRAINT ck_instance_settings_mcp_diary_writes_per_hour CHECK (((mcp_diary_writes_per_hour >= 0) AND (mcp_diary_writes_per_hour <= 10000))),
    CONSTRAINT ck_instance_settings_mcp_read_calls_per_minute CHECK (((mcp_read_calls_per_minute >= 0) AND (mcp_read_calls_per_minute <= 10000))),
    CONSTRAINT ck_instance_settings_mcp_tokens_max_active_per_user CHECK (((mcp_tokens_max_active_per_user >= 1) AND (mcp_tokens_max_active_per_user <= 100))),
    CONSTRAINT ck_instance_settings_min_withdrawal_cents CHECK (((min_withdrawal_cents >= 1) AND (min_withdrawal_cents <= 1000000000))),
    CONSTRAINT ck_instance_settings_package_max_sessions CHECK (((package_max_sessions >= 1) AND (package_max_sessions <= 1000))),
    CONSTRAINT ck_instance_settings_pair_day_parts CHECK (((practice_time_night_start_hour < practice_time_morning_start_hour) AND (practice_time_morning_start_hour < practice_time_day_start_hour) AND (practice_time_day_start_hour < practice_time_evening_start_hour))),
    CONSTRAINT ck_instance_settings_pair_duration CHECK ((practice_min_duration_minutes <= practice_max_duration_minutes)),
    CONSTRAINT ck_instance_settings_pair_prompt CHECK ((prompt_feedback_delay_seconds < prompt_feedback_expiry_seconds)),
    CONSTRAINT ck_instance_settings_pair_withdrawal CHECK ((withdrawal_fee_cents < min_withdrawal_cents)),
    CONSTRAINT ck_instance_settings_platform_share_percent CHECK (((platform_share_percent >= 0) AND (platform_share_percent <= 100))),
    CONSTRAINT ck_instance_settings_practice_autofinalize_buffer_minutes CHECK (((practice_autofinalize_buffer_minutes >= 0) AND (practice_autofinalize_buffer_minutes <= 1440))),
    CONSTRAINT ck_instance_settings_practice_duration_long_min_minutes CHECK (((practice_duration_long_min_minutes >= 1) AND (practice_duration_long_min_minutes <= 1440))),
    CONSTRAINT ck_instance_settings_practice_max_duration_minutes CHECK (((practice_max_duration_minutes >= 1) AND (practice_max_duration_minutes <= 1440))),
    CONSTRAINT ck_instance_settings_practice_max_participants_limit CHECK (((practice_max_participants_limit >= 1) AND (practice_max_participants_limit <= 1000000))),
    CONSTRAINT ck_instance_settings_practice_min_duration_minutes CHECK (((practice_min_duration_minutes >= 1) AND (practice_min_duration_minutes <= 1440))),
    CONSTRAINT ck_instance_settings_practice_series_max_occurrences CHECK (((practice_series_max_occurrences >= 1) AND (practice_series_max_occurrences <= 366))),
    CONSTRAINT ck_instance_settings_practice_time_day_start_hour CHECK (((practice_time_day_start_hour >= 0) AND (practice_time_day_start_hour <= 23))),
    CONSTRAINT ck_instance_settings_practice_time_evening_start_hour CHECK (((practice_time_evening_start_hour >= 0) AND (practice_time_evening_start_hour <= 23))),
    CONSTRAINT ck_instance_settings_practice_time_morning_start_hour CHECK (((practice_time_morning_start_hour >= 0) AND (practice_time_morning_start_hour <= 23))),
    CONSTRAINT ck_instance_settings_practice_time_night_start_hour CHECK (((practice_time_night_start_hour >= 0) AND (practice_time_night_start_hour <= 23))),
    CONSTRAINT ck_instance_settings_promo_allowed_discounts CHECK ((cardinality(promo_allowed_discounts) BETWEEN 1 AND 10 AND (1 <= ALL (promo_allowed_discounts)) AND (100 >= ALL (promo_allowed_discounts)))),
    CONSTRAINT ck_instance_settings_prompt_feedback_delay_seconds CHECK (((prompt_feedback_delay_seconds >= 0) AND (prompt_feedback_delay_seconds <= 604800))),
    CONSTRAINT ck_instance_settings_prompt_feedback_expiry_seconds CHECK (((prompt_feedback_expiry_seconds >= 60) AND (prompt_feedback_expiry_seconds <= 2592000))),
    CONSTRAINT ck_instance_settings_session_ttl_days CHECK (((session_ttl_days >= 1) AND (session_ttl_days <= 365))),
    CONSTRAINT ck_instance_settings_transcription_daily_limit CHECK (((transcription_daily_limit >= 0) AND (transcription_daily_limit <= 10000))),
    CONSTRAINT ck_instance_settings_withdrawal_fee_cents CHECK (((withdrawal_fee_cents >= 0) AND (withdrawal_fee_cents <= 1000000000)))
)
    """,
    """
CREATE TABLE invoice_marks (
    id uuid NOT NULL,
    company_id uuid NOT NULL,
    period_start date NOT NULL,
    period_end date NOT NULL,
    issued_at timestamp with time zone NOT NULL,
    issued_by_user_id uuid NOT NULL,
    sessions integer NOT NULL,
    amount_cents bigint NOT NULL,
    company_name character varying(100),
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    events integer DEFAULT 0 NOT NULL,
    CONSTRAINT ck_invoice_mark_amount CHECK ((amount_cents >= 0)),
    CONSTRAINT ck_invoice_mark_lines CHECK (((sessions >= 0) AND (events >= 0) AND ((sessions + events) > 0))),
    CONSTRAINT ck_invoice_mark_period_order CHECK ((period_end >= period_start)),
    CONSTRAINT ck_invoice_mark_period_start CHECK ((EXTRACT(day FROM period_start) = ANY (ARRAY[(1)::numeric, (16)::numeric])))
)
    """,
    """
CREATE TABLE master_group (
    id uuid NOT NULL,
    master_id uuid NOT NULL,
    name character varying(100) NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    description text
)
    """,
    """
CREATE TABLE master_group_membership (
    id uuid NOT NULL,
    group_id uuid NOT NULL,
    student_user_id uuid NOT NULL,
    added_at timestamp with time zone DEFAULT now() NOT NULL
)
    """,
    """
CREATE TABLE master_ledger (
    id uuid NOT NULL,
    user_id uuid NOT NULL,
    amount_cents integer NOT NULL,
    is_frozen boolean DEFAULT true NOT NULL,
    status character varying(20) DEFAULT 'done'::character varying NOT NULL,
    reason character varying(200) NOT NULL,
    practice_id uuid,
    notes text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    title character varying(200),
    counterparty_id uuid
)
    """,
    """
CREATE TABLE master_profiles (
    user_id uuid NOT NULL,
    data jsonb DEFAULT '{}'::jsonb NOT NULL,
    frozen_cents integer DEFAULT 0 NOT NULL,
    available_cents integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone
)
    """,
    """
CREATE TABLE master_student (
    id uuid NOT NULL,
    master_id uuid NOT NULL,
    student_user_id uuid NOT NULL,
    tag character varying(100),
    blocked_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    blocked_with_link boolean DEFAULT false NOT NULL,
    CONSTRAINT ck_master_student_link_needs_block CHECK (((NOT blocked_with_link) OR (blocked_at IS NOT NULL)))
)
    """,
    """
CREATE TABLE master_student_invite (
    id uuid NOT NULL,
    master_id uuid NOT NULL,
    token character varying(64) NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
)
    """,
    """
CREATE TABLE master_student_join (
    id uuid NOT NULL,
    master_id uuid NOT NULL,
    student_user_id uuid NOT NULL,
    joined_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ck_master_student_join_not_self CHECK ((master_id <> student_user_id))
)
    """,
    """
CREATE TABLE mcp_tokens (
    id uuid NOT NULL,
    user_id uuid NOT NULL,
    name character varying(100) NOT NULL,
    prefix character varying(16) NOT NULL,
    token_hash character varying(64) NOT NULL,
    scopes character varying(20)[] NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    last_used_at timestamp with time zone,
    revoked_at timestamp with time zone,
    CONSTRAINT ck_mcp_tokens_name_not_blank CHECK ((btrim((name)::text) <> ''::text)),
    CONSTRAINT ck_mcp_tokens_scopes_known CHECK ((scopes <@ ARRAY['read'::character varying, 'diary:write'::character varying, 'bookings:write'::character varying])),
    CONSTRAINT ck_mcp_tokens_scopes_not_empty CHECK ((cardinality(scopes) >= 1))
)
    """,
    """
CREATE TABLE mini_app_signature_seen (
    user_id uuid NOT NULL,
    last_with_signature_at timestamp with time zone,
    last_without_signature_at timestamp with time zone
)
    """,
    """
CREATE TABLE one_on_one_link (
    id uuid NOT NULL,
    practice_id uuid NOT NULL,
    token_sha256 character varying(64) NOT NULL,
    issued_by_user_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    spent_at timestamp with time zone,
    spent_by_user_id uuid,
    revoked_at timestamp with time zone,
    CONSTRAINT ck_one_on_one_link_spent_pair CHECK (((spent_at IS NULL) = (spent_by_user_id IS NULL)))
)
    """,
    """
CREATE TABLE one_on_one_request (
    id uuid NOT NULL,
    practice_id uuid NOT NULL,
    link_id uuid NOT NULL,
    user_id uuid NOT NULL,
    status character varying(20) DEFAULT 'open'::character varying NOT NULL,
    held_cents integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    decided_at timestamp with time zone,
    decided_by_user_id uuid,
    CONSTRAINT ck_one_on_one_request_decided CHECK ((((status)::text = 'open'::text) = (decided_at IS NULL))),
    CONSTRAINT ck_one_on_one_request_held CHECK ((held_cents >= 0)),
    CONSTRAINT ck_one_on_one_request_status CHECK ((status IN ('open', 'accepted', 'declined', 'expired', 'cancelled')))
)
    """,
    """
CREATE TABLE outbox_events (
    id bigint NOT NULL,
    event_type character varying(50) NOT NULL,
    payload jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    published_at timestamp with time zone,
    attempts integer DEFAULT 0 NOT NULL,
    next_attempt_at timestamp with time zone,
    dead_lettered_at timestamp with time zone
)
    """,
    """
ALTER TABLE outbox_events ALTER COLUMN id ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME outbox_events_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
)
    """,
    """
CREATE TABLE practice_audience_group (
    id uuid NOT NULL,
    practice_id uuid NOT NULL,
    group_id uuid NOT NULL
)
    """,
    """
CREATE TABLE practice_directions (
    id uuid NOT NULL,
    value character varying(50) NOT NULL,
    label character varying(100) NOT NULL,
    display_order integer DEFAULT 0 NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    source character varying(20) DEFAULT 'custom'::character varying NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    master_id uuid
)
    """,
    """
CREATE TABLE practice_service_kinds (
    id uuid NOT NULL,
    value character varying(50) NOT NULL,
    label character varying(100) NOT NULL,
    display_order integer DEFAULT 0 NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    billed_per_event boolean DEFAULT false NOT NULL
)
    """,
    """
CREATE TABLE practice_styles (
    id uuid NOT NULL,
    direction_id uuid NOT NULL,
    value character varying(50) NOT NULL,
    label character varying(100) NOT NULL,
    display_order integer DEFAULT 0 NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    source character varying(20) DEFAULT 'custom'::character varying NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone
)
    """,
    """
CREATE TABLE practices (
    id uuid NOT NULL,
    master_id uuid NOT NULL,
    practice_type character varying(20) NOT NULL,
    status character varying(20) DEFAULT 'draft'::character varying NOT NULL,
    title character varying(200) NOT NULL,
    description text,
    scheduled_at timestamp with time zone NOT NULL,
    duration_minutes integer NOT NULL,
    timezone character varying(50) NOT NULL,
    max_participants integer,
    current_participants integer DEFAULT 0 NOT NULL,
    parent_practice_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    is_free boolean DEFAULT true NOT NULL,
    price_cents integer DEFAULT 0 NOT NULL,
    what_to_prepare text,
    contraindications text,
    data jsonb DEFAULT '{}'::jsonb NOT NULL,
    audience_kind character varying(20) DEFAULT 'public'::character varying NOT NULL,
    school_id uuid,
    service_kind character varying(50),
    addressee_user_id uuid,
    CONSTRAINT ck_practices_addressee_one_on_one CHECK (((addressee_user_id IS NULL) OR ((practice_type)::text = 'one_on_one'::text))),
    CONSTRAINT ck_practices_one_on_one_audience CHECK ((((practice_type)::text = 'one_on_one'::text) = ((audience_kind)::text = 'addressee'::text))),
    CONSTRAINT ck_practices_one_on_one_single CHECK ((((practice_type)::text <> 'one_on_one'::text) OR ((max_participants = 1) AND (parent_practice_id IS NULL)))),
    CONSTRAINT ck_practices_school_audience_has_school CHECK ((((audience_kind)::text <> 'schools'::text) OR (school_id IS NOT NULL)))
)
    """,
    """
CREATE TABLE promos (
    id uuid NOT NULL,
    code character varying(50) NOT NULL,
    type character varying(20) NOT NULL,
    master_id uuid,
    practice_id uuid,
    discount_percent integer NOT NULL,
    max_uses integer,
    used_count integer DEFAULT 0 NOT NULL,
    valid_from timestamp with time zone NOT NULL,
    valid_until timestamp with time zone,
    first_purchase_only boolean DEFAULT false NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    CONSTRAINT ck_promos_discount_percent_positive CHECK (((discount_percent > 0) AND (discount_percent <= 100))),
    CONSTRAINT ck_promos_used_count_non_negative CHECK ((used_count >= 0))
)
    """,
    """
CREATE TABLE purchases (
    id uuid NOT NULL,
    user_id uuid NOT NULL,
    practice_id uuid NOT NULL,
    booking_id uuid NOT NULL,
    paid_cents integer DEFAULT 0 NOT NULL,
    currency character varying(3) NOT NULL,
    commission_cents integer DEFAULT 0 NOT NULL,
    status character varying(20) DEFAULT 'pending'::character varying NOT NULL,
    completed_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    amount_cents integer DEFAULT 0 NOT NULL,
    discount_cents integer DEFAULT 0 NOT NULL,
    promo_id uuid,
    platform_share_percent integer NOT NULL,
    school_share_percent integer NOT NULL,
    school_curator_user_id uuid,
    school_share_cents integer DEFAULT 0 NOT NULL,
    company_school_id uuid,
    package_id uuid,
    CONSTRAINT ck_purchases_company_pays_nothing_of_buyer CHECK (((company_school_id IS NULL) OR ((amount_cents = 0) AND (discount_cents = 0) AND (paid_cents = 0) AND (promo_id IS NULL)))),
    CONSTRAINT ck_purchases_discount_cents_non_negative CHECK ((discount_cents >= 0)),
    CONSTRAINT ck_purchases_package_pays_the_price CHECK (((package_id IS NULL) OR ((company_school_id IS NULL) AND (promo_id IS NULL) AND (discount_cents = 0) AND (paid_cents = amount_cents) AND (paid_cents > 0)))),
    CONSTRAINT ck_purchases_paid_equals_amount_minus_discount CHECK ((paid_cents = (amount_cents - discount_cents))),
    CONSTRAINT ck_purchases_platform_share_percent CHECK (((platform_share_percent >= 0) AND (platform_share_percent <= 100))),
    CONSTRAINT ck_purchases_school_share_cents_non_negative CHECK ((school_share_cents >= 0)),
    CONSTRAINT ck_purchases_school_share_has_curator CHECK (((school_curator_user_id IS NOT NULL) OR ((school_share_percent = 0) AND (school_share_cents = 0)))),
    CONSTRAINT ck_purchases_school_share_percent CHECK (((school_share_percent >= 0) AND (school_share_percent <= 100))),
    CONSTRAINT ck_purchases_shares_at_most_100 CHECK (((platform_share_percent + school_share_percent) <= 100)),
    CONSTRAINT ck_purchases_shares_within_paid CHECK (((commission_cents + school_share_cents) <= paid_cents))
)
    """,
    """
CREATE TABLE reflections (
    id uuid NOT NULL,
    practice_id uuid NOT NULL,
    user_id uuid NOT NULL,
    booking_id uuid NOT NULL,
    comment text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone
)
    """,
    """
CREATE TABLE reports (
    id uuid NOT NULL,
    reporter_id uuid NOT NULL,
    target_type character varying(20) NOT NULL,
    target_id uuid NOT NULL,
    reason text NOT NULL,
    status character varying(20) DEFAULT 'pending'::character varying NOT NULL,
    resolved_by uuid,
    resolution_note text,
    resolved_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone
)
    """,
    """
CREATE TABLE school (
    id uuid NOT NULL,
    curator_user_id uuid NOT NULL,
    name character varying(100) NOT NULL,
    description text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    avatar_url character varying(500),
    is_closed boolean DEFAULT false NOT NULL,
    share_percent integer DEFAULT 0 NOT NULL,
    session_limit integer,
    session_limit_period character varying(10),
    CONSTRAINT ck_school_session_limit_closed CHECK ((is_closed OR ((session_limit IS NULL) AND (session_limit_period IS NULL)))),
    CONSTRAINT ck_school_session_limit_non_negative CHECK ((session_limit >= 0)),
    CONSTRAINT ck_school_session_limit_period CHECK ((session_limit_period IN ('month', 'half_year', 'year'))),
    CONSTRAINT ck_school_session_limit_with_period CHECK (((session_limit IS NULL) = (session_limit_period IS NULL))),
    CONSTRAINT ck_school_share_percent CHECK (((share_percent >= 0) AND (share_percent <= 100)))
)
    """,
    """
CREATE TABLE school_block (
    id uuid NOT NULL,
    school_id uuid NOT NULL,
    user_id uuid NOT NULL,
    kind character varying(10) NOT NULL,
    joined_at timestamp with time zone NOT NULL,
    blocked_by_user_id uuid,
    blocked_at timestamp with time zone DEFAULT now() NOT NULL
)
    """,
    """
CREATE TABLE school_event (
    id uuid NOT NULL,
    seq bigint NOT NULL,
    school_id uuid NOT NULL,
    actor_id uuid NOT NULL,
    event character varying(50) NOT NULL,
    data jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
)
    """,
    """
ALTER TABLE school_event ALTER COLUMN seq ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME school_event_seq_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
)
    """,
    """
CREATE TABLE school_invite (
    id uuid NOT NULL,
    school_id uuid NOT NULL,
    token character varying(64) NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
)
    """,
    """
CREATE TABLE school_master_offer (
    id uuid NOT NULL,
    school_id uuid NOT NULL,
    to_user_id uuid NOT NULL,
    offered_at timestamp with time zone DEFAULT now() NOT NULL
)
    """,
    """
CREATE TABLE school_member (
    id uuid NOT NULL,
    school_id uuid NOT NULL,
    user_id uuid NOT NULL,
    kind character varying(10) NOT NULL,
    joined_at timestamp with time zone DEFAULT now() NOT NULL
)
    """,
    """
CREATE TABLE school_transfer (
    id uuid NOT NULL,
    school_id uuid NOT NULL,
    to_user_id uuid NOT NULL,
    requested_at timestamp with time zone DEFAULT now() NOT NULL
)
    """,
    """
CREATE TABLE session_outcomes (
    id uuid NOT NULL,
    booking_id uuid NOT NULL,
    practice_id uuid NOT NULL,
    user_id uuid NOT NULL,
    master_id uuid NOT NULL,
    school_id uuid,
    segment character varying(3) NOT NULL,
    direction character varying(100),
    session_at timestamp with time zone NOT NULL,
    outcome character varying(20) NOT NULL,
    decided_by character varying(10) NOT NULL,
    reason text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    service_kind character varying(50),
    CONSTRAINT ck_session_b2b_has_school CHECK ((((segment)::text = 'b2b'::text) = (school_id IS NOT NULL))),
    CONSTRAINT ck_session_decided_by CHECK ((decided_by IN ('system', 'admin'))),
    CONSTRAINT ck_session_outcome CHECK ((outcome IN ('attended', 'late_cancel', 'no_show', 'not_billable'))),
    CONSTRAINT ck_session_segment CHECK ((segment IN ('b2b', 'b2c')))
)
    """,
    """
CREATE TABLE session_packages (
    id uuid NOT NULL,
    user_id uuid NOT NULL,
    master_id uuid NOT NULL,
    practice_id uuid,
    price_cents integer NOT NULL,
    sessions_bought integer NOT NULL,
    sessions_available integer NOT NULL,
    status character varying(20) DEFAULT 'active'::character varying NOT NULL,
    idempotency_key character varying(200) NOT NULL,
    refunded_at timestamp with time zone,
    refunded_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    CONSTRAINT ck_session_packages_available CHECK (((sessions_available >= 0) AND (sessions_available <= sessions_bought))),
    CONSTRAINT ck_session_packages_bought CHECK ((sessions_bought >= 1)),
    CONSTRAINT ck_session_packages_price CHECK ((price_cents > 0)),
    CONSTRAINT ck_session_packages_refunded_is_empty CHECK ((((status)::text = 'active'::text) OR ((sessions_available = 0) AND (refunded_at IS NOT NULL) AND (refunded_by IS NOT NULL)))),
    CONSTRAINT ck_session_packages_status CHECK ((status IN ('active', 'refunded')))
)
    """,
    """
CREATE TABLE support_spam_tombstones (
    id uuid NOT NULL,
    appealed_at timestamp with time zone NOT NULL,
    category character varying(32) NOT NULL,
    CONSTRAINT ck_support_spam_tombstones_category CHECK ((category IN ('tech', 'practices', 'payments', 'complaint_master', 'complaint_user', 'other')))
)
    """,
    """
CREATE TABLE support_thread_purges (
    comms_thread_id uuid NOT NULL,
    queued_at timestamp with time zone NOT NULL,
    attempts integer NOT NULL,
    last_error_at timestamp with time zone
)
    """,
    """
CREATE TABLE support_threads (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    comms_thread_id uuid NOT NULL,
    client_user_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone
)
    """,
    """
CREATE TABLE support_tickets (
    support_thread_id uuid NOT NULL,
    topic character varying(32) NOT NULL,
    category character varying(32) NOT NULL,
    status character varying(16) NOT NULL,
    claimed_by_user_id uuid,
    status_changed_at timestamp with time zone NOT NULL,
    version integer NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    resolved_by_user_id uuid,
    rating integer,
    rating_comment text,
    rated_at timestamp with time zone,
    rated_resolver_user_id uuid,
    CONSTRAINT ck_support_tickets_category CHECK ((category IN ('tech', 'practices', 'payments', 'complaint_master', 'complaint_user', 'other'))),
    CONSTRAINT ck_support_tickets_rated_at CHECK (((rating IS NULL) = (rated_at IS NULL))),
    CONSTRAINT ck_support_tickets_rating CHECK (((rating IS NULL) OR ((rating >= 1) AND (rating <= 5)))),
    CONSTRAINT ck_support_tickets_status CHECK ((status IN ('open', 'resolved', 'rejected', 'duplicate', 'spam'))),
    CONSTRAINT ck_support_tickets_topic CHECK ((topic IN ('payment', 'complaint_master', 'practice', 'withdrawal', 'practices', 'add_direction', 'complaint_user', 'technical', 'other')))
)
    """,
    """
CREATE TABLE support_translation_jobs (
    id uuid NOT NULL,
    support_thread_id uuid NOT NULL,
    comms_message_id uuid NOT NULL,
    direction character varying(16) NOT NULL,
    locale character varying(8) NOT NULL,
    attempt integer NOT NULL,
    job_key character varying(200) NOT NULL,
    request_written_at timestamp with time zone,
    outcome character varying(16),
    user_notified_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    CONSTRAINT ck_support_translation_jobs_attempt CHECK ((attempt >= 1)),
    CONSTRAINT ck_support_translation_jobs_direction CHECK ((direction IN ('to_support', 'to_user'))),
    CONSTRAINT ck_support_translation_jobs_outcome CHECK (((outcome IS NULL) OR (outcome IN ('variant', 'not_needed', 'declined', 'failed', 'retried'))))
)
    """,
    """
CREATE TABLE topup_invoices (
    id uuid NOT NULL,
    key character varying(64) NOT NULL,
    user_id uuid NOT NULL,
    amount_cents integer NOT NULL,
    currency character varying(3) NOT NULL,
    lang character varying(35) NOT NULL,
    issued_at timestamp with time zone NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    status character varying(20) DEFAULT 'issued'::character varying NOT NULL,
    last_code character varying(64),
    paid_at timestamp with time zone,
    paid_fact_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    idempotency_key character varying(200) NOT NULL,
    CONSTRAINT ck_topup_invoice_amount CHECK ((amount_cents > 0)),
    CONSTRAINT ck_topup_invoice_lifetime CHECK ((expires_at > issued_at)),
    CONSTRAINT ck_topup_invoice_paid CHECK ((((status)::text = 'paid'::text) = ((paid_at IS NOT NULL) AND (paid_fact_id IS NOT NULL)))),
    CONSTRAINT ck_topup_invoice_status CHECK ((status IN ('issued', 'paid', 'expired', 'refused')))
)
    """,
    """
CREATE TABLE user_ledger (
    id uuid NOT NULL,
    user_id uuid NOT NULL,
    amount_cents integer NOT NULL,
    status character varying(20) DEFAULT 'done'::character varying NOT NULL,
    reason character varying(200) NOT NULL,
    notes text,
    created_at timestamp with time zone DEFAULT now() NOT NULL
)
    """,
    """
CREATE TABLE users (
    telegram_id bigint,
    credentials jsonb DEFAULT '{}'::jsonb NOT NULL,
    role character varying(20) DEFAULT 'user'::character varying NOT NULL,
    first_name character varying(100),
    last_name character varying(100),
    avatar_url character varying(500),
    timezone character varying(50) DEFAULT 'UTC'::character varying NOT NULL,
    language character varying(5) DEFAULT 'en'::character varying NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    balance_cents integer DEFAULT 0 NOT NULL,
    last_login_at timestamp with time zone,
    id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    snapshot_version bigint DEFAULT '1'::bigint NOT NULL,
    email character varying(254),
    email_verified_at timestamp with time zone,
    password_hash text,
    comms_roles text[] DEFAULT '{user}'::text[] NOT NULL,
    CONSTRAINT ck_users_comms_roles CHECK (((comms_roles @> ARRAY['user'::text]) AND (comms_roles <@ ARRAY['admin'::text, 'master'::text, 'user'::text]))),
    CONSTRAINT ck_users_email_not_blank CHECK (((email)::text <> ''::text)),
    CONSTRAINT ck_users_email_verified_pair CHECK (((email IS NULL) = (email_verified_at IS NULL))),
    CONSTRAINT ck_users_password_needs_email CHECK (((password_hash IS NULL) OR (email IS NOT NULL)))
)
    """,
    """
CREATE TABLE velpay_facts (
    id uuid NOT NULL,
    seq bigint,
    type character varying(64),
    outcome character varying(20) NOT NULL,
    processed_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ck_velpay_fact_outcome CHECK ((outcome IN ('applied', 'held', 'ignored')))
)
    """,
    """
CREATE TABLE velpay_held_facts (
    id uuid NOT NULL,
    digest character varying(64) NOT NULL,
    fact_id uuid,
    key character varying(200),
    fact jsonb NOT NULL,
    reason character varying(32) NOT NULL,
    held_at timestamp with time zone DEFAULT now() NOT NULL,
    refunded_at timestamp with time zone,
    refunded_by_user_id uuid,
    CONSTRAINT ck_velpay_held_reason CHECK ((reason IN ('bad_field', 'unknown_key', 'key_already_paid', 'amount_mismatch', 'currency_mismatch', 'currency_not_instance', 'overpaid', 'bad_profile'))),
    CONSTRAINT ck_velpay_held_refund_mark CHECK (((refunded_at IS NULL) = (refunded_by_user_id IS NULL)))
)
    """,
    """
CREATE TABLE velpay_profile (
    id integer NOT NULL,
    data jsonb NOT NULL,
    fact_id uuid,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ck_velpay_profile_one_row CHECK ((id = 1))
)
    """,
    """
CREATE SEQUENCE velpay_profile_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
    """,
    """
ALTER SEQUENCE velpay_profile_id_seq OWNED BY velpay_profile.id
    """,
    """
CREATE TABLE waitlist (
    id uuid NOT NULL,
    practice_id uuid NOT NULL,
    user_id uuid NOT NULL,
    "position" integer NOT NULL,
    status character varying(20) DEFAULT 'waiting'::character varying NOT NULL,
    joined_at timestamp with time zone NOT NULL,
    notified_at timestamp with time zone,
    expires_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone
)
    """,
    """
CREATE TABLE withdrawals (
    id uuid NOT NULL,
    user_id uuid NOT NULL,
    amount_cents integer NOT NULL,
    fee_cents integer NOT NULL,
    currency character varying(3) NOT NULL,
    status character varying(20) DEFAULT 'pending'::character varying NOT NULL,
    payout_details jsonb DEFAULT '{}'::jsonb NOT NULL,
    admin_id uuid,
    admin_note text,
    approved_at timestamp with time zone,
    rejected_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    CONSTRAINT ck_withdrawals_amount_positive CHECK ((amount_cents > 0)),
    CONSTRAINT ck_withdrawals_fee_non_negative CHECK ((fee_cents >= 0))
)
    """,
    """
ALTER TABLE ONLY velpay_profile ALTER COLUMN id SET DEFAULT nextval('velpay_profile_id_seq'::regclass)
    """,
    """
ALTER TABLE ONLY audit_logs
    ADD CONSTRAINT audit_logs_pkey PRIMARY KEY (id)
    """,
    """
ALTER TABLE ONLY bookings
    ADD CONSTRAINT bookings_pkey PRIMARY KEY (id)
    """,
    """
ALTER TABLE ONLY chat_threads
    ADD CONSTRAINT chat_threads_pkey PRIMARY KEY (id)
    """,
    """
ALTER TABLE ONLY checkins
    ADD CONSTRAINT checkins_pkey PRIMARY KEY (id)
    """,
    """
ALTER TABLE purchases
    ADD CONSTRAINT ck_purchases_amount_cents_non_negative CHECK ((amount_cents >= 0)) NOT VALID
    """,
    """
ALTER TABLE purchases
    ADD CONSTRAINT ck_purchases_commission_cents_non_negative CHECK ((commission_cents >= 0)) NOT VALID
    """,
    """
ALTER TABLE purchases
    ADD CONSTRAINT ck_purchases_paid_cents_non_negative CHECK ((paid_cents >= 0)) NOT VALID
    """,
    """
ALTER TABLE ONLY comms_feed_cursors
    ADD CONSTRAINT comms_feed_cursors_pkey PRIMARY KEY (consumer)
    """,
    """
ALTER TABLE ONLY comms_resyncs
    ADD CONSTRAINT comms_resyncs_pkey PRIMARY KEY (reason)
    """,
    """
ALTER TABLE ONLY company_ledger
    ADD CONSTRAINT company_ledger_pkey PRIMARY KEY (id)
    """,
    """
ALTER TABLE ONLY diary_entries
    ADD CONSTRAINT diary_entries_pkey PRIMARY KEY (id)
    """,
    """
ALTER TABLE ONLY diary_events
    ADD CONSTRAINT diary_events_pkey PRIMARY KEY (id)
    """,
    """
ALTER TABLE ONLY external_activities
    ADD CONSTRAINT external_activities_pkey PRIMARY KEY (id)
    """,
    """
ALTER TABLE ONLY feedbacks
    ADD CONSTRAINT feedbacks_pkey PRIMARY KEY (id)
    """,
    """
ALTER TABLE ONLY finance_event_terms
    ADD CONSTRAINT finance_event_terms_pkey PRIMARY KEY (practice_id)
    """,
    """
ALTER TABLE ONLY finance_prices
    ADD CONSTRAINT finance_prices_pkey PRIMARY KEY (id)
    """,
    """
ALTER TABLE ONLY group_invite
    ADD CONSTRAINT group_invite_pkey PRIMARY KEY (id)
    """,
    """
ALTER TABLE ONLY instance_settings
    ADD CONSTRAINT instance_settings_pkey PRIMARY KEY (id)
    """,
    """
ALTER TABLE ONLY invoice_marks
    ADD CONSTRAINT invoice_marks_pkey PRIMARY KEY (id)
    """,
    """
ALTER TABLE ONLY master_group_membership
    ADD CONSTRAINT master_group_membership_pkey PRIMARY KEY (id)
    """,
    """
ALTER TABLE ONLY master_group
    ADD CONSTRAINT master_group_pkey PRIMARY KEY (id)
    """,
    """
ALTER TABLE ONLY master_ledger
    ADD CONSTRAINT master_ledger_pkey PRIMARY KEY (id)
    """,
    """
ALTER TABLE ONLY master_profiles
    ADD CONSTRAINT master_profiles_pkey PRIMARY KEY (user_id)
    """,
    """
ALTER TABLE ONLY master_student_invite
    ADD CONSTRAINT master_student_invite_pkey PRIMARY KEY (id)
    """,
    """
ALTER TABLE ONLY master_student_join
    ADD CONSTRAINT master_student_join_pkey PRIMARY KEY (id)
    """,
    """
ALTER TABLE ONLY master_student
    ADD CONSTRAINT master_student_pkey PRIMARY KEY (id)
    """,
    """
ALTER TABLE ONLY mcp_tokens
    ADD CONSTRAINT mcp_tokens_pkey PRIMARY KEY (id)
    """,
    """
ALTER TABLE ONLY mcp_tokens
    ADD CONSTRAINT mcp_tokens_prefix_key UNIQUE (prefix)
    """,
    """
ALTER TABLE ONLY mini_app_signature_seen
    ADD CONSTRAINT mini_app_signature_seen_pkey PRIMARY KEY (user_id)
    """,
    """
ALTER TABLE ONLY one_on_one_link
    ADD CONSTRAINT one_on_one_link_pkey PRIMARY KEY (id)
    """,
    """
ALTER TABLE ONLY one_on_one_request
    ADD CONSTRAINT one_on_one_request_pkey PRIMARY KEY (id)
    """,
    """
ALTER TABLE ONLY outbox_events
    ADD CONSTRAINT outbox_events_pkey PRIMARY KEY (id)
    """,
    """
ALTER TABLE ONLY practice_audience_group
    ADD CONSTRAINT practice_audience_group_pkey PRIMARY KEY (id)
    """,
    """
ALTER TABLE ONLY practice_directions
    ADD CONSTRAINT practice_directions_pkey PRIMARY KEY (id)
    """,
    """
ALTER TABLE ONLY practice_service_kinds
    ADD CONSTRAINT practice_service_kinds_pkey PRIMARY KEY (id)
    """,
    """
ALTER TABLE ONLY practice_styles
    ADD CONSTRAINT practice_styles_pkey PRIMARY KEY (id)
    """,
    """
ALTER TABLE ONLY practices
    ADD CONSTRAINT practices_pkey PRIMARY KEY (id)
    """,
    """
ALTER TABLE ONLY promos
    ADD CONSTRAINT promos_code_key UNIQUE (code)
    """,
    """
ALTER TABLE ONLY promos
    ADD CONSTRAINT promos_pkey PRIMARY KEY (id)
    """,
    """
ALTER TABLE ONLY purchases
    ADD CONSTRAINT purchases_booking_id_key UNIQUE (booking_id)
    """,
    """
ALTER TABLE ONLY purchases
    ADD CONSTRAINT purchases_pkey PRIMARY KEY (id)
    """,
    """
ALTER TABLE ONLY reflections
    ADD CONSTRAINT reflections_pkey PRIMARY KEY (id)
    """,
    """
ALTER TABLE ONLY reports
    ADD CONSTRAINT reports_pkey PRIMARY KEY (id)
    """,
    """
ALTER TABLE ONLY school_block
    ADD CONSTRAINT school_block_pkey PRIMARY KEY (id)
    """,
    """
ALTER TABLE ONLY school_event
    ADD CONSTRAINT school_event_pkey PRIMARY KEY (id)
    """,
    """
ALTER TABLE ONLY school_invite
    ADD CONSTRAINT school_invite_pkey PRIMARY KEY (id)
    """,
    """
ALTER TABLE ONLY school_master_offer
    ADD CONSTRAINT school_master_offer_pkey PRIMARY KEY (id)
    """,
    """
ALTER TABLE ONLY school_member
    ADD CONSTRAINT school_member_pkey PRIMARY KEY (id)
    """,
    """
ALTER TABLE ONLY school
    ADD CONSTRAINT school_pkey PRIMARY KEY (id)
    """,
    """
ALTER TABLE ONLY school_transfer
    ADD CONSTRAINT school_transfer_pkey PRIMARY KEY (id)
    """,
    """
ALTER TABLE ONLY session_outcomes
    ADD CONSTRAINT session_outcomes_pkey PRIMARY KEY (id)
    """,
    """
ALTER TABLE ONLY session_packages
    ADD CONSTRAINT session_packages_pkey PRIMARY KEY (id)
    """,
    """
ALTER TABLE ONLY support_spam_tombstones
    ADD CONSTRAINT support_spam_tombstones_pkey PRIMARY KEY (id)
    """,
    """
ALTER TABLE ONLY support_thread_purges
    ADD CONSTRAINT support_thread_purges_pkey PRIMARY KEY (comms_thread_id)
    """,
    """
ALTER TABLE ONLY support_threads
    ADD CONSTRAINT support_threads_pkey PRIMARY KEY (id)
    """,
    """
ALTER TABLE ONLY support_tickets
    ADD CONSTRAINT support_tickets_pkey PRIMARY KEY (support_thread_id)
    """,
    """
ALTER TABLE ONLY support_translation_jobs
    ADD CONSTRAINT support_translation_jobs_job_key_key UNIQUE (job_key)
    """,
    """
ALTER TABLE ONLY support_translation_jobs
    ADD CONSTRAINT support_translation_jobs_pkey PRIMARY KEY (id)
    """,
    """
ALTER TABLE ONLY topup_invoices
    ADD CONSTRAINT topup_invoices_pkey PRIMARY KEY (id)
    """,
    """
ALTER TABLE ONLY chat_threads
    ADD CONSTRAINT uq_chat_threads_comms_id UNIQUE (comms_thread_id)
    """,
    """
ALTER TABLE ONLY chat_threads
    ADD CONSTRAINT uq_chat_threads_pair UNIQUE (client_user_id, operator_user_id)
    """,
    """
ALTER TABLE ONLY checkins
    ADD CONSTRAINT uq_checkin_booking_type UNIQUE (booking_id, check_type)
    """,
    """
ALTER TABLE ONLY feedbacks
    ADD CONSTRAINT uq_feedback_practice_user UNIQUE (practice_id, user_id)
    """,
    """
ALTER TABLE ONLY finance_prices
    ADD CONSTRAINT uq_finance_prices_day UNIQUE NULLS NOT DISTINCT (kind, target_id, effective_from)
    """,
    """
ALTER TABLE ONLY invoice_marks
    ADD CONSTRAINT uq_invoice_marks_company_period UNIQUE (company_id, period_start)
    """,
    """
ALTER TABLE ONLY practice_directions
    ADD CONSTRAINT uq_practice_directions_value UNIQUE (value)
    """,
    """
ALTER TABLE ONLY practice_service_kinds
    ADD CONSTRAINT uq_practice_service_kinds_value UNIQUE (value)
    """,
    """
ALTER TABLE ONLY practice_styles
    ADD CONSTRAINT uq_practice_styles_direction_value UNIQUE (direction_id, value)
    """,
    """
ALTER TABLE ONLY reflections
    ADD CONSTRAINT uq_reflection_practice_user UNIQUE (practice_id, user_id)
    """,
    """
ALTER TABLE ONLY reports
    ADD CONSTRAINT uq_report_reporter_target UNIQUE (reporter_id, target_type, target_id)
    """,
    """
ALTER TABLE ONLY school_event
    ADD CONSTRAINT uq_school_event_seq UNIQUE (seq)
    """,
    """
ALTER TABLE ONLY session_outcomes
    ADD CONSTRAINT uq_session_outcomes_booking_id UNIQUE (booking_id)
    """,
    """
ALTER TABLE ONLY session_packages
    ADD CONSTRAINT uq_session_packages_idempotency_key UNIQUE (user_id, idempotency_key)
    """,
    """
ALTER TABLE ONLY support_threads
    ADD CONSTRAINT uq_support_threads_comms_id UNIQUE (comms_thread_id)
    """,
    """
ALTER TABLE ONLY support_translation_jobs
    ADD CONSTRAINT uq_support_translation_jobs_attempt UNIQUE (comms_message_id, locale, attempt)
    """,
    """
ALTER TABLE ONLY topup_invoices
    ADD CONSTRAINT uq_topup_invoices_idempotency_key UNIQUE (user_id, idempotency_key)
    """,
    """
ALTER TABLE ONLY topup_invoices
    ADD CONSTRAINT uq_topup_invoices_key UNIQUE (key)
    """,
    """
ALTER TABLE ONLY topup_invoices
    ADD CONSTRAINT uq_topup_invoices_paid_fact_id UNIQUE (paid_fact_id)
    """,
    """
ALTER TABLE ONLY users
    ADD CONSTRAINT uq_users_email UNIQUE (email)
    """,
    """
ALTER TABLE ONLY velpay_held_facts
    ADD CONSTRAINT uq_velpay_held_facts_digest UNIQUE (digest)
    """,
    """
ALTER TABLE ONLY velpay_held_facts
    ADD CONSTRAINT uq_velpay_held_facts_fact_id UNIQUE (fact_id)
    """,
    """
ALTER TABLE ONLY waitlist
    ADD CONSTRAINT uq_waitlist_practice_user UNIQUE (practice_id, user_id)
    """,
    """
ALTER TABLE ONLY user_ledger
    ADD CONSTRAINT user_ledger_pkey PRIMARY KEY (id)
    """,
    """
ALTER TABLE ONLY users
    ADD CONSTRAINT users_pkey PRIMARY KEY (id)
    """,
    """
ALTER TABLE ONLY velpay_facts
    ADD CONSTRAINT velpay_facts_pkey PRIMARY KEY (id)
    """,
    """
ALTER TABLE ONLY velpay_held_facts
    ADD CONSTRAINT velpay_held_facts_pkey PRIMARY KEY (id)
    """,
    """
ALTER TABLE ONLY velpay_profile
    ADD CONSTRAINT velpay_profile_pkey PRIMARY KEY (id)
    """,
    """
ALTER TABLE ONLY waitlist
    ADD CONSTRAINT waitlist_pkey PRIMARY KEY (id)
    """,
    """
ALTER TABLE ONLY withdrawals
    ADD CONSTRAINT withdrawals_pkey PRIMARY KEY (id)
    """,
    """
CREATE INDEX ix_audit_logs_created_at ON audit_logs USING btree (created_at)
    """,
    """
CREATE INDEX ix_audit_logs_event ON audit_logs USING btree (event)
    """,
    """
CREATE INDEX ix_bookings_practice_id ON bookings USING btree (practice_id)
    """,
    """
CREATE INDEX ix_bookings_user_id ON bookings USING btree (user_id)
    """,
    """
CREATE INDEX ix_chat_threads_client_created ON chat_threads USING btree (client_user_id, created_at)
    """,
    """
CREATE INDEX ix_chat_threads_client_user_id ON chat_threads USING btree (client_user_id)
    """,
    """
CREATE INDEX ix_chat_threads_operator_user_id ON chat_threads USING btree (operator_user_id)
    """,
    """
CREATE INDEX ix_checkins_booking_id ON checkins USING btree (booking_id)
    """,
    """
CREATE INDEX ix_checkins_practice_id ON checkins USING btree (practice_id)
    """,
    """
CREATE INDEX ix_checkins_user_id ON checkins USING btree (user_id)
    """,
    """
CREATE INDEX ix_company_ledger_created_at ON company_ledger USING btree (created_at)
    """,
    """
CREATE INDEX ix_company_ledger_reference_id ON company_ledger USING btree (reference_id)
    """,
    """
CREATE INDEX ix_diary_entries_is_deleted ON diary_entries USING btree (is_deleted)
    """,
    """
CREATE INDEX ix_diary_entries_practice_id ON diary_entries USING btree (practice_id)
    """,
    """
CREATE INDEX ix_diary_entries_user_id ON diary_entries USING btree (user_id)
    """,
    """
CREATE INDEX ix_diary_events_source ON diary_events USING btree (source_type, source_id)
    """,
    """
CREATE INDEX ix_diary_events_user_id ON diary_events USING btree (user_id)
    """,
    """
CREATE INDEX ix_diary_events_user_occurred ON diary_events USING btree (user_id, occurred_at)
    """,
    """
CREATE INDEX ix_external_activities_user_occurred ON external_activities USING btree (user_id, occurred_at)
    """,
    """
CREATE INDEX ix_feedbacks_booking_id ON feedbacks USING btree (booking_id)
    """,
    """
CREATE INDEX ix_feedbacks_practice_id ON feedbacks USING btree (practice_id)
    """,
    """
CREATE INDEX ix_feedbacks_user_id ON feedbacks USING btree (user_id)
    """,
    """
CREATE INDEX ix_master_group_master_id ON master_group USING btree (master_id)
    """,
    """
CREATE INDEX ix_master_group_membership_student_user_id ON master_group_membership USING btree (student_user_id)
    """,
    """
CREATE INDEX ix_master_ledger_counterparty_id ON master_ledger USING btree (counterparty_id)
    """,
    """
CREATE INDEX ix_master_ledger_created_at ON master_ledger USING btree (created_at)
    """,
    """
CREATE INDEX ix_master_ledger_practice_id ON master_ledger USING btree (practice_id)
    """,
    """
CREATE INDEX ix_master_ledger_user_id ON master_ledger USING btree (user_id)
    """,
    """
CREATE INDEX ix_mcp_tokens_user_id ON mcp_tokens USING btree (user_id)
    """,
    """
CREATE INDEX ix_one_on_one_link_practice_id ON one_on_one_link USING btree (practice_id)
    """,
    """
CREATE INDEX ix_one_on_one_link_spent_by_user_id ON one_on_one_link USING btree (spent_by_user_id)
    """,
    """
CREATE INDEX ix_one_on_one_request_practice_id ON one_on_one_request USING btree (practice_id)
    """,
    """
CREATE INDEX ix_one_on_one_request_user_id ON one_on_one_request USING btree (user_id)
    """,
    """
CREATE INDEX ix_outbox_events_pending_redaction ON outbox_events USING btree (published_at) WHERE ((published_at IS NOT NULL) AND (payload <> '{"redacted": true}'::jsonb))
    """,
    """
CREATE INDEX ix_outbox_events_unpublished ON outbox_events USING btree (id) WHERE (published_at IS NULL)
    """,
    """
CREATE INDEX ix_practice_audience_group_practice_id ON practice_audience_group USING btree (practice_id)
    """,
    """
CREATE INDEX ix_practice_directions_master_id ON practice_directions USING btree (master_id)
    """,
    """
CREATE INDEX ix_practice_styles_direction_id ON practice_styles USING btree (direction_id)
    """,
    """
CREATE INDEX ix_practices_addressee_user_id ON practices USING btree (addressee_user_id)
    """,
    """
CREATE INDEX ix_practices_master_id ON practices USING btree (master_id)
    """,
    """
CREATE INDEX ix_practices_scheduled_at ON practices USING btree (scheduled_at)
    """,
    """
CREATE INDEX ix_practices_school_id ON practices USING btree (school_id)
    """,
    """
CREATE INDEX ix_practices_status_scheduled_at ON practices USING btree (status, scheduled_at)
    """,
    """
CREATE INDEX ix_promos_is_active ON promos USING btree (is_active)
    """,
    """
CREATE INDEX ix_promos_master_id ON promos USING btree (master_id)
    """,
    """
CREATE INDEX ix_promos_practice_id ON promos USING btree (practice_id)
    """,
    """
CREATE INDEX ix_purchases_company_school_id_user_id ON purchases USING btree (company_school_id, user_id) WHERE (company_school_id IS NOT NULL)
    """,
    """
CREATE INDEX ix_purchases_package_id ON purchases USING btree (package_id) WHERE (package_id IS NOT NULL)
    """,
    """
CREATE INDEX ix_purchases_practice_id ON purchases USING btree (practice_id)
    """,
    """
CREATE INDEX ix_purchases_promo_id ON purchases USING btree (promo_id)
    """,
    """
CREATE INDEX ix_purchases_status ON purchases USING btree (status)
    """,
    """
CREATE INDEX ix_purchases_user_id ON purchases USING btree (user_id)
    """,
    """
CREATE INDEX ix_reflections_booking_id ON reflections USING btree (booking_id)
    """,
    """
CREATE INDEX ix_reflections_practice_id ON reflections USING btree (practice_id)
    """,
    """
CREATE INDEX ix_reflections_user_id ON reflections USING btree (user_id)
    """,
    """
CREATE INDEX ix_school_block_user_id ON school_block USING btree (user_id)
    """,
    """
CREATE INDEX ix_school_curator_user_id ON school USING btree (curator_user_id)
    """,
    """
CREATE INDEX ix_school_event_school_seq ON school_event USING btree (school_id, seq DESC)
    """,
    """
CREATE INDEX ix_school_master_offer_to_user_id ON school_master_offer USING btree (to_user_id)
    """,
    """
CREATE INDEX ix_school_member_user_id ON school_member USING btree (user_id)
    """,
    """
CREATE INDEX ix_school_transfer_to_user_id ON school_transfer USING btree (to_user_id)
    """,
    """
CREATE INDEX ix_session_outcomes_master_id ON session_outcomes USING btree (master_id)
    """,
    """
CREATE INDEX ix_session_outcomes_practice_id ON session_outcomes USING btree (practice_id)
    """,
    """
CREATE INDEX ix_session_outcomes_school_id ON session_outcomes USING btree (school_id)
    """,
    """
CREATE INDEX ix_session_outcomes_session_at ON session_outcomes USING btree (session_at)
    """,
    """
CREATE INDEX ix_session_packages_user_id_master_id ON session_packages USING btree (user_id, master_id)
    """,
    """
CREATE INDEX ix_support_spam_tombstones_appealed ON support_spam_tombstones USING btree (appealed_at)
    """,
    """
CREATE INDEX ix_support_threads_client_user_id ON support_threads USING btree (client_user_id)
    """,
    """
CREATE INDEX ix_support_tickets_created ON support_tickets USING btree (created_at, support_thread_id)
    """,
    """
CREATE INDEX ix_support_translation_jobs_support_thread_id ON support_translation_jobs USING btree (support_thread_id)
    """,
    """
CREATE INDEX ix_topup_invoices_user_id ON topup_invoices USING btree (user_id)
    """,
    """
CREATE INDEX ix_user_ledger_created_at ON user_ledger USING btree (created_at)
    """,
    """
CREATE INDEX ix_user_ledger_user_id ON user_ledger USING btree (user_id)
    """,
    """
CREATE UNIQUE INDEX ix_users_telegram_id ON users USING btree (telegram_id)
    """,
    """
CREATE INDEX ix_velpay_held_facts_key ON velpay_held_facts USING btree (key)
    """,
    """
CREATE INDEX ix_waitlist_practice_id ON waitlist USING btree (practice_id)
    """,
    """
CREATE INDEX ix_waitlist_practice_status_position ON waitlist USING btree (practice_id, status, "position")
    """,
    """
CREATE INDEX ix_waitlist_user_id ON waitlist USING btree (user_id)
    """,
    """
CREATE INDEX ix_withdrawals_admin_id ON withdrawals USING btree (admin_id)
    """,
    """
CREATE INDEX ix_withdrawals_created_at ON withdrawals USING btree (created_at)
    """,
    """
CREATE INDEX ix_withdrawals_status ON withdrawals USING btree (status)
    """,
    """
CREATE INDEX ix_withdrawals_user_id ON withdrawals USING btree (user_id)
    """,
    """
CREATE UNIQUE INDEX uq_booking_practice_user_active ON bookings USING btree (practice_id, user_id) WHERE ((status)::text <> 'cancelled'::text)
    """,
    """
CREATE UNIQUE INDEX uq_booking_purchase_id ON bookings USING btree (purchase_id) WHERE (purchase_id IS NOT NULL)
    """,
    """
CREATE UNIQUE INDEX uq_diary_entries_user_request ON diary_entries USING btree (user_id, request_id) WHERE (request_id IS NOT NULL)
    """,
    """
CREATE UNIQUE INDEX uq_diary_events_thread_started ON diary_events USING btree (source_type, source_id) WHERE ((kind)::text = 'thread_started'::text)
    """,
    """
CREATE UNIQUE INDEX uq_group_invite_group_id ON group_invite USING btree (group_id)
    """,
    """
CREATE UNIQUE INDEX uq_group_invite_token ON group_invite USING btree (token)
    """,
    """
CREATE UNIQUE INDEX uq_instance_settings_one_row ON instance_settings USING btree ((true))
    """,
    """
CREATE UNIQUE INDEX uq_master_group_master_name ON master_group USING btree (master_id, name)
    """,
    """
CREATE UNIQUE INDEX uq_master_group_membership_group_student ON master_group_membership USING btree (group_id, student_user_id)
    """,
    """
CREATE UNIQUE INDEX uq_master_student_invite_master ON master_student_invite USING btree (master_id)
    """,
    """
CREATE UNIQUE INDEX uq_master_student_invite_token ON master_student_invite USING btree (token)
    """,
    """
CREATE UNIQUE INDEX uq_master_student_join_pair ON master_student_join USING btree (master_id, student_user_id)
    """,
    """
CREATE UNIQUE INDEX uq_master_student_master_student ON master_student USING btree (master_id, student_user_id)
    """,
    """
CREATE UNIQUE INDEX uq_mcp_tokens_live_name ON mcp_tokens USING btree (user_id, lower((name)::text)) WHERE (revoked_at IS NULL)
    """,
    """
CREATE UNIQUE INDEX uq_one_on_one_link_live ON one_on_one_link USING btree (practice_id) WHERE ((spent_at IS NULL) AND (revoked_at IS NULL))
    """,
    """
CREATE UNIQUE INDEX uq_one_on_one_link_token ON one_on_one_link USING btree (token_sha256)
    """,
    """
CREATE UNIQUE INDEX uq_one_on_one_request_link ON one_on_one_request USING btree (link_id)
    """,
    """
CREATE UNIQUE INDEX uq_one_on_one_request_open ON one_on_one_request USING btree (practice_id) WHERE ((status)::text = 'open'::text)
    """,
    """
CREATE UNIQUE INDEX uq_practice_audience_group_practice_group ON practice_audience_group USING btree (practice_id, group_id)
    """,
    """
CREATE UNIQUE INDEX uq_practice_master_title_scheduled_recurrence ON practices USING btree (master_id, title, scheduled_at, COALESCE((data -> 'recurrence'::text), 'null'::jsonb)) WHERE ((status)::text <> 'deleted'::text)
    """,
    """
CREATE UNIQUE INDEX uq_school_block_school_user ON school_block USING btree (school_id, user_id)
    """,
    """
CREATE UNIQUE INDEX uq_school_curator_name_key ON school USING btree (curator_user_id, lower(btrim(regexp_replace((name)::text, '[\\s ]+'::text, ' '::text, 'g'::text))))
    """,
    """
CREATE UNIQUE INDEX uq_school_invite_school ON school_invite USING btree (school_id)
    """,
    """
CREATE UNIQUE INDEX uq_school_invite_token ON school_invite USING btree (token)
    """,
    """
CREATE UNIQUE INDEX uq_school_master_offer_school_user ON school_master_offer USING btree (school_id, to_user_id)
    """,
    """
CREATE UNIQUE INDEX uq_school_member_school_user ON school_member USING btree (school_id, user_id)
    """,
    """
CREATE UNIQUE INDEX uq_school_transfer_school ON school_transfer USING btree (school_id)
    """,
    """
CREATE TRIGGER trg_practices_school_lost_goes_public BEFORE UPDATE OF school_id ON practices FOR EACH ROW EXECUTE FUNCTION practices_school_lost_goes_public()
    """,
    """
CREATE TRIGGER trg_users_bump_snapshot_version BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION users_bump_snapshot_version()
    """,
    """
ALTER TABLE ONLY bookings
    ADD CONSTRAINT bookings_practice_id_fkey FOREIGN KEY (practice_id) REFERENCES practices(id) ON DELETE CASCADE
    """,
    """
ALTER TABLE ONLY bookings
    ADD CONSTRAINT bookings_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    """,
    """
ALTER TABLE ONLY chat_threads
    ADD CONSTRAINT chat_threads_client_user_id_fkey FOREIGN KEY (client_user_id) REFERENCES users(id) ON DELETE CASCADE
    """,
    """
ALTER TABLE ONLY chat_threads
    ADD CONSTRAINT chat_threads_operator_user_id_fkey FOREIGN KEY (operator_user_id) REFERENCES users(id) ON DELETE CASCADE
    """,
    """
ALTER TABLE ONLY checkins
    ADD CONSTRAINT checkins_booking_id_fkey FOREIGN KEY (booking_id) REFERENCES bookings(id) ON DELETE CASCADE
    """,
    """
ALTER TABLE ONLY checkins
    ADD CONSTRAINT checkins_practice_id_fkey FOREIGN KEY (practice_id) REFERENCES practices(id) ON DELETE CASCADE
    """,
    """
ALTER TABLE ONLY checkins
    ADD CONSTRAINT checkins_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    """,
    """
ALTER TABLE ONLY diary_entries
    ADD CONSTRAINT diary_entries_practice_id_fkey FOREIGN KEY (practice_id) REFERENCES practices(id) ON DELETE SET NULL
    """,
    """
ALTER TABLE ONLY diary_entries
    ADD CONSTRAINT diary_entries_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    """,
    """
ALTER TABLE ONLY diary_events
    ADD CONSTRAINT diary_events_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    """,
    """
ALTER TABLE ONLY external_activities
    ADD CONSTRAINT external_activities_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    """,
    """
ALTER TABLE ONLY feedbacks
    ADD CONSTRAINT feedbacks_booking_id_fkey FOREIGN KEY (booking_id) REFERENCES bookings(id) ON DELETE CASCADE
    """,
    """
ALTER TABLE ONLY feedbacks
    ADD CONSTRAINT feedbacks_practice_id_fkey FOREIGN KEY (practice_id) REFERENCES practices(id) ON DELETE CASCADE
    """,
    """
ALTER TABLE ONLY feedbacks
    ADD CONSTRAINT feedbacks_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    """,
    """
ALTER TABLE ONLY finance_event_terms
    ADD CONSTRAINT finance_event_terms_practice_id_fkey FOREIGN KEY (practice_id) REFERENCES practices(id) ON DELETE CASCADE
    """,
    """
ALTER TABLE ONLY bookings
    ADD CONSTRAINT fk_bookings_purchase_id FOREIGN KEY (purchase_id) REFERENCES purchases(id) ON DELETE SET NULL
    """,
    """
ALTER TABLE ONLY master_ledger
    ADD CONSTRAINT fk_master_ledger_counterparty_id_users FOREIGN KEY (counterparty_id) REFERENCES users(id) ON DELETE SET NULL
    """,
    """
ALTER TABLE ONLY practice_directions
    ADD CONSTRAINT fk_practice_directions_master_id_users FOREIGN KEY (master_id) REFERENCES users(id) ON DELETE CASCADE
    """,
    """
ALTER TABLE ONLY practices
    ADD CONSTRAINT fk_practices_addressee_user_id_users FOREIGN KEY (addressee_user_id) REFERENCES users(id) ON DELETE SET NULL
    """,
    """
ALTER TABLE ONLY practices
    ADD CONSTRAINT fk_practices_school_id_school FOREIGN KEY (school_id) REFERENCES school(id) ON DELETE SET NULL
    """,
    """
ALTER TABLE ONLY purchases
    ADD CONSTRAINT fk_purchases_package_id FOREIGN KEY (package_id) REFERENCES session_packages(id) ON DELETE RESTRICT
    """,
    """
ALTER TABLE ONLY purchases
    ADD CONSTRAINT fk_purchases_promo_id FOREIGN KEY (promo_id) REFERENCES promos(id) ON DELETE SET NULL
    """,
    """
ALTER TABLE ONLY group_invite
    ADD CONSTRAINT group_invite_group_id_fkey FOREIGN KEY (group_id) REFERENCES master_group(id) ON DELETE CASCADE
    """,
    """
ALTER TABLE ONLY master_group
    ADD CONSTRAINT master_group_master_id_fkey FOREIGN KEY (master_id) REFERENCES users(id) ON DELETE CASCADE
    """,
    """
ALTER TABLE ONLY master_group_membership
    ADD CONSTRAINT master_group_membership_group_id_fkey FOREIGN KEY (group_id) REFERENCES master_group(id) ON DELETE CASCADE
    """,
    """
ALTER TABLE ONLY master_group_membership
    ADD CONSTRAINT master_group_membership_student_user_id_fkey FOREIGN KEY (student_user_id) REFERENCES users(id) ON DELETE CASCADE
    """,
    """
ALTER TABLE ONLY master_ledger
    ADD CONSTRAINT master_ledger_practice_id_fkey FOREIGN KEY (practice_id) REFERENCES practices(id) ON DELETE SET NULL
    """,
    """
ALTER TABLE ONLY master_ledger
    ADD CONSTRAINT master_ledger_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT
    """,
    """
ALTER TABLE ONLY master_profiles
    ADD CONSTRAINT master_profiles_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    """,
    """
ALTER TABLE ONLY master_student_invite
    ADD CONSTRAINT master_student_invite_master_id_fkey FOREIGN KEY (master_id) REFERENCES users(id) ON DELETE CASCADE
    """,
    """
ALTER TABLE ONLY master_student_join
    ADD CONSTRAINT master_student_join_master_id_fkey FOREIGN KEY (master_id) REFERENCES users(id) ON DELETE CASCADE
    """,
    """
ALTER TABLE ONLY master_student_join
    ADD CONSTRAINT master_student_join_student_user_id_fkey FOREIGN KEY (student_user_id) REFERENCES users(id) ON DELETE CASCADE
    """,
    """
ALTER TABLE ONLY master_student
    ADD CONSTRAINT master_student_master_id_fkey FOREIGN KEY (master_id) REFERENCES users(id) ON DELETE CASCADE
    """,
    """
ALTER TABLE ONLY master_student
    ADD CONSTRAINT master_student_student_user_id_fkey FOREIGN KEY (student_user_id) REFERENCES users(id) ON DELETE CASCADE
    """,
    """
ALTER TABLE ONLY mcp_tokens
    ADD CONSTRAINT mcp_tokens_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    """,
    """
ALTER TABLE ONLY mini_app_signature_seen
    ADD CONSTRAINT mini_app_signature_seen_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    """,
    """
ALTER TABLE ONLY one_on_one_link
    ADD CONSTRAINT one_on_one_link_practice_id_fkey FOREIGN KEY (practice_id) REFERENCES practices(id) ON DELETE CASCADE
    """,
    """
ALTER TABLE ONLY one_on_one_link
    ADD CONSTRAINT one_on_one_link_spent_by_user_id_fkey FOREIGN KEY (spent_by_user_id) REFERENCES users(id) ON DELETE CASCADE
    """,
    """
ALTER TABLE ONLY one_on_one_request
    ADD CONSTRAINT one_on_one_request_link_id_fkey FOREIGN KEY (link_id) REFERENCES one_on_one_link(id) ON DELETE RESTRICT
    """,
    """
ALTER TABLE ONLY one_on_one_request
    ADD CONSTRAINT one_on_one_request_practice_id_fkey FOREIGN KEY (practice_id) REFERENCES practices(id) ON DELETE RESTRICT
    """,
    """
ALTER TABLE ONLY one_on_one_request
    ADD CONSTRAINT one_on_one_request_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT
    """,
    """
ALTER TABLE ONLY practice_audience_group
    ADD CONSTRAINT practice_audience_group_group_id_fkey FOREIGN KEY (group_id) REFERENCES master_group(id) ON DELETE CASCADE
    """,
    """
ALTER TABLE ONLY practice_audience_group
    ADD CONSTRAINT practice_audience_group_practice_id_fkey FOREIGN KEY (practice_id) REFERENCES practices(id) ON DELETE CASCADE
    """,
    """
ALTER TABLE ONLY practice_styles
    ADD CONSTRAINT practice_styles_direction_id_fkey FOREIGN KEY (direction_id) REFERENCES practice_directions(id) ON DELETE CASCADE
    """,
    """
ALTER TABLE ONLY practices
    ADD CONSTRAINT practices_master_id_fkey FOREIGN KEY (master_id) REFERENCES master_profiles(user_id) ON DELETE CASCADE
    """,
    """
ALTER TABLE ONLY practices
    ADD CONSTRAINT practices_parent_practice_id_fkey FOREIGN KEY (parent_practice_id) REFERENCES practices(id) ON DELETE SET NULL
    """,
    """
ALTER TABLE ONLY promos
    ADD CONSTRAINT promos_master_id_fkey FOREIGN KEY (master_id) REFERENCES users(id) ON DELETE CASCADE
    """,
    """
ALTER TABLE ONLY promos
    ADD CONSTRAINT promos_practice_id_fkey FOREIGN KEY (practice_id) REFERENCES practices(id) ON DELETE SET NULL
    """,
    """
ALTER TABLE ONLY purchases
    ADD CONSTRAINT purchases_booking_id_fkey FOREIGN KEY (booking_id) REFERENCES bookings(id) ON DELETE RESTRICT
    """,
    """
ALTER TABLE ONLY purchases
    ADD CONSTRAINT purchases_practice_id_fkey FOREIGN KEY (practice_id) REFERENCES practices(id) ON DELETE RESTRICT
    """,
    """
ALTER TABLE ONLY purchases
    ADD CONSTRAINT purchases_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT
    """,
    """
ALTER TABLE ONLY reflections
    ADD CONSTRAINT reflections_booking_id_fkey FOREIGN KEY (booking_id) REFERENCES bookings(id) ON DELETE CASCADE
    """,
    """
ALTER TABLE ONLY reflections
    ADD CONSTRAINT reflections_practice_id_fkey FOREIGN KEY (practice_id) REFERENCES practices(id) ON DELETE CASCADE
    """,
    """
ALTER TABLE ONLY reflections
    ADD CONSTRAINT reflections_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    """,
    """
ALTER TABLE ONLY reports
    ADD CONSTRAINT reports_reporter_id_fkey FOREIGN KEY (reporter_id) REFERENCES users(id) ON DELETE CASCADE
    """,
    """
ALTER TABLE ONLY reports
    ADD CONSTRAINT reports_resolved_by_fkey FOREIGN KEY (resolved_by) REFERENCES users(id) ON DELETE SET NULL
    """,
    """
ALTER TABLE ONLY school_block
    ADD CONSTRAINT school_block_blocked_by_user_id_fkey FOREIGN KEY (blocked_by_user_id) REFERENCES users(id) ON DELETE SET NULL
    """,
    """
ALTER TABLE ONLY school_block
    ADD CONSTRAINT school_block_school_id_fkey FOREIGN KEY (school_id) REFERENCES school(id) ON DELETE CASCADE
    """,
    """
ALTER TABLE ONLY school_block
    ADD CONSTRAINT school_block_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    """,
    """
ALTER TABLE ONLY school
    ADD CONSTRAINT school_curator_user_id_fkey FOREIGN KEY (curator_user_id) REFERENCES users(id) ON DELETE CASCADE
    """,
    """
ALTER TABLE ONLY school_event
    ADD CONSTRAINT school_event_school_id_fkey FOREIGN KEY (school_id) REFERENCES school(id) ON DELETE CASCADE
    """,
    """
ALTER TABLE ONLY school_invite
    ADD CONSTRAINT school_invite_school_id_fkey FOREIGN KEY (school_id) REFERENCES school(id) ON DELETE CASCADE
    """,
    """
ALTER TABLE ONLY school_master_offer
    ADD CONSTRAINT school_master_offer_school_id_fkey FOREIGN KEY (school_id) REFERENCES school(id) ON DELETE CASCADE
    """,
    """
ALTER TABLE ONLY school_master_offer
    ADD CONSTRAINT school_master_offer_to_user_id_fkey FOREIGN KEY (to_user_id) REFERENCES users(id) ON DELETE CASCADE
    """,
    """
ALTER TABLE ONLY school_member
    ADD CONSTRAINT school_member_school_id_fkey FOREIGN KEY (school_id) REFERENCES school(id) ON DELETE CASCADE
    """,
    """
ALTER TABLE ONLY school_member
    ADD CONSTRAINT school_member_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    """,
    """
ALTER TABLE ONLY school_transfer
    ADD CONSTRAINT school_transfer_school_id_fkey FOREIGN KEY (school_id) REFERENCES school(id) ON DELETE CASCADE
    """,
    """
ALTER TABLE ONLY school_transfer
    ADD CONSTRAINT school_transfer_to_user_id_fkey FOREIGN KEY (to_user_id) REFERENCES users(id) ON DELETE CASCADE
    """,
    """
ALTER TABLE ONLY session_outcomes
    ADD CONSTRAINT session_outcomes_booking_id_fkey FOREIGN KEY (booking_id) REFERENCES bookings(id) ON DELETE CASCADE
    """,
    """
ALTER TABLE ONLY session_outcomes
    ADD CONSTRAINT session_outcomes_practice_id_fkey FOREIGN KEY (practice_id) REFERENCES practices(id) ON DELETE CASCADE
    """,
    """
ALTER TABLE ONLY session_packages
    ADD CONSTRAINT session_packages_master_id_fkey FOREIGN KEY (master_id) REFERENCES users(id) ON DELETE RESTRICT
    """,
    """
ALTER TABLE ONLY session_packages
    ADD CONSTRAINT session_packages_practice_id_fkey FOREIGN KEY (practice_id) REFERENCES practices(id) ON DELETE SET NULL
    """,
    """
ALTER TABLE ONLY session_packages
    ADD CONSTRAINT session_packages_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT
    """,
    """
ALTER TABLE ONLY support_threads
    ADD CONSTRAINT support_threads_client_user_id_fkey FOREIGN KEY (client_user_id) REFERENCES users(id) ON DELETE CASCADE
    """,
    """
ALTER TABLE ONLY support_tickets
    ADD CONSTRAINT support_tickets_claimed_by_user_id_fkey FOREIGN KEY (claimed_by_user_id) REFERENCES users(id) ON DELETE SET NULL
    """,
    """
ALTER TABLE ONLY support_tickets
    ADD CONSTRAINT support_tickets_rated_resolver_user_id_fkey FOREIGN KEY (rated_resolver_user_id) REFERENCES users(id) ON DELETE SET NULL
    """,
    """
ALTER TABLE ONLY support_tickets
    ADD CONSTRAINT support_tickets_resolved_by_user_id_fkey FOREIGN KEY (resolved_by_user_id) REFERENCES users(id) ON DELETE SET NULL
    """,
    """
ALTER TABLE ONLY support_tickets
    ADD CONSTRAINT support_tickets_support_thread_id_fkey FOREIGN KEY (support_thread_id) REFERENCES support_threads(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
    """,
    """
ALTER TABLE ONLY support_translation_jobs
    ADD CONSTRAINT support_translation_jobs_support_thread_id_fkey FOREIGN KEY (support_thread_id) REFERENCES support_threads(id) ON DELETE CASCADE
    """,
    """
ALTER TABLE ONLY topup_invoices
    ADD CONSTRAINT topup_invoices_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT
    """,
    """
ALTER TABLE ONLY user_ledger
    ADD CONSTRAINT user_ledger_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT
    """,
    """
ALTER TABLE ONLY waitlist
    ADD CONSTRAINT waitlist_practice_id_fkey FOREIGN KEY (practice_id) REFERENCES practices(id) ON DELETE CASCADE
    """,
    """
ALTER TABLE ONLY waitlist
    ADD CONSTRAINT waitlist_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    """,
    """
ALTER TABLE ONLY withdrawals
    ADD CONSTRAINT withdrawals_admin_id_fkey FOREIGN KEY (admin_id) REFERENCES users(id) ON DELETE SET NULL
    """,
    """
ALTER TABLE ONLY withdrawals
    ADD CONSTRAINT withdrawals_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    """,
)


def upgrade() -> None:
    bind = op.get_bind()
    for statement in _SCHEMA:
        bind.exec_driver_sql(statement)
    columns = ", ".join(_INSTANCE_SETTINGS)
    values = ", ".join(_INSTANCE_SETTINGS.values())
    bind.execute(
        sa.text(f"INSERT INTO instance_settings ({columns}) VALUES ({values})"),
        {"support_language": settings.default_language},
    )
    bind.exec_driver_sql("INSERT INTO comms_resyncs (reason) VALUES ('be325-roles')")
    for order, (value, label) in enumerate(_DIRECTIONS):
        bind.execute(
            sa.text(
                "INSERT INTO practice_directions "
                "(id, value, label, display_order, is_active, source) "
                "VALUES (gen_random_uuid(), :value, :label, :order, true, 'seed')"
            ),
            {"value": value, "label": label, "order": order},
        )
    orders: dict[str, int] = {}
    for direction, value, label in _STYLES:
        order = orders.get(direction, 0)
        orders[direction] = order + 1
        bind.execute(
            sa.text(
                "INSERT INTO practice_styles "
                "(id, direction_id, value, label, display_order, is_active, source) "
                "SELECT gen_random_uuid(), id, :value, :label, :order, true, 'seed' "
                "FROM practice_directions WHERE value = :direction"
            ),
            {"value": value, "label": label, "order": order, "direction": direction},
        )


def downgrade() -> None:
    raise NotImplementedError(
        "the base of the chain has nothing before it: drop the database instead"
    )
