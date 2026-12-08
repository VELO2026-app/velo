// =============================================================================
// VELO Frontend -- the master of a payout request (FE-271, BE-226)
// =============================================================================
//
// PROPOSED CONTRACT, NOT AN EXISTING API. `GET /admin/withdrawals` names a
// request's master by id only. The proposal is a `master_name` on each row; it
// is not part of generated.ts. When the backend ships it, the field is in the
// answer and this module goes.
//
// Until then only a demo build fills it (VITE_FINANCE_DEMO=true at build time),
// from the users list, in a lazy module that a normal build does not contain.
// =============================================================================

import type { AdminWithdrawalResponse, PaginatedAdminWithdrawalsResponse } from '@/api/admin'

/** A payout request with its master's name, where the build has it. */
export type MasterWithdrawal = AdminWithdrawalResponse & { master_name?: string | null }

/** One page of payout requests with their masters' names. */
export type MasterWithdrawalsPage = Omit<PaginatedAdminWithdrawalsResponse, 'items'> & {
  items: MasterWithdrawal[]
}

/**
 * A page of requests with the masters named; a normal build has no source of
 * the names and gives the page back as it came.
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
