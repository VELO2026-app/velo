// =============================================================================
// VELO Frontend -- the instance's settings the app shows (FE-436, BE-360)
// =============================================================================
//
// `GET /api/v1/settings`, for any signed-in person: the windows of the diary,
// the discounts of a promo code, the bounds of the practice form and the "long
// practice" of the catalog. The admin's full set is api/adminSettings.ts.
// =============================================================================

import { api } from '@/api/client'
import type { AppSettings } from '@/api/types'

/** The settings as the instance has them now. */
export function getAppSettings(): Promise<AppSettings> {
  return api.get<AppSettings>('/api/v1/settings')
}
