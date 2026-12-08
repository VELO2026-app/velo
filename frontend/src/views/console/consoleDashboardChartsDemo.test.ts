// =============================================================================
// VELO Frontend -- the weekly series of a demo dashboard (FE-271, BE-255)
// =============================================================================
//
// The money by week and the activity lines at the end of the dashboard, who may
// see which, and that a normal build shows none of it. The data layers are
// mocked and so are the role's levels; the invented series are checked at the
// end. The dashboard itself is ConsoleDashboardView.test.ts.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { PiniaColada, useQueryCache } from '@pinia/colada'
import { coladaOptions } from '@/composables/queries/setup'
import { adminKeys } from '@/composables/queries/adminKeys'
import { mockRoleLevels } from '@/composables/console/useConsoleAccess.testing'
import { loadMyAdminAccess } from '@/composables/queries/admin'
import ConsoleDashboardView from '@/views/console/ConsoleDashboardView.vue'
import * as accessApi from '@/api/adminAccess'
import * as chartsApi from '@/api/adminCharts'
import { demoDashboardCharts } from '@/components/console/overview/chartsDemo'
import { applyInstanceConfig } from '@/platform/instance'
import { CONSOLE_MODULES } from '@/utils/console/modules'
// The lazy piece of a demo build, loaded up front: a wait must not include its
// first transform.
import '@/components/console/overview/DashboardCharts.vue'

vi.mock('@/api/admin')
// The directions are the server catalog's (FE-374).
vi.mock('@/api/taxonomy', async () => {
  const { TEST_CATALOG: catalog } = await import('@/utils/taxonomy.test.fixture')
  return {
    getActiveTaxonomy: vi.fn(async () => catalog),
    getFullTaxonomy: vi.fn(async () => catalog),
  }
})
vi.mock('@/api/support')
vi.mock('@/api/adminCharts')

const toastError = vi.fn()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: toastError, info: vi.fn(), success: vi.fn() }),
}))

const options = vi.hoisted(() => ({ payments: true }))
vi.mock('@/platform/instance', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/platform/instance')>()),
  isOptionEnabled: (name: string) => (name === 'payments' ? options.payments : true),
}))

const CHARTS: chartsApi.DashboardCharts = {
  currency: 'UAH',
  finance_visible: true,
  money: [
    { week_start: '2026-11-09', paid_cents: 300_000, accrued_cents: 180_000 },
    { week_start: '2026-11-16', paid_cents: 450_000, accrued_cents: 250_000 },
  ],
  activity: [
    { week_start: '2026-11-09', sessions: 50, participants: 200, masters: 0 },
    { week_start: '2026-11-16', sessions: 60, participants: 190, masters: 31 },
  ],
}

let app: App | null = null
let host: HTMLElement | null = null
let pinia: Pinia

async function flush(): Promise<void> {
  for (let n = 0; n < 6; n++) await nextTick()
  await new Promise((resolve) => setTimeout(resolve, 0))
  for (let n = 0; n < 3; n++) await nextTick()
}

/**
 * @param beforeMount - runs in the app's context first (the console's guard
 *   reads the role there)
 */
async function mount(beforeMount?: () => Promise<unknown>): Promise<void> {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      ...CONSOLE_MODULES.map((m) => ({
        path: `/admin/${m.key}`,
        name: `console-${m.key}`,
        component: { render: () => null },
      })),
      {
        path: '/admin/practices/:id',
        name: 'console-practices-detail',
        component: { render: () => null },
      },
    ],
  })
  await router.push('/admin/dashboard')
  await router.isReady()
  host = document.createElement('div')
  document.body.appendChild(host)
  pinia = createPinia()
  setActivePinia(pinia)
  app = createApp(ConsoleDashboardView)
    .use(createTestI18n())
    .use(router)
    .use(pinia)
    .use(PiniaColada, coladaOptions)
  if (beforeMount) await app.runWithContext(beforeMount)
  app.mount(host)
  await vi.dynamicImportSettled()
  await flush()
}

/**
 * Mount a demo dashboard for a role with these modules besides the dashboard,
 * its levels read before the screen as the console's guard reads them.
 */
async function mountAs(...open: string[]): Promise<void> {
  mockRoleLevels(
    Object.fromEntries(
      CONSOLE_MODULES.map((m) => [
        m.key,
        m.key === 'dashboard' || open.includes(m.key) ? 'view' : 'none',
      ]),
    ),
  )
  await mount(() => loadMyAdminAccess())
}

const text = (el: Element | null | undefined): string =>
  el?.textContent?.replace(/\s+/g, ' ').trim() ?? ''
const testid = (id: string): HTMLElement | null =>
  host?.querySelector<HTMLElement>(`[data-testid="${id}"]`) ?? null
const all = (id: string): HTMLElement[] =>
  Array.from(host?.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`) ?? [])
const lineLabels = (): string[] =>
  all('weeks-line').map((line) => text(line.querySelector('.lines__label')))

/** The toasts about these charts: the blocks above have their own. */
const told = (): unknown[] =>
  toastError.mock.calls.filter(([message]) => String(message).includes('графики по неделям'))

async function refetch(): Promise<void> {
  await useQueryCache(pinia)
    .invalidateQueries({ key: adminKeys.dashboardCharts() })
    .catch(() => {})
  await flush()
}

beforeEach(() => {
  options.payments = true
  toastError.mockReset()
  vi.mocked(chartsApi.getDashboardCharts).mockReset().mockResolvedValue(CHARTS)
})

afterEach(() => {
  applyInstanceConfig(null)
  app?.unmount()
  host?.remove()
  app = null
  host = null
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('a normal build', () => {
  it('has no weekly charts and asks for none', async () => {
    await mount()

    expect(testid('dashboard-weeks')).toBeNull()
    expect(chartsApi.getDashboardCharts).not.toHaveBeenCalled()
  })
})

describe('a demo build', () => {
  beforeEach(() => {
    vi.stubGlobal('__FINANCE_DEMO__', true)
  })

  it('draws the money of each week against the rounded-up largest sum', async () => {
    await mountAs('finance', 'practices', 'users', 'masters')

    expect(text(testid('weeks-money'))).toContain('Демо-данные')
    const columns = all('weeks-col')
    expect(columns.map((col) => text(col.querySelector('.weeks__number')))).toEqual(['46', '47'])
    // The hover title says what a screen reader hears.
    expect(columns[1]?.title).toBe(columns[1]?.querySelector('.velo-sr-only')?.textContent)
    expect(text(columns[0])).toContain('Неделя с 09.11: оплаты 3 000 ₴')
    // The scale is 5 000: 4 500 is 90% of it.
    expect(
      Array.from(
        columns[1]?.querySelectorAll<HTMLElement>('.weeks__bar') ?? [],
        (bar) => bar.style.height,
      ),
    ).toEqual(['90%', '50%'])
    expect(
      Array.from(testid('weeks-money')?.querySelectorAll('.weeks__axis span') ?? [], text),
    ).toEqual(['5 000 ₴', '2 500 ₴', '0 ₴'])
    expect(text(testid('weeks-last'))).toBe(
      'Последняя неделя: оплаты 4 500 ₴, начислено мастерам 2 500 ₴',
    )
  })

  it('draws each activity line with the last week and its change', async () => {
    await mountAs('finance', 'practices', 'users', 'masters')

    expect(lineLabels()).toEqual(['Сессий проведено', 'Активные участники', 'Активные мастера'])
    expect(all('weeks-line').map((line) => text(line.querySelector('.lines__value')))).toEqual([
      '60',
      '190',
      '31',
    ])
    // Nothing to compare with after a week of none.
    expect(
      all('weeks-line').map((line) => text(line.querySelector('.delta__value')) || '—'),
    ).toEqual(['+20%', '-5%', '—'])
  })

  it('shows no money to a role without Finance', async () => {
    await mountAs('practices', 'users', 'masters')

    expect(testid('weeks-money')).toBeNull()
    expect(lineLabels()).toHaveLength(3)
  })

  // Money waits for the levels (maySeeMoney); the lines do not (allows).
  it.each([
    ['are not received yet', () => new Promise<never>(() => {})],
    ['could not be read', () => Promise.reject(new Error('down'))],
  ])('draws no money while the levels %s', async (_when, answer) => {
    vi.spyOn(accessApi, 'getMyAdminAccess').mockImplementation(answer)

    await mount()

    expect(lineLabels()).toHaveLength(3)
    expect(testid('weeks-money')).toBeNull()
  })

  it('shows no money the answer withholds', async () => {
    vi.mocked(chartsApi.getDashboardCharts).mockResolvedValue({
      ...CHARTS,
      finance_visible: false,
    })

    await mountAs('finance', 'practices')

    expect(testid('weeks-money')).toBeNull()
    expect(lineLabels()).toEqual(['Сессий проведено'])
  })

  it('shows no money where the instance takes no payments', async () => {
    options.payments = false

    await mountAs('finance', 'users')

    expect(testid('weeks-money')).toBeNull()
    expect(lineLabels()).toEqual(['Активные участники'])
  })

  it('gives the money alone to a role of Finance only', async () => {
    await mountAs('finance')

    expect(testid('weeks-money')).not.toBeNull()
    expect(testid('weeks-activity')).toBeNull()
  })

  it('shows nothing and asks nothing for a role with none of these modules', async () => {
    await mountAs('support')

    expect(testid('dashboard-weeks')).toBeNull()
    expect(chartsApi.getDashboardCharts).not.toHaveBeenCalled()
  })

  it('has nothing for Finance alone where the instance takes no payments', async () => {
    options.payments = false

    await mountAs('finance')

    expect(testid('dashboard-weeks')).toBeNull()
    expect(chartsApi.getDashboardCharts).not.toHaveBeenCalled()
  })

  it('draws weeks without money as empty bars', async () => {
    vi.mocked(chartsApi.getDashboardCharts).mockResolvedValue({
      ...CHARTS,
      money: CHARTS.money.map((week) => ({ ...week, paid_cents: 0, accrued_cents: 0 })),
    })

    await mountAs('finance')

    expect(
      Array.from(
        testid('weeks-money')?.querySelectorAll<HTMLElement>('.weeks__bar') ?? [],
        (bar) => bar.style.height,
      ),
    ).toEqual(['0%', '0%', '0%', '0%'])
  })

  it('offers a retry when the first read fails', async () => {
    vi.mocked(chartsApi.getDashboardCharts).mockRejectedValueOnce(new Error('down'))
    await mountAs('finance', 'practices')
    expect(text(testid('dashboard-weeks'))).toContain('Не удалось загрузить графики по неделям')
    expect(told()).toHaveLength(0)

    testid('dashboard-weeks')?.querySelector('button')?.click()
    await flush()

    expect(all('weeks-col')).toHaveLength(2)
  })

  it('keeps the charts when a refetch fails, and says so once', async () => {
    await mountAs('finance', 'practices')
    vi.mocked(chartsApi.getDashboardCharts).mockRejectedValue(new Error('down'))

    await refetch()
    await refetch()

    expect(all('weeks-col')).toHaveLength(2)
    expect(told()).toHaveLength(1)
  })
})

describe('the invented weeks', () => {
  it('are the twelve Mondays before this week', () => {
    // A Wednesday.
    vi.useFakeTimers({ now: Date.parse('2026-11-25T10:00:00Z') })
    // BE-295: the demo's currency was the finance demo's fixed UAH; it is
    // the instance's now.
    applyInstanceConfig({ currency: 'uah' })

    const { money, activity, currency } = demoDashboardCharts()

    expect(money).toHaveLength(12)
    expect(money.at(-1)?.week_start).toBe('2026-11-16')
    expect(money[0]?.week_start).toBe('2026-08-31')
    expect(activity.map((week) => week.week_start)).toEqual(money.map((week) => week.week_start))
    expect(money.every((week) => week.accrued_cents < week.paid_cents)).toBe(true)
    expect(currency).toBe('uah')
  })
})
