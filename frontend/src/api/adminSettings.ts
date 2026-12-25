// =============================================================================
// VELO Frontend -- the admin's instance settings (FE-436, BE-360)
// =============================================================================
//
// Every value of the instance's settings, and the change of any of them.
// Admin only. The app's own reading of the few it shows is api/settings.ts.
// Also what the same screen only shows: the stream services connected on the
// instance (BE-422).
// =============================================================================

import { api } from '@/api/client'
import type { AdminSettings, AdminStreamServicesResponse, SettingsChange } from '@/api/types'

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

/**
 * The connected stream services, the main one first, and what is wrong with
 * the connections that are off. Read only: they are the passport's.
 */
export function getAdminStreamServices(): Promise<AdminStreamServicesResponse> {
  return api.get<AdminStreamServicesResponse>('/api/v1/admin/stream-services')
}
