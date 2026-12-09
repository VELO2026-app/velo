// =============================================================================
// VELO Frontend -- ConsoleFinanceView screen tests (FE-262, slice 4, FE-267)
// =============================================================================
//
// The Finance module of the web console is three tabs over what the API has
// today: the payout queue, the promo codes and the prices and rates (FE-356).
// An instance without the payments option keeps the module (FE-397; the menu
// and the router do: utils/console/modules.test.ts, router/routes.test.ts) with
// the prices alone. A demo build (FE-353) adds the three reports -- the month
// report, the company invoices, the master accruals. The tables
// themselves are tested with their panels (components/console/finance/*.test.ts);
// this file proves what the screen owns: which tabs exist, which one opens,
// that the tab rides the URL and that the number on the payout tab is the
// count of requests awaiting a verdict.
//
// The screen mounts with a real router (memory history), a real Pinia and
// Pinia Colada, as in production; the seam mocked is @/api/admin.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import { createMemoryHistory, createRouter, type Router } from 'vue-router'
import { createPinia, setActivePinia } from 'pinia'
import { PiniaColada } from '@pinia/colada'
import { coladaOptions } from '@/composables/queries/setup'
import ConsoleFinanceView from '@/views/console/ConsoleFinanceView.vue'
import { applyInstanceConfig } from '@/platform/instance'
import * as adminApi from '@/api/admin'
import * as pricesApi from '@/api/financePrices'
import type { AdminWithdrawalResponse } from '@/api/admin'
import { mockRoleLevels, roleLevelsReceived } from '@/composables/console/useConsoleAccess.testing'

vi.mock('@/api/admin')
vi.mock('@/api/financePrices')
// The directions are the server catalog's (FE-374).
vi.mock('@/api/taxonomy', async () => {
  const { TEST_CATALOG: catalog } = await import('@/utils/taxonomy.test.fixture')
  return {
    getActiveTaxonomy: vi.fn(async () => catalog),
    getFullTaxonomy: vi.fn(async () => catalog),
  }
})

const toastError = vi.fn()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: toastError, success: vi.fn(), info: vi.fn() }),
}))

function request(id: string): AdminWithdrawalResponse {
  return {
    id,
    user_id: `user_${id}`,
    amount_cents: 10000,
    fee_cents: 100,
    currency: 'EUR',
    status: 'pending',
    payout_details: { method: 'paypal', details: { email: `${id}@example.com` } },
    admin_id: null,
    admin_note: null,
    approved_at: null,
    rejected_at: null,
    created_at: '2026-11-24T09:12:00Z',
    updated_at: null,
  }
}

let app: App | null = null
let host: HTMLElement | null = null
let router: Router

async function mount(url = '/admin/finance'): Promise<HTMLElement> {
  router = createRouter({
    history: createMemoryHistory(),
    // The price screen links to the other modules.
    routes: [
      { path: '/admin/finance', name: 'console-finance' },
      { path: '/admin/masters', name: 'console-masters' },
      { path: '/admin/schools', name: 'console-schools' },
      { path: '/admin/schools/:id', name: 'console-schools-detail' },
    ].map((route) => ({ ...route, component: { render: () => null } })),
  })
  await router.push(url)
  await router.isReady()
  host = document.createElement('div')
  document.body.appendChild(host)
  const pinia = createPinia()
  setActivePinia(pinia)
  app = createApp(ConsoleFinanceView)
    .use(createTestI18n())
    .use(router)
    .use(pinia)
    .use(PiniaColada, coladaOptions)
  app.mount(host)
  await flush()
  return host
}

async function flush(): Promise<void> {
  for (let n = 0; n < 6; n++) await nextTick()
  await new Promise((resolve) => setTimeout(resolve, 0))
  await nextTick()
}

/** The tabs of the module: the first row of tabs, above the panel's own. */
function moduleTabs(): string[] {
  const strip = host?.querySelector('.console-page__tabs')
  return Array.from(strip?.querySelectorAll('[role="tab"]') ?? []).map(
    (el) => el.textContent?.replace(/\s+/g, ' ').trim() ?? '',
  )
}
function moduleTab(label: string): HTMLButtonElement {
  const found = Array.from(
    host?.querySelectorAll<HTMLButtonElement>('.console-page__tabs [role="tab"]') ?? [],
  ).find((el) => el.textContent?.trim().startsWith(label))
  if (!found) throw new Error(`no tab ${label}`)
  return found
}
function demoBadge(): string | null {
  return host?.querySelector('[data-testid="finance-demo-badge"]')?.textContent?.trim() ?? null
}
const PANELS = [
  'report',
  'invoices',
  'accruals',
  'withdrawals',
  'promos',
  'held',
  'prices',
] as const
function panel(): (typeof PANELS)[number] | null {
  return PANELS.find((name) => host?.querySelector(`[data-testid="finance-${name}"]`)) ?? null
}
const REPORT_TABS = ['Отчёт за месяц', 'К выставлению', 'Начисления мастерам']

let pending: AdminWithdrawalResponse[]

beforeEach(() => {
  pending = [request('w_1'), request('w_2'), request('w_3')]
  vi.mocked(adminApi.getAdminWithdrawals)
    .mockReset()
    .mockImplementation(async (_status, limit = 20, offset = 0) => ({
      items: pending.slice(offset, offset + limit),
      total: pending.length,
      limit,
      offset,
    }))
  vi.mocked(adminApi.getAdminPromos)
    .mockReset()
    .mockResolvedValue({ items: [], total: 0, limit: 20, offset: 0 })
  vi.mocked(pricesApi.getFinancePrices)
    .mockReset()
    .mockResolvedValue({
      currency: 'uah',
      b2c_consultation: { currency: 'uah', current: null, history: [] },
      default_master_rate: { currency: 'uah', current: null, history: [] },
      rate_distribution: [],
      masters_without_rate: 0,
      companies: [],
    })
  toastError.mockReset()
})

afterEach(() => {
  app?.unmount()
  host?.remove()
  app = null
  host = null
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  applyInstanceConfig(null)
})

describe('ConsoleFinanceView', () => {
  describe('the reports', () => {
    it.each(['report', 'invoices', 'accruals', 'held'])(
      'do not exist in a normal build, whatever the URL asks (%s)',
      async (asked) => {
        await mount(`/admin/finance?tab=${asked}`)

        expect(moduleTabs()).toEqual(['Выплаты · 3', 'Промокоды', 'Цены и ставки'])
        expect(panel()).toBe('withdrawals')
        expect(demoBadge()).toBeNull()
      },
    )

    it('the prices exist in a normal build, on real data: no demo mark', async () => {
      await mount('/admin/finance?tab=prices')
      await vi.dynamicImportSettled()
      await flush()

      expect(panel()).toBe('prices')
      expect(demoBadge()).toBeNull()
      expect(pricesApi.getFinancePrices).toHaveBeenCalledTimes(1)
    })

    it('opens first in a demo build, marked as demo data; the mark goes with it', async () => {
      vi.stubGlobal('__FINANCE_DEMO__', true)
      await mount()

      expect(moduleTabs()).toEqual([
        ...REPORT_TABS,
        'Выплаты · 3',
        'Промокоды',
        'Отложенные платежи',
        'Цены и ставки',
      ])
      expect(panel()).toBe('report')
      expect(demoBadge()).toBe('Демо-данные')

      for (const [tab, name] of [
        ['К выставлению', 'invoices'],
        ['Начисления мастерам', 'accruals'],
      ] as const) {
        moduleTab(tab).click()
        await flush()
        expect(panel()).toBe(name)
        expect(demoBadge()).toBe('Демо-данные')
      }

      moduleTab('Выплаты').click()
      await flush()
      expect(panel()).toBe('withdrawals')
      expect(demoBadge()).toBeNull()

      // The held payments and the prices come as chunks of their own (FE-392).
      moduleTab('Отложенные платежи').click()
      await flush()
      await vi.dynamicImportSettled()
      await flush()
      expect(panel()).toBe('held')
      expect(demoBadge()).toBe('Демо-данные')

      moduleTab('Цены и ставки').click()
      await flush()
      await vi.dynamicImportSettled()
      await flush()
      expect(panel()).toBe('prices')
      expect(demoBadge()).toBe('Демо-данные')
    })

    it('are views of one month: it stays across their tabs, the open company does not', async () => {
      vi.stubGlobal('__FINANCE_DEMO__', true)
      await mount('/admin/finance?tab=invoices&month=2026-01&half=2&company=demo-company-2')

      moduleTab('Начисления мастерам').click()
      await flush()

      expect(router.currentRoute.value.query).toEqual({
        tab: 'accruals',
        month: '2026-01',
        half: '2',
      })
    })

    it.each([
      [true, true, true],
      [false, true, false],
      [true, false, false],
    ])(
      'the row of tabs scrolls only when it cannot fit (narrow %s, demo %s)',
      async (narrow, demo, scrolls) => {
        vi.stubGlobal('__FINANCE_DEMO__', demo)
        vi.stubGlobal('matchMedia', () => ({
          matches: narrow,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        }))
        await mount()

        const row = host?.querySelector('.console-page__tabs [role="tablist"]')
        expect(row?.hasAttribute('data-velo-scrollable')).toBe(scrolls)
      },
    )

    // FE-397: the prices need no payments option, so a normal build keeps them.
    it.each(['/admin/finance', '/admin/finance?tab=withdrawals', '/admin/finance?tab=promos'])(
      'a normal build without payments has the prices alone, with no payout or promo request (%s)',
      async (url) => {
        applyInstanceConfig({ options: { payments: 'false' } })
        await mount(url)

        // One tab is no row of tabs.
        expect(moduleTabs()).toEqual([])
        expect(panel()).toBe('prices')
        expect(demoBadge()).toBeNull()
        expect(pricesApi.getFinancePrices).toHaveBeenCalledTimes(1)
        expect(adminApi.getAdminWithdrawals).not.toHaveBeenCalled()
        expect(adminApi.getAdminPromos).not.toHaveBeenCalled()
      },
    )

    it('stand alone on an instance without payments: no payout tabs, no payout request', async () => {
      vi.stubGlobal('__FINANCE_DEMO__', true)
      applyInstanceConfig({ options: { payments: 'false' } })
      await mount('/admin/finance?tab=withdrawals')

      expect(moduleTabs()).toEqual([...REPORT_TABS, 'Цены и ставки'])
      expect(panel()).toBe('report')
      expect(demoBadge()).toBe('Демо-данные')
      expect(adminApi.getAdminWithdrawals).not.toHaveBeenCalled()
    })
  })

  describe('the tabs', () => {
    it('has the payout tab, with the count awaiting a verdict, and the promo tab; the payouts open first', async () => {
      await mount()

      expect(moduleTabs()).toEqual(['Выплаты · 3', 'Промокоды', 'Цены и ставки'])
      expect(panel()).toBe('withdrawals')
    })

    it('shows no number when no request awaits a verdict', async () => {
      pending = []
      await mount()

      expect(moduleTabs()).toEqual(['Выплаты', 'Промокоды', 'Цены и ставки'])
    })

    it('a failed counter leaves the tab without a number and says nothing: the list tells its own failures', async () => {
      vi.mocked(adminApi.getAdminWithdrawals).mockImplementation(async (_status, limit = 20) =>
        limit === 1
          ? Promise.reject(new Error('down'))
          : { items: pending, total: pending.length, limit, offset: 0 },
      )
      await mount()

      expect(moduleTabs()).toEqual(['Выплаты', 'Промокоды', 'Цены и ставки'])
      expect(panel()).toBe('withdrawals')
      expect(toastError).not.toHaveBeenCalled()
    })

    it('the tab rides the URL: a tab press writes it, a kept link opens it', async () => {
      await mount()

      moduleTab('Промокоды').click()
      await flush()
      expect(router.currentRoute.value.query).toEqual({ tab: 'promos' })
      expect(panel()).toBe('promos')

      moduleTab('Выплаты').click()
      await flush()
      expect(router.currentRoute.value.query).toEqual({ tab: 'withdrawals' })
      expect(panel()).toBe('withdrawals')

      app?.unmount()
      host?.remove()
      await mount('/admin/finance?tab=promos')
      expect(panel()).toBe('promos')
    })

    it('a new tab drops the status, the filter and the page of the old one', async () => {
      await mount('/admin/finance?tab=withdrawals&status=approved&page=2')

      moduleTab('Промокоды').click()
      await flush()

      expect(router.currentRoute.value.query).toEqual({ tab: 'promos' })
    })

    it('a new tab drops the reason and the open fact of the held payments', async () => {
      vi.stubGlobal('__FINANCE_DEMO__', true)
      await mount('/admin/finance?tab=held&reason=overpaid&fact=demo-velpay:held-1&page=2')

      moduleTab('Промокоды').click()
      await flush()

      expect(router.currentRoute.value.query).toEqual({ tab: 'promos' })
    })

    it('a tab the URL cannot mean opens the payouts', async () => {
      await mount('/admin/finance?tab=revenue')

      expect(panel()).toBe('withdrawals')
    })
  })
})

// FE-371: the screen says when the role may only read.
describe.each(['manage', 'view'] as const)('ConsoleFinanceView at the level "%s"', (level) => {
  it('marks the screen for a role that only views Finance', async () => {
    vi.stubGlobal('__FINANCE_DEMO__', true)
    mockRoleLevels({ finance: level })
    await mount('/admin/finance?tab=promos')
    await roleLevelsReceived()
    await flush()

    expect(host?.querySelector('[data-testid="view-only"]') !== null).toBe(level === 'view')
  })
})
