// =============================================================================
// VELO Frontend -- price, client and reviews of a practice (FE-370)
// =============================================================================
//
// PROPOSED CONTRACT, NOT AN EXISTING API. `GET /admin/practices` and
// `/admin/practices/{id}` carry no price and no client segment, and the admin
// has no endpoint of a practice's reviews (the one that exists is the
// master's own). The frontend's proposal, not part of generated.ts:
//   practice rows and the practice: `segment`, `price_cents`, `currency`;
//   GET /admin/practices/{id}/reviews?limit=&offset= -- the shape of the
//     master's `GET /practices/{id}/reviews`.
// The rows of the list carry the same facts (api/adminListSearch.ts). When the
// backend ships it, the functions here become HTTP requests and the screens
// stay as they are.
//
// `segment` is a proposal for the list alone. The backend keeps the segment on
// a booking's outcome, not on a practice (BE-339): the practice card shows it
// per participant and does not read this one.
//
// Until then only a demo build answers (VITE_FINANCE_DEMO=true at build time):
// invented facts from a lazy module that a normal build does not contain.
// =============================================================================

import type { PaginatedReviewsResponse } from '@/api/types'

/** The facts of a practice the admin API does not carry yet. */
export interface PracticeExtras {
  /** A company's session, or one open to private clients. */
  segment: 'b2b' | 'b2c'
  /** The price of a place; 0 -- free. */
  price_cents: number
  currency: string
}

const NO_SOURCE = 'practice extras: this build has no data source'

/**
 * The price and client of one practice.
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
