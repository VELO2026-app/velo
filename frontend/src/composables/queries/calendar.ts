// =============================================================================
// VELO Frontend -- the calendar's week on Pinia Colada (FE-166 step 4)
// =============================================================================
//
// The Calendar screen reads ONE query whose key is the week the calendar
// store describes (stores/calendar.ts, weekParams): the viewer's feed
// (`GET /practices` for the range and facets), a master's public feed (the
// stacked master calendar), or a school's whole upcoming feed (the stacked
// school calendar -- the endpoint has no dates, each window is a client-side
// slice). Every key sits under `keys.practices.lists()`, so the booking
// mutations and the master's practice changes refetch the week on screen
// (./invalidation.ts) -- the legacy `calendar.loadWeek(true)` lines are gone.
//
// The month sheet (FE-402) reads the same feed over one month, with the same
// facets and scope, so its dots match the day lists (useCalendarMonthMarks).
//
// Window moves keep the previous week on screen while the next one loads
// (placeholderData, same scope only): the selected day's list stays, and a
// skeleton shows only where there is nothing to show -- except after a ribbon
// scroll, whose reload is a quiet marker refresh (store.quietWindow).
// =============================================================================

import { computed, shallowRef, watch, type Ref } from 'vue'
import {
  defineQueryOptions,
  useQuery,
  type UseQueryEntry,
  type UseQueryOptions,
} from '@pinia/colada'
import { getPractices } from '@/api/practices'
import { getSchoolPractices } from '@/api/schools'
import { removePersisted } from '@/composables/persistedCache'
import { keys } from '@/composables/queries/keys'
import { persistSlot } from '@/composables/queries/persist'
import { useViewerTimezone } from '@/composables/useViewerTimezone'
import {
  calendarDateInTz,
  homeWeekParams,
  localDateKey,
  parseLocalDateKey,
  useCalendarStore,
  type CalendarWeekParams,
} from '@/stores/calendar'
import { seedPractices } from '@/stores/practices'
import { useAuthStore } from '@/stores/auth'
import { isTakenByAnother } from '@/utils/format'
import type { PracticeFilters, PracticeResponse } from '@/api/types'

// School feed pagination (owner 2026-10-01): the endpoint caps a page at 100;
// two pages (200 rows) mirror the school page's own all-pages honesty stop
// and are beyond any real school.
const SCHOOL_FEED_PAGE = 100
const SCHOOL_FEED_MAX_PAGES = 2

// Feed pagination (FE-529): a range bigger than one page takes further
// requests, at most this many in all -- a week, or a month of it (FE-402).
const WEEK_FEED_PAGE = 100
const WEEK_FEED_MAX_PAGES = 5
const MONTH_FEED_MAX_PAGES = 20

/** What Colada hands a query function (its context type is not exported by name). */
type QueryContext = Parameters<UseQueryOptions<PracticeResponse[]>['query']>[0]

/** The week params without the school scope: what the practices request depends on. */
export type CalendarFeedParams = Omit<CalendarWeekParams, 'school'>

/** How long a week no screen shows stays in memory (ms): a step back is instant, a mutation does not refetch a dozen scrolled weeks. */
export const CALENDAR_WEEK_GC_MS = 60_000

/** The week the calendar opens on (today, no facets, no scope) -- the only one worth a persisted copy. */
function isHomeWeek(params: CalendarFeedParams): boolean {
  const home = homeWeekParams()
  return (
    params.master === null &&
    params.from === home.from &&
    params.to === home.to &&
    Object.values(params.filters).every((value) => value === undefined)
  )
}

/**
 * The practices of a date range, read a page at a time.
 *
 * @remarks
 * A further page starts at the last row's time, not at an offset: the feed
 * orders by `scheduled_at` alone, so rows of one instant have no guaranteed
 * place between two requests, and a session that starts in between shifts
 * every offset. The rows of that instant come twice and are kept once. An
 * offset is used only to get past an instant that holds more than a page.
 *
 * The read does not stop on an aborted signal: when the last reader leaves a
 * week, Colada aborts the signal but still stores the answer, so a read cut
 * short there would be shown as the whole week on the way back.
 */
async function readRange(
  query: PracticeFilters & { date_from: string },
  maxPages: number,
): Promise<PracticeResponse[]> {
  const rows = new Map<string, PracticeResponse>()
  let from = query.date_from
  let offset = 0
  for (let page = 0; page < maxPages; page++) {
    const res = await getPractices({ ...query, date_from: from }, WEEK_FEED_PAGE, offset)
    for (const p of res.items) rows.set(p.id, p)
    const last = res.items.at(-1)?.scheduled_at
    if (!last || offset + res.items.length >= res.total) break
    if (last === from) {
      offset += res.items.length
    } else {
      from = last
      offset = 0
    }
  }
  return [...rows.values()]
}

/**
 * The request of a range of the viewer's feed, or of a master's public feed
 * (`GET /practices` with the range, the facets and the scope).
 */
function feedQuery(params: CalendarFeedParams): PracticeFilters & { date_from: string } {
  return {
    ...params.filters,
    // Master scope (owner 2026-09-30): the stacked master calendar reads the
    // PUBLIC feed for one master, scheduled only -- never the viewer's own
    // practices, never drafts/past ones.
    ...(params.master ? { master_id: params.master, status: 'scheduled' as const } : {}),
    date_from: params.from,
    date_to: params.to,
    sort_by: 'scheduled_at' as const,
    sort_order: 'asc' as const,
  }
}

/**
 * School-context master scope (owner 2026-10-03): keep only the master's
 * practices in THAT school; personal ones (school_id null) and other schools'
 * ones are not the curator's business here.
 */
function inSchoolContext(
  items: PracticeResponse[],
  params: CalendarFeedParams,
): PracticeResponse[] {
  return params.master && params.schoolFilter
    ? items.filter((p) => p.school_id === params.schoolFilter)
    : items
}

/**
 * Query options for one week of the viewer's feed, or of a master's public
 * feed (feedQuery).
 *
 * @remarks
 * Only the home week (today, no facets, no scope) is persisted: a cold start
 * draws it at once, then revalidates. Every other week -- each ribbon scroll
 * and arrow is a new key -- lives CALENDAR_WEEK_GC_MS off screen, so a
 * booking mutation refetches the week on screen, not every week scrolled
 * past. No refetch on window focus, as before the migration: the screen
 * revalidates on its own return (onActivated). Every answer seeds the
 * practice details (stores/practices.ts), so a tap opens the detail with
 * content -- unless the request was cancelled (the session ended, the key
 * left the screen), whose answer must seed nothing. A home week of more than
 * one page is not persisted, and the copy it left while it was smaller is
 * dropped: past the size budget it would push every other screen's copy out
 * (composables/persistedCache.ts).
 */
export const calendarWeekQuery = defineQueryOptions((params: CalendarFeedParams) => ({
  key: keys.practices.calendarWeek(params),
  query: async ({ signal, entry }: QueryContext): Promise<PracticeResponse[]> => {
    const items = await readRange(feedQuery(params), WEEK_FEED_MAX_PAGES)
    const onePage = items.length <= WEEK_FEED_PAGE
    entry.meta.persist = isHomeWeek(params) && onePage
    if (!onePage) removePersisted(persistSlot(entry.keyHash))
    if (!signal.aborted) seedPractices(items)
    return inSchoolContext(items, params)
  },
  refetchOnWindowFocus: false,
  gcTime: CALENDAR_WEEK_GC_MS,
  meta: { persist: isHomeWeek(params) },
}))

/**
 * Query options for one month of the same feed, for the month sheet's dots. It
 * sits under `keys.practices.lists()` like the week, so a booking refetches it.
 */
export const calendarMonthQuery = defineQueryOptions((params: CalendarFeedParams) => ({
  key: keys.practices.calendarMonth(params),
  query: async (): Promise<PracticeResponse[]> => {
    const items = await readRange(feedQuery(params), MONTH_FEED_MAX_PAGES)
    return inSchoolContext(items, params)
  },
  refetchOnWindowFocus: false,
  gcTime: CALENDAR_WEEK_GC_MS,
}))

/**
 * The range to fetch for a month ('YYYY-MM'): its days in the browser's zone,
 * a day wider on each side, as the week's range is (stores/calendar.ts, W-2).
 */
function monthRange(month: string): { from: string; to: string } {
  const from = parseLocalDateKey(`${month}-01`)
  const to = new Date(from)
  to.setMonth(to.getMonth() + 1)
  to.setHours(23, 59, 59, 999)
  from.setDate(from.getDate() - 1)
  return { from: from.toISOString(), to: to.toISOString() }
}

/** The feed without the sessions somebody else has taken (FE-453). */
function notTaken(feed: PracticeResponse[], userId: string | undefined): PracticeResponse[] {
  return feed.filter((p) => !isTakenByAnother(p, userId))
}

/** Day keys (viewer timezone) with at least one practice not yet started. */
function upcomingDayKeys(
  practices: readonly PracticeResponse[],
  nowMs: number,
  timeZone: string,
): Set<string> {
  const set = new Set<string>()
  for (const p of practices) {
    // Skip already-started practices so a day's dot matches its (filtered)
    // list -- a day whose practices have all started shows no dot.
    if (new Date(p.scheduled_at).getTime() <= nowMs) continue
    set.add(calendarDateInTz(p.scheduled_at, timeZone))
  }
  return set
}

/**
 * Query options for a school's whole upcoming feed (`GET /schools/{id}/practices`,
 * up to SCHOOL_FEED_MAX_PAGES pages) -- the stacked school calendar slices
 * each week out of it.
 */
export const schoolCalendarFeedQuery = defineQueryOptions((schoolId: string) => ({
  key: keys.practices.schoolUpcoming(schoolId),
  query: async ({ signal }: { signal: AbortSignal }): Promise<PracticeResponse[]> => {
    const first = await getSchoolPractices(schoolId, SCHOOL_FEED_PAGE, 0)
    const items = [...first.items]
    const pages = Math.ceil(first.total / SCHOOL_FEED_PAGE)
    for (let p = 1; p < Math.min(pages, SCHOOL_FEED_MAX_PAGES); p++) {
      const res = await getSchoolPractices(schoolId, SCHOOL_FEED_PAGE, p * SCHOOL_FEED_PAGE)
      if (!res.items.length) break
      items.push(...res.items)
    }
    if (!signal.aborted) seedPractices(items)
    return items
  },
  // As the school page's feed (./schools.ts): booking marks change through
  // this app's own mutations, which invalidate it.
  refetchOnWindowFocus: false,
}))

/** The scope part of a calendar key: entries of another scope never stand in for this one. */
function scopeOf(key: readonly unknown[] | undefined): string {
  const params = key?.[2] as { calendar?: CalendarFeedParams; schoolId?: string } | undefined
  if (params?.schoolId) return `school:${params.schoolId}`
  const feed = params?.calendar
  return `feed:${feed?.master ?? ''}:${feed?.schoolFilter ?? ''}`
}

/** Keep the previous week on screen while the next loads -- within the same scope only. */
function samePlaceholder(
  previous: PracticeResponse[] | undefined,
  previousEntry: UseQueryEntry | undefined,
  next: readonly unknown[],
): PracticeResponse[] | undefined {
  if (!previousEntry || scopeOf(previousEntry.key) !== scopeOf(next)) return undefined
  return previous
}

/**
 * The calendar screen's week: the practices of the store's week, the day
 * markers and the selected day's list, and the loading / error state.
 *
 * @remarks
 * Call in the screen's setup. `error` is the raw error of the last request
 * (ADR: the screen words it). After a failed QUIET refresh (a ribbon scroll)
 * the week already on screen stays; after any other failure the list is
 * empty and the error shows.
 */
export function useCalendarWeek() {
  const store = useCalendarStore()
  const viewerTz = useViewerTimezone()
  const auth = useAuthStore()

  /** The list, the dots and the school snap read this (notTaken). */
  const listed = (feed: PracticeResponse[]): PracticeResponse[] => notTaken(feed, auth.user?.id)

  const query = useQuery<PracticeResponse[]>(() => {
    const { school, ...feed } = store.weekParams
    const options = school ? schoolCalendarFeedQuery(school) : calendarWeekQuery(feed)
    return {
      ...options,
      placeholderData: (previous, previousEntry) =>
        samePlaceholder(previous, previousEntry, options.key),
    }
  })

  // School scope: open on the nearest practice, once the feed is known.
  watch(
    () => [store.schoolScope, query.data.value] as const,
    ([school, feed]) => {
      if (school && feed && !query.isPlaceholderData.value) {
        store.snapToSchoolFeed(listed(feed), viewerTz.value ?? 'UTC')
      }
    },
    { immediate: true },
  )

  /**
   * The last week shown, with the scope it belongs to -- what a failed quiet
   * refresh keeps on screen. A kept-alive tab follows the store while a
   * stacked calendar is open, so the last week it saw may be a master's or a
   * school's: never shown under another scope.
   */
  const lastShown = shallowRef<{ scope: string; week: PracticeResponse[] }>({ scope: '', week: [] })
  /** The scope of the key on screen (see scopeOf). */
  const currentScope = (): string => {
    const { school, ...feed } = store.weekParams
    return scopeOf(
      school ? keys.practices.schoolUpcoming(school) : keys.practices.calendarWeek(feed),
    )
  }
  const loaded = computed<PracticeResponse[] | undefined>(() => {
    if (query.data.value === undefined) return undefined
    const data = listed(query.data.value)
    if (!store.weekParams.school) return data
    // School scope: this window's slice of the whole upcoming feed.
    const fromMs = new Date(store.weekParams.from).getTime()
    const toMs = new Date(store.weekParams.to).getTime()
    return data.filter((p) => {
      const at = new Date(p.scheduled_at).getTime()
      return at >= fromMs && at <= toMs
    })
  })
  watch(
    loaded,
    (week) => {
      if (week !== undefined) lastShown.value = { scope: currentScope(), week }
    },
    // A week already in the cache at mount (warmed, persisted) counts too.
    { immediate: true },
  )

  const weekPractices = computed<PracticeResponse[]>(() => {
    if (loaded.value !== undefined) return loaded.value
    const kept = lastShown.value
    return store.quietWindow && query.error.value != null && kept.scope === currentScope()
      ? kept.week
      : []
  })

  const fetching = computed(() => query.asyncStatus.value === 'loading')
  /**
   * Nothing of THIS week loaded and its request runs -- the skeleton's
   * condition, also during a retry after an error. While the previous week
   * stands in (placeholder -- `useQuery` reports it as `success`), only a
   * real reload counts as loading, not a ribbon scroll's quiet marker refresh.
   */
  const loading = computed(() => {
    if (!fetching.value) return false
    if (query.isPlaceholderData.value) return !store.quietWindow
    return query.data.value === undefined
  })
  /** The last request failed and no other runs: the screen may show the error. */
  const failed = computed(() => query.error.value != null && !fetching.value)

  /**
   * Day keys (viewer timezone) with at least one practice not yet started.
   *
   * @param nowMs - The caller's reactive clock (epoch ms); reading it inside a
   *   `computed` keeps the markers live as practices start.
   */
  function daysWithPractices(nowMs: number): Set<string> {
    return upcomingDayKeys(weekPractices.value, nowMs, viewerTz.value ?? 'UTC')
  }

  /**
   * The selected day's practices not yet started, sorted ascending (the day
   * bucketed in the viewer's profile timezone, F5).
   *
   * @param nowMs - The caller's reactive clock (epoch ms), as in daysWithPractices.
   */
  function selectedDayPractices(nowMs: number): PracticeResponse[] {
    const tz = viewerTz.value ?? 'UTC'
    return (
      weekPractices.value
        .filter((p) => calendarDateInTz(p.scheduled_at, tz) === store.selectedDate)
        // Hide already-started practices (can't be booked anymore). Comparison is
        // in epoch ms (tz-independent); for future days every practice passes.
        .filter((p) => new Date(p.scheduled_at).getTime() > nowMs)
        .sort((a, b) => new Date(a.scheduled_at).getTime() - new Date(b.scheduled_at).getTime())
    )
  }

  return {
    weekPractices,
    /** The answer as it came: in the school scope, the school's whole upcoming feed. */
    feed: query.data,
    loading,
    fetching,
    failed,
    error: query.error,
    daysWithPractices,
    selectedDayPractices,
    /** Refetch now (the error state's retry), keeping what is shown. */
    refetch: () => query.refetch(),
    /** Refresh if stale (a return to the kept-alive tab). */
    refresh: () => query.refresh(),
  }
}

/**
 * The dots of the month sheet (FE-402): the days of `month` ('YYYY-MM', null
 * while the sheet is closed) that hold a practice, under the calendar's facets
 * and scope.
 *
 * @remarks
 * Call in the screen's setup, with the screen's useCalendarWeek. A school's
 * calendar has its whole feed in that query, and the marks read it from there:
 * a second useQuery on the same key must not be added. Colada counts observers
 * per component, so the one that moved to another key would take the screen
 * off the entry (no refetch on a reset, then garbage collection), and a
 * disabled one would hand the entry its own `enabled: false`.
 */
export function useCalendarMonthMarks(
  month: Readonly<Ref<string | null>>,
  week: Pick<ReturnType<typeof useCalendarWeek>, 'feed' | 'fetching' | 'error' | 'refetch'>,
) {
  const store = useCalendarStore()
  const viewerTz = useViewerTimezone()
  const auth = useAuthStore()

  const query = useQuery<PracticeResponse[]>(() => {
    const { school, ...feed } = store.weekParams
    const shown = month.value ?? localDateKey(new Date()).slice(0, 7)
    return {
      ...calendarMonthQuery({ ...feed, ...monthRange(shown) }),
      enabled: !school && month.value !== null,
    }
  })

  const inSchool = computed(() => !!store.weekParams.school)
  const data = computed(() => (inSchool.value ? week.feed.value : query.data.value))
  const error = computed(() => (inSchool.value ? week.error.value : query.error.value))
  const fetching = computed(() =>
    inSchool.value ? week.fetching.value : query.asyncStatus.value === 'loading',
  )
  const loading = computed(() => data.value === undefined && fetching.value)
  /** Nothing to mark and the request failed: the sheet says so and offers a retry. */
  const failed = computed(() => data.value === undefined && error.value != null && !loading.value)

  /**
   * Day keys with a practice not yet started.
   *
   * @param nowMs - The caller's reactive clock (epoch ms).
   */
  function markedDays(nowMs: number): Set<string> {
    const practices = notTaken(data.value ?? [], auth.user?.id)
    return upcomingDayKeys(practices, nowMs, viewerTz.value ?? 'UTC')
  }

  return {
    loading,
    failed,
    error,
    markedDays,
    refetch: () => (inSchool.value ? week.refetch() : query.refetch()),
  }
}
