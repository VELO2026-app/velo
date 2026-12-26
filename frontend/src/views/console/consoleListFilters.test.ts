// =============================================================================
// VELO Frontend -- search and filters on the console lists (FE-271)
// =============================================================================
//
// What the three list screens do with them: a filter goes to the URL and from
// there to the list and to the totals of the tabs. The filtering itself is the
// server's (BE-254): `server` here only answers what a test tells it to. Real
// Pinia + Pinia Colada and a real memory router; @/api/admin is the mocked
// boundary.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, type App, type Component } from 'vue'
import { createMemoryHistory, createRouter, RouterView, type Router } from 'vue-router'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { PiniaColada, useQueryCache } from '@pinia/colada'
import { coladaOptions } from '@/composables/queries/setup'
import { adminKeys } from '@/composables/queries/adminKeys'
import ConsoleUsersView from '@/views/console/people/ConsoleUsersView.vue'
import ConsoleMastersView from '@/views/console/people/ConsoleMastersView.vue'
import ConsolePracticesView from '@/views/console/ConsolePracticesView.vue'
import * as adminApi from '@/api/admin'
import type {
  AdminMasterListItem,
  AdminPracticeListItem,
  AdminSchoolListItem,
  AdminUserListItem,
} from '@/api/types'
import { applyInstanceConfig } from '@/platform/instance'

vi.mock('@/api/admin')
// The directions are the server catalog's (FE-374).
vi.mock('@/api/taxonomy', async () => {
  const { catalogOf } = await import('@/utils/taxonomy.test.fixture')
  const catalog = catalogOf(['meditation', 'Meditation'])
  return {
    getActiveTaxonomy: vi.fn(async () => catalog),
    getFullTaxonomy: vi.fn(async () => catalog),
  }
})
// The masters list reads the month's sessions and the rates
// (FE-369): never answered here, the figures are not this file's subject.
vi.mock('@/api/financeReports', () => ({ getFinanceAccruals: () => new Promise(() => {}) }))
vi.mock('@/api/financePrices', () => ({ getMasterRatesToday: () => new Promise(() => {}) }))
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: vi.fn(), success: vi.fn(), info: vi.fn() }),
}))

const ANNA = '11111111-1111-4111-8111-111111111111'
const BORIS = '22222222-2222-4222-8222-222222222222'
const SCHOOL = '33333333-3333-4333-8333-333333333333'

const user = (over: Partial<AdminUserListItem>): AdminUserListItem =>
  ({
    id: 'u1',
    telegram_id: 501,
    role: 'user',
    first_name: 'Ksenia',
    last_name: 'Morozova',
    avatar_url: null,
    is_active: true,
    created_at: '2026-11-02T10:00:00Z',
    last_login_at: null,
    phone: null,
    email: null,
    ...over,
  }) as AdminUserListItem

const master = (over: Partial<AdminMasterListItem>): AdminMasterListItem =>
  ({
    id: 'm1',
    display_name: 'Anna Lebedeva',
    first_name: 'anya',
    last_name: null,
    account_email: null,
    telegram_id: 111,
    methods: [],
    master_status: 'verified',
    schools_count: 0,
    practices_count: 0,
    students_count: 0,
    available_cents: 0,
    school_names: [],
    ...over,
  }) as AdminMasterListItem

const practice = (over: Partial<AdminPracticeListItem>): AdminPracticeListItem =>
  ({
    id: 'p1',
    title: 'Morning breath',
    direction: 'meditation',
    master_name: 'Anna Lebedeva',
    scheduled_at: '2026-12-10T09:00:00Z',
    timezone: 'UTC',
    booked: 1,
    capacity: 10,
    status: 'upcoming',
    master_id: ANNA,
    practice_type: 'live',
    price_cents: 0,
    currency: 'EUR',
    ...over,
  }) as AdminPracticeListItem

const USERS = [user({}), user({ id: 'u2', first_name: 'Anna', last_name: 'Lebedeva' })]
const MASTERS = [
  master({ id: ANNA, school_names: ['Quiet Room', 'Windward LLC'] }),
  master({ id: BORIS, display_name: 'Boris Orlov' }),
]
const PRACTICES = [
  practice({}),
  practice({ id: 'p2', title: 'Quiet hour', practice_type: 'one_on_one', master_name: 'B. Orlov' }),
]

const NO_MASTER = { q: '', direction: '', school: '' }
const NO_USER = { q: '', registered: '' }
const NO_PRACTICE = { q: '', direction: '', master: '', format: '', from: '', to: '' }

const page = <T>(items: T[]) => ({ items, total: items.length, limit: 20, offset: 0 })

let app: App | null = null
let root: HTMLElement | null = null
let router: Router
let pinia: Pinia

async function mount(view: Component, url: string): Promise<void> {
  router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/list', component: view }],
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

const rows = (): string[] =>
  Array.from(root?.querySelectorAll('[data-testid="console-table-row"]') ?? []).map(
    (row) => row.textContent ?? '',
  )

/** The practices tab that starts with this name. */
const tab = (name: string): HTMLButtonElement | undefined =>
  Array.from(root?.querySelectorAll('button') ?? []).find((b) => b.textContent?.startsWith(name))

/** The rows on screen are these names, in this order. */
async function expectRows(...names: string[]): Promise<void> {
  await vi.waitFor(() => {
    expect(rows()).toHaveLength(names.length)
    names.forEach((name, i) => expect(rows()[i]).toContain(name))
  })
}

async function choose(filter: string, value: string): Promise<void> {
  const select = await vi.waitFor(() => {
    const found = testid(`filter-${filter}`)?.querySelector('select')
    expect(Array.from(found?.options ?? []).map((o) => o.value)).toContain(value)
    return found as HTMLSelectElement
  })
  select.value = value
  select.dispatchEvent(new Event('change'))
}

function type(input: HTMLInputElement, value: string): void {
  input.value = value
  input.dispatchEvent(new Event('input'))
}

/** The field behind a test id (VInput hands the attributes to the field itself). */
const field = (id: string): Promise<HTMLInputElement> =>
  vi.waitFor(() => {
    const input = testid(id)
    expect(input).toBeInstanceOf(HTMLInputElement)
    return input as HTMLInputElement
  })

beforeEach(() => {
  vi.mocked(adminApi.getUsersList).mockReset().mockResolvedValue(page(USERS))
  vi.mocked(adminApi.getUsersCounts)
    .mockReset()
    .mockResolvedValue({ all: 7, user: 5, master: 1, admin: 1 })
  vi.mocked(adminApi.getMastersList).mockReset().mockResolvedValue(page(MASTERS))
  vi.mocked(adminApi.getMastersCounts)
    .mockReset()
    .mockResolvedValue({ all: 9, pending: 2, verified: 4, rejected: 3 })
  vi.mocked(adminApi.getActiveSchools)
    .mockReset()
    .mockResolvedValue([{ id: SCHOOL, name: 'Windward' }] as AdminSchoolListItem[])
  vi.mocked(adminApi.getAdminPractices).mockReset().mockResolvedValue(page(PRACTICES))
  vi.mocked(adminApi.getAdminPracticesCounts)
    .mockReset()
    .mockResolvedValue({ all: 6, upcoming: 2, past: 4, draft: 1 })
})

afterEach(() => {
  app?.unmount()
  root?.remove()
  app = null
  root = null
  applyInstanceConfig(null)
})

const query = () => router.currentRoute.value.query
const tabs = (): string[] =>
  Array.from(root?.querySelectorAll('[role="tab"]') ?? []).map((el) => el.textContent?.trim() ?? '')

describe('the users', () => {
  it('put the typed text in the URL without the page, and ask the list and the totals for it', async () => {
    await mount(ConsoleUsersView, '/list?page=1&active=1')
    await expectRows('Ksenia', 'Anna')
    vi.mocked(adminApi.getUsersList).mockResolvedValue(page([USERS[1] as AdminUserListItem]))
    vi.mocked(adminApi.getUsersCounts).mockResolvedValue({ all: 1, user: 0, master: 1, admin: 0 })

    type(await field('filters-search'), ' anna ')

    await expectRows('Anna')
    expect(query()).toEqual({ q: 'anna', active: '1' })
    const filters = { ...NO_USER, q: 'anna' }
    expect(adminApi.getUsersList).toHaveBeenLastCalledWith(undefined, 20, 0, true, filters)
    expect(adminApi.getUsersCounts).toHaveBeenLastCalledWith(true, filters)
    await vi.waitFor(() =>
      expect(tabs()).toEqual(['Все · 1', 'Участники · 0', 'Мастера · 1', 'Администраторы · 0']),
    )
  })

  it('write a chosen period, say when nothing matches and clear it all', async () => {
    await mount(ConsoleUsersView, '/list?q=anna')
    const input = await field('filters-search')
    expect(input.value).toBe('anna')
    vi.mocked(adminApi.getUsersList).mockResolvedValue(page([]))

    await choose('reg', 'week')

    await vi.waitFor(() => expect(root?.textContent).toContain('ничего не найдено'))
    expect(query()).toEqual({ q: 'anna', reg: 'week' })

    vi.mocked(adminApi.getUsersList).mockResolvedValue(page(USERS))
    testid('filters-reset')?.click()
    await expectRows('Ksenia', 'Anna')
    expect(query()).toEqual({})
    expect(adminApi.getUsersList).toHaveBeenLastCalledWith(undefined, 20, 0, undefined, NO_USER)
    expect(input.value).toBe('')
    expect(testid('filters-reset')).toBeNull()
  })

  it('keep the totals on the tabs while the ones of a new filter load', async () => {
    await mount(ConsoleUsersView, '/list')
    await vi.waitFor(() => expect(tabs()[0]).toBe('Все · 7'))
    vi.mocked(adminApi.getUsersCounts).mockReturnValue(new Promise(() => {}))

    await choose('reg', 'week')

    await vi.waitFor(() =>
      expect(adminApi.getUsersCounts).toHaveBeenLastCalledWith(undefined, {
        ...NO_USER,
        registered: 'week',
      }),
    )
    expect(tabs()[0]).toBe('Все · 7')
  })

  it('show no totals when they could not be read; the list is there', async () => {
    vi.mocked(adminApi.getUsersCounts).mockImplementation(() => Promise.reject(new Error('down')))
    await mount(ConsoleUsersView, '/list')

    await expectRows('Ksenia', 'Anna')
    expect(tabs()[0]).toBe('Все')
  })

  it('are asked again when a return to the app asks, under the same filter', async () => {
    await mount(ConsoleUsersView, '/list?q=anna')
    await expectRows('Ksenia', 'Anna')
    vi.mocked(adminApi.getUsersList).mockResolvedValue(page([user({ first_name: 'Hanna' })]))
    vi.mocked(adminApi.getUsersCounts).mockResolvedValue({ all: 8, user: 6, master: 1, admin: 1 })

    await useQueryCache(pinia).invalidateQueries({ key: adminKeys.users() })

    await expectRows('Hanna')
    expect(adminApi.getUsersList).toHaveBeenLastCalledWith(undefined, 20, 0, undefined, {
      ...NO_USER,
      q: 'anna',
    })
    await vi.waitFor(() => expect(tabs()[0]).toBe('Все · 8'))
  })
})

describe('the masters', () => {
  it("name each master's schools and filter by one and by a direction", async () => {
    await mount(ConsoleMastersView, '/list')
    await expectRows('Anna', 'Boris')
    expect(testid('master-school')?.textContent).toBe('Quiet Room, Windward LLC')
    expect(root?.querySelectorAll('[data-testid="master-school"]')).toHaveLength(1)

    await choose('school', SCHOOL)
    await vi.waitFor(() => expect(query()).toEqual({ school: SCHOOL }))
    await choose('dir', 'meditation')

    const filters = { ...NO_MASTER, direction: 'meditation', school: SCHOOL }
    await vi.waitFor(() =>
      expect(adminApi.getMastersList).toHaveBeenLastCalledWith(undefined, 20, 0, filters),
    )
    expect(adminApi.getMastersCounts).toHaveBeenLastCalledWith(filters)
    expect(query()).toEqual({ school: SCHOOL, dir: 'meditation' })
  })

  it('offer no school where the instance has none', async () => {
    applyInstanceConfig({ options: { schools: false } } as never)
    await mount(ConsoleMastersView, '/list')

    await vi.waitFor(() => expect(testid('filter-dir')).not.toBeNull())
    expect(testid('filter-school')).toBeNull()
    expect(adminApi.getActiveSchools).not.toHaveBeenCalled()
  })

  it('keep the totals on the tabs while the ones of a new filter load', async () => {
    await mount(ConsoleMastersView, '/list')
    await vi.waitFor(() => expect(tabs()[0]).toContain('9'))
    const before = tabs()
    vi.mocked(adminApi.getMastersCounts).mockReturnValue(new Promise(() => {}))

    await choose('school', SCHOOL)

    await vi.waitFor(() =>
      expect(adminApi.getMastersCounts).toHaveBeenLastCalledWith({ ...NO_MASTER, school: SCHOOL }),
    )
    expect(tabs()).toEqual(before)
  })

  it('say when none matches', async () => {
    vi.mocked(adminApi.getMastersList).mockResolvedValue(page([]))
    await mount(ConsoleMastersView, '/list?q=nobody')
    await vi.waitFor(() => expect(root?.textContent).toContain('ничего не найдено'))
  })
})

describe('the practices', () => {
  it('name the type of a practice and count every tab', async () => {
    await mount(ConsolePracticesView, '/list')
    await expectRows('Morning breath', 'Quiet hour')
    expect(rows()[1]).toContain('Личная')
    await vi.waitFor(() =>
      expect(tabs()).toEqual(['Предстоящие · 2', 'Прошедшие · 4', 'Все · 6', 'Черновики · 1']),
    )
  })

  it('filter by master, type and day, and keep all of it on another tab', async () => {
    await mount(ConsolePracticesView, '/list')
    await choose('master', BORIS)
    await vi.waitFor(() => expect(query()).toEqual({ master: BORIS }))
    await choose('format', 'series')
    await vi.waitFor(() => expect(query()).toEqual({ master: BORIS, format: 'series' }))
    type(await field('filter-from'), '2026-12-01')

    const filters = { ...NO_PRACTICE, master: BORIS, format: 'series', from: '2026-12-01' }
    await vi.waitFor(() =>
      expect(adminApi.getAdminPractices).toHaveBeenLastCalledWith('upcoming', 20, 0, filters),
    )
    expect(adminApi.getAdminPracticesCounts).toHaveBeenLastCalledWith(filters)

    tab('Прошедшие')?.click()

    await vi.waitFor(() =>
      expect(adminApi.getAdminPractices).toHaveBeenLastCalledWith('past', 20, 0, filters),
    )
    expect(query()).toEqual({
      master: BORIS,
      format: 'series',
      from: '2026-12-01',
      scope: 'past',
    })
  })

  it('offer by name every master who ever worked, and no application', async () => {
    vi.mocked(adminApi.getMastersList).mockResolvedValue(
      page([
        master({ id: BORIS, display_name: 'Boris Orlov', master_status: 'suspended' }),
        master({ id: ANNA }),
        master({ id: 'm3', display_name: 'Vera', master_status: 'pending' }),
        master({ id: 'm4', display_name: 'Gleb', master_status: 'rejected' }),
      ]),
    )
    await mount(ConsolePracticesView, '/list')

    await vi.waitFor(() =>
      expect(
        Array.from(testid('filter-master')?.querySelectorAll('option') ?? []).map((o) =>
          o.textContent?.trim(),
        ),
      ).toEqual(['Все мастера', 'Anna Lebedeva', 'Boris Orlov']),
    )
  })

  it('keep the totals on the tabs while the ones of a new filter load', async () => {
    await mount(ConsolePracticesView, '/list')
    await vi.waitFor(() => expect(tab('Все')?.textContent).toContain('6'))
    vi.mocked(adminApi.getAdminPracticesCounts).mockReturnValue(new Promise(() => {}))

    await choose('master', BORIS)

    await vi.waitFor(() =>
      expect(adminApi.getAdminPracticesCounts).toHaveBeenLastCalledWith({
        ...NO_PRACTICE,
        master: BORIS,
      }),
    )
    expect(tab('Все')?.textContent).toContain('6')
  })

  it('say when none matches', async () => {
    vi.mocked(adminApi.getAdminPractices).mockResolvedValue(page([]))
    await mount(ConsolePracticesView, '/list?q=nothing')
    await vi.waitFor(() => expect(root?.textContent).toContain('ничего не найдено'))
  })

  it('has no calendar in a normal build, whatever the URL asks', async () => {
    await mount(ConsolePracticesView, '/list?view=calendar')
    await expectRows('Morning breath', 'Quiet hour')
    expect(testid('practices-calendar')).toBeNull()
    expect(document.querySelector('.console-filters__end')).toBeNull()
  })
})
