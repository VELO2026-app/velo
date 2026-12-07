// =============================================================================
// VELO Frontend -- the finance reports data layer tests (FE-353)
// =============================================================================
//
// The one rule that matters: a normal build has no source of money figures at
// all; only a demo build answers, with invented ones. The demo stands in for
// the backend, so its own figures must hang together. That the demo chunk is
// absent from a built dist/ is the build matrix's check (DEMO_MARKER).
// =============================================================================

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getFinanceMonthReport } from '@/api/financeReports'
// @ts-expect-error -- *.mjs modules carry no type information
import { DEMO_MARKER } from '../../scripts/build-matrix.mjs'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-11-15T12:00:00Z'))
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('getFinanceMonthReport', () => {
  it('has nothing to give in a normal build', async () => {
    await expect(getFinanceMonthReport('2026-11')).rejects.toThrow('no data source')
  })

  it('answers a demo build with hryvnia figures that hang together', async () => {
    vi.stubGlobal('__FINANCE_DEMO__', true)

    const report = await getFinanceMonthReport('2026-11')

    expect(report.currency).toBe('UAH')
    expect(report.segments.map((s) => s.segment)).toEqual(['b2b', 'b2c'])
    const sum = (values: number[]) => values.reduce((a, b) => a + b, 0)
    expect(sum(report.segments.map((s) => s.revenue_cents))).toBe(report.revenue_cents)
    const b2c = report.segments[1]
    expect(sum(b2c?.directions.map((d) => d.revenue_cents) ?? [])).toBe(b2c?.revenue_cents)
    expect(sum(report.segments.map((s) => s.sessions))).toBe(report.billable_sessions)
    expect(report.revenue_cents - report.master_costs_cents).toBe(report.margin_cents)
    expect(report.series.map((p) => p.month)).toEqual([
      '2026-06',
      '2026-07',
      '2026-08',
      '2026-09',
      '2026-10',
      '2026-11',
    ])
    expect(report.series.at(-1)?.revenue_cents).toBe(report.revenue_cents)
    // The proportions of the design frame.
    expect([
      report.revenue_change_pct,
      report.master_costs_share_pct,
      report.margin_share_pct,
      report.margin_change_pct,
    ]).toEqual([12, 57, 43, 15])
  })

  it('takes a month that has begun only in the viewer time zone for the current one', async () => {
    vi.stubGlobal('__FINANCE_DEMO__', true)
    vi.setSystemTime(new Date('2026-10-31T23:00:00Z'))

    const report = await getFinanceMonthReport('2026-11')

    expect(report.billable_sessions).toBeGreaterThan(0)
    expect(report.series.at(-1)?.month).toBe('2026-11')
  })

  it('leaves a month outside its half year empty, with nothing to compare with', async () => {
    vi.stubGlobal('__FINANCE_DEMO__', true)

    const report = await getFinanceMonthReport('2026-05')

    expect(report.segments).toEqual([])
    expect([report.revenue_cents, report.billable_sessions]).toEqual([0, 0])
    expect([report.revenue_change_pct, report.margin_share_pct]).toEqual([null, null])
  })

  it('the build matrix probes for a string the demo really carries', () => {
    const source = readFileSync(
      join(process.cwd(), 'src/components/console/finance/financeReportsDemo.ts'),
      'utf8',
    )

    expect(source).toContain(DEMO_MARKER)
  })
})
