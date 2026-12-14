// =============================================================================
// VELO Frontend -- the payment facts velo keeps back: the data layer (FE-392, FE-439)
// =============================================================================
//
// The admin's list of the facts of the payment service that the app did not
// apply, and the mark "refund made" (BE-330, velpay/held.py):
//
//   GET /admin/velpay/held-facts?reason=&refunded=&refundable=&limit=&offset=
//     -> AdminHeldFactsPage, newest first
//   PUT /admin/velpay/held-facts/{id}   { refunded }
//     -> AdminHeldFact; 404 `held_fact_not_found`, 409
//        `held_fact_not_refundable`
//
// Both routes exist on an instance with the payments option only (404 without).
//
// The server reads the fact and joins what the screen shows, so the screen never
// opens a third party's JSON to find an amount. Whether a fact takes the mark is
// the server's `refundable`, never worked out here. The mark records that the
// admin gave the money back at the agent; it moves no money.
//
// The fact is a third party's: the screen does not trust its currency or time,
// and shows a dash for one it cannot write.
//
// A demo build (VITE_FINANCE_DEMO=true at build time) answers from invented
// facts instead, in a lazy module that a normal build does not contain; a mark
// set there lives as long as the page.
// =============================================================================

import { api } from '@/api/client'
import { path, raw } from '@/api/path'
import type {
  AdminHeldFact,
  AdminHeldFactsPage,
  HeldReason,
  SetHeldFactRefundedRequest,
} from '@/api/types'
import { buildQuery } from '@/api/utils'

const BASE = '/api/v1/admin/velpay/held-facts'

/**
 * Every reason, in the admin's priority order: money to give back first,
 * defects of the service last. Keyed by the backend's enum, so that a reason
 * added or removed there fails typecheck here.
 */
const REASON_ORDER: Record<HeldReason, true> = {
  overpaid: true,
  key_already_paid: true,
  unknown_key: true,
  amount_mismatch: true,
  currency_mismatch: true,
  currency_not_instance: true,
  bad_field: true,
  bad_profile: true,
}

/** Every reason a fact is held for, in the order of the screen's filter. */
export const HELD_FACT_REASONS = Object.keys(REASON_ORDER) as readonly HeldReason[]

/** Which facts of the list to read. */
export interface HeldFactsFilter {
  /** Only facts held for this reason; empty -- every reason. */
  reason: HeldReason | ''
  /** Only the money still to give back: facts that take the mark and have none. */
  leftToRefund: boolean
}

/**
 * One page of the held facts, newest first.
 *
 * @param filter - the reason and whether to show only what is left to refund
 * @param limit - facts per page, 1..100
 * @param offset - facts to skip
 */
export async function getHeldFacts(
  filter: HeldFactsFilter,
  limit: number,
  offset: number,
): Promise<AdminHeldFactsPage> {
  // The literal guards the import: a normal build drops the demo chunk.
  if (__FINANCE_DEMO__) {
    const { demoHeldFacts } = await import('@/components/console/finance/financeHeldDemo')
    return demoHeldFacts(filter, limit, offset)
  }
  const query = buildQuery({
    reason: filter.reason || undefined,
    // `refunded=false` alone also lists facts that carried no money.
    refundable: filter.leftToRefund ? true : undefined,
    refunded: filter.leftToRefund ? false : undefined,
    limit,
    offset,
  })
  return api.get<AdminHeldFactsPage>(path`${raw(BASE)}${raw(query)}`)
}

/**
 * Set the mark "refund made" on a held fact, or take it back.
 *
 * @returns the fact as it now stands, with who marked it and when
 * @throws ApiResponseError 404 `held_fact_not_found`; 409
 *   `held_fact_not_refundable` for a fact that carried no money
 */
export async function setHeldFactRefunded(id: string, refunded: boolean): Promise<AdminHeldFact> {
  if (__FINANCE_DEMO__) {
    const { demoSetHeldRefunded } = await import('@/components/console/finance/financeHeldDemo')
    return demoSetHeldRefunded(id, refunded)
  }
  const body: SetHeldFactRefundedRequest = { refunded }
  return api.put<AdminHeldFact>(path`${raw(BASE)}/${id}`, body)
}
