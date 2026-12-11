// =============================================================================
// VELO Frontend -- InvoicesPanel and InvoiceCard tests (FE-354)
// =============================================================================
//
// What the company invoices own: they write the data layer's figures as they
// come (in the data's currency, multiplying and adding nothing), keep the
// month, the half and the open company in the URL, show the events and the
// sessions a sum is checked against, and set the "issued" mark. The invented
// figures of the demo are api/financeReports.test.ts. The seam mocked is
// @/api/financeReports.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import { createMemoryHistory, createRouter, type Router } from 'vue-router'
import { createPinia, setActivePinia } from 'pinia'
import { PiniaColada } from '@pinia/colada'
import { coladaOptions } from '@/composables/queries/setup'
import InvoicesPanel from '@/components/console/finance/InvoicesPanel.vue'
import { ApiResponseError } from '@/api/client'
import * as reportsApi from '@/api/financeReports'
import type { FinanceHalf } from '@/api/financeReports'
import type {
  CompanyInvoiceDetail,
  CompanyInvoiceEventLine,
  CompanyInvoiceLine,
  CompanyInvoiceRow,
  CompanyInvoices,
} from '@/api/types'
import { useAuthStore } from '@/stores/auth'
import { mockRoleLevels, roleLevelsReceived } from '@/composables/console/useConsoleAccess.testing'

vi.mock('@/api/financeReports')

// The file is written elsewhere (excelFile.test.ts): here, which one a button saves.
const saveExcel = vi.hoisted(() => vi.fn())
vi.mock('@/components/console/finance/excelFile', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/console/finance/excelFile')>()),
  saveExcel,
}))

const toastError = vi.fn()
const toastSuccess = vi.fn()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: toastError, success: toastSuccess, info: vi.fn() }),
}))

const media = vi.hoisted(() => ({ max: 1920 }))
vi.mock('@/composables/useMediaQuery', async () => {
  const { computed } = await import('vue')
  return {
    // A window `media.max` px wide.
    useMediaQuery: (query: string) =>
      computed(() => media.max <= Number(/max-width: (\d+)px/.exec(query)?.[1] ?? 0)),
  }
})

function company(id: string, over: Partial<CompanyInvoiceRow> = {}): CompanyInvoiceRow {
  return {
    company_id: id,
    company_name: `Company ${id}`,
    sessions: 3,
    events: 0,
    price_state: 'single',
    unit_price_cents: 40_00,
    events_amount_cents: 0,
    // Not 3 x 40 on purpose: a screen that multiplied would show another sum.
    amount_cents: 999_00,
    status: 'due',
    issued_at: null,
    changed_since_issue: false,
    ...over,
  }
}

let list: CompanyInvoiceRow[]
let totals: Pick<CompanyInvoices, 'total_events' | 'companies_without_price'>

function invoices(month: string, half: FinanceHalf): CompanyInvoices {
  return {
    month,
    half,
    period_start: half === 1 ? `${month}-01` : `${month}-16`,
    period_end: half === 1 ? `${month}-15` : `${month}-30`,
    currency: 'PLN',
    items: list,
    // Not the sums of the rows either.
    total_sessions: 77,
    total_amount_cents: 5_000_00,
    ...totals,
  }
}

function line(id: string, over: Partial<CompanyInvoiceLine> = {}): CompanyInvoiceLine {
  return {
    booking_id: id,
    practice_id: 'p1',
    practice_title: `Practice ${id}`,
    scheduled_at: '2026-11-14T10:00:00Z',
    session_date: '2026-11-14',
    member_name: `Member ${id}`,
    outcome: 'attended',
    price_cents: 40_00,
    ...over,
  }
}

let lines: CompanyInvoiceLine[]

function event(id: string, over: Partial<CompanyInvoiceEventLine> = {}): CompanyInvoiceEventLine {
  return {
    practice_id: id,
    practice_title: `Event ${id}`,
    scheduled_at: '2026-11-10T10:00:00Z',
    session_date: '2026-11-10',
    service_kind: 'webinar',
    master_name: `Master ${id}`,
    price_cents: 200_00,
    ...over,
  }
}

let eventLines: CompanyInvoiceEventLine[]

function detail(companyId: string, month: string, half: FinanceHalf): CompanyInvoiceDetail {
  const row = list.find((item) => item.company_id === companyId)
  if (!row) throw new Error('no such invoice')
  return {
    ...row,
    month,
    half,
    period_start: half === 1 ? `${month}-01` : `${month}-16`,
    period_end: half === 1 ? `${month}-15` : `${month}-30`,
    currency: 'PLN',
    // Not the counts of the lines: the screen writes what it is told.
    counts: { attended: 7, late_cancel: 2, no_show: 1 },
    lines,
    event_lines: eventLines,
  }
}

let app: App | null = null
let host: HTMLElement | null = null
let router: Router

async function flush(): Promise<void> {
  for (let n = 0; n < 8; n++) await nextTick()
  await new Promise((resolve) => setTimeout(resolve, 0))
  for (let n = 0; n < 4; n++) await nextTick()
}

async function mount(url = '/admin/finance?month=2026-10'): Promise<void> {
  router = createRouter({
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
  useAuthStore().user = { timezone: 'Europe/Kyiv' } as NonNullable<
    ReturnType<typeof useAuthStore>['user']
  >
  app = createApp(InvoicesPanel)
    .use(createTestI18n())
    .use(router)
    .use(pinia)
    .use(PiniaColada, coladaOptions)
  app.mount(host)
  await flush()
}

/** Text with every run of spaces (Intl uses no-break ones) as one space. */
function text(el: Element | null | undefined): string {
  return el?.textContent?.replace(/\s+/g, ' ').trim() ?? ''
}
function get<T extends Element = HTMLElement>(selector: string): T {
  const found = host?.querySelector<T>(selector)
  if (!found) throw new Error(`no ${selector}`)
  return found
}
function rowsOf(table: string): string[][] {
  return Array.from(
    host?.querySelectorAll(
      `${table} [data-testid="console-table-row"], ${table} [data-testid="console-table-footer"]`,
    ) ?? [],
  ).map((row) => Array.from(row.querySelectorAll('[role="cell"]')).map((cell) => words(cell)))
}
/** The text nodes of a cell, one space between them: two lines read as two words. */
function words(el: Element): string {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  const parts: string[] = []
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    parts.push(node.textContent ?? '')
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim()
}
const companyRows = () => rowsOf('.finance-invoices__table')
const sessionRows = () => rowsOf('.invoice-card__lines')
const eventRows = () => rowsOf('.invoice-card__events')
function button(label: string): HTMLButtonElement {
  const found = Array.from(host?.querySelectorAll('button') ?? []).find((b) =>
    text(b).startsWith(label),
  )
  if (!found) throw new Error(`no button ${label}`)
  return found
}
const cardTitle = () => text(host?.querySelector('[data-testid="invoice-card"] h2'))
const sum = () =>
  Array.from(get('[data-testid="invoice-sum"]').querySelectorAll('span')).map((s) => text(s))
const askedLists = () => vi.mocked(reportsApi.getFinanceInvoices).mock.calls
const askedCompanies = () => vi.mocked(reportsApi.getFinanceInvoice).mock.calls.map(([id]) => id)

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-11-20T12:00:00Z'))
  media.max = 1920
  list = [company('a'), company('b', { status: 'issued', issued_at: '2026-11-18T09:00:00Z' })]
  lines = [
    line('1'),
    line('2', {
      outcome: 'late_cancel',
      scheduled_at: '2026-11-12T10:00:00Z',
      session_date: '2026-11-12',
    }),
    line('3', { outcome: 'no_show' }),
  ]
  eventLines = []
  totals = { total_events: 0, companies_without_price: 0 }
  toastError.mockReset()
  toastSuccess.mockReset()
  saveExcel.mockReset()
  vi.mocked(reportsApi.getFinanceInvoices)
    .mockReset()
    .mockImplementation(async (month, half) => invoices(month, half))
  vi.mocked(reportsApi.getFinanceInvoice)
    .mockReset()
    .mockImplementation(async (id, month, half) => detail(id, month, half))
  vi.mocked(reportsApi.setFinanceInvoiceIssued)
    .mockReset()
    .mockImplementation(async (id, _month, _half, issued) => {
      list = list.map((item) =>
        item.company_id === id
          ? {
              ...item,
              status: issued ? 'issued' : 'due',
              issued_at: issued ? '2026-11-20T12:00:00Z' : null,
            }
          : item,
      )
      return list.find((item) => item.company_id === id) as CompanyInvoiceRow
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
  vi.unstubAllEnvs()
})

describe('InvoicesPanel', () => {
  it('writes the companies and the totals of the data layer, in its currency', async () => {
    await mount()

    expect(companyRows()).toEqual([
      ['Company a', '3', '40 zł', '999 zł', 'К выставлению'],
      ['Company b', '3', '40 zł', '999 zł', 'Выставлен'],
      ['Итого', '77', '', '5 000 zł', ''],
    ])
    // The totals are not a control.
    expect(get('[data-testid="console-table-footer"]').getAttribute('tabindex')).toBeNull()
  })

  it('opens the first company, with the sum and the sessions it is checked against', async () => {
    await mount()

    expect(cardTitle()).toBe('Company a · 1–15 октября')
    expect(sum()).toEqual(['3 сессии × 40 zł', '999 zł'])
    expect(sessionRows()).toEqual([
      ['14.11', 'Member 1 Practice 1', 'Проведена'],
      ['12.11', 'Member 2 Practice 2', 'Поздняя отмена'],
      ['14.11', 'Member 3 Practice 3', 'Неявка'],
    ])
  })

  it('filters the sessions by outcome, with the counts as they came', async () => {
    await mount()

    const filter = get('[data-testid="invoice-card"] [role="tablist"]')
    expect(Array.from(filter.querySelectorAll('[role="tab"]')).map((t) => text(t))).toEqual([
      'Все · 3',
      'Проведены · 7',
      'Поздние отмены · 2',
      'Неявки · 1',
    ])

    button('Поздние отмены').click()
    await flush()
    expect(sessionRows()).toEqual([['12.11', 'Member 2 Practice 2', 'Поздняя отмена']])

    button('Все').click()
    await flush()
    expect(sessionRows()).toHaveLength(3)
  })

  // Late on the 15th for the instance, the 16th already for this viewer (Kyiv).
  it('dates a session by the instance, whatever the zones of the viewer and the device', async () => {
    // A device west of UTC reads a bare date as the day before unless told otherwise.
    vi.stubEnv('TZ', 'America/Los_Angeles')
    lines = [line('1', { scheduled_at: '2026-11-15T23:30:00Z', session_date: '2026-11-15' })]
    await mount()

    expect(sessionRows()[0]?.[0]).toBe('15.11')
  })

  it('a picked company rides the URL and its invoice opens with the whole list of sessions', async () => {
    await mount()
    button('Неявки').click()
    await flush()

    const second = host?.querySelectorAll<HTMLElement>('[data-testid="console-table-row"]')[1]
    second?.click()
    await flush()

    expect(router.currentRoute.value.query).toEqual({ month: '2026-10', company: 'b' })
    expect(cardTitle()).toBe('Company b · 1–15 октября')
    expect(sessionRows()).toHaveLength(3)
  })

  it('opens the company of a kept link', async () => {
    await mount('/admin/finance?month=2026-10&company=b')

    expect(cardTitle()).toBe('Company b · 1–15 октября')
    expect(askedCompanies()).toEqual(['b'])
  })

  it('a company the period does not have gives way to the first one', async () => {
    await mount('/admin/finance?month=2026-10&company=gone')

    expect(cardTitle()).toBe('Company a · 1–15 октября')
    expect(askedCompanies()).toEqual(['a'])
  })

  describe('one price does not cover the sessions', () => {
    it.each([
      ['mixed', 'разные', '3 сессии, цены разные', '999 zł', 999_00],
      ['missing', 'не задана', 'Не у всех сессий и мероприятий задана цена', '—', null],
    ] as const)(
      '%s: says so and puts a price on every session',
      async (price_state, inList, formula, amount, amount_cents) => {
        list = [company('a', { price_state, unit_price_cents: null, amount_cents })]
        lines = [line('1'), line('2', { price_cents: null })]
        await mount()

        expect(companyRows()[0]).toEqual(['Company a', '3', inList, amount, 'К выставлению'])
        expect(sum()).toEqual([formula, amount])
        expect(sessionRows()).toEqual([
          ['14.11', 'Member 1 Practice 1', '40 zł', 'Проведена'],
          ['14.11', 'Member 2 Practice 2', 'не задана', 'Проведена'],
        ])
      },
    )
  })

  // FE-388: an event for a company is billed as a whole, on a line of its own.
  describe('the events of a company', () => {
    beforeEach(() => {
      list = [company('a', { events: 2, events_amount_cents: 450_00 })]
      totals = { total_events: 5, companies_without_price: 0 }
      eventLines = [event('e1'), event('e2', { price_cents: 250_00 })]
    })

    it('are counted under the company and under the total', async () => {
      await mount()

      expect(companyRows()).toEqual([
        ['Company a 2 мероприятия', '3', '40 zł', '999 zł', 'К выставлению'],
        ['Итого 5 мероприятий', '77', '', '5 000 zł', ''],
      ])
    })

    it('are lines of their own beside the sessions, with their sum in the formula', async () => {
      await mount()

      expect(sum()).toEqual(['3 сессии × 40 zł + 2 мероприятия на 450 zł', '999 zł'])
      expect(eventRows()).toEqual([
        ['10.11', 'Event e1 Master e1', '200 zł'],
        ['10.11', 'Event e2 Master e2', '250 zł'],
      ])
      expect(sessionRows()).toHaveLength(3)
    })

    it('lead to the practice, where the price is agreed', async () => {
      await mount()

      expect(get<HTMLAnchorElement>('.invoice-card__events a').getAttribute('href')).toBe(
        '/admin/practices/e1',
      )
    })

    // Late on the 15th for the instance, the 16th already for this viewer (Kyiv).
    it('are dated by the instance, whatever the zones of the viewer and the device', async () => {
      // A device west of UTC reads a bare date as the day before unless told otherwise.
      vi.stubEnv('TZ', 'America/Los_Angeles')
      eventLines = [
        event('e1', { scheduled_at: '2026-11-15T23:30:00Z', session_date: '2026-11-15' }),
      ]
      await mount()

      expect(eventRows()[0]?.[0]).toBe('15.11')
    })

    // The demo's events are invented: there is no practice to open.
    it('lead nowhere in a demo build', async () => {
      vi.stubGlobal('__FINANCE_DEMO__', true)
      await mount()

      expect(eventRows()).toHaveLength(2)
      expect(host?.querySelector('.invoice-card__events a')).toBeNull()
    })

    it('alone leave no session filter or table, and no price of a session', async () => {
      list = [
        company('a', {
          sessions: 0,
          events: 1,
          price_state: 'events',
          unit_price_cents: null,
          events_amount_cents: 200_00,
          amount_cents: 200_00,
        }),
      ]
      lines = []
      eventLines = [event('e1')]
      await mount()

      expect(companyRows()[0]).toEqual([
        'Company a 1 мероприятие',
        '0',
        '—',
        '200 zł',
        'К выставлению',
      ])
      expect(sum()).toEqual(['1 мероприятие на 200 zł', '200 zł'])
      expect(eventRows()).toHaveLength(1)
      expect(host?.querySelector('[data-testid="invoice-card"] [role="tablist"]')).toBeNull()
      expect(host?.querySelector('.invoice-card__lines')).toBeNull()
    })

    it('without a price say so on the line, and the total names the company left out', async () => {
      list = [
        company('a', {
          events: 1,
          price_state: 'missing',
          events_amount_cents: null,
          amount_cents: null,
        }),
      ]
      totals = { total_events: 1, companies_without_price: 1 }
      eventLines = [event('e1', { price_cents: null })]
      await mount()

      expect(eventRows()).toEqual([['10.11', 'Event e1 Master e1', 'не задана']])
      expect(text(get('[data-testid="invoices-without-price"]'))).toBe(
        'Без цены: 1 компания, её сумма не входит в итог',
      )
    })
  })

  // A company whose invoice was marked and then lost every billable booking.
  it('says there is nothing left to bill on an emptied invoice', async () => {
    list = [
      company('a', {
        sessions: 0,
        price_state: 'empty',
        unit_price_cents: null,
        amount_cents: 0,
        status: 'issued',
        issued_at: '2026-11-18T09:00:00Z',
        changed_since_issue: true,
      }),
    ]
    lines = []
    await mount()

    expect(sum()).toEqual(['Нет сессий и мероприятий', '0 zł'])
  })

  it('names a deleted company that left no name', async () => {
    list = [company('a', { company_name: null })]
    await mount()

    expect(companyRows()[0]?.[0]).toBe('Удалённая компания')
    expect(cardTitle()).toBe('Удалённая компания · 1–15 октября')
  })

  describe('the half of the month', () => {
    it('rides the URL and asks for its own period', async () => {
      await mount()

      button('16–31').click()
      await flush()

      expect(router.currentRoute.value.query).toEqual({ month: '2026-10', half: '2' })
      expect(askedLists().at(-1)).toEqual(['2026-10', 2])
      expect(cardTitle()).toBe('Company a · 16–30 октября')
    })

    it.each([
      ['2026-11-15T12:00:00Z', '/admin/finance', ['2026-11', 1]],
      ['2026-11-16T12:00:00Z', '/admin/finance', ['2026-11', 2]],
      ['2026-11-20T12:00:00Z', '/admin/finance?month=2026-10', ['2026-10', 1]],
      ['2026-11-20T12:00:00Z', '/admin/finance?half=1', ['2026-11', 1]],
      ['2026-11-20T12:00:00Z', '/admin/finance?half=3', ['2026-11', 2]],
    ])('on %s the address %s means %j', async (now, url, asked) => {
      vi.setSystemTime(new Date(now))
      await mount(url)

      expect(askedLists()).toEqual([asked])
    })
  })

  describe('the issued mark', () => {
    it('marks a due invoice and shows the new status in the list and the card', async () => {
      await mount()

      button('Отметить: счёт выставлен').click()
      await flush()

      expect(reportsApi.setFinanceInvoiceIssued).toHaveBeenCalledWith('a', '2026-10', 1, true)
      expect(toastSuccess).toHaveBeenCalledWith('Счёт отмечен выставленным')
      expect(companyRows()[0]?.[4]).toBe('Выставлен')
      expect(text(get('[data-testid="invoice-issued"]'))).toBe('Отмечен выставленным 20.11.2026')
      expect(get('[data-testid="invoice-unmark"]')).toBeTruthy()
    })

    it('takes the mark back', async () => {
      await mount('/admin/finance?month=2026-10&company=b')

      button('Снять отметку').click()
      await flush()

      expect(reportsApi.setFinanceInvoiceIssued).toHaveBeenCalledWith('b', '2026-10', 1, false)
      expect(toastSuccess).toHaveBeenCalledWith('Отметка снята')
      expect(companyRows()[1]?.[4]).toBe('К выставлению')
      expect(host?.querySelector('[data-testid="invoice-issued"]')).toBeNull()
    })

    it('is off while the period runs, and says why', async () => {
      list = [company('a', { status: 'open' })]
      await mount()

      const mark = get<HTMLButtonElement>('[data-testid="invoice-mark"]')
      expect(mark.disabled).toBe(true)
      expect(text(document.getElementById(mark.getAttribute('aria-describedby') ?? ''))).toBe(
        'Отметить можно после окончания периода',
      )
    })

    it('is sent once however often it is pressed while it runs', async () => {
      let done: (row: CompanyInvoiceRow) => void = () => {}
      vi.mocked(reportsApi.setFinanceInvoiceIssued).mockImplementation(
        () => new Promise((resolve) => (done = resolve)),
      )
      await mount()

      const mark = get<HTMLButtonElement>('[data-testid="invoice-mark"]')
      mark.click()
      mark.click()
      await flush()
      expect(mark.disabled).toBe(true)
      done(company('a', { status: 'issued' }))
      await flush()

      expect(reportsApi.setFinanceInvoiceIssued).toHaveBeenCalledTimes(1)
    })

    it('a 409 says the period still runs and reads the statuses again', async () => {
      vi.mocked(reportsApi.setFinanceInvoiceIssued).mockRejectedValue(
        new ApiResponseError(409, 'conflict'),
      )
      await mount()
      list = [company('a', { status: 'open' })]

      button('Отметить: счёт выставлен').click()
      await flush()

      expect(toastError).toHaveBeenCalledWith('Период ещё идёт')
      expect(companyRows()[0]?.[4]).toBe('Период идёт')
    })

    it('a 409 for a missing price says so and reads the invoice again', async () => {
      vi.mocked(reportsApi.setFinanceInvoiceIssued).mockRejectedValue(
        new ApiResponseError(409, 'conflict', 'price_missing'),
      )
      await mount()
      list = [company('a', { price_state: 'missing', amount_cents: null })]

      button('Отметить: счёт выставлен').click()
      await flush()

      expect(toastError).toHaveBeenCalledWith(
        'Отметить можно, когда у всех сессий и мероприятий есть цена',
      )
      expect(companyRows()[0]?.[3]).toBe('—')
    })

    it.each([
      ['an invoice with nothing left', 'invoice_not_found'],
      ['a company that is gone', 'company_not_found'],
    ])('a 404 for %s says so and reads the list again', async (_name, code) => {
      list = [company('a'), company('b')]
      vi.mocked(reportsApi.setFinanceInvoiceIssued).mockRejectedValue(
        new ApiResponseError(404, 'not_found', code),
      )
      await mount()
      list = [company('b')]

      button('Отметить: счёт выставлен').click()
      await flush()

      expect(toastError).toHaveBeenCalledWith('У этой компании нет сессий и мероприятий за период')
      expect(companyRows().map((row) => row[0])).toEqual(['Company b', 'Итого'])
    })

    it('is off while a price is missing, and says why', async () => {
      list = [company('a', { price_state: 'missing', amount_cents: null })]
      await mount()

      const mark = get<HTMLButtonElement>('[data-testid="invoice-mark"]')
      expect(mark.disabled).toBe(true)
      expect(text(document.getElementById(mark.getAttribute('aria-describedby') ?? ''))).toBe(
        'Отметить можно, когда у всех сессий и мероприятий есть цена',
      )
    })

    // A line without a price can join an invoice that is already marked.
    it('says nothing about marking on an issued invoice with a price missing', async () => {
      list = [
        company('a', {
          status: 'issued',
          issued_at: '2026-11-18T09:00:00Z',
          price_state: 'missing',
          amount_cents: null,
        }),
      ]
      await mount()

      expect(button('Снять отметку').disabled).toBe(false)
      expect(text(host)).not.toContain('Отметить можно')
    })

    it('says when an issued invoice has changed since the mark', async () => {
      list = [
        company('a', {
          status: 'issued',
          issued_at: '2026-11-18T09:00:00Z',
          changed_since_issue: true,
        }),
      ]
      await mount()

      expect(text(get('[data-testid="invoice-changed"]'))).toBe(
        'Состав или сумма изменились после отметки',
      )
    })

    it.each([
      ['a network failure', new Error('down')],
      ['a server error', new ApiResponseError(500, 'boom')],
    ])('%s is told and leaves the invoice as it was', async (_name, failure) => {
      vi.mocked(reportsApi.setFinanceInvoiceIssued).mockRejectedValue(failure)
      await mount()

      button('Отметить: счёт выставлен').click()
      await flush()

      expect(toastError).toHaveBeenCalledWith(
        expect.stringContaining('Не удалось изменить отметку'),
      )
      expect(toastSuccess).not.toHaveBeenCalled()
      expect(companyRows()[0]?.[4]).toBe('К выставлению')
    })
  })

  describe('a window too narrow for the list and the invoice together', () => {
    beforeEach(() => {
      media.max = 800
    })

    it('shows the list until a company is picked, and the way back from it', async () => {
      await mount()
      expect(host?.querySelector('[data-testid="invoice-card"]')).toBeNull()
      // The status moved under the name, the price column is gone.
      expect(companyRows()[0]).toEqual(['Company a К выставлению', '3', '999 zł'])

      host?.querySelector<HTMLElement>('[data-testid="console-table-row"]')?.click()
      await flush()
      expect(cardTitle()).toBe('Company a · 1–15 октября')
      expect(host?.querySelector('.finance-invoices__table')).toBeNull()

      get('[data-testid="invoices-back"]').click()
      await flush()
      expect(host?.querySelector('.finance-invoices__table')).not.toBeNull()
    })

    it('a company the period does not have says so, with the way back', async () => {
      await mount('/admin/finance?month=2026-10&company=gone')

      expect(text(host)).toContain('У этой компании нет сессий и мероприятий за период')
      expect(get('[data-testid="invoices-back"]')).toBeTruthy()
    })
  })

  it('a period without billable sessions shows the list alone and asks for no invoice', async () => {
    list = []
    await mount('/admin/finance?month=2026-10&company=a')

    expect(text(host?.querySelector('.console-table__empty'))).toBe(
      'За этот период нет оплачиваемых сессий и мероприятий',
    )
    expect(companyRows()).toEqual([])
    expect(host?.querySelector('[data-testid="invoice-card"]')).toBeNull()
    expect(text(host)).not.toContain('У этой компании нет')
    expect(askedCompanies()).toEqual([])
  })

  it("Excel saves the half on screen, and the open company's invoice with every session", async () => {
    await mount()
    // The file is the invoice, not the outcome the table is narrowed to.
    button('Неявки').click()
    await flush()

    button('Выгрузить в Excel').click()
    button('Excel по компании').click()
    await flush()

    const [halfSheet, companySheet] = saveExcel.mock.calls.map(
      ([sheet]) => sheet as { name: string; rows: unknown[][] },
    )
    expect(halfSheet?.name).toBe('К выставлению 2026-10 01-15')
    expect(companySheet?.name).toBe('Company a 2026-10 01-15')
    const members = companySheet?.rows.map((row) => row[1])
    expect(members).toEqual(expect.arrayContaining(lines.map((l) => l.member_name)))
  })

  it('a failed list offers a retry that reads again', async () => {
    vi.mocked(reportsApi.getFinanceInvoices).mockRejectedValueOnce(new Error('down'))
    await mount()
    expect(companyRows()).toEqual([])

    button('Повторить').click()
    await flush()

    expect(companyRows()).toHaveLength(3)
  })

  it('a failed invoice offers its own retry next to the list', async () => {
    vi.mocked(reportsApi.getFinanceInvoice).mockRejectedValueOnce(new Error('down'))
    await mount()
    expect(companyRows()).toHaveLength(3)
    expect(host?.querySelector('[data-testid="invoice-sum"]')).toBeNull()

    button('Повторить').click()
    await flush()

    expect(sum()[1]).toBe('999 zł')
  })

  it('a refetch on return keeps the list and the invoice; a failed one is told', async () => {
    await mount()
    vi.mocked(reportsApi.getFinanceInvoices).mockRejectedValue(new Error('down'))
    vi.mocked(reportsApi.getFinanceInvoice).mockRejectedValue(new Error('down'))

    for (let n = 0; n < 2; n++) {
      document.dispatchEvent(new Event('visibilitychange'))
      await flush()
    }

    expect(askedLists().length).toBeGreaterThan(1)
    expect(companyRows()).toHaveLength(3)
    expect(sum()[1]).toBe('999 zł')
    // Once for the list, once for the invoice.
    expect(toastError).toHaveBeenCalledTimes(2)
  })
})

// FE-371: the "issued" mark is set and taken back by a role that manages Finance.
describe.each(['manage', 'view'] as const)('InvoicesPanel at Finance "%s"', (level) => {
  it.each([
    ['a', 'invoice-mark'],
    ['b', 'invoice-unmark'],
  ])('offers the mark of company %s to a role that may set it', async (id, control) => {
    vi.stubGlobal('__FINANCE_DEMO__', true)
    mockRoleLevels({ finance: level })
    await mount(`/admin/finance?month=2026-10&company=${id}`)
    await roleLevelsReceived()
    await flush()

    expect(sessionRows().length).toBeGreaterThan(0)
    expect(host?.querySelector(`[data-testid="${control}"]`) !== null).toBe(level === 'manage')
  })
})
