// =============================================================================
// VELO Frontend -- invented series of the console's charts (FE-271, BE-255)
// =============================================================================
//
// DEMO ONLY. Reached from api/adminCharts.ts behind the __FINANCE_DEMO__
// literal, so a normal build does not carry this file. The figures are made up
// from the window's or the week's own key, so each always shows the same ones.
// Two things are real so that the analytics does not contradict itself: a trend
// ends in the rate and the change the overview answers, and the directions are
// the catalog's. Delete this file when the API ships.
// =============================================================================

import { DateTime } from 'luxon'
import { getAdminStatsOverview } from '@/api/admin'
import type {
  AnalyticsCharts,
  DashboardCharts,
  DirectionFigures,
  JourneyStep,
  JourneyStepKey,
} from '@/api/adminCharts'
import { getFullTaxonomy } from '@/api/taxonomy'
import { seedOf } from '@/components/console/demo/demoData'
import { DEMO_CURRENCY } from '@/components/console/finance/financeReportsDemo'
import { overviewRateOf } from '@/components/console/overview/engagement'
import { ENGAGEMENT_METRICS, type EngagementMetricKey } from '@/components/console/overview/types'

const POINTS = 8
const DIRECTIONS = 6

/** A stable number below `size` for a part of a window. */
function pick(key: string, size: number): number {
  return seedOf(key) % size
}

const percent = (value: number): number => Math.min(100, Math.max(0, Math.round(value)))

/** The periods ending in this one: the way they moved is the sign of the change. */
function trendOf(rate: number, delta: number, key: string): number[] {
  const way = delta < 0 ? -1 : 1
  const points = [percent(rate)]
  let value = rate - delta
  for (let back = 1; back < POINTS; back++) {
    points.unshift(percent(value))
    value -= way * (pick(`${key}:${back}`, 7) - 2)
  }
  return points
}

const STEPS: readonly (readonly [JourneyStepKey, number])[] = [
  ['opened', 1],
  ['booked', 0.68],
  ['attended', 0.57],
  ['repeated', 0.24],
  ['paid', 0.21],
]

function journeyOf(window: string, weeks: number): JourneyStep[] {
  const opened = weeks * (240 + pick(`${window}:opened`, 160))
  return STEPS.map(([step, share]) => ({
    step,
    count: Math.round(opened * share),
    share_pct: Math.round(share * 100),
  }))
}

async function directionsOf(window: string, weeks: number): Promise<DirectionFigures[]> {
  const { directions } = await getFullTaxonomy()
  return directions
    .filter((direction) => direction.is_active)
    .slice(0, DIRECTIONS)
    .map((direction): DirectionFigures => {
      const key = `${window}:${direction.id}`
      return {
        direction_id: direction.id,
        label: direction.label,
        value: direction.value,
        practices: weeks * (3 + pick(key, 40)),
        checkin_rate_pct: 60 + pick(`${key}:c`, 35),
        feedback_rate_pct: 40 + pick(`${key}:f`, 35),
        return_rate_pct: 25 + pick(`${key}:r`, 40),
        average_score: (75 + pick(`${key}:s`, 21)) / 10,
      }
    })
    .sort((a, b) => b.practices - a.practices)
}

/** The analytics' series of one window. */
export async function demoAnalyticsCharts(
  period: 'week' | 'month',
  offset: number,
): Promise<AnalyticsCharts> {
  const window = `${period}:${offset}`
  const weeks = period === 'month' ? 4 : 1
  const overview = await getAdminStatsOverview(period, offset)
  const trend = (key: EngagementMetricKey): number[] => {
    const { rate, delta } = overviewRateOf(overview, key)
    return trendOf(rate ?? 0, delta ?? 0, `${window}:${key}`)
  }
  return {
    trend: Object.fromEntries(
      ENGAGEMENT_METRICS.map((key) => [key, trend(key)]),
    ) as AnalyticsCharts['trend'],
    journey: journeyOf(window, weeks),
    directions: await directionsOf(window, weeks),
  }
}

const WEEKS = 12

/** The dashboard's series over the twelve weeks before this one. */
export function demoDashboardCharts(): DashboardCharts {
  const monday = DateTime.utc().startOf('week')
  const weeks = Array.from(
    { length: WEEKS },
    (_, i) => monday.minus({ weeks: WEEKS - i }).toISODate() ?? '',
  )
  return {
    currency: DEMO_CURRENCY,
    finance_visible: true,
    money: weeks.map((week_start) => {
      const paid = 3000 + pick(`${week_start}:paid`, 2200)
      return { week_start, paid_cents: paid * 100, accrued_cents: Math.round(paid * 0.6) * 100 }
    }),
    activity: weeks.map((week_start) => ({
      week_start,
      sessions: 55 + pick(`${week_start}:sessions`, 30),
      participants: 260 + pick(`${week_start}:participants`, 80),
      masters: 30 + pick(`${week_start}:masters`, 9),
    })),
  }
}
