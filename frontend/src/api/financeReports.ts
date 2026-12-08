// =============================================================================
// VELO Frontend -- the finance reports: the one data layer (FE-353, 354, 355)
// =============================================================================
//
// PROPOSED CONTRACT, NOT AN EXISTING API. No report endpoint exists: the types
// below are the frontend's proposal and are not part of generated.ts. When the
// backend ships them, the generated types replace these and the functions here
// become HTTP requests; the screens do not change.
// The proposal for all the finance screens (Linear):
// https://linear.app/velo-space/document/goodo-finansy-predlozhennyj-kontrakt-api-6-ekranov-f24c1d6312db
//
// Until then only a demo build answers (VITE_FINANCE_DEMO=true at build time):
// invented figures from a lazy module that a normal build does not contain.
//
// Money arrives ready: integer minor units plus one currency code. Sums,
// totals, shares and changes come with it; a screen formats them and never
// adds up or multiplies.
// =============================================================================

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
export type FinanceInvoiceStatus = 'open' | 'due' | 'issued'

/** What stands behind a sum: one price (or rate), several different ones, or none set. */
export type FinanceUnitState = 'single' | 'mixed' | 'missing'

/** One company's invoice for one half of a month. */
export interface FinanceInvoiceRow {
  /** The company. */
  company_id: string
  /** Its name, ready to show. */
  company_name: string
  /** Billable sessions of the period. */
  sessions: number
  /** Whether one price covers them. */
  price_state: FinanceUnitState
  /** The price of one session, minor units; null when mixed or missing. */
  unit_price_cents: number | null
  /** The amount to invoice, minor units; null when a price is missing. */
  amount_cents: number | null
  /** Where the invoice stands. */
  status: FinanceInvoiceStatus
  /** When it was marked issued; null otherwise. */
  issued_at: string | null
}

/** The invoices of one half of a month. */
export interface FinanceInvoices {
  /** The month, `YYYY-MM`. */
  month: string
  /** Which half. */
  half: FinanceHalf
  /** First day of the period, `YYYY-MM-DD`. */
  period_start: string
  /** Last day of the period, `YYYY-MM-DD`, included. */
  period_end: string
  /** ISO 4217 code of every amount. */
  currency: string
  /** One row per company with billable sessions. */
  items: FinanceInvoiceRow[]
  /** Billable sessions of all companies. */
  total_sessions: number
  /** Amount of all companies, minor units. */
  total_amount_cents: number
}

/** What happened in one billable session. */
export type FinanceSessionOutcome = 'attended' | 'late_cancel' | 'no_show'

/** One billable session behind an invoice. */
export interface FinanceInvoiceLine {
  /** The booking. */
  booking_id: string
  /** The practice booked. */
  practice_id: string
  /** Its title. */
  practice_title: string
  /** When it was scheduled. */
  scheduled_at: string
  /** The company's person who booked it. */
  member_name: string
  /** What happened. */
  outcome: FinanceSessionOutcome
  /** The price of this session, minor units; null when none is set. */
  price_cents: number | null
}

/** One company's invoice with the sessions it is checked against. */
export interface FinanceInvoiceDetail extends FinanceInvoiceRow {
  /** The month, `YYYY-MM`. */
  month: string
  /** Which half. */
  half: FinanceHalf
  /** ISO 4217 code of every amount. */
  currency: string
  /** Sessions by outcome. */
  counts: Record<FinanceSessionOutcome, number>
  /** Every billable session of the period; not paged. */
  lines: FinanceInvoiceLine[]
}

/** How far a master's accrual is paid out. */
export type FinancePayoutStatus = 'paid' | 'partial' | 'due'

/** What one master is owed for one month. */
export interface FinanceAccrualRow {
  /** The master. */
  master_id: string
  /** Name, ready to show. */
  name: string
  /** The master's methods, ready to show. */
  methods: string[]
  /** Sessions held. */
  attended: number
  /** Late cancellations and no-shows. */
  late_cancel_and_no_show: number
  /** Sessions the master is paid for. */
  payable_sessions: number
  /** Whether one rate covers them. */
  rate_state: FinanceUnitState
  /** The rate of one session, minor units; null when mixed or missing. */
  rate_cents: number | null
  /** Accrued for the month, minor units. */
  accrued_cents: number
  /** Already paid out, minor units; null while payouts have no source. */
  paid_cents: number | null
  /** How far it is paid; null while payouts have no source. */
  payout_status: FinancePayoutStatus | null
}

/** The masters' accruals for one month. */
export interface FinanceAccruals {
  /** The month, `YYYY-MM`. */
  month: string
  /** ISO 4217 code of every amount. */
  currency: string
  /** One row per master with sessions in the month; not paged. */
  items: FinanceAccrualRow[]
  /** Sums over every master. */
  totals: {
    masters: number
    attended: number
    late_cancel_and_no_show: number
    payable_sessions: number
    accrued_cents: number
    /** Average rate of a paid session, minor units; null with no sessions. */
    average_rate_cents: number | null
    /** Paid out, minor units; null while payouts have no source. */
    paid_cents: number | null
    /** Still to pay, minor units; null while payouts have no source. */
    remaining_cents: number | null
  }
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
): Promise<FinanceInvoices> {
  if (__FINANCE_DEMO__) {
    const { demoInvoices } = await import('@/components/console/finance/financeInvoicesDemo')
    return demoInvoices(month, half)
  }
  return noSource()
}

/** One company's invoice of a half of a month, with its sessions. */
export async function getFinanceInvoice(
  companyId: string,
  month: string,
  half: FinanceHalf,
): Promise<FinanceInvoiceDetail> {
  if (__FINANCE_DEMO__) {
    const { demoInvoice } = await import('@/components/console/finance/financeInvoicesDemo')
    return demoInvoice(companyId, month, half)
  }
  return noSource()
}

/**
 * Mark a company's invoice issued, or take the mark back.
 *
 * @returns the invoice row as it now stands; the API answers 409 while the
 *   period still runs
 */
export async function setFinanceInvoiceIssued(
  companyId: string,
  month: string,
  half: FinanceHalf,
  issued: boolean,
): Promise<FinanceInvoiceRow> {
  if (__FINANCE_DEMO__) {
    const { demoSetIssued } = await import('@/components/console/finance/financeInvoicesDemo')
    return demoSetIssued(companyId, month, half, issued)
  }
  return noSource()
}

/**
 * What the masters are owed for one month.
 *
 * @param month - `YYYY-MM`
 */
export async function getFinanceAccruals(month: string): Promise<FinanceAccruals> {
  if (__FINANCE_DEMO__) {
    const { demoAccruals } = await import('@/components/console/finance/financeAccrualsDemo')
    return demoAccruals(month)
  }
  return noSource()
}
