// =============================================================================
// VELO Frontend -- price and reviews of a practice (FE-370)
// =============================================================================
//
// PROPOSED CONTRACT, NOT AN EXISTING API. The rows of `GET /admin/practices`
// carry the price since BE-254 and the list shows it; `/admin/practices/{id}`
// carries none, and the admin has no endpoint of a practice's reviews (the one
// that exists is the master's own). The frontend's proposal, not part of
// generated.ts:
//   the practice: `price_cents`, `currency`, as in the rows of the list;
//   GET /admin/practices/{id}/reviews?limit=&offset= -- the shape of the
//     master's `GET /practices/{id}/reviews`.
// When the backend ships it, the functions here become HTTP requests and the
// screens stay as they are.
//
// A practice has no client segment here: the backend keeps `segment` on a
// booking's outcome (BE-339), and the practice card shows it per participant.
//
// Until then only a demo build answers (VITE_FINANCE_DEMO=true at build time):
// invented facts from a lazy module that a normal build does not contain.
// =============================================================================

import type { PaginatedReviewsResponse } from '@/api/types'

/** The facts of a practice the admin API does not carry yet. */
export interface PracticeExtras {
  /** The price of a place; 0 -- free. */
  price_cents: number
  currency: string
}

const NO_SOURCE = 'practice extras: this build has no data source'

/**
 * The price of one practice.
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
