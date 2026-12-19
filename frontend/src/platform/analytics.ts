// =============================================================================
// VELO Frontend -- Product analytics gate (FE-491)
// =============================================================================
//
// Session recordings and heatmaps go to PostHog only on an instance whose
// passport turns the option `posthog` on and gives its key and address
// (INSTANCE.posthog). Without them this module is all there is: no PostHog
// code is downloaded and no request leaves the page. With them the PostHog
// chunk (platform/posthog.ts) is imported lazily, after the sign-in has
// settled, so it never joins the startup bundle.
//
// A chunk that fails to load is taken here (takeChunkError): the page is not
// reloaded for analytics, it just goes without.
// =============================================================================

import type { UserRole } from '@/api/generated'
import { takeChunkError } from './chunk-reload'
import { INSTANCE } from './instance'

/** What PostHog may know about the person: the account's id and its role. Nothing else. */
export interface AnalyticsPerson {
  id: string
  role: UserRole
}

/** Reads the signed-in person, reactively (a Vue getter); null when signed out. */
export type AnalyticsPersonSource = () => AnalyticsPerson | null

/**
 * Start PostHog when the instance has it; otherwise do nothing at all.
 *
 * @param person - the signed-in person, read reactively
 * @param load - the PostHog chunk (a seam for the tests)
 * @returns resolves when PostHog started or was skipped; never rejects
 */
export async function startAnalytics(
  person: AnalyticsPersonSource,
  load: () => Promise<typeof import('./posthog')> = () => import('./posthog'),
): Promise<void> {
  const target = INSTANCE.posthog
  if (target === null) return
  try {
    const { startPosthog } = await load()
    startPosthog(target, person)
  } catch (error) {
    takeChunkError(error)
  }
}
