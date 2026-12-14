// =============================================================================
// VELO Frontend -- invented master accruals of the finance demo (FE-355)
// =============================================================================
//
// DEMO ONLY. Reached from api/financeReports.ts behind the __FINANCE_DEMO__
// literal, so a normal build does not carry this file. It stands in for the
// backend: it owns every count and sum. Masters and rates are invented; their
// directions are the instance's own (demoDirections). A month's accruals add up
// to the fees and the sessions of the month report (financeReportsDemo.ts); one
// master has a company event (BE-323), paid at its own agreed rate, and its
// line (BE-342): the invoices demo's event and company, on the day that demo
// holds events by (financeInvoicesDemo.ts lastHeldDay). A normal build runs on
// the API (api/financeReports.ts).
// =============================================================================

import { INSTANCE } from '@/platform/instance'
import { DateTime } from 'luxon'
import { t } from '@/locales'
import { getActiveTaxonomy } from '@/api/taxonomy'
import { demoMonthFigures } from '@/components/console/finance/financeReportsDemo'
import { DEMO_COMPANIES, lastHeldDay } from '@/components/console/finance/financeInvoicesDemo'
import { directionDisplayLabel, type DirectionOption } from '@/utils/practiceOptions'
import type { AccrualRow, Accruals } from '@/api/types'

/** How many directions of the catalog the masters' positions point into. */
const DIRECTIONS_NAMED = 4

/** The directions the demo's masters hold: the first of the instance's catalog. */
async function demoDirections(): Promise<DirectionOption[]> {
  const { directions } = await getActiveTaxonomy()
  return directions.slice(0, DIRECTIONS_NAMED).map((d) => ({
    value: d.value,
    label: directionDisplayLabel(d.value, d.label),
  }))
}

interface DemoMaster {
  name: string
  /** Which of demoDirections() the master holds, by position. */
  directions: number[]
  /** Share of the month's sessions. */
  weight: number
  /** Whole hryvnia per session; null -- the rate changed during the month. */
  rate: number | null
  /** The agreed rate of the master's company event, whole hryvnia; 0 -- no event. */
  eventRate: number
}

// The one master with a changed rate takes what is left of the month's fees, so
// the sum is the report's figure to the kopiyka.
const MASTERS: readonly DemoMaster[] = [
  master('Anna Lebedeva', [0, 1], 78, 1100, 3000),
  master('Mariia Sokolova', [1], 66, 1050),
  master('Ihor Petrov', [0], 60, 1000),
  master('Oleh Kim', [2], 54, 1000),
  master('Svitlana Rybak', [3, 2], 48, 950),
  master('Dmytro Hnatiuk', [0], 40, 1050),
  master('Halyna Melnyk', [1, 3], 36, 900),
  master('Roman Shevchuk', [0, 2], 30, null),
]

/** The invented rates, whole hryvnia, one per master paid at a single rate. */
export const DEMO_MASTER_RATES: readonly number[] = MASTERS.flatMap((m) =>
  m.rate === null ? [] : [m.rate],
)

function master(
  name: string,
  directions: number[],
  weight: number,
  rate: number | null,
  eventRate = 0,
): DemoMaster {
  return { name, directions, weight, rate, eventRate }
}

/** `total` split by the masters' weights into whole parts that add up to it. */
function split(total: number): number[] {
  const whole = MASTERS.reduce((sum, m) => sum + m.weight, 0)
  let taken = 0
  let weights = 0
  return MASTERS.map((m) => {
    weights += m.weight
    const part = Math.round((total * weights) / whole) - taken
    taken += part
    return part
  })
}

/** The names at the master's positions; a shorter catalog wraps around. */
function namesOf(positions: number[], named: { label: string }[]): string[] {
  const names = positions.flatMap((i) => named[i % named.length]?.label ?? [])
  return [...new Set(names)]
}

/** The invoices demo's company that orders the event (its demo-company-3). */
const EVENT_COMPANY = DEMO_COMPANIES[2]

/** The lines of a master's company events: one, when it has an event rate. */
function eventLines(m: DemoMaster, month: string): AccrualRow['event_lines'] {
  if (m.eventRate === 0) return []
  const at = DateTime.fromFormat(month, 'yyyy-MM', { zone: 'utc' }).set({
    day: lastHeldDay(month, 1),
    hour: 12,
  })
  return [
    {
      practice_id: 'demo-practice-webinar',
      practice_title: t('console.finance.demo.practices.webinar'),
      scheduled_at: at.toISO() as string,
      session_date: at.toFormat('yyyy-MM-dd'),
      service_kind: 'webinar',
      company_id: EVENT_COMPANY.id,
      company_name: EVENT_COMPANY.name,
      rate_cents: m.eventRate * 100,
    },
  ]
}

/** The invented accruals of a month; a month with no figures is empty. */
export async function demoAccruals(month: string): Promise<Accruals> {
  const named = await demoDirections()
  const figures = demoMonthFigures(month)
  const payable = split(figures?.sessions ?? 0)
  const late = split(figures?.late ?? 0)
  const fees = figures?.fees ?? 0
  const eventFees = MASTERS.reduce((sum, m) => sum + m.eventRate, 0)
  const atRate = MASTERS.reduce((sum, m, i) => sum + (m.rate ?? 0) * (payable[i] ?? 0), 0)

  const items: AccrualRow[] = figures
    ? MASTERS.map((m, i) => {
        const sessions = payable[i] ?? 0
        const missed = late[i] ?? 0
        const forSessions = m.rate === null ? fees - atRate - eventFees : m.rate * sessions
        const lines = eventLines(m, month)
        return {
          master_id: `demo-master-${i + 1}`,
          name: m.name,
          methods: namesOf(m.directions, named),
          attended: sessions - missed,
          late_cancel_and_no_show: missed,
          payable_sessions: sessions,
          events: lines.length,
          event_lines: lines,
          rate_state: m.rate === null ? 'mixed' : 'single',
          rate_cents: m.rate === null ? null : m.rate * 100,
          accrued_cents: (forSessions + m.eventRate) * 100,
        }
      })
    : []

  const total = (value: (row: AccrualRow) => number): number =>
    items.reduce((sum, row) => sum + value(row), 0)
  const accrued = total((row) => row.accrued_cents ?? 0)
  const sessions = total((row) => row.payable_sessions)
  // As the API: the rates of the sessions alone, rounded down.
  const forSessions = accrued - (figures ? eventFees * 100 : 0)
  return {
    month,
    currency: INSTANCE.currency,
    items,
    totals: {
      masters: items.length,
      attended: total((row) => row.attended),
      late_cancel_and_no_show: total((row) => row.late_cancel_and_no_show),
      payable_sessions: sessions,
      events: total((row) => row.events),
      accrued_cents: accrued,
      masters_without_rate: 0,
      average_rate_cents: sessions === 0 ? null : Math.floor(forSessions / sessions),
    },
  }
}
