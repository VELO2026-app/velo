// =============================================================================
// VELO Frontend -- the managing side of a personal practice's one-time link (FE-445, BE-368)
// =============================================================================
//
// A personal practice (practice_type `one_on_one`) without an addressee is
// offered by a one-time link. Whoever follows it sends a request, and the
// master answers it. Here: issue the link, read the requests, answer one. The
// routes of the person who follows the link are not this module's.
//
// Who may call what: the link and the list are the master's, the school
// curator's and an admin's; an answer is the master's alone. Anyone else gets
// 404.
// =============================================================================

import { api } from '@/api/client'
import { path } from '@/api/path'
import type {
  OneOnOneAcceptResponse,
  OneOnOneLinkResponse,
  OneOnOneRequestResponse,
} from '@/api/types'

/**
 * Issue a new one-time link of the practice. Every earlier link of it stops
 * working, and the server keeps only a hash: this answer is the one time the
 * url can be read.
 */
export function issueOneOnOneLink(practiceId: string): Promise<OneOnOneLinkResponse> {
  return api.post<OneOnOneLinkResponse>(path`/api/v1/practices/${practiceId}/one-on-one/link`)
}

/** The practice's requests, newest first. */
export function getOneOnOneRequests(practiceId: string): Promise<OneOnOneRequestResponse[]> {
  return api.get<OneOnOneRequestResponse[]>(
    path`/api/v1/practices/${practiceId}/one-on-one/requests`,
  )
}

/**
 * Approve a request: the person becomes the addressee and the master's
 * student. `awaiting_payment` in the answer means no booking was made yet and
 * the person books it themselves.
 */
export function acceptOneOnOneRequest(requestId: string): Promise<OneOnOneAcceptResponse> {
  return api.post<OneOnOneAcceptResponse>(path`/api/v1/one-on-one/requests/${requestId}/accept`)
}

/** Decline a request: the person loses the practice and any money held is given back. */
export function declineOneOnOneRequest(requestId: string): Promise<OneOnOneRequestResponse> {
  return api.post<OneOnOneRequestResponse>(path`/api/v1/one-on-one/requests/${requestId}/decline`)
}
