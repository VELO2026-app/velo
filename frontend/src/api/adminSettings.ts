// =============================================================================
// VELO Frontend -- the admin's instance settings (FE-436, BE-360)
// =============================================================================
//
// Every value of the instance's settings, and the change of any of them.
// The platform new meetings are made on has a route of its own: its change can
// move the scheduled meetings too (FE-448, BE-372).
// Admin only. The app's own reading of the few it shows is api/settings.ts.
// =============================================================================

import { api } from '@/api/client'
import type {
  AdminSettings,
  MeetingPlatformChange,
  MeetingPlatformState,
  SettingsChange,
} from '@/api/types'

/** Every value as it is now. */
export function getAdminSettings(): Promise<AdminSettings> {
  return api.get<AdminSettings>('/api/v1/admin/settings')
}

/**
 * Change the values the body names; the answer is every value after the change.
 *
 * @remarks
 * A 422 names what is wrong: a value of another type or out of its bounds
 * (`ApiResponseError.validation`, `loc` ends with the name), a pair out of
 * order or a value the server refuses (`extra.names`), or `share_over_100`
 * with `extra.schools`.
 */
export function changeAdminSettings(change: SettingsChange): Promise<AdminSettings> {
  return api.patch<AdminSettings>('/api/v1/admin/settings', change)
}

/** The platform new meetings are made on, and how many scheduled meetings each platform holds. */
export function getMeetingPlatform(): Promise<MeetingPlatformState> {
  return api.get<MeetingPlatformState>('/api/v1/admin/settings/meeting-platform')
}

/**
 * Change the platform new meetings are made on; the answer is the state after
 * the change.
 *
 * @remarks
 * With the scope `new_and_scheduled` the scheduled meetings of the other
 * platform move too, in the background (`transferring` counts what is left);
 * running ones never do. Without a scope while some are scheduled there the
 * server refuses: 422 `scope_required`, their number in `extra.scheduled`.
 */
export function changeMeetingPlatform(
  change: MeetingPlatformChange,
): Promise<MeetingPlatformState> {
  return api.put<MeetingPlatformState>('/api/v1/admin/settings/meeting-platform', change)
}
