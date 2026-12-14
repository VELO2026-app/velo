// =============================================================================
// VELO Frontend -- AccrualsPanel tests (FE-355)
// =============================================================================
//
// What the master accruals own: they write the data layer's figures as they
// come (in the data's currency, adding nothing up), count the company events
// apart from the sessions and list each on its own line (FE-388), say where a
// rate is missing, and have their loading, error, empty and background-refetch
// states. The month in the URL is
// the finance bar's, tested in ReportPanel. The invented figures of the demo are
// api/financeReports.test.ts. The seam mocked is the requests of
// @/api/financeReports: its type guard stays real.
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
import type { AccrualRow, Accruals } from '@/api/types'

vi.mock('@/api/financeReports', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/financeReports')>()),
  getFinanceAccruals: vi.fn(),
}))

// The file is written elsewhere (excelFile.test.ts): here, which one a button saves.
const saveExcel = vi.hoisted(() => vi.fn())
vi.mock('@/components/console/finance/excelFile', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/console/finance/excelFile')>()),
  saveExcel,
}))

// A demo build's events are invented: the flag is a build literal, mocked here.
const demo = vi.hoisted(() => ({ reports: null as 'demo' | null }))
vi.mock('@/utils/console/options', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/console/options')>()),
  consoleFinanceReports: () => demo.reports,
}))

const toastError = vi.fn()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: toastError, success: vi.fn(), info: vi.fn() }),
}))

/** As many lines as the row's events, as the API gives them (BE-342). */
function eventLines(id: string, count: number): AccrualRow['event_lines'] {
  return Array.from({ length: count }, (_, i) => ({
    practice_id: `practice-${id}-${i + 1}`,
    practice_title: `Webinar ${i + 1}`,
    scheduled_at: `2026-11-${10 + i}T12:00:00Z`,
    session_date: `2026-11-${10 + i}`,
    service_kind: 'webinar',
    company_id: 'company-1',
    company_name: 'Northwind',
    rate_cents: 100_00,
  }))
}

function master(id: string, over: Partial<AccrualRow> = {}): AccrualRow {
  return {
    master_id: id,
    name: `Master ${id}`,
    methods: ['Yoga', 'Breath'],
    attended: 10,
    late_cancel_and_no_show: 2,
    // Not 10 + 2 and not payable x rate: the screen writes what it is told.
    payable_sessions: 11,
    events: 0,
    event_lines: eventLines(id, over.events ?? 0),
    rate_state: 'single',
    rate_cents: 25_00,
    accrued_cents: 999_00,
    ...over,
  }
}

function accruals(over: Partial<Accruals> = {}): Accruals {
  return {
    month: '2026-11',
    currency: 'PLN',
    items: [
      master('a', { events: 2 }),
      master('b', { methods: [], rate_state: 'mixed', rate_cents: null }),
      master('c', { events: 1, rate_state: 'missing', rate_cents: null, accrued_cents: null }),
    ],
    totals: {
      masters: 38,
      attended: 374,
      late_cancel_and_no_show: 38,
      payable_sessions: 400,
      // Not the 2 + 1 of the rows.
      events: 5,
      accrued_cents: 10_480_00,
      masters_without_rate: 1,
      average_rate_cents: 25_40,
    },
    ...over,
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
    routes: [
      { path: '/admin/finance', component: { render: () => null } },
      {
        path: '/admin/practices/:id',
        name: 'console-practices-detail',
        component: { render: () => null },
      },
    ],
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
const card = (id: 'masters' | 'events') => host?.querySelector(`[data-testid="accruals-${id}"]`)
const head = (id: 'masters' | 'events' = 'masters') =>
  Array.from(card(id)?.querySelectorAll('[role="columnheader"]') ?? []).map((c) => words(c))
const tableRows = (id: 'masters' | 'events') =>
  Array.from(card(id)?.querySelectorAll('[data-testid="console-table-row"]') ?? []).map(cells)
const masterRows = () => tableRows('masters')
const footer = () => {
  const row = card('masters')?.querySelector('[data-testid="console-table-footer"]')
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
  demo.reports = null
  toastError.mockReset()
  saveExcel.mockReset()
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

    expect(tile('accrued')).toEqual([
      'Начислено за месяц',
      '10 480 zł',
      '38 мастеров · без ставки: 1',
    ])
    expect(tile('payable')).toEqual(['Сессий к начислению', '400', 'по всем мастерам'])
    expect(tile('average')).toEqual(['Средняя ставка', '25,40 zł', 'за сессию'])
    expect(tile('events')).toEqual(['Мероприятий', '5', 'по своей ставке каждое'])
  })

  it('writes one row per master and the totals under them, as they came', async () => {
    await mount()

    expect(head()).toEqual([
      'Мастер',
      'Проведено',
      'Поздние отмены и неявки',
      'К начислению',
      'Мероприятий',
      'Ставка',
      'Начислено',
    ])
    expect(masterRows()).toEqual([
      ['MA Master a Yoga, Breath', '10', '2', '11', '2', '25 zł', '999 zł'],
      ['MB Master b', '10', '2', '11', '0', 'разные', '999 zł'],
      // A rate is missing: no sum.
      ['MC Master c Yoga, Breath', '10', '2', '11', '1', 'не задана', '—'],
    ])
    expect(footer()).toEqual(['Итого · 38 мастеров', '374', '38', '400', '5', '', '10 480 zł'])
  })

  it('lists each company event on its own line, under the master it is owed to', async () => {
    // An agreed rate of zero is a rate; a missing one is not.
    const zeroSecond = eventLines('a', 2).map((l, i) => (i === 1 ? { ...l, rate_cents: 0 } : l))
    const unagreed = eventLines('c', 1).map((l) => ({ ...l, rate_cents: null }))
    vi.mocked(reportsApi.getFinanceAccruals).mockResolvedValue(
      accruals({
        items: [
          master('a', { events: 2, event_lines: zeroSecond }),
          master('b'),
          master('c', { events: 1, event_lines: unagreed }),
        ],
      }),
    )
    await mount()

    expect(words(card('events')?.querySelector('h2'))).toBe('Мероприятия компаний')
    expect(head('events')).toEqual(['Мастер', 'Дата', 'Мероприятие', 'Ставка'])
    expect(tableRows('events')).toEqual([
      ['Master a', '10.11', 'Webinar 1 Northwind', '100 zł'],
      ['Master a', '11.11', 'Webinar 2 Northwind', '0 zł'],
      ['Master c', '10.11', 'Webinar 1 Northwind', 'не задана'],
    ])
    // The line leads to the practice, where its rate is agreed.
    expect(card('events')?.querySelector('a')?.getAttribute('href')).toBe(
      '/admin/practices/practice-a-1',
    )
  })

  it('has no table of events in a month without them', async () => {
    vi.mocked(reportsApi.getFinanceAccruals).mockResolvedValue(
      accruals({ items: [master('a'), master('b')] }),
    )
    await mount()

    expect(masterRows()).toHaveLength(2)
    expect(card('events')).toBeNull()
  })

  it('links no practice from the invented events of a demo build', async () => {
    demo.reports = 'demo'
    await mount()

    expect(tableRows('events')).toHaveLength(3)
    expect(card('events')?.querySelector('a')).toBeNull()
  })

  it('writes no rate for events alone, and none for a state it has no word for', async () => {
    vi.mocked(reportsApi.getFinanceAccruals).mockResolvedValue(
      accruals({
        items: [
          master('a', { events: 1, payable_sessions: 0, rate_state: 'events', rate_cents: null }),
          master('b', { rate_state: 'something_new', rate_cents: 25_00 }),
        ],
      }),
    )
    await mount()

    expect(masterRows().map((row) => row[5])).toEqual(['—', '—'])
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
          events: 0,
          accrued_cents: 0,
          masters_without_rate: 0,
          average_rate_cents: null,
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

  it('asks for the month of the address, and Excel saves what came for it', async () => {
    vi.mocked(reportsApi.getFinanceAccruals).mockResolvedValue(accruals({ month: '2026-08' }))
    await mount('/admin/finance?month=2026-08')
    expect(askedMonths()).toEqual(['2026-08'])

    button('Выгрузить в Excel')?.click()
    await flush()

    expect(saveExcel).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Начисления мастерам 2026-08' }),
    )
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
