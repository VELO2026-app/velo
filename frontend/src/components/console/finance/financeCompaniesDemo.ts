// =============================================================================
// VELO Frontend -- invented prices, rates and requisites (FE-356, FE-357)
// =============================================================================
//
// DEMO ONLY. Reached from api/financePrices.ts and api/adminCompanies.ts behind
// the __FINANCE_DEMO__ literal, so a normal build does not carry this file. It
// stands in for the backend: it owns the price history of the invented finance
// screens (whose companies are the ones of the invoice demo) and the contact and
// contract of a company, which no endpoint keeps. Names, prices and the
// commission are invented. A change lives in memory until the page reloads and
// does not recount the invented invoices and reports.
// Delete this file when the API ships.
// =============================================================================

import { INSTANCE } from '@/platform/instance'
import { DateTime } from 'luxon'
import { ApiResponseError } from '@/api/client'
import type { SchoolPatch, SchoolRequisites } from '@/api/adminCompanies'
import type { PriceTarget } from '@/api/financePrices'
import type {
  FinancePricesResponse,
  PriceChangeRequest,
  PricePeriodResponse,
  PricedResponse,
} from '@/api/types'
import { DEMO_MASTER_RATES } from '@/components/console/finance/financeAccrualsDemo'
import { DEMO_COMPANIES, demoInvoices } from '@/components/console/finance/financeInvoicesDemo'

const AUTHOR = 'Olena Kovalchuk'

const isoDay = (date: DateTime): string => date.toFormat('yyyy-MM-dd')
const today = (): string => isoDay(DateTime.utc())
const refuse = (status: number, code: string): never => {
  throw new ApiResponseError(status, `companies demo: ${code}`, code)
}

// -- prices and rates ---------------------------------------------------------

/** A target's key to its periods, the latest first. */
const ledger = new Map<string, PricePeriodResponse[]>()

const keyOf = (target: PriceTarget): string =>
  'id' in target ? `demo-price:${target.kind}:${target.id}` : `demo-price:${target.kind}`

/** Two periods: the value of the invented reports, and a lower one before it. */
function seededPeriods(amount: number, before: number): PricePeriodResponse[] {
  // The reports cover six months at one price: the current one starts before them.
  const from = DateTime.utc().startOf('month').minus({ months: 5 })
  const period = (cents: number, first: DateTime, last: string | null): PricePeriodResponse => ({
    amount_cents: cents * 100,
    effective_from: isoDay(first),
    effective_to: last,
    changed_by_name: AUTHOR,
  })
  return [
    period(amount, from, null),
    period(before, from.minus({ months: 12 }), isoDay(from.minus({ days: 1 }))),
  ]
}

function seedOf(target: PriceTarget): PricePeriodResponse[] {
  if (target.kind === 'default_practice_price') return seededPeriods(2400, 2200)
  if (target.kind === 'default_master_rate') return seededPeriods(900, 850)
  // Every master of the real list shows the same invented rate.
  if (target.kind === 'master') return seededPeriods(1000, 900)
  const company = DEMO_COMPANIES.find((c) => c.id === target.id)
  return company ? seededPeriods(company.price, company.price - 100) : []
}

function periodsOf(target: PriceTarget): PricePeriodResponse[] {
  const key = keyOf(target)
  const held = ledger.get(key)
  if (held) return held
  const seeded = seedOf(target)
  ledger.set(key, seeded)
  return seeded
}

/** The value that holds today, with the whole history. */
export function demoPriced(target: PriceTarget): PricedResponse {
  const periods = periodsOf(target)
  // One read of the day: `today` and `current` come from it (BE-329).
  const day = today()
  const current = periods.find((p) => p.effective_from <= day)
  return {
    currency: INSTANCE.currency,
    today: day,
    current: current ? { ...current } : null,
    history: periods.map((p) => ({ ...p })),
  }
}

/** How many months back the demo looks for a company's issued invoice. */
const SETTLED_MONTHS = 3

/**
 * The last day the demo treats as settled for a target, empty for none: the end
 * of a company's latest issued invoice, or of the month before this one for a
 * master's rate. A private consultation has neither.
 */
function settledThrough(target: PriceTarget): string {
  if (target.kind === 'default_practice_price') return ''
  if (target.kind !== 'company') {
    return isoDay(DateTime.utc().startOf('month').minus({ days: 1 }))
  }
  for (let back = 0; back < SETTLED_MONTHS; back += 1) {
    const month = DateTime.utc().startOf('month').minus({ months: back }).toFormat('yyyy-MM')
    for (const half of [2, 1] as const) {
      const period = demoInvoices(month, half)
      const issued = period.items.some(
        (row) => row.company_id === target.id && row.status === 'issued',
      )
      if (issued) return period.period_end
    }
  }
  return ''
}

const dayBefore = (day: string): string =>
  isoDay(DateTime.fromISO(day, { zone: 'utc' }).minus({ days: 1 }))

/**
 * A new value from a day on, a past day too; it holds until the next one
 * starts. The same day again corrects that value. A settled day is refused.
 */
export function demoSetPrice(target: PriceTarget, change: PriceChangeRequest): PricedResponse {
  if (change.effective_from <= settledThrough(target)) refuse(409, 'price_period_closed')
  const periods = [
    { ...change, effective_to: null, changed_by_name: AUTHOR },
    ...periodsOf(target).filter((p) => p.effective_from !== change.effective_from),
  ].sort((a, b) => b.effective_from.localeCompare(a.effective_from))
  ledger.set(
    keyOf(target),
    periods.map((period, i) => {
      const next = periods[i - 1]
      return { ...period, effective_to: next ? dayBefore(next.effective_from) : null }
    }),
  )
  return demoPriced(target)
}

// -- the whole price screen ---------------------------------------------------

/** Verified masters the demo gives no rate of their own. */
const DEMO_MASTERS_WITHOUT_RATE = 3

/** Everything the price screen shows. */
export function demoPrices(): FinancePricesResponse {
  const atRate = new Map<number, number>()
  for (const rate of DEMO_MASTER_RATES) atRate.set(rate, (atRate.get(rate) ?? 0) + 1)
  return {
    currency: INSTANCE.currency,
    default_practice_price: demoPriced({ kind: 'default_practice_price' }),
    default_master_rate: demoPriced({ kind: 'default_master_rate' }),
    rate_distribution: [...atRate]
      .sort(([a], [b]) => b - a)
      .map(([rate, masters]) => ({ rate_cents: rate * 100, masters })),
    companies: DEMO_COMPANIES.map((company) => ({
      company_id: company.id,
      company_name: company.name,
      current: demoPriced({ kind: 'company', id: company.id }).current,
    })),
    masters_without_rate: DEMO_MASTERS_WITHOUT_RATE,
  }
}

// -- requisites ----------------------------------------------------------------

/** What was written down about a company, by its school id. */
const requisites = new Map<string, SchoolRequisites>()

/** The contact and contract of a company; none written down -- nulls. */
export function demoRequisites(id: string): SchoolRequisites {
  return {
    ...(requisites.get(id) ?? {
      contact_email: null,
      contract_number: null,
      contract_date: null,
    }),
  }
}

/** Write requisites down; a field left out of the patch stays. */
export function demoSetRequisites(id: string, patch: SchoolPatch): void {
  const { kind: _kind, ...fields } = patch
  requisites.set(id, { ...demoRequisites(id), ...fields })
}
