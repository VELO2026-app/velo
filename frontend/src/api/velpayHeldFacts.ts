// =============================================================================
// VELO Frontend -- the payment facts velo keeps back: the data layer (FE-392)
// =============================================================================
//
// PROPOSED CONTRACT, NOT AN EXISTING API. The table of held facts exists
// (backend/app/modules/velpay/models.py, `velpay_held_facts`, BE-311), the
// endpoint over it does not: the types below are the frontend's proposal and
// are not part of generated.ts. When the backend ships it, the generated types
// replace these and the function here becomes an HTTP request; the screen does
// not change.
//
//   GET /admin/velpay/held-facts?reason=&limit=&offset=
//     -> { items: HeldFact[], total, limit, offset }, newest first; `reason`
//        names one HeldFactReason, none -- every reason.
//
// The server reads the fact and joins what the screen shows, so the screen
// never opens a third party's JSON to find an amount: the invoice by `key`,
// the person by the invoice's user, the fact's own amount, time and payment
// number. The fact whole stays in `fact`, for a defect the fields above do not
// explain.
//
// The fact is a third party's, so the server cleans what it hands over:
// `currency` is three capital letters (`[A-Z]{3}`) or null, never any other
// string. The screen does not trust it, though: an amount or a time it cannot
// write shows as a dash.
//
// Until then only a demo build answers (VITE_FINANCE_DEMO=true at build time):
// invented facts from a lazy module that a normal build does not contain.
// =============================================================================

/**
 * Why a fact was held (`HeldReason` of the backend; the order is the admin's
 * priority: money to give back first, defects of the service last).
 */
export const HELD_FACT_REASONS = [
  'overpaid',
  'key_already_paid',
  'unknown_key',
  'amount_mismatch',
  'currency_mismatch',
  'currency_not_instance',
  'bad_field',
  'bad_profile',
] as const

/** One reason a fact is held. */
export type HeldFactReason = (typeof HELD_FACT_REASONS)[number]

/** Where the feed has taken an invoice (`InvoiceStatus` of the backend). */
export type HeldInvoiceStatus = 'issued' | 'paid' | 'expired' | 'refused'

/** The invoice a held fact names by its `key`. */
export interface HeldFactInvoice {
  id: string
  status: HeldInvoiceStatus
  /** The invoice's amount, minor units of `currency`. */
  amount_cents: number
  /** ISO 4217 code of the amount. */
  currency: string
  /** When the invoice was issued, ISO 8601. */
  issued_at: string
}

/** The person whose wallet the invoice tops up. */
export interface HeldFactPerson {
  id: string
  /** The name, ready to show. */
  name: string
}

/** One fact the app did not apply and keeps for a person to sort out. */
export interface HeldFact {
  /** The row's id: what the URL names. */
  id: string
  reason: HeldFactReason
  /** When the app put the fact aside, ISO 8601. */
  held_at: string
  /** The fact's own id, when it has a good one. */
  fact_id: string | null
  /** The fact's `type` as it came ("invoice.overpaid"), when it has one. */
  fact_type: string | null
  /** When the fact happened (`fact.at`), ISO 8601, when it says. */
  fact_at: string | null
  /** The invoice's `key`, when the fact has one. */
  key: string | null
  /**
   * The invoice's amount as the fact states it (`fact.data.amount`), minor
   * units; null -- none. It is not the sum taken from the person: the agent
   * takes a fee on top, and only the agent shows that sum.
   */
  amount_cents: number | null
  /**
   * The currency the fact carries (`fact.data.currency`): three capital
   * letters (`[A-Z]{3}`), else null.
   */
  currency: string | null
  /**
   * The payment's number (`fact.data.payment`), which at the agent is also the
   * order's number: what a refund is made against; null -- none. It is an id,
   * not an address; the screen links it only when it is an `https` one.
   */
  payment: string | null
  /** The invoice the key finds; null -- the app has none (or the fact has no key). */
  invoice: HeldFactInvoice | null
  /** The person of that invoice; null -- no invoice, so no person. */
  person: HeldFactPerson | null
  /** The fact whole, as it came. */
  fact: unknown
}

/** One page of held facts. */
export interface HeldFactsPage {
  items: HeldFact[]
  /** Facts of this reason filter in all. */
  total: number
  limit: number
  offset: number
}

/** A normal build has no source of held facts. */
function noSource(): never {
  throw new Error('velpay held facts: this build has no data source')
}

/**
 * One page of the held facts, newest first.
 *
 * @param reason - only facts held for this reason; empty -- every reason
 * @param limit - facts per page
 * @param offset - facts to skip
 */
export async function getHeldFacts(
  reason: HeldFactReason | '',
  limit: number,
  offset: number,
): Promise<HeldFactsPage> {
  // The literal guards the import: a normal build drops the demo chunk.
  if (__FINANCE_DEMO__) {
    const { demoHeldFacts } = await import('@/components/console/finance/financeHeldDemo')
    return demoHeldFacts(reason, limit, offset)
  }
  return noSource()
}
