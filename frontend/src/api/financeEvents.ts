// =============================================================================
// VELO Frontend -- the terms of an event for a company: the data layer (FE-388)
// =============================================================================
//
// A webinar, a group therapy or a training a company orders is billed as a
// whole: one agreed price for the company and one agreed rate for the
// psychologist, whoever and however many come (BE-323).
//
//   GET /api/v1/admin/finance/events/{practice_id}   the terms and the company
//   PUT /api/v1/admin/finance/events/{practice_id}   write them
//
// `company_id: null` in the answer: the practice is not an event for a company
// now, and no write is taken. A write names only what it changes: a field left
// out is kept, null clears it, 0 is a value. Money is integer minor units plus
// the currency; a screen formats it and never computes it.
//
// Every build runs on the API, a demo build too: the practices are real there.
// =============================================================================

import { api } from '@/api/client'
import { path } from '@/api/path'
import type { EventTermsRequest, EventTermsResponse } from '@/api/types'

/**
 * The terms of one practice and its company now.
 *
 * @throws ApiResponseError 404 `practice_not_found`
 */
export function getEventTerms(practiceId: string): Promise<EventTermsResponse> {
  return api.get<EventTermsResponse>(path`/api/v1/admin/finance/events/${practiceId}`)
}

/**
 * Write the price and/or the rate of an event for a company.
 *
 * @returns the terms as they now stand
 * @throws ApiResponseError 409 `not_a_company_event`; 409 `price_period_closed`
 *   for a new price of an event inside an issued half of its company; 422 of the
 *   body
 */
export function setEventTerms(
  practiceId: string,
  body: EventTermsRequest,
): Promise<EventTermsResponse> {
  return api.put<EventTermsResponse>(path`/api/v1/admin/finance/events/${practiceId}`, body)
}
