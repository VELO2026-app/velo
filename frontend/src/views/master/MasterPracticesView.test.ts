// =============================================================================
// VELO Frontend -- MasterPracticesView Screen Tests
// =============================================================================
//
// The master's own practice list -- the screen they navigate their whole
// inventory from. Nothing here is irreversible, but everything here is a
// FILTER, a SORT or a ROUTE, and all three fail silently:
//
//   1. The two tabs are not a view toggle, they are a STATUS PARTITION.
//      Upcoming = draft|scheduled|live, Past = completed ONLY, and `cancelled`
//      / `deleted` are in NEITHER (.vue:204-217, operator 2026-06-25). A
//      practice that falls through the partition is simply invisible to its own
//      owner -- no error, no empty state, just a row that is not there. Both
//      tabs are asserted for what they include AND what they must exclude.
//   2. The order is now whatever the SERVER returns (T22-3/T22-5, PROMPT
//      №561) -- the view's old client-side localSortKey re-sort is gone by
//      owner decision. The "renders the SERVER order verbatim" test below is
//      built so the absolute-instant order and the old local-wall-clock order
//      DISAGREE -- it is the one assertion that can catch a re-sort creeping
//      back in.
//   3. goDetail pushes an id (.vue:291-293). A wrong id opens somebody else's
//      practice; assertions are on the ROUTE OBJECT, not that push fired.
//
// PATTERN A (data-holder-backed), with one local view-state ref.
//   - DATA: the master's practice lists (Colada, useMyPractices) and
//     diaryStore.insightsCache. Both are REAL, seamed at the two API modules
//     they import (@/api/masters, @/api/diary) -- one mock pair covers both.
//     They are NOT mocked, deliberately: `insightsCache` is grabbed BY REFERENCE at
//     setup (.vue:194) and the rating badges derive off that reactive Map, so a
//     hand-rolled fake Map risks being quietly non-reactive and the badge tests
//     would then prove the fixture instead of the screen.
//   - LOCAL: activeTab (.vue:199) is the screen's own ref, and it is driven
//     ONLY by clicking the real tab button -- never assigned. Setting it
//     directly would skip the watch (.vue:300-306) that is half its behaviour.
// One pinia instance goes to setActivePinia AND app.use (SC-03).
//
// TIME IS PINNED to 2026-07-20T12:00:00Z. whenLabel -> formatDateShort compares
// each practice against `new Date()` for the relative labels
// (i18n:common.today / i18n:common.tomorrow; utils/format.ts:65-85), so
// unpinned the card sub-line is a different string every day and the
// tomorrow assertion would be green only on 2026-07-21 (SC-04). Every fixture
// date is a LITERAL chosen against that frozen instant, never `Date.now() + n`,
// and every fixture carries an explicit `timezone`.
//
// TRAP -- v-if, NOT v-show, so SC-14 does not bite the PANES: only one tab's
// list is ever in the DOM (.vue:72,120) and `.mp-card` cannot span both tabs.
// (Grepped: zero `v-show` in this SFC. AnalyticsView, the sibling tab screen,
// is the opposite and must be read the other way -- do not copy across.)
// The CHROME is a different story: the tab STRIP is always mounted, so both
// labels "upcoming" (i18n:masterScreens.masterPractices.tab.upcoming) and
// "past" (i18n:masterScreens.masterPractices.tab.past) are in host.textContent
// before you touch anything. Asserting the past-tab label via toContain is
// therefore an assertion
// that cannot fail -- SC-14's shape without SC-14's cause. Which tab is live is
// read off aria-selected and off the rendered list, never off host text.
//
// ONE OVERLAY: the month sheet (MonthSheet in a VBottomSheet, FE-402)
// teleports to document.body, so its queries go there and afterEach reaps it.
// VHeader DOES hold a `Teleport defer to=".mobile-layout__island"`, but it is
// `:disabled="!floating"` and floating is `inject(KEY, false)`
// (useFloatingHeader.ts:34-36) -- no MobileLayout ancestor here, so it renders
// inline and the «+» button is reachable in `host`.
//
// NO MONEY is formatted -- formatMoney is not imported (.vue:185), so the ru
// NBSP trap (velo-idiom §11) cannot bite through a price. tidy() still
// normalises U+00A0/U+202F/U+2009 anyway, because Intl.DateTimeFormat emits
// NBSP around times on some ICU builds and the guard is free.
//
// The router is mocked flat: `replace` does NOT write back into `routeQuery`,
// so the tab->URL mirror is asserted on the single transition it makes, not
// round-tripped. Stated because a reader will otherwise expect route.query to
// move.
//
// No order dependence: every test mounts its own app, beforeEach rebuilds pinia
// and all fixtures. Declaration order is execution order (no shuffle).
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { masterWebFrame } from '@/utils/masterWeb'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import { setActivePinia, createPinia, type Pinia } from 'pinia'
import MasterPracticesView from '@/views/master/MasterPracticesView.vue'
import { PiniaColada, useQueryCache } from '@pinia/colada'
import { coladaOptions } from '@/composables/queries/setup'
import { myPracticesChanged } from '@/composables/queries/master'
import * as mastersApi from '@/api/masters'
import * as diaryApi from '@/api/diary'
import { ApiResponseError } from '@/api/client'
import type { PracticeResponse, PracticeInsightsResponse, ScoreZoneCounts } from '@/api/types'

// The two seams under the REAL data holders: the practice lists (Colada,
// composables/queries/master.ts) read @/api/masters, useDiaryStore reads
// @/api/diary. ApiResponseError is
// left REAL (it lives in @/api/client, unmocked) so the error rung asserts
// against the real class.
vi.mock('@/api/masters')
vi.mock('@/api/diary')

const push = vi.fn()
const replace = vi.fn()
// The screen reads route.query.tab at SETUP (.vue:199) to pick the initial tab,
// and again inside the watch (.vue:302). Mutable module-scope object behind a
// getter (velo-idiom §5) so a test can seed the URL BEFORE mount -- seeding
// after is too late, the ref initialiser has already run.
let routeQuery: Record<string, string> = {}
vi.mock('vue-router', () => ({
  useRouter: () => ({ push, replace, back: vi.fn() }),
  useRoute: () => ({
    get query() {
      return routeQuery
    },
  }),
}))

// The load-more failure path toasts rather than blanking the list (.vue:301-306),
// so the toast IS the master-facing half of that behaviour and has to be asserted.
const toastError = vi.fn()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: toastError, success: vi.fn(), info: vi.fn() }),
}))

// -----------------------------------------------------------------------------
// The frozen instant
// -----------------------------------------------------------------------------

const NOW = new Date('2026-07-20T12:00:00Z')

// -----------------------------------------------------------------------------
// Fixtures. Every date is a literal picked against NOW:
//   2026-07-20 = today (i18n:common.today), 2026-07-21 = tomorrow
//   (i18n:common.tomorrow), anything else = the compact "day month" date.
// -----------------------------------------------------------------------------

function practice(id: string, overrides: Partial<PracticeResponse> = {}): PracticeResponse {
  return {
    id,
    master_id: 'm1',
    master_name: 'Мастер',
    practice_type: 'live',
    status: 'scheduled',
    title: `Практика ${id}`,
    description: null,
    scheduled_at: '2026-07-21T09:00:00Z',
    duration_minutes: 60,
    timezone: 'UTC',
    max_participants: 20,
    current_participants: 5,
    parent_practice_id: null,
    is_free: true,
    price_cents: 0,
    currency: 'EUR',
    created_at: '2026-07-01T00:00:00Z',
    updated_at: null,
    ...overrides,
  }
}

// -- Upcoming: one of EACH status the tab claims (draft | scheduled | live).
//    A tab that quietly dropped drafts would still look healthy without all
//    three (.vue:206).
const U_LIVE = practice('u-live', {
  title: 'Сегодняшняя',
  status: 'live',
  scheduled_at: '2026-07-20T15:00:00Z',
})
const U_SCHED = practice('u-sched', {
  title: 'Завтрашняя',
  status: 'scheduled',
  scheduled_at: '2026-07-21T09:00:00Z',
})
const U_DRAFT = practice('u-draft', {
  title: 'Черновик',
  status: 'draft',
  scheduled_at: '2026-07-25T10:00:00Z',
})

// A4 V5 (PROMPT №571): status is still 'live' (the backend has not yet run its
// autofinalize transition to 'completed') but scheduled_at + duration_minutes
// is already BEHIND NOW -- started 11:00Z, 60 min, ends 12:00Z, frozen instant
// is 12:00:00Z exactly. practiceHasEnded is `nowMs >= end`, so this is the
// boundary case: ended AT this instant, not merely approaching it.
const U_JUST_ENDED = practice('u-just-ended', {
  title: 'Только что закончилась',
  status: 'live',
  scheduled_at: '2026-07-20T11:00:00Z',
  duration_minutes: 60,
})

// -- Past: completed only.
const P_RECENT = practice('p-recent', {
  title: 'Недавняя',
  status: 'completed',
  scheduled_at: '2026-07-18T12:00:00Z',
  current_participants: 5,
})
const P_OLD = practice('p-old', {
  title: 'Давняя',
  status: 'completed',
  scheduled_at: '2026-07-10T08:00:00Z',
  current_participants: 2,
})

// -- The two statuses that must reach NEITHER tab. Both are dated INSIDE the
//    upcoming window on purpose: if the filter leaked, they would sort straight
//    into the middle of the visible list rather than off the end where a lazy
//    assertion might miss them.
const X_CANCELLED = practice('x-cancelled', {
  title: 'Отменённая',
  status: 'cancelled',
  scheduled_at: '2026-07-22T10:00:00Z',
})
const X_DELETED = practice('x-deleted', {
  title: 'Удалённая',
  status: 'deleted',
  scheduled_at: '2026-07-19T10:00:00Z',
})

// Deliberately shuffled: the screen must sort both tabs itself (.vue:207,216).
const ALL = [U_DRAFT, P_RECENT, X_CANCELLED, U_LIVE, P_OLD, X_DELETED, U_SCHED]

function insights(
  practiceId: string,
  participants: number,
  feedbacks: ScoreZoneCounts,
): PracticeInsightsResponse {
  return {
    practice_id: practiceId,
    participants,
    checkins: { bad: 0, low: 0, neutral: 0, good: 0, fire: 0 },
    feedbacks,
    comments_count: 0,
  }
}

// Five zones since BE-77 (was fire/good/confused 3/1/1 and 1/2/1). Badges read
// best zone first (fire, good, neutral, low, bad):
// p-recent: 3/1/0/0/1 of 5 -> 60/20/0/0/20.  p-old: 1/1/1/1/0 of 4 -> 25/25/25/25/0.
// Different on every zone, so a card rendering the WRONG practice's insights
// cannot pass.
const INSIGHTS: Record<string, PracticeInsightsResponse> = {
  'p-recent': insights('p-recent', 5, { bad: 1, low: 0, neutral: 0, good: 1, fire: 3 }),
  'p-old': insights('p-old', 4, { bad: 0, low: 1, neutral: 1, good: 1, fire: 1 }),
}

function page(items: PracticeResponse[], total = items.length, offset = 0) {
  return { items, total, limit: 20, offset }
}

// T22-3/T22-5 (PROMPT №561): the server now owns the filter AND the ordering
// per bucket -- the view no longer re-filters/re-sorts client-side, so the
// fake server must actually behave like one. Mirrors
// listing_service.py's bucket semantics: "upcoming" = draft/scheduled/live,
// nearest first; "past" = completed only, most-recent first. Cancelled/
// deleted match neither filter, same as the real backend.
function mockBucketedPractices(items: PracticeResponse[]): void {
  vi.mocked(mastersApi.getMyPractices).mockImplementation(
    async (bucket: 'upcoming' | 'past', limit = 20, offset = 0) => {
      const filtered = items
        .filter((p) =>
          bucket === 'upcoming'
            ? p.status === 'draft' || p.status === 'scheduled' || p.status === 'live'
            : p.status === 'completed',
        )
        .sort((a, b) => {
          const diff = new Date(a.scheduled_at).getTime() - new Date(b.scheduled_at).getTime()
          return bucket === 'upcoming' ? diff : -diff
        })
      return page(filtered.slice(offset, offset + limit), filtered.length, offset)
    },
  )
}

// -----------------------------------------------------------------------------
// Mount
// -----------------------------------------------------------------------------

let app: App | null = null
let host: HTMLElement | null = null
let pinia: Pinia

function mount(): HTMLElement {
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp(MasterPracticesView).use(createTestI18n())
  app.use(pinia).use(PiniaColada, coladaOptions)
  app.mount(host)
  return host
}

// COUNTED, not copied (velo-idiom §3, SC-08). The deepest chain onMounted
// (.vue:308-311) kicks off is the PAST tab's practices -> insights one:
//   (1) await getMyPractices inside the Colada infinite query
//   (2)-(4) the entry's state lands the page -> the pastPractices
//   watch calls loadTabData
//   (5) await getPracticeInsights inside the insights reader's load()
//   (6) load()'s own continuation -> (7) the Promise.all over them
//   (8) loadTabInsights resolves -> (9) loadTabData's await resumes
//   (10) onMounted resumes -> (11) re-render.
// Eleven counted, plus the Colada cache's own hops (a load-more's rejection
// reaches the screen several microtasks later); twenty used. Over-counting is free and this chain grows the
// moment anything else joins that onMounted. The UPCOMING tab is shallower
// (loadTabInsights short-circuits to Promise.resolve([]), .vue:276) -- one
// number for both, sized to the deeper one.
async function flush(): Promise<void> {
  for (let i = 0; i < 20; i++) await nextTick()
}

// Intl emits U+00A0 / U+202F / U+2009 around times depending on the Node/ICU
// build, so all three are flattened rather than pinning one and breaking on a
// runtime upgrade. Written as ESCAPES, never as literal characters: a literal
// NBSP is invisible in a diff and the next editor "tidies" it into a plain
// space without ever seeing what they broke. The second replace collapses the
// template's own newlines/indentation, plus the whitespace text nodes inside
// the inline <svg> icons.
function tidy(s: string | null | undefined): string {
  return (s ?? '')
    .replace(/[\u00A0\u202F\u2009]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

// -----------------------------------------------------------------------------
// Queries
// -----------------------------------------------------------------------------

function text(): string {
  return tidy(host?.textContent)
}
function cards(): HTMLElement[] {
  return Array.from(host?.querySelectorAll<HTMLElement>('.mp-card') ?? [])
}
function cardTitles(): string[] {
  return cards().map((c) => tidy(c.querySelector('.mp-card__title')?.textContent))
}
function cardById(title: string): HTMLElement | undefined {
  return cards().find((c) => tidy(c.querySelector('.mp-card__title')?.textContent) === title)
}
/** The card titled so; a missing card fails the test here, by its title. */
function cardTitled(title: string): HTMLElement {
  const found = cardById(title)
  if (!found) throw new Error(`no card titled «${title}»`)
  return found
}
function subOf(card: HTMLElement): string {
  return tidy(card.querySelector('.mp-card__sub')?.textContent)
}
/** Every `.mp-stat` chip in the card's meta rows, in document order. */
function statsOf(card: HTMLElement): string[] {
  return Array.from(card.querySelectorAll<HTMLElement>('.mp-stat')).map((s) => tidy(s.textContent))
}
function badgesOf(card: HTMLElement): string[] {
  return Array.from(card.querySelectorAll('.v-rating-badges__badge')).map((b) =>
    tidy(b.textContent),
  )
}

/**
 * A tab button. Which tab is ACTIVE is read from aria-selected
 * (VSegmentTrack.vue:38) or from the rendered list -- never from host text: the
 * strip is always mounted, so both labels are in host.textContent from the
 * first paint and a text assertion on them cannot fail.
 */
function tab(label: string): HTMLButtonElement | undefined {
  return Array.from(host?.querySelectorAll<HTMLButtonElement>('.v-segment-track__btn') ?? []).find(
    (b) => tidy(b.textContent) === label,
  )
}
function activeTabLabel(): string | undefined {
  return Array.from(host?.querySelectorAll<HTMLButtonElement>('.v-segment-track__btn') ?? [])
    .filter((b) => b.getAttribute('aria-selected') === 'true')
    .map((b) => tidy(b.textContent))[0]
}

function buttonWith(label: string): HTMLButtonElement | undefined {
  return Array.from(host?.querySelectorAll<HTMLButtonElement>('button') ?? []).find(
    (b) => tidy(b.textContent) === label,
  )
}
function addButton(): HTMLButtonElement | null | undefined {
  return host?.querySelector<HTMLButtonElement>('.master-practices__add-btn')
}
function loader(): HTMLElement | null | undefined {
  return host?.querySelector('.master-practices__loader')
}

// The day strip (FE-302). It renders a ribbon of day pills; before any drag the
// ribbon starts at today, so pill N is N days from today (20 July = pill 0).
function pills(): HTMLButtonElement[] {
  return Array.from(host?.querySelectorAll<HTMLButtonElement>('.week-strip__day') ?? [])
}
/** Tap the pill `offset` days from today. A missing pill fails the test, not silently. */
async function pickDay(offset: number): Promise<void> {
  const pill = pills()[offset]
  if (!pill) throw new Error(`no day pill ${offset} days from today`)
  pill.click()
  await flush()
}
function activePill(): number {
  return pills().findIndex((p) => p.classList.contains('week-strip__day--active'))
}
/** The pills (days from today) that carry a dot: a practice sits on that day. */
function dottedPills(): number[] {
  return pills()
    .map((p, i) => (p.querySelector('.week-strip__dot--visible') ? i : -1))
    .filter((i) => i >= 0)
}

// -----------------------------------------------------------------------------

beforeEach(() => {
  // Fake timers, not a bare setSystemTime (A4 V5, mirrors
  // MasterDashboardView.test.ts): the screen now installs a 60s setInterval
  // (.vue) that the clock test below drives directly. Nothing in the mount
  // chain awaits a timer (the API is mocked and the Colada lists hold none),
  // and microtasks are not faked, so flush() is unaffected.
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  pinia = createPinia()
  setActivePinia(pinia)
  routeQuery = {}

  vi.mocked(mastersApi.getMyPractices).mockReset()
  mockBucketedPractices(ALL)

  // The real insights reader writes whatever this resolves into the Colada
  // cache; a practice with no fixture REJECTS, which is the honest shape of an
  // insights fetch that failed (load() swallows it, leaving the id absent from
  // the cache).
  vi.mocked(diaryApi.getPracticeInsights)
    .mockReset()
    .mockImplementation(async (id: string) => {
      const found = INSIGHTS[id]
      if (!found) throw new ApiResponseError(404, 'Нет данных', 'insights_not_found')
      return found
    })

  push.mockReset()
  replace.mockReset()
})

afterEach(() => {
  app?.unmount()
  host?.remove()
  app = null
  host = null
  document.body.querySelectorAll('.v-sheet__overlay').forEach((el) => el.remove())
  vi.useRealTimers()
  vi.clearAllMocks()
})

/** Mount already switched to the past tab
 *  (i18n:masterScreens.masterPractices.tab.past), the way a user gets there. */
async function mountOnPast(): Promise<void> {
  mount()
  await flush()
  tab('Прошедшие')?.click()
  await flush()
}

describe('MasterPracticesView', () => {
  // ===========================================================================
  describe('the ladder', () => {
    it('loading: shows the loader and no cards, with the tab strip still usable', async () => {
      vi.mocked(mastersApi.getMyPractices).mockReturnValue(new Promise(() => {}))
      mount()
      await flush()

      expect(loader()).not.toBeNull()
      expect(cards()).toHaveLength(0)
      // The chrome is outside the ladder (.vue:44-46) -- a master must be able
      // to switch tabs while the first page is still in flight.
      expect(tab('Предстоящие')).toBeDefined()
      expect(text()).not.toContain('Нет предстоящих практик')
    })

    it('error: an unmapped backend code reads as the connection hint, not the raw detail', async () => {
      // FE-166 (ADR error convention): the screen turns the raw error into
      // text with extractApiError -- a mapped code gets its catalog phrase,
      // anything else the fallback. The backend's raw detail no longer
      // reaches the description.
      vi.mocked(mastersApi.getMyPractices).mockRejectedValue(
        new ApiResponseError(503, 'Хранилище практик недоступно', 'db_down'),
      )
      mount()
      await flush()

      expect(text()).toContain('Не удалось загрузить практики')
      expect(text()).toContain('Проверьте соединение и попробуйте ещё раз')
      expect(text()).not.toContain('Хранилище практик недоступно')
      expect(cards()).toHaveLength(0)
      expect(loader()).toBeNull()
    })

    it('error: a non-API failure no longer leaks its raw JS message (fixed by FE-166)', async () => {
      // Was the tripwire for English engine text in a Russian UI
      // (usePagination took `e.message` off any Error).
      vi.mocked(mastersApi.getMyPractices).mockRejectedValue(new TypeError('Failed to fetch'))
      mount()
      await flush()

      expect(text()).not.toContain('Failed to fetch')
      expect(text()).toContain('Проверьте соединение и попробуйте ещё раз')
    })

    it('error: «Повторить» re-fetches and recovers into the real list', async () => {
      vi.mocked(mastersApi.getMyPractices).mockRejectedValueOnce(new TypeError('boom'))
      mount()
      await flush()
      expect(cards()).toHaveLength(0)

      buttonWith('Повторить')?.click()
      await flush()

      expect(text()).not.toContain('Не удалось загрузить практики')
      expect(cardTitles()).toEqual(['Сегодняшняя'])
    })

    it('empty: a master with no practices is invited to create the first one', async () => {
      vi.mocked(mastersApi.getMyPractices).mockResolvedValue(page([]))
      mount()
      await flush()

      expect(cards()).toHaveLength(0)
      expect(text()).toContain('Нет предстоящих практик')
      expect(text()).toContain('Создайте первую практику')
      expect(buttonWith('Создать')).toBeDefined()
    })

    it('empty: the PAST tab has its own copy, and no «Создать» way out', async () => {
      mockBucketedPractices([U_SCHED])
      await mountOnPast()

      expect(cards()).toHaveLength(0)
      expect(text()).toContain('Нет прошедших практик')
      expect(text()).toContain('Здесь появятся завершённые практики')
      // A past practice cannot be created -- the empty state must not offer to
      // (.vue:151-156 passes no action slot).
      expect(buttonWith('Создать')).toBeUndefined()
    })

    it('empty is PER TAB: a master with only completed practices sees both truths', async () => {
      // The whole partition in one test: upcoming reads empty while past holds
      // the same two rows. An "empty" that spanned both tabs would fail here.
      mockBucketedPractices([P_RECENT, P_OLD])
      mount()
      await flush()
      expect(text()).toContain('Нет предстоящих практик')

      tab('Прошедшие')?.click()
      await flush()

      expect(cardTitles()).toEqual(['Недавняя', 'Давняя'])
      expect(text()).not.toContain('Нет прошедших практик')
    })
  })

  // ===========================================================================
  describe('the tabs', () => {
    it('opens on «Предстоящие» when the URL says nothing', async () => {
      mount()
      await flush()

      expect(activeTabLabel()).toBe('Предстоящие')
      expect(cardTitles()).toEqual(['Сегодняшняя'])
    })

    it('opens straight on «Прошедшие» when the URL carries ?tab=past', async () => {
      // .vue:199 -- read at SETUP, so the query must be seeded before mount.
      // This is what makes router.back() from a detail restore the tab the
      // master left from instead of dumping them on the upcoming tab.
      routeQuery = { tab: 'past' }
      mount()
      await flush()

      expect(activeTabLabel()).toBe('Прошедшие')
      expect(cardTitles()).toEqual(['Недавняя', 'Давняя'])
    })

    it('does not re-mirror a tab the URL already agrees with', async () => {
      // The watch is guarded on `route.query.tab !== tab` (.vue:302); the ref
      // never changes on this mount, so nothing should be replaced.
      routeQuery = { tab: 'past' }
      mount()
      await flush()

      // Pinned that the mount really did land on past first -- otherwise
      // `replace` not firing proves nothing but a dead component.
      expect(activeTabLabel()).toBe('Прошедшие')
      expect(replace).not.toHaveBeenCalled()
    })

    it('treats any other ?tab value as «Предстоящие», not as an error', async () => {
      // `=== 'past' ? 'past' : 'upcoming'` (.vue:199) -- a hand-edited URL must
      // land somewhere sane rather than on a blank third tab.
      routeQuery = { tab: 'nonsense' }
      mount()
      await flush()

      expect(activeTabLabel()).toBe('Предстоящие')
      expect(cardTitles()).toEqual(['Сегодняшняя'])
    })

    it('switching swaps the LIST, not just the highlight', async () => {
      mount()
      await flush()

      tab('Прошедшие')?.click()
      await flush()

      expect(activeTabLabel()).toBe('Прошедшие')
      expect(cardTitles()).toEqual(['Недавняя', 'Давняя'])
      expect(cardTitles()).not.toContain('Сегодняшняя')
    })

    it('switching back returns the upcoming list', async () => {
      await mountOnPast()

      tab('Предстоящие')?.click()
      await flush()

      expect(cardTitles()).toEqual(['Сегодняшняя'])
    })

    it('mirrors the tab into the URL, PRESERVING the rest of the query', async () => {
      // A call-shape assertion, and the only kind possible: the URL is the
      // behaviour and nothing rendered can distinguish it. `{ ...route.query }`
      // (.vue:303) is the load-bearing half -- drop the spread and this
      // replace() silently eats every other param on the route.
      routeQuery = { from: 'dashboard' }
      mount()
      await flush()

      tab('Прошедшие')?.click()
      await flush()

      expect(replace).toHaveBeenCalledWith({ query: { from: 'dashboard', tab: 'past' } })
    })

    it('fetches each bucket ONCE on first activation, not again on repeat switches within the staleness window (T22-3/T22-5, PROMPT №561)', async () => {
      // Was "does NOT re-fetch ... one dataset partitioned client-side": that
      // premise is gone by design -- the two tabs are now two independent
      // server queries (useMyPractices, enabled per tab), each fetched lazily
      // ON ACTIVATION. What must still hold is the guard: a bucket already
      // loaded is not re-fetched within the staleness window, which is what protects the master's
      // show-more (i18n:common.showMore) progress from being reset by a
      // stray tab tap.
      mount()
      await flush()
      expect(mastersApi.getMyPractices).toHaveBeenCalledTimes(1) // upcoming, first activation

      tab('Прошедшие')?.click()
      await flush()
      expect(mastersApi.getMyPractices).toHaveBeenCalledTimes(2) // past, first activation
      expect(cards()).toHaveLength(2)

      tab('Предстоящие')?.click()
      await flush()
      expect(mastersApi.getMyPractices).toHaveBeenCalledTimes(2) // upcoming already loaded -- no re-fetch

      tab('Прошедшие')?.click()
      await flush()
      expect(mastersApi.getMyPractices).toHaveBeenCalledTimes(2) // past already loaded -- no re-fetch
      expect(cards()).toHaveLength(2)
    })
  })

  // ===========================================================================
  describe('what each tab filters', () => {
    it('A4 V5: a status=live practice whose time has already ended does not show as upcoming', async () => {
      // The backend has not YET run autofinalize (status is still 'live'
      // server-side) -- the frontend must not wait for that round-trip to
      // stop calling it upcoming. U_JUST_ENDED ends AT the frozen
      // instant exactly (practiceHasEnded's own boundary: nowMs >= end).
      mockBucketedPractices([U_LIVE, U_SCHED, U_DRAFT, U_JUST_ENDED])
      mount()
      await flush()

      // One day at a time (FE-302): today holds the live one and the ended one.
      expect(cardTitles()).toEqual(['Сегодняшняя'])
      expect(cardTitles()).not.toContain('Только что закончилась')
      // All three statuses the tab claims are reachable on their own days.
      await pickDay(1)
      expect(cardTitles()).toEqual(['Завтрашняя'])
      await pickDay(5)
      expect(cardTitles()).toEqual(['Черновик'])
    })

    it('A4 V5: a DRAFT past its scheduled_at is NOT swept by the time filter -- only scheduled/live are', async () => {
      // The clock filter is deliberately narrower than Dashboard's: a draft's
      // scheduled_at going stale is not something the backend's autofinalize
      // worker ever resolves (drafts are never live), so it must stay visible
      // until the master publishes or deletes it.
      const staleDraft = practice('u-stale-draft', {
        title: 'Старый черновик',
        status: 'draft',
        scheduled_at: '2026-07-01T09:00:00Z', // 19 days before NOW
      })
      mockBucketedPractices([staleDraft])
      mount()
      await flush()

      expect(cardTitles()).toEqual(['Старый черновик'])
    })

    it('FE-192: a draft card carries the «Черновик» mark, a published one does not', async () => {
      const staleDraft = practice('u-stale-draft', {
        title: 'Старый черновик',
        status: 'draft',
        scheduled_at: '2026-07-01T09:00:00Z',
      })
      const published = practice('u-published', {
        title: 'Опубликованная',
        status: 'scheduled',
        scheduled_at: '2026-07-20T15:00:00Z',
      })
      mockBucketedPractices([staleDraft, published])
      mount()
      await flush()

      const mark = (title: string) =>
        tidy(cardTitled(title).querySelector('.v-badge')?.textContent ?? '')
      expect(mark('Старый черновик')).toBe('Черновик')
      expect(mark('Опубликованная')).toBe('')
    })

    it('A4 V5: the 60s clock drops a card the moment its practice ends, without a re-fetch', async () => {
      // The whole point of `now` being a REACTIVE ref on a 60s interval,
      // mirroring MasterDashboardView's nearestPractices clock test: a master
      // who leaves the list open must not keep seeing a practice that ended
      // while they were looking at it -- and this must NOT require a second
      // getMyPractices call (the store's cache is untouched; only the LOCAL
      // filter re-evaluates).
      const aboutToEnd = practice('u-about-to-end', {
        title: 'Скоро закончится',
        status: 'live',
        scheduled_at: '2026-07-20T11:14:00Z',
        duration_minutes: 60, // ends 12:14Z -- one minute after NOW (12:00Z)
      })
      mockBucketedPractices([aboutToEnd])
      mount()
      await flush()
      expect(cardTitles()).toEqual(['Скоро закончится'])
      const fetchCallsBeforeTick = vi.mocked(mastersApi.getMyPractices).mock.calls.length

      vi.setSystemTime(new Date('2026-07-20T12:15:00Z'))
      await vi.advanceTimersByTimeAsync(60_000)
      await flush()

      expect(cardTitles()).toEqual([])
      expect(vi.mocked(mastersApi.getMyPractices).mock.calls.length).toBe(fetchCallsBeforeTick)
    })
  })

  // ===========================================================================
  describe('ordering', () => {
    it('renders the SERVER order verbatim -- no client re-sort (T22-3/T22-5, PROMPT №561)', async () => {
      // Was CR-1 ("orders by LOCAL wall-clock"): the view used to re-derive its
      // own order via localSortKey, comparing each practice's wall-clock in ITS
      // OWN timezone. That client-side re-sort is gone by owner decision --
      // "leaving it in place would hide the next ordering bug from us" -- the
      // server now owns ordering entirely (listing_service.py's bucket
      // ordering). This test proves the negative: two practices whose absolute
      // (UTC) order and local-wall-clock order DISAGREE are rendered in
      // whatever order the fake server returned them, unchanged.
      //   AUCKLAND  11:00Z, tz +12 -> local wall-clock 23:00 on 22 July
      //   LONDON    22:00Z, tz UTC -> local wall-clock 22:00 on 22 July
      // Both sit under ONE day of the strip (22 July, each in its own zone).
      // By local wall-clock, LONDON would sort first (22:00 before 23:00)
      // -- the old CR-1 assertion. The server returns them ascending by the
      // absolute instant instead (AUCKLAND 11:00Z < LONDON 22:00Z), and the
      // view must preserve exactly that order within the day.
      const AUCKLAND = practice('tz-akl', {
        title: 'Окленд',
        scheduled_at: '2026-07-22T11:00:00Z',
        timezone: 'Pacific/Auckland',
      })
      const LONDON = practice('tz-lon', {
        title: 'Лондон',
        scheduled_at: '2026-07-22T22:00:00Z',
        timezone: 'UTC',
      })
      vi.mocked(mastersApi.getMyPractices).mockResolvedValue(page([AUCKLAND, LONDON]))
      routeQuery = { day: '2026-07-22' }
      mount()
      await flush()

      expect(cardTitles()).toEqual(['Окленд', 'Лондон'])
      // Proof the premise holds -- the rendered times really are the ones the
      // local-wall-clock ordering (now retired) would have disagreed on.
      expect(subOf(cardTitled('Окленд'))).toContain('23:00')
      expect(subOf(cardTitled('Лондон'))).toContain('22:00')
    })
  })

  // ===========================================================================
  describe('the upcoming card', () => {
    // The cards are on the strip's days: most fixtures are dated tomorrow, the
    // screen opens on it (?day=, FE-302); the two that are not override it.
    beforeEach(() => {
      routeQuery = { day: '2026-07-21' }
    })

    it('reads «Завтра, 09:00 • 60 мин» -- relative day, own timezone, duration', async () => {
      mount()
      await flush()

      expect(subOf(cardTitled('Завтрашняя'))).toBe('Завтра, 09:00 • 60 мин')
    })

    it('reads «Сегодня» for a practice later today', async () => {
      routeQuery = {}
      mount()
      await flush()

      expect(subOf(cardTitled('Сегодняшняя'))).toBe('Сегодня, 15:00 • 60 мин')
    })

    it('falls back to the compact date beyond tomorrow', async () => {
      // whenLabel (.vue:227-230): only the today/tomorrow labels are relative;
      // everything
      // else goes through formatShortDate's VELO month table.
      routeQuery = { day: '2026-07-25' }
      mount()
      await flush()

      expect(subOf(cardTitled('Черновик'))).toBe('25 июля, 10:00 • 60 мин')
    })

    it("renders each card in its OWN timezone, not the viewer's", async () => {
      const TOKYO = practice('tz-tyo', {
        title: 'Токио',
        scheduled_at: '2026-07-21T00:00:00Z',
        timezone: 'Asia/Tokyo',
      })
      vi.mocked(mastersApi.getMyPractices).mockResolvedValue(page([TOKYO]))
      mount()
      await flush()

      // 00:00Z on the 21st is 09:00 on the 21st in Tokyo (+9) -- and the 21st
      // is tomorrow in Tokyo too, since NOW is 21:00 there on the 20th.
      expect(subOf(cardTitled('Токио'))).toBe('Завтра, 09:00 • 60 мин')
    })

    it('shows participants as «N/M» against the cap', async () => {
      mount()
      await flush()

      expect(statsOf(cardTitled('Завтрашняя'))[0]).toBe('5/20')
    })

    it('drops the denominator entirely when there is no cap', async () => {
      // `max_participants != null` (.vue:233) -- «5/null» or a fabricated cap
      // would both be lies about an uncapped practice.
      const UNCAPPED = practice('u-uncapped', {
        title: 'Без лимита',
        max_participants: null,
        current_participants: 7,
      })
      vi.mocked(mastersApi.getMyPractices).mockResolvedValue(page([UNCAPPED]))
      mount()
      await flush()

      expect(statsOf(cardTitled('Без лимита'))[0]).toBe('7')
    })

    it('shows the check-in count as «N/M» when the owner is entitled to it', async () => {
      const WITH_CHECKINS = practice('u-ci', {
        title: 'С чекинами',
        checkin_count: 3,
        max_participants: 10,
        current_participants: 8,
      })
      vi.mocked(mastersApi.getMyPractices).mockResolvedValue(page([WITH_CHECKINS]))
      mount()
      await flush()

      expect(statsOf(cardTitled('С чекинами'))).toEqual(['8/10', '3/10'])
    })

    it('renders a REAL zero check-in count as «0/10», not as nothing', async () => {
      // practiceCardMeta.ts:32-36 draws the line at null, not at falsy. Nobody
      // has checked in yet IS information; hiding it would read as "no data".
      const ZERO = practice('u-zero', {
        title: 'Ноль чекинов',
        checkin_count: 0,
        max_participants: 10,
        current_participants: 4,
      })
      vi.mocked(mastersApi.getMyPractices).mockResolvedValue(page([ZERO]))
      mount()
      await flush()

      expect(statsOf(cardTitled('Ноль чекинов'))).toEqual(['4/10', '0/10'])
    })

    it('omits the check-in chip when the count is null', async () => {
      // The ALL fixtures carry no checkin_count at all -> undefined -> `== null`
      // -> chip omitted (.vue:95). Participants is then the only chip.
      mount()
      await flush()

      expect(statsOf(cardTitled('Завтрашняя'))).toEqual(['5/20'])
    })

    it('falls back to the participant count as the check-in denominator when uncapped', async () => {
      // `max_participants ?? current_participants` (practiceCardMeta.ts:34).
      const UNCAPPED_CI = practice('u-unci', {
        title: 'Чекины без лимита',
        checkin_count: 2,
        max_participants: null,
        current_participants: 6,
      })
      vi.mocked(mastersApi.getMyPractices).mockResolvedValue(page([UNCAPPED_CI]))
      mount()
      await flush()

      expect(statsOf(cardTitled('Чекины без лимита'))).toEqual(['6', '2/6'])
    })

    it('names the recurrence days for a series that has them', async () => {
      const SERIES = practice('u-series', {
        title: 'Серия',
        practice_type: 'series',
        recurrence_days: [5, 1, 3],
      })
      vi.mocked(mastersApi.getMyPractices).mockResolvedValue(page([SERIES]))
      mount()
      await flush()

      // De-duplicated and re-ordered Mon->Sun by recurrenceDaysLabel, so the
      // shuffled [5,1,3] must come back as the Mon/Wed/Fri abbreviation list
      // (resolved via `recurrenceDaysLabel`).
      expect(statsOf(cardTitled('Серия'))).toEqual(['5/20', 'Пн, Ср, Пт'])
    })

    it('falls back to «Регулярная» for a series with no day list', async () => {
      const SERIES = practice('u-series2', {
        title: 'Серия без дней',
        practice_type: 'series',
        recurrence_days: null,
      })
      vi.mocked(mastersApi.getMyPractices).mockResolvedValue(page([SERIES]))
      mount()
      await flush()

      expect(statsOf(cardTitled('Серия без дней'))).toEqual(['5/20', 'Регулярная'])
    })

    it('shows no recurrence chip on a one-off practice', async () => {
      // `practice_type !== 'series'` (practiceCardMeta.ts:41) -- a single live
      // practice with recurrence_days set must still not claim to repeat.
      const NOISY = practice('u-noisy', {
        title: 'Разовая',
        practice_type: 'live',
        recurrence_days: [1, 2],
      })
      vi.mocked(mastersApi.getMyPractices).mockResolvedValue(page([NOISY]))
      mount()
      await flush()

      expect(statsOf(cardTitled('Разовая'))).toEqual(['5/20'])
    })

    it('counts the remaining sessions of a series on its own second row', async () => {
      const SERIES = practice('u-series3', {
        title: 'Курс',
        practice_type: 'series',
        total_sessions: 8,
        completed_sessions: 3,
      })
      vi.mocked(mastersApi.getMyPractices).mockResolvedValue(page([SERIES]))
      mount()
      await flush()

      const row2 = cardTitled('Курс').querySelector('.mp-card__meta--row2')
      expect(tidy(row2?.textContent)).toBe('Осталось 5 из 8 занятий')
    })

    it('floors the remaining sessions at zero rather than going negative', async () => {
      // `Math.max(0, total - completed)` (practiceCardMeta.ts:49) -- an
      // over-counted series must not render the remaining-sessions line
      // (i18n:practice.remainingSessions) with a negative left count.
      const OVERRUN = practice('u-series4', {
        title: 'Перебор',
        practice_type: 'series',
        total_sessions: 8,
        completed_sessions: 10,
      })
      vi.mocked(mastersApi.getMyPractices).mockResolvedValue(page([OVERRUN]))
      mount()
      await flush()

      expect(tidy(cardTitled('Перебор').querySelector('.mp-card__meta--row2')?.textContent)).toBe(
        'Осталось 0 из 8 занятий',
      )
    })

    it('omits the second row when the session count is unknown', async () => {
      mount()
      await flush()

      expect(cardTitled('Завтрашняя').querySelector('.mp-card__meta--row2')).toBeNull()
    })
  })

  // ===========================================================================
  describe('the past card', () => {
    it("reads «date • N участников», not the upcoming card's N/M", async () => {
      await mountOnPast()

      expect(subOf(cardTitled('Недавняя'))).toBe('18 июля • 5 участников')
    })

    it('agrees the Russian plural across the cases that actually break', async () => {
      // participantsCount (.vue:239-247) is hand-rolled, and its edges are the
      // ones a naive `n === 1` gets wrong (i18n:masterScreens.masterPractices.participantsLine):
      // 11 takes the genitive-plural form (not the singular) while 21 IS the
      // singular; 14 is genitive-plural while 4 is genitive-singular.
      const N = (n: number) =>
        practice(`c${n}`, {
          title: `Счёт ${n}`,
          status: 'completed',
          scheduled_at: '2026-07-18T12:00:00Z',
          current_participants: n,
        })
      vi.mocked(mastersApi.getMyPractices).mockResolvedValue(
        page([N(0), N(1), N(2), N(4), N(5), N(11), N(14), N(21), N(22)]),
      )
      await mountOnPast()

      const said = (n: number) => subOf(cardTitled(`Счёт ${n}`)).split('• ')[1]
      expect(said(0)).toBe('0 участников')
      expect(said(1)).toBe('1 участник')
      expect(said(2)).toBe('2 участника')
      expect(said(4)).toBe('4 участника')
      expect(said(5)).toBe('5 участников')
      expect(said(11)).toBe('11 участников')
      expect(said(14)).toBe('14 участников')
      expect(said(21)).toBe('21 участник')
      expect(said(22)).toBe('22 участника')
    })

    it('renders each card its OWN rating percentages from the insights cache', async () => {
      // See the INSIGHTS fixture: distinct on every zone, so a card reading the
      // wrong practice's insights fails.
      await mountOnPast()

      expect(badgesOf(cardTitled('Недавняя'))).toEqual(['60%', '20%', '0%', '0%', '20%'])
      expect(badgesOf(cardTitled('Давняя'))).toEqual(['25%', '25%', '25%', '25%', '0%'])
    })

    it('shows no badges on a practice whose insights never arrived', async () => {
      // `insightsCache.has(id)` (.vue:259-261). An absent fetch must not render
      // as a 0/0/0 verdict on the master's work.
      vi.mocked(diaryApi.getPracticeInsights).mockImplementation(async (id: string) => {
        const found = INSIGHTS[id]
        if (!found || id === 'p-old') throw new ApiResponseError(404, 'Нет данных', 'nope')
        return found
      })
      await mountOnPast()

      expect(badgesOf(cardTitled('Недавняя'))).toEqual(['60%', '20%', '0%', '0%', '20%'])
      expect(badgesOf(cardTitled('Давняя'))).toEqual([])
    })

    it('shows no badges when insights arrived but nobody left feedback', async () => {
      // `totalFeedbacks(id) > 0` (.vue:260) -- a practice that ran but drew no
      // feedback would otherwise show a confident row of 0% badges.
      vi.mocked(diaryApi.getPracticeInsights).mockImplementation(async (id: string) =>
        insights(id, 5, { bad: 0, low: 0, neutral: 0, good: 0, fire: 0 }),
      )
      await mountOnPast()

      expect(cards()).toHaveLength(2)
      expect(badgesOf(cardTitled('Недавняя'))).toEqual([])
    })

    it('survives a total insights outage -- the cards still render', async () => {
      vi.mocked(diaryApi.getPracticeInsights).mockRejectedValue(new TypeError('boom'))
      await mountOnPast()

      expect(cardTitles()).toEqual(['Недавняя', 'Давняя'])
      expect(text()).not.toContain('Не удалось загрузить практики')
    })
  })

  // ===========================================================================
  describe('insights are fetched for the PAST tab only (E12)', () => {
    it('the upcoming tab skips the insights round-trip entirely', async () => {
      // .vue:275-278 short-circuits on `activeTab !== 'past'`. The only
      // observable: nothing on the upcoming card is insights-derived any more
      // (the check-in badge reads checkin_count off the practice since PROMPT
      // №419), so a leaked fetch would be invisible in the DOM and cost every
      // master an N-request storm on their default tab.
      mount()
      await flush()

      expect(cards()).toHaveLength(1)
      expect(diaryApi.getPracticeInsights).not.toHaveBeenCalled()
    })

    it('switching to past fetches insights for the past practices, and only those', async () => {
      await mountOnPast()

      expect(diaryApi.getPracticeInsights).toHaveBeenCalledWith('p-recent')
      expect(diaryApi.getPracticeInsights).toHaveBeenCalledWith('p-old')
      // Not for the upcoming or the filtered-out ones: loadTabInsights maps
      // pastPractices, not practices (.vue:277).
      expect(diaryApi.getPracticeInsights).not.toHaveBeenCalledWith('u-sched')
      expect(diaryApi.getPracticeInsights).not.toHaveBeenCalledWith('x-cancelled')
      expect(diaryApi.getPracticeInsights).toHaveBeenCalledTimes(2)
    })

    it('mounting straight onto ?tab=past loads them without a click', async () => {
      routeQuery = { tab: 'past' }
      mount()
      await flush()

      expect(badgesOf(cardTitled('Недавняя'))).toEqual(['60%', '20%', '0%', '0%', '20%'])
    })
  })

  // ===========================================================================
  describe('«Показать ещё»', () => {
    // The button belongs to the PAST tab (FE-302): the upcoming tab loads its
    // own pages as the day strip reaches for them (the day strip block below).
    // This stub serves `first` as page 1 of a past list of `total` rows.
    function mockPastPage(first: PracticeResponse[], total: number): void {
      vi.mocked(mastersApi.getMyPractices).mockImplementation(
        async (bucket: 'upcoming' | 'past', _limit = 20, offset = 0) =>
          bucket === 'past' ? page(first, total, offset) : page([]),
      )
    }

    it('is absent when the first page is everything', async () => {
      // hasMore is `offset + items < total` (queries/master.ts); 2 of 2 -> no button.
      await mountOnPast()

      expect(buttonWith('Показать ещё')).toBeUndefined()
    })

    it('is absent on the upcoming tab even while more pages exist', async () => {
      // 1 of 2 loaded: the past tab would offer the button; the upcoming tab
      // fetches the rest by itself and never shows one.
      vi.mocked(mastersApi.getMyPractices).mockImplementation(
        async (bucket: 'upcoming' | 'past', _limit = 20, offset = 0) =>
          bucket === 'upcoming' ? page([U_LIVE], 2, offset) : page([]),
      )
      mount()
      await flush()

      expect(buttonWith('Показать ещё')).toBeUndefined()
    })

    it('does not follow the master from the past tab onto the upcoming one', async () => {
      mockPastPage([P_RECENT], 2)
      await mountOnPast()
      expect(buttonWith('Показать ещё')).toBeDefined()

      tab('Предстоящие')?.click()
      await flush()

      expect(activeTabLabel()).toBe('Предстоящие')
      expect(buttonWith('Показать ещё')).toBeUndefined()
    })

    it('pages from the offset and APPENDS, rather than replacing', async () => {
      mockPastPage([P_RECENT], 2)
      await mountOnPast()
      expect(buttonWith('Показать ещё')).toBeDefined()

      mockPastPage([P_OLD], 2)
      buttonWith('Показать ещё')?.click()
      await flush()

      expect(mastersApi.getMyPractices).toHaveBeenLastCalledWith('past', 20, 1)
      expect(cardTitles()).toEqual(['Недавняя', 'Давняя'])
      expect(buttonWith('Показать ещё')).toBeUndefined()
    })

    it('loads the insights of the newly paged-in past practices', async () => {
      // onLoadMore re-runs loadTabData (.vue:295-298), or the new cards sit
      // there badge-less until something else re-triggers it.
      mockPastPage([P_RECENT], 2)
      await mountOnPast()

      const NEXT = practice('p-next', {
        title: 'Догруженная прошедшая',
        status: 'completed',
        scheduled_at: '2026-07-05T10:00:00Z',
      })
      INSIGHTS['p-next'] = insights('p-next', 4, { bad: 0, low: 0, neutral: 0, good: 2, fire: 2 })
      mockPastPage([NEXT], 2)

      buttonWith('Показать ещё')?.click()
      await flush()

      expect(cardTitles()).toEqual(['Недавняя', 'Догруженная прошедшая'])
      expect(badgesOf(cardTitled('Догруженная прошедшая'))).toEqual([
        '50%',
        '50%',
        '0%',
        '0%',
        '0%',
      ])
      delete INSIGHTS['p-next']
    })

    it('keeps the loaded list visible while the next page is in flight', async () => {
      // The loading rung is guarded on `practices.length === 0` (.vue:50), so a
      // load-more must NOT blank the screen into a full-page loader -- the
      // button carries its own spinner instead (.vue:161).
      mockPastPage([P_RECENT], 2)
      await mountOnPast()

      vi.mocked(mastersApi.getMyPractices).mockReturnValue(new Promise(() => {}))
      buttonWith('Показать ещё')?.click()
      await flush()

      expect(loader()).toBeNull()
      expect(cardTitles()).toEqual(['Недавняя'])
      expect(host?.querySelector('.v-btn--loading')).not.toBeNull()
    })

    it('a FAILED load-more KEEPS the list and tells the master (fixed №441)', async () => {
      // Was the tripwire for a REAL DEFECT found in №440, fixed in №441. The
      // error rung had no `&& practices.length === 0` guard (.vue:57) while its
      // loading twin one line above (.vue:50) did, so a blipped load-more
      // (i18n:common.showMore)
      // replaced the practices the master was reading with a full-screen error
      // -- while usePagination still held them, intact (usePagination.ts:67-70).
      //
      // The guard alone would have traded that loud-wrong behaviour for a SILENT
      // one (list stays, failure never surfaces -- which is what MyBookingsView
      // actually does). So this follows the admin lists instead:
      // keep the list AND toast. Both halves are
      // asserted below; drop either and this test fails.
      mockPastPage([P_RECENT], 2)
      await mountOnPast()
      expect(cardTitles()).toEqual(['Недавняя'])

      vi.mocked(mastersApi.getMyPractices).mockRejectedValue(
        new ApiResponseError(503, 'Сеть недоступна', 'net_down'),
      )
      buttonWith('Показать ещё')?.click()
      await flush()

      // The list SURVIVES -- no full-screen error swap.
      expect(cardTitles()).toEqual(['Недавняя'])
      expect(text()).not.toContain('Не удалось загрузить практики')

      // ...and the master is TOLD, not silently (an unmapped code: the
      // screen's fallback, extractApiError).
      expect(toastError).toHaveBeenCalledWith('Не удалось загрузить практики')
    })

    it('the error rung is initial-load-only: a failed refetch over a POPULATED list never hides it', async () => {
      // The list holds data and a later request fails (a practice change
      // refetches it): the cards stay, no full-screen error.
      vi.mocked(mastersApi.getMyPractices).mockResolvedValue(page([U_LIVE], 1, 0))
      mount()
      await flush()

      vi.mocked(mastersApi.getMyPractices).mockRejectedValue(
        new ApiResponseError(503, 'Сеть недоступна', 'net_down'),
      )
      await myPracticesChanged(useQueryCache())
      await flush()

      expect(mastersApi.getMyPractices).toHaveBeenLastCalledWith('upcoming', 20, 0)
      expect(cardTitles()).toEqual(['Сегодняшняя'])
      expect(text()).not.toContain('Не удалось загрузить практики')
    })

    it('a failed load-more toasts once; the next attempt appends and does not re-toast', async () => {
      mockPastPage([P_RECENT], 2)
      await mountOnPast()

      vi.mocked(mastersApi.getMyPractices).mockRejectedValue(
        new ApiResponseError(503, 'Сеть недоступна', 'net_down'),
      )
      buttonWith('Показать ещё')?.click()
      await flush()
      expect(toastError).toHaveBeenCalledTimes(1)
      expect(text()).not.toContain('Не удалось загрузить практики')

      mockPastPage([P_OLD], 2)
      buttonWith('Показать ещё')?.click()
      await flush()

      expect(mastersApi.getMyPractices).toHaveBeenLastCalledWith('past', 20, 1)
      expect(cardTitles()).toEqual(['Недавняя', 'Давняя'])
      expect(toastError).toHaveBeenCalledTimes(1)
    })
  })

  // ===========================================================================
  describe('the day strip (FE-302)', () => {
    // NOW is Mon 20 July 2026 (see the frozen instant). The fixtures sit on
    // pill 0 (today: u-live), pill 1 (tomorrow: u-sched), pill 5 (25 July: u-draft).
    const DAY = (offset: number): string => `2026-07-${String(20 + offset).padStart(2, '0')}`

    it('opens on today: its pill is selected and only today is listed', async () => {
      mount()
      await flush()

      expect(pills().length).toBeGreaterThan(0)
      expect(activePill()).toBe(0)
      expect(cardTitles()).toEqual(['Сегодняшняя'])
    })

    it('a tapped day lists that day only', async () => {
      mount()
      await flush()

      await pickDay(1)
      expect(activePill()).toBe(1)
      expect(cardTitles()).toEqual(['Завтрашняя'])

      await pickDay(5)
      expect(cardTitles()).toEqual(['Черновик'])
    })

    it('a dot marks the days that hold a practice, and only those', async () => {
      mount()
      await flush()

      expect(dottedPills()).toEqual([0, 1, 5])
    })

    it('a day without practices: «Создать» is the primary button at the workplace, the pale one on a phone (FE-429)', async () => {
      mount()
      await flush()
      await pickDay(2)
      expect(buttonWith('Создать')?.classList.contains('v-btn--secondary')).toBe(true)

      masterWebFrame.value = true
      try {
        await flush()
        expect(buttonWith('Создать')?.classList.contains('v-btn--primary')).toBe(true)
      } finally {
        masterWebFrame.value = false
      }
    })

    it('a day without practices says so and offers «Создать»', async () => {
      mount()
      await flush()

      await pickDay(2)

      expect(cards()).toHaveLength(0)
      expect(text()).toContain('На этот день практик нет')
      expect(text()).not.toContain('Нет предстоящих практик')
      buttonWith('Создать')?.click()
      await flush()
      expect(push).toHaveBeenCalledWith({ name: 'master-practice-new' })
    })

    it('a master with no upcoming practice at all keeps the original empty copy under the strip', async () => {
      mockBucketedPractices([])
      mount()
      await flush()

      expect(pills().length).toBeGreaterThan(0)
      expect(text()).toContain('Нет предстоящих практик')
      expect(text()).not.toContain('На этот день практик нет')
    })

    it('the strip is for the upcoming tab: it leaves on «Прошедшие» and the pick waits', async () => {
      mount()
      await flush()
      await pickDay(1)

      tab('Прошедшие')?.click()
      await flush()
      expect(pills()).toHaveLength(0)

      tab('Предстоящие')?.click()
      await flush()
      expect(activePill()).toBe(1)
      expect(cardTitles()).toEqual(['Завтрашняя'])
    })

    it('a draft whose date has passed sits under today: it stays reachable', async () => {
      // The strip cannot select a past day, so a stale draft under its own
      // date would hang out of the master's reach -- and the list keeps it
      // until it is published or deleted (see the clock filter above).
      const stale = practice('u-stale', {
        title: 'Старый черновик',
        status: 'draft',
        scheduled_at: '2026-07-01T09:00:00Z',
      })
      mockBucketedPractices([stale])
      mount()
      await flush()

      expect(cardTitles()).toEqual(['Старый черновик'])
      expect(dottedPills()).toEqual([0])
    })

    it('a practice sits under its day in ITS OWN timezone: the date its card shows', async () => {
      // 20:00Z on the 20th is 05:00 on the 21st in Tokyo (+9): pill 1, not today.
      const TOKYO = practice('tz-tyo2', {
        title: 'Токио',
        scheduled_at: '2026-07-20T20:00:00Z',
        timezone: 'Asia/Tokyo',
      })
      mockBucketedPractices([TOKYO])
      mount()
      await flush()

      expect(dottedPills()).toEqual([1])
      expect(cards()).toHaveLength(0)

      await pickDay(1)
      expect(cardTitles()).toEqual(['Токио'])
      expect(subOf(cardTitled('Токио'))).toBe('Завтра, 05:00 • 60 мин')
    })

    describe('the URL', () => {
      it('opens on the day the URL names, without rewriting it', async () => {
        routeQuery = { day: DAY(1) }
        mount()
        await flush()

        expect(activePill()).toBe(1)
        expect(cardTitles()).toEqual(['Завтрашняя'])
        expect(replace).not.toHaveBeenCalled()
      })

      // The full list of bad days is useDayStrip.test.ts; here only that the screen forwards the URL.
      it.each(['2026-07-19', 'завтра'])(
        'ignores ?day=%s: a past or malformed day opens on today',
        async (day) => {
          routeQuery = { day }
          mount()
          await flush()

          expect(activePill()).toBe(0)
          expect(cardTitles()).toEqual(['Сегодняшняя'])
        },
      )

      it('mirrors a picked day, PRESERVING the rest of the query', async () => {
        routeQuery = { from: 'dashboard' }
        mount()
        await flush()

        await pickDay(1)

        expect(replace).toHaveBeenCalledWith({ query: { from: 'dashboard', day: DAY(1) } })
      })

      it('takes ?day= out again when today is picked back, and keeps the rest', async () => {
        routeQuery = { from: 'dashboard', day: DAY(1) }
        mount()
        await flush()

        await pickDay(0)

        expect(replace).toHaveBeenCalledWith({ query: { from: 'dashboard' } })
      })
    })

    describe('pages the strip reaches for', () => {
      // A server that hands out ONE practice per page (the view asks for 20; the
      // stub decides) -- so every extra page is one visible request.
      function servePages(items: PracticeResponse[]): void {
        vi.mocked(mastersApi.getMyPractices).mockImplementation(
          async (bucket: 'upcoming' | 'past', _limit = 20, offset = 0) =>
            bucket === 'upcoming'
              ? page(items.slice(offset, offset + 1), items.length, offset)
              : page([]),
        )
      }
      const on = (id: string, iso: string): PracticeResponse =>
        practice(id, { title: id, scheduled_at: iso })
      const upcomingOffsets = (): number[] =>
        vi
          .mocked(mastersApi.getMyPractices)
          .mock.calls.filter(([bucket]) => bucket === 'upcoming')
          .map(([, , offset]) => offset ?? 0)

      it('loads the next pages by itself until they pass the days on screen', async () => {
        // On screen: today .. 24 July. Pages stop once the last one is past
        // 26 July (two days of slack for practices in other zones).
        servePages([
          on('a', '2026-07-20T15:00:00Z'),
          on('b', '2026-07-22T10:00:00Z'),
          on('c', '2026-07-28T10:00:00Z'),
          on('d', '2026-07-30T10:00:00Z'),
        ])
        mount()
        // Three pages in a row: each is a request, then a render, then the next.
        for (let i = 0; i < 3; i++) await flush()

        expect(upcomingOffsets()).toEqual([0, 1, 2])
        expect(dottedPills()).toEqual([0, 2, 8])
      })

      it('keeps two days of slack past the last visible pill: the server sorts by UTC, a day reads in its own zone', async () => {
        // The last visible pill is 24 July. A page that ends on the 26th may
        // still be followed by a practice that reads as the 25th in an earlier
        // zone, so the screen asks once more; a page ending on the 27th is safe.
        servePages([
          on('a', '2026-07-20T15:00:00Z'),
          on('b', '2026-07-26T10:00:00Z'),
          on('c', '2026-07-27T10:00:00Z'),
          on('d', '2026-07-30T10:00:00Z'),
        ])
        mount()
        for (let i = 0; i < 3; i++) await flush()

        expect(upcomingOffsets()).toEqual([0, 1, 2])
      })

      it('no loader flashes for a day when every page is already loaded', async () => {
        // The one page is all there is (hasMore is false): picking a day must not even
        // try for another. Colada would answer such a call with no request, so the only
        // trace of a wrong try is the loader showing for one render.
        servePages([on('a', '2026-07-20T15:00:00Z')])
        mount()
        for (let i = 0; i < 3; i++) await flush()
        const flashed: string[] = []
        const watcher = new MutationObserver((records) => {
          for (const record of records) {
            for (const node of Array.from(record.addedNodes)) {
              if (node instanceof HTMLElement && node.matches('.master-practices__loader')) {
                flashed.push(node.className)
              }
            }
          }
        })
        if (host) watcher.observe(host, { childList: true, subtree: true })

        await pickDay(3)
        watcher.disconnect()

        expect(text()).toContain('На этот день практик нет')
        expect(flashed).toEqual([])
      })

      it('a page that fails over a day with nothing loaded shows the error and «Повторить», never «no practices»', async () => {
        // Today holds nothing yet and the page that could hold it failed: the day is
        // unknown. The error says so; a stuck loader would hide it for ever.
        const all = [on('a', '2026-07-21T10:00:00Z'), on('b', '2026-07-23T10:00:00Z')]
        let down = true
        vi.mocked(mastersApi.getMyPractices).mockImplementation(
          async (bucket: 'upcoming' | 'past', _limit = 20, offset = 0) => {
            if (bucket !== 'upcoming') return page([])
            if (offset === 1 && down) throw new ApiResponseError(503, 'Сеть недоступна', 'net_down')
            return page(all.slice(offset, offset + 1), all.length, offset)
          },
        )
        mount()
        for (let i = 0; i < 3; i++) await flush()

        expect(text()).toContain('Не удалось загрузить практики этого дня')
        expect(text()).toContain('Проверьте соединение и попробуйте ещё раз')
        expect(text()).not.toContain('На этот день практик нет')
        expect(loader()).toBeNull()
        // The error is on screen: no second voice from a toast.
        expect(toastError).not.toHaveBeenCalled()

        down = false
        buttonWith('Повторить')?.click()
        for (let i = 0; i < 2; i++) await flush()

        // Both pages are in; today is really empty, and nothing is left loading.
        expect(text()).not.toContain('Не удалось загрузить практики этого дня')
        expect(text()).toContain('На этот день практик нет')
        expect(loader()).toBeNull()
        expect(dottedPills()).toEqual([1, 3])
      })

      it('a chain of pages stops when the master switches to «Прошедшие»', async () => {
        const items = [
          on('a', '2026-07-20T15:00:00Z'),
          on('b', '2026-07-21T10:00:00Z'),
          on('c', '2026-07-22T10:00:00Z'),
          on('d', '2026-07-23T10:00:00Z'),
        ]
        const gate: { release: () => void } = { release: () => {} }
        vi.mocked(mastersApi.getMyPractices).mockImplementation(
          async (bucket: 'upcoming' | 'past', _limit = 20, offset = 0) => {
            if (bucket !== 'upcoming') return page([])
            if (offset === 1) await new Promise<void>((r) => (gate.release = r))
            return page(items.slice(offset, offset + 1), items.length, offset)
          },
        )
        mount()
        await flush()
        expect(upcomingOffsets()).toEqual([0, 1]) // page 2 is in flight

        tab('Прошедшие')?.click()
        await flush()
        gate.release()
        for (let i = 0; i < 3; i++) await flush()

        // Page 2 arrived; pages 3 and 4 were never asked for.
        expect(upcomingOffsets()).toEqual([0, 1])
      })

      describe('the master leaves while a page is in flight', () => {
        /** Page 1 at once, page 2 when the test says; the screen is gone before it does. */
        async function leaveDuringPage(): Promise<{
          settle: (outcome: 'ok' | 'fail') => Promise<void>
        }> {
          const items = [
            on('a', '2026-07-20T15:00:00Z'),
            on('b', '2026-07-21T10:00:00Z'),
            on('c', '2026-07-22T10:00:00Z'),
          ]
          const gate: { ok: () => void; fail: () => void } = { ok: () => {}, fail: () => {} }
          vi.mocked(mastersApi.getMyPractices).mockImplementation(
            async (bucket: 'upcoming' | 'past', _limit = 20, offset = 0) => {
              if (bucket !== 'upcoming') return page([])
              if (offset === 1) {
                await new Promise<void>((resolve, reject) => {
                  gate.ok = resolve
                  gate.fail = () => reject(new ApiResponseError(503, 'Сеть недоступна', 'net_down'))
                })
              }
              return page(items.slice(offset, offset + 1), items.length, offset)
            },
          )
          mount()
          await flush()
          expect(upcomingOffsets()).toEqual([0, 1])

          app?.unmount()
          host?.remove()
          app = null
          host = null
          return {
            settle: async (outcome) => {
              if (outcome === 'ok') gate.ok()
              else gate.fail()
              for (let i = 0; i < 3; i++) await flush()
            },
          }
        }

        it('asks for no more pages once the page in flight lands', async () => {
          const left = await leaveDuringPage()
          await left.settle('ok')

          expect(upcomingOffsets()).toEqual([0, 1])
        })

        it('a page that fails after that tells nobody', async () => {
          const left = await leaveDuringPage()
          await left.settle('fail')

          expect(toastError).not.toHaveBeenCalled()
        })
      })

      it('asks for nothing more while the loaded pages already pass the days on screen', async () => {
        vi.mocked(mastersApi.getMyPractices).mockImplementation(
          async (bucket: 'upcoming' | 'past', _limit = 20, offset = 0) =>
            bucket === 'upcoming'
              ? page([on('a', '2026-07-20T15:00:00Z'), on('b', '2026-07-28T10:00:00Z')], 3, offset)
              : page([]),
        )
        mount()
        await flush()

        expect(upcomingOffsets()).toEqual([0])
      })

      it('a picked day beyond the loaded pages waits behind a loader, not behind «no practices»', async () => {
        const all = [
          on('a', '2026-07-20T15:00:00Z'),
          on('b', '2026-07-30T10:00:00Z'),
          on('c', '2026-08-03T10:00:00Z'),
          on('d', '2026-08-10T10:00:00Z'),
        ]
        // Page 1 holds two practices (20 and 30 July); the rest one by one.
        const gate: { release: () => void } = { release: () => {} }
        vi.mocked(mastersApi.getMyPractices).mockImplementation(
          async (bucket: 'upcoming' | 'past', _limit = 20, offset = 0) => {
            if (bucket !== 'upcoming') return page([])
            if (offset === 0) return page(all.slice(0, 2), all.length, 0)
            if (offset === 2) await new Promise<void>((r) => (gate.release = r))
            return page(all.slice(offset, offset + 1), all.length, offset)
          },
        )
        mount()
        await flush()
        expect(upcomingOffsets()).toEqual([0]) // 30 July is past the days on screen

        await pickDay(14) // 3 August: not loaded yet
        expect(loader()).not.toBeNull()
        expect(text()).not.toContain('На этот день практик нет')
        expect(cards()).toHaveLength(0)

        gate.release()
        await flush()
        expect(cardTitles()).toEqual(['c'])
      })

      it('a page that adds nothing is not asked for again', async () => {
        let calls = 0
        vi.mocked(mastersApi.getMyPractices).mockImplementation(
          async (bucket: 'upcoming' | 'past', _limit = 20, offset = 0) => {
            if (bucket !== 'upcoming') return page([])
            // Without the guard the screen would ask for ever; the stub gives up.
            if (++calls > 8) throw new Error('asked for ever')
            return offset === 0
              ? page([on('a', '2026-07-20T15:00:00Z')], 5, 0)
              : page([], 5, offset)
          },
        )
        mount()
        await flush()

        expect(calls).toBe(2)
        expect(toastError).not.toHaveBeenCalled()
      })

      it('a failed page keeps the list and tells the master once; the next pick asks again', async () => {
        const all = [on('a', '2026-07-20T15:00:00Z'), on('b', '2026-07-22T10:00:00Z')]
        vi.mocked(mastersApi.getMyPractices).mockImplementation(
          async (bucket: 'upcoming' | 'past', _limit = 20, offset = 0) => {
            if (bucket !== 'upcoming') return page([])
            if (offset === 1) throw new ApiResponseError(503, 'Сеть недоступна', 'net_down')
            return page(all.slice(offset, offset + 1), all.length, offset)
          },
        )
        mount()
        await flush()

        expect(cardTitles()).toEqual(['a'])
        expect(text()).not.toContain('Не удалось загрузить практики')
        expect(toastError).toHaveBeenCalledTimes(1)
        expect(toastError).toHaveBeenCalledWith('Не удалось загрузить практики')

        // The network is back; the master taps a day.
        vi.mocked(mastersApi.getMyPractices).mockImplementation(
          async (bucket: 'upcoming' | 'past', _limit = 20, offset = 0) =>
            bucket === 'upcoming'
              ? page(all.slice(offset, offset + 1), all.length, offset)
              : page([]),
        )
        await pickDay(2)

        expect(cardTitles()).toEqual(['b'])
        expect(toastError).toHaveBeenCalledTimes(1)
      })
    })

    describe('the month sheet (FE-402)', () => {
      // One practice per page, so every extra page is one visible request.
      const ITEMS = [
        ['a', '2026-07-20T15:00:00Z'],
        ['b', '2026-07-28T10:00:00Z'],
        ['c', '2026-08-05T10:00:00Z'],
        ['d', '2026-08-10T10:00:00Z'],
      ].map(([id = '', at = '']) => practice(id, { title: id, scheduled_at: at }))
      function serve(fail: (offset: number) => boolean = () => false): void {
        vi.mocked(mastersApi.getMyPractices).mockImplementation(
          async (bucket: 'upcoming' | 'past', _limit = 20, offset = 0) => {
            if (bucket !== 'upcoming') return page([])
            if (fail(offset)) throw new ApiResponseError(503, 'Сеть недоступна', 'net_down')
            return page(ITEMS.slice(offset, offset + 1), ITEMS.length, offset)
          },
        )
      }
      /** As `serve`, but the page at `held` waits until the test answers it. */
      function serveHolding(held: number, items = ITEMS) {
        const gate = { release: (): void => {}, fail: (): void => {} }
        vi.mocked(mastersApi.getMyPractices).mockImplementation(
          async (bucket: 'upcoming' | 'past', _limit = 20, offset = 0) => {
            if (bucket !== 'upcoming') return page([])
            if (offset === held) {
              await new Promise<void>((resolve, reject) => {
                gate.release = () => resolve()
                gate.fail = () => reject(new ApiResponseError(503, 'Сеть недоступна', 'net_down'))
              })
            }
            return page(items.slice(offset, offset + 1), items.length, offset)
          },
        )
        return gate
      }
      const dayLoader = () => host?.querySelector('.master-practices__loader') ?? null
      const upcomingOffsets = (): number[] =>
        vi
          .mocked(mastersApi.getMyPractices)
          .mock.calls.filter(([bucket]) => bucket === 'upcoming')
          .map(([, , offset]) => offset ?? 0)

      const inSheet = <T extends HTMLElement>(selector: string): T | null =>
        document.body.querySelector<T>(`.v-sheet__overlay:not(.v-sheet-leave-active) ${selector}`)
      const dottedSheetDays = () =>
        Array.from(document.body.querySelectorAll('.month-sheet__day--marked'), (el) =>
          el.getAttribute('data-day'),
        )
      const foot = () => tidy(inSheet('.month-sheet__foot')?.textContent)
      async function settlePages(): Promise<void> {
        for (let i = 0; i < 4; i++) await flush()
      }
      async function tapInSheet(selector: string): Promise<void> {
        const target = inSheet<HTMLButtonElement>(selector)
        if (!target) throw new Error(`nothing to tap: ${selector}`)
        target.click()
        await settlePages()
      }
      async function openMonth(): Promise<void> {
        host?.querySelector<HTMLButtonElement>('.week-strip__month-chip')?.click()
        await settlePages()
      }
      async function mountSettled(): Promise<void> {
        mount()
        await settlePages()
      }

      it('loads pages on until they pass the end of the month on view, and dots it', async () => {
        serve()
        await mountSettled()
        expect(upcomingOffsets()).toEqual([0, 1]) // the strip alone stops here

        await openMonth()

        expect(upcomingOffsets()).toEqual([0, 1, 2])
        expect(dottedSheetDays()).toEqual(['2026-07-20', '2026-07-28'])

        await tapInSheet('.month-sheet__next')

        expect(upcomingOffsets()).toEqual([0, 1, 2, 3])
        expect(dottedSheetDays()).toEqual(['2026-08-05', '2026-08-10'])
      })

      it('a day picked there is selected on the strip and listed', async () => {
        serve()
        await mountSettled()
        await openMonth()

        await tapInSheet('[data-day="2026-07-28"]')

        expect(inSheet('.month-sheet')).toBeNull()
        // Tuesday the 28th.
        expect(tidy(host?.querySelector('.week-strip__day--active')?.textContent)).toBe('ВТ28')
        expect(cardTitles()).toEqual(['b'])
      })

      it('shows a loader, not the legend, while the month is still coming', async () => {
        serve()
        await mountSettled()
        vi.mocked(mastersApi.getMyPractices).mockReturnValue(new Promise(() => {}))

        await openMonth()

        expect(inSheet('.month-sheet__foot [role="status"]')).not.toBeNull()
        expect(inSheet('.month-sheet__legend-dot')).toBeNull()
      })

      it('shows the loader while the list itself is still loading', async () => {
        vi.mocked(mastersApi.getMyPractices).mockReturnValue(new Promise(() => {}))
        await mountSettled()

        await openMonth()

        expect(inSheet('.month-sheet__foot [role="status"]')).not.toBeNull()
      })

      it('an old failed page is not said again over the next month while its pages load', async () => {
        let down = true
        serve((offset) => down && offset === 2)
        await mountSettled()
        await openMonth()
        down = false
        vi.mocked(mastersApi.getMyPractices).mockReturnValue(new Promise(() => {}))

        await tapInSheet('.month-sheet__next')

        expect(inSheet('.month-sheet__foot [role="status"]')).not.toBeNull()
        expect(inSheet('.month-sheet__foot button')).toBeNull()
      })

      it('a page that fails under the month is said in the sheet, and «Повторить» brings it', async () => {
        // The selected day has its practice: the screen itself only toasts.
        let down = true
        serve((offset) => down && offset === 2)
        await mountSettled()

        await openMonth()

        expect(foot()).toContain('Проверьте соединение и попробуйте ещё раз')
        down = false
        await tapInSheet('.month-sheet__foot button')

        expect(upcomingOffsets()).toEqual([0, 1, 2, 2])
        expect(inSheet('.month-sheet__legend-dot')).not.toBeNull()
      })

      it('a page only the month needs leaves a day without sessions as it is, loading or failed', async () => {
        // Nothing today, and the first page (28 July) already reaches past it.
        const gate = serveHolding(1, ITEMS.slice(1))
        await mountSettled()

        await openMonth()

        expect(upcomingOffsets()).toEqual([0, 1])
        expect(dayLoader()).toBeNull()
        await tapInSheet('[aria-label="Закрыть"]')
        gate.fail()
        await settlePages()
        expect(text()).toContain('На этот день практик нет')
        expect(text()).not.toContain('Не удалось загрузить практики этого дня')
        expect(toastError).toHaveBeenCalledWith('Не удалось загрузить практики')
      })

      it('a day picked while a page is on its way waits for it', async () => {
        const gate = serveHolding(2)
        await mountSettled()
        await openMonth() // July needs the third page

        await tapInSheet('[data-day="2026-07-30"]')

        expect(dayLoader()).not.toBeNull()
        expect(text()).not.toContain('На этот день практик нет')
        gate.release()
        await settlePages()
        expect(dayLoader()).toBeNull()
        expect(text()).toContain('На этот день практик нет')
      })

      it('a page that fails after the sheet went back to a loaded month is not said there', async () => {
        const gate = serveHolding(3)
        await mountSettled()
        await openMonth() // July: three pages
        await tapInSheet('.month-sheet__next') // August: the fourth, held
        await tapInSheet('.month-sheet__prev')

        gate.fail()
        await settlePages()

        expect(inSheet('.month-sheet__foot button')).toBeNull()
        expect(inSheet('.month-sheet__legend-dot')).not.toBeNull()
      })

      it('opens the month the ribbon was dragged to', async () => {
        serve()
        await mountSettled()
        const viewport = host?.querySelector('.week-strip__viewport')
        const pointer = (type: string, x: number) =>
          viewport?.dispatchEvent(new MouseEvent(type, { clientX: x, clientY: 10, bubbles: true }))
        pointer('pointerdown', 1500)
        pointer('pointermove', 100) // as far as one drag goes: 23 days, into August
        pointer('pointerup', 100)
        await vi.advanceTimersByTimeAsync(300)
        await settlePages()

        // The next tap is a press of its own, which ends the drag's click guard.
        pointer('pointerdown', 100)
        pointer('pointerup', 100)
        await openMonth()

        expect(tidy(inSheet('.month-sheet__month')?.textContent)).toBe('Август 2026')
      })

      it('a list that never loaded is said in the sheet, and «Повторить» loads it', async () => {
        let down = true
        serve(() => down)
        await mountSettled()
        await openMonth()
        expect(dottedSheetDays()).toEqual([])
        expect(foot()).toContain('Проверьте соединение и попробуйте ещё раз')

        down = false
        await tapInSheet('.month-sheet__foot button')

        expect(dottedSheetDays()).toEqual(['2026-07-20', '2026-07-28'])
      })
    })
  })

  // ===========================================================================
  describe('navigation', () => {
    it('the unreachable-school mark is a statement, not a jump into the editor (BE-74)', async () => {
      // Review P2 made the mark a button straight into the edit screen. BE-74
      // made a school practice's audience and school read-only there, and a
      // flagged practice always belongs to a school -- so the mark lost its
      // control; a tap on it is a tap on the card.
      const DARK = practice('u-dark', {
        title: 'Тёмная',
        scheduled_at: '2026-07-21T09:00:00Z',
        audience_kind: 'schools',
        school_id: 'sc1',
        school_name: 'Тихая школа',
        audience_unavailable: true,
      })
      vi.mocked(mastersApi.getMyPractices).mockResolvedValue(page([DARK]))
      routeQuery = { day: '2026-07-21' }
      mount()
      await flush()

      const card = cardTitled('Тёмная')
      const mark = card.querySelector<HTMLElement>('.mp-stat--warn')
      // THE PAIR: the mark is rendered with its statement ...
      expect(mark).toBeTruthy()
      expect(tidy(mark?.textContent)).toContain('Школа недоступна')
      // ... and is no control and gives no advice.
      expect(mark?.getAttribute('role')).toBeNull()
      expect(mark?.getAttribute('tabindex')).toBeNull()
      mark?.click()
      await flush()
      expect(push).not.toHaveBeenCalledWith({
        name: 'master-practice-edit',
        params: { id: 'u-dark' },
      })
      expect(push).toHaveBeenCalledWith({
        name: 'master-practice-detail',
        params: { id: 'u-dark' },
      })
    })

    it('a practice without the flag carries no mark', async () => {
      mount()
      await flush()

      expect(cards().length).toBeGreaterThan(0)
      expect(host?.querySelectorAll('.mp-stat--warn')).toHaveLength(0)
    })

    it('the header «+» opens the create screen', async () => {
      mount()
      await flush()

      addButton()?.click()
      await flush()

      expect(push).toHaveBeenCalledWith({ name: 'master-practice-new' })
    })

    it("the empty state's «Создать» goes to the same place", async () => {
      vi.mocked(mastersApi.getMyPractices).mockResolvedValue(page([]))
      mount()
      await flush()

      buttonWith('Создать')?.click()
      await flush()

      expect(push).toHaveBeenCalledWith({ name: 'master-practice-new' })
    })

    it('tapping an upcoming card opens THAT practice', async () => {
      // The id is the whole assertion: cards render sorted, so the tapped card
      // is not the one at the API's index -- the draft card
      // (i18n:practice.status.draft) is third on screen and
      // FIRST in the response.
      routeQuery = { day: '2026-07-25' }
      mount()
      await flush()

      cardById('Черновик')?.click()
      await flush()

      expect(push).toHaveBeenCalledWith({
        name: 'master-practice-detail',
        params: { id: 'u-draft' },
      })
    })

    it('tapping a past card opens that practice too, not a reviews route', async () => {
      // Both tabs share goDetail (.vue:80,127) -- unlike AnalyticsView, whose
      // past cards go to master-practice-reviews. Easy to conflate.
      await mountOnPast()

      cardById('Давняя')?.click()
      await flush()

      expect(push).toHaveBeenCalledWith({
        name: 'master-practice-detail',
        params: { id: 'p-old' },
      })
    })

    it('every card is reachable by keyboard', async () => {
      // role="button" + tabindex=0 on an <article> (.vue:76-79): a div that
      // claims to be a button but cannot be activated by keyboard is a11y
      // theatre. Asserting the WIRING here, not Vue's key modifier.
      routeQuery = { day: '2026-07-21' }
      mount()
      await flush()

      const card = cardTitled('Завтрашняя')
      expect(card.getAttribute('role')).toBe('button')
      expect(card.getAttribute('tabindex')).toBe('0')
    })
  })

  // ===========================================================================
  // NOT COVERED, deliberately
  //
  // - Keyboard ACTIVATION of a card (@keydown.enter.space.prevent, .vue:81,129):
  //   dispatching the event would assert Vue's withKeys modifier over a handler
  //   the click tests already pin. The wiring that CAN rot independently
  //   (role/tabindex) is asserted above. Same call the house precedent makes
  //   (AnalyticsView.test.ts).
  // - VSegmentTrack / VEmptyState / VRatingBadges / VButton / VLoader / VHeader
  //   internals: DS primitives with their own homes. Exercised here only
  //   through the values this screen feeds them and the DOM it gets back.
  // - VHeader's Teleport into `.mobile-layout__island`: disabled without a
  //   MobileLayout ancestor (useFloatingHeader.ts:34-36), so it is unexercised
  //   by any honest mount of this SFC alone. It belongs to a MobileLayout test.
  // - practiceIconFor's direction -> glyph table (.vue:84,132): displayHelpers'
  //   own ground, and already unit-tested territory. The fixtures carry no
  //   `direction`, so every card renders DIRECTION_ICON_FALLBACK -- which is why
  //   no assertion here reads the icon.
  // - the insights reader's skip-if-held guard: the query's behaviour, covered
  //   in composables/queries/diary.test.ts.
  // - a load-more racing a refetch (queries/master.ts, cancelRefetch): the
  //   lists' behaviour, covered in composables/queries/master.test.ts.
  // - masterStatusGuard, which fronts this route: the guard layer ->
  //   guards.test.ts (velo-idiom §6).
  //
  // The SFC's header comment (.vue:13-28) USED TO promise three things the
  // template does NOT do (stale prose, reported as a doc finding; the stale
  // bullets were removed from the header in FE-134), so there is nothing to
  // test and nothing was faked:
  //   * edit + Check-ins buttons below the upcoming card -- no such
  //     controls exist (.vue:74-107).
  //   * ✓/✗ attendance badges inside the past card -- removed per PL-E1, as an
  //     inline comment 100 lines further down admits (.vue:135-137).
  //   * the remaining-sessions line (i18n:practice.remainingSessions) was
  //     claimed "omitted (no series-session field)" -- it is NOT
  //     omitted; .vue:102-106 renders it and PracticeResponse has both
  //     total_sessions and completed_sessions. Tested above.
  // ===========================================================================
})

// FE-429: at the computer workplace «Create a practice» is a button with its label right of the
// title (the console's way), not a round «+». A phone keeps the «+».
describe('MasterPracticesView create control', () => {
  afterEach(() => {
    masterWebFrame.value = false
  })

  it('at the workplace: a labelled button that opens the create form, no «+»', async () => {
    masterWebFrame.value = true
    mount()
    await flush()

    expect(addButton()).toBeNull()
    const button = buttonWith('Создать практику')
    expect(button).toBeDefined()
    button?.click()
    await flush()
    expect(push).toHaveBeenCalledWith({ name: 'master-practice-new' })
  })

  it('at the workplace: the empty list offers the primary «Создать», a phone the pale one', async () => {
    vi.mocked(mastersApi.getMyPractices).mockResolvedValue(page([]))
    mount()
    await flush()
    expect(buttonWith('Создать')?.classList.contains('v-btn--secondary')).toBe(true)

    masterWebFrame.value = true
    await flush()
    expect(buttonWith('Создать')?.classList.contains('v-btn--primary')).toBe(true)
  })

  it('on a phone: the round «+», no labelled button', async () => {
    mount()
    await flush()

    expect(addButton()).not.toBeNull()
    expect(buttonWith('Создать практику')).toBeUndefined()
  })
})
