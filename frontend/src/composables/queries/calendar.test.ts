// =============================================================================
// VELO Frontend -- the calendar's week on Colada (FE-166 step 4)
// =============================================================================
//
// What moved out of stores/calendar.ts: loading the week (the request, the
// scopes, persistence, quiet vs real reloads, errors) and the two derived
// views -- daysWithPractices / selectedDayPractices -- with their F5
// viewer-timezone bucketing and "already started" exclusion. Colada, Pinia and
// persistedCache are real; the API wrappers are mocked. TZ is stubbed to UTC
// so the store's LOCAL date math lines up with the UTC fixtures (the
// technique of stores/calendar.test.ts).
// =============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick, type App } from 'vue'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { PiniaColada, useQueryCache } from '@pinia/colada'
import { coladaOptions } from '@/composables/queries/setup'
import { calendarWeekQuery, useCalendarWeek } from '@/composables/queries/calendar'
import { invalidateAfter } from '@/composables/queries/invalidation'
import { homeWeekParams, useCalendarStore } from '@/stores/calendar'
import { useAuthStore } from '@/stores/auth'
import { flushPersisted, setPersistOwner } from '@/composables/persistedCache'
import * as practicesApi from '@/api/practices'
import * as schoolsApi from '@/api/schools'
import type { PracticeResponse, UserResponse } from '@/api/types'

vi.mock('@/api/practices')
vi.mock('@/api/schools')

const NOW_ISO = '2026-06-15T12:00:00.000Z'

function practice(id: string, scheduledAt: string, extra: Partial<PracticeResponse> = {}) {
  return { id, scheduled_at: scheduledAt, ...extra } as PracticeResponse
}

function page(items: PracticeResponse[]) {
  return { items, total: items.length, limit: 100, offset: 0 }
}

/** `count` practices half an hour apart from 16.06 00:00 UTC, or `perInstant` of them at each time. */
function many(count: number, perInstant = 1, extra: Partial<PracticeResponse> = {}) {
  const start = Date.parse('2026-06-16T00:00:00Z')
  return Array.from({ length: count }, (_, i) => {
    const at = new Date(start + Math.floor(i / perInstant) * 30 * 60_000).toISOString()
    return practice(`p${String(i).padStart(3, '0')}`, at, extra)
  })
}

/**
 * The public feed as the backend answers it: the range, ordered by time alone,
 * one window of it and the whole count. `shuffleTies` gives rows of one instant
 * a different order on every other request, which the backend is free to do.
 */
function serveFeed(rows: PracticeResponse[], { shuffleTies = false } = {}): void {
  let request = 0
  vi.mocked(practicesApi.getPractices).mockImplementation((filters, limit = 20, offset = 0) => {
    const tie = shuffleTies && request++ % 2 === 1 ? -1 : 1
    const from = Date.parse(filters?.date_from ?? '')
    const to = Date.parse(filters?.date_to ?? '')
    const found = rows
      .filter((p) => Date.parse(p.scheduled_at) >= from && Date.parse(p.scheduled_at) <= to)
      .sort(
        (a, b) =>
          Date.parse(a.scheduled_at) - Date.parse(b.scheduled_at) || tie * a.id.localeCompare(b.id),
      )
    const items = found.slice(offset, offset + limit)
    return Promise.resolve({ items, total: found.length, limit, offset })
  })
}

const shownIds = () => week.weekPractices.value.map((p) => p.id).sort()

let app: App | null = null
let pinia: Pinia
let week: ReturnType<typeof useCalendarWeek>

async function flush(): Promise<void> {
  for (let i = 0; i < 6; i++) await nextTick()
  await vi.advanceTimersByTimeAsync(0)
}

/** A fresh app's Pinia with Colada, as app.ts installs it. */
function freshPinia(): void {
  pinia = createPinia()
  createApp({}).use(pinia).use(PiniaColada, coladaOptions)
  setActivePinia(pinia)
}

/** Mount a screen that reads the week (after `before` set the store up, as CalendarView's setup does). */
function mount(before: () => void = () => {}): void {
  const Screen = defineComponent({
    setup() {
      before()
      useCalendarStore().init()
      week = useCalendarWeek()
      return () => h('div')
    },
  })
  app = createApp(Screen).use(pinia)
  app.mount(document.createElement('div'))
}

beforeEach(() => {
  vi.stubEnv('TZ', 'UTC')
  vi.useFakeTimers()
  vi.setSystemTime(new Date(NOW_ISO))
  freshPinia()
  vi.mocked(practicesApi.getPractices).mockReset().mockResolvedValue(page([]))
  vi.mocked(schoolsApi.getSchoolPractices).mockReset().mockResolvedValue(page([]))
})

afterEach(() => {
  app?.unmount()
  app = null
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

describe('useCalendarWeek -- loading the week', () => {
  it('requests the week +-1 day (UTC boundaries), sorted ascending, and shows it', async () => {
    const items = [practice('a', '2026-06-16T10:00:00Z')]
    vi.mocked(practicesApi.getPractices).mockResolvedValue(page(items))
    mount()
    await flush()

    expect(practicesApi.getPractices).toHaveBeenCalledWith(
      expect.objectContaining({
        date_from: '2026-06-14T00:00:00.000Z',
        date_to: '2026-06-22T23:59:59.999Z',
        sort_by: 'scheduled_at',
        sort_order: 'asc',
      }),
      100,
      0,
    )
    expect(week.weekPractices.value).toEqual(items)
    expect(week.loading.value).toBe(false)
    expect(week.error.value).toBeNull()
  })

  it('a booking mutation refetches the week on screen quietly: no loading flag, data kept', async () => {
    const items = [practice('a', '2026-06-16T10:00:00Z')]
    vi.mocked(practicesApi.getPractices).mockResolvedValue(page(items))
    mount()
    await flush()

    const refetched = invalidateAfter(useQueryCache(pinia), 'cancelBooking')
    await nextTick()
    expect(week.loading.value).toBe(false)
    expect(week.weekPractices.value).toEqual(items)
    await refetched
    expect(practicesApi.getPractices).toHaveBeenCalledTimes(2)
  })

  it("a restart draws the last session's default week at once, then revalidates", async () => {
    const items = [practice('kept', '2026-06-16T10:00:00Z')]
    vi.mocked(practicesApi.getPractices).mockResolvedValue(page(items))
    setPersistOwner('u1')
    mount()
    await flush()
    flushPersisted()
    app?.unmount()

    freshPinia() // a fresh app
    vi.mocked(practicesApi.getPractices).mockReturnValue(new Promise(() => {}))
    mount()
    await nextTick()

    expect(week.weekPractices.value.map((p) => p.id)).toEqual(['kept'])
    expect(week.loading.value).toBe(false)
  })

  it('sends the language facet (FE-482) with the week; clearing it returns to the whole feed', async () => {
    const all = [practice('all', '2026-06-16T10:00:00Z'), practice('en', '2026-06-16T11:00:00Z')]
    const english = [all[1] as PracticeResponse]
    vi.mocked(practicesApi.getPractices).mockImplementation((filters) =>
      Promise.resolve(page(filters?.language?.includes('English') ? english : all)),
    )
    mount()
    await flush()
    expect(week.weekPractices.value).toEqual(all)

    useCalendarStore().applyFilters({ language: ['English'] })
    await flush()
    expect(practicesApi.getPractices).toHaveBeenLastCalledWith(
      expect.objectContaining({ language: ['English'] }),
      100,
      0,
    )
    expect(week.weekPractices.value).toEqual(english)

    useCalendarStore().applyFilters({})
    await flush()
    expect(week.weekPractices.value).toEqual(all)
  })

  it('a master scope with a school filter keeps only THAT school practices of the master (owner 2026-10-03)', async () => {
    vi.mocked(practicesApi.getPractices).mockResolvedValue(
      page([
        practice('school', '2026-06-16T10:00:00Z', { school_id: 'g1' }),
        practice('personal', '2026-06-16T11:00:00Z', { school_id: null }),
        practice('foreign', '2026-06-16T12:00:00Z', { school_id: 'g2' }),
      ]),
    )
    mount(() => useCalendarStore().setMasterScope('master_1', 'g1'))
    await flush()

    expect(practicesApi.getPractices).toHaveBeenCalledWith(
      expect.objectContaining({ master_id: 'master_1', status: 'scheduled' }),
      100,
      0,
    )
    expect(week.weekPractices.value.map((p) => p.id)).toEqual(['school'])
  })

  it('a master scope WITHOUT a school filter keeps the whole master feed (owner 2026-10-03)', async () => {
    vi.mocked(practicesApi.getPractices).mockResolvedValue(
      page([
        practice('school', '2026-06-16T10:00:00Z', { school_id: 'g1' }),
        practice('personal', '2026-06-16T11:00:00Z', { school_id: null }),
      ]),
    )
    mount(() => useCalendarStore().setMasterScope('master_1'))
    await flush()

    expect(week.weekPractices.value.map((p) => p.id)).toEqual(['school', 'personal'])
  })

  it('on failure: the raw error, and nothing of the failed week on screen', async () => {
    const error = new Error('network down')
    vi.mocked(practicesApi.getPractices).mockRejectedValue(error)
    mount()
    await flush()

    expect(week.error.value).toBe(error)
    expect(week.weekPractices.value).toEqual([])
    expect(week.loading.value).toBe(false)
  })

  it('a failed QUIET refresh (ribbon scroll) keeps the practices on screen', async () => {
    vi.mocked(practicesApi.getPractices).mockResolvedValue(
      page([practice('a', '2026-06-16T10:00:00Z')]),
    )
    mount()
    await flush()

    vi.mocked(practicesApi.getPractices).mockRejectedValue(new Error('network down'))
    useCalendarStore().shiftDays(3)
    await flush()

    expect(week.error.value).not.toBeNull()
    expect(week.weekPractices.value.map((p) => p.id)).toEqual(['a'])
  })

  it('a real reload (next week) shows the loader while the previous week stands in', async () => {
    vi.mocked(practicesApi.getPractices).mockResolvedValue(
      page([practice('a', '2026-06-16T10:00:00Z')]),
    )
    mount()
    await flush()

    vi.mocked(practicesApi.getPractices).mockReturnValue(new Promise(() => {}))
    useCalendarStore().nextWeek()
    await flush()

    expect(week.loading.value).toBe(true)
    // The selected day moved +7: nothing of the old week lands on it.
    expect(week.selectedDayPractices(Date.now())).toEqual([])
  })

  it('a ribbon scroll is quiet: no loader while the next range loads', async () => {
    mount()
    await flush()

    vi.mocked(practicesApi.getPractices).mockReturnValue(new Promise(() => {}))
    useCalendarStore().shiftDays(2)
    await flush()

    expect(week.loading.value).toBe(false)
  })
})

describe('useCalendarWeek -- a week bigger than a page (FE-529)', () => {
  it('shows all 130 practices of the window, and seeds the details of the later page', async () => {
    const all = many(130)
    serveFeed(all)
    mount()
    await flush()

    expect(shownIds()).toEqual(all.map((p) => p.id))
    expect(useQueryCache(pinia).getQueryData(['practices', 'detail', 'p129'])).toBeDefined()
  })

  it('reads a week of exactly one page in one request', async () => {
    serveFeed(many(100))
    mount()
    await flush()

    expect(practicesApi.getPractices).toHaveBeenCalledTimes(1)
    expect(week.weekPractices.value).toHaveLength(100)
  })

  it('loses and repeats no row when one instant straddles the page boundary', async () => {
    const all = many(130, 8)
    serveFeed(all, { shuffleTies: true })
    mount()
    await flush()

    expect(shownIds()).toEqual(all.map((p) => p.id))
  })

  it('gets past an instant that holds more than two pages, then reads on by time', async () => {
    const later = Array.from({ length: 150 }, (_, i) => {
      const at = Date.parse('2026-06-17T00:00:00Z') + i * 10 * 60_000
      return practice(`q${String(i).padStart(3, '0')}`, new Date(at).toISOString())
    })
    const all = [...many(220, 220), ...later]
    serveFeed(all)
    mount()
    await flush()

    expect(shownIds()).toEqual(all.map((p) => p.id))
  })

  it('stops after five requests', async () => {
    serveFeed(many(700, 2))
    mount()
    await flush()

    expect(practicesApi.getPractices).toHaveBeenCalledTimes(5)
    // 100 rows, then 98 new ones a page: the two of the boundary instant come twice.
    expect(week.weekPractices.value).toHaveLength(492)
  })

  it('stops at an empty page', async () => {
    vi.mocked(practicesApi.getPractices)
      .mockResolvedValueOnce({ items: many(100), total: 130, limit: 100, offset: 0 })
      .mockResolvedValueOnce({ items: [], total: 130, limit: 100, offset: 0 })
    mount()
    await flush()

    expect(practicesApi.getPractices).toHaveBeenCalledTimes(2)
    expect(week.weekPractices.value).toHaveLength(100)
  })

  it('a failed later page fails the week instead of showing a shorter one', async () => {
    const error = new Error('network down')
    vi.mocked(practicesApi.getPractices)
      .mockResolvedValueOnce({ items: many(100), total: 130, limit: 100, offset: 0 })
      .mockRejectedValueOnce(error)
    mount()
    await flush()

    expect(week.error.value).toBe(error)
    expect(week.weekPractices.value).toEqual([])
  })

  it('keeps a home week that outgrew one page off the device, the smaller copy too', async () => {
    serveFeed(many(90))
    setPersistOwner('u1')
    mount()
    await flush()
    flushPersisted()

    serveFeed(many(130))
    await week.refetch()
    await flush()
    flushPersisted()
    app?.unmount()

    freshPinia() // a fresh app
    vi.mocked(practicesApi.getPractices).mockReturnValue(new Promise(() => {}))
    mount()
    await nextTick()

    expect(week.weekPractices.value).toEqual([])
  })

  it('a week left in the middle of the read is whole when the reader steps back', async () => {
    const all = many(130)
    let answer!: () => void
    vi.mocked(practicesApi.getPractices)
      .mockReturnValueOnce(
        new Promise((resolve) => {
          answer = () => resolve({ items: all.slice(0, 100), total: 130, limit: 100, offset: 0 })
        }),
      )
      .mockResolvedValueOnce(page([]))
      .mockResolvedValueOnce({ items: all.slice(99), total: 31, limit: 100, offset: 0 })
    mount()
    await nextTick()
    const store = useCalendarStore()
    store.shiftDays(1) // the first week loses its only reader
    await flush()
    answer()
    await flush()
    store.shiftDays(-1)
    await flush()

    expect(shownIds()).toEqual(all.map((p) => p.id))
  })

  it("finds a school's session of a master beyond the first page", async () => {
    const all = many(130, 1, { school_id: null }).map((p) =>
      p.id === 'p120' ? { ...p, school_id: 'g1' } : p,
    )
    serveFeed(all)
    mount(() => useCalendarStore().setMasterScope('master_1', 'g1'))
    await flush()

    expect(shownIds()).toEqual(['p120'])
  })
})

describe('useCalendarWeek -- review fixes (FE-178)', () => {
  it('a week already cached at mount is what a failed quiet refresh keeps', async () => {
    vi.mocked(practicesApi.getPractices).mockResolvedValue(
      page([practice('a', '2026-06-16T10:00:00Z')]),
    )
    // Warmed by the idle prefetch before the screen opens.
    const cache = useQueryCache(pinia)
    const { school: _school, ...feed } = homeWeekParams()
    await cache.refresh(cache.ensure(calendarWeekQuery(feed)))
    mount()
    await flush()

    vi.mocked(practicesApi.getPractices).mockRejectedValue(new Error('network down'))
    useCalendarStore().shiftDays(3)
    await flush()

    expect(week.weekPractices.value.map((p) => p.id)).toEqual(['a'])
  })

  it('a retry after an error shows the loader, not the old error', async () => {
    vi.mocked(practicesApi.getPractices).mockRejectedValue(new Error('network down'))
    mount()
    await flush()
    expect(week.failed.value).toBe(true)

    vi.mocked(practicesApi.getPractices).mockReturnValue(new Promise(() => {}))
    void week.refetch()
    await nextTick()

    expect(week.loading.value).toBe(true)
    expect(week.failed.value).toBe(false)
  })

  it('a booking mutation refetches the week on screen and the persisted home week -- not every week scrolled past', async () => {
    mount()
    await flush()
    const store = useCalendarStore()
    for (let i = 0; i < 4; i++) {
      store.shiftDays(1)
      await flush()
    }
    vi.mocked(practicesApi.getPractices).mockClear()

    await invalidateAfter(useQueryCache(pinia), 'purchaseBooking')

    const fromDates = vi.mocked(practicesApi.getPractices).mock.calls.map(([q]) => q?.date_from)
    expect(fromDates.sort()).toEqual(
      [homeWeekParams().from, useCalendarStore().weekParams.from].sort(),
    )
  })

  it('only the home week (today, no facets, no scope) is persisted', async () => {
    mount()
    await flush()
    const cache = useQueryCache(pinia)
    const persisted = () =>
      cache.getEntries({ key: ['practices', 'list'] }).filter((e) => e.meta.persist)
    expect(persisted()).toHaveLength(1)

    useCalendarStore().nextWeek()
    await flush()
    useCalendarStore().applyFilters({ direction: ['meditation'] })
    await flush()

    expect(persisted()).toHaveLength(1)
  })
})

describe('useCalendarWeek -- second review (FE-178)', () => {
  it('a cancelled request seeds no practice details (the session may have ended)', async () => {
    let answer!: () => void
    vi.mocked(practicesApi.getPractices).mockReturnValue(
      new Promise((resolve) => {
        answer = () => resolve(page([practice('late', '2026-06-16T10:00:00Z')]))
      }),
    )
    mount()
    await nextTick()
    const cache = useQueryCache(pinia)
    const [entry] = cache.getEntries({ key: ['practices', 'list'] })
    if (!entry) throw new Error('the week has no cache entry')
    cache.cancel(entry)
    answer()
    await flush()

    expect(cache.getQueryData(['practices', 'detail', 'late'])).toBeUndefined()
  })

  it("a failed quiet refresh never shows another scope's week", async () => {
    // The kept-alive tab saw a master's week while a stacked calendar was open.
    vi.mocked(practicesApi.getPractices).mockResolvedValue(
      page([practice('masters', '2026-06-16T10:00:00Z')]),
    )
    mount(() => useCalendarStore().setMasterScope('m1'))
    await flush()
    expect(week.weekPractices.value.map((p) => p.id)).toEqual(['masters'])

    // Back on the tab: its own week fails, then a ribbon scroll fails too.
    vi.mocked(practicesApi.getPractices).mockRejectedValue(new Error('offline'))
    useCalendarStore().setMasterScope(null)
    await flush()
    useCalendarStore().shiftDays(2)
    await flush()

    expect(week.weekPractices.value).toEqual([])
  })
})

describe('useCalendarWeek -- school scope', () => {
  it("slices the window out of the school's whole feed and opens on its nearest practice", async () => {
    vi.mocked(schoolsApi.getSchoolPractices).mockResolvedValue(
      page([
        practice('near', '2026-07-02T10:00:00Z'),
        practice('next-week', '2026-07-12T10:00:00Z'),
      ]),
    )
    mount(() => useCalendarStore().setSchoolScope('g7'))
    await flush()

    expect(schoolsApi.getSchoolPractices).toHaveBeenCalledWith('g7', 100, 0)
    expect(practicesApi.getPractices).not.toHaveBeenCalled()
    expect(useCalendarStore().selectedDate).toBe('2026-07-02')
    expect(week.weekPractices.value.map((p) => p.id)).toEqual(['near'])
  })
})

describe('useCalendarWeek -- derived views', () => {
  async function mountWith(items: PracticeResponse[], setup: () => void = () => {}) {
    vi.mocked(practicesApi.getPractices).mockResolvedValue(page(items))
    mount(setup)
    await flush()
  }

  it('daysWithPractices falls back to UTC when the viewer has no profile timezone', async () => {
    // 21:30 UTC on the 15th stays the 15th under a UTC bucket.
    await mountWith([practice('p1', '2026-06-15T21:30:00Z')])

    expect(week.daysWithPractices(Date.now())).toEqual(new Set(['2026-06-15']))
  })

  it("daysWithPractices buckets by the VIEWER'S profile timezone and drops already-started practices", async () => {
    await mountWith(
      [
        // 21:30 UTC (future: now is 12:00 UTC) = 00:30 the NEXT day in Moscow (UTC+3).
        practice('future', '2026-06-15T21:30:00Z'),
        // 10:00 UTC is BEFORE "now" -- already started, must be excluded.
        practice('started', '2026-06-15T10:00:00Z'),
      ],
      () => {
        useAuthStore().user = { id: 'u1', timezone: 'Europe/Moscow' } as unknown as UserResponse
      },
    )

    expect(week.daysWithPractices(Date.now())).toEqual(new Set(['2026-06-16']))
  })

  it('selectedDayPractices filters to the selected day, excludes started ones, sorts ascending', async () => {
    await mountWith([
      practice('late', '2026-06-15T18:00:00Z'),
      practice('early', '2026-06-15T14:00:00Z'),
      practice('started', '2026-06-15T09:00:00Z'), // before "now" (12:00)
      practice('other-day', '2026-06-16T14:00:00Z'),
    ])

    expect(week.selectedDayPractices(Date.now()).map((p) => p.id)).toEqual(['early', 'late'])
  })

  it('selectedDayPractices is empty when nothing matches the selected day', async () => {
    await mountWith([practice('p', '2026-06-15T14:00:00Z')])
    useCalendarStore().selectDay('2026-06-19')

    expect(week.selectedDayPractices(Date.now())).toEqual([])
  })
})

describe('useCalendarWeek -- one-person sessions (FE-453)', () => {
  const session = (id: string, day: string, extra: Partial<PracticeResponse> = {}) =>
    practice(id, `${day}T15:00:00Z`, {
      max_participants: 1,
      current_participants: 1,
      is_booked: false,
      master_id: 'master',
      ...extra,
    })

  beforeEach(() => {
    useAuthStore().user = { id: 'me', timezone: 'UTC' } as UserResponse
  })

  it('leaves out the one somebody else holds, keeping the free, booked, hosted and group ones', async () => {
    vi.mocked(practicesApi.getPractices).mockResolvedValue(
      page([
        session('taken', '2026-06-16'),
        session('free', '2026-06-15', { current_participants: 0 }),
        session('booked-by-me', '2026-06-15', { is_booked: true }),
        session('hosted-by-me', '2026-06-15', { master_id: 'me' }),
        session('full-group', '2026-06-15', { max_participants: 5, current_participants: 5 }),
      ]),
    )

    mount()
    await flush()

    expect(week.weekPractices.value.map((p) => p.id)).toEqual([
      'free',
      'booked-by-me',
      'hosted-by-me',
      'full-group',
    ])
    expect([...week.daysWithPractices(Date.now())]).toEqual(['2026-06-15'])
  })

  it('opens a school calendar on the nearest session still to be had', async () => {
    vi.mocked(schoolsApi.getSchoolPractices).mockResolvedValue(
      page([
        session('taken', '2026-06-24'),
        session('free', '2026-07-03', { current_participants: 0 }),
      ]),
    )

    mount(() => useCalendarStore().setSchoolScope('school'))
    await flush()

    expect(useCalendarStore().selectedDate).toBe('2026-07-03')
  })
})
