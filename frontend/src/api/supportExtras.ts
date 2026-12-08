// =============================================================================
// VELO Frontend -- what the support console waits for from the API (FE-271)
// =============================================================================
//
// PROPOSED CONTRACT, NOT AN EXISTING API (the support routes answer untyped
// dicts, api/support.ts types them by hand):
//   BE-259  the one-ticket read tells about the person who wrote
//   BE-260  `GET /support/stats` tells how fast the appeals were answered
// The other parts of both tasks exist already and live in api/support.ts.
//
// Until the API ships only a demo build answers (VITE_FINANCE_DEMO=true at
// build time) from a lazy module that a normal build does not contain.
// =============================================================================

import type { UserRole } from '@/api/types'

/** The person who wrote, for the side panel of a ticket. */
export interface SupportUserContext {
  /** null -- the account is not found. */
  role: UserRole | null
  /** Practices they attended. */
  practices_count: number
  /** Their next booked practice; null -- none. */
  next_practice_at: string | null
  /** What they paid in total, minor units. */
  paid_cents: number
  /** ISO 4217 code of the amount. */
  currency: string
  /** Their appeals, spam not counted. */
  tickets_count: number
}

/** How fast the appeals of a period were answered. */
export interface SupportResponseFigures {
  /** Median time to the first answer; null -- nothing was answered. */
  first_response_median_minutes: number | null
  /** Share of the appeals resolved within a day, 0..1; null -- nothing to share. */
  resolved_within_day_share: number | null
}

/** A normal build has no source of these figures. */
function noSource(): never {
  throw new Error('support extras: this build has no data source')
}

/** What the console shows about the person who wrote a ticket. */
export async function getSupportUserContext(userId: string): Promise<SupportUserContext> {
  // The literal guards each import: a normal build drops the demo chunk.
  if (__FINANCE_DEMO__) {
    const { demoUserContext } = await import('@/components/console/requests/supportDemo')
    return demoUserContext(userId)
  }
  return noSource()
}

/**
 * How fast the appeals created in the window were answered.
 *
 * @param createdFrom - inclusive, ISO with an offset
 * @param createdTo - exclusive, ISO with an offset
 */
export async function getSupportResponseFigures(
  createdFrom: string,
  createdTo: string,
): Promise<SupportResponseFigures> {
  if (__FINANCE_DEMO__) {
    const { demoResponseFigures } = await import('@/components/console/requests/supportDemo')
    return demoResponseFigures(createdFrom, createdTo)
  }
  return noSource()
}
