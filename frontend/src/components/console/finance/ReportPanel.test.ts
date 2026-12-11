// =============================================================================
// VELO Frontend -- ReportPanel tests (FE-353)
// =============================================================================
//
// What the month report owns: it writes the data layer's figures as they come
// (in the data's currency, adding nothing up), says what leaves them
// incomplete, keeps the month in the URL, and has its loading, error, empty and
// background-refetch states. Which tabs show it is ConsoleFinanceView.test.ts;
// the route it asks and the invented figures of the demo are
// api/financeReports.test.ts. The seam mocked is @/api/financeReports.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import { createMemoryHistory, createRouter, type Router } from 'vue-router'
import { createPinia, setActivePinia } from 'pinia'
import { PiniaColada } from '@pinia/colada'
import { coladaOptions } from '@/composables/queries/setup'
import ReportPanel from '@/components/console/finance/ReportPanel.vue'
import * as reportsApi from '@/api/financeReports'
import type { KindFigures, MonthReport, SegmentFigures } from '@/api/types'
import { useAuthStore } from '@/stores/auth'

vi.mock('@/api/financeReports')

const toastError = vi.fn()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: toastError, success: vi.fn(), info: vi.fn() }),
}))

// The file is written elsewhere (excelFile.test.ts): here, which one a button saves.
const saveExcel = vi.hoisted(() => vi.fn())
vi.mock('@/components/console/finance/excelFile', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/console/finance/excelFile')>()),
  saveExcel,
}))
const reportError = vi.hoisted(() => vi.fn())
vi.mock('@/platform/error-reporter', () => ({ reportError }))

function kind(
  service_kind: string | null,
  label: string | null,
  over: Partial<KindFigures> = {},
): KindFigures {
  return {
    service_kind,
    label,
    sessions: 0,
    revenue_cents: 0,
    share_pct: null,
    change_pct: null,
    ...over,
  }
}

function segment(name: 'b2b' | 'b2c', over: Partial<SegmentFigures> = {}): SegmentFigures {
  return {
    segment: name,
    sessions: 0,
    events: 0,
    revenue_cents: 0,
    share_pct: null,
    change_pct: null,
    service_kinds: [],
    ...over,
  }
}

/**
 * Figures that do not add up on purpose: the totals are not the sum of the
 * lines, so a screen that computed them itself would show other numbers.
 */
function report(over: Partial<MonthReport> = {}): MonthReport {
  return {
    month: '2026-11',
    currency: 'PLN',
    segments: [
      segment('b2b', { sessions: 11, revenue_cents: 100_00, share_pct: 37, change_pct: 18 }),
      segment('b2c', {
        sessions: 22,
        revenue_cents: 200_00,
        share_pct: 63,
        service_kinds: [
          kind('webinar', 'Вебинары', {
            sessions: 5,
            revenue_cents: 50_50,
            share_pct: 7,
            change_pct: -4,
          }),
          // Money with no billable session: a paid booking of a company event.
          kind('training', 'Тренинги', { revenue_cents: 9_00, change_pct: 0 }),
          kind(null, null, { sessions: 1 }),
        ],
      }),
    ],
    revenue_cents: 999_00,
    revenue_change_pct: 12,
    billable_sessions: 77,
    late_cancel_and_no_show_sessions: 2,
    companies_without_price: 0,
    master_costs_cents: 400_00,
    masters_without_rate: 0,
    master_costs_share_pct: 57,
    margin_cents: 111_00,
    margin_share_pct: 43,
    margin_change_pct: 15,
    series: [
      { month: '2026-10', revenue_cents: 500_00, margin_cents: -10_00 },
      { month: '2026-11', revenue_cents: 1000_00, margin_cents: 250_00 },
    ],
    ...over,
  }
}

/** A month with nothing in it, as the API sends it: both segments, at zero. */
function emptyReport(over: Partial<MonthReport> = {}): MonthReport {
  return report({
    series: [{ month: '2026-11', revenue_cents: 0, margin_cents: 0 }],
    segments: [segment('b2b'), segment('b2c')],
    revenue_cents: 0,
    revenue_change_pct: null,
    billable_sessions: 0,
    late_cancel_and_no_show_sessions: 0,
    master_costs_cents: 0,
    master_costs_share_pct: null,
    margin_cents: 0,
    margin_share_pct: null,
    margin_change_pct: null,
    ...over,
  })
}

let app: App | null = null
let host: HTMLElement | null = null
let router: Router

async function flush(): Promise<void> {
  for (let n = 0; n < 6; n++) await nextTick()
  await new Promise((resolve) => setTimeout(resolve, 0))
  await nextTick()
}

async function mount(url = '/admin/finance', timezone = 'Europe/Kyiv'): Promise<void> {
  router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/admin/finance', component: { render: () => null } }],
  })
  await router.push(url)
  await router.isReady()
  host = document.createElement('div')
  document.body.appendChild(host)
  const pinia = createPinia()
  setActivePinia(pinia)
  useAuthStore().user = { timezone } as NonNullable<ReturnType<typeof useAuthStore>['user']>
  app = createApp(ReportPanel)
    .use(createTestI18n())
    .use(router)
    .use(pinia)
    .use(PiniaColada, coladaOptions)
  app.mount(host)
  await flush()
}

function unmount(): void {
  app?.unmount()
  host?.remove()
  app = null
  host = null
}

/** Text with every run of spaces (Intl uses no-break ones) as one space. */
function text(el: Element | null | undefined): string {
  return el?.textContent?.replace(/\s+/g, ' ').trim() ?? ''
}
function tile(id: string): string[] {
  const el = host?.querySelector(`[data-testid="report-tile-${id}"]`)
  return Array.from(el?.querySelectorAll(':scope > span') ?? []).map((span) => text(span))
}
function tableRows(): string[][] {
  return Array.from(host?.querySelectorAll('[data-testid="console-table-row"]') ?? []).map((row) =>
    Array.from(row.querySelectorAll('[role="cell"]')).map((cell) => text(cell)),
  )
}
function gaps(): string[] {
  return Array.from(host?.querySelectorAll('[data-testid="report-gaps"] li') ?? []).map((li) =>
    text(li),
  )
}
function el<T extends HTMLElement>(testid: string): T {
  const found = host?.querySelector<T>(`[data-testid="${testid}"]`)
  if (!found) throw new Error(`no ${testid}`)
  return found
}
function button(label: string): HTMLButtonElement | undefined {
  return Array.from(host?.querySelectorAll('button') ?? []).find((b) => text(b) === label)
}
function askedMonths(): string[] {
  return vi.mocked(reportsApi.getFinanceMonthReport).mock.calls.map(([month]) => month)
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-11-15T12:00:00Z'))
  toastError.mockReset()
  reportError.mockReset()
  saveExcel.mockReset().mockResolvedValue(undefined)
  vi.mocked(reportsApi.getFinanceMonthReport).mockReset().mockResolvedValue(report())
})

afterEach(() => {
  unmount()
  vi.useRealTimers()
})

describe('ReportPanel', () => {
  it('writes the figures of the data layer as they come, in its currency', async () => {
    await mount()

    expect(tile('revenue')).toEqual(['Выручка', '999 zł', '+12% к октябрю'])
    expect(tile('costs')).toEqual(['Расходы на мастеров', '400 zł', '57% выручки'])
    expect(tile('margin')).toEqual(['Маржа', '111 zł', '43% выручки'])
    expect(tile('sessions')).toEqual([
      'Оплачиваемых сессий',
      '77',
      'из них 2 поздние отмены и неявки',
    ])
    expect(tableRows()).toEqual([
      ['Компании (B2B)', '11', '100 zł', '37%', '+18%'],
      ['Частные клиенты (B2C)', '22', '200 zł', '63%', '—'],
      ['Вебинары', '5', '50,50 zł', '7%', '−4%'],
      ['Тренинги', '0', '9 zł', '—', '0%'],
      ['Без вида услуги', '1', '0 zł', '—', '—'],
      ['Итого выручка', '77', '999 zł', '', '+12%'],
      ['Расходы на мастеров', '', '−400 zł', '', ''],
      ['Маржа', '', '111 zł', '', '+15%'],
    ])
    expect(text(host?.querySelector('.console-table__row--head'))).toContain('К октябрю')
    expect(gaps()).toEqual([])
    expect(host?.querySelector('[data-testid="report-gaps"]')).toBeNull()
  })

  it('counts the company events apart, under the companies line', async () => {
    vi.mocked(reportsApi.getFinanceMonthReport).mockResolvedValue(
      report({
        segments: [segment('b2b', { sessions: 11, events: 2 }), segment('b2c', { sessions: 3 })],
      }),
    )
    await mount()

    expect(tableRows().map((row) => row.slice(0, 2))).toEqual([
      ['Компании (B2B)2 мероприятия', '11'],
      ['Частные клиенты (B2C)', '3'],
      ['Итого выручка', '77'],
      ['Расходы на мастеров', ''],
      ['Маржа', ''],
    ])
  })

  it('does not split a segment by one line without a kind: an instance with no catalog', async () => {
    vi.mocked(reportsApi.getFinanceMonthReport).mockResolvedValue(
      report({
        segments: [
          segment('b2b'),
          segment('b2c', { sessions: 3, service_kinds: [kind(null, null, { sessions: 3 })] }),
        ],
      }),
    )
    await mount()

    expect(tableRows().map((row) => row[0])).toEqual([
      'Компании (B2B)',
      'Частные клиенты (B2C)',
      'Итого выручка',
      'Расходы на мастеров',
      'Маржа',
    ])
  })

  it.each([
    [{ companies_without_price: 1 }, ['Без цены: 1 компания. Выручка неполная.']],
    [{ masters_without_rate: 5 }, ['Без ставки: 5 мастеров. Расходы и маржа неполные.']],
    [
      { companies_without_price: 2, masters_without_rate: 1 },
      [
        'Без цены: 2 компании. Выручка неполная.',
        'Без ставки: 1 мастер. Расходы и маржа неполные.',
      ],
    ],
  ])('says what leaves the figures incomplete (%o)', async (over, lines) => {
    vi.mocked(reportsApi.getFinanceMonthReport).mockResolvedValue(report(over))
    await mount()

    expect(gaps()).toEqual(lines)
  })

  it('colours a change by its direction', async () => {
    await mount()

    const classes = Array.from(host?.querySelectorAll('.finance-report__change') ?? []).map((c) =>
      c.className.replace(/.*finance-report__change--(\w+).*/, '$1'),
    )
    // B2B, B2C (no figure), webinars, trainings, no kind, total, margin.
    expect(classes).toEqual(['up', 'flat', 'down', 'flat', 'flat', 'up', 'up'])
  })

  it.each([
    [111_00, 'gain'],
    [-111_00, 'loss'],
    [0, null],
  ])('colours the margin by its sign (%s)', async (margin_cents, tone) => {
    vi.mocked(reportsApi.getFinanceMonthReport).mockResolvedValue(report({ margin_cents }))
    await mount()

    // The tile's amount, then the label and the amount of the table's margin row.
    const marks = [
      host?.querySelector('[data-testid="report-tile-margin"] .finance-tiles__value'),
      ...Array.from(host?.querySelectorAll('.finance-report__cell--margin') ?? []).filter((cell) =>
        cell.textContent?.trim(),
      ),
    ].map((el) => /--(gain|loss)\b/.exec(el?.className ?? '')?.[1] ?? null)
    expect(marks).toEqual([tone, tone, tone])
  })

  it('writes a loss as a share with the minus sign of the amounts', async () => {
    vi.mocked(reportsApi.getFinanceMonthReport).mockResolvedValue(
      report({ margin_cents: -50_00, margin_share_pct: -5 }),
    )
    await mount()

    expect(tile('margin')).toEqual(['Маржа', '−50 zł', '−5% выручки'])
  })

  it('January compares with December', async () => {
    await mount('/admin/finance?month=2026-01')

    expect(tile('revenue')[2]).toBe('+12% к декабрю')
  })

  it('the chart says each month in words and draws no bar for a negative margin', async () => {
    await mount()

    const columns = Array.from(
      host?.querySelectorAll<HTMLElement>('[data-testid="months-chart-col"]') ?? [],
    )
    expect(columns.map((c) => text(c.querySelector('.velo-sr-only')))).toEqual([
      'Октябрь 2026: выручка 500 zł, маржа −10 zł',
      'Ноябрь 2026: выручка 1 000 zł, маржа 250 zł',
    ])
    const bars = columns.map((c) =>
      Array.from(c.querySelectorAll<HTMLElement>('.months-chart__bar')).map((b) => b.style.height),
    )
    expect(bars).toEqual([
      ['50%', '0%'],
      ['100%', '25%'],
    ])
  })

  describe('the Excel button', () => {
    const excel = () => button('Выгрузить в Excel') as HTMLButtonElement
    const saved = () => saveExcel.mock.calls.map(([sheet]) => (sheet as { name: string }).name)

    it('is off while the month loads, then saves the file of the month on screen', async () => {
      let answer: (value: MonthReport) => void = () => {}
      vi.mocked(reportsApi.getFinanceMonthReport).mockReturnValue(
        new Promise((resolve) => (answer = resolve)),
      )
      await mount('/admin/finance?month=2026-10')
      expect(excel().disabled).toBe(true)

      answer(report({ month: '2026-10' }))
      await flush()
      excel().click()
      await flush()

      expect(saved()).toEqual(['Отчёт за месяц 2026-10'])
      expect(toastError).not.toHaveBeenCalled()
    })

    it('saves once for two clicks in a row', async () => {
      await mount()

      excel().click()
      excel().click()
      await flush()

      expect(saveExcel).toHaveBeenCalledTimes(1)
    })

    it('tells and reports a failure, and can be clicked again', async () => {
      const failure = new Error('no chunk')
      saveExcel.mockRejectedValueOnce(failure)
      await mount()

      excel().click()
      await flush()

      expect(toastError).toHaveBeenCalledWith('Не удалось выгрузить файл')
      expect(reportError).toHaveBeenCalledWith(failure, {
        source: 'action',
        info: 'finance export',
      })
      excel().click()
      await flush()
      expect(saveExcel).toHaveBeenCalledTimes(2)
    })
  })

  describe('the month', () => {
    it('rides the URL: back asks for the month before, forward ends at the current one', async () => {
      await mount('/admin/finance?tab=report')

      expect(askedMonths()).toEqual(['2026-11'])
      expect(text(el('period-range'))).toBe('Ноябрь 2026')
      expect(el<HTMLButtonElement>('stepper-next').disabled).toBe(true)

      el('stepper-prev').click()
      await flush()
      expect(router.currentRoute.value.query).toEqual({ tab: 'report', month: '2026-10' })
      expect(askedMonths()).toEqual(['2026-11', '2026-10'])
      expect(el<HTMLButtonElement>('stepper-next').disabled).toBe(false)

      el('stepper-next').click()
      await flush()
      expect(router.currentRoute.value.query).toEqual({ tab: 'report' })
      expect(text(el('period-range'))).toBe('Ноябрь 2026')
    })

    it('opens the month of a kept link', async () => {
      await mount('/admin/finance?month=2026-08')

      expect(askedMonths()).toEqual(['2026-08'])
    })

    it.each(['2027-01', '2025-13', 'november'])(
      'a month the URL cannot mean (%s) is the current one',
      async (month) => {
        await mount(`/admin/finance?month=${month}`)

        expect(askedMonths()).toEqual(['2026-11'])
      },
    )

    it('the current month is the one in the admin time zone', async () => {
      // 14 hours ahead of UTC: already November there.
      vi.setSystemTime(new Date('2026-10-31T12:00:00Z'))
      await mount('/admin/finance', 'Pacific/Kiritimati')

      expect(askedMonths()).toEqual(['2026-11'])
    })
  })

  it('a month with nothing in it keeps its zero figures and says so', async () => {
    vi.mocked(reportsApi.getFinanceMonthReport).mockResolvedValue(emptyReport())
    await mount()

    expect(tile('revenue')).toEqual(['Выручка', '0 zł'])
    expect(tile('costs')).toEqual(['Расходы на мастеров', '0 zł'])
    expect(tableRows()).toEqual([])
    expect(text(host?.querySelector('.console-table__empty'))).toBe(
      'За этот месяц нет оплачиваемых сессий',
    )
    const bars = Array.from(host?.querySelectorAll<HTMLElement>('.months-chart__bar') ?? [])
    expect(bars.map((b) => b.style.height)).toEqual(['0%', '0%'])
  })

  // Any one figure alone makes the month worth its table.
  it.each([
    ['sessions', { billable_sessions: 1 }],
    ['money paid with no session', { revenue_cents: 5_00 }],
    ['fees with no revenue', { master_costs_cents: 5_00 }],
    ['an event with no price', { segments: [segment('b2b', { events: 1 }), segment('b2c')] }],
  ])('a month with only %s has its table', async (_name, over) => {
    vi.mocked(reportsApi.getFinanceMonthReport).mockResolvedValue(emptyReport(over))
    await mount()

    expect(tableRows()).toHaveLength(5)
  })

  it('a failed read offers a retry that reads again', async () => {
    vi.mocked(reportsApi.getFinanceMonthReport).mockRejectedValueOnce(new Error('down'))
    await mount()

    expect(host?.querySelector('[data-testid="report-tile-revenue"]')).toBeNull()
    button('Повторить')?.click()
    await flush()

    expect(tile('revenue')[1]).toBe('999 zł')
  })

  it('a refetch on return keeps the figures; a failed one is told once', async () => {
    await mount()
    vi.mocked(reportsApi.getFinanceMonthReport).mockRejectedValue(new Error('down'))

    for (let n = 0; n < 2; n++) {
      document.dispatchEvent(new Event('visibilitychange'))
      await flush()
    }

    expect(askedMonths().length).toBeGreaterThan(1)
    expect(tile('revenue')[1]).toBe('999 zł')
    expect(toastError).toHaveBeenCalledTimes(1)
  })
})
