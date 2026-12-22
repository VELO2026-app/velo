// =============================================================================
// VELO Frontend -- ConsolePracticesView screen tests (FE-262, slice 3)
// =============================================================================
//
// The list is a Pinia Colada query per (scope, page, filters) over
// getAdminPractices, the totals of the tabs one over getAdminPracticesCounts
// (the filters themselves: consoleListFilters.test.ts); the seam mocked here is @/api/admin. `server` below is the backend: every
// scope's practices NEWEST FIRST (as GET /admin/practices answers), sliced by
// limit and offset. The screen mounts with a real router (memory history: the
// scope and the page live in the URL), a real Pinia and Colada, as in
// production. The clock is frozen so the relative day label of a row never
// depends on the day the suite runs.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import { createMemoryHistory, createRouter, type Router } from 'vue-router'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { PiniaColada, useQueryCache } from '@pinia/colada'
import { coladaOptions } from '@/composables/queries/setup'
import { adminKeys } from '@/composables/queries/adminKeys'
import ConsolePracticesView from '@/views/console/ConsolePracticesView.vue'
import * as adminApi from '@/api/admin'
import * as taxonomyApi from '@/api/taxonomy'
import { catalogOf } from '@/utils/taxonomy.test.fixture'
import { ApiResponseError } from '@/api/client'
import type { AdminPracticeListItem } from '@/api/types'

vi.mock('@/api/admin')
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
  useToast: () => ({ error: toastError, info: vi.fn(), success: vi.fn() }),
}))

// The window width classes (composables/useConsoleWidth.ts): happy-dom is
// 1024 px wide, so the test sets them. Default: the wide layout.
const width = vi.hoisted(() => ({ narrow: false, medium: false }))
vi.mock('@/composables/useConsoleWidth', async () => {
  const { ref } = await import('vue')
  return { useConsoleWidth: () => ({ narrow: ref(width.narrow), medium: ref(width.medium) }) }
})

const NOW = new Date('2026-11-24T10:00:00Z')

function practice(overrides: Partial<AdminPracticeListItem> = {}): AdminPracticeListItem {
  return {
    id: 'p_1',
    title: 'Утренняя медитация',
    direction: 'meditation',
    master_name: 'Анна Лебедева',
    master_verified: true,
    scheduled_at: '2026-12-20T07:00:00Z',
    duration_minutes: 60,
    booked: 5,
    capacity: 10,
    status: 'upcoming',
    timezone: 'Europe/Moscow',
    master_id: 'm_1',
    practice_type: 'live',
    price_cents: 1500,
    currency: 'EUR',
    ...overrides,
  }
}

/** `count` distinguishable practices, newest first (titles numbered from `count` down to 1). */
function newestFirst(count: number): AdminPracticeListItem[] {
  return Array.from({ length: count }, (_, i) => {
    const n = count - i
    return practice({ id: `p_${n}`, title: `Практика ${n}` })
  })
}

/** The same practices as the backend lists the upcoming ones: the nearest first (from 1 up to `count`). */
function nearestFirst(count: number): AdminPracticeListItem[] {
  return newestFirst(count).reverse()
}

type Scope = 'all' | 'upcoming' | 'past' | 'draft'
/** The backend: each scope's practices in its own order -- upcoming the nearest first, the rest the newest first. */
let server: Record<Scope, AdminPracticeListItem[]>

const NO_FILTERS = { q: '', direction: '', master: '', format: '', from: '', to: '' }

let app: App | null = null
let host: HTMLElement | null = null
let router: Router
let pinia: Pinia

async function mount(url = '/admin/practices'): Promise<HTMLElement> {
  router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/admin/practices', name: 'console-practices', component: { render: () => null } },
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
  pinia = createPinia()
  setActivePinia(pinia)
  app = createApp(ConsolePracticesView)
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

function rowTitles(): string[] {
  return Array.from(
    host?.querySelectorAll('[data-testid="console-table-row"] .console-practices__title') ?? [],
  ).map((el) => el.textContent?.trim() ?? '')
}
function tab(label: string): HTMLButtonElement {
  const found = Array.from(host?.querySelectorAll<HTMLButtonElement>('[role="tab"]') ?? []).find(
    (el) => el.textContent?.trim().startsWith(label),
  )
  if (!found) throw new Error(`no tab ${label}`)
  return found
}
function pageButton(n: number): HTMLButtonElement | undefined {
  return host?.querySelector<HTMLButtonElement>(`button[aria-label="Страница ${n}"]`) ?? undefined
}
function summary(): string | undefined {
  return host?.querySelector('[data-testid="console-pager-summary"]')?.textContent ?? undefined
}
/** A background refetch of every list held, as a return to the app does. */
async function refetchInBackground(): Promise<void> {
  useQueryCache(pinia)
    .invalidateQueries({ key: adminKeys.practicesAll() })
    .catch(() => {})
  await flush()
}

beforeEach(() => {
  width.narrow = false
  width.medium = false
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  server = { upcoming: nearestFirst(2), past: newestFirst(2), all: newestFirst(2), draft: [] }
  vi.mocked(adminApi.getAdminPractices)
    .mockReset()
    .mockImplementation(async (scope = 'all', limit = 20, offset = 0) => ({
      items: server[scope].slice(offset, offset + limit),
      total: server[scope].length,
      limit,
      offset,
    }))
  vi.mocked(adminApi.getAdminPracticesCounts)
    .mockReset()
    .mockImplementation(async () => ({
      all: server.all.length,
      upcoming: server.upcoming.length,
      past: server.past.length,
      draft: server.draft.length,
    }))
  vi.mocked(adminApi.getMastersList)
    .mockReset()
    .mockResolvedValue({ items: [], total: 0, limit: 100, offset: 0 })
  toastError.mockReset()
})

afterEach(() => {
  app?.unmount()
  host?.remove()
  app = null
  host = null
  vi.useRealTimers()
})

describe('ConsolePracticesView', () => {
  it('names a switched-off direction by the full catalog, never by its raw value (FE-374)', async () => {
    // The admin catalog holds switched-off rows too; the active one would not.
    vi.mocked(taxonomyApi.getFullTaxonomy).mockResolvedValueOnce(
      catalogOf(['custom_gong0001', 'Гонг-медитация']),
    )
    server.upcoming = [
      practice({ id: 'p_old', direction: 'custom_gong0001' }),
      practice({ id: 'p_lost', direction: 'custom_lost0002', title: 'Круг' }),
    ]
    await mount()

    await vi.waitFor(() => expect(host?.textContent).toContain('Гонг-медитация'))
    expect(host?.textContent).toContain('Другое направление')
    expect(host?.textContent).not.toContain('custom_')
  })

  it('shows the nearest upcoming practices first: when, practice, master, seats', async () => {
    // The backend orders them; the table shows them as they come.
    server.upcoming = [
      practice({ id: 'p_near', title: 'Утренняя медитация', booked: 5, capacity: 10 }),
      practice({
        id: 'p_far',
        title: 'Открытый круг',
        direction: null,
        master_name: 'Олег Ким',
        booked: 3,
        capacity: null,
        duration_minutes: 45,
        scheduled_at: '2026-12-28T07:00:00Z',
      }),
    ]
    await mount()

    // One cell per entry; a cell's two lines are its spans, and the price is plain text.
    const rows = Array.from(host?.querySelectorAll('[data-testid="console-table-row"]') ?? []).map(
      (row) =>
        Array.from(row.querySelectorAll('[role="cell"]')).map((cell) =>
          Array.from(cell.querySelectorAll('span'))
            .filter((el) => el.children.length === 0 && el.textContent?.trim())
            .map((el) => el.textContent?.trim()),
        ),
    )
    expect(rows).toEqual([
      [
        ['20 декабря, 10:00', '60 мин'],
        ['Утренняя медитация', 'Медитация · Групповая'],
        ['АЛ', 'Анна Лебедева'],
        ['5 / 10'],
        [],
      ],
      [
        ['28 декабря, 10:00', '45 мин'],
        ['Открытый круг', 'Групповая'],
        ['ОК', 'Олег Ким'],
        ['3 / ∞'],
        [],
      ],
    ])
    expect(
      Array.from(host?.querySelectorAll('[data-testid="console-table-row"]') ?? []).map((row) =>
        row.querySelector('[role="cell"]:last-child')?.textContent?.replace(/\s+/g, ' ').trim(),
      ),
    ).toEqual(['15,00 €', '15,00 €'])
    // Every tab carries its total, a scope with nothing in it too.
    expect(
      Array.from(host?.querySelectorAll('[role="tab"]') ?? []).map((el) => el.textContent?.trim()),
    ).toEqual(['Предстоящие · 2', 'Прошедшие · 2', 'Все · 2', 'Черновики · 0'])
  })

  it('pages the upcoming scope as the API lists it: page 1 is the nearest, the last page the farthest', async () => {
    server.upcoming = nearestFirst(45)
    await mount()

    // Page 1 of 3: the 20 nearest, in one request.
    expect(adminApi.getAdminPractices).toHaveBeenCalledWith('upcoming', 20, 0, NO_FILTERS)
    expect(rowTitles()[0]).toBe('Практика 1')
    expect(rowTitles()).toHaveLength(20)
    expect(rowTitles()[19]).toBe('Практика 20')
    expect(summary()).toBe('Показано 1–20 из 45')

    pageButton(3)?.click()
    await flush()

    expect(adminApi.getAdminPractices).toHaveBeenLastCalledWith('upcoming', 20, 40, NO_FILTERS)
    expect(rowTitles()).toEqual([
      'Практика 41',
      'Практика 42',
      'Практика 43',
      'Практика 44',
      'Практика 45',
    ])
    expect(summary()).toBe('Показано 41–45 из 45')
  })

  it('pages the past scope as the API lists it: a page button loads its offset', async () => {
    server.past = newestFirst(45)
    await mount('/admin/practices?scope=past')

    expect(summary()).toBe('Показано 1–20 из 45')
    expect(rowTitles()[0]).toBe('Практика 45')
    expect(pageButton(3)).toBeDefined()
    expect(pageButton(4)).toBeUndefined()

    pageButton(2)?.click()
    await flush()

    expect(adminApi.getAdminPractices).toHaveBeenLastCalledWith('past', 20, 20, NO_FILTERS)
    expect(router.currentRoute.value.query).toEqual({ scope: 'past', page: '2' })
    expect(rowTitles()[0]).toBe('Практика 25')
    expect(summary()).toBe('Показано 21–40 из 45')
    expect(pageButton(2)?.getAttribute('aria-current')).toBe('page')
  })

  it('a scope tab asks that scope from its first page; the old rows do not stand in', async () => {
    await mount('/admin/practices?scope=all&page=2')
    server.all = newestFirst(45)

    let resolvePast!: (value: Awaited<ReturnType<typeof adminApi.getAdminPractices>>) => void
    vi.mocked(adminApi.getAdminPractices).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvePast = resolve
        }),
    )
    tab('Прошедшие').click()
    await flush()

    expect(adminApi.getAdminPractices).toHaveBeenLastCalledWith('past', 20, 0, NO_FILTERS)
    expect(router.currentRoute.value.query).toEqual({ scope: 'past' })
    expect(rowTitles()).toEqual([])
    expect(host?.querySelector('[data-testid="console-practices-loading"]')).not.toBeNull()

    resolvePast({
      items: [practice({ id: 'p_old', title: 'Прошлая практика', status: 'past' })],
      total: 1,
      limit: 20,
      offset: 0,
    })
    await flush()
    expect(rowTitles()).toEqual(['Прошлая практика'])
  })

  describe('the drafts of the masters (FE-506, BE-404)', () => {
    /** A draft as the API lists it: its status is `draft`, not upcoming or past. */
    function draft(n: number): AdminPracticeListItem {
      return practice({ id: `d_${n}`, title: `Черновик ${n}`, status: 'draft' })
    }

    it('a tab lists them, as the API does, newest created first, and a row opens the draft', async () => {
      server.draft = [draft(3), draft(2), draft(1)]
      await mount()

      tab('Черновики').click()
      await flush()

      expect(adminApi.getAdminPractices).toHaveBeenLastCalledWith('draft', 20, 0, NO_FILTERS)
      expect(router.currentRoute.value.query).toEqual({ scope: 'draft' })
      // Not turned around like the upcoming scope: the API's order is the order of creation.
      expect(rowTitles()).toEqual(['Черновик 3', 'Черновик 2', 'Черновик 1'])
      expect(tab('Черновики · 3').getAttribute('aria-selected')).toBe('true')

      host?.querySelectorAll<HTMLElement>('[data-testid="console-table-row"]')[2]?.click()
      await flush()
      expect(router.currentRoute.value.name).toBe('console-practices-detail')
      expect(router.currentRoute.value.params.id).toBe('d_1')
    })

    it('are paged as the API lists them: a page button loads its offset', async () => {
      server.draft = Array.from({ length: 45 }, (_, i) => draft(45 - i))
      await mount('/admin/practices?scope=draft')

      expect(summary()).toBe('Показано 1–20 из 45')
      pageButton(2)?.click()
      await flush()

      expect(adminApi.getAdminPractices).toHaveBeenLastCalledWith('draft', 20, 20, NO_FILTERS)
      expect(router.currentRoute.value.query).toEqual({ scope: 'draft', page: '2' })
      expect(rowTitles()[0]).toBe('Черновик 25')
    })

    it('none says so in its own words, not that there are no practices', async () => {
      await mount('/admin/practices?scope=draft')

      expect(host?.textContent).toContain('Черновиков пока нет')
      expect(host?.textContent).not.toContain('Практик здесь пока нет')
    })

    it('are not on the other tabs', async () => {
      server.draft = [draft(1)]
      await mount()

      expect(rowTitles()).toEqual(['Практика 1', 'Практика 2'])
      expect(vi.mocked(adminApi.getAdminPractices).mock.calls.map(([scope]) => scope)).toEqual([
        'upcoming',
      ])
    })
  })

  it('one page of results: the summary, no page buttons', async () => {
    await mount()

    expect(summary()).toBe('Показано 1–2 из 2')
    expect(host?.querySelector('.console-pager__pages')).toBeNull()
  })

  it('a scope or page the URL cannot mean falls back to the first page of the upcoming', async () => {
    await mount('/admin/practices?scope=archive&page=-3')

    expect(adminApi.getAdminPractices).toHaveBeenCalledWith('upcoming', 20, 0, NO_FILTERS)
    expect(vi.mocked(adminApi.getAdminPractices).mock.calls.map(([scope]) => scope)).not.toContain(
      'archive',
    )
  })

  it.each([
    // 45 rows are 3 pages: page 9 goes to the last, an empty list to the first.
    {
      url: '/admin/practices?scope=past&page=9',
      total: 45,
      query: { scope: 'past', page: '3' },
      shown: 'Показано 41–45 из 45',
    },
    {
      url: '/admin/practices?scope=past&page=2',
      total: 0,
      query: { scope: 'past' },
      shown: undefined,
    },
  ])(
    'a page past the end ($url, $total rows) goes to the last page',
    async ({ url, total, query, shown }) => {
      server.past = newestFirst(total)
      await mount(url)

      expect(router.currentRoute.value.query).toEqual(query)
      expect(summary()).toBe(shown)
    },
  )

  it('a row opens the practice', async () => {
    await mount()

    host?.querySelectorAll<HTMLElement>('[data-testid="console-table-row"]')[1]?.click()
    await flush()

    expect(router.currentRoute.value.name).toBe('console-practices-detail')
    // Nearest first: the second row is the second nearest practice (p_2).
    expect(router.currentRoute.value.params.id).toBe('p_2')
  })

  it('says so when there are no practices', async () => {
    server.upcoming = []
    await mount()

    expect(host?.textContent).toContain('Практик здесь пока нет')
    expect(summary()).toBeUndefined()
  })

  it('on a narrow screen the master column goes and the master moves under the title', async () => {
    width.narrow = true
    await mount()

    const headers = Array.from(host?.querySelectorAll('[role="columnheader"]') ?? []).map((el) =>
      el.textContent?.trim(),
    )
    expect(headers).toEqual(['Когда', 'Практика', 'Записано', 'Цена'])
    const titleCell = host?.querySelectorAll('[data-testid="console-table-row"] [role="cell"]')[1]
    expect(titleCell?.querySelector('.console-practices__sub')?.textContent).toBe(
      'Медитация · Групповая · Анна Лебедева',
    )
    expect(host?.querySelector('.v-avatar')).toBeNull()
  })

  describe('load failures', () => {
    it('a failed first load shows the error and Retry recovers', async () => {
      vi.mocked(adminApi.getAdminPractices).mockRejectedValueOnce(
        new ApiResponseError(500, 'Сервер недоступен', 'server_error'),
      )
      await mount()

      expect(host?.querySelector('.v-empty__title')?.textContent).toBe(
        'Не удалось загрузить практики',
      )
      expect(rowTitles()).toEqual([])

      const retry = Array.from(host?.querySelectorAll<HTMLButtonElement>('.v-btn') ?? []).find(
        (b) => b.textContent?.trim() === 'Повторить',
      )
      retry?.click()
      await flush()

      expect(host?.querySelector('.v-empty__title')).toBeNull()
      expect(rowTitles()).toEqual(['Практика 1', 'Практика 2'])
    })
  })

  describe('background refetch (a return to the app)', () => {
    it('keeps the rows on screen while it runs, then shows the fresh answer', async () => {
      await mount('/admin/practices?scope=past')
      expect(rowTitles()).toEqual(['Практика 2', 'Практика 1'])

      let resolveFresh!: (value: Awaited<ReturnType<typeof adminApi.getAdminPractices>>) => void
      vi.mocked(adminApi.getAdminPractices).mockImplementation(
        () =>
          new Promise((resolve) => {
            resolveFresh = resolve
          }),
      )
      await refetchInBackground()

      // No loader, the cached rows stay.
      expect(host?.querySelector('[data-testid="console-practices-loading"]')).toBeNull()
      expect(rowTitles()).toEqual(['Практика 2', 'Практика 1'])

      resolveFresh({
        items: [practice({ id: 'p_new', title: 'Новая практика' })],
        total: 1,
        limit: 20,
        offset: 0,
      })
      await flush()
      expect(rowTitles()).toEqual(['Новая практика'])
      expect(toastError).not.toHaveBeenCalled()
    })

    it('failing again and again is told once, until an answer arrives; the rows stay', async () => {
      await mount('/admin/practices?scope=past')
      vi.mocked(adminApi.getAdminPractices).mockImplementation(() =>
        Promise.reject(new Error('down')),
      )

      await refetchInBackground()
      await refetchInBackground()

      expect(toastError).toHaveBeenCalledTimes(1)
      expect(toastError).toHaveBeenCalledWith('Не удалось загрузить практики')
      expect(rowTitles()).toEqual(['Практика 2', 'Практика 1'])
      expect(host?.querySelector('.v-empty__title')).toBeNull()

      // An answer arrives, then a new failure is told again.
      vi.mocked(adminApi.getAdminPractices).mockImplementation(async (scope = 'all') => ({
        items: server[scope],
        total: server[scope].length,
        limit: 20,
        offset: 0,
      }))
      await refetchInBackground()
      vi.mocked(adminApi.getAdminPractices).mockImplementation(() =>
        Promise.reject(new Error('down again')),
      )
      await refetchInBackground()

      expect(toastError).toHaveBeenCalledTimes(2)
    })
  })
})
