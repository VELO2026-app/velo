// =============================================================================
// VELO Frontend -- invented figures of the finance demo (FE-353)
// =============================================================================
//
// DEMO ONLY. Reached from api/financeReports.ts behind the __FINANCE_DEMO__
// literal, so a normal build does not carry this file. It stands in for the
// backend: it owns every total, share and change, the way the real API will.
// The amounts are invented, in hryvnia kopiykas; the current month repeats the
// proportions of the design frame. It lives with the console screens because
// it names the directions from the console's lazy catalog (admin.json). The
// invoice and accrual demos split the same months (demoMonthFigures), so the
// three screens agree with each other.
// Delete this file when the API ships.
// =============================================================================

import { DateTime } from 'luxon'
import { t } from '@/locales'
import type {
  FinanceDirectionLine,
  FinanceMonthPoint,
  FinanceMonthReport,
  FinanceRevenueFigures,
} from '@/api/financeReports'

/** The currency of every invented amount. */
export const DEMO_CURRENCY = 'UAH'

const DIRECTIONS = ['consultation', 'group', 'webinar', 'training'] as const

type DirectionCode = (typeof DIRECTIONS)[number]

/** Sessions and revenue in whole hryvnia of one line in one month. */
type Cell = readonly [sessions: number, revenue: number]

interface DemoMonth {
  b2b: Cell
  b2c: Record<DirectionCode, Cell>
  late: number
  fees: number
}

// Index = months before the current one. Older months are empty.
const MONTHS: readonly DemoMonth[] = [
  month([172, 275200], [96, 230400], [104, 145600], [28, 50400], [12, 35200], 38, 419200),
  month([146, 233600], [84, 201600], [101, 141400], [29, 52500], [10, 28800], 33, 381700),
  month([130, 208000], [80, 192000], [95, 133000], [25, 45000], [11, 31000], 30, 354000),
  month([126, 201600], [78, 187200], [92, 128800], [23, 41400], [12, 33000], 29, 348000),
  month([110, 176000], [72, 172800], [88, 123200], [20, 36000], [10, 28800], 27, 312000),
  month([98, 156800], [66, 158400], [80, 112000], [17, 30600], [9, 27400], 24, 285000),
]

function month(
  b2b: Cell,
  consultation: Cell,
  group: Cell,
  webinar: Cell,
  training: Cell,
  late: number,
  fees: number,
): DemoMonth {
  return { b2b, b2c: { consultation, group, webinar, training }, late, fees }
}

interface Totals {
  sessions: number
  revenue: number
}

function sum(cells: readonly Cell[]): Totals {
  return cells.reduce<Totals>(
    (acc, [sessions, revenue]) => ({
      sessions: acc.sessions + sessions,
      revenue: acc.revenue + revenue,
    }),
    { sessions: 0, revenue: 0 },
  )
}

const b2cCells = (m: DemoMonth): Cell[] => DIRECTIONS.map((code) => m.b2c[code])
const revenueOf = (m: DemoMonth | undefined): number =>
  m ? sum([m.b2b, ...b2cCells(m)]).revenue : 0
const marginOf = (m: DemoMonth | undefined): number => (m ? revenueOf(m) - m.fees : 0)

const percent = (part: number, whole: number): number | null =>
  whole === 0 ? null : Math.round((part / whole) * 100)
const change = (now: number, before: number): number | null =>
  before === 0 ? null : Math.round(((now - before) / before) * 100)

function figures(now: Totals, before: Totals, whole: number): FinanceRevenueFigures {
  return {
    sessions: now.sessions,
    revenue_cents: now.revenue * 100,
    share_pct: percent(now.revenue, whole),
    change_pct: change(now.revenue, before.revenue),
  }
}

const NOTHING: Totals = { sessions: 0, revenue: 0 }

const monthStart = (requested: string): DateTime =>
  DateTime.fromFormat(requested, 'yyyy-MM', { zone: 'utc' })

/**
 * How many months before the current one `requested` is. The screen asks in the
 * viewer's time zone, which can be a month ahead of UTC for a few hours: that
 * month is the current one too.
 */
export function demoMonthsBack(requested: string): number {
  const current = DateTime.utc().startOf('month')
  return Math.max(0, Math.round(current.diff(monthStart(requested), 'months').months))
}

/** The parts of a month the other finance demos split. */
export interface DemoMonthFigures {
  /** Sessions of the companies' employees. */
  b2bSessions: number
  /** What the companies owe for them, whole hryvnia. */
  b2bRevenue: number
  /** Billable sessions of the month. */
  sessions: number
  /** Of those, late cancellations and no-shows. */
  late: number
  /** The masters' fees, whole hryvnia. */
  fees: number
}

/** The invented figures of a month; undefined -- the month is empty. */
export function demoMonthFigures(requested: string): DemoMonthFigures | undefined {
  const m = MONTHS[demoMonthsBack(requested)]
  if (!m) return undefined
  return {
    b2bSessions: m.b2b[0],
    b2bRevenue: m.b2b[1],
    sessions: sum([m.b2b, ...b2cCells(m)]).sessions,
    late: m.late,
    fees: m.fees,
  }
}

/**
 * The invented report of a month: the current month and the five before it have
 * figures, any other month is empty.
 *
 * @param requested - `YYYY-MM`
 */
export function demoMonthReport(requested: string): FinanceMonthReport {
  const asked = monthStart(requested)
  const back = demoMonthsBack(requested)
  const at = (offset: number): DemoMonth | undefined => MONTHS[back + offset]

  const series: FinanceMonthPoint[] = [5, 4, 3, 2, 1, 0].map((offset) => ({
    month: asked.minus({ months: offset }).toFormat('yyyy-MM'),
    revenue_cents: revenueOf(at(offset)) * 100,
    margin_cents: marginOf(at(offset)) * 100,
  }))

  const now = at(0)
  const before = at(1)
  const revenue = revenueOf(now)
  const margin = marginOf(now)
  const base = {
    month: requested,
    currency: DEMO_CURRENCY,
    revenue_cents: revenue * 100,
    revenue_change_pct: change(revenue, revenueOf(before)),
    margin_cents: margin * 100,
    margin_share_pct: percent(margin, revenue),
    margin_change_pct: change(margin, marginOf(before)),
    series,
  }
  if (!now) {
    return {
      ...base,
      segments: [],
      billable_sessions: 0,
      late_cancel_and_no_show_sessions: 0,
      master_costs_cents: 0,
      master_costs_share_pct: null,
    }
  }

  const directions: FinanceDirectionLine[] = DIRECTIONS.map((code) => ({
    direction: code,
    label: t(`console.finance.demo.directions.${code}`),
    ...figures(sum([now.b2c[code]]), before ? sum([before.b2c[code]]) : NOTHING, revenue),
  }))

  return {
    ...base,
    segments: [
      {
        segment: 'b2b',
        ...figures(sum([now.b2b]), before ? sum([before.b2b]) : NOTHING, revenue),
        directions: [],
      },
      {
        segment: 'b2c',
        ...figures(sum(b2cCells(now)), before ? sum(b2cCells(before)) : NOTHING, revenue),
        directions,
      },
    ],
    billable_sessions: sum([now.b2b, ...b2cCells(now)]).sessions,
    late_cancel_and_no_show_sessions: now.late,
    master_costs_cents: now.fees * 100,
    master_costs_share_pct: percent(now.fees, revenue),
  }
}
