// =============================================================================
// VELO Frontend -- the finance reports: the one data layer (FE-353)
// =============================================================================
//
// PROPOSED CONTRACT, NOT AN EXISTING API. No report endpoint exists: the types
// below are the frontend's proposal and are not part of generated.ts. When the
// backend ships them, the generated types replace these and
// getFinanceMonthReport becomes an HTTP request; the screens do not change.
// The proposal for all the finance screens (Linear):
// https://linear.app/velo-space/document/goodo-finansy-predlozhennyj-kontrakt-api-6-ekranov-f24c1d6312db
//
// Until then only a demo build answers (VITE_FINANCE_DEMO=true at build time):
// invented figures from a lazy module that a normal build does not contain.
//
// Money arrives ready: integer minor units plus one currency code. Totals,
// shares and changes come with it; a screen formats them and never adds up.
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

/**
 * The finance report of one month.
 *
 * @param month - `YYYY-MM`
 * @returns the report; a normal build has no source and rejects (its screens
 *   never ask: utils/console/options.ts consoleFinanceReports)
 */
export async function getFinanceMonthReport(month: string): Promise<FinanceMonthReport> {
  // The literal guards the import: a normal build drops the demo chunk.
  if (__FINANCE_DEMO__) {
    const { demoMonthReport } = await import('@/components/console/finance/financeReportsDemo')
    return demoMonthReport(month)
  }
  throw new Error('finance reports: this build has no data source')
}
