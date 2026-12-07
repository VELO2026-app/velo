// =============================================================================
// VELO Frontend -- price, format, client and reviews of a practice (FE-370)
// =============================================================================
//
// PROPOSED CONTRACT, NOT AN EXISTING API. `GET /admin/practices` and
// `/admin/practices/{id}` carry no price, no format (where the practice is
// held) and no client segment, and the admin has no endpoint of a practice's
// reviews (the one that exists is the master's own). The frontend's proposal,
// not part of generated.ts:
//   practice rows and the practice: `venue`, `segment`, `price_cents`,
//     `currency`, `finance_visible` (the server withholds the money otherwise);
//   GET /admin/practices/{id}/reviews?limit=&offset= -- the shape of the
//     master's `GET /practices/{id}/reviews`.
// The rows of the list carry the same facts (api/adminListSearch.ts). When the
// backend ships it, the functions here become HTTP requests and the screens
// stay as they are.
//
// Until then only a demo build answers (VITE_FINANCE_DEMO=true at build time):
// invented facts from a lazy module that a normal build does not contain.
// =============================================================================

import type { PaginatedReviewsResponse } from '@/api/types'

/** Where a practice is held: online or in a room. */
export type PracticeVenue = 'online' | 'offline'

/** The facts of a practice the admin API does not carry yet. */
export interface PracticeExtras {
  venue: PracticeVenue
  /** A company's session, or one open to private clients. */
  segment: 'b2b' | 'b2c'
  /** The price of a place; 0 -- free. */
  price_cents: number
  currency: string
  /** Whether the money of this practice may be shown. */
  finance_visible: boolean
}

const NO_SOURCE = 'practice extras: this build has no data source'

/**
 * The price, format and client of one practice.
 *
 * @param practiceId - the practice
 * @returns the facts; a normal build has no source and rejects (its screens
 *   never ask)
 */
export async function getPracticeExtras(practiceId: string): Promise<PracticeExtras> {
  // The literal guards the import: a normal build drops the demo chunk.
  if (__FINANCE_DEMO__) {
    const { demoPracticeExtras } = await import('@/components/console/content/practiceExtrasDemo')
    return demoPracticeExtras(practiceId)
  }
  throw new Error(NO_SOURCE)
}

/**
 * One page of the reviews of a finished practice, newest first.
 *
 * @param practiceId - the practice
 * @param limit - the page size
 * @param offset - how many reviews to skip
 */
export async function getAdminPracticeReviews(
  practiceId: string,
  limit: number,
  offset: number,
): Promise<PaginatedReviewsResponse> {
  if (__FINANCE_DEMO__) {
    const { demoPracticeReviews } = await import('@/components/console/content/practiceExtrasDemo')
    return demoPracticeReviews(practiceId, limit, offset)
  }
  throw new Error(NO_SOURCE)
}
