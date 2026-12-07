// =============================================================================
// VELO Frontend -- AccrualsPanel tests (FE-355)
// =============================================================================
//
// What the master accruals own: they write the data layer's figures as they
// come (in the data's currency, adding nothing up), show payouts only while the
// data has them, and have their loading, error, empty and background-refetch
// states. The month in the URL is the finance bar's, tested in ReportPanel. The
// invented figures of the demo are api/financeReports.test.ts. The seam mocked
// is @/api/financeReports.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { createPinia, setActivePinia } from 'pinia'
import { PiniaColada } from '@pinia/colada'
import { coladaOptions } from '@/composables/queries/setup'
import AccrualsPanel from '@/components/console/finance/AccrualsPanel.vue'
import * as reportsApi from '@/api/financeReports'
import type { FinanceAccrualRow, FinanceAccruals } from '@/api/financeReports'

vi.mock('@/api/financeReports')

const toastError = vi.fn()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: toastError, success: vi.fn(), info: vi.fn() }),
}))

function master(id: string, over: Partial<FinanceAccrualRow> = {}): FinanceAccrualRow {
  return {
    master_id: id,
    name: `Master ${id}`,
    methods: ['Yoga', 'Breath'],
    attended: 10,
    late_cancel_and_no_show: 2,
    // Not 10 + 2 and not payable x rate: the screen writes what it is told.
    payable_sessions: 11,
    rate_state: 'single',
    rate_cents: 25_00,
    accrued_cents: 999_00,
    paid_cents: 999_00,
    payout_status: 'paid',
    ...over,
  }
}

function accruals(over: Partial<FinanceAccruals> = {}): FinanceAccruals {
  return {
    month: '2026-11',
    currency: 'PLN',
    items: [
      master('a'),
      master('b', {
        methods: [],
        rate_state: 'mixed',
        rate_cents: null,
        payout_status: 'partial',
      }),
      master('c', { rate_state: 'missing', rate_cents: null, payout_status: 'due' }),
    ],
    totals: {
      masters: 38,
      attended: 374,
      late_cancel_and_no_show: 38,
      payable_sessions: 400,
      accrued_cents: 10_480_00,
      average_rate_cents: 25_40,
      paid_cents: 6_200_00,
      remaining_cents: 4_000_00,
    },
    ...over,
  }
}

function withoutPayouts(): FinanceAccruals {
  const full = accruals()
  return {
    ...full,
    items: full.items.map((item) => ({ ...item, paid_cents: null, payout_status: null })),
    totals: { ...full.totals, paid_cents: null, remaining_cents: null },
  }
}

let app: App | null = null
let host: HTMLElement | null = null

async function flush(): Promise<void> {
  for (let n = 0; n < 6; n++) await nextTick()
  await new Promise((resolve) => setTimeout(resolve, 0))
  await nextTick()
}

async function mount(url = '/admin/finance'): Promise<void> {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/admin/finance', component: { render: () => null } }],
  })
  await router.push(url)
  await router.isReady()
  host = document.createElement('div')
  document.body.appendChild(host)
  const pinia = createPinia()
  setActivePinia(pinia)
  app = createApp(AccrualsPanel)
    .use(createTestI18n())
    .use(router)
    .use(pinia)
    .use(PiniaColada, coladaOptions)
  app.mount(host)
  await flush()
}

/** The text nodes of an element, one space between them (Intl's spaces folded). */
function words(el: Element | null | undefined): string {
  if (!el) return ''
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  const parts: string[] = []
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    parts.push(node.textContent ?? '')
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim()
}
const cells = (row: Element) =>
  Array.from(row.querySelectorAll('[role="cell"]')).map((cell) => words(cell))
const head = () =>
  Array.from(host?.querySelectorAll('[role="columnheader"]') ?? []).map((c) => words(c))
const masterRows = () =>
  Array.from(host?.querySelectorAll('[data-testid="console-table-row"]') ?? []).map(cells)
const footer = () => {
  const row = host?.querySelector('[data-testid="console-table-footer"]')
  return row ? cells(row) : null
}
function tile(id: string): string[] {
  const el = host?.querySelector(`[data-testid="accruals-tile-${id}"]`)
  return Array.from(el?.querySelectorAll(':scope > span') ?? []).map((span) => words(span))
}
function button(label: string): HTMLButtonElement | undefined {
  return Array.from(host?.querySelectorAll('button') ?? []).find((b) => words(b) === label)
}
const askedMonths = () =>
  vi.mocked(reportsApi.getFinanceAccruals).mock.calls.map(([month]) => month)

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-11-15T12:00:00Z'))
  toastError.mockReset()
  vi.mocked(reportsApi.getFinanceAccruals).mockReset().mockResolvedValue(accruals())
})

afterEach(() => {
  app?.unmount()
  host?.remove()
  app = null
  host = null
  vi.useRealTimers()
})

describe('AccrualsPanel', () => {
  it('writes the figures over all masters', async () => {
    await mount()

    expect(tile('accrued')).toEqual(['Начислено за месяц', '10 480 zł', '38 мастеров'])
    expect(tile('payable')).toEqual([
      'Сессий к начислению',
      '400',
      'проведено 374 · отмены и неявки 38',
    ])
    expect(tile('average')).toEqual(['Средняя ставка', '25,40 zł', 'за сессию'])
    expect(tile('paid')).toEqual(['Уже выплачено', '6 200 zł', 'остаток 4 000 zł'])
  })

  it('writes one row per master and the totals under them, as they came', async () => {
    await mount()

    expect(head()).toEqual([
      'Мастер',
      'Проведено',
      'Поздние отмены и неявки',
      'К начислению',
      'Ставка',
      'Начислено',
      'Выплата',
    ])
    expect(masterRows()).toEqual([
      ['MA Master a Yoga, Breath', '10', '2', '11', '25 zł', '999 zł', 'Выплачено'],
      ['MB Master b', '10', '2', '11', 'разные', '999 zł', 'Частично'],
      ['MC Master c Yoga, Breath', '10', '2', '11', 'не задана', '999 zł', 'К выплате'],
    ])
    expect(footer()).toEqual(['Итого · 38 мастеров', '374', '38', '400', '', '10 480 zł', ''])
  })

  it('without a source of payouts has neither the payout column nor its tile', async () => {
    vi.mocked(reportsApi.getFinanceAccruals).mockResolvedValue(withoutPayouts())
    await mount()

    expect(head()).not.toContain('Выплата')
    expect(masterRows()[0]).toHaveLength(6)
    expect(footer()).toHaveLength(6)
    expect(host?.querySelector('[data-testid="accruals-tile-paid"]')).toBeNull()
    expect(host?.querySelector('[data-testid="accruals-tile-accrued"]')).not.toBeNull()
  })

  it('a month without sessions keeps its zero figures and says so', async () => {
    vi.mocked(reportsApi.getFinanceAccruals).mockResolvedValue(
      accruals({
        items: [],
        totals: {
          masters: 0,
          attended: 0,
          late_cancel_and_no_show: 0,
          payable_sessions: 0,
          accrued_cents: 0,
          average_rate_cents: null,
          paid_cents: 0,
          remaining_cents: 0,
        },
      }),
    )
    await mount()

    expect(tile('accrued')[1]).toBe('0 zł')
    expect(tile('average')[1]).toBe('—')
    expect(masterRows()).toEqual([])
    expect(footer()).toBeNull()
    expect(words(host?.querySelector('.console-table__empty'))).toBe('За этот месяц нет начислений')
  })

  it('asks for the month of the address; Excel is off until the backend exports it', async () => {
    await mount('/admin/finance?month=2026-08')

    expect(askedMonths()).toEqual(['2026-08'])
    expect(button('Выгрузить в Excel')?.disabled).toBe(true)
  })

  it('a failed read offers a retry that reads again', async () => {
    vi.mocked(reportsApi.getFinanceAccruals).mockRejectedValueOnce(new Error('down'))
    await mount()
    expect(masterRows()).toEqual([])

    button('Повторить')?.click()
    await flush()

    expect(masterRows()).toHaveLength(3)
  })

  it('a refetch on return keeps the figures; a failed one is told once', async () => {
    await mount()
    vi.mocked(reportsApi.getFinanceAccruals).mockRejectedValue(new Error('down'))

    for (let n = 0; n < 2; n++) {
      document.dispatchEvent(new Event('visibilitychange'))
      await flush()
    }

    expect(askedMonths().length).toBeGreaterThan(1)
    expect(masterRows()).toHaveLength(3)
    expect(toastError).toHaveBeenCalledTimes(1)
  })
})
