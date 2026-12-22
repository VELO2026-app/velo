// =============================================================================
// VELO Frontend -- ConsoleFinanceView screen tests (FE-262, slice 4, FE-267)
// =============================================================================
//
// The Finance module of the web console is six tabs over what the API has
// today: the month report (FE-353), the company invoices and the master
// accruals (FE-388), the payout queue, the promo codes, the held payments
// (FE-439) and the prices and rates (FE-356). An instance without the payments
// option keeps the module (FE-397;
// the menu and the router do: utils/console/modules.test.ts,
// router/routes.test.ts) without the payouts, the promo codes and the held
// payments. A demo build marks the tabs it answers with invented figures.
// The tables themselves are tested with their panels
// (components/console/finance/*.test.ts);
// this file proves what the screen owns: which tabs exist, which one opens,
// that the tab rides the URL and that the number on the payout tab is the
// count of requests awaiting a verdict.
//
// The screen mounts with a real router (memory history), a real Pinia and
// Pinia Colada, as in production; the seams mocked are the API modules.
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
import * as reportsApi from '@/api/financeReports'
import * as heldApi from '@/api/velpayHeldFacts'
import type { AdminWithdrawalResponse } from '@/api/admin'
import { mockRoleLevels, roleLevelsReceived } from '@/composables/console/useConsoleAccess.testing'
// FE-436: the instance's settings never answer here -- the start values hold.
vi.mock('@/api/settings', () => ({ getAppSettings: () => new Promise(() => {}) }))

vi.mock('@/api/admin')
vi.mock('@/api/financePrices')
vi.mock('@/api/financeReports', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/financeReports')>()),
  getFinanceMonthReport: vi.fn(),
  getFinanceInvoices: vi.fn(),
  getFinanceAccruals: vi.fn(),
}))
vi.mock('@/api/velpayHeldFacts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/velpayHeldFacts')>()),
  getHeldFacts: vi.fn(),
}))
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
    master_name: 'Мастер',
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
/** The three reports: in every build, the month report opening. */
const REPORT_TABS = ['Отчёт за месяц', 'К выставлению', 'Начисления мастерам']
/** A normal build with payments. */
const NORMAL_TABS = [
  ...REPORT_TABS,
  'Выплаты · 3',
  'Промокоды',
  'Отложенные платежи',
  'Цены и ставки',
]
const NORMAL_TABS_NO_COUNT = NORMAL_TABS.map((tab) => tab.replace(' · 3', ''))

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
  vi.mocked(heldApi.getHeldFacts)
    .mockReset()
    .mockResolvedValue({ items: [], total: 0, limit: 20, offset: 0 })
  vi.mocked(adminApi.getAdminPromos)
    .mockReset()
    .mockResolvedValue({ items: [], total: 0, limit: 20, offset: 0 })
  vi.mocked(pricesApi.getFinancePrices)
    .mockReset()
    .mockResolvedValue({
      currency: 'uah',
      default_practice_price: { currency: 'uah', today: '2026-12-14', current: null, history: [] },
      default_master_rate: { currency: 'uah', today: '2026-12-14', current: null, history: [] },
      rate_distribution: [],
      masters_without_rate: 0,
      companies: [],
    })
  vi.mocked(reportsApi.getFinanceMonthReport).mockReset().mockResolvedValue({
    month: '2026-11',
    currency: 'uah',
    segments: [],
    revenue_cents: 0,
    revenue_change_pct: null,
    billable_sessions: 0,
    late_cancel_and_no_show_sessions: 0,
    companies_without_price: 0,
    master_costs_cents: 0,
    masters_without_rate: 0,
    master_costs_share_pct: null,
    margin_cents: 0,
    margin_share_pct: null,
    margin_change_pct: null,
    series: [],
  })
  vi.mocked(reportsApi.getFinanceInvoices).mockReset().mockResolvedValue({
    month: '2026-11',
    half: 1,
    period_start: '2026-11-01',
    period_end: '2026-11-15',
    currency: 'uah',
    items: [],
    total_sessions: 0,
    total_events: 0,
    total_amount_cents: 0,
    companies_without_price: 0,
  })
  vi.mocked(reportsApi.getFinanceAccruals)
    .mockReset()
    .mockResolvedValue({
      month: '2026-11',
      currency: 'uah',
      items: [],
      totals: {
        masters: 0,
        attended: 0,
        late_cancel_and_no_show: 0,
        payable_sessions: 0,
        events: 0,
        accrued_cents: 0,
        masters_without_rate: 0,
        average_rate_cents: null,
      },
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
    it('the held payments exist in a normal build, on the API: no demo mark', async () => {
      await mount('/admin/finance?tab=held')

      expect(moduleTabs()).toEqual(NORMAL_TABS)
      expect(panel()).toBe('held')
      expect(demoBadge()).toBeNull()
      expect(heldApi.getHeldFacts).toHaveBeenCalledTimes(1)
    })

    it.each(['report', 'invoices', 'accruals'] as const)(
      'the %s exist in a normal build, on the API: no demo mark',
      async (asked) => {
        await mount(`/admin/finance?tab=${asked}`)

        expect(panel()).toBe(asked)
        expect(demoBadge()).toBeNull()
        const read = {
          report: reportsApi.getFinanceMonthReport,
          invoices: reportsApi.getFinanceInvoices,
          accruals: reportsApi.getFinanceAccruals,
        }[asked]
        expect(read).toHaveBeenCalledTimes(1)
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

      expect(moduleTabs()).toEqual(NORMAL_TABS)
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

      moduleTab('Отложенные платежи').click()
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
      [true, true, 'true', true],
      [false, true, 'true', false],
      [true, false, 'true', true],
      // The reports and the prices alone are four tabs already.
      [true, false, 'false', true],
      [false, false, 'false', false],
    ])(
      'the row of tabs scrolls only when it cannot fit (narrow %s, demo %s, payments %s)',
      async (narrow, demo, payments, scrolls) => {
        applyInstanceConfig({ options: { payments } })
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

    // FE-397: the reports and the prices need no payments option.
    it.each([
      '/admin/finance',
      '/admin/finance?tab=withdrawals',
      '/admin/finance?tab=promos',
      '/admin/finance?tab=held',
    ])(
      'a normal build without payments has no payout, promo or held tab and request (%s)',
      async (url) => {
        applyInstanceConfig({ options: { payments: 'false' } })
        await mount(url)

        expect(moduleTabs()).toEqual([...REPORT_TABS, 'Цены и ставки'])
        expect(panel()).toBe('report')
        expect(demoBadge()).toBeNull()
        expect(adminApi.getAdminWithdrawals).not.toHaveBeenCalled()
        expect(adminApi.getAdminPromos).not.toHaveBeenCalled()
        expect(heldApi.getHeldFacts).not.toHaveBeenCalled()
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
    it('has the payout tab, with the count awaiting a verdict, and the promo tab; the report opens first', async () => {
      await mount()

      expect(moduleTabs()).toEqual(NORMAL_TABS)
      expect(panel()).toBe('report')
    })

    it('shows no number when no request awaits a verdict', async () => {
      pending = []
      await mount()

      expect(moduleTabs()).toEqual(NORMAL_TABS_NO_COUNT)
    })

    it('a failed counter leaves the tab without a number and says nothing: the list tells its own failures', async () => {
      vi.mocked(adminApi.getAdminWithdrawals).mockImplementation(async (_status, limit = 20) =>
        limit === 1
          ? Promise.reject(new Error('down'))
          : { items: pending, total: pending.length, limit, offset: 0 },
      )
      await mount('/admin/finance?tab=withdrawals')

      expect(moduleTabs()).toEqual(NORMAL_TABS_NO_COUNT)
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

    it('a new tab drops the filters and the open fact of the held payments', async () => {
      await mount('/admin/finance?tab=held&reason=overpaid&refund=left&fact=f1&page=2')

      moduleTab('Промокоды').click()
      await flush()

      expect(router.currentRoute.value.query).toEqual({ tab: 'promos' })
    })

    it('a tab the URL cannot mean opens the month report', async () => {
      await mount('/admin/finance?tab=revenue')

      expect(panel()).toBe('report')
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
