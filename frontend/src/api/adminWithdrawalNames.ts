// =============================================================================
// VELO Frontend -- the master of a payout request (FE-271, BE-226)
// =============================================================================
//
// `GET /admin/withdrawals` answers `master_name` on each row (BE-226) and a
// normal build shows it as it came. A demo build (VITE_FINANCE_DEMO=true at
// build time) still fills it from the users list, in a lazy module that a
// normal build does not contain.
// =============================================================================

import type { AdminWithdrawalResponse, PaginatedAdminWithdrawalsResponse } from '@/api/admin'

/** A payout request with its master's name, where the build has it. */
export type MasterWithdrawal = Omit<AdminWithdrawalResponse, 'master_name'> & {
  master_name?: string | null
}

/** One page of payout requests with their masters' names. */
export type MasterWithdrawalsPage = Omit<PaginatedAdminWithdrawalsResponse, 'items'> & {
  items: MasterWithdrawal[]
}

/**
 * A page of requests with the masters named; a normal build gives the page
 * back as it came: the API names them.
 *
 * @param page - the page as the API answered it
 */
export async function withMasterNames(
  page: PaginatedAdminWithdrawalsResponse,
): Promise<MasterWithdrawalsPage> {
  // The literal guards the import: a normal build drops the demo chunk.
  if (__FINANCE_DEMO__) {
    const { demoMasterNames } = await import('@/components/console/demo/withdrawalNamesDemo')
    return demoMasterNames(page)
  }
  return page
}
