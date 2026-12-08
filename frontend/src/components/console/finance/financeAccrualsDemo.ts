// =============================================================================
// VELO Frontend -- invented master accruals of the finance demo (FE-355)
// =============================================================================
//
// DEMO ONLY. Reached from api/financeReports.ts behind the __FINANCE_DEMO__
// literal, so a normal build does not carry this file. It stands in for the
// backend: it owns every count and sum. Masters and rates are invented; their
// directions are the instance's own (demoDirections). A month's accruals add up
// to the fees and the sessions of the month report (financeReportsDemo.ts).
// Delete this file when the API ships.
// =============================================================================

import { INSTANCE } from '@/platform/instance'
import {
  demoDirections,
  demoMonthFigures,
  demoMonthsBack,
} from '@/components/console/finance/financeReportsDemo'
import type { FinanceAccrualRow, FinanceAccruals, FinancePayoutStatus } from '@/api/financeReports'

interface DemoMaster {
  name: string
  /** Which of demoDirections() the master holds, by position. */
  directions: number[]
  /** Share of the month's sessions. */
  weight: number
  /** Whole hryvnia per session; null -- the rate changed during the month. */
  rate: number | null
  /** The state of the current month's payout. */
  payout: FinancePayoutStatus
}

// The one master with a changed rate takes what is left of the month's fees, so
// the sum is the report's figure to the kopiyka.
const MASTERS: readonly DemoMaster[] = [
  master('Anna Lebedeva', [0, 1], 78, 1100, 'paid'),
  master('Mariia Sokolova', [1], 66, 1050, 'partial'),
  master('Ihor Petrov', [0], 60, 1000, 'due'),
  master('Oleh Kim', [2], 54, 1000, 'due'),
  master('Svitlana Rybak', [3, 2], 48, 950, 'paid'),
  master('Dmytro Hnatiuk', [0], 40, 1050, 'paid'),
  master('Halyna Melnyk', [1, 3], 36, 900, 'due'),
  master('Roman Shevchuk', [0, 2], 30, null, 'due'),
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
  payout: FinancePayoutStatus,
): DemoMaster {
  return { name, directions, weight, rate, payout }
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

function paidOf(status: FinancePayoutStatus, accrued: number): number {
  if (status === 'paid') return accrued
  return status === 'partial' ? Math.round(accrued / 2) : 0
}

/** The invented accruals of a month; a month with no figures is empty. */
export async function demoAccruals(month: string): Promise<FinanceAccruals> {
  const named = await demoDirections()
  const figures = demoMonthFigures(month)
  const payable = split(figures?.sessions ?? 0)
  const late = split(figures?.late ?? 0)
  const fees = figures?.fees ?? 0
  const atRate = MASTERS.reduce((sum, m, i) => sum + (m.rate ?? 0) * (payable[i] ?? 0), 0)
  // Months before the current one are settled.
  const settled = demoMonthsBack(month) > 0

  const items: FinanceAccrualRow[] = figures
    ? MASTERS.map((m, i) => {
        const sessions = payable[i] ?? 0
        const missed = late[i] ?? 0
        const accrued = m.rate === null ? fees - atRate : m.rate * sessions
        const status = settled ? 'paid' : m.payout
        return {
          master_id: `demo-master-${i + 1}`,
          name: m.name,
          methods: namesOf(m.directions, named),
          attended: sessions - missed,
          late_cancel_and_no_show: missed,
          payable_sessions: sessions,
          rate_state: m.rate === null ? 'mixed' : 'single',
          rate_cents: m.rate === null ? null : m.rate * 100,
          accrued_cents: accrued * 100,
          paid_cents: paidOf(status, accrued) * 100,
          payout_status: status,
        }
      })
    : []

  const total = (value: (row: FinanceAccrualRow) => number): number =>
    items.reduce((sum, row) => sum + value(row), 0)
  const accrued = total((row) => row.accrued_cents)
  const sessions = total((row) => row.payable_sessions)
  const paid = total((row) => row.paid_cents ?? 0)
  return {
    month,
    currency: INSTANCE.currency,
    items,
    totals: {
      masters: items.length,
      attended: total((row) => row.attended),
      late_cancel_and_no_show: total((row) => row.late_cancel_and_no_show),
      payable_sessions: sessions,
      accrued_cents: accrued,
      average_rate_cents: sessions === 0 ? null : Math.round(accrued / sessions),
      paid_cents: paid,
      remaining_cents: accrued - paid,
    },
  }
}
