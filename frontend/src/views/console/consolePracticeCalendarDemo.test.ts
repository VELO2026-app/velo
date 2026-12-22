// =============================================================================
// VELO Frontend -- price and calendar of the practices (FE-370)
// =============================================================================
//
// The calendar of a demo build, that a normal build has none, and the price
// column against the role's levels (roles exist in a demo build only). Real
// Pinia + Pinia Colada and a real memory router; @/api/admin is the mocked
// boundary: `serve` answers as the server filters, by the day in UTC and by the
// master. The clock is frozen on Wednesday 9 December 2026, noon UTC.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, type App } from 'vue'
import { createMemoryHistory, createRouter, RouterView, type Router } from 'vue-router'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { PiniaColada, useQueryCache } from '@pinia/colada'
import { coladaOptions } from '@/composables/queries/setup'
import { adminKeys } from '@/composables/queries/adminKeys'
import { ADMIN_WEEK_CAP, consolePracticesWeekQuery } from '@/composables/queries/admin'
import { mockRoleLevels, roleLevelsReceived } from '@/composables/console/useConsoleAccess.testing'
import ConsolePracticesView from '@/views/console/ConsolePracticesView.vue'
import * as adminApi from '@/api/admin'
import * as accessApi from '@/api/adminAccess'
import type { PracticeFilters } from '@/api/adminListFilters'
import type { AdminPracticeListItem } from '@/api/types'
// The lazy piece of a demo build, loaded up front: a wait must not include its
// first transform.
import '@/components/console/content/PracticesCalendar.vue'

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
  useToast: () => ({ error: toastError, success: vi.fn(), info: vi.fn() }),
}))

const width = vi.hoisted(() => ({ narrow: false }))
vi.mock('@/composables/useConsoleWidth', async () => {
  const { ref } = await import('vue')
  return { useConsoleWidth: () => ({ narrow: ref(width.narrow) }) }
})

const BORIS = '22222222-2222-4222-8222-222222222222'

const practice = (over: Partial<AdminPracticeListItem>): AdminPracticeListItem =>
  ({
    id: 'p1',
    title: 'Practice',
    direction: 'meditation',
    master_name: 'Anna Lebedeva',
    scheduled_at: '2026-12-09T09:00:00Z',
    timezone: 'UTC',
    booked: 3,
    capacity: 10,
    status: 'upcoming',
    master_id: '11111111-1111-4111-8111-111111111111',
    practice_type: 'live',
    price_cents: 15_000,
    currency: 'UAH',
    ...over,
  }) as AdminPracticeListItem

/** Newest first, as the API lists them. */
const PRACTICES = [
  practice({ id: 'next', title: 'Next week', scheduled_at: '2026-12-14T10:00:00Z' }),
  practice({ id: 'sun', title: 'Sunday rest', scheduled_at: '2026-12-13T10:00:00Z' }),
  // 00:30 of the 8th where it is held, still the 7th in UTC.
  practice({
    id: 'zone',
    title: 'Night in Kyiv',
    scheduled_at: '2026-12-07T22:30:00Z',
    timezone: 'Europe/Kyiv',
  }),
  practice({ id: 'late', title: 'Monday evening', scheduled_at: '2026-12-07T18:00:00Z' }),
  practice({
    id: 'early',
    title: 'Monday morning',
    master_name: 'Boris Orlov',
    master_id: BORIS,
    scheduled_at: '2026-12-07T07:00:00Z',
    capacity: null,
  }),
  practice({ id: 'prev', title: 'Last week', scheduled_at: '2026-12-06T10:00:00Z' }),
]

function serve(rows: AdminPracticeListItem[]): void {
  vi.mocked(adminApi.getAdminPractices).mockImplementation(
    async (_scope, limit = 20, offset = 0, filters?: PracticeFilters) => {
      const found = rows.filter((p) => {
        const day = p.scheduled_at.slice(0, 10)
        return (
          (!filters?.master || p.master_id === filters.master) &&
          (!filters?.q || p.title.includes(filters.q)) &&
          (!filters?.from || day >= filters.from) &&
          (!filters?.to || day <= filters.to)
        )
      })
      return {
        items: found.slice(offset, offset + limit),
        total: found.length,
        limit,
        offset,
      }
    },
  )
}

let app: App | null = null
let root: HTMLElement | null = null
let router: Router
let pinia: Pinia

async function mount(url = '/admin/practices'): Promise<void> {
  router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/admin/practices', name: 'console-practices', component: ConsolePracticesView },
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

const text = (el: Element | null | undefined): string =>
  el?.textContent?.replace(/\s+/g, ' ').trim() ?? ''
const testid = (id: string): HTMLElement | null =>
  root?.querySelector<HTMLElement>(`[data-testid="${id}"]`) ?? null
const all = (selector: string): Element[] => Array.from(root?.querySelectorAll(selector) ?? [])
const headers = (): string[] => all('[role="columnheader"]').map((el) => text(el))
const rows = (): Element[] => all('[data-testid="console-table-row"]')
/** The cell of a row under a column header. */
const cell = (row: number, column: string): Element | undefined =>
  rows()[row]?.querySelectorAll('[role="cell"]')[headers().indexOf(column)]
const queryOf = () => router.currentRoute.value.query

function tabOf(group: string, label: string): HTMLButtonElement | undefined {
  return Array.from(
    root?.querySelectorAll<HTMLButtonElement>(`[aria-label="${group}"] [role="tab"]`) ?? [],
  ).find((el) => text(el).startsWith(label))
}
const VIEW = 'Вид: список или календарь'
const SCOPES = 'Какие практики показать'

/** The week on screen: the titles of each day, Monday first. */
const week = (): string[][] =>
  all('[data-testid="calendar-day"]').map((day) =>
    Array.from(day.querySelectorAll('.practices-calendar__title')).map((el) => text(el)),
  )
const titles = (): string[] => week().flat()
const CURRENT = [
  ['Monday morning', 'Monday evening'],
  ['Night in Kyiv'],
  [],
  [],
  [],
  [],
  ['Sunday rest'],
]

beforeEach(() => {
  width.narrow = false
  toastError.mockReset()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-09T12:00:00Z'))
  vi.mocked(adminApi.getAdminPractices).mockReset()
  serve(PRACTICES)
  vi.mocked(adminApi.getAdminPracticesCounts)
    .mockReset()
    .mockResolvedValue({ all: 6, upcoming: 2, past: 4, draft: 0 })
  vi.mocked(adminApi.getMastersList)
    .mockReset()
    .mockResolvedValue({ items: [], total: 0, limit: 100, offset: 0 })
})

afterEach(() => {
  app?.unmount()
  root?.remove()
  app = null
  root = null
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('a normal build', () => {
  it('has no view switch or calendar, whatever the URL asks', async () => {
    const levels = vi.spyOn(accessApi, 'getMyAdminAccess')

    await mount('/admin/practices?view=calendar&scope=all')

    await vi.waitFor(() => expect(rows()).toHaveLength(6))
    expect(testid('practices-calendar')).toBeNull()
    expect(tabOf(VIEW, 'Календарь')).toBeUndefined()
    expect(tabOf(SCOPES, 'Все')).toBeDefined()
    expect(levels).not.toHaveBeenCalled()
  })
})

describe('a demo build', () => {
  beforeEach(() => {
    vi.stubGlobal('__FINANCE_DEMO__', true)
    mockRoleLevels()
  })

  describe('the table', () => {
    /** Two rows of the "all" scope, in the API's order. */
    beforeEach(() => {
      serve([
        { ...(PRACTICES[3] as AdminPracticeListItem), price_cents: 50_000 },
        { ...(PRACTICES[4] as AdminPracticeListItem), price_cents: 0 },
      ])
    })

    /** The rows are on screen. */
    const served = () => vi.waitFor(() => expect(rows()).toHaveLength(2))

    it('prices each practice', async () => {
      await mount('/admin/practices?scope=all')

      await vi.waitFor(() =>
        expect(headers()).toEqual(['Когда', 'Практика', 'Мастер', 'Записано', 'Цена']),
      )
      await served()
      expect(text(cell(0, 'Цена'))).toContain('500,00')
      expect(text(cell(1, 'Цена'))).toBe('Бесплатно')
    })

    it.each([
      ['a wide window', false, ['0 0 180px', '0 0 220px', '0 0 160px', '0 0 96px']],
      ['a window under 1200 px', true, ['0 0 150px', '0 0 120px', '0 0 96px']],
    ])('sizes the columns for %s', async (_name, narrow, expected) => {
      width.narrow = narrow

      await mount('/admin/practices?scope=all')

      await served()
      await vi.waitFor(() => expect(headers()).toContain('Цена'))
      expect(
        all('[role="columnheader"]')
          .map((el) => (el as HTMLElement).style.flex)
          .filter((flex) => flex.startsWith('0 0')),
      ).toEqual(expected)
    })

    it.each(['view', 'manage'])('shows the price to a role with Finance at "%s"', async (level) => {
      mockRoleLevels({ finance: level })

      await mount('/admin/practices?scope=all')

      await vi.waitFor(() => expect(headers()).toContain('Цена'))
    })

    it.each([
      ['none', 'none'],
      ['a level the console does not know', 'edit'],
      ['no level at all', undefined],
    ])('has no price column for a role with Finance at %s', async (_name, level) => {
      mockRoleLevels({ finance: level })

      await mount('/admin/practices?scope=all')
      await roleLevelsReceived()

      await served()
      expect(headers()).not.toContain('Цена')
      expect(text(root)).not.toContain('500,00')
    })

    it('shows no price while the levels are not here yet', async () => {
      vi.spyOn(accessApi, 'getMyAdminAccess').mockReturnValue(new Promise(() => {}))

      await mount('/admin/practices?scope=all')

      await served()
      expect(headers()).not.toContain('Цена')
    })
  })

  describe('the view switch', () => {
    it('opens the calendar and goes back to the table with its scope and page', async () => {
      await mount('/admin/practices?scope=past')
      await vi.waitFor(() => expect(tabOf(VIEW, 'Календарь')).toBeDefined())

      tabOf(VIEW, 'Календарь')?.click()

      await vi.waitFor(() => expect(week()).toEqual(CURRENT))
      expect(queryOf()).toEqual({ scope: 'past', view: 'calendar' })
      expect(root?.querySelector('[role="table"]')).toBeNull()
      expect(tabOf(SCOPES, 'Все')).toBeUndefined()

      tabOf(VIEW, 'Список')?.click()

      await vi.waitFor(() => expect(rows()).toHaveLength(6))
      expect(queryOf()).toEqual({ scope: 'past' })
      expect(testid('practices-calendar')).toBeNull()
    })

    it('does not read the table while the calendar is open', async () => {
      await mount('/admin/practices?view=calendar')

      await vi.waitFor(() => expect(week()).toEqual(CURRENT))
      const keys = useQueryCache(pinia)
        .getEntries({ key: adminKeys.practicesAll() })
        .filter((entry) => entry.state.value.data !== undefined)
        .map((entry) => JSON.stringify(entry.key))
      expect(keys.filter((key) => key.includes('"page"'))).toEqual([])
      // Nor the totals: there are no tabs to put them on.
      expect(adminApi.getAdminPracticesCounts).not.toHaveBeenCalled()
    })
  })

  describe('the calendar', () => {
    it('puts each practice on its own day in its own time zone, in time order', async () => {
      await mount('/admin/practices?view=calendar')

      await vi.waitFor(() => expect(week()).toEqual(CURRENT))
      expect(text(testid('practices-calendar')?.querySelector('h2'))).toMatch(/7.13 декабря 2026/)
      const first = text(testid('calendar-practice'))
      expect(first).toContain('07:00 · 3/∞')
      expect(first).toContain('Boris Orlov')
      const today = all('[data-testid="calendar-day"] h3[aria-current="date"]')
      expect(today.map((el) => text(el))).toEqual([expect.stringMatching(/ср.*9/)])
      expect(testid('calendar-today')).toBeNull()
      expect(testid('calendar-none')).toBeNull()
      expect(testid('calendar-truncated')).toBeNull()
    })

    it('steps a week back and forth and returns to this one', async () => {
      await mount('/admin/practices?view=calendar')
      await vi.waitFor(() => expect(week()).toEqual(CURRENT))

      testid('calendar-next')?.click()
      await vi.waitFor(() => expect(titles()).toEqual(['Next week']))
      expect(queryOf()).toEqual({ view: 'calendar', week: '2026-12-14' })

      testid('calendar-today')?.click()
      await vi.waitFor(() => expect(week()).toEqual(CURRENT))
      expect(queryOf()).toEqual({ view: 'calendar' })

      testid('calendar-previous')?.click()
      await vi.waitFor(() => expect(titles()).toEqual(['Last week']))
      expect(queryOf()).toEqual({ view: 'calendar', week: '2026-11-30' })
    })

    it.each([
      ['any day of a week for that week', '2026-12-16', ['Next week']],
      ['a value that is no date for this week', '2026-13-40', CURRENT.flat()],
    ])('reads %s from the URL', async (_name, day, expected) => {
      await mount(`/admin/practices?view=calendar&week=${day}`)

      await vi.waitFor(() => expect(titles()).toEqual(expected))
    })

    it('takes the filters of the table, its dates aside', async () => {
      await mount(`/admin/practices?view=calendar&master=${BORIS}&from=2027-01-01&to=2027-01-02`)

      await vi.waitFor(() => expect(titles()).toEqual(['Monday morning']))
      await vi.waitFor(() => expect(testid('filters-reset')).not.toBeNull())
      expect(testid('filter-from')).toBeNull()
      expect(testid('filter-to')).toBeNull()
    })

    it('offers no reset for the dates it does not use, and the table gets them back', async () => {
      await mount('/admin/practices?view=calendar&from=2027-01-01')
      await vi.waitFor(() => expect(week()).toEqual(CURRENT))
      await vi.waitFor(() => expect(testid('filters-search')).not.toBeNull())
      expect(testid('filters-reset')).toBeNull()

      tabOf(VIEW, 'Список')?.click()

      await vi.waitFor(() => expect(testid('filter-from')).not.toBeNull())
      expect(testid('filters-reset')).not.toBeNull()
    })

    it.each([
      ['says the week is empty', '', 'На этой неделе ничего нет'],
      ['counts no date of the table as a filter', '&from=2027-01-01', 'На этой неделе ничего нет'],
      ['says nothing matched under a filter', '&q=nobody', 'ничего не найдено'],
    ])('%s', async (_name, filter, expected) => {
      await mount(`/admin/practices?view=calendar&week=2027-03-01${filter}`)

      await vi.waitFor(() => expect(text(testid('calendar-none'))).toContain(expected))
    })

    it('opens a practice, and the way back is the calendar it was opened from', async () => {
      await mount('/admin/practices?view=calendar&week=2026-12-16')
      await vi.waitFor(() => expect(titles()).toEqual(['Next week']))

      testid('calendar-practice')?.click()

      await vi.waitFor(() =>
        expect(router.currentRoute.value.fullPath).toBe('/admin/practices/next'),
      )
      router.back()
      await vi.waitFor(() => expect(titles()).toEqual(['Next week']))
    })

    it('shows an error with Retry when the week cannot be read', async () => {
      vi.mocked(adminApi.getAdminPractices).mockRejectedValue(new Error('down'))
      await mount('/admin/practices?view=calendar')
      await vi.waitFor(() =>
        expect(text(testid('practices-calendar'))).toContain('Не удалось загрузить практики'),
      )
      expect(toastError).not.toHaveBeenCalled()

      serve(PRACTICES)
      Array.from(testid('practices-calendar')?.querySelectorAll('button') ?? [])
        .find((el) => text(el) === 'Повторить')
        ?.click()

      await vi.waitFor(() => expect(week()).toEqual(CURRENT))
    })

    it('reads the week again on a return to the app and tells a failure once', async () => {
      await mount('/admin/practices?view=calendar')
      await vi.waitFor(() => expect(week()).toEqual(CURRENT))
      serve([practice({ id: 'new', title: 'Just added' }), ...PRACTICES])
      await useQueryCache(pinia).invalidateQueries({ key: adminKeys.practicesAll() })
      await vi.waitFor(() => expect(week()[2]).toEqual(['Just added']))

      vi.mocked(adminApi.getAdminPractices).mockRejectedValue(new Error('down'))
      const cache = useQueryCache(pinia)
      await cache.invalidateQueries({ key: adminKeys.practicesAll() }).catch(() => {})
      await cache.invalidateQueries({ key: adminKeys.practicesAll() }).catch(() => {})

      await vi.waitFor(() => expect(toastError).toHaveBeenCalledTimes(1))
      expect(week()[2]).toEqual(['Just added'])
    })

    it('says when it shows only a part of the week', async () => {
      const row = PRACTICES[4] as AdminPracticeListItem
      vi.mocked(adminApi.getAdminPractices)
        .mockResolvedValueOnce({ items: [row], total: 7, limit: 100, offset: 0 })
        .mockResolvedValueOnce({ items: [], total: 7, limit: 100, offset: 1 })

      await mount('/admin/practices?view=calendar')

      await vi.waitFor(() =>
        expect(text(testid('calendar-truncated'))).toBe('Показаны 1 из 7: уточните фильтры'),
      )
    })
  })

  describe('the week query', () => {
    const FILTERS = {
      q: '',
      direction: '',
      master: '',
      format: '' as const,
      from: '2026-12-07',
      to: '2026-12-13',
    }

    /** A week of `total` practices, answered in pages. */
    function busy(total: number) {
      return vi
        .mocked(adminApi.getAdminPractices)
        .mockImplementation(async (_scope, limit = 20, offset = 0) => ({
          items: Array.from({ length: Math.max(0, Math.min(limit, total - offset)) }, (_, i) =>
            practice({ id: `p${offset + i}` }),
          ),
          total,
          limit,
          offset,
        }))
    }

    const read = () => consolePracticesWeekQuery(FILTERS).query({} as never)

    it('reads every page of the week, a day wider on each side', async () => {
      const search = busy(250)

      const answer = await read()

      expect(answer.items).toHaveLength(250)
      const asked = { ...FILTERS, from: '2026-12-06', to: '2026-12-14' }
      expect(search.mock.calls).toEqual([
        ['all', 100, 0, asked],
        ['all', 100, 100, asked],
        ['all', 100, 200, asked],
      ])
    })

    it('counts only what falls on the week in its own time zone', async () => {
      serve(PRACTICES)

      const answer = await read()

      // The day before and the day after were read and dropped.
      expect(answer.items.map((p) => p.id)).toEqual(['sun', 'zone', 'late', 'early'])
      expect(answer.total).toBe(4)
    })

    it('stops at its cap and keeps the real total', async () => {
      const search = busy(ADMIN_WEEK_CAP + 300)

      const answer = await read()

      expect(answer.items).toHaveLength(ADMIN_WEEK_CAP)
      expect(answer.total).toBe(ADMIN_WEEK_CAP + 300)
      expect(search).toHaveBeenCalledTimes(ADMIN_WEEK_CAP / 100)
    })
  })
})
