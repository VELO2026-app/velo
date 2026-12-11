// =============================================================================
// VELO Frontend -- the money blocks of the dashboard (FE-371)
// =============================================================================
//
// A demo build adds the margin, the revenue by service kind and the masters of the
// month for a role with the Finance module. Real Pinia + Pinia Colada and a
// real memory router; the report functions of api/financeReports.ts are spied
// on, so every figure on screen is one the test gave.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { createApp, type App } from 'vue'
import { createMemoryHistory, createRouter, type Router } from 'vue-router'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { PiniaColada } from '@pinia/colada'
import { coladaOptions } from '@/composables/queries/setup'
import ConsoleDashboardView from '@/views/console/ConsoleDashboardView.vue'
import * as adminApi from '@/api/admin'
import * as accessApi from '@/api/adminAccess'
import * as reportsApi from '@/api/financeReports'
import * as supportApi from '@/api/support'
import type { Accruals, MonthReport } from '@/api/types'
import { formatReportMoney } from '@/components/console/finance/reportFormat'
import { mockRoleLevels, roleLevelsReceived } from '@/composables/console/useConsoleAccess.testing'
// The lazy blocks, loaded up front: a wait must not include their first transform.
import '@/components/console/overview/MarginTile.vue'
import '@/components/console/overview/DirectionsCard.vue'
import '@/components/console/overview/TopMastersCard.vue'

vi.mock('@/api/admin')
vi.mock('@/api/support')

const toastError = vi.fn()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: toastError, info: vi.fn(), success: vi.fn() }),
}))
vi.mock('@/platform/instance', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/platform/instance')>()),
  isOptionEnabled: () => true,
}))

const NOW = new Date('2026-11-24T10:00:00Z')

const line = (revenue_cents: number, share_pct: number) => ({
  sessions: 1,
  revenue_cents,
  share_pct,
  change_pct: null,
})

function report(over: Partial<MonthReport> = {}): MonthReport {
  return {
    month: '2026-11',
    currency: 'UAH',
    segments: [
      { segment: 'b2b', events: 0, service_kinds: [], ...line(60000, 60) },
      {
        segment: 'b2c',
        events: 0,
        ...line(40000, 40),
        service_kinds: [
          { service_kind: 'one', label: 'Kind one', ...line(30000, 30) },
          { service_kind: null, label: null, ...line(10000, 10) },
        ],
      },
    ],
    revenue_cents: 100000,
    revenue_change_pct: null,
    billable_sessions: 3,
    late_cancel_and_no_show_sessions: 0,
    companies_without_price: 0,
    masters_without_rate: 0,
    master_costs_cents: 75000,
    master_costs_share_pct: 75,
    margin_cents: 25000,
    margin_share_pct: 25,
    margin_change_pct: null,
    series: [],
    ...over,
  }
}

function accruals(count = 5): Accruals {
  // Served smallest first: the block orders them itself.
  return {
    month: '2026-11',
    currency: 'UAH',
    items: Array.from({ length: count }, (_, i) => ({
      master_id: `m${i}`,
      name: `Master ${i}`,
      methods: [],
      attended: i + 1,
      late_cancel_and_no_show: 0,
      payable_sessions: i + 1,
      events: 0,
      rate_state: 'single',
      rate_cents: 1000,
      accrued_cents: (i + 1) * 1000,
    })),
    totals: {
      masters: count,
      attended: 0,
      late_cancel_and_no_show: 0,
      payable_sessions: 0,
      events: 0,
      accrued_cents: 0,
      masters_without_rate: 0,
      average_rate_cents: null,
    },
  }
}

let app: App | null = null
let host: HTMLElement | null = null
let router: Router
let pinia: Pinia

async function mount(url = '/admin/dashboard'): Promise<void> {
  router = createRouter({
    history: createMemoryHistory(),
    routes: [
      'dashboard',
      'masters',
      'moderation',
      'support',
      'finance',
      'analytics',
      'practices',
    ].map((key) => ({
      path: `/admin/${key}`,
      name: `console-${key}`,
      component: { render: () => null },
    })),
  })
  await router.push(url)
  host = document.createElement('div')
  document.body.appendChild(host)
  pinia = createPinia()
  setActivePinia(pinia)
  app = createApp(ConsoleDashboardView)
    .use(createTestI18n())
    .use(router)
    .use(pinia)
    .use(PiniaColada, coladaOptions)
  app.mount(host)
}

const block = (name: 'margin' | 'directions' | 'masters'): HTMLElement | null =>
  host?.querySelector<HTMLElement>(`[data-testid="dashboard-${name}"]`) ?? null

const text = (el: Element | null | undefined): string =>
  el?.textContent?.replace(/\s+/g, ' ').trim() ?? ''

const money = (cents: number): string => formatReportMoney(cents, 'UAH').replace(/\s+/g, ' ')

const items = (name: 'directions' | 'masters'): string[] =>
  Array.from(block(name)?.querySelectorAll('li') ?? []).map(text)

const retryIn = (el: HTMLElement | null): HTMLButtonElement | undefined =>
  Array.from(el?.querySelectorAll('button') ?? []).find((b) => text(b) === 'Повторить')

/** A return to the app: every stale query on screen is asked again. */
const returnToApp = (): boolean => document.dispatchEvent(new Event('visibilitychange'))

/** Mounted, the levels here and the figures row drawn. */
async function open(url?: string): Promise<void> {
  await mount(url)
  await roleLevelsReceived()
  await vi.waitFor(() => expect(host?.querySelector('[data-testid="figure-tile"]')).not.toBeNull())
  await vi.dynamicImportSettled()
}

let readReport: Mock<typeof reportsApi.getFinanceMonthReport>
let readAccruals: Mock<typeof reportsApi.getFinanceAccruals>

beforeEach(() => {
  vi.stubGlobal('__FINANCE_DEMO__', true)
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  toastError.mockReset()
  mockRoleLevels()
  // The queues above the figures answer too: a toast here is the blocks' own.
  vi.mocked(adminApi.getAdminStats).mockResolvedValue({
    users_count: 0,
    masters_count: 0,
    practices_count: 0,
    pending_verifications: 0,
    pending_method_changes: 0,
  })
  vi.mocked(adminApi.getReports).mockResolvedValue({ items: [], total: 0, limit: 1, offset: 0 })
  vi.mocked(adminApi.getAdminWithdrawals).mockResolvedValue({
    items: [],
    total: 0,
    limit: 1,
    offset: 0,
  })
  vi.mocked(adminApi.getAdminPractices).mockResolvedValue({
    items: [],
    total: 0,
    limit: 100,
    offset: 0,
  })
  vi.mocked(supportApi.listAdminTickets).mockResolvedValue({
    tickets: [],
    next_cursor: null,
    counts: { open: 0, mine: 0, closed: 0 },
  })
  readReport = vi
    .spyOn(reportsApi, 'getFinanceMonthReport')
    .mockImplementation(async () => report())
  readAccruals = vi
    .spyOn(reportsApi, 'getFinanceAccruals')
    .mockImplementation(async () => accruals())
  vi.mocked(adminApi.getAdminStatsOverview).mockResolvedValue({
    new_users: 1,
    new_users_delta_pct: null,
    new_masters: 1,
    new_masters_delta_pct: null,
    practices_count: 1,
    practices_delta_pct: null,
    revenue_cents: 100,
    revenue_delta_pct: null,
    commission_cents: 0,
    checkin_rate_pct: 1,
    checkin_rate_delta: 0,
    feedback_rate_pct: 1,
    feedback_rate_delta: 0,
    return_rate_pct: 1,
    return_rate_delta: 0,
    pending_reports: 0,
  })
})

afterEach(() => {
  app?.unmount()
  host?.remove()
  app = null
  host = null
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('the dashboard money blocks', () => {
  it('shows the margin of the month, the directions and the masters with the largest accruals', async () => {
    await open()

    await vi.waitFor(() => expect(text(block('margin'))).toContain(money(25000)))
    expect(text(block('margin'))).toContain('Маржа · ноябрь')
    expect(text(block('margin'))).toContain('Демо-данные')
    // A segment without kinds stands as itself.
    expect(items('directions')).toEqual(['Компании (B2B)60%', 'Kind one30%', 'Без вида услуги10%'])
    expect(text(block('directions'))).toContain(money(100000))
    await vi.waitFor(() => expect(items('masters')).toHaveLength(4))
    expect(items('masters')[0]).toContain('Master 4')
    expect(items('masters')[0]).toContain('5 сессий')
    expect(items('masters')[0]).toContain(money(5000))
    expect(items('masters')[3]).toContain('Master 1')
    expect([readReport.mock.calls, readAccruals.mock.calls]).toEqual([[['2026-11']], [['2026-11']]])
  })

  // BE-249: a master with a session or an event without a rate has no sum.
  it('puts a master without a sum after the others, with a dash', async () => {
    readAccruals.mockImplementation(async () => {
      const answer = accruals(3)
      return {
        ...answer,
        items: answer.items.map((row, i) => (i === 2 ? { ...row, accrued_cents: null } : row)),
      }
    })

    await open()

    await vi.waitFor(() => expect(items('masters')).toHaveLength(3))
    expect(items('masters')[0]).toContain('Master 1')
    expect(items('masters')[2]).toContain('Master 2')
    expect(items('masters')[2]).toContain('—')
  })

  it('opens the report and the accruals of the same month', async () => {
    await open('/admin/dashboard?period=month&offset=-1')
    await vi.waitFor(() => expect(block('masters')).not.toBeNull())

    expect(readReport).toHaveBeenCalledWith('2026-10')
    expect(readAccruals).toHaveBeenCalledWith('2026-10')
    expect(block('directions')?.querySelector('a')?.getAttribute('href')).toBe(
      '/admin/finance?tab=report&month=2026-10',
    )
    expect(block('masters')?.querySelector('a')?.getAttribute('href')).toBe(
      '/admin/finance?tab=accruals&month=2026-10',
    )
  })

  it.each([
    ['a role without Finance', () => mockRoleLevels({ finance: 'none' })],
    ['a normal build', () => vi.stubGlobal('__FINANCE_DEMO__', false)],
  ])('shows none of them to %s and asks for no report', async (_name, arrange) => {
    arrange()
    await mount()
    await vi.waitFor(() =>
      expect(host?.querySelector('[data-testid="figure-tile"]')).not.toBeNull(),
    )
    if (__FINANCE_DEMO__) await roleLevelsReceived()
    await vi.dynamicImportSettled()

    expect([block('margin'), block('directions'), block('masters')]).toEqual([null, null, null])
    expect(readReport).not.toHaveBeenCalled()
    expect(readAccruals).not.toHaveBeenCalled()
  })

  it('shows none of them while the levels are unknown', async () => {
    vi.spyOn(accessApi, 'getMyAdminAccess').mockReturnValue(new Promise(() => {}))
    await mount()
    await vi.waitFor(() =>
      expect(host?.querySelector('[data-testid="figure-tile"]')).not.toBeNull(),
    )
    await vi.dynamicImportSettled()

    expect([block('margin'), block('directions'), block('masters')]).toEqual([null, null, null])
    expect(readReport).not.toHaveBeenCalled()
  })

  it('says so when the month has no sessions and no accruals', async () => {
    readReport.mockImplementation(async () =>
      // The two segments always arrive, at zero here.
      report({ revenue_cents: 0, margin_cents: 0 }),
    )
    readAccruals.mockImplementation(async () => accruals(0))
    await open()

    await vi.waitFor(() =>
      expect(text(block('directions'))).toContain('За этот месяц нет оплачиваемых сессий'),
    )
    await vi.waitFor(() => expect(text(block('masters'))).toContain('За этот месяц нет начислений'))
  })

  it('shows a failed first read in each block, and retries', async () => {
    readReport.mockImplementationOnce(async () => {
      throw new Error('down')
    })
    readAccruals.mockImplementationOnce(async () => {
      throw new Error('down')
    })
    await open()
    await vi.waitFor(() => expect(retryIn(block('masters'))).toBeDefined())
    expect(text(block('margin'))).toContain('—')
    expect(text(block('directions'))).toContain('Не удалось загрузить отчёт за месяц')
    expect(toastError).not.toHaveBeenCalled()

    retryIn(block('margin'))?.click()
    retryIn(block('masters'))?.click()

    await vi.waitFor(() => expect(text(block('margin'))).toContain(money(25000)))
    await vi.waitFor(() => expect(items('masters')).toHaveLength(4))
    expect(items('directions')).toHaveLength(3)
  })

  it('keeps the figures when a background refetch fails, and tells each request once', async () => {
    await open()
    await vi.waitFor(() => expect(items('masters')).toHaveLength(4))
    readReport.mockImplementation(async () => {
      throw new Error('down')
    })
    readAccruals.mockImplementation(async () => {
      throw new Error('down')
    })

    returnToApp()
    await vi.waitFor(() => expect(toastError).toHaveBeenCalledTimes(2))
    returnToApp()
    await vi.waitFor(() => expect(readReport).toHaveBeenCalledTimes(3))
    await vi.dynamicImportSettled()

    expect(toastError.mock.calls.map(([message]) => message).sort()).toEqual([
      'Не удалось загрузить начисления',
      'Не удалось загрузить отчёт за месяц',
    ])
    expect(text(block('margin'))).toContain(money(25000))
    expect(items('directions')).toHaveLength(3)
    expect(items('masters')).toHaveLength(4)
  })
})
