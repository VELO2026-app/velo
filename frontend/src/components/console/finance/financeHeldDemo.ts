// =============================================================================
// VELO Frontend -- invented held payment facts of the finance demo (FE-392)
// =============================================================================
//
// DEMO ONLY. Reached from api/velpayHeldFacts.ts behind the __FINANCE_DEMO__
// literal, so a normal build does not carry this file. It stands in for the
// backend: it joins the invoice and the person to each fact, reads the amount,
// the time and the payment number out of the fact, and filters and pages. The
// facts, people, keys and payment numbers are invented, and the times count back
// from now. Delete this file when the API ships.
// =============================================================================

import { INSTANCE } from '@/platform/instance'
import type {
  HeldFact,
  HeldFactReason,
  HeldFactsPage,
  HeldInvoiceStatus,
} from '@/api/velpayHeldFacts'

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
const SEQUENCE: readonly HeldFactReason[] = [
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

/** The type a fact of this reason arrived as. */
function typeOf(reason: HeldFactReason): string {
  if (reason === 'overpaid') return 'invoice.overpaid'
  if (reason === 'bad_profile') return 'profile.changed'
  return 'invoice.paid'
}

/** The state of the invoice a fact of this reason names. */
function statusOf(reason: HeldFactReason): HeldInvoiceStatus {
  return reason === 'overpaid' || reason === 'key_already_paid' ? 'paid' : 'issued'
}

function heldFact(reason: HeldFactReason, index: number, now: number): HeldFact {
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

  return {
    id: `${DEMO_HELD}held-${n}`,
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
  }
}

/** Every invented held fact, newest first. */
function every(): HeldFact[] {
  const now = Date.now()
  return SEQUENCE.map((reason, index) => heldFact(reason, index, now))
}

/**
 * One page of the invented held facts.
 *
 * @param reason - only this reason; empty -- every reason
 * @param limit - facts per page
 * @param offset - facts to skip
 */
export function demoHeldFacts(
  reason: HeldFactReason | '',
  limit: number,
  offset: number,
): HeldFactsPage {
  const matching = every().filter((fact) => reason === '' || fact.reason === reason)
  return { items: matching.slice(offset, offset + limit), total: matching.length, limit, offset }
}
