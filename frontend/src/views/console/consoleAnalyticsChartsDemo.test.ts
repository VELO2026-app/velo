// =============================================================================
// VELO Frontend -- the analytics charts of a demo build (FE-271, BE-255)
// =============================================================================
//
// The trend on each metric card, the participant's path and the table by
// direction, and that a normal build shows none of it. The data layers are
// mocked (@/api/admin, @/api/adminCharts); the invented series are checked at
// the end. The metrics themselves are ConsoleAnalyticsView.test.ts.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import { createMemoryHistory, createRouter, type Router } from 'vue-router'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { PiniaColada, useQueryCache } from '@pinia/colada'
import { coladaOptions } from '@/composables/queries/setup'
import ConsoleAnalyticsView from '@/views/console/ConsoleAnalyticsView.vue'
import * as adminApi from '@/api/admin'
import * as chartsApi from '@/api/adminCharts'
import * as taxonomyApi from '@/api/taxonomy'
import { demoAnalyticsCharts } from '@/components/console/overview/chartsDemo'
import type { AdminStatsOverviewResponse } from '@/api/types'
// The lazy pieces of a demo build, loaded up front: a wait must not include
// their first transform.
import '@/components/console/overview/AnalyticsCharts.vue'
import '@/components/console/overview/Sparkline.vue'

vi.mock('@/api/admin')
vi.mock('@/api/adminCharts')
vi.mock('@/api/taxonomy')

const toastError = vi.fn()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: toastError, info: vi.fn(), success: vi.fn() }),
}))

const options = vi.hoisted(() => ({ payments: true }))
vi.mock('@/platform/instance', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/platform/instance')>()),
  isOptionEnabled: (name: string) => (name === 'payments' ? options.payments : true),
}))

const CHARTS: chartsApi.AnalyticsCharts = {
  trend: { checkin: [70, 74, 78], feedback: [70, 68, 65], return: [42, 42, 42] },
  journey: [
    { step: 'opened', count: 1412, share_pct: 100 },
    { step: 'booked', count: 980, share_pct: 69 },
    { step: 'attended', count: 812, share_pct: 58 },
    { step: 'repeated', count: 341, share_pct: 24 },
    { step: 'paid', count: 296, share_pct: 21 },
  ],
  directions: [
    {
      direction_id: 'd1',
      label: 'Медитация',
      value: 'custom_1',
      practices: 1214,
      checkin_rate_pct: 82,
      feedback_rate_pct: 68,
      return_rate_pct: 47,
      average_score: 8.5,
    },
    {
      direction_id: 'd2',
      label: 'Йога',
      value: 'custom_2',
      practices: 8,
      checkin_rate_pct: 76,
      feedback_rate_pct: 61,
      return_rate_pct: 44,
      average_score: null,
    },
  ],
}

let app: App | null = null
let host: HTMLElement | null = null
let router: Router
let pinia: Pinia

async function flush(): Promise<void> {
  for (let n = 0; n < 6; n++) await nextTick()
  await new Promise((resolve) => setTimeout(resolve, 0))
  for (let n = 0; n < 3; n++) await nextTick()
}

async function mount(url = '/admin/analytics'): Promise<void> {
  router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/admin/analytics', name: 'console-analytics', component: { render: () => null } },
    ],
  })
  await router.push(url)
  await router.isReady()
  host = document.createElement('div')
  document.body.appendChild(host)
  pinia = createPinia()
  setActivePinia(pinia)
  app = createApp(ConsoleAnalyticsView)
    .use(createTestI18n())
    .use(router)
    .use(pinia)
    .use(PiniaColada, coladaOptions)
  app.mount(host)
  await vi.dynamicImportSettled()
  await flush()
}

const text = (el: Element | null | undefined): string =>
  el?.textContent?.replace(/\s+/g, ' ').trim() ?? ''
const testid = (id: string): HTMLElement | null =>
  host?.querySelector<HTMLElement>(`[data-testid="${id}"]`) ?? null
const sparkline = (metric: string): SVGElement | null =>
  testid(`metric-${metric}`)?.querySelector<SVGElement>('[data-testid="sparkline"]') ?? null
const journey = (): string[] =>
  Array.from(host?.querySelectorAll('[data-testid="journey-step"]') ?? [], (step) =>
    Array.from(step.querySelectorAll('.journey__line > span > span, .journey__line > span'))
      .filter((el) => el.children.length === 0)
      .map(text)
      .join(' | '),
  )
const rows = (): string[][] =>
  Array.from(host?.querySelectorAll('[data-testid="console-table-row"]') ?? [], (row) =>
    Array.from(row.querySelectorAll('[role="cell"]'), text),
  )

async function refetch(): Promise<void> {
  await useQueryCache(pinia)
    .invalidateQueries({ key: ['admin', 'charts'] })
    .catch(() => {})
  await flush()
}

beforeEach(() => {
  options.payments = true
  toastError.mockReset()
  vi.mocked(adminApi.getCheckinMetric)
    .mockReset()
    .mockReturnValue(new Promise(() => {}))
  vi.mocked(adminApi.getFeedbackMetric)
    .mockReset()
    .mockReturnValue(new Promise(() => {}))
  vi.mocked(adminApi.getReturnMetric)
    .mockReset()
    .mockReturnValue(new Promise(() => {}))
  vi.mocked(adminApi.getAdminStatsOverview)
    .mockReset()
    .mockReturnValue(new Promise(() => {}))
  vi.mocked(chartsApi.getAnalyticsCharts).mockReset().mockResolvedValue(CHARTS)
})

afterEach(() => {
  app?.unmount()
  host?.remove()
  app = null
  host = null
  vi.unstubAllGlobals()
})

describe('a normal build', () => {
  it('draws no charts and asks for none', async () => {
    await mount()

    expect(testid('analytics-charts')).toBeNull()
    expect(testid('charts-demo-badge')).toBeNull()
    expect(sparkline('checkin')).toBeNull()
    expect(chartsApi.getAnalyticsCharts).not.toHaveBeenCalled()
  })
})

describe('a demo build', () => {
  beforeEach(() => {
    vi.stubGlobal('__FINANCE_DEMO__', true)
  })

  it('draws a trend on each card, marked as demo data', async () => {
    await mount()

    expect(text(testid('charts-demo-badge'))).toBe('Графики — демо-данные')
    expect(sparkline('checkin')?.getAttribute('aria-label')).toBe('По периодам: 70%, 74%, 78%')
    expect(sparkline('checkin')?.getAttribute('class')).toContain('sparkline--up')
    expect(sparkline('feedback')?.getAttribute('class')).toContain('sparkline--down')
    expect(sparkline('return')?.getAttribute('class')).toContain('sparkline--flat')
    // The highest value of a line sits above its lowest; a flat one runs level.
    const heights = (metric: string): number[] =>
      Array.from(sparkline(metric)?.querySelectorAll('circle') ?? [], (dot) =>
        Number(dot.getAttribute('cy')),
      )
    expect(heights('checkin')).toEqual([51, 28, 5])
    expect(heights('return')).toEqual([28, 28, 28])
    expect(sparkline('checkin')?.querySelector('title')?.textContent).toBe('70%')
  })

  it("draws the participant's path and the directions", async () => {
    await mount()

    expect(journey()).toEqual([
      'Открыли приложение | 1 412 | 100%',
      'Записались на практику | 980 | 69%',
      'Пришли | 812 | 58%',
      'Пришли повторно | 341 | 24%',
      'Оплатили | 296 | 21%',
    ])
    expect(rows()).toEqual([
      ['Медитация', '1 214', '82%', '68%', '47%', '8.5'],
      ['Йога', '8', '76%', '61%', '44%', '—'],
    ])
  })

  it('ends the path at the return where the instance takes no payments', async () => {
    options.payments = false
    await mount()

    expect(journey()).toHaveLength(4)
    expect(journey().at(-1)).toBe('Пришли повторно | 341 | 24%')
  })

  it('asks for the window on screen', async () => {
    await mount('/admin/analytics?period=month&offset=-1')

    expect(chartsApi.getAnalyticsCharts).toHaveBeenCalledWith('month', -1)

    await router.replace({ query: {} })
    await flush()

    expect(chartsApi.getAnalyticsCharts).toHaveBeenLastCalledWith('week', 0)
  })

  it('offers a retry when the first read fails', async () => {
    vi.mocked(chartsApi.getAnalyticsCharts).mockRejectedValueOnce(new Error('down'))
    await mount()
    expect(text(testid('analytics-charts'))).toContain('Не удалось загрузить графики')
    expect(sparkline('checkin')).toBeNull()
    expect(toastError).not.toHaveBeenCalled()

    testid('analytics-charts')?.querySelector('button')?.click()
    await flush()

    expect(journey()).toHaveLength(5)
  })

  it('keeps the charts when a refetch fails, and says so once', async () => {
    await mount()
    vi.mocked(chartsApi.getAnalyticsCharts).mockRejectedValue(new Error('down'))

    await refetch()
    await refetch()

    expect(journey()).toHaveLength(5)
    expect(toastError).toHaveBeenCalledTimes(1)
  })
})

describe('the invented series', () => {
  const overview = (over: Partial<AdminStatsOverviewResponse>): AdminStatsOverviewResponse =>
    ({
      checkin_rate_pct: 78,
      checkin_rate_delta: 4,
      feedback_rate_pct: 65,
      feedback_rate_delta: -2,
      return_rate_pct: 42,
      return_rate_delta: null,
      ...over,
    }) as AdminStatsOverviewResponse
  const direction = (n: number, active = true): taxonomyApi.AdminTaxonomyDirectionItem => ({
    id: `d${n}`,
    value: `custom_${n}`,
    label: `Direction ${n}`,
    description: '',
    display_order: n,
    is_active: active,
    source: 'seed',
    practices_count: 0,
    masters_count: 0,
  })

  beforeEach(() => {
    vi.mocked(adminApi.getAdminStatsOverview).mockResolvedValue(overview({}))
    vi.mocked(taxonomyApi.getFullTaxonomy).mockResolvedValue({
      directions: [direction(1, false), ...[2, 3, 4, 5, 6, 7, 8].map((n) => direction(n))],
    })
  })

  it('end in the rate and the change the overview answers', async () => {
    const { trend } = await demoAnalyticsCharts('week', 0)

    expect(trend.checkin).toHaveLength(8)
    expect(trend.checkin.slice(-2)).toEqual([74, 78])
    expect(trend.feedback.slice(-2)).toEqual([67, 65])
    expect(trend.return.slice(-2)).toEqual([42, 42])
    // A metric that fell started higher than it ends; one that rose, lower.
    expect(trend.feedback[0]).toBeGreaterThan(65)
    expect(trend.checkin[0]).toBeLessThan(78)
  })

  it('stay within percentages', async () => {
    vi.mocked(adminApi.getAdminStatsOverview).mockResolvedValue(
      overview({ checkin_rate_pct: 100, checkin_rate_delta: -50, return_rate_pct: 0 }),
    )

    const { trend } = await demoAnalyticsCharts('week', 0)

    const all = [...trend.checkin, ...trend.return]
    expect(Math.max(...all)).toBeLessThanOrEqual(100)
    expect(Math.min(...all)).toBeGreaterThanOrEqual(0)
  })

  it("take the catalog's open directions, the busiest first", async () => {
    const { directions, journey: steps } = await demoAnalyticsCharts('month', -2)

    expect(directions).toHaveLength(6)
    expect(directions.map((d) => d.direction_id)).not.toContain('d1')
    const practices = directions.map((d) => d.practices)
    expect(practices).toEqual([...practices].sort((a, b) => b - a))
    expect(steps.map((s) => s.step)).toEqual(['opened', 'booked', 'attended', 'repeated', 'paid'])
    expect(steps.map((s) => s.count)).toEqual([...steps.map((s) => s.count)].sort((a, b) => b - a))
  })
})
