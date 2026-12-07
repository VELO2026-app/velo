// =============================================================================
// VELO Frontend -- format, price and calendar of the practices (FE-370)
// =============================================================================
//
// The practices screen of a demo build, and that a normal build shows none of
// it. Real Pinia + Pinia Colada and a real memory router; @/api/admin is the
// mocked boundary, the list search demo behind it is real, the invented facts
// of a practice are set per test. The clock is frozen on Wednesday 9 December
// 2026, noon UTC.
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
import * as searchApi from '@/api/adminListSearch'
import type { PracticeExtras } from '@/api/adminPracticeExtras'
import type { AdminPracticeListItem } from '@/api/types'
// The lazy pieces of a demo build, loaded up front: a wait must not include
// their first transform.
import '@/components/console/demo/PracticeFilterBar.vue'
import '@/components/console/content/PracticeVenueBadges.vue'
import '@/components/console/content/PracticesCalendar.vue'
import '@/components/console/people/listSearchDemo'

vi.mock('@/api/admin')
vi.mock('@/utils/methodTaxonomy', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/utils/methodTaxonomy')>()
  return {
    ...actual,
    primeMethodTaxonomyCatalog: vi.fn().mockResolvedValue(undefined),
    ensureTaxonomyCatalog: vi.fn().mockResolvedValue({ directions: [] }),
  }
})

const toastError = vi.fn()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: toastError, success: vi.fn(), info: vi.fn() }),
}))

const options = vi.hoisted(() => ({ zoom: true }))
vi.mock('@/platform/instance', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/platform/instance')>()),
  isOptionEnabled: (name: string) => (name === 'zoom' ? options.zoom : true),
}))

const width = vi.hoisted(() => ({ narrow: false, medium: false }))
vi.mock('@/composables/useConsoleWidth', async () => {
  const { ref } = await import('vue')
  return { useConsoleWidth: () => ({ narrow: ref(width.narrow), medium: ref(width.medium) }) }
})

/** What the demo invents for a practice, by id; a test sets what it needs. */
const invented = vi.hoisted(() => ({ of: {} as Record<string, Partial<PracticeExtras>> }))
vi.mock('@/components/console/content/practiceExtrasDemo', () => ({
  demoPracticeExtras: (id: string): PracticeExtras => ({
    venue: 'online',
    segment: 'b2c',
    price_cents: 15_000,
    currency: 'UAH',
    finance_visible: true,
    ...invented.of[id],
  }),
}))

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
    scheduled_at: '2026-12-07T07:00:00Z',
    capacity: null,
  }),
  practice({ id: 'prev', title: 'Last week', scheduled_at: '2026-12-06T10:00:00Z' }),
]

function serve(rows: AdminPracticeListItem[]): void {
  vi.mocked(adminApi.getAdminPractices).mockImplementation(
    async (_scope, limit = 20, offset = 0) => ({
      items: rows.slice(offset, offset + limit),
      total: rows.length,
      limit,
      offset,
    }),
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
  options.zoom = true
  width.narrow = false
  width.medium = false
  invented.of = {}
  toastError.mockReset()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-09T12:00:00Z'))
  vi.mocked(adminApi.getAdminPractices).mockReset()
  serve(PRACTICES)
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
  it('has no format, price, view switch or calendar, whatever the URL asks', async () => {
    const levels = vi.spyOn(accessApi, 'getMyAdminAccess')

    await mount('/admin/practices?view=calendar&scope=all')

    await vi.waitFor(() => expect(rows()).toHaveLength(6))
    expect(headers()).toEqual(['Когда', 'Практика', 'Мастер', 'Записано'])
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
      serve(PRACTICES.slice(3, 5))
      invented.of = {
        late: { venue: 'offline', segment: 'b2b', price_cents: 50_000 },
        early: { price_cents: 0 },
      }
    })

    it('names the format, marks a company session and prices each practice', async () => {
      await mount('/admin/practices?scope=all')

      await vi.waitFor(() =>
        expect(headers()).toEqual(['Когда', 'Практика', 'Мастер', 'Формат', 'Записано', 'Цена']),
      )
      await vi.waitFor(() => expect(text(cell(0, 'Формат'))).toBe('ОфлайнB2B'))
      expect(text(cell(1, 'Формат'))).toBe('Zoom')
      expect(text(cell(0, 'Практика'))).not.toContain('B2B')
      expect(text(cell(0, 'Цена'))).toContain('500,00')
      expect(text(cell(1, 'Цена'))).toBe('Бесплатно')
    })

    it('calls an online practice "online" on an instance without Zoom', async () => {
      options.zoom = false

      await mount('/admin/practices?scope=all')

      await vi.waitFor(() => expect(text(cell(1, 'Формат'))).toBe('Онлайн'))
    })

    it('moves the format under the title in a narrow window', async () => {
      width.narrow = true

      await mount('/admin/practices?scope=all')

      await vi.waitFor(() => expect(text(cell(0, 'Практика'))).toContain('ОфлайнB2B'))
      expect(headers()).toEqual(['Когда', 'Практика', 'Записано', 'Цена'])
    })

    it.each([
      ['a wide window', false, ['0 0 180px', '0 0 200px', '0 0 152px', '0 0 140px']],
      ['a window under 1400 px', true, ['0 0 150px', '0 0 170px', '0 0 116px', '0 0 120px']],
    ])('sizes the columns for %s', async (_name, medium, expected) => {
      width.medium = medium

      await mount('/admin/practices?scope=all')

      await vi.waitFor(() => expect(headers()).toHaveLength(6))
      expect(
        all('[role="columnheader"]')
          .slice(0, 5)
          .map((el) => (el as HTMLElement).style.flex)
          .filter(Boolean),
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

      await vi.waitFor(() => expect(text(cell(1, 'Формат'))).toBe('Zoom'))
      expect(headers()).not.toContain('Цена')
      expect(text(root)).not.toContain('500,00')
    })

    it('shows no price while the levels are not here yet', async () => {
      vi.spyOn(accessApi, 'getMyAdminAccess').mockReturnValue(new Promise(() => {}))

      await mount('/admin/practices?scope=all')

      await vi.waitFor(() => expect(text(cell(1, 'Формат'))).toBe('Zoom'))
      expect(headers()).not.toContain('Цена')
    })

    it('withholds the price of a practice that may not show money', async () => {
      invented.of.late = { finance_visible: false, price_cents: 50_000 }

      await mount('/admin/practices?scope=all')

      await vi.waitFor(() => expect(headers()).toContain('Цена'))
      expect(text(cell(0, 'Цена'))).toBe('—')
      expect(text(cell(1, 'Цена'))).toBe('Бесплатно')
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
      // The table's upcoming page is asked from the end, with no offset of 0 and limit 20.
      const keys = useQueryCache(pinia)
        .getEntries({ key: adminKeys.practicesAll() })
        .filter((entry) => entry.state.value.data !== undefined)
        .map((entry) => JSON.stringify(entry.key))
      expect(keys.filter((key) => key.includes('"page"'))).toEqual([])
    })
  })

  describe('the calendar', () => {
    it('puts each practice on its own day in its own time zone, in time order', async () => {
      invented.of.early = { segment: 'b2b' }

      await mount('/admin/practices?view=calendar')

      await vi.waitFor(() => expect(week()).toEqual(CURRENT))
      expect(text(testid('practices-calendar')?.querySelector('h2'))).toMatch(/7.13 декабря 2026/)
      const first = text(testid('calendar-practice'))
      expect(first).toContain('07:00 · 3/∞')
      expect(first).toContain('Boris Orlov')
      expect(first).toContain('ZoomB2B')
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
      await mount('/admin/practices?view=calendar&master=Boris+Orlov&from=2027-01-01&to=2027-01-02')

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
      const row = { ...PRACTICES[4], venue: 'online', segment: 'b2c' } as searchApi.SearchedPractice
      vi.spyOn(searchApi, 'searchPractices')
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
        .spyOn(searchApi, 'searchPractices')
        .mockImplementation(async (_scope, _filters, limit, offset) => ({
          items: Array.from(
            { length: Math.max(0, Math.min(limit, total - offset)) },
            (_, i) => ({ id: `p${offset + i}` }) as searchApi.SearchedPractice,
          ),
          total,
          limit,
          offset,
        }))
    }

    const read = () => consolePracticesWeekQuery(FILTERS).query({} as never)

    it('reads every page of the week', async () => {
      const search = busy(250)

      const answer = await read()

      expect(answer.items).toHaveLength(250)
      expect(search.mock.calls.map((call) => [call[0], call[2], call[3]])).toEqual([
        ['all', 100, 0],
        ['all', 100, 100],
        ['all', 100, 200],
      ])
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
