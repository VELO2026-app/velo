// =============================================================================
// VELO Frontend -- prices and rates: the data layer (FE-356)
// =============================================================================
//
// The admin's prices and rates (BE-246): the default price of a paid practice
// (BE-344), the rate a master without a rate of their own gets, a master's own
// rate and a company's price of one session. Each one is a value that holds from
// a day on until the next one starts, with its history; the day of a change may
// lie in the past, and the server says which days can no longer change (409).
//
//   GET  /api/v1/admin/finance/prices                          the whole screen
//   POST /api/v1/admin/finance/prices/default-practice-price   the default practice price
//   POST /api/v1/admin/finance/prices/default-master-rate      the default rate
//   GET, POST /api/v1/admin/finance/masters/{id}/rate          a master's rate
//   GET, POST /api/v1/admin/finance/companies/{id}/price       a company's price
//
// Money arrives ready (integer minor units plus a currency code); a screen
// formats it and never adds up or multiplies. A day is a day of the instance's
// time zone, and the last day of a period is included.
//
// A demo build (VITE_FINANCE_DEMO=true at build time) answers from invented
// figures instead, from a lazy module a normal build does not contain: its
// companies are the ones of the invoice demo. A change in the demo lives in
// memory and a reload forgets it.
// =============================================================================

import { api } from '@/api/client'
import { path, raw } from '@/api/path'
import type {
  FinancePricesResponse,
  PriceChangeRequest,
  PricedResponse,
  PricePeriodResponse,
} from '@/api/types'

/** Which price or rate a change is for. */
export type PriceTarget =
  | { kind: 'default_practice_price' }
  | { kind: 'default_master_rate' }
  | { kind: 'master'; id: string }
  | { kind: 'company'; id: string }

const BASE = '/api/v1/admin/finance'
/** The base as `path` takes it: a constant, not a value to encode. */
const BASE_RAW = raw(BASE)

/** Prices, rates and the companies' prices of the instance. */
export async function getFinancePrices(): Promise<FinancePricesResponse> {
  // The literal guards each import: a normal build drops the demo chunks.
  if (__FINANCE_DEMO__) {
    const { demoPrices } = await import('@/components/console/finance/financeCompaniesDemo')
    return demoPrices()
  }
  return api.get<FinancePricesResponse>(`${BASE}/prices`)
}

/**
 * The rate per session holding today for some masters: each one's own, and the
 * default a master without one of their own is paid (BE-246). Today is the
 * instance's day the server counts by.
 */
export interface MasterRatesToday {
  /** ISO 4217 code of every amount. */
  currency: string
  /** The default rate holding today; null -- none. */
  defaultRate: PricePeriodResponse | null
  /** Each master's own rate holding today, by master id; null -- none of their own. */
  own: Record<string, PricePeriodResponse | null>
}

/**
 * The rates holding today of these masters: one request for the default and one
 * per master (the API has no list of the masters' own rates). A demo build
 * answers from its invented rates.
 *
 * @param masterIds - verified or suspended masters: they have a master profile
 * @throws ApiResponseError 404 `master_not_found` for one without a profile
 */
export async function getMasterRatesToday(masterIds: readonly string[]): Promise<MasterRatesToday> {
  const [prices, ...rates] = await Promise.all([
    getFinancePrices(),
    ...masterIds.map((id) => getMasterRate(id)),
  ])
  return {
    currency: prices.currency,
    defaultRate: prices.default_master_rate.current,
    own: Object.fromEntries(masterIds.map((id, i) => [id, rates[i]?.current ?? null])),
  }
}

/** One master's rate per session, with its history. */
export async function getMasterRate(masterId: string): Promise<PricedResponse> {
  if (__FINANCE_DEMO__) {
    const { demoPriced } = await import('@/components/console/finance/financeCompaniesDemo')
    return demoPriced({ kind: 'master', id: masterId })
  }
  return api.get<PricedResponse>(path`${BASE_RAW}/masters/${masterId}/rate`)
}

/**
 * One company's price per session, with its history.
 *
 * @throws ApiResponseError 404 `company_not_found`; 422 `not_a_company` for an
 *   open school
 */
export async function getCompanyPrice(companyId: string): Promise<PricedResponse> {
  if (__FINANCE_DEMO__) {
    const { demoPriced } = await import('@/components/console/finance/financeCompaniesDemo')
    return demoPriced({ kind: 'company', id: companyId })
  }
  return api.get<PricedResponse>(path`${BASE_RAW}/companies/${companyId}/price`)
}

/** The route a change of this price or rate goes to. */
function changePath(target: PriceTarget): string {
  switch (target.kind) {
    case 'default_practice_price':
      return `${BASE}/prices/default-practice-price`
    case 'default_master_rate':
      return `${BASE}/prices/default-master-rate`
    case 'master':
      return path`${BASE_RAW}/masters/${target.id}/rate`
    case 'company':
      return path`${BASE_RAW}/companies/${target.id}/price`
  }
}

/**
 * Set a price or a rate from a day on. The values of the days before it keep
 * theirs; the same first day again replaces that day's value.
 *
 * @returns the value with its history as it now stands; the API answers 409
 *   when the day falls into a period that can no longer change
 */
export async function setPrice(
  target: PriceTarget,
  change: PriceChangeRequest,
): Promise<PricedResponse> {
  if (__FINANCE_DEMO__) {
    const { demoSetPrice } = await import('@/components/console/finance/financeCompaniesDemo')
    return demoSetPrice(target, change)
  }
  return api.post<PricedResponse>(changePath(target), change)
}
