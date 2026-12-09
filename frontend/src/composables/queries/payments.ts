// =============================================================================
// VELO Frontend -- the velpay top-up options on Pinia Colada (FE-379)
// =============================================================================
//
// TopupView reads one entry: what the top-up form may offer (amount limits,
// channels, the hosts velpay may ask the app to open). The limits live only
// here, at the backend (it keeps velpay's profile): the screen has no
// constants of its own to fall back on, so an answer that failed leaves the
// form closed instead of guessing.
//
// staleTime 0: the profile of velpay changes under the app (a channel breaks,
// limits move), so every visit and every return of focus revalidates; the
// cached answer only removes the loader. The invoice's status is NOT a
// query: it is a short poll owned by the top-up flow (useTopupFlow).
// =============================================================================

import { defineQueryOptions } from '@pinia/colada'
import { getTopupOptions } from '@/api/payments'
import type { TopupOptions } from '@/api/payments'
import { keys } from '@/composables/queries/keys'

/** Query options for the top-up form's limits and channels (`GET /payments/topup/options`). */
export const topupOptionsQuery = defineQueryOptions(() => ({
  key: keys.payments.topupOptions(),
  query: (): Promise<TopupOptions> => getTopupOptions(),
  staleTime: 0,
}))
