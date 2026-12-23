// =============================================================================
// VELO Frontend -- test data of the instance's values (FE-436)
// =============================================================================

import type { AdminSettings } from '@/api/types'

/** The server's starting values (migration be360a1b2c3d), with a share invented for the tests. */
export const ADMIN_SETTINGS: AdminSettings = {
  platform_share_percent: 10,
  cancellation_deadline_hours: 24,
  min_withdrawal_cents: 5000,
  withdrawal_fee_cents: 200,
  practice_min_duration_minutes: 5,
  practice_max_duration_minutes: 480,
  practice_max_participants_limit: 10000,
  practice_series_max_occurrences: 40,
  practice_duration_long_min_minutes: 60,
  practice_time_night_start_hour: 0,
  practice_time_morning_start_hour: 5,
  practice_time_day_start_hour: 12,
  practice_time_evening_start_hour: 17,
  practice_autofinalize_buffer_minutes: 0,
  checkin_window_hours: 24,
  feedback_window_hours: 72,
  prompt_feedback_delay_seconds: 3600,
  prompt_feedback_expiry_seconds: 259200,
  session_ttl_days: 30,
  master_invite_ttl_seconds: 604800,
  mcp_tokens_max_active_per_user: 10,
  mcp_read_calls_per_minute: 60,
  mcp_action_calls_per_hour: 10,
  mcp_diary_writes_per_hour: 30,
  transcription_daily_limit: 60,
  support_translation_daily_limit: 50,
  bio_translation_daily_versions: 5,
  package_max_sessions: 20,
  promo_allowed_discounts: [5, 25, 50, 75, 100],
  support_language: 'ru',
  master_sees_client_email: false,
  master_topics_enabled: false,
  master_gender_enabled: false,
  master_sees_client_request: false,
  education_document_required: false,
  education_documents_public: false,
  late_master_change_requires_reason: false,
  closed_practice_reveals_master: false,
  meeting_platform_start: 'meet',
}
