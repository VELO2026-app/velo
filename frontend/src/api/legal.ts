// =============================================================================
// VELO Frontend -- the consents to the legal documents API (FE-195, BE-225)
// =============================================================================
//
// GET  /api/v1/users/me/legal-consents -- what the person has accepted
// POST /api/v1/users/me/legal-consents -- accept documents by id and version
//
// For anyone signed in, before the end of the onboarding too. A record is for
// good: there is no way to take it back, so a POST goes only on a press of the
// person. A version accepted before keeps its first moment and language.
//
// The documents themselves are the brand's files: platform/legal.ts.
// =============================================================================

import { api } from '@/api/client'
import type { AcceptedDocument, LegalConsentsRequest, LegalConsentsResponse } from '@/api/types'

export type { AcceptedDocument, LegalConsentsRequest, LegalConsentsResponse }

/** Everything the person has accepted, the latest first. */
export function getLegalConsents(): Promise<LegalConsentsResponse> {
  return api.get<LegalConsentsResponse>('/api/v1/users/me/legal-consents')
}

/**
 * Accept documents in the versions shown; everything the person has accepted comes back.
 *
 * @param options - `timeoutMs`: how long to wait, for a caller that goes on without the answer.
 */
export function acceptLegalDocuments(
  body: LegalConsentsRequest,
  options: { timeoutMs?: number } = {},
): Promise<LegalConsentsResponse> {
  return api.request<LegalConsentsResponse>('POST', '/api/v1/users/me/legal-consents', {
    ...options,
    body,
  })
}
