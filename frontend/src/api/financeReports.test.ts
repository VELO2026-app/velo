// =============================================================================
// VELO Frontend -- the finance reports data layer tests (FE-353, 354, 355, 388)
// =============================================================================
//
// Two sources. A normal build reads all three reports from the API; a demo
// build answers them with invented figures and asks the API no report. The demo
// stands in for the backend, so its own figures must hang together, inside a
// screen and across the three of them. That the demo chunks are absent from a
// built dist/ is the build matrix's check (FINANCE_DEMO_MARKERS).
// =============================================================================

import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  getFinanceAccruals,
  getFinanceInvoice,
  getFinanceInvoices,
  getFinanceMonthReport,
  getMasterMonthAccrual,
  setFinanceInvoiceIssued,
  type FinanceHalf,
} from '@/api/financeReports'
import { api } from '@/api/client'
import { DEMO_EVENT_SESSIONS } from '@/components/console/finance/financeInvoicesDemo'
// @ts-expect-error -- *.mjs modules carry no type information
import { COMPANIES_DEMO_MARKER, FINANCE_DEMO_MARKERS } from '../../scripts/build-matrix.mjs'
import { applyInstanceConfig } from '@/platform/instance'
import * as serviceKindsApi from '@/api/serviceKinds'
import * as taxonomyApi from '@/api/taxonomy'
import { catalogOf, type DirectionRow } from '@/utils/taxonomy.test.fixture'

// The demos name their directions and service kinds from the instance's
// catalogs (FE-374, BE-318).
vi.mock('@/api/taxonomy')
vi.mock('@/api/serviceKinds')

const ROWS: DirectionRow[] = [
  ['meditation', 'Медитация'],
  ['yoga', 'Йога'],
  ['breathwork', 'Дыхательные практики'],
  ['circles', 'Круги'],
  ['dance', 'Танец'],
]

const KINDS = ['Консультация', 'Вебинар', 'Группа', 'Тренинг', 'Разбор']

/** The active catalog of the first `count` service kinds. */
function kindCatalog(count = KINDS.length) {
  return {
    service_kinds: KINDS.slice(0, count).map((label, i) => ({
      id: `kind-${i}`,
      value: `kind_${i}`,
      label,
      display_order: i,
      billed_per_event: false,
      is_active: true,
    })),
  }
}

beforeEach(() => {
  vi.mocked(serviceKindsApi.getActiveServiceKinds).mockResolvedValue(kindCatalog())
  vi.mocked(taxonomyApi.getActiveTaxonomy).mockResolvedValue(catalogOf(...ROWS))
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-11-15T12:00:00Z'))
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  applyInstanceConfig(null)
})

const total = (values: number[]) => values.reduce((a, b) => a + b, 0)

describe('a normal build', () => {
  const INVOICE = '/api/v1/admin/finance/invoices/c-1?month=2026-11&half=2'

  it.each([
    [
      'the month report',
      () => getFinanceMonthReport('2026-11'),
      '/api/v1/admin/finance/report?month=2026-11',
    ],
    [
      'the invoices',
      () => getFinanceInvoices('2026-11', 2),
      '/api/v1/admin/finance/invoices?month=2026-11&half=2',
    ],
    ['one invoice', () => getFinanceInvoice('c-1', '2026-11', 2), INVOICE],
    [
      'the accruals',
      () => getFinanceAccruals('2026-11'),
      '/api/v1/admin/finance/accruals?month=2026-11',
    ],
    [
      "one master's month",
      () => getMasterMonthAccrual('m-1', '2026-11'),
      '/api/v1/admin/finance/accruals/m-1?month=2026-11',
    ],
  ])('reads %s from the API', async (_name, ask, url) => {
    const get = vi.spyOn(api, 'get').mockResolvedValue('answer')

    await expect(ask()).resolves.toBe('answer')
    expect(get).toHaveBeenCalledExactlyOnceWith(url)
  })

  it.each([true, false])('writes the issued mark %s to the API', async (issued) => {
    const put = vi.spyOn(api, 'put').mockResolvedValue('row')

    await expect(setFinanceInvoiceIssued('c-1', '2026-11', 2, issued)).resolves.toBe('row')
    expect(put).toHaveBeenCalledExactlyOnceWith(INVOICE, { issued })
  })
})

describe('the demo invoices', () => {
  beforeEach(() => {
    vi.stubGlobal('__FINANCE_DEMO__', true)
  })

  it('asks the API nothing', async () => {
    const get = vi.spyOn(api, 'get')
    const put = vi.spyOn(api, 'put')

    await getFinanceInvoices('2026-10', 1)
    await getFinanceInvoice('demo-company-1', '2026-10', 1)
    await setFinanceInvoiceIssued('demo-company-1', '2026-07', 1, true)
    await getFinanceAccruals('2026-10')

    expect([get.mock.calls, put.mock.calls]).toEqual([[], []])
  })

  it.each([
    // The month before: both halves over.
    ['2026-10', '2026-11-15T12:00:00Z'],
    // The current month, its second half not begun.
    ['2026-11', '2026-11-07T12:00:00Z'],
    // The current month, both halves begun.
    ['2026-11', '2026-11-20T12:00:00Z'],
    ['2026-06', '2026-11-15T12:00:00Z'],
  ])('the halves of %s (seen %s) add up to the companies of the report', async (month, now) => {
    vi.setSystemTime(new Date(now))

    const halves = [await getFinanceInvoices(month, 1), await getFinanceInvoices(month, 2)]
    const b2b = (await getFinanceMonthReport(month)).segments[0]

    // An event stands for some of the sessions of the report.
    const billed = (h: (typeof halves)[number]) =>
      h.total_sessions + h.total_events * DEMO_EVENT_SESSIONS
    expect(total(halves.map(billed))).toBe(b2b?.sessions)
    expect(total(halves.map((h) => h.total_amount_cents))).toBe(b2b?.revenue_cents)
    for (const half of halves) {
      expect(total(half.items.map((row) => row.amount_cents ?? 0))).toBe(half.total_amount_cents)
    }
  })

  it('every sum can be checked against its lines, none of them in the future', async () => {
    const month = '2026-11'
    const { items, period_start, period_end } = await getFinanceInvoices(month, 1)

    for (const row of items) {
      const invoice = await getFinanceInvoice(row.company_id, month, 1)
      expect(invoice.lines).toHaveLength(row.sessions)
      expect(invoice.event_lines).toHaveLength(row.events)
      const events = total(invoice.event_lines.map((l) => l.price_cents ?? 0))
      expect(events).toBe(row.events_amount_cents)
      expect(total(invoice.lines.map((l) => l.price_cents ?? 0)) + events).toBe(row.amount_cents)
      expect(total(Object.values(invoice.counts))).toBe(row.sessions)
      for (const line of [...invoice.lines, ...invoice.event_lines]) {
        const day = line.scheduled_at.slice(0, 10)
        expect(day >= period_start && day <= period_end).toBe(true)
        expect(Date.parse(line.scheduled_at)).toBeLessThan(Date.now())
      }
    }
  })

  it('bills one company an event beside its sessions', async () => {
    const { items, total_events } = await getFinanceInvoices('2026-10', 1)

    expect(items.map((row) => row.events)).toEqual([0, 0, 1, 0])
    expect(total_events).toBe(1)
  })

  it('shows nothing in a half that has not begun', async () => {
    vi.setSystemTime(new Date('2026-11-07T12:00:00Z'))

    expect((await getFinanceInvoices('2026-11', 2)).items).toEqual([])
  })

  it.each<[string, string, FinanceHalf, string[]]>([
    ['2026-11-07T12:00:00Z', '2026-11', 1, ['open', 'open', 'open', 'open']],
    ['2026-11-07T12:00:00Z', '2026-10', 2, ['due', 'due', 'issued', 'issued']],
    ['2026-11-20T12:00:00Z', '2026-11', 1, ['due', 'due', 'issued', 'issued']],
    ['2026-11-20T12:00:00Z', '2026-10', 2, ['issued', 'issued', 'issued', 'issued']],
    ['2026-11-20T12:00:00Z', '2026-11', 2, ['open', 'open', 'open', 'open']],
  ])('on %s the invoices of %s, half %d, stand at %j', async (now, month, half, statuses) => {
    vi.setSystemTime(new Date(now))

    const { items } = await getFinanceInvoices(month, half)

    expect(items.map((row) => row.status)).toEqual(statuses)
    expect(items.map((row) => row.issued_at === null)).toEqual(
      statuses.map((status) => status !== 'issued'),
    )
  })

  it('keeps the issued mark, and takes it back', async () => {
    const status = async () => (await getFinanceInvoices('2026-08', 1)).items[0]?.status

    await setFinanceInvoiceIssued('demo-company-1', '2026-08', 1, false)
    expect(await status()).toBe('due')

    const row = await setFinanceInvoiceIssued('demo-company-1', '2026-08', 1, true)
    expect([row.status, await status()]).toEqual(['issued', 'issued'])
  })

  it('has nothing for a month outside its half year', async () => {
    const empty = await getFinanceInvoices('2026-05', 1)

    expect([empty.items, empty.total_sessions, empty.total_amount_cents]).toEqual([[], 0, 0])
  })
})

describe('the demo accruals', () => {
  beforeEach(() => {
    vi.stubGlobal('__FINANCE_DEMO__', true)
  })

  it.each(['2026-11', '2026-10', '2026-09', '2026-08', '2026-07', '2026-06'])(
    '%s adds up to the fees and the sessions of the report',
    async (month) => {
      const { items, totals } = await getFinanceAccruals(month)
      const report = await getFinanceMonthReport(month)

      expect(totals.accrued_cents).toBe(report.master_costs_cents)
      expect(totals.payable_sessions).toBe(report.billable_sessions)
      expect(totals.late_cancel_and_no_show).toBe(report.late_cancel_and_no_show_sessions)
      expect(total(items.map((row) => row.accrued_cents ?? 0))).toBe(totals.accrued_cents)
      expect(total(items.map((row) => row.payable_sessions))).toBe(totals.payable_sessions)
      expect(total(items.map((row) => row.events))).toBe(totals.events)
      expect(totals.masters).toBe(items.length)
      // The master with a changed rate takes the rest: it must still look like a rate.
      for (const row of items.filter((r) => r.events === 0)) {
        expect((row.accrued_cents ?? 0) / row.payable_sessions).toBeGreaterThan(700_00)
        expect((row.accrued_cents ?? 0) / row.payable_sessions).toBeLessThan(1600_00)
      }
    },
  )

  it("pays an event at its own rate, outside the sessions' average", async () => {
    const { items, totals } = await getFinanceAccruals('2026-10')
    const [first] = items

    expect([totals.events, first?.events]).toEqual([1, 1])
    // 3000 for the event beside the rate of each session.
    expect(first?.accrued_cents).toBe(
      (first?.rate_cents ?? 0) * (first?.payable_sessions ?? 0) + 3000_00,
    )
    expect(totals.average_rate_cents).toBe(
      Math.floor(((totals.accrued_cents ?? 0) - 3000_00) / totals.payable_sessions),
    )
  })

  it('has nothing for a month outside its half year', async () => {
    const empty = await getFinanceAccruals('2026-05')

    expect(empty.items).toEqual([])
    expect([empty.totals.accrued_cents, empty.totals.average_rate_cents]).toEqual([0, null])
  })
})

describe('getFinanceMonthReport', () => {
  it('answers a demo build with hryvnia figures that hang together', async () => {
    vi.stubGlobal('__FINANCE_DEMO__', true)
    // BE-295: the demo's currency was a fixed UAH; it is the instance's now,
    // so a hryvnia instance is what makes these hryvnia figures.
    applyInstanceConfig({ currency: 'uah' })

    const report = await getFinanceMonthReport('2026-11')

    expect(report.currency).toBe('uah')
    expect(report.segments.map((s) => s.segment)).toEqual(['b2b', 'b2c'])
    expect(total(report.segments.map((s) => s.revenue_cents))).toBe(report.revenue_cents)
    const b2c = report.segments[1]
    expect(total(b2c?.service_kinds.map((k) => k.revenue_cents) ?? [])).toBe(b2c?.revenue_cents)
    expect(total(report.segments.map((s) => s.sessions))).toBe(report.billable_sessions)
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

  it('leaves a month outside its half year at zero, with nothing to compare with', async () => {
    vi.stubGlobal('__FINANCE_DEMO__', true)

    const report = await getFinanceMonthReport('2026-05')

    expect(report.segments.map((s) => [s.segment, s.revenue_cents, s.service_kinds])).toEqual([
      ['b2b', 0, []],
      ['b2c', 0, []],
    ])
    expect([report.revenue_cents, report.billable_sessions]).toEqual([0, 0])
    expect([report.revenue_change_pct, report.margin_share_pct]).toEqual([null, null])
  })
})

describe("the demos' catalogs are the instance's own (FE-374, BE-318)", () => {
  beforeEach(() => {
    vi.stubGlobal('__FINANCE_DEMO__', true)
  })

  const b2cLines = async () => (await getFinanceMonthReport('2026-11')).segments[1]

  it('the report splits by the first four service kinds of the catalog', async () => {
    const b2c = await b2cLines()

    expect(b2c?.service_kinds.map((k) => [k.service_kind, k.label])).toEqual([
      ['kind_0', 'Консультация'],
      ['kind_1', 'Вебинар'],
      ['kind_2', 'Группа'],
      ['kind_3', 'Тренинг'],
    ])
  })

  it.each([
    [2, ['Консультация', 'Вебинар', 'Без вида услуги']],
    // With no catalog the one line has no kind, as the API's.
    [0, [null]],
  ])('a catalog of %d keeps the lines adding up to the segment', async (count, labels) => {
    vi.mocked(serviceKindsApi.getActiveServiceKinds).mockResolvedValue(kindCatalog(count))

    const b2c = await b2cLines()

    expect(b2c?.service_kinds.map((k) => k.label)).toEqual(labels)
    expect(total(b2c?.service_kinds.map((k) => k.revenue_cents) ?? [])).toBe(b2c?.revenue_cents)
    expect(total(b2c?.service_kinds.map((k) => k.sessions) ?? [])).toBe(b2c?.sessions)
  })

  it.each([
    [2, ['Медитация', 'Йога']],
    [0, []],
  ])('the masters of a catalog of %d hold only its directions', async (rows, labels) => {
    vi.mocked(taxonomyApi.getActiveTaxonomy).mockResolvedValue(catalogOf(...ROWS.slice(0, rows)))

    const { items } = await getFinanceAccruals('2026-11')

    expect([...new Set(items.flatMap((row) => row.methods))].sort()).toEqual([...labels].sort())
    for (const row of items) expect(new Set(row.methods).size).toBe(row.methods.length)
  })
})

describe('the build matrix probe', () => {
  it('looks for a string every demo module really carries', () => {
    const folder = join(process.cwd(), 'src/components/console/finance')
    // The held payments' demo has its own probe (api/velpayHeldFacts.test.ts).
    const demos = readdirSync(folder).filter(
      (name) => name.endsWith('Demo.ts') && name !== 'financeHeldDemo.ts',
    )

    expect(demos.sort()).toEqual([
      'financeAccrualsDemo.ts',
      'financeCompaniesDemo.ts',
      'financeInvoicesDemo.ts',
      'financeReportsDemo.ts',
    ])
    for (const name of demos) {
      const markers: string[] =
        name === 'financeCompaniesDemo.ts' ? [COMPANIES_DEMO_MARKER] : FINANCE_DEMO_MARKERS
      const source = readFileSync(join(folder, name), 'utf8')
      expect(
        markers.some((m) => source.includes(m)),
        name,
      ).toBe(true)
    }
  })
})
