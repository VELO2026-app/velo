// =============================================================================
// VELO Frontend -- packages of sessions, the client's calls (FE-437, BE-307)
// =============================================================================
//
// A client buys N sessions of one master in advance, from the wallet, from the
// page of a paid practice; a later booking of that master at the same price
// takes a session out of the package instead of the wallet.
//
//   POST /api/v1/packages                           buy (Idempotency-Key)
//   GET  /api/v1/packages/mine                      the client's packages
//
// The admin's calls are in ./adminPackages.ts: the two zones load apart, and
// one module for both would be a chunk of its own for each of them.
//
// Every route answers 404 while the instance's `payments` option is off, so no
// screen calls them then. The counts of a package are the server's own
// (sessions_available / _booked / _left); nothing is added up here.
// =============================================================================

import { api } from '@/api/client'
import { postIdempotent } from '@/api/idempotent'
import type { PackagePurchaseRequest, PackageResponse } from '@/api/types'

/** The client's packages, active and refunded, the newest first. */
export function getMyPackages(): Promise<PackageResponse[]> {
  return api.get<PackageResponse[]>('/api/v1/packages/mine')
}

/**
 * Buy a package of sessions from the page of a paid practice.
 *
 * @param practiceId - the practice the package is bought from; its price is
 *   the price of one session of the package
 * @param sessions - how many sessions, 1 or more; the greatest number is the
 *   instance's setting, told only by the refusal
 * @param idempotencyKey - one key per purchase: a retry after a lost answer
 *   passes it again and gets the first package instead of a second one
 * @throws ApiResponseError 400 `package_sessions_over_limit` (`extra.max_sessions`
 *   in the body), `insufficient_balance`, `practice_free`,
 *   `practice_not_available`, `own_practice`; 409 `company_pays`,
 *   `master_not_verified`, `idempotency_conflict`; 404
 */
export function buyPackage(
  practiceId: string,
  sessions: number,
  idempotencyKey: string,
): Promise<PackageResponse> {
  const body: PackagePurchaseRequest = { practice_id: practiceId, sessions }
  return postIdempotent<PackageResponse>('/api/v1/packages', body, idempotencyKey)
}
