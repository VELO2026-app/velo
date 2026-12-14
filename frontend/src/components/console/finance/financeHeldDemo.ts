// =============================================================================
// VELO Frontend -- invented held payment facts of the finance demo (FE-392)
// =============================================================================
//
// DEMO ONLY. Reached from api/velpayHeldFacts.ts behind the __FINANCE_DEMO__
// literal, so a normal build does not carry this file. It stands in for the
// backend (velpay/held.py): it joins the invoice and the person to each fact,
// reads the amount, the time and the payment number out of the fact, says which
// facts take the mark "refund made" by the backend's rule, filters and pages,
// and keeps a mark set on the screen until the page is left. The facts, people,
// keys and payment numbers are invented, and the times count back from now.
// =============================================================================

import { ApiResponseError } from '@/api/client'
import type { HeldFactsFilter } from '@/api/velpayHeldFacts'
import type {
  AdminHeldFact,
  AdminHeldFactPerson,
  AdminHeldFactsPage,
  HeldReason,
  InvoiceStatus,
} from '@/api/types'
import { INSTANCE } from '@/platform/instance'

/** Starts every id this demo invents; the build matrix looks for it. */
const DEMO_HELD = 'demo-velpay:'

const PEOPLE = [
  'Pavlo Volkov',
  'Iryna Zhukova',
  'Liliia Karpova',
  'Oleh Martynov',
  'Anna Sydorova',
  'Taras Bondar',
  'Marta Koval',
  'Denys Hryshko',
  'Olena Rudenko',
  'Yurii Savchenko',
  'Kateryna Moroz',
]

/** The facts newest first: the reason of each, and what the fact and its invoice say. */
const SEQUENCE: readonly HeldReason[] = [
  'overpaid',
  'overpaid',
  'key_already_paid',
  'amount_mismatch',
  'overpaid',
  'unknown_key',
  'overpaid',
  'bad_field',
  'overpaid',
  'currency_mismatch',
  'key_already_paid',
  'overpaid',
  'currency_not_instance',
  'overpaid',
  'amount_mismatch',
  'bad_profile',
  'overpaid',
  'unknown_key',
  'key_already_paid',
  'amount_mismatch',
  'overpaid',
  'currency_mismatch',
  'bad_field',
  'key_already_paid',
  'unknown_key',
  'currency_not_instance',
]

const AMOUNTS = [500_00, 1_200_00, 300_00, 2_000_00, 750_00, 1_000_00]
const HOUR_MS = 3_600_000

/** The older facts somebody has already refunded and marked (their numbers, 1-based). */
const MARKED_BEFORE: readonly number[] = [12, 17, 21]
/** Who marked them. */
const MARKER: AdminHeldFactPerson = { id: `${DEMO_HELD}admin-1`, name: 'Olha Bilyk' }

/** A mark set or taken back on the screen; a taken back one is null. */
const marks = new Map<string, { at: string; by: AdminHeldFactPerson } | null>()

/**
 * Whether a fact takes the mark, by the backend's rule (velpay/held.py): money
 * left the card and was not credited.
 */
function isRefundable(reason: HeldReason, type: string): boolean {
  switch (reason) {
    case 'overpaid':
    case 'key_already_paid':
    case 'amount_mismatch':
    case 'currency_mismatch':
    case 'currency_not_instance':
      return true
    case 'unknown_key':
      return type === 'invoice.paid' || type === 'invoice.overpaid'
    case 'bad_field':
    case 'bad_profile':
      return false
  }
}

/** The type a fact of this reason arrived as. */
function typeOf(reason: HeldReason): string {
  if (reason === 'overpaid') return 'invoice.overpaid'
  if (reason === 'bad_profile') return 'profile.changed'
  return 'invoice.paid'
}

/** The state of the invoice a fact of this reason names. */
function statusOf(reason: HeldReason): InvoiceStatus {
  return reason === 'overpaid' || reason === 'key_already_paid' ? 'paid' : 'issued'
}

function heldFact(reason: HeldReason, index: number, now: number): AdminHeldFact {
  const n = index + 1
  const heldAt = now - (index * 9 + 2) * HOUR_MS - index * 61_000
  const factAt = new Date(heldAt - 14_000).toISOString()
  const invoiceAmount = AMOUNTS[index % AMOUNTS.length] ?? 500_00
  const currency = INSTANCE.currency.toUpperCase()
  // A currency that is not the instance's, whatever the instance's is.
  const other = currency === 'EUR' ? 'USD' : 'EUR'

  const hasKey = reason !== 'bad_profile' && !(reason === 'bad_field' && index % 2 === 0)
  const key = hasKey ? `topup-${4000 + n}` : null
  const hasInvoice = hasKey && reason !== 'unknown_key'
  // A fact with a good id is claimed by it; a broken one has none.
  const factId =
    reason === 'bad_field' ? null : `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

  // What the fact carries differs from the invoice where the reason says so.
  // A profile has no amount, and a defective field is not read as one.
  const carriesAmount = reason !== 'bad_profile' && reason !== 'bad_field'
  const factAmount = reason === 'amount_mismatch' ? invoiceAmount - 50_00 : invoiceAmount
  const factCurrency = reason === 'currency_mismatch' ? other : currency
  // A number, as velpay gives it: not an address.
  const payment = reason === 'overpaid' ? `pay-${9000 + n}` : null

  const type = typeOf(reason)
  const fact: Record<string, unknown> = {
    ...(factId ? { id: factId } : {}),
    seq: 7000 + n,
    type,
    at: factAt,
    data:
      reason === 'bad_profile'
        ? { currency: 'UAH', min: 'none', channels: [] }
        : {
            ...(key ? { key } : {}),
            // A defective field is the fault: the amount came as text.
            amount: reason === 'bad_field' ? String(factAmount / 100) : factAmount,
            currency: factCurrency,
            ...(payment ? { payment } : {}),
          },
  }

  const id = `${DEMO_HELD}held-${n}`
  const mark = marks.has(id)
    ? (marks.get(id) ?? null)
    : MARKED_BEFORE.includes(n)
      ? { at: new Date(heldAt + HOUR_MS).toISOString(), by: MARKER }
      : null

  return {
    id,
    reason,
    held_at: new Date(heldAt).toISOString(),
    fact_id: factId,
    fact_type: type,
    fact_at: factAt,
    key,
    amount_cents: carriesAmount ? factAmount : null,
    currency: carriesAmount ? factCurrency : null,
    payment,
    invoice: hasInvoice
      ? {
          id: `${DEMO_HELD}invoice-${n}`,
          status: statusOf(reason),
          amount_cents: invoiceAmount,
          currency: reason === 'currency_not_instance' ? other : currency,
          issued_at: new Date(heldAt - 26 * HOUR_MS).toISOString(),
        }
      : null,
    person: hasInvoice
      ? { id: `${DEMO_HELD}person-${n}`, name: PEOPLE[index % PEOPLE.length] ?? PEOPLE[0] ?? '' }
      : null,
    fact,
    refundable: isRefundable(reason, type),
    refunded_at: mark?.at ?? null,
    refunded_by: mark?.by ?? null,
  }
}

/** Every invented held fact, newest first. */
function every(): AdminHeldFact[] {
  const now = Date.now()
  return SEQUENCE.map((reason, index) => heldFact(reason, index, now))
}

/**
 * One page of the invented held facts.
 *
 * @param filter - the reason and whether to show only what is left to refund
 * @param limit - facts per page
 * @param offset - facts to skip
 */
export function demoHeldFacts(
  { reason, leftToRefund }: HeldFactsFilter,
  limit: number,
  offset: number,
): AdminHeldFactsPage {
  const matching = every().filter(
    (fact) =>
      (reason === '' || fact.reason === reason) &&
      (!leftToRefund || (fact.refundable && fact.refunded_at === null)),
  )
  return { items: matching.slice(offset, offset + limit), total: matching.length, limit, offset }
}

/**
 * Set or take back the mark "refund made", for as long as the page lives; the
 * refusals are the API's.
 */
export function demoSetHeldRefunded(id: string, refunded: boolean): AdminHeldFact {
  const found = every().find((fact) => fact.id === id)
  if (!found) throw new ApiResponseError(404, 'Held fact not found', 'held_fact_not_found')
  if (!found.refundable)
    throw new ApiResponseError(409, 'No mark for this fact', 'held_fact_not_refundable')
  if (refunded && found.refunded_at === null)
    marks.set(id, { at: new Date().toISOString(), by: MARKER })
  if (!refunded) marks.set(id, null)
  return every().find((fact) => fact.id === id) ?? found
}
