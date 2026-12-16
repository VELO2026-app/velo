// =============================================================================
// VELO Frontend -- Waitlist API (Links, 3 October)
// =============================================================================
//
// The spot-freed notification (kind waitlist.spot_available) carries
// confirm_waitlist with waitlist_id. Until now nothing on the front could
// confirm it; WaitlistConfirmView does, through these two calls.
// =============================================================================

import { api } from '@/api/client'
import { buildQuery } from '@/api/utils'
import type { PaginatedWaitlistResponse, WaitlistConfirmResponse } from '@/api/types'
import { path } from '@/api/path'

/** GET /waitlist/me -- my entries with their practice (newest first). */
export function getMyWaitlist(
  query: { limit?: number; offset?: number } = {},
): Promise<PaginatedWaitlistResponse> {
  const qs = buildQuery({ limit: query.limit, offset: query.offset })
  return api.get<PaginatedWaitlistResponse>(`/api/v1/waitlist/me${qs}`)
}

/** `POST /waitlist/{id}/confirm` -- 201 + booking on success. A paid
 *  practice is charged here, as a booking is.
 *
 *  @throws ApiResponseError -- 400 `insufficient_balance` when the wallet
 *    pays and holds less than the price (the hold stays); any other 400
 *    does not say WHICH -- re-read the entry: the hold expired
 *    (`entry -> expired`), the spot was taken meanwhile
 *    (`entry -> waiting again`), the practice is no longer open, or the
 *    entry is not a notified one; 404 for an entry that is not mine. */
export function confirmWaitlist(id: string): Promise<WaitlistConfirmResponse> {
  return api.post<WaitlistConfirmResponse>(path`/api/v1/waitlist/${id}/confirm`)
}
