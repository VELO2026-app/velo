// =============================================================================
// VELO Frontend -- the one-time link of a one-on-one session (FE-446, BE-368)
// =============================================================================
//
// The invited person's side: open the link, ask to be booked, read what became
// of the request. The master's side (issue a link, accept, decline) is not here.
// =============================================================================

import { api, ApiResponseError } from './client'
import { path } from './path'
import type { OneOnOneOpenResponse, OneOnOneRequestResponse } from './types'

/**
 * `POST /api/v1/one-on-one/open` -- open a one-time link. The first signed-in
 * person who opens it spends it; the same person opening it again gets the same
 * answer. A refused link stays unspent.
 *
 * @throws ApiResponseError -- 404 `link_not_found`; 409 `link_used`, `own_link`,
 *   `practice_not_open`; 403 `blocked`.
 */
export function openOneOnOneLink(token: string): Promise<OneOnOneOpenResponse> {
  return api.post<OneOnOneOpenResponse>('/api/v1/one-on-one/open', { token })
}

/**
 * `GET /api/v1/practices/{id}/one-on-one/request` -- the signed-in person's own
 * request on the practice, or null when they have made none (the endpoint's
 * 404). It still answers once the practice itself is closed to them (the
 * request was declined, expired, or the practice was cancelled).
 */
export async function getMyOneOnOneRequest(
  practiceId: string,
): Promise<OneOnOneRequestResponse | null> {
  try {
    return await api.get<OneOnOneRequestResponse>(
      path`/api/v1/practices/${practiceId}/one-on-one/request`,
    )
  } catch (e) {
    if (e instanceof ApiResponseError && e.status === 404) return null
    throw e
  }
}

/**
 * `POST /api/v1/practices/{id}/one-on-one/request` -- the link's holder asks the
 * master to book them. A wallet that pays is held for the price until the
 * decision; a repeat while the request is open answers with the same request.
 *
 * @throws ApiResponseError -- 400 `insufficient_balance`; 409 `practice_not_open`,
 *   `request_open`; 404 when the link no longer leads to this practice.
 */
export function createOneOnOneRequest(practiceId: string): Promise<OneOnOneRequestResponse> {
  return api.post<OneOnOneRequestResponse>(path`/api/v1/practices/${practiceId}/one-on-one/request`)
}
