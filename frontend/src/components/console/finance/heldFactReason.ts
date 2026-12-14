// =============================================================================
// VELO Frontend -- how the held payment facts read: tone, next step, link (FE-392)
// =============================================================================
//
// What the admin does about a fact depends on why it was held. The table is the
// card's: a second payment is given back by hand at the agent, a double one is
// checked there, a malformed fact or profile is a defect of the payment service,
// any other mismatch may be a defect of either side, and both go to the payment
// service's support. A currency that is not the instance's only says the money
// was not credited. Whatever the step, money the server marks as refundable is
// also said to go back (owner, 14.12). Nothing here touches an amount.
// =============================================================================

import type { HeldReason } from '@/api/types'
import type { ConsoleTone } from '@/utils/console/tone'

/** What the admin does about a held fact: i18n:console.finance.held.actions.<kind>. */
export type HeldAction = 'refund' | 'check_agent' | 'report' | 'service_defect'

/** The colour of a reason's badge: a refund owed shouts, the others ask to be looked at. */
export const HELD_REASON_TONES: Record<HeldReason, ConsoleTone> = {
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
export const HELD_REASON_ACTIONS: Record<HeldReason, HeldAction | null> = {
  overpaid: 'refund',
  key_already_paid: 'check_agent',
  unknown_key: 'report',
  amount_mismatch: 'report',
  currency_mismatch: 'report',
  currency_not_instance: null,
  bad_field: 'service_defect',
  bad_profile: 'service_defect',
}

/** How the money goes back: i18n:console.finance.held.refundStep.<kind>. */
export type HeldRefundStep = 'return' | 'if_twice'

/**
 * The sentence about the money, shown only where the server says the fact takes
 * the mark; null -- the reason's own step says it already. A second report of a
 * paid invoice may be no second charge, so it is given back only if it was one.
 */
export const HELD_REASON_REFUNDS: Record<HeldReason, HeldRefundStep | null> = {
  overpaid: null,
  key_already_paid: 'if_twice',
  unknown_key: 'return',
  amount_mismatch: 'return',
  currency_mismatch: 'return',
  currency_not_instance: 'return',
  bad_field: 'return',
  bad_profile: 'return',
}

/**
 * The payment number of a fact as an address to open, when it is one: an
 * `https` address only. The number comes from a third party's fact, so
 * anything else (a script, a plain id, which it usually is) is shown as text,
 * never as a link.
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
