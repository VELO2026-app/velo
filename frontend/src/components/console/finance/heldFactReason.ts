// =============================================================================
// VELO Frontend -- how the held payment facts read: tone, next step, link (FE-392)
// =============================================================================
//
// What the admin does about a fact depends on why it was held. The table is the
// card's: a second payment is given back by hand at the agent, a double one is
// checked there, a defect of either side goes to the payment service's support,
// and a currency that is not the instance's only says the money was not
// credited. Nothing here touches an amount.
// =============================================================================

import type { HeldFactReason } from '@/api/velpayHeldFacts'
import type { ConsoleTone } from '@/utils/console/tone'

/** What the admin does about a held fact: i18n:console.finance.held.actions.<kind>. */
export type HeldAction = 'refund' | 'check_agent' | 'report'

/** The colour of a reason's badge: a refund owed shouts, the others ask to be looked at. */
export const HELD_REASON_TONES: Record<HeldFactReason, ConsoleTone> = {
  overpaid: 'error',
  key_already_paid: 'warning',
  unknown_key: 'warning',
  amount_mismatch: 'warning',
  currency_mismatch: 'warning',
  currency_not_instance: 'warning',
  bad_field: 'warning',
  bad_profile: 'muted',
}

/** The step the admin takes for a reason; null -- the card names none. */
export const HELD_REASON_ACTIONS: Record<HeldFactReason, HeldAction | null> = {
  overpaid: 'refund',
  key_already_paid: 'check_agent',
  unknown_key: 'report',
  amount_mismatch: 'report',
  currency_mismatch: 'report',
  currency_not_instance: null,
  bad_field: 'report',
  bad_profile: 'report',
}

/**
 * The order link of a fact as an address to open: an `https` one only. The link
 * comes from a third party's fact, so anything else (a script, a plain id)
 * is shown as text, never as a link.
 *
 * @param payment - `fact.data.payment`, as the API gives it
 * @returns the address, or null when it is not an `https` one
 */
export function orderLink(payment: string | null): string | null {
  if (payment === null) return null
  try {
    return new URL(payment).protocol === 'https:' ? payment : null
  } catch {
    return null
  }
}
