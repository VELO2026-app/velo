// =============================================================================
// VELO Frontend -- prices and rates: the data layer (FE-356)
// =============================================================================
//
// A company's price is real (BE-246): in a normal build `GET, POST
// /admin/finance/companies/{id}/price` answer it (FE-357); a demo build answers
// it from invented data like the rest. The rest below is a PROPOSED CONTRACT, NOT AN
// EXISTING API: the types are the frontend's proposal and are not all part of
// generated.ts. When the backend ships the other endpoints, the generated types
// replace these and the functions here become HTTP requests; the screens do not
// change.
// The proposal for all the finance screens (Linear):
// https://linear.app/velo-space/document/goodo-finansy-predlozhennyj-kontrakt-api-6-ekranov-f24c1d6312db
//
// Until then only a demo build answers the rest (VITE_FINANCE_DEMO=true at build
// time): invented figures from a lazy module that a normal build does not
// contain. A change in the demo lives in memory and a reload forgets it.
//
// A price holds from a day on, until the next one starts; the day of a change
// may lie in the past, and which days can no longer change is the server's to
// say. Money arrives ready (integer minor units plus a currency code); a screen
// formats it and never adds up or multiplies.
// =============================================================================

import { api } from '@/api/client'
import { path } from '@/api/path'

/** One value of a price or a rate and the days it holds. */
export interface PricePeriod {
  /** The value, minor units. */
  amount_cents: number
  /** First day it holds, `YYYY-MM-DD`. */
  effective_from: string
  /** Last day it holds, included; null -- it holds now or from a coming day on. */
  effective_to: string | null
  /** Who set it, ready to show. */
  changed_by_name: string
}

/** A price or a rate with its history. */
export interface Priced {
  /** ISO 4217 code of every amount. */
  currency: string
  /** The value that holds today; null -- none yet. */
  current: PricePeriod | null
  /** Every value ever set, the latest first (a coming one included). */
  history: PricePeriod[]
}

/** A new value and the first day it holds. */
export interface PriceChange {
  amount_cents: number
  /** `YYYY-MM-DD`. */
  effective_from: string
}

/** Which price or rate a change is for. */
export type PriceTarget =
  | { kind: 'b2c_consultation' }
  | { kind: 'default_master_rate' }
  | { kind: 'master'; id: string }
  | { kind: 'company'; id: string }

/** Which sessions are charged for, and which the master is paid for. */
export interface BillableRule {
  /** A cancellation closer to the start than this is a late one. */
  late_cancel_threshold_hours: number
  late_cancel_billable: boolean
  no_show_billable: boolean
  master_paid_late_cancel: boolean
  master_paid_no_show: boolean
}

/** Everything the "prices and rates" screen shows. */
export interface FinancePrices {
  /** ISO 4217 code of every amount: the instance's currency. */
  currency: string
  /** The fixed price of a private client's consultation. */
  b2c_consultation: Priced
  /** The rate a master without a rate of their own gets. */
  default_master_rate: Priced
  /** How many masters are paid at each rate. */
  rate_distribution: Array<{ rate_cents: number; masters: number }>
  /** Every company with the price of its session that holds today. */
  companies: Array<{ company_id: string; company_name: string; current: PricePeriod | null }>
  rule: BillableRule
  /** Shown only: not set on this screen. */
  platform_commission_pct: number
}

/**
 * PROPOSED field of `GET /admin/masters/{id}`: whether this admin may see money,
 * the flag the school and company answers carry. Today's card has none.
 */
export interface MasterMoneyAccess {
  finance_visible?: boolean
}

/** A normal build has no source of prices. */
function noSource(): never {
  throw new Error('finance prices: this build has no data source')
}

/** Prices, rates and the billing rule of the instance. */
export async function getFinancePrices(): Promise<FinancePrices> {
  // The literal guards each import: a normal build drops the demo chunks.
  if (__FINANCE_DEMO__) {
    const { demoPrices } = await import('@/components/console/finance/financeCompaniesDemo')
    return demoPrices()
  }
  return noSource()
}

/** One master's rate per session, with its history. */
export async function getMasterRate(masterId: string): Promise<Priced> {
  if (__FINANCE_DEMO__) {
    const { demoPriced } = await import('@/components/console/finance/financeCompaniesDemo')
    return demoPriced({ kind: 'master', id: masterId })
  }
  return noSource()
}

/**
 * One company's price per session, with its history.
 *
 * @throws ApiResponseError 404 `company_not_found`; 422 `not_a_company` for an
 *   open school
 */
export async function getCompanyPrice(companyId: string): Promise<Priced> {
  if (__FINANCE_DEMO__) {
    const { demoPriced } = await import('@/components/console/finance/financeCompaniesDemo')
    return demoPriced({ kind: 'company', id: companyId })
  }
  return api.get<Priced>(path`/api/v1/admin/finance/companies/${companyId}/price`)
}

/**
 * Set a price or a rate from a day on.
 *
 * @returns the value with its history as it now stands; the API answers 409
 *   when the day falls into a period that can no longer change
 */
export async function setPrice(target: PriceTarget, change: PriceChange): Promise<Priced> {
  if (__FINANCE_DEMO__) {
    const { demoSetPrice } = await import('@/components/console/finance/financeCompaniesDemo')
    return demoSetPrice(target, change)
  }
  // Only a company's price has its endpoint; the others wait for theirs.
  if (target.kind === 'company') {
    return api.post<Priced>(path`/api/v1/admin/finance/companies/${target.id}/price`, change)
  }
  return noSource()
}

/** Replace the billing rule. */
export async function setBillableRule(rule: BillableRule): Promise<BillableRule> {
  if (__FINANCE_DEMO__) {
    const { demoSetRule } = await import('@/components/console/finance/financeCompaniesDemo')
    return demoSetRule(rule)
  }
  return noSource()
}
