// =============================================================================
// VELO Frontend -- the finance reports: the one data layer (FE-353, 354, 355)
// =============================================================================
//
// Three reports of one month, all on the API:
//
//   GET /api/v1/admin/finance/report?month=                    the month report (BE-250)
//   GET /api/v1/admin/finance/invoices?month=&half=            company invoices (BE-248)
//   GET /api/v1/admin/finance/invoices/{id}?month=&half=       one company's, with its lines
//   PUT /api/v1/admin/finance/invoices/{id}?month=&half=       the "issued" mark
//   GET /api/v1/admin/finance/accruals?month=                  the masters' accruals (BE-249)
//   GET /api/v1/admin/finance/accruals/{id}?month=             one master's month (BE-249, BE-306)
//
// Their types are the backend's own (generated.ts). An event for a company
// (BE-323) is billed and paid as a whole: its price is a line of its own in the
// company's invoice, the accruals count the events of a master apart from the
// sessions, and the month report counts them apart from the B2B sessions. The
// terms of one event live in api/financeEvents.ts.
//
// A demo build (VITE_FINANCE_DEMO=true at build time) answers all three from
// invented figures instead, from lazy modules a normal build does not contain:
// its companies are the ones of the demo's own company screens.
//
// Money arrives ready: integer minor units plus one currency code. Sums,
// totals, shares and changes come with it; a screen formats them and never
// adds up or multiplies.
// =============================================================================

import { api } from '@/api/client'
import { path, raw } from '@/api/path'
import { buildQuery } from '@/api/utils'
import type {
  Accruals,
  CompanyInvoiceDetail,
  CompanyInvoiceRow,
  CompanyInvoices,
  MasterMonthAccrual,
  MonthReport,
  SetInvoiceIssuedRequest,
} from '@/api/types'

const BASE = '/api/v1/admin/finance'
/** The base as `path` takes it: a constant, not a value to encode. */
const BASE_RAW = raw(BASE)

/** One half of a month, the billing period of a company: days 1-15, or 16 to the end. */
export type FinanceHalf = 1 | 2

/** Where a company's invoice stands: the period still runs, it is to be issued, it is issued. */
export type FinanceInvoiceStatus = CompanyInvoiceRow['status']

/** What happened in one billable session. */
export type FinanceSessionOutcome = CompanyInvoiceDetail['lines'][number]['outcome']

/**
 * What stands behind a master's sum: nothing, a session or an event without a
 * rate, events alone, one rate of a session, or several. The API sends it as a
 * string (`rate_state`).
 */
export type AccrualRateState = 'empty' | 'missing' | 'events' | 'single' | 'mixed'

const ACCRUAL_RATE_STATES: readonly string[] = ['empty', 'missing', 'events', 'single', 'mixed']

/** Whether the screen has a word for this rate state. */
export function isAccrualRateState(value: string): value is AccrualRateState {
  return ACCRUAL_RATE_STATES.includes(value)
}

/**
 * The finance report of one month.
 *
 * @param month - `YYYY-MM`
 */
export async function getFinanceMonthReport(month: string): Promise<MonthReport> {
  // The literal guards each import: a normal build drops the demo chunks.
  if (__FINANCE_DEMO__) {
    const { demoMonthReport } = await import('@/components/console/finance/financeReportsDemo')
    return demoMonthReport(month)
  }
  return api.get<MonthReport>(`${BASE}/report${buildQuery({ month })}`)
}

/**
 * The company invoices of one half of a month.
 *
 * @param month - `YYYY-MM`
 * @param half - 1: days 1-15, 2: day 16 to the end
 */
export async function getFinanceInvoices(
  month: string,
  half: FinanceHalf,
): Promise<CompanyInvoices> {
  if (__FINANCE_DEMO__) {
    const { demoInvoices } = await import('@/components/console/finance/financeInvoicesDemo')
    return demoInvoices(month, half)
  }
  return api.get<CompanyInvoices>(`${BASE}/invoices${buildQuery({ month, half })}`)
}

/** The route of one company's invoice of a half of a month. */
function invoicePath(companyId: string, month: string, half: FinanceHalf): string {
  return path`${BASE_RAW}/invoices/${companyId}${raw(buildQuery({ month, half }))}`
}

/** One company's invoice of a half of a month, with its sessions and events. */
export async function getFinanceInvoice(
  companyId: string,
  month: string,
  half: FinanceHalf,
): Promise<CompanyInvoiceDetail> {
  if (__FINANCE_DEMO__) {
    const { demoInvoice } = await import('@/components/console/finance/financeInvoicesDemo')
    return demoInvoice(companyId, month, half)
  }
  return api.get<CompanyInvoiceDetail>(invoicePath(companyId, month, half))
}

/**
 * Mark a company's invoice issued, or take the mark back.
 *
 * @returns the invoice row as it now stands
 * @throws ApiResponseError 409 `period_open` while the half still runs; 409
 *   `price_missing` when a session or an event has no price
 */
export async function setFinanceInvoiceIssued(
  companyId: string,
  month: string,
  half: FinanceHalf,
  issued: boolean,
): Promise<CompanyInvoiceRow> {
  if (__FINANCE_DEMO__) {
    const { demoSetIssued } = await import('@/components/console/finance/financeInvoicesDemo')
    return demoSetIssued(companyId, month, half, issued)
  }
  const body: SetInvoiceIssuedRequest = { issued }
  return api.put<CompanyInvoiceRow>(invoicePath(companyId, month, half), body)
}

/**
 * What the masters are owed for one month.
 *
 * @param month - `YYYY-MM`
 */
export async function getFinanceAccruals(month: string): Promise<Accruals> {
  if (__FINANCE_DEMO__) {
    const { demoAccruals } = await import('@/components/console/finance/financeAccrualsDemo')
    return demoAccruals(month)
  }
  return api.get<Accruals>(`${BASE}/accruals${buildQuery({ month })}`)
}

/**
 * One master's month for the tiles of their console card: the paid sessions
 * against the month before, their parts, the events and the sum accrued. The
 * same tiles the master's own cabinet reads (BE-306). A month without work is
 * an answer with zeros. A demo build does not ask: its card has invented
 * figures of its own (api/adminMasterExtras.ts).
 *
 * @param masterId - the master
 * @param month - `YYYY-MM`
 * @throws ApiResponseError 404 `master_not_found` for a user without a master profile
 */
export async function getMasterMonthAccrual(
  masterId: string,
  month: string,
): Promise<MasterMonthAccrual> {
  return api.get<MasterMonthAccrual>(
    path`${BASE_RAW}/accruals/${masterId}${raw(buildQuery({ month }))}`,
  )
}
