// =============================================================================
// VELO Frontend -- the finance reports: the one data layer (FE-353, 354, 355)
// =============================================================================
//
// Three reports of one month. Two of them run on the API:
//
//   GET /api/v1/admin/finance/invoices?month=&half=            company invoices (BE-248)
//   GET /api/v1/admin/finance/invoices/{id}?month=&half=       one company's, with its lines
//   PUT /api/v1/admin/finance/invoices/{id}?month=&half=       the "issued" mark
//   GET /api/v1/admin/finance/accruals?month=                  the masters' accruals (BE-249)
//
// Their types are the backend's own (generated.ts). An event for a company
// (BE-323) is billed and paid as a whole: its price is a line of its own in the
// company's invoice, and the accruals count the events of a master apart from
// the sessions. The terms of one event live in api/financeEvents.ts.
//
// The month report has no API yet: its types below are a PROPOSED CONTRACT,
// not an existing one. The proposal for the finance screens (Linear):
// https://linear.app/velo-space/document/goodo-finansy-predlozhennyj-kontrakt-api-6-ekranov-f24c1d6312db
//
// A demo build (VITE_FINANCE_DEMO=true at build time) answers all three from
// invented figures instead, from lazy modules a normal build does not contain:
// its companies are the ones of the demo's own company screens. A normal build
// has no source of the month report.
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
  SetInvoiceIssuedRequest,
} from '@/api/types'

const BASE = '/api/v1/admin/finance'
/** The base as `path` takes it: a constant, not a value to encode. */
const BASE_RAW = raw(BASE)

/** The side of the business a revenue line belongs to: companies or private clients. */
export type FinanceSegment = 'b2b' | 'b2c'

/** The figures of one revenue line. */
export interface FinanceRevenueFigures {
  /** Billable sessions behind the money. */
  sessions: number
  /** The line's revenue, minor units. */
  revenue_cents: number
  /** Share of the month's revenue, whole percent; null -- the month has no revenue. */
  share_pct: number | null
  /** Change of the revenue against the month before, whole percent; null -- no base. */
  change_pct: number | null
}

/** The revenue of one practice direction inside a segment. */
export interface FinanceDirectionLine extends FinanceRevenueFigures {
  /** Direction value from the instance's practice catalog. */
  direction: string
  /** The direction's name, ready to show. */
  label: string
}

/** The revenue of one segment, optionally split by direction. */
export interface FinanceSegmentLine extends FinanceRevenueFigures {
  /** Which side of the business. */
  segment: FinanceSegment
  /** The segment split by direction; empty -- the segment is not split. */
  directions: FinanceDirectionLine[]
}

/** One month of the revenue-and-margin series. */
export interface FinanceMonthPoint {
  /** The month, `YYYY-MM`. */
  month: string
  /** Revenue of the month, minor units. */
  revenue_cents: number
  /** Margin of the month, minor units; negative when the fees exceed the revenue. */
  margin_cents: number
}

/** The finance report of one calendar month. */
export interface FinanceMonthReport {
  /** The month reported, `YYYY-MM`. */
  month: string
  /** ISO 4217 code of every amount in the report (the instance's currency). */
  currency: string
  /** Revenue lines by segment; empty -- the month has no billable sessions. */
  segments: FinanceSegmentLine[]
  /** Total revenue, minor units. */
  revenue_cents: number
  /** Change of the total revenue against the month before, whole percent. */
  revenue_change_pct: number | null
  /** Billable sessions of the month. */
  billable_sessions: number
  /** Of those, late cancellations and no-shows together. */
  late_cancel_and_no_show_sessions: number
  /** Fees due to the masters for the month, minor units. */
  master_costs_cents: number
  /** Fees as a share of the revenue, whole percent; null -- no revenue. */
  master_costs_share_pct: number | null
  /** Revenue minus the masters' fees, minor units. */
  margin_cents: number
  /** Margin as a share of the revenue, whole percent; null -- no revenue. */
  margin_share_pct: number | null
  /** Change of the margin against the month before, whole percent; null -- no base. */
  margin_change_pct: number | null
  /** The six months ending with `month`, oldest first. */
  series: FinanceMonthPoint[]
}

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

/** A normal build has no source of money figures. */
function noSource(): never {
  throw new Error('finance reports: this build has no data source')
}

/**
 * The finance report of one month.
 *
 * @param month - `YYYY-MM`
 * @returns the report; a normal build has no source and rejects (its screens
 *   never ask: utils/console/options.ts consoleFinanceReports)
 */
export async function getFinanceMonthReport(month: string): Promise<FinanceMonthReport> {
  // The literal guards each import: a normal build drops the demo chunks.
  if (__FINANCE_DEMO__) {
    const { demoMonthReport } = await import('@/components/console/finance/financeReportsDemo')
    return demoMonthReport(month)
  }
  return noSource()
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
