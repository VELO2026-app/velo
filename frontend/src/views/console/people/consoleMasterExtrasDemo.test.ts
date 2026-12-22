// =============================================================================
// VELO Frontend -- what a demo build adds to the masters screens (FE-369)
// =============================================================================
//
// The month columns and the invite links of the list, the tabs and figures of
// the card, and what a role that only views Masters or has no Finance gets.
// Real Pinia + Pinia Colada and a real memory router; @/api/admin is the mocked
// boundary, the demo layer behind api/adminMasterExtras.ts is real. A normal
// build is the other suites' subject; here it is only checked to have none.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, type App } from 'vue'
import { createMemoryHistory, createRouter, RouterView, type Router } from 'vue-router'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { PiniaColada, useQueryCache } from '@pinia/colada'
import { coladaOptions } from '@/composables/queries/setup'
import { adminKeys } from '@/composables/queries/adminKeys'
import ConsoleMastersView from '@/views/console/people/ConsoleMastersView.vue'
import ConsoleMasterDetailView from '@/views/console/people/ConsoleMasterDetailView.vue'
import * as adminApi from '@/api/admin'
import type { AdminMasterDetail, AdminMasterListItem } from '@/api/admin'
import type { AdminPracticeListItem } from '@/api/types'
import * as extrasApi from '@/api/adminMasterExtras'
import * as accessApi from '@/api/adminAccess'
import * as pricesApi from '@/api/financePrices'
import * as reportsApi from '@/api/financeReports'
import { ApiResponseError } from '@/api/client'
import { mockRoleLevels, roleLevelsReceived } from '@/composables/console/useConsoleAccess.testing'
import { formatReportMoney } from '@/components/console/finance/reportFormat'
import { applyInstanceConfig } from '@/platform/instance'
import { __resetAdminDemoForTest } from '@/components/console/settings/adminAccessDemo'
import {
  __resetMasterExtrasDemoForTest,
  demoMasterMoney,
  demoMasterSessions,
} from '@/components/console/people/masterExtrasDemo'
import { setLocale } from '@/locales'
// The lazy pieces of a demo build, loaded up front: a wait must not include
// their first transform.
import '@/components/console/finance/MasterRateCard.vue'
import '@/components/console/people/MasterFigureTiles.vue'
import '@/components/console/people/MasterFinanceTab.vue'
import '@/components/console/people/MasterHistoryTab.vue'
import '@/components/console/people/MasterInvitesPanel.vue'
import '@/components/console/people/MasterPracticesTab.vue'

vi.mock('@/api/admin')
vi.mock('@/api/taxonomy')
// The education documents card asks whether the instance wants them (FE-406): no answer.
vi.mock('@/api/adminSettings', () => ({ getAdminSettings: () => new Promise(() => {}) }))
vi.mock('@/api/topics', () => ({ getAdminTopics: vi.fn(async () => ({ topics: [] })) }))
// The profile form reads the instance's settings (BE-393): no answer, the start values hold.
vi.mock('@/api/settings', () => ({ getAppSettings: () => new Promise(() => {}) }))
vi.mock('@/platform/instance', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/platform/instance')>()),
  isOptionEnabled: () => true,
}))
vi.mock('@/utils/methodTaxonomy', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/utils/methodTaxonomy')>()
  return {
    ...actual,
    primeMethodTaxonomyCatalog: vi.fn().mockResolvedValue(undefined),
    ensureTaxonomyCatalog: vi.fn().mockResolvedValue({ directions: [] }),
  }
})
const toastError = vi.fn()
const toastSuccess = vi.fn()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: toastError, success: toastSuccess, info: vi.fn() }),
}))

const master = (over: Partial<AdminMasterDetail> = {}): AdminMasterDetail => ({
  id: 'm1',
  telegram_id: 111,
  first_name: 'Anna',
  last_name: 'Lebedeva',
  avatar_url: null,
  role: 'master',
  is_active: true,
  telegram_username: null,
  school_names: [],
  master_status: 'verified',
  methods: [],
  practices_count: 3,
  students_count: 40,
  schools_count: 0,
  available_cents: 2500,
  can_create_schools: false,
  experience_years: 5,
  bio: null,
  display_name: 'Anna L',
  email: null,
  phone: null,
  languages: [],
  documents: [],
  topic_ids: [],
  gender: null,
  ...over,
})

const MASTERS: AdminMasterListItem[] = [
  master(),
  master({ id: 'm2', first_name: 'Boris', last_name: 'Petrov', master_status: 'pending' }),
]

const practice = (over: Partial<AdminPracticeListItem>): AdminPracticeListItem =>
  ({
    id: 'p1',
    title: 'Morning breath',
    direction: null,
    master_name: 'Anna L',
    scheduled_at: '2026-12-10T09:00:00Z',
    timezone: 'UTC',
    booked: 1,
    capacity: 10,
    status: 'upcoming',
    ...over,
  }) as AdminPracticeListItem

const PRACTICES = [practice({}), practice({ id: 'p2', title: 'Quiet hour', master_name: 'Boris' })]

let app: App | null = null
let root: HTMLElement | null = null
let router: Router
let pinia: Pinia
/** The master the card's endpoint answers with. */
let served: AdminMasterDetail

async function open(url: string): Promise<void> {
  router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/admin/masters', name: 'console-masters', component: ConsoleMastersView },
      {
        path: '/admin/masters/:id',
        name: 'console-masters-detail',
        component: ConsoleMasterDetailView,
      },
      {
        path: '/admin/practices/:id',
        name: 'console-practices-detail',
        component: { render: () => null },
      },
    ],
  })
  await router.push(url)
  pinia = createPinia()
  setActivePinia(pinia)
  root = document.createElement('div')
  document.body.appendChild(root)
  app = createApp(RouterView)
    .use(createTestI18n())
    .use(pinia)
    .use(PiniaColada, coladaOptions)
    .use(router)
  app.mount(root)
}

const testid = (id: string): HTMLElement | null =>
  root?.querySelector<HTMLElement>(`[data-testid="${id}"]`) ?? null

const rows = (scope: ParentNode | null = root): HTMLElement[] =>
  Array.from(scope?.querySelectorAll<HTMLElement>('[data-testid="console-table-row"]') ?? [])

const headers = (): string[] =>
  Array.from(root?.querySelectorAll('[role="columnheader"]') ?? []).map(
    (el) => el.textContent?.trim() ?? '',
  )

const tabs = (): string[] =>
  Array.from(root?.querySelectorAll('[role="tab"]') ?? []).map(
    (el) => el.textContent?.replace(/\s+/g, ' ').trim() ?? '',
  )

function button(text: string, scope: ParentNode = document.body): HTMLButtonElement | undefined {
  return Array.from(scope.querySelectorAll<HTMLButtonElement>('button')).find(
    (b) => b.textContent?.trim() === text,
  )
}

const dialog = (): HTMLElement | null => document.body.querySelector('.v-modal__overlay')

const text = (id: string): string => testid(id)?.textContent?.replace(/\s+/g, ' ').trim() ?? ''

/** A money amount as the screen writes it, spaces folded. */
const sum = (cents: number): string => formatReportMoney(cents, 'UAH').replace(/\s+/g, ' ')

beforeEach(() => {
  vi.stubGlobal('__FINANCE_DEMO__', true)
  // BE-295: the demo's amounts are in the instance's currency (they were a
  // fixed UAH before); a hryvnia instance keeps the figures below as written.
  applyInstanceConfig({ currency: 'uah' })
  sessionStorage.clear()
  __resetAdminDemoForTest()
  __resetMasterExtrasDemoForTest()
  toastError.mockReset()
  toastSuccess.mockReset()
  mockRoleLevels()
  served = master()
  vi.mocked(adminApi.getMasterById)
    .mockReset()
    .mockImplementation(async () => ({ ...served }))
  vi.mocked(adminApi.getMastersList)
    .mockReset()
    .mockImplementation(async (_status, limit = 20, offset = 0) => ({
      items: MASTERS,
      total: MASTERS.length,
      limit,
      offset,
    }))
  vi.mocked(adminApi.getMastersCounts)
    .mockReset()
    .mockResolvedValue({ all: MASTERS.length, pending: 1, verified: 1, rejected: 0 })
  vi.mocked(adminApi.getActiveSchools).mockReset().mockResolvedValue([])
  vi.mocked(adminApi.getAdminPractices)
    .mockReset()
    .mockImplementation(async (_scope, limit = 20, offset = 0) => ({
      items: PRACTICES.slice(offset, offset + limit),
      total: PRACTICES.length,
      limit,
      offset,
    }))
})

afterEach(async () => {
  applyInstanceConfig(null)
  app?.unmount()
  root?.remove()
  document.body.querySelectorAll('.v-modal__overlay, .v-modal__scrim').forEach((el) => el.remove())
  app = null
  root = null
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  await setLocale('ru')
})

// -- the list ------------------------------------------------------------------

/** The list with its rows, the role's levels and the month's figures. */
async function openList(url = '/admin/masters'): Promise<void> {
  await open(url)
  await roleLevelsReceived()
  await vi.waitFor(() => expect(rows()[0]?.textContent).toContain('Anna Lebedeva'))
}

/** The cells of one row, by position under `headers()`. */
const cell = (row: number, header: string): string =>
  rows()[row]?.querySelectorAll('[role="cell"]')[headers().indexOf(header)]?.textContent?.trim() ??
  ''

const sessionsHeader = (): string => headers().find((h) => h.startsWith('Сессий ·')) ?? ''

describe('the masters list', () => {
  it('has the real month columns, no demo mark and no invitations in a normal build', async () => {
    vi.stubGlobal('__FINANCE_DEMO__', false)
    // A normal build reads the figures from the API (FE-369); the demo's are not asked.
    vi.spyOn(reportsApi, 'getFinanceAccruals').mockReturnValue(new Promise(() => {}))
    vi.spyOn(pricesApi, 'getMasterRatesToday').mockReturnValue(new Promise(() => {}))
    const demoSessions = vi.spyOn(extrasApi, 'getMasterSessions')
    await open('/admin/masters?tab=invites')
    await vi.waitFor(() => expect(rows().length).toBe(2))

    expect(tabs()).toHaveLength(3)
    expect(headers()).toEqual(expect.arrayContaining(['Практик', 'Ученики', 'Ставка', 'К выводу']))
    expect(testid('masters-demo-note')).toBeNull()
    expect(demoSessions).not.toHaveBeenCalled()
  })

  it('shows the sessions of the month and the rate, and a dash for an application', async () => {
    await openList()
    const sessions = demoMasterSessions(MASTERS).items.m1?.current

    await vi.waitFor(() => expect(cell(0, 'Ставка').replace(/\s+/g, ' ')).toBe(sum(100000)))
    expect(cell(0, sessionsHeader())).toBe(String(sessions))
    expect(cell(1, sessionsHeader())).toBe('—')
    expect(cell(1, 'Ставка')).toBe('—')
    expect(headers()).not.toContain('Практик')
    expect(testid('masters-demo-note')).not.toBeNull()
  })

  it('asks for the figures once, and only with rows to ask about', async () => {
    const sessions = vi.spyOn(extrasApi, 'getMasterSessions')
    const rates = vi.spyOn(extrasApi, 'getMasterRates')
    await openList()

    await vi.waitFor(() => expect(cell(0, 'Ставка')).not.toBe('—'))
    expect([sessions.mock.calls.length, rates.mock.calls.length]).toEqual([1, 1])
  })

  // `publish` stands for a level this build does not know.
  it.each(['none', 'publish'])(
    'keeps the money at Finance "%s" and asks for none',
    async (level) => {
      mockRoleLevels({ finance: level as 'none' })
      const rates = vi.spyOn(extrasApi, 'getMasterRates')
      await openList()

      await vi.waitFor(() => expect(cell(0, sessionsHeader())).not.toBe('—'))
      expect(headers()).not.toContain('Ставка')
      expect(headers()).not.toContain('К выводу')
      expect(rates).not.toHaveBeenCalled()
    },
  )

  it.each([
    ['load', () => new Promise<never>(() => {})],
    [
      'fail',
      async (): Promise<never> => {
        throw new ApiResponseError(500, 'down')
      },
    ],
  ])('shows no money while the rates %s (FE-371)', async (_state, answer) => {
    vi.spyOn(extrasApi, 'getMasterRates').mockImplementation(answer)
    await openList()
    await vi.waitFor(() => expect(cell(0, sessionsHeader())).not.toBe('—'))

    expect(headers()).not.toContain('Ставка')
    expect(headers()).not.toContain('К выводу')
  })

  it.each(['getMasterSessions', 'getMasterRates'] as const)(
    'tells a failed %s and keeps the table',
    async (call) => {
      vi.spyOn(extrasApi, call).mockImplementation(async () => {
        throw new ApiResponseError(500, 'down')
      })
      await openList()

      await vi.waitFor(() => expect(toastError).toHaveBeenCalledTimes(1))
      expect(rows()).toHaveLength(2)
    },
  )

  it.each(['view', 'publish'])('has no invite button at the level "%s"', async (level) => {
    mockRoleLevels({ masters: level as 'view' })
    await openList()

    expect(button('Пригласить мастера')).toBeUndefined()
  })

  it('offers the invite button to a role that manages Masters', async () => {
    await openList()

    expect(button('Пригласить мастера')).toBeDefined()
  })
})

// -- the invite links ----------------------------------------------------------

async function openInvites(url = '/admin/masters?tab=invites'): Promise<void> {
  await open(url)
  await roleLevelsReceived()
  await vi.waitFor(() => expect(rows().length).toBeGreaterThan(0))
}

/** The row of a link by the end of it. */
const link = (tail: string): HTMLElement | undefined =>
  rows().find((row) => row.textContent?.includes(`…${tail}`))

describe('the invite links tab', () => {
  it('lists who issued each link and what became of it, without reading the masters', async () => {
    await openInvites()

    expect(tabs()[3]).toBe('Приглашения')
    expect(link('7f3ac1')?.textContent).toContain('Alina Vyshnia')
    expect(link('7f3ac1')?.textContent).toContain('Не использована')
    expect(link('4d18aa')?.textContent).toContain('Использована')
    expect(link('4d18aa')?.textContent).toContain('Olha Marchenko')
    expect(link('e6c904')?.textContent).toContain('Отозвана')
    expect(button('Отозвать', link('4d18aa'))).toBeUndefined()
    expect(button('Отозвать', link('e6c904'))).toBeUndefined()
    // The tab labels count the masters; the table itself is not asked for.
    expect(adminApi.getMastersCounts).toHaveBeenCalled()
    expect(adminApi.getMastersList).not.toHaveBeenCalled()
    expect(testid('master-invites-note')?.textContent).toContain('не выключает')
    // Nothing of the masters table around them.
    expect(testid('console-filters')).toBeNull()
    expect(testid('masters-demo-note')).toBeNull()
  })

  it('keeps the page of the links, whatever the masters list had', async () => {
    const link = (n: number) => ({
      id: `i${n}`,
      link_tail: `tail${n}`,
      issued_by_name: 'Admin',
      issued_at: '2026-01-01T00:00:00Z',
      used_by_name: null,
      used_at: null,
      revoked_at: null,
    })
    vi.spyOn(extrasApi, 'getMasterInvites').mockResolvedValue({ items: [link(1)], total: 45 })
    // The masters had one page: asked for the second, they came back to the first.
    await open('/admin/masters?page=2')
    await vi.waitFor(() => expect(router.currentRoute.value.query.page).toBeUndefined())

    await router.push('/admin/masters?tab=invites&page=2')
    await vi.waitFor(() => expect(rows().length).toBe(1))
    await vi.dynamicImportSettled()

    expect(router.currentRoute.value.query.page).toBe('2')
  })

  it('revokes an unused link after a confirm', async () => {
    await openInvites()
    button('Отозвать', link('7f3ac1'))?.click()
    await vi.waitFor(() => expect(dialog()?.textContent).toContain('…7f3ac1'))

    button('Отозвать', dialog() as HTMLElement)?.click()

    await vi.waitFor(() => expect(link('7f3ac1')?.textContent).toContain('Отозвана'))
    expect(toastSuccess).toHaveBeenCalledWith('Ссылка отозвана')
    expect(button('Отозвать', link('7f3ac1'))).toBeUndefined()
    await vi.waitFor(() => expect(dialog()).toBeNull())
  })

  it('keeps the question open when the revoke fails', async () => {
    const revoke = vi.spyOn(extrasApi, 'revokeMasterInvite').mockImplementation(async () => {
      throw new ApiResponseError(500, 'down')
    })
    await openInvites()
    button('Отозвать', link('7f3ac1'))?.click()
    await vi.waitFor(() => expect(dialog()).not.toBeNull())

    button('Отозвать', dialog() as HTMLElement)?.click()
    await vi.waitFor(() => expect(toastError).toHaveBeenCalled())

    expect(dialog()).not.toBeNull()
    expect(revoke).toHaveBeenCalledTimes(1)
    // The failed press is over: the next one is sent.
    await vi.waitFor(() =>
      expect(button('Отозвать', dialog() as HTMLElement)?.disabled).toBe(false),
    )
    button('Отозвать', dialog() as HTMLElement)?.click()
    await vi.waitFor(() => expect(revoke).toHaveBeenCalledTimes(2))
  })

  it('closes the question and reads the list again when the link is closed already', async () => {
    vi.spyOn(extrasApi, 'revokeMasterInvite').mockImplementation(async () => {
      throw new ApiResponseError(409, 'closed', 'invite_closed')
    })
    const read = vi.spyOn(extrasApi, 'getMasterInvites')
    await openInvites()
    button('Отозвать', link('7f3ac1'))?.click()
    await vi.waitFor(() => expect(dialog()).not.toBeNull())
    const before = read.mock.calls.length

    button('Отозвать', dialog() as HTMLElement)?.click()

    await vi.waitFor(() => expect(dialog()).toBeNull())
    await vi.waitFor(() => expect(read.mock.calls.length).toBeGreaterThan(before))
  })

  it('sends one revoke for two presses, and holds the question until it ends', async () => {
    const revoke = vi
      .spyOn(extrasApi, 'revokeMasterInvite')
      .mockImplementation(() => new Promise(() => {}))
    await openInvites()
    button('Отозвать', link('7f3ac1'))?.click()
    await vi.waitFor(() => expect(dialog()).not.toBeNull())
    const confirm = button('Отозвать', dialog() as HTMLElement)

    confirm?.click()
    confirm?.click()
    await vi.waitFor(() => expect(revoke).toHaveBeenCalled())

    expect(revoke).toHaveBeenCalledTimes(1)
    dialog()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    button('Отмена', dialog() as HTMLElement)?.click()
    await vi.dynamicImportSettled()
    expect(dialog()).not.toBeNull()
  })

  it('offers no revoke to a role that only views Masters', async () => {
    mockRoleLevels({ masters: 'view' })
    await openInvites()

    expect(link('7f3ac1')?.textContent).toContain('Не использована')
    expect(button('Отозвать')).toBeUndefined()
  })

  it('brings a page past the end back to the last one', async () => {
    await openInvites('/admin/masters?tab=invites&page=4')

    await vi.waitFor(() => expect(router.currentRoute.value.query.page).toBeUndefined())
    expect(router.currentRoute.value.query.tab).toBe('invites')
  })

  it('tells a failed first read by the screen alone, and retries', async () => {
    vi.spyOn(extrasApi, 'getMasterInvites').mockRejectedValueOnce(new ApiResponseError(500, 'down'))
    await open('/admin/masters?tab=invites')
    await vi.waitFor(() => expect(button('Повторить')).toBeDefined())
    expect(toastError).not.toHaveBeenCalled()

    button('Повторить')?.click()

    await vi.waitFor(() => expect(link('7f3ac1')).toBeDefined())
  })

  it('keeps the table on screen when a background refetch fails, and tells it once', async () => {
    const read = vi.spyOn(extrasApi, 'getMasterInvites')
    await openInvites()
    read.mockImplementation(async () => {
      throw new ApiResponseError(500, 'down')
    })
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

// -- the card ------------------------------------------------------------------

/** The card with the master and the role's levels. */
async function openCard(query = ''): Promise<void> {
  await open(`/admin/masters/${served.id}${query}`)
  await roleLevelsReceived()
  await vi.waitFor(() => expect(testid('console-master-detail')?.textContent).toContain('Anna'))
  await vi.dynamicImportSettled()
}

const figures = (): string[] =>
  Array.from(root?.querySelectorAll('[data-testid^="master-figure-"]') ?? []).map(
    (el) => el.getAttribute('data-testid')?.replace('master-figure-', '') ?? '',
  )

describe('the master card: tabs and figures', () => {
  it('is one page with the rights on it in a normal build', async () => {
    vi.stubGlobal('__FINANCE_DEMO__', false)
    // The rate is a real request in a normal build. Unmocked, it goes to the
    // network and fails some time later, in the next test (FE-408).
    vi.spyOn(pricesApi, 'getMasterRate').mockReturnValue(new Promise(() => {}))
    vi.spyOn(reportsApi, 'getMasterMonthAccrual').mockReturnValue(new Promise(() => {}))
    await open('/admin/masters/m1?tab=history')
    await vi.waitFor(() => expect(testid('master-rights-card')).not.toBeNull())

    expect(tabs()).toEqual([])
    expect(testid('master-figures')).toBeNull()
    // The real figures of the month stand in their place (FE-369).
    expect(testid('master-month')).not.toBeNull()
    expect(testid('master-history')).toBeNull()
    expect(root?.textContent).toContain('К выводу')
  })

  it('has five tabs, the figures on the overview and the rights on their own tab', async () => {
    await openCard()
    const money = demoMasterMoney(served)
    const month = money.months[0]

    await vi.waitFor(() => expect(figures()).toEqual(['sessions', 'accrued', 'paid']))
    expect(tabs()).toEqual(['Обзор', 'Практики · 3', 'Финансы', 'Права и доступ', 'История'])
    expect(text('master-figure-sessions')).toContain(String(month?.sessions))
    expect(text('master-figure-accrued')).toContain(sum(month?.accrued_cents ?? 0))
    expect(text('master-figure-accrued')).toContain(`${month?.sessions} × ${sum(100000)}`)
    expect(text('master-figure-paid')).toContain(sum(money.paid_total_cents))
    expect(testid('master-rights-card')).toBeNull()
    expect(testid('master-revoke-card')).toBeNull()

    button('Права и доступ')?.click()

    await vi.waitFor(() => expect(testid('master-rights-card')).not.toBeNull())
    expect(testid('master-revoke-card')).not.toBeNull()
    expect(testid('master-figures')).toBeNull()
    expect(router.currentRoute.value.query.tab).toBe('rights')
  })

  it('counts no figures for an application, and names its rights as coming later', async () => {
    served = master({ master_status: 'pending' })
    await openCard()

    expect(testid('master-figures')).toBeNull()
    expect(testid('master-review-card')).not.toBeNull()

    button('Права и доступ')?.click()

    await vi.waitFor(() =>
      expect(root?.textContent).toContain('Права появляются, когда мастер прошёл проверку.'),
    )
    expect(testid('master-rights-card')).toBeNull()
  })

  it('keeps the figures of a master whose status was revoked', async () => {
    served = master({ master_status: 'suspended' })
    await openCard()

    await vi.waitFor(() => expect(figures()).toContain('sessions'))
    expect(text('master-figure-sessions')).toContain('0')
  })

  it('shows a loader until the figures arrive', async () => {
    vi.spyOn(extrasApi, 'getMasterSessions').mockImplementation(() => new Promise(() => {}))
    await openCard()

    await vi.waitFor(() => expect(testid('master-figures')).not.toBeNull())
    expect(testid('master-figures')?.querySelector('.console-loading')).not.toBeNull()
  })

  it.each([
    [10, 7, '+3 к прошлому месяцу'],
    [5, 9, '−4 к прошлому месяцу'],
    [6, 6, 'как в прошлом месяце'],
  ])('compares %i sessions with %i before', async (current, previous, words) => {
    vi.spyOn(extrasApi, 'getMasterSessions').mockResolvedValue({
      month: '2026-12',
      items: { m1: { current, previous } },
    })
    await openCard()

    await vi.waitFor(() => expect(text('master-figure-sessions')).toContain(words))
  })

  it('writes no comparison, rate or last payout where there is none', async () => {
    vi.spyOn(extrasApi, 'getMasterSessions').mockResolvedValue({
      month: '2026-12',
      items: { m1: { current: 4, previous: null } },
    })
    vi.spyOn(extrasApi, 'getMasterMoney').mockResolvedValue({
      currency: 'UAH',
      months: [{ month: '2026-12', sessions: 4, rate_cents: null, accrued_cents: 0 }],
      payouts: [],
      paid_total_cents: 0,
    })
    await openCard()

    await vi.waitFor(() => expect(figures()).toContain('paid'))
    expect(text('master-figure-sessions')).not.toContain('месяц')
    expect(text('master-figure-accrued')).not.toContain('×')
    expect(text('master-figure-paid')).not.toContain('последняя')
  })

  it('shows a dash for a month with no accrual', async () => {
    vi.spyOn(extrasApi, 'getMasterMoney').mockResolvedValue({
      currency: 'UAH',
      months: [],
      payouts: [],
      paid_total_cents: 0,
    })
    await openCard()

    await vi.waitFor(() => expect(text('master-figure-accrued')).toContain('—'))
  })

  it('offers a retry when the money does not load', async () => {
    const read = vi
      .spyOn(extrasApi, 'getMasterMoney')
      .mockRejectedValueOnce(new ApiResponseError(500, 'down'))
    await openCard()
    await vi.waitFor(() => expect(button('Повторить')).toBeDefined())

    button('Повторить')?.click()

    await vi.waitFor(() => expect(figures()).toContain('accrued'))
    expect(read).toHaveBeenCalledTimes(2)
  })

  it('moves the accrued figure with a new rate', async () => {
    await openCard()
    await vi.waitFor(() => expect(figures()).toContain('accrued'))
    const sessions = demoMasterMoney(served).months[0]?.sessions ?? 0
    await vi.waitFor(() => expect(testid('master-rate-card')?.querySelector('input')).toBeTruthy())
    const card = testid('master-rate-card') as HTMLElement
    const [amount, from] = Array.from(card.querySelectorAll('input')) as [
      HTMLInputElement,
      HTMLInputElement,
    ]
    // The first of this month by UTC: the form offers the viewer's today, which
    // east of Greenwich is the demo's tomorrow for a few hours a day.
    amount.value = '1500'
    amount.dispatchEvent(new Event('input'))
    from.value = new Date().toISOString().slice(0, 8) + '01'
    from.dispatchEvent(new Event('input'))

    button('Сохранить', card)?.click()

    await vi.waitFor(() => expect(text('master-figure-accrued')).toContain(sum(sessions * 150000)))
  })
})

describe('the master card: finance, practices and history', () => {
  it('offers a retry when the finance tab does not load', async () => {
    vi.spyOn(extrasApi, 'getMasterMoney').mockRejectedValueOnce(new ApiResponseError(500, 'down'))
    await openCard('?tab=finance')
    await vi.waitFor(() => expect(button('Повторить')).toBeDefined())

    button('Повторить')?.click()

    await vi.waitFor(() => expect(rows(testid('master-months')).length).toBe(6))
  })

  it.each([
    ['practices', 'getMasterPractices', 'master-practices'],
    ['history', 'getMasterHistory', 'master-history'],
  ] as const)(
    'tells a failed first read of the %s by the screen alone, and retries',
    async (name, call, block) => {
      vi.spyOn(extrasApi, call).mockRejectedValueOnce(new ApiResponseError(500, 'down'))
      await openCard(`?tab=${name}`)
      await vi.waitFor(() => expect(button('Повторить')).toBeDefined())
      expect(toastError).not.toHaveBeenCalled()

      button('Повторить')?.click()

      await vi.waitFor(() => expect(rows(testid(block)).length).toBeGreaterThan(0))
    },
  )

  it.each([
    ['practices', 'getMasterPractices', 'master-practices', () => adminKeys.practicesAll()],
    ['history', 'getMasterHistory', 'master-history', () => adminKeys.auditAll()],
  ] as const)(
    'keeps the %s when a background refetch fails, and tells it once',
    async (name, call, block, key) => {
      const read = vi.spyOn(extrasApi, call)
      await openCard(`?tab=${name}`)
      await vi.waitFor(() => expect(rows(testid(block)).length).toBeGreaterThan(0))
      read.mockImplementation(async () => {
        throw new ApiResponseError(500, 'down')
      })
      const again = () =>
        useQueryCache(pinia)
          .invalidateQueries({ key: key() })
          .catch(() => {})

      await again()
      await again()

      expect(toastError).toHaveBeenCalledTimes(1)
      expect(rows(testid(block)).length).toBeGreaterThan(0)
    },
  )

  it.each(['practices', 'history'])('brings a page of the %s past the end back', async (name) => {
    await openCard(`?tab=${name}&page=7`)

    await vi.waitFor(() => expect(router.currentRoute.value.query.page).toBeUndefined())
    expect(router.currentRoute.value.query.tab).toBe(name)
  })

  it('picks the practices by the first name of a master without a display name', async () => {
    served = master({ display_name: null, first_name: 'Boris' })
    await open('/admin/masters/m1?tab=practices')

    await vi.waitFor(() => expect(rows()).toHaveLength(1))
    expect(rows()[0]?.textContent).toContain('Quiet hour')
  })

  it('lists the accruals by month and the payouts', async () => {
    await openCard('?tab=finance')
    const money = demoMasterMoney(served)

    await vi.waitFor(() => expect(rows(testid('master-months'))).toHaveLength(6))
    expect(rows(testid('master-payouts'))).toHaveLength(money.payouts.length)
    expect(rows(testid('master-months'))[0]?.textContent?.replace(/\s+/g, ' ')).toContain(
      sum(money.months[0]?.accrued_cents ?? 0),
    )
  })

  it('says so when there is nothing to list, and writes a dash for no rate', async () => {
    vi.spyOn(extrasApi, 'getMasterMoney').mockResolvedValue({
      currency: 'UAH',
      months: [{ month: '2026-12', sessions: 4, rate_cents: null, accrued_cents: 0 }],
      payouts: [],
      paid_total_cents: 0,
    })
    await openCard('?tab=finance')

    await vi.waitFor(() => expect(rows(testid('master-months'))).toHaveLength(1))
    expect(rows(testid('master-months'))[0]?.textContent).toContain('—')
    expect(text('master-payouts')).toContain('Выплат ещё не было')
  })

  it('lists the practices of this master alone, and a row opens the practice', async () => {
    await openCard('?tab=practices')

    await vi.waitFor(() => expect(rows()).toHaveLength(1))
    expect(rows()[0]?.textContent).toContain('Morning breath')

    rows()[0]?.click()

    await vi.waitFor(() => expect(router.currentRoute.value.path).toBe('/admin/practices/p1'))
  })

  it('gives a role without the Practices module no tab and no practices (FE-371)', async () => {
    mockRoleLevels({ practices: 'none' })
    const read = vi.spyOn(extrasApi, 'getMasterPractices')
    await openCard('?tab=practices')
    await vi.waitFor(() => expect(figures()).toContain('sessions'))

    expect(tabs()).toEqual(['Обзор', 'Финансы', 'Права и доступ', 'История'])
    expect(testid('master-practices')).toBeNull()
    expect(read).not.toHaveBeenCalled()
  })

  it('asks for no practices while the levels are unknown (FE-371)', async () => {
    vi.spyOn(accessApi, 'getMyAdminAccess').mockReturnValue(new Promise(() => {}))
    const read = vi.spyOn(extrasApi, 'getMasterPractices')
    await open(`/admin/masters/${served.id}?tab=practices`)
    await vi.waitFor(() => expect(tabs()).toContain('История'))
    await vi.dynamicImportSettled()

    expect(testid('master-practices')).toBeNull()
    expect(read).not.toHaveBeenCalled()
  })

  it('names the actions on the master, those about money included', async () => {
    await openCard('?tab=history')

    await vi.waitFor(() => expect(rows().length).toBeGreaterThan(1))
    expect(root?.textContent).toContain('Anna Lebedeva')
    expect(rows().some((row) => row.textContent?.includes('Изменена ставка'))).toBe(true)
  })
})

describe('the master card: a role that loses Finance while the card is open', () => {
  it.each([
    ['', () => testid('master-rate-card') ?? testid('master-figure-paid')],
    ['?tab=finance', () => testid('master-months')],
  ])('drops the money from "%s" once the new levels arrive', async (query, money) => {
    await openCard(query)
    await vi.waitFor(() => expect(money()).not.toBeNull())

    mockRoleLevels({ finance: 'none' })
    await useQueryCache(pinia).invalidateQueries({ key: adminKeys.myAccess() })

    await vi.waitFor(() => expect(money()).toBeNull())
    expect(tabs()).not.toContain('Финансы')
    expect(root?.textContent).not.toContain('К выводу')
    expect(root?.textContent).not.toContain('₴')
  })

  it('reads the history again without the actions about money', async () => {
    await openCard('?tab=history')
    await vi.waitFor(() => expect(root?.textContent).toContain('Изменена ставка'))

    mockRoleLevels({ finance: 'none' })
    await useQueryCache(pinia).invalidateQueries({ key: adminKeys.myAccess() })

    await vi.waitFor(() => expect(root?.textContent).not.toContain('Изменена ставка'))
  })
})

describe('the master card: a role without Finance', () => {
  beforeEach(() => mockRoleLevels({ finance: 'none' }))

  it('retries the sessions without asking for money', async () => {
    const money = vi.spyOn(extrasApi, 'getMasterMoney')
    vi.spyOn(extrasApi, 'getMasterSessions').mockRejectedValueOnce(
      new ApiResponseError(500, 'down'),
    )
    await openCard()
    await vi.waitFor(() => expect(button('Повторить')).toBeDefined())

    button('Повторить')?.click()

    await vi.waitFor(() => expect(figures()).toEqual(['sessions']))
    expect(money).not.toHaveBeenCalled()
  })

  it('has the sessions alone: no money figure, tab or balance, and asks for no money', async () => {
    const money = vi.spyOn(extrasApi, 'getMasterMoney')
    await openCard('?tab=finance')

    await vi.waitFor(() => expect(figures()).toEqual(['sessions']))
    expect(tabs()).toEqual(['Обзор', 'Практики · 3', 'Права и доступ', 'История'])
    expect(root?.textContent).not.toContain('К выводу')
    expect(testid('master-months')).toBeNull()
    expect(testid('master-rate-card')).toBeNull()
    expect(money).not.toHaveBeenCalled()
  })

  it('has a history without the actions about money', async () => {
    await openCard('?tab=history')

    await vi.waitFor(() => expect(rows()).toHaveLength(1))
    expect(rows()[0]?.textContent).not.toContain('Изменена ставка')
  })
})

describe('the master card: a role that only views Masters', () => {
  beforeEach(() => mockRoleLevels({ masters: 'view' }))

  it('reads an application without a verdict to give', async () => {
    served = master({ master_status: 'pending' })
    await openCard()

    expect(testid('master-review-card')).toBeNull()
    expect(root?.textContent).toContain('Ваша роль только смотрит этот раздел.')
    expect(button('Одобрить')).toBeUndefined()
  })

  it('reads the profile and the rate without editing them', async () => {
    await openCard()
    await vi.waitFor(() => expect(testid('price-current')).not.toBeNull())

    expect(testid('master-profile-form')?.querySelector('button')).toBeNull()
    expect(testid('master-rate-card')?.querySelector('form')).toBeNull()
  })

  it('shows the school right without moving it, and no revoke', async () => {
    await openCard('?tab=rights')
    await vi.waitFor(() => expect(testid('master-rights-card')).not.toBeNull())

    const toggle =
      testid('master-rights-card')?.querySelector<HTMLInputElement>('input, [role="switch"]')
    expect(toggle?.matches(':disabled, [aria-disabled="true"]')).toBe(true)
    expect(testid('master-revoke-card')).toBeNull()
  })
})

describe('the master card: a role that only views Finance', () => {
  it('reads the rate without a form, and keeps the rest of the card editable', async () => {
    mockRoleLevels({ finance: 'view' })
    await openCard()
    await vi.waitFor(() => expect(testid('price-current')).not.toBeNull())

    expect(testid('master-rate-card')?.querySelector('form')).toBeNull()
    expect(testid('master-profile-form')?.querySelector('button')).not.toBeNull()
  })
})
