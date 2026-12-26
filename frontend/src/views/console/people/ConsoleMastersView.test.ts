// =============================================================================
// VELO Frontend -- ConsoleMastersView tests (FE-262, slice 1)
// =============================================================================
//
// What the screen decides: which masters a tab asks for, where the tab and the
// page live (the URL), what a row does, how a failed load reads, and that the
// invite dialog mints a link; the paid sessions of the month and the rate
// holding today, and the tab of the issued invite links (FE-369). Real Pinia + Pinia Colada and a real router with the
// console route names; @/api/admin, @/api/financeReports and
// @/api/financePrices are the mocked boundary.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, type App } from 'vue'
import { createMemoryHistory, createRouter, type Router } from 'vue-router'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { PiniaColada, useQueryCache } from '@pinia/colada'
import { adminKeys } from '@/composables/queries/adminKeys'
import { coladaOptions } from '@/composables/queries/setup'
import ConsoleMastersView from '@/views/console/people/ConsoleMastersView.vue'
// Named for src/colada-refresh.test.ts: its background refetch is tested below.
import '@/components/console/people/MasterInvitesPanel.vue'
import * as adminApi from '@/api/admin'
import type { AdminMasterListItem } from '@/api/admin'
import * as reportsApi from '@/api/financeReports'
import * as pricesApi from '@/api/financePrices'
import type { MasterRatesToday } from '@/api/financePrices'
import type { AccrualRow, Accruals, AdminMasterInvite, PricePeriodResponse } from '@/api/types'
import { formatReportMoney } from '@/components/console/finance/reportFormat'
import { ApiResponseError } from '@/api/client'
import { errorMessage } from '@/composables/useApiError'
import { setLocale } from '@/locales'
import { platform } from '@/platform'

vi.mock('@/api/admin')
// The direction filter offers the server's catalog.
vi.mock('@/api/taxonomy', async () => {
  const { TEST_CATALOG: catalog } = await import('@/utils/taxonomy.test.fixture')
  return { getActiveTaxonomy: vi.fn(async () => catalog) }
})
vi.mock('@/api/financeReports')
vi.mock('@/api/financePrices')

// The instance options: the payout balance is the payments option's.
const options = vi.hoisted(() => ({ payments: true }))
vi.mock('@/platform/instance', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/platform/instance')>()),
  isOptionEnabled: (name: string) => (name === 'payments' ? options.payments : true),
}))

vi.mock('@/utils/methodTaxonomy', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/utils/methodTaxonomy')>()
  return { ...actual, primeMethodTaxonomyCatalog: vi.fn().mockResolvedValue(undefined) }
})

const toastError = vi.fn()
const toastSuccess = vi.fn()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: toastError, success: toastSuccess, info: vi.fn() }),
}))

function master(overrides: Partial<AdminMasterListItem> = {}): AdminMasterListItem {
  return {
    id: 'm1',
    telegram_id: 101,
    display_name: 'Anna Lebedeva',
    // The account's name: never shown in the masters' list.
    first_name: 'anya',
    last_name: null,
    avatar_url: null,
    role: 'master',
    is_active: true,
    telegram_username: null,
    phone: null,
    school_names: [],
    master_status: 'verified',
    methods: [],
    practices_count: 12,
    students_count: 40,
    schools_count: 0,
    available_cents: 2500,
    can_create_schools: false,
    ...overrides,
  }
}

const VERIFIED = master({ id: 'm1', display_name: 'Anna Lebedeva' })
const PENDING = master({
  id: 'm2',
  display_name: 'Boris Petrov',
  master_status: 'pending',
})
const REJECTED = master({
  id: 'm3',
  display_name: 'Clara Sokolova',
  master_status: 'rejected',
})
const BY_STATUS: Record<string, AdminMasterListItem[]> = {
  all: [VERIFIED, PENDING, REJECTED],
  pending: [PENDING],
  rejected: [REJECTED],
}

/** One master's row of the month's accruals. */
function accrual(masterId: string, payable: number): AccrualRow {
  return {
    master_id: masterId,
    name: 'Anna Lebedeva',
    methods: [],
    attended: payable,
    late_cancel_and_no_show: 0,
    payable_sessions: payable,
    events: 0,
    event_lines: [],
    rate_state: 'single',
    rate_cents: 150000,
    accrued_cents: payable * 150000,
  }
}

/** The month's accruals the server answers with these rows. */
function accruals(items: AccrualRow[]): Accruals {
  return {
    month: '2026-12',
    currency: 'EUR',
    items,
    totals: {
      masters: items.length,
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

/** A rate holding from the first of the month on. */
function period(cents: number): PricePeriodResponse {
  return {
    amount_cents: cents,
    effective_from: '2026-12-01',
    effective_to: null,
    changed_by_name: 'Admin',
  }
}

/** The rates holding today: the default and each asked master's own. */
function rates(own: Record<string, number | null>, defaultCents: number | null): MasterRatesToday {
  return {
    currency: 'EUR',
    defaultRate: defaultCents === null ? null : period(defaultCents),
    own: Object.fromEntries(
      Object.entries(own).map(([id, cents]) => [id, cents === null ? null : period(cents)]),
    ),
  }
}

const sum = (cents: number): string => formatReportMoney(cents, 'EUR')

let app: App | null = null
let root: HTMLElement | null = null
let router: Router
let pinia: Pinia

const NO_FILTERS = { q: '', direction: '', school: '' }

/** The server: every tab's masters. */
async function serve(status?: string, limit?: number) {
  const items = BY_STATUS[status ?? 'all'] ?? []
  return {
    items,
    total: items.length,
    limit: limit ?? 100,
    offset: 0,
  }
}

/** Colada asks the stale lists again on focus and visibilitychange; the entries are asked the same way here. */
async function askAgain(): Promise<void> {
  await useQueryCache(pinia)
    .invalidateQueries({ key: adminKeys.masters() })
    .catch(() => {})
}

async function mount(url = '/admin/masters', expectRows = true): Promise<HTMLElement> {
  router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/admin/masters', name: 'console-masters', component: ConsoleMastersView },
      {
        path: '/admin/masters/:id',
        name: 'console-masters-detail',
        component: { render: () => null },
      },
    ],
  })
  await router.push(url)
  pinia = createPinia()
  setActivePinia(pinia)
  root = document.createElement('div')
  document.body.appendChild(root)
  app = createApp({ template: '<RouterView />' })
    .use(createTestI18n())
    .use(pinia)
    .use(PiniaColada, coladaOptions)
    .use(router)
  app.mount(root)
  if (expectRows) await vi.waitFor(() => expect(rows().length).toBeGreaterThan(0))
  return root
}

function rows(): HTMLElement[] {
  return Array.from(root?.querySelectorAll<HTMLElement>('[data-testid="console-table-row"]') ?? [])
}

function tabLabels(): string[] {
  return Array.from(root?.querySelectorAll('[role="tab"]') ?? []).map(
    (el) => el.textContent?.replace(/\s+/g, ' ').trim() ?? '',
  )
}

function button(text: string): HTMLButtonElement | undefined {
  return Array.from(document.body.querySelectorAll<HTMLButtonElement>('button')).find(
    (b) => b.textContent?.trim() === text,
  )
}

beforeEach(() => {
  options.payments = true
  toastError.mockReset()
  toastSuccess.mockReset()
  vi.mocked(adminApi.getMastersList).mockReset().mockImplementation(serve)
  vi.mocked(adminApi.getMastersCounts)
    .mockReset()
    .mockResolvedValue({ all: 3, pending: 1, verified: 1, rejected: 1 })
  vi.mocked(adminApi.getActiveSchools).mockReset().mockResolvedValue([])
  vi.mocked(adminApi.inviteMaster).mockReset()
  vi.mocked(reportsApi.getFinanceAccruals)
    .mockReset()
    .mockResolvedValue(accruals([accrual('m1', 7)]))
  vi.mocked(pricesApi.getMasterRatesToday)
    .mockReset()
    .mockImplementation(async (ids) =>
      rates(Object.fromEntries(ids.map((id) => [id, 200000])), 150000),
    )
})

afterEach(async () => {
  app?.unmount()
  root?.remove()
  document.body.querySelectorAll('.v-modal__overlay, .v-modal__scrim').forEach((el) => el.remove())
  app = null
  root = null
  await setLocale('ru')
})

describe('ConsoleMastersView', () => {
  it('shows one row per master of the tab, with the total of every tab on its label', async () => {
    await mount()

    expect(rows().map((r) => r.textContent)).toEqual([
      expect.stringContaining('Anna Lebedeva'),
      expect.stringContaining('Boris Petrov'),
      expect.stringContaining('Clara Sokolova'),
    ])
    await vi.waitFor(() =>
      expect(tabLabels()).toEqual(['Все · 3', 'На проверке · 1', 'Отклонённые · 1', 'Приглашения']),
    )
  })

  it('words a method the seed names in the live locale, with the catalog cold (FE-275)', async () => {
    // primeMethodTaxonomyCatalog is stubbed above: parseMethods does not know "Therapy".
    vi.mocked(adminApi.getMastersList).mockImplementation(async (_status, limit) => ({
      items: [master({ methods: ['Терапия'] })],
      total: 1,
      limit: limit ?? 100,
      offset: 0,
    }))
    await setLocale('uk')
    await mount()

    expect(rows()[0]?.textContent).toContain('Терапія')
    expect(rows()[0]?.textContent).not.toContain('Терапия')
  })

  describe('who a row tells apart (FE-284)', () => {
    /** The muted lines under the name of a row. */
    const subLines = (row: HTMLElement | undefined): string[] =>
      Array.from(row?.querySelectorAll('.person-cell__sub') ?? []).map(
        (el) => el.textContent?.trim() ?? '',
      )

    function serveMasters(items: AdminMasterListItem[]): void {
      vi.mocked(adminApi.getMastersList).mockImplementation(async (_status, limit) => ({
        items: items,
        total: items.length,
        limit: limit ?? 100,
        offset: 0,
      }))
    }

    it('shows the account address of a master without Telegram, and no empty Telegram line', async () => {
      serveMasters([master({ telegram_id: null, account_email: 'anna@example.com' })])
      await mount()

      expect(subLines(rows()[0])).toEqual(['anna@example.com'])
      expect(rows()[0]?.textContent).not.toContain('ID:')
    })

    it('shows both the address and the Telegram id when the account has both', async () => {
      serveMasters([master({ telegram_id: 101, account_email: 'anna@example.com' })])
      await mount()

      expect(subLines(rows()[0])).toEqual(['anna@example.com', 'ID: 101'])
    })

    it('keeps the Telegram id of an account without an address', async () => {
      serveMasters([master({ telegram_id: 101, account_email: null })])
      await mount()

      expect(subLines(rows()[0])).toEqual(['ID: 101'])
    })
  })

  it('shows the payout balance column, and drops it on an instance without payments', async () => {
    await mount()
    expect(root?.textContent).toContain('К выводу')

    app?.unmount()
    root?.remove()
    options.payments = false
    await mount()
    expect(root?.textContent).not.toContain('К выводу')
  })

  it('words each status the same way every console screen does', async () => {
    await mount()

    expect(rows().map((r) => r.querySelector('.console-badge')?.textContent?.trim())).toEqual([
      'Верифицирован',
      'Ожидает верификации',
      'Отклонён',
    ])
  })

  it('asks the server for the status of the tab and keeps the tab in the URL', async () => {
    await mount()

    root?.querySelectorAll<HTMLElement>('[role="tab"]')[1]?.click()

    await vi.waitFor(() => expect(rows().length).toBe(1))
    expect(rows()[0]?.textContent).toContain('Boris Petrov')
    expect(adminApi.getMastersList).toHaveBeenCalledWith('pending', 20, 0, NO_FILTERS)
    expect(router.currentRoute.value.query).toEqual({ tab: 'pending' })
  })

  it('opens the tab and the page named by the URL', async () => {
    await mount('/admin/masters?tab=rejected&page=2')

    expect(adminApi.getMastersList).toHaveBeenCalledWith('rejected', 20, 20, NO_FILTERS)
  })

  it('cuts nothing: past one page the pager reaches every master (FE-260)', async () => {
    const everyone = Array.from({ length: 130 }, (_, i) =>
      master({ id: `m_${i + 1}`, display_name: `Master${i + 1}` }),
    )
    vi.mocked(adminApi.getMastersList).mockImplementation(
      async (_status, limit = 100, offset = 0) => ({
        items: everyone.slice(offset, offset + limit),
        total: everyone.length,
        limit,
        offset,
      }),
    )
    await mount()

    const pages = () =>
      Array.from(root?.querySelectorAll<HTMLButtonElement>('.console-pager__page') ?? [])
    expect(pages().at(-1)?.textContent?.trim()).toBe('7')

    pages().at(-1)?.click()

    await vi.waitFor(() => expect(rows()[0]?.textContent).toContain('Master121'))
    expect(rows()).toHaveLength(10)
    expect(rows().at(-1)?.textContent).toContain('Master130')
    expect(router.currentRoute.value.query.page).toBe('7')
  })

  it('opens the master card of a clicked row', async () => {
    await mount()

    rows()[1]?.click()

    await vi.waitFor(() => expect(router.currentRoute.value.name).toBe('console-masters-detail'))
    expect(router.currentRoute.value.params).toEqual({ id: 'm2' })
  })

  it('tells a failed load with an error state, and Retry asks again', async () => {
    vi.mocked(adminApi.getMastersList).mockRejectedValue(new Error('down'))
    await mount('/admin/masters', false)
    await vi.waitFor(() =>
      expect(root?.querySelector('[data-testid="screen-error"]')).not.toBeNull(),
    )
    expect(toastError).toHaveBeenCalled()

    vi.mocked(adminApi.getMastersList).mockImplementation(async (status) => ({
      items: BY_STATUS[status ?? 'all'] ?? [],
      total: 3,
      limit: 20,
      offset: 0,
    }))
    root?.querySelector<HTMLButtonElement>('[data-testid="screen-error"] button')?.click()

    await vi.waitFor(() => expect(rows().length).toBe(3))
  })

  it('mints a one-time invite link and shows it', async () => {
    vi.mocked(adminApi.inviteMaster).mockResolvedValue({
      invite_link: 'https://t.me/bot?start=abc',
      issued_at: '2026-11-24T10:00:00Z',
    })
    await mount()

    button('Пригласить мастера')?.click()
    await vi.waitFor(() => expect(button('Создать ссылку')).toBeDefined())
    button('Создать ссылку')?.click()

    await vi.waitFor(() =>
      expect(document.body.querySelector('[data-testid="master-invite-link"]')?.textContent).toBe(
        'https://t.me/bot?start=abc',
      ),
    )
  })

  describe('background refetch', () => {
    it('keeps the table on screen while a refetch runs, then shows what it brings', async () => {
      await mount()
      let release: (page: Awaited<ReturnType<typeof serve>>) => void = () => {}
      vi.mocked(adminApi.getMastersList).mockImplementation(
        () =>
          new Promise((resolve) => {
            release = resolve
          }),
      )

      vi.mocked(adminApi.getMastersList).mockClear()
      const refetch = askAgain()
      await vi.waitFor(() =>
        expect(adminApi.getMastersList).toHaveBeenCalledWith(undefined, 20, 0, NO_FILTERS),
      )

      expect(rows()).toHaveLength(3)
      expect(root?.querySelector('[data-testid="people-loading"]')).toBeNull()

      release({ items: [PENDING], total: 1, limit: 20, offset: 0 })
      await refetch
      await vi.waitFor(() => expect(rows()).toHaveLength(1))
    })

    it('failing again and again is told once, until an answer arrives', async () => {
      await mount()
      const fail = () =>
        vi
          .mocked(adminApi.getMastersList)
          .mockImplementation(() => Promise.reject(new Error('down')))
      fail()

      await askAgain()
      await askAgain()
      expect(toastError).toHaveBeenCalledTimes(1)
      expect(rows()).toHaveLength(3)

      vi.mocked(adminApi.getMastersList).mockImplementation(serve)
      await askAgain()
      fail()
      await askAgain()

      expect(toastError).toHaveBeenCalledTimes(2)
    })
  })

  describe('the sessions of the month and the rate (FE-369)', () => {
    /** The header names, in order. */
    const headers = (): string[] =>
      Array.from(root?.querySelectorAll('[role="columnheader"]') ?? []).map(
        (el) => el.textContent?.trim() ?? '',
      )
    const sessionsHeader = (): string => headers().find((h) => h.startsWith('Сессий ·')) ?? ''
    /** One cell of a row, by its header. */
    const cell = (row: number, header: string): string => {
      const cells = rows()[row]?.querySelectorAll('[role="cell"]')
      return cells?.[headers().indexOf(header)]?.textContent?.trim() ?? ''
    }

    it('shows the paid sessions and the own rate of an admitted master, dashes for applications', async () => {
      await mount()

      await vi.waitFor(() => expect(cell(0, 'Ставка')).toBe(sum(200000)))
      expect(cell(0, sessionsHeader())).toBe('7')
      expect(cell(1, sessionsHeader())).toBe('—')
      expect(cell(1, 'Ставка')).toBe('—')
      expect(cell(2, 'Ставка')).toBe('—')
      // The counts the card does not carry stay in the list.
      expect(cell(0, 'Практик')).toBe('12')
      expect(cell(0, 'Ученики')).toBe('40')
      expect(root?.querySelector('[data-testid="masters-demo-note"]')).toBeNull()
      expect(root?.querySelector('[data-testid="master-rate-default"]')).toBeNull()
      // Only an admitted master's rate is asked for.
      expect(pricesApi.getMasterRatesToday).toHaveBeenCalledWith(['m1'])
    })

    it('counts no sessions for a master the month does not list, and marks the default rate', async () => {
      vi.mocked(reportsApi.getFinanceAccruals).mockResolvedValue(accruals([]))
      vi.mocked(pricesApi.getMasterRatesToday).mockResolvedValue(rates({ m1: null }, 150000))
      await mount()

      await vi.waitFor(() =>
        expect(root?.querySelector('[data-testid="master-rate-default"]')?.textContent).toBe(
          'по умолчанию',
        ),
      )
      expect(cell(0, 'Ставка')).toContain(sum(150000))
      expect(cell(0, sessionsHeader())).toBe('0')
    })

    it('shows a dash and no mark when there is neither an own rate nor a default', async () => {
      vi.mocked(pricesApi.getMasterRatesToday).mockResolvedValue(rates({ m1: null }, null))
      await mount()

      await vi.waitFor(() => expect(cell(0, sessionsHeader())).toBe('7'))
      expect(cell(0, 'Ставка')).toBe('—')
      expect(root?.querySelector('[data-testid="master-rate-default"]')).toBeNull()
    })

    it('shows no default for a master the rates answer has not asked about yet', async () => {
      vi.mocked(pricesApi.getMasterRatesToday).mockResolvedValue(rates({}, 150000))
      await mount()

      await vi.waitFor(() => expect(cell(0, sessionsHeader())).toBe('7'))
      await vi.waitFor(() => expect(pricesApi.getMasterRatesToday).toHaveBeenCalled())
      expect(cell(0, 'Ставка')).toBe('—')
      expect(root?.querySelector('[data-testid="master-rate-default"]')).toBeNull()
    })

    it('keeps the figures while a refetch runs, then shows what it brings', async () => {
      await mount()
      await vi.waitFor(() => expect(cell(0, sessionsHeader())).toBe('7'))
      let release: (answer: Accruals) => void = () => {}
      vi.mocked(reportsApi.getFinanceAccruals).mockImplementation(
        () =>
          new Promise((resolve) => {
            release = resolve
          }),
      )

      const refetch = useQueryCache(pinia)
        .invalidateQueries({ key: adminKeys.financeAccrualsAll() })
        .catch(() => {})
      await vi.waitFor(() => expect(reportsApi.getFinanceAccruals).toHaveBeenCalledTimes(2))
      expect(cell(0, sessionsHeader())).toBe('7')

      release(accruals([accrual('m1', 9)]))
      await refetch
      await vi.waitFor(() => expect(cell(0, sessionsHeader())).toBe('9'))
    })

    it('tells a failed refetch of the figures once, and keeps them on screen', async () => {
      await mount()
      await vi.waitFor(() => expect(cell(0, 'Ставка')).toBe(sum(200000)))
      vi.mocked(pricesApi.getMasterRatesToday).mockRejectedValue(new Error('down'))
      const askRates = () =>
        useQueryCache(pinia)
          .invalidateQueries({ key: adminKeys.financePricesAll() })
          .catch(() => {})

      await askRates()
      await askRates()

      expect(toastError).toHaveBeenCalledTimes(1)
      expect(cell(0, 'Ставка')).toBe(sum(200000))
    })
  })

  describe('the invite dialog', () => {
    const LINK = 'https://t.me/bot?start=abc'
    const writeText = vi.fn()

    async function openWithLink(): Promise<void> {
      vi.mocked(adminApi.inviteMaster).mockResolvedValue({
        invite_link: LINK,
        issued_at: '2026-11-24T10:00:00Z',
      })
      await mount()
      button('Пригласить мастера')?.click()
      await vi.waitFor(() => expect(button('Создать ссылку')).toBeDefined())
      button('Создать ссылку')?.click()
      await vi.waitFor(() => expect(button('Скопировать')).toBeDefined())
    }

    beforeEach(() => {
      writeText.mockReset()
      Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    })

    it('offers no share at a computer, even where the browser has one', async () => {
      const canShare = vi.spyOn(platform, 'canShare').mockReturnValue(true)
      await openWithLink()

      expect(document.body.querySelector('[data-testid="master-invite-link"]')).not.toBeNull()
      expect(document.body.querySelector('[data-testid="master-invite-share"]')).toBeNull()
      canShare.mockRestore()
    })

    it('copies the link and says so', async () => {
      writeText.mockResolvedValue(undefined)
      await openWithLink()

      button('Скопировать')?.click()

      await vi.waitFor(() => expect(toastSuccess).toHaveBeenCalled())
      expect(writeText).toHaveBeenCalledWith(LINK)
    })

    it('tells a failed copy', async () => {
      writeText.mockRejectedValue(new Error('denied'))
      await openWithLink()

      button('Скопировать')?.click()

      await vi.waitFor(() => expect(toastError).toHaveBeenCalled())
      expect(toastSuccess).not.toHaveBeenCalled()
    })

    it('starts from the form again when it is opened a second time', async () => {
      await openWithLink()

      document.body.querySelector<HTMLElement>('.v-modal__close')?.click()
      await vi.waitFor(() => expect(document.body.querySelector('.v-modal__overlay')).toBeNull())
      button('Пригласить мастера')?.click()

      await vi.waitFor(() => expect(button('Создать ссылку')).toBeDefined())
      expect(document.body.querySelector('[data-testid="master-invite-link"]')).toBeNull()
    })

    it('names the server setup gap when the bot link is not configured', async () => {
      vi.mocked(adminApi.inviteMaster).mockRejectedValue(
        new ApiResponseError(503, 'not configured', 'bot_url_not_configured'),
      )
      await mount()

      button('Пригласить мастера')?.click()
      await vi.waitFor(() => expect(button('Создать ссылку')).toBeDefined())
      button('Создать ссылку')?.click()

      await vi.waitFor(() =>
        expect(toastError).toHaveBeenCalledWith(errorMessage('bot_url_not_configured')),
      )
      expect(document.body.querySelector('[data-testid="master-invite-link"]')).toBeNull()
    })

    it('tells any other failure and shows no link', async () => {
      vi.mocked(adminApi.inviteMaster).mockRejectedValue(new Error('500'))
      await mount()

      button('Пригласить мастера')?.click()
      await vi.waitFor(() => expect(button('Создать ссылку')).toBeDefined())
      button('Создать ссылку')?.click()

      await vi.waitFor(() => expect(toastError).toHaveBeenCalled())
      expect(toastError).not.toHaveBeenCalledWith(errorMessage('bot_url_not_configured'))
      expect(document.body.querySelector('[data-testid="master-invite-link"]')).toBeNull()
    })
  })
})

// -- the invite links (BE-298) -------------------------------------------------

function invite(over: Partial<AdminMasterInvite> = {}): AdminMasterInvite {
  return {
    id: 'i1',
    link_tail: '7f3ac1',
    status: 'active',
    issued_by_name: 'Alina Vyshnia',
    issued_at: '2026-12-20T10:00:00Z',
    expires_at: '2026-12-27T10:00:00Z',
    used_by_name: null,
    used_at: null,
    revoked_at: null,
    ...over,
  }
}

describe('ConsoleMastersView: the issued invite links', () => {
  /** The server's links: a revoke changes them, and the next read shows it. */
  let issued: AdminMasterInvite[]

  beforeEach(() => {
    issued = [
      invite(),
      invite({
        id: 'i2',
        link_tail: '4d18aa',
        status: 'used',
        used_by_name: 'Olha Marchenko',
        used_at: '2026-12-15T10:00:00Z',
      }),
      invite({
        id: 'i3',
        link_tail: 'e6c904',
        status: 'revoked',
        revoked_at: '2026-12-11T10:00:00Z',
      }),
      invite({
        id: 'i4',
        link_tail: '19bf7d',
        status: 'expired',
        issued_by_name: null,
        expires_at: '2026-12-08T10:00:00Z',
      }),
      // The account of the one who opened it is gone.
      invite({ id: 'i5', link_tail: 'a2574e', status: 'used', used_at: '2026-12-02T10:00:00Z' }),
    ]
    vi.mocked(adminApi.getMasterInvites)
      .mockReset()
      .mockImplementation(async (limit = 20, offset = 0) => ({
        items: issued.slice(offset, offset + limit),
        total: issued.length,
        limit,
        offset,
      }))
    vi.mocked(adminApi.revokeMasterInvite)
      .mockReset()
      .mockImplementation(async (id) => {
        const revoked = invite({ id, status: 'revoked', revoked_at: '2026-12-23T10:00:00Z' })
        issued = issued.map((i) => (i.id === id ? revoked : i))
        return revoked
      })
  })

  const TAB = '/admin/masters?tab=invites'

  /** The row of a link by the end of it. */
  const link = (tail: string): HTMLElement | undefined =>
    rows().find((row) => row.textContent?.includes(`…${tail}`))
  const cells = (tail: string): string[] =>
    Array.from(link(tail)?.querySelectorAll('[role="cell"]') ?? []).map(
      (el) => el.textContent?.replace(/\s+/g, ' ').trim() ?? '',
    )
  const dialog = (): HTMLElement | null => document.body.querySelector('.v-modal__overlay')
  const press = (scope: HTMLElement | null | undefined, text: string): void =>
    Array.from(scope?.querySelectorAll<HTMLButtonElement>('button') ?? [])
      .find((b) => b.textContent?.trim() === text)
      ?.click()

  async function askToRevoke(): Promise<void> {
    await mount(TAB)
    press(link('7f3ac1'), 'Отозвать')
    await vi.waitFor(() => expect(dialog()?.textContent).toContain('…7f3ac1'))
  }

  it('says who issued each link, when, and what became of it', async () => {
    await mount(TAB)

    // The last two words are the brands' own: without a package the key shows.
    expect(cells('7f3ac1')).toEqual([
      '…7f3ac1',
      'Alina Vyshnia',
      '20.12.2026',
      expect.stringMatching(/^Не использована ?console\.masters\.invites\.until$/),
      'Отозвать',
    ])
    expect(cells('4d18aa')[3]).toMatch(/^Использована ?Olha Marchenko · 15\.12\.2026$/)
    expect(cells('e6c904')[3]).toMatch(/^Отозвана ?11\.12\.2026$/)
    expect(cells('19bf7d')[3]).toMatch(/^console\.masters\.invites\.expired ?08\.12\.2026$/)
    expect(cells('19bf7d')[1]).toBe('—')
    expect(cells('a2574e')[3]).toMatch(/^Использована ?02\.12\.2026$/)
    // Only an open link can be switched off.
    expect(['4d18aa', 'e6c904', '19bf7d', 'a2574e'].map((tail) => cells(tail)[4])).toEqual([
      '',
      '',
      '',
      '',
    ])
  })

  it('reads the links alone: no masters, no filters around them', async () => {
    await mount(TAB)

    expect(adminApi.getMasterInvites).toHaveBeenCalledWith(20, 0)
    expect(adminApi.getMastersList).not.toHaveBeenCalled()
    expect(root?.querySelector('[data-testid="console-filters"]')).toBeNull()
  })

  it('says so when no link was issued', async () => {
    issued = []
    await mount(TAB, false)

    await vi.waitFor(() => expect(root?.textContent).toContain('Приглашений ещё не выдавали'))
  })

  it('keeps the page of the links, whatever the masters list had', async () => {
    issued = Array.from({ length: 45 }, (_, i) => invite({ id: `i${i}`, link_tail: `tail${i}` }))
    // The masters have one page: asked for the second, they come back to the first.
    await mount('/admin/masters?page=2', false)
    await vi.waitFor(() => expect(router.currentRoute.value.query.page).toBeUndefined())

    await router.push('/admin/masters?tab=invites&page=2')
    await vi.waitFor(() => expect(link('tail20')).toBeDefined())

    expect(router.currentRoute.value.query.page).toBe('2')
  })

  it('brings a page past the end back to the last one', async () => {
    await mount(`${TAB}&page=4`)

    await vi.waitFor(() => expect(router.currentRoute.value.query.page).toBeUndefined())
    expect(router.currentRoute.value.query.tab).toBe('invites')
  })

  it('shows a link just issued by the dialog', async () => {
    vi.mocked(adminApi.inviteMaster).mockImplementation(async () => {
      issued = [invite({ id: 'i9', link_tail: 'zz9new' }), ...issued]
      return { invite_link: 'https://velo.test/i/zz9new', issued_at: '2026-12-23T10:00:00Z' }
    })
    await mount(TAB)

    button('Пригласить мастера')?.click()
    await vi.waitFor(() => expect(button('Создать ссылку')).toBeDefined())
    button('Создать ссылку')?.click()

    await vi.waitFor(() => expect(link('zz9new')).toBeDefined())
  })

  it('revokes an open link after a confirm', async () => {
    await askToRevoke()
    expect(adminApi.revokeMasterInvite).not.toHaveBeenCalled()

    press(dialog(), 'Отозвать')

    await vi.waitFor(() => expect(link('7f3ac1')?.textContent).toContain('Отозвана'))
    expect(vi.mocked(adminApi.revokeMasterInvite).mock.calls).toEqual([['i1']])
    expect(toastSuccess).toHaveBeenCalledWith('Ссылка отозвана')
    expect(cells('7f3ac1')[4]).toBe('')
    await vi.waitFor(() => expect(dialog()).toBeNull())
  })

  it('keeps the question open when the revoke fails, and sends the next press', async () => {
    vi.mocked(adminApi.revokeMasterInvite).mockRejectedValue(new ApiResponseError(500, 'down'))
    await askToRevoke()

    press(dialog(), 'Отозвать')
    await vi.waitFor(() => expect(toastError).toHaveBeenCalledTimes(1))
    expect(dialog()).not.toBeNull()

    await vi.waitFor(() => {
      press(dialog(), 'Отозвать')
      expect(adminApi.revokeMasterInvite).toHaveBeenCalledTimes(2)
    })
  })

  it('closes the question and reads the list again when the link is closed already', async () => {
    vi.mocked(adminApi.revokeMasterInvite).mockRejectedValue(
      new ApiResponseError(409, 'closed', 'invite_closed'),
    )
    await askToRevoke()
    issued = [invite({ status: 'expired' })]

    press(dialog(), 'Отозвать')

    await vi.waitFor(() => expect(dialog()).toBeNull())
    expect(toastError).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => expect(rows()).toHaveLength(1))
    expect(cells('7f3ac1')[4]).toBe('')
  })

  it('sends one revoke for two presses, and holds the question until it ends', async () => {
    vi.mocked(adminApi.revokeMasterInvite).mockImplementation(() => new Promise(() => {}))
    await askToRevoke()

    press(dialog(), 'Отозвать')
    press(dialog(), 'Отозвать')
    await vi.waitFor(() => expect(adminApi.revokeMasterInvite).toHaveBeenCalled())
    dialog()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    press(dialog(), 'Отмена')
    await vi.dynamicImportSettled()

    expect(adminApi.revokeMasterInvite).toHaveBeenCalledTimes(1)
    expect(dialog()).not.toBeNull()
  })

  it('tells a failed first read by the screen alone, and retries', async () => {
    vi.mocked(adminApi.getMasterInvites).mockRejectedValueOnce(new ApiResponseError(500, 'down'))
    await mount(TAB, false)
    await vi.waitFor(() => expect(button('Повторить')).toBeDefined())
    expect(toastError).not.toHaveBeenCalled()

    button('Повторить')?.click()

    await vi.waitFor(() => expect(link('7f3ac1')).toBeDefined())
  })

  it('keeps the table when a background refetch fails, and tells it once', async () => {
    await mount(TAB)
    vi.mocked(adminApi.getMasterInvites).mockRejectedValue(new ApiResponseError(500, 'down'))
    const again = () =>
      useQueryCache(pinia)
        .invalidateQueries({ key: adminKeys.masterInvitesAll() })
        .catch(() => {})

    await again()
    await again()

    expect(toastError).toHaveBeenCalledTimes(1)
    expect(link('7f3ac1')).toBeDefined()
  })
})
