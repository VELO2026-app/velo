// =============================================================================
// VELO Frontend -- the masters of the payout queue, joined (FE-271, BE-226)
// =============================================================================
//
// DEMO ONLY. Reached from api/adminWithdrawalNames.ts behind the
// __FINANCE_DEMO__ literal, so a normal build does not carry this file. The
// names are the real ones, looked up in the users list; a backend would answer
// them joined. Delete this file when the API ships.
// =============================================================================

import type { PaginatedAdminWithdrawalsResponse } from '@/api/admin'
import type { MasterWithdrawalsPage } from '@/api/adminWithdrawalNames'
import { demoUsers } from '@/components/console/demo/lookups'

/** The page with each request's master named; without the list, as it came. */
export async function demoMasterNames(
  page: PaginatedAdminWithdrawalsResponse,
): Promise<MasterWithdrawalsPage> {
  // The queue is not lost with the users list: it is shown without the names.
  const users = await demoUsers.find(page.items.map((item) => item.user_id)).catch(() => null)
  if (users === null) return page
  return {
    ...page,
    items: page.items.map((item) => ({
      ...item,
      master_name: users.get(item.user_id)?.name || null,
    })),
  }
}
