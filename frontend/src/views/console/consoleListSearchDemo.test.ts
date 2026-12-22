// =============================================================================
// VELO Frontend -- search and filters on the console lists (FE-271)
// =============================================================================
//
// What the three list screens do with them in a demo build, and that a normal
// build shows none of it. Real Pinia + Pinia Colada and a real memory router;
// @/api/admin is the mocked boundary, the demo layer behind it is real.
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
import type { AdminMasterListItem, AdminPracticeListItem, AdminUserListItem } from '@/api/types'
// The lazy pieces of a demo build, loaded up front: a wait must not include
// their first transform.
import '@/components/console/demo/MasterFilterBar.vue'
import '@/components/console/demo/PracticeFilterBar.vue'
import '@/components/console/demo/UserFilterBar.vue'
import '@/components/console/people/listSearchDemo'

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
// A normal build's masters list reads the month's sessions and the rates
// (FE-369): never answered here, the figures are not this file's subject.
vi.mock('@/api/financeReports', () => ({ getFinanceAccruals: () => new Promise(() => {}) }))
vi.mock('@/api/financePrices', () => ({ getMasterRatesToday: () => new Promise(() => {}) }))
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: vi.fn(), success: vi.fn(), info: vi.fn() }),
}))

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
    first_name: 'Anna',
    last_name: 'Lebedeva',
    account_email: null,
    telegram_id: 111,
    methods: [],
    master_status: 'verified',
    schools_count: 0,
    practices_count: 0,
    students_count: 0,
    available_cents: 0,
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
    status: 'scheduled',
    ...over,
  }) as AdminPracticeListItem

const USERS = [user({}), user({ id: 'u2', first_name: 'Anna', last_name: 'Lebedeva' })]
// The demo gives m1 a school and m2 none.
const MASTERS = [master({}), master({ id: 'm2', first_name: 'Boris', last_name: 'Orlov' })]
/** Newest first; the API lists the upcoming ones the other way round (BE-257). */
const PRACTICES = [
  practice({ id: 'p2', title: 'Quiet hour', master_name: 'Boris Orlov' }),
  practice({}),
]

/** The practices as the API orders them in a scope. */
function inScope(scope: string | undefined, rows: AdminPracticeListItem[]) {
  return scope === 'upcoming' ? [...rows].reverse() : rows
}

function paged<T>(rows: T[], limit = 20, offset = 0) {
  return { items: rows.slice(offset, offset + limit), total: rows.length, limit, offset }
}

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
  vi.mocked(adminApi.getUsersList)
    .mockReset()
    .mockImplementation(async (_role, limit, offset) => paged(USERS, limit, offset))
  vi.mocked(adminApi.getMastersList)
    .mockReset()
    .mockImplementation(async (_status, limit, offset) => paged(MASTERS, limit, offset))
  vi.mocked(adminApi.getAdminPractices)
    .mockReset()
    .mockImplementation(async (scope, limit, offset) =>
      paged(inScope(scope, PRACTICES), limit, offset),
    )
})

afterEach(() => {
  app?.unmount()
  root?.remove()
  app = null
  root = null
  vi.unstubAllGlobals()
})

describe('a normal build', () => {
  it.each([
    ['users', ConsoleUsersView, 'Ksenia'],
    ['masters', ConsoleMastersView, 'Anna'],
    ['practices', ConsolePracticesView, 'Morning breath'],
  ])('has no search on %s and reads no filter from the URL', async (_name, view, first) => {
    await mount(view, '/list?q=nobody')
    await vi.waitFor(() => expect(rows()).toHaveLength(2))
    expect(rows()[0]).toContain(first)
    expect(testid('console-filters')).toBeNull()
    expect(testid('master-school')).toBeNull()
    expect(root?.querySelector('.masters-cell--school')).toBeNull()
  })

  it('keeps only the scope of the practices in the URL on another tab', async () => {
    await mount(ConsolePracticesView, '/list?q=nobody')
    await vi.waitFor(() => expect(rows()).toHaveLength(2))
    tab('Прошедшие')?.click()
    await vi.waitFor(() => expect(router.currentRoute.value.query).toEqual({ scope: 'past' }))
  })
})

describe('a demo build', () => {
  beforeEach(() => {
    vi.stubGlobal('__FINANCE_DEMO__', true)
  })

  it('adds no control of its own to the end of a filter row without one', async () => {
    await mount(ConsoleUsersView, '/list')
    await vi.waitFor(() => expect(testid('filters-demo-badge')).not.toBeNull())

    expect(document.querySelector('.console-filters__end')).toBeNull()
  })

  it('marks the filters as demo data', async () => {
    await mount(ConsoleUsersView, '/list')
    await vi.waitFor(() => expect(testid('filters-demo-badge')).not.toBeNull())
  })

  it('puts the typed text in the URL, drops the page and narrows the users', async () => {
    await mount(ConsoleUsersView, '/list?page=1&active=1')
    await expectRows('Ksenia', 'Anna')
    type(await field('filters-search'), ' anna ')
    await expectRows('Anna')
    expect(router.currentRoute.value.query).toEqual({ q: 'anna', active: '1' })
  })

  it('writes a chosen filter, says when nothing matches and clears it all', async () => {
    await mount(ConsoleUsersView, '/list?q=anna')
    await expectRows('Anna')
    const input = await field('filters-search')
    expect(input.value).toBe('anna')

    await choose('reg', 'week')
    await vi.waitFor(() => expect(root?.textContent).toContain('ничего не найдено'))
    expect(router.currentRoute.value.query).toEqual({ q: 'anna', reg: 'week' })

    testid('filters-reset')?.click()
    await expectRows('Ksenia', 'Anna')
    expect(router.currentRoute.value.query).toEqual({})
    expect(input.value).toBe('')
    expect(testid('filters-reset')).toBeNull()
  })

  it('asks the users again when a return to the app asks, keeping the filter', async () => {
    await mount(ConsoleUsersView, '/list?q=anna')
    await expectRows('Anna')
    vi.mocked(adminApi.getUsersList).mockImplementation(async (_role, limit, offset) =>
      paged([...USERS, user({ id: 'u3', first_name: 'Hanna' })], limit, offset),
    )
    await useQueryCache(pinia).invalidateQueries({ key: adminKeys.users() })
    await expectRows('Anna', 'Hanna')
  })

  it('names the school of a master and filters by it', async () => {
    await mount(ConsoleMastersView, '/list')
    await expectRows('Anna', 'Boris')
    expect(testid('master-school')?.textContent).toBe('Windward')
    expect(testid('master-school')?.parentElement?.className).toContain('masters-cell--school')
    await choose('school', 'demo-school-4')
    await expectRows('Anna')
  })

  it('names the format of a practice and counts every tab', async () => {
    await mount(ConsolePracticesView, '/list')
    // Upcoming practices come from the API nearest first.
    await expectRows('Morning breath', 'Quiet hour')
    expect(rows()[0]).toContain('Личная')
    await vi.waitFor(() => {
      for (const label of ['Предстоящие · 2', 'Прошедшие · 2', 'Все · 2'])
        expect(root?.textContent).toContain(label)
    })
  })

  it('filters the practices by master and date, and keeps both on another tab', async () => {
    await mount(ConsolePracticesView, '/list')
    await choose('master', 'Boris Orlov')
    await expectRows('Quiet hour')
    type(await field('filter-from'), '2026-12-01')
    await vi.waitFor(() =>
      expect(router.currentRoute.value.query).toEqual({
        master: 'Boris Orlov',
        from: '2026-12-01',
      }),
    )
    tab('Прошедшие')?.click()
    await vi.waitFor(() =>
      expect(router.currentRoute.value.query).toEqual({
        master: 'Boris Orlov',
        from: '2026-12-01',
        scope: 'past',
      }),
    )
  })

  it('asks the masters again when a return to the app asks, keeping the filter', async () => {
    await mount(ConsoleMastersView, '/list?q=anna')
    await expectRows('Anna')
    vi.mocked(adminApi.getMastersList).mockImplementation(async (_status, limit, offset) =>
      paged([...MASTERS, master({ id: 'm3', first_name: 'Hanna' })], limit, offset),
    )
    await useQueryCache(pinia).invalidateQueries({ key: adminKeys.masters() })
    await expectRows('Anna', 'Hanna')
  })

  it('asks the practices again when a return to the app asks, keeping the filter', async () => {
    await mount(ConsolePracticesView, '/list?q=quiet')
    await expectRows('Quiet hour')
    vi.mocked(adminApi.getAdminPractices).mockImplementation(async (scope, limit, offset) =>
      paged(
        inScope(scope, [...PRACTICES, practice({ id: 'p3', title: 'Quiet night' })]),
        limit,
        offset,
      ),
    )
    await useQueryCache(pinia).invalidateQueries({ key: adminKeys.practicesAll() })
    // Upcoming practices come from the API nearest first.
    await expectRows('Quiet night', 'Quiet hour')
  })

  it('says when no practice matches', async () => {
    await mount(ConsolePracticesView, '/list?q=nothing-like-it')
    await vi.waitFor(() => expect(root?.textContent).toContain('ничего не найдено'))
  })

  it('says when no master matches', async () => {
    await mount(ConsoleMastersView, '/list?q=nothing-like-it')
    await vi.waitFor(() => expect(root?.textContent).toContain('ничего не найдено'))
  })
})
