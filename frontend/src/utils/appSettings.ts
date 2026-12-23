// =============================================================================
// VELO Frontend -- the instance's settings the app shows (FE-436)
// =============================================================================
//
// An admin changes these on the fly (BE-360), so the app reads them from
// `GET /api/v1/settings` and keeps the last answer here. Until the first answer,
// and when the request fails, they are the server's starting values (migration
// be360a1b2c3d): the server refuses what is out of the current ones anyway.
//
// composables/queries/appSettings.ts is the only writer. A screen reads through
// useAppSettings() or a composable that calls it (usePracticeWindows); a phrase
// built outside a screen is preceded by refreshAppSettings() (stores/diary).
// This module is part of the startup chunk (api/errorMessages.ts fills a phrase
// from it): values only, no request.
// =============================================================================

import { shallowRef } from 'vue'
import type { AppSettings } from '@/api/types'

/** The server's starting values, the ones the app used as its own constants. */
export const APP_SETTINGS_START: Readonly<AppSettings> = {
  checkin_window_hours: 24,
  feedback_window_hours: 72,
  promo_allowed_discounts: [5, 25, 50, 75, 100],
  practice_min_duration_minutes: 5,
  practice_max_duration_minutes: 480,
  practice_max_participants_limit: 10000,
  practice_series_max_occurrences: 40,
  practice_duration_long_min_minutes: 60,
  master_sees_client_email: false,
  master_topics_enabled: false,
  master_gender_enabled: false,
  master_sees_client_request: false,
  education_document_required: false,
  late_master_change_requires_reason: false,
  cancellation_deadline_hours: 24,
}

const current = shallowRef<Readonly<AppSettings>>(APP_SETTINGS_START)

/** The settings as the app last heard them (reactive). */
export function appSettings(): Readonly<AppSettings> {
  return current.value
}

/** Keep an answer of `GET /api/v1/settings`. */
export function applyAppSettings(answer: Readonly<AppSettings>): void {
  current.value = answer
}
