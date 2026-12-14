// =============================================================================
// VELO Frontend -- packages of sessions, the admin's calls (FE-437, BE-307)
// =============================================================================
//
//   GET  /api/v1/admin/packages?user_id=            a person's packages
//   POST /api/v1/admin/packages/{id}/refund-remainder
//                                                   the rest back to the wallet
//
// The routes answer 404 while the instance's `payments` option is off. The
// client's calls live apart: the two zones load apart.
// =============================================================================

import { api } from '@/api/client'
import { path, raw } from '@/api/path'
import type { PackageResponse } from '@/api/types'
import { buildQuery } from '@/api/utils'

/** A person's packages for the admin, active and refunded, the newest first. */
export function getUserPackages(userId: string): Promise<PackageResponse[]> {
  return api.get<PackageResponse[]>(
    path`/api/v1/admin/packages${raw(buildQuery({ user_id: userId }))}`,
  )
}

/**
 * Return what is left of a package to its buyer's wallet and close it (admin).
 * The sessions already booked stay with their bookings.
 *
 * @throws ApiResponseError 404 `package_not_found`; 409 `package_refunded`
 *   (closed already), `package_empty` (nothing left to return)
 */
export function refundPackageRemainder(packageId: string): Promise<PackageResponse> {
  return api.post<PackageResponse>(path`/api/v1/admin/packages/${packageId}/refund-remainder`)
}
