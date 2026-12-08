// =============================================================================
// VELO Frontend -- the series behind the console's charts (FE-271, BE-255)
// =============================================================================
//
// PROPOSED CONTRACT, NOT AN EXISTING API. The admin metrics answer with one
// window's figures: no history of them (by week or by period), no path of a
// participant and nothing by direction. The types below are the frontend's proposal and are not part of
// generated.ts. When the backend ships it, the functions become HTTP requests
// and the screens stay as they are.
//
// Until then only a demo build answers (VITE_FINANCE_DEMO=true at build time):
// invented figures from a lazy module that a normal build does not contain.
// =============================================================================

import type { EngagementMetricKey } from '@/components/console/overview/types'

/** The steps of a participant's path, in their order. */
export type JourneyStepKey = 'opened' | 'booked' | 'attended' | 'repeated' | 'paid'

/** One step of the path in one window. */
export interface JourneyStep {
  step: JourneyStepKey
  /** People who got this far. */
  count: number
  /** Their share of those who opened the app, percent. */
  share_pct: number
}

/** One direction in one window. */
export interface DirectionFigures {
  direction_id: string
  /** Its name as the catalog stores it, and its value for the live locale. */
  label: string
  value: string
  practices: number
  checkin_rate_pct: number
  feedback_rate_pct: number
  return_rate_pct: number
  /** The mean score of its reviews on the 1..10 scale; null -- none left. */
  average_score: number | null
}

/** What the analytics draws besides the three metrics. */
export interface AnalyticsCharts {
  /** Each metric's rate over the last periods, oldest first, ending in this one. */
  trend: Record<EngagementMetricKey, number[]>
  journey: JourneyStep[]
  /** The directions with the most practices first. */
  directions: DirectionFigures[]
}

/** One week of money; the week starts on Monday. */
export interface WeekMoney {
  /** The Monday, `YYYY-MM-DD`. */
  week_start: string
  /** Paid by participants and companies. */
  paid_cents: number
  /** Accrued to the masters. */
  accrued_cents: number
}

/** One week of activity. */
export interface WeekActivity {
  week_start: string
  /** Sessions held. */
  sessions: number
  /** Participants who came to at least one. */
  participants: number
  /** Masters who held at least one. */
  masters: number
}

/** The dashboard's series over the last full weeks, oldest first. */
export interface DashboardCharts {
  /** ISO 4217 code of the amounts. */
  currency: string
  /** The viewer's role may be shown the money; false -- `money` is empty. */
  finance_visible: boolean
  money: WeekMoney[]
  activity: WeekActivity[]
}

function noSource(): never {
  throw new Error('console charts: this build has no data source')
}

/**
 * The analytics' series of one window; a normal build has no source.
 *
 * @param period - the window's length, as the metrics take it
 * @param offset - how many windows back (0 -- the current one)
 */
export async function getAnalyticsCharts(
  period: 'week' | 'month',
  offset: number,
): Promise<AnalyticsCharts> {
  // The literal guards the import: a normal build drops the demo chunk.
  if (__FINANCE_DEMO__) {
    const { demoAnalyticsCharts } = await import('@/components/console/overview/chartsDemo')
    return demoAnalyticsCharts(period, offset)
  }
  return noSource()
}

/** The dashboard's weekly series; a normal build has no source. */
export async function getDashboardCharts(): Promise<DashboardCharts> {
  if (__FINANCE_DEMO__) {
    const { demoDashboardCharts } = await import('@/components/console/overview/chartsDemo')
    return demoDashboardCharts()
  }
  return noSource()
}
