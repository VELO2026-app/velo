// =============================================================================
// VELO Frontend -- ReportPanel tests (FE-353)
// =============================================================================
//
// What the month report owns: it writes the data layer's figures as they come
// (in the data's currency, adding nothing up), keeps the month in the URL, and
// has its loading, error, empty and background-refetch states. Which builds
// and tabs show it is ConsoleFinanceView.test.ts; the invented figures of the
// demo are api/financeReports.test.ts. The seam mocked is @/api/financeReports.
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
import type { FinanceMonthReport } from '@/api/financeReports'
import { useAuthStore } from '@/stores/auth'

vi.mock('@/api/financeReports')

const toastError = vi.fn()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: toastError, success: vi.fn(), info: vi.fn() }),
}))

/**
 * Figures that do not add up on purpose: the totals are not the sum of the
 * lines, so a screen that computed them itself would show other numbers.
 */
function report(over: Partial<FinanceMonthReport> = {}): FinanceMonthReport {
  return {
    month: '2026-11',
    currency: 'PLN',
    segments: [
      {
        segment: 'b2b',
        sessions: 11,
        revenue_cents: 100_00,
        share_pct: 37,
        change_pct: 18,
        directions: [],
      },
      {
        segment: 'b2c',
        sessions: 22,
        revenue_cents: 200_00,
        share_pct: 63,
        change_pct: null,
        directions: [
          {
            direction: 'webinar',
            label: 'Вебинары',
            sessions: 5,
            revenue_cents: 50_50,
            share_pct: 7,
            change_pct: -4,
          },
          {
            direction: 'training',
            label: 'Тренинги',
            sessions: 0,
            revenue_cents: 0,
            share_pct: null,
            change_pct: 0,
          },
        ],
      },
    ],
    revenue_cents: 999_00,
    revenue_change_pct: 12,
    billable_sessions: 77,
    late_cancel_and_no_show_sessions: 2,
    master_costs_cents: 400_00,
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

function emptyReport(): FinanceMonthReport {
  return report({
    series: [{ month: '2026-11', revenue_cents: 0, margin_cents: 0 }],
    segments: [],
    revenue_cents: 0,
    revenue_change_pct: null,
    billable_sessions: 0,
    late_cancel_and_no_show_sessions: 0,
    master_costs_cents: 0,
    master_costs_share_pct: null,
    margin_cents: 0,
    margin_share_pct: null,
    margin_change_pct: null,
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
      ['Тренинги', '0', '0 zł', '—', '0%'],
      ['Итого выручка', '77', '999 zł', '', '+12%'],
      ['Расходы на мастеров', '', '−400 zł', '', ''],
      ['Маржа', '', '111 zł', '', '+15%'],
    ])
    expect(text(host?.querySelector('.console-table__row--head'))).toContain('К октябрю')
  })

  it('colours a change by its direction', async () => {
    await mount()

    const classes = Array.from(host?.querySelectorAll('.finance-report__change') ?? []).map((c) =>
      c.className.replace(/.*finance-report__change--(\w+).*/, '$1'),
    )
    // B2B, B2C (no figure), webinars, trainings, total, margin.
    expect(classes).toEqual(['up', 'flat', 'down', 'flat', 'up', 'up'])
  })

  it.each([
    [111_00, 'finance-report__margin--gain'],
    [-111_00, 'finance-report__margin--loss'],
    [0, null],
  ])('colours the margin by its sign (%s)', async (margin_cents, tone) => {
    vi.mocked(reportsApi.getFinanceMonthReport).mockResolvedValue(report({ margin_cents }))
    await mount()

    // The tile's amount, then the label and the amount of the table's margin row.
    const marks = [
      host?.querySelector('[data-testid="report-tile-margin"] .finance-report__value'),
      ...Array.from(host?.querySelectorAll('.finance-report__cell--margin') ?? []).filter((cell) =>
        cell.textContent?.trim(),
      ),
    ].map((el) => /finance-report__margin--\w+/.exec(el?.className ?? '')?.[0] ?? null)
    expect(marks).toEqual([tone, tone, tone])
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

  it('the Excel button is off until the backend exports the file', async () => {
    await mount()

    const excel = button('Выгрузить в Excel')
    expect(excel?.disabled).toBe(true)
    const hint = document.getElementById(excel?.getAttribute('aria-describedby') ?? '')
    expect(text(hint)).toBe('Выгрузка в Excel пока недоступна')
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

  it('a month without billable sessions keeps its zero figures and says so', async () => {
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
