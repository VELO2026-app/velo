// =============================================================================
// VELO Frontend -- DiaryFeedView Screen Tests
// =============================================================================
//
// WHY: the biggest screen in the user zone (902 lines) and the LAST known
// instance of the silent-load-more bug class chased all session -- and the worst
// instance: MyBookingsView at least had a show-more button (i18n:common.showMore) the user could
// tap again. Here page-N fires from an IntersectionObserver sentinel (.vue:583),
// so a failed older page left the user scrolling at a feed that simply never
// grew, with no control to retry and nothing on screen to explain it.
//
// This file's tripwire is what opened the gate on that fix: the screen was
// covered first (№443), then useCursorPagination was given the same
// error/loadMoreError split usePagination got in №442, and the tripwire went red
// on cue and was flipped. The feed now toasts. See "THE SPLIT" below.
//
// PATTERN A (store-backed): every rung reads the feed query (Colada,
// composables/queries/diary.ts -- useDiaryFeed / useDiaryJump) under the
// filters the diary store holds, so the seam is @/api/diary -- the wrapper the
// queries import. The store, the queries and Colada are REAL; only the network
// boundary is faked. One pinia instance goes to BOTH setActivePinia and
// app.use (SC-03).
//
// TICKS = 24. Counted, not copied (SC-08). Since FE-182 the feed is a Colada
// infinite query: a request runs through Colada's fetch (an async wrapper,
// then/catch/finally) and the infinite query's own async page loop before the
// screen's await resumes, and the search jump adds two parallel requests and
// a Promise.all on top. The deepest chain is the jump's (tap -> jumpToEntry ->
// settled() -> two GETs -> merged page -> state -> await resumes -> nextTick
// -> reveal): 16 ticks left it short, 24 covers it with room. The "attaches an
// observer" test below is the canary for the mount chain -- if the count were
// short, sentinelEl would still be null, no observer would exist, and that
// test fails loudly rather than silently skipping.
//
// TRAPS PRESENT:
//  - IntersectionObserver: happy-dom SHIPS one (typeof === 'function'), but it is
//    an inert shell -- probed it directly: construct + observe + 10 ticks + a
//    50ms timer = 0 callbacks, forever. It has no layout engine to intersect
//    with. This is nastier than a missing global: the screen's `new
//    IntersectionObserver(...)` succeeds, so a test that trusts the sentinel
//    would drive NOTHING and pass vacuously. Stubbed below with a capturing
//    class so the callback can be fired by hand. That is TEST setup; no product
//    code is touched, and the stub is installed/removed per test.
//  - SC-13: DiaryFilterModal wraps VModal, which teleports `.v-modal__overlay`
//    to document.body (VModal.vue:20-22). Purged in afterEach. Queried off
//    document.body, never off host (SC-07). (The search went INLINE 2026-09-07
//    -- DiarySearchBar renders in the host, no overlay to reap.)
//  - SC-13c: overlay queries are scoped `:not(.v-modal-leave-active)` -- applying
//    a filter closes the modal mid-test and parks a corpse on document.body.
//  - SC-14 (2026-09-07): the header title is REMOVED (owner: floating glass
//    buttons only) -- there is no `.diary-feed__title` whose text could
//    collide with a note card's title or the empty state any more; every
//    ladder assertion is scoped to `.diary-feed__body` as before.
//  - SC-15: the ordering / filter tests pin the POSITIVE set with toEqual first,
//    so an exclusion cannot pass on a feed that rendered nothing.
//  - Wall clock: dayLabelOf (format.ts:174) calls `new Date()` for the
//    today/yesterday dividers (i18n:common.today / i18n:common.yesterday), so time
//    is pinned and every fixture is a literal
//    against it. Timezone is forced to UTC through the mocked auth store, so
//    the runner's local zone cannot drift the day keys.
//  - localStorage: DiaryComposer mirrors its draft to `velo:diary:<user>:draft:*` on
//    every keystroke and reads it back in onMounted; DiarySearchBar persists
//    recents. Both LEAK across tests -- cleared in beforeEach.
//
// TRAPS ABSENT (proved, so nobody cargo-cults the setup onto this file):
//  - NO money, NO formatMoney anywhere in this screen's chain -> the ru NBSP trap
//    (velo-idiom §11) does not apply. The one Intl string asserted here is the
//    day divider (an Intl day-month date); codepoint-scanned it -- 0x20, a plain space, not
//    U+00A0. So no norm() helper: dead defensive code carrying a false
//    justification is worse than none.
//  - NO v-show on this screen (grepped) -- the ladder rungs are v-if/v-else-if,
//    genuinely mutually exclusive.
//  - NO VBottomSheet -> no `.v-sheet__overlay` to reap, only `.v-modal__overlay`.
//  - NO navigator.clipboard, NO window.location assignment, NO history.state
//    read, NO waitUntilReady in the chain.
//  - window.visualViewport is undefined in happy-dom; DiaryComposer reaches it
//    only through `?.` (DiaryComposer.vue:163,215), so it needs no stub.
//
// THE SPLIT (read before touching a failure assertion here):
// a failure is routed by WHAT IS ON SCREEN -- the rung when nothing is (the
// feed query's `failed`: no data, last request failed), a toast when the feed
// is intact and must stay (the older page's loadMore() rejects, Colada keeps
// the loaded pages). Before №443 the store had one shared `error` for both,
// and the screen bound it in exactly one place, behind the rung -- so a failed
// page-2 rendered NOTHING, and the sentinel would not re-fire on its own. Two
// tests below hold that split from both sides: a page-N failure must toast and
// never touch the rung, and an INITIAL failure must fill the rung and never
// toast. The second is what stops the fix degenerating into a blanket redirect
// that silences the first page too.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { describe, it, expect, vi, beforeEach, afterEach, onTestFinished } from 'vitest'
import { createApp, nextTick, reactive, ref, type App, type Ref } from 'vue'
import { setActivePinia, createPinia, type Pinia } from 'pinia'
import { PiniaColada } from '@pinia/colada'
import { coladaOptions } from '@/composables/queries/setup'
import DiaryFeedView from '@/views/user/DiaryFeedView.vue'
import * as diaryApi from '@/api/diary'
// The REAL store, read where the assertion is about which ref a failure landed
// in -- the whole point of the error/loadMoreError split.
import { useDiaryStore } from '@/stores/diary'
// Stays REAL: vi.mock('@/api/diary') does not touch @/api/client, so the
// restore-failure test drives the real error class rather than a re-implemented
// one (velo-idiom §4).
import { ApiResponseError } from '@/api/client'
import type { DiaryFeedItem, DiaryFeedResponse } from '@/api/types'

vi.mock('@/api/diary')

const push = vi.fn()
const replace = vi.fn()
const back = vi.fn()

// The `deleted` query drives the undo bar through a watcher with immediate:true
// (.vue:500-511), so it must be REACTIVE and seeded BEFORE mount for that rung.
// FE-70: `compose` drives the one-shot note-intent in onMounted the same way.
const routeQuery = reactive<{ deleted?: string | string[]; compose?: string | string[] }>({})

// PROMPT №657: real() kept via importOriginal -- DiaryFeedView now transitively
// imports the real @/router singleton (DiaryComposer -> useViewportGeometry ->
// @/router, for the K3f route-suppression hook -- PROMPT №666: was cited here
// as DiaryKeyboardDebugPanel's chain, but that component is deleted; the same
// transitive import survives independently through DiaryComposer's own
// `visibleHeight` import), which calls createRouter()/createWebHistory() at
// module load. A full replace-mock (the pre-№657 version here) has neither,
// so importing the router module under it throws. Additive mock: everything
// real EXCEPT useRouter/useRoute.
vi.mock('vue-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('vue-router')>()
  return {
    ...actual,
    useRouter: () => ({ push, replace, back }),
    useRoute: () => ({ query: routeQuery }),
  }
})

const toastError = vi.fn()
const toastInfo = vi.fn()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: toastError, success: vi.fn(), info: toastInfo }),
}))

// FE-351: the keyboard signal is a plain writable ref here. The real one is
// useViewportGeometry's module singleton, fed by visualViewport events that happy-dom
// does not have; the rule under test is only "the composer offset follows this ref".
const keyboardOpenRef: Ref<boolean> = ref(false)
vi.mock('@/composables/useKeyboardOpen', () => ({
  useKeyboardOpen: () => ({ keyboardOpen: keyboardOpenRef }),
}))

// Mocked wholesale behind a getter (velo-idiom §5): the REAL auth store imports
// @/platform eagerly, and this screen only reads user?.timezone off it.
const authState: { user: { timezone: string } | null } = { user: { timezone: 'UTC' } }
vi.mock('@/stores/auth', () => ({
  useAuthStore: () => ({
    get user() {
      return authState.user
    },
  }),
}))

// -- IntersectionObserver capture stub ---------------------------------------
//
// happy-dom's own IO never fires (see the banner). This replaces it with a
// class that records the callback + observed targets so a test can fire the
// sentinel by hand. `disconnected` is tracked because the screen disconnects on
// unmount (.vue:613-617), and a stale instance from a previous mount must never
// be the one a test drives.

interface StubObserver {
  callback: IntersectionObserverCallback
  options: IntersectionObserverInit | undefined
  targets: Element[]
  disconnected: boolean
}

let observers: StubObserver[] = []

class CapturingIO implements StubObserver {
  callback: IntersectionObserverCallback
  options: IntersectionObserverInit | undefined
  targets: Element[] = []
  disconnected = false

  constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
    this.callback = callback
    this.options = options
    observers.push(this)
  }

  observe(el: Element): void {
    this.targets.push(el)
  }
  unobserve(el: Element): void {
    this.targets = this.targets.filter((t) => t !== el)
  }
  disconnect(): void {
    this.disconnected = true
    this.targets = []
  }
  takeRecords(): IntersectionObserverEntry[] {
    return []
  }
}

/** `value`, or a thrown error naming `what`: a missing element fails here, not as a TypeError further on. */
function present<T>(value: T | null | undefined, what: string): T {
  if (value === null || value === undefined) throw new Error(`${what} is missing`)
  return value
}

/** The observer the LIVE app owns. Throws rather than let a test no-op quietly. */
function liveObserver(): StubObserver {
  const live = observers.filter((o) => !o.disconnected)
  if (live.length !== 1) {
    throw new Error(`expected exactly 1 live IntersectionObserver, found ${live.length}`)
  }
  return present(live[0], 'the live IntersectionObserver')
}

/** Drive the top sentinel into view -- the only way page-N is ever requested. */
function fireSentinel(isIntersecting = true): void {
  const io = liveObserver()
  const target = io.targets[0]
  if (!target) throw new Error('the observer is not observing the sentinel')
  io.callback(
    [{ isIntersecting, target } as unknown as IntersectionObserverEntry],
    io as unknown as IntersectionObserver,
  )
}

// -- Fixtures ----------------------------------------------------------------

// Frozen instant. Fixtures are literals against it: 07-16 = the today label
// (i18n:common.today), 07-15 = the yesterday label (i18n:common.yesterday),
// 07-10 = a plain day-month date.
const NOW = new Date('2026-07-16T12:00:00Z')

function feedItem(
  id: string,
  kind: string,
  occurred_at: string,
  snapshot: Record<string, unknown> = {},
): DiaryFeedItem {
  return {
    id,
    kind,
    occurred_at,
    source_type: 'diary_entry',
    source_id: `src_${id}`,
    snapshot,
    created_at: occurred_at,
  }
}

/** The feed is newest-first; `next_cursor: null` marks the end (api/diary.ts:205). */
function page(items: DiaryFeedItem[], next_cursor: string | null = null): DiaryFeedResponse {
  return { items, next_cursor }
}

const NOTE = feedItem('n1', 'note', '2026-07-16T10:00:00Z', {
  content_preview: 'Сегодня было спокойно',
})

let app: App | null = null
let host: HTMLElement | null = null
let pinia: Pinia

function mount(): HTMLElement {
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp(DiaryFeedView).use(createTestI18n())
  app.use(pinia).use(PiniaColada, coladaOptions)
  app.mount(host)
  return host
}

/** Requests for the first page of the unfiltered feed (no filter, no cursor, no window bound). */
function unfilteredReads(): number {
  return vi
    .mocked(diaryApi.listDiaryFeed)
    .mock.calls.filter(
      ([params]) =>
        !params?.cursor &&
        !params?.search &&
        !params?.categories?.length &&
        !params?.date_from &&
        !params?.date_to,
    ).length
}

// 24 ticks -- counted in the banner, not copied.
async function flush(): Promise<void> {
  for (let i = 0; i < 24; i++) await nextTick()
}

/** The feed pane ONLY. */
function feedBody(): HTMLElement {
  const el = host?.querySelector<HTMLElement>('.diary-feed__body')
  if (!el) throw new Error('.diary-feed__body did not render')
  return el
}

function bodyText(): string {
  return feedBody().textContent ?? ''
}

/** Split-entry previews in render order (`oldest -> newest`, DiaryTimeline reverses). */
function cardPreviews(): string[] {
  return Array.from(feedBody().querySelectorAll('.tcard__entry-preview')).map(
    (e) => e.textContent?.trim() ?? '',
  )
}

function dayDividers(): string[] {
  return Array.from(feedBody().querySelectorAll('.timeline__date-label')).map(
    (e) => e.textContent?.trim() ?? '',
  )
}

/** Live overlay only -- a closed one parks at .v-modal-leave-active (SC-13c). */
function liveModal(): HTMLElement | null {
  return document.body.querySelector<HTMLElement>('.v-modal__overlay:not(.v-modal-leave-active)')
}

function buttonIn(root: ParentNode, text: string): HTMLButtonElement | undefined {
  return Array.from(root.querySelectorAll('button')).find((b) => b.textContent?.trim() === text)
}

/** The "..." kebab. Its items only exist in the DOM while the panel is open. */
function openKebab(): void {
  host?.querySelector<HTMLButtonElement>('.v-menu__trigger')?.click()
}

/** Fired by hand, like the IntersectionObserver above (FE-362). */
class FiringResizeObserver {
  static all: FiringResizeObserver[] = []
  targets: Element[] = []
  constructor(readonly callback: () => void) {
    FiringResizeObserver.all.push(this)
  }
  observe(el: Element): void {
    this.targets.push(el)
  }
  unobserve(): void {}
  disconnect(): void {}
}

beforeEach(() => {
  vi.setSystemTime(NOW)
  vi.stubGlobal('IntersectionObserver', CapturingIO)
  observers = []
  localStorage.clear()
  authState.user = { timezone: 'UTC' }
  keyboardOpenRef.value = false
  for (const k of Object.keys(routeQuery)) delete (routeQuery as Record<string, unknown>)[k]
  pinia = createPinia()
  setActivePinia(pinia)
  vi.mocked(diaryApi.listDiaryFeed).mockReset().mockResolvedValue(page([]))
  vi.mocked(diaryApi.restoreDiaryEntry).mockReset()
  vi.mocked(diaryApi.createDiaryEntry).mockReset()
  push.mockReset()
  replace.mockReset()
  back.mockReset()
  toastError.mockReset()
  toastInfo.mockReset()
})

afterEach(() => {
  app?.unmount()
  host?.remove()
  app = null
  host = null

  // A CLOSED teleported overlay survives unmount: the <Transition> leave awaits a
  // transitionend happy-dom never fires (SC-13). Without this the first modal
  // test passes and every later one clicks a corpse.
  document.body.querySelectorAll('.v-modal__overlay').forEach((el) => el.remove())

  vi.unstubAllGlobals()
  vi.useRealTimers()
  vi.clearAllMocks()
})

describe('DiaryFeedView', () => {
  describe('state ladder', () => {
    it('initial load: shows the full-screen loader while the first page is in flight', async () => {
      // Never resolves -> feedLoading stays true with an empty list, which is
      // exactly `initialLoading` (.vue:288).
      vi.mocked(diaryApi.listDiaryFeed).mockReturnValue(new Promise(() => {}))
      mount()
      await flush()

      expect(feedBody().querySelector('.diary-feed__state')).not.toBeNull()
      expect(bodyText()).not.toContain('Дневник пуст')
      expect(bodyText()).not.toContain('Не удалось загрузить дневник')
    })

    it('error: shows the error rung when the FIRST page fails', async () => {
      vi.mocked(diaryApi.listDiaryFeed).mockRejectedValue(new Error('Сервис недоступен'))
      mount()
      await flush()

      expect(bodyText()).toContain('Не удалось загрузить дневник')
      expect(feedBody().querySelector('.diary-feed__state')).toBeNull()
    })

    it('error: the REAL backend message never reaches the DOM -- the copy is hardcoded', async () => {
      // SC-05. The feed query keeps the raw error (ADR: the screen turns it into
      // text), and this screen hard-codes the check-connection copy
      // (i18n:common.checkConnection, .vue:175). So the rung shows, and the
      // reason is dropped. Pinning both halves so nobody reads the rung above as
      // proof that error propagation works -- it does not.
      vi.mocked(diaryApi.listDiaryFeed).mockRejectedValue(new Error('Сервис недоступен'))
      mount()
      await flush()

      expect(bodyText()).toContain('Проверьте соединение и попробуйте ещё раз')
      expect(bodyText()).not.toContain('Сервис недоступен')
    })

    it('error retry: «Повторить» re-fetches and replaces the rung with content', async () => {
      vi.mocked(diaryApi.listDiaryFeed).mockRejectedValue(new Error('Сервис недоступен'))
      mount()
      await flush()

      vi.mocked(diaryApi.listDiaryFeed).mockResolvedValue(page([NOTE]))
      const retry = buttonIn(feedBody(), 'Повторить')
      expect(retry).toBeDefined()
      retry?.click()
      await flush()

      expect(bodyText()).not.toContain('Не удалось загрузить дневник')
      expect(cardPreviews()).toEqual(['Сегодня было спокойно'])
    })

    it('nothing answered yet is a skeleton, never «empty» -- not even on the first frame', async () => {
      // The first request leaves at mount, a frame after the first render: a
      // screen keyed on "a request in flight" painted the empty state for that
      // frame (FE-166 lesson: no "empty" before an answer).
      vi.mocked(diaryApi.listDiaryFeed).mockReturnValue(new Promise(() => {}))
      mount()

      expect(bodyText()).not.toContain('Дневник пуст')
      await flush()
      expect(bodyText()).not.toContain('Дневник пуст')
      expect(feedBody().querySelector('.diary-feed__state--skeleton')).not.toBeNull()
    })

    it('empty: shows the empty state when the feed is genuinely empty', async () => {
      mount()
      await flush()

      expect(bodyText()).toContain('Дневник пуст')
      expect(feedBody().querySelector('.tcard')).toBeNull()
    })

    it('content: renders what the store actually returned', async () => {
      vi.mocked(diaryApi.listDiaryFeed).mockResolvedValue(page([NOTE]))
      mount()
      await flush()

      expect(cardPreviews()).toEqual(['Сегодня было спокойно'])
      expect(bodyText()).not.toContain('Дневник пуст')
    })
  })

  describe('feed item kinds', () => {
    it('renders the thread (DiaryTimeline) by default -- the flat list is dormant', async () => {
      // The thread-events redesign made DiaryTimeline + DiaryThreadCard the
      // primary renderer (viewMode defaults to 'map', the toggle stays hidden);
      // the flat DiaryList remains wired behind SHOW_VIEW_TOGGLE.
      vi.mocked(diaryApi.listDiaryFeed).mockResolvedValue(page([NOTE]))
      mount()
      await flush()

      expect(feedBody().querySelector('.timeline')).not.toBeNull()
      expect(feedBody().querySelector('.diary-list')).toBeNull()
    })

    // Kind -> markup coverage (bubbles, practice card, split entries, banner
    // copy, unknown-kind fallback, tap payloads) lives in
    // DiaryThreadCard.test.ts -- this screen test stays on renderer selection,
    // data flow and routing.

    it('groups the thread by day, relative to the pinned clock', async () => {
      vi.mocked(diaryApi.listDiaryFeed).mockResolvedValue(
        page([
          feedItem('a', 'note', '2026-07-16T10:00:00Z', { content_preview: 'сегодняшняя' }),
          feedItem('b', 'note', '2026-07-15T10:00:00Z', { content_preview: 'вчерашняя' }),
          feedItem('c', 'note', '2026-07-10T10:00:00Z', { content_preview: 'старая' }),
        ]),
      )
      mount()
      await flush()

      // Oldest group first. The day-month divider is Intl ru output -- codepoint-checked as a
      // plain 0x20 space (see the banner), so no NBSP normalisation is needed.
      expect(dayDividers()).toEqual(['10 июля', 'Вчера', 'Сегодня'])
      expect(cardPreviews()).toEqual(['старая', 'вчерашняя', 'сегодняшняя'])
    })
  })

  describe('pagination (IntersectionObserver sentinel)', () => {
    it('attaches an observer to the sentinel once the first page renders', async () => {
      // Also the canary for the tick count: too few ticks and setupObserver would
      // not have run, so this fails loudly instead of the load-more tests passing
      // vacuously.
      vi.mocked(diaryApi.listDiaryFeed).mockResolvedValue(page([NOTE], 'cursor_1'))
      mount()
      await flush()

      const io = liveObserver()
      expect(io.targets).toHaveLength(1)
      expect(io.targets[0]).toBe(feedBody().querySelector('.diary-feed__sentinel'))
    })

    it('an empty feed renders no sentinel, so nothing observes', async () => {
      mount()
      await flush()

      expect(feedBody().querySelector('.diary-feed__sentinel')).toBeNull()
      expect(observers.filter((o) => !o.disconnected)).toHaveLength(0)
    })

    it('the sentinel scrolling into view loads the next page with the previous cursor and APPENDS it', async () => {
      vi.mocked(diaryApi.listDiaryFeed).mockResolvedValue(
        page([feedItem('new', 'note', '2026-07-16T10:00:00Z', { content_preview: 'новая' })], 'c1'),
      )
      mount()
      await flush()
      expect(cardPreviews()).toEqual(['новая'])

      vi.mocked(diaryApi.listDiaryFeed).mockResolvedValue(
        page(
          [feedItem('old', 'note', '2026-07-15T10:00:00Z', { content_preview: 'старая' })],
          null,
        ),
      )
      fireSentinel()
      await flush()

      // The cursor from page 1 must be what page 2 asked with -- an offset or a
      // dropped cursor would silently re-serve page 1 forever.
      expect(vi.mocked(diaryApi.listDiaryFeed).mock.calls.at(-1)?.[0]).toMatchObject({
        cursor: 'c1',
        limit: 40,
      })
      // Appended, not replaced, and re-grouped: older page sorts above.
      expect(cardPreviews()).toEqual(['старая', 'новая'])
      expect(dayDividers()).toEqual(['Вчера', 'Сегодня'])
    })

    it('a sentinel hit that is NOT intersecting requests nothing', async () => {
      vi.mocked(diaryApi.listDiaryFeed).mockResolvedValue(page([NOTE], 'c1'))
      mount()
      await flush()
      vi.mocked(diaryApi.listDiaryFeed).mockClear()

      fireSentinel(false)
      await flush()

      expect(diaryApi.listDiaryFeed).not.toHaveBeenCalled()
    })

    it('an exhausted feed (next_cursor null) never requests another page', async () => {
      vi.mocked(diaryApi.listDiaryFeed).mockResolvedValue(page([NOTE], null))
      mount()
      await flush()
      vi.mocked(diaryApi.listDiaryFeed).mockClear()

      fireSentinel()
      await flush()

      expect(diaryApi.listDiaryFeed).not.toHaveBeenCalled()
    })

    it('re-entry: two sentinel hits with no tick between them fire ONE request', async () => {
      // SC-17: no await between the hits, so nothing has re-rendered and no
      // disabled attribute can be doing the work. There is no button on this path
      // at all -- refs are the entire defence.
      //
      // WHICH ref, precisely (the SC-02 half of SC-17): TWO guards stand here and
      // the comment must name the one that actually trips. Colada's fetch sets
      // the entry's asyncStatus to 'loading' SYNCHRONOUSLY, before its first
      // await, so by the second hit the feed is already `fetching` and the
      // OBSERVER's own `!historyBusy` check returns first. loadMore's
      // `cancelRefetch: false` (it joins a request in flight) is the backstop
      // behind it, never reached from this path.
      vi.mocked(diaryApi.listDiaryFeed).mockResolvedValue(page([NOTE], 'c1'))
      mount()
      await flush()
      vi.mocked(diaryApi.listDiaryFeed)
        .mockClear()
        .mockReturnValue(new Promise<DiaryFeedResponse>(() => {}))

      fireSentinel()
      fireSentinel()
      await flush()

      expect(diaryApi.listDiaryFeed).toHaveBeenCalledTimes(1)
    })

    it('a failed older page KEEPS the feed and TELLS the user (was the silence tripwire; fixed №443)', async () => {
      // This was pinned as a BUG in the previous commit -- the last known instance
      // of the silence we chased all session -- and it went red the moment
      // the feed learned to split the two failures. Flipped, not
      // weakened (SC-10). Both halves are asserted; drop either and it fails.
      vi.mocked(diaryApi.listDiaryFeed).mockResolvedValue(
        page(
          [feedItem('n1', 'note', '2026-07-16T10:00:00Z', { content_preview: 'уцелевшая' })],
          'c1',
        ),
      )
      mount()
      await flush()
      // Pin the positive set FIRST so every not.toContain below is real and not
      // satisfied by an empty render (SC-15).
      expect(cardPreviews()).toEqual(['уцелевшая'])

      vi.mocked(diaryApi.listDiaryFeed).mockRejectedValue(new Error('Сеть отвалилась'))
      fireSentinel()
      await flush()

      // The failed page leaves the loaded one in place, and the entry is not
      // left in error (its next refresh would reload every page): the rung,
      // keyed on "nothing to show", is never reached. That split is what makes
      // the surviving feed structural rather than a guard the screen has to
      // remember.

      // The user is TOLD, in the screen's own words (the raw reason never
      // reaches them, ADR). This is the channel that did not exist before: the
      // feed loads from a sentinel, so there is no button left looking broken --
      // the toast is the only thing standing between the reader and a feed that
      // has silently stopped.
      expect(toastError).toHaveBeenCalledWith('Не удалось загрузить записи')

      // ...and the rung still does NOT hijack the screen -- the content survives.
      expect(bodyText()).not.toContain('Не удалось загрузить дневник')
      expect(cardPreviews()).toEqual(['уцелевшая'])
      expect(feedBody().querySelector('.diary-feed__state--more')).toBeNull()
    })

    it('an INITIAL feed failure still fills `error` and shows the rung, not a toast', async () => {
      // The other side of the split: it must not become a blanket redirect that
      // silences the first page too. Without this, routing everything to
      // loadMoreError would pass the test above.
      vi.mocked(diaryApi.listDiaryFeed).mockRejectedValue(new Error('Сеть отвалилась'))
      mount()
      await flush()

      expect(bodyText()).toContain('Не удалось загрузить дневник')
      expect(toastError).not.toHaveBeenCalled()
    })

    it('after a silent failure the feed is not even wedged -- a later hit retries, but only the observer can fire it', async () => {
      // The other half of why this is bad rather than merely rude: the older
      // page's cursor survives the failure (the loaded pages stay), so the feed WOULD
      // recover on the next intersection. But an IntersectionObserver only calls
      // back when intersection CHANGES, and the sentinel is already in view and
      // stays there -- nothing re-fires, and .vue offers no manual control. The
      // recovery path exists and is unreachable by the user.
      vi.mocked(diaryApi.listDiaryFeed).mockResolvedValue(page([NOTE], 'c1'))
      mount()
      await flush()

      vi.mocked(diaryApi.listDiaryFeed).mockRejectedValue(new Error('Сеть отвалилась'))
      fireSentinel()
      await flush()

      expect(feedBody().querySelector('.diary-feed__sentinel')).not.toBeNull()

      // Simulated re-intersection (which the real screen cannot produce): proves
      // the retry works, so the gap is purely the missing surface/control.
      vi.mocked(diaryApi.listDiaryFeed).mockResolvedValue(
        page([feedItem('old', 'note', '2026-07-15T10:00:00Z', { content_preview: 'догрузилась' })]),
      )
      fireSentinel()
      await flush()

      expect(cardPreviews()).toEqual(['догрузилась', 'Сегодня было спокойно'])
    })
  })

  describe('filters', () => {
    it('applying a category filter reloads the feed', async () => {
      vi.mocked(diaryApi.listDiaryFeed).mockResolvedValue(page([NOTE]))
      mount()
      await flush()

      openKebab()
      await flush()
      host?.querySelector<HTMLButtonElement>('button[aria-label="Фильтр"]')?.click()
      await flush()

      const modal = present(liveModal(), 'the filter modal')
      buttonIn(modal, 'Сонник')?.click()
      await flush()
      buttonIn(modal, 'Применить')?.click()
      await flush()

      // The chip must reach the API as a real category param -- this is the whole
      // filter contract.
      expect(vi.mocked(diaryApi.listDiaryFeed).mock.calls.at(-1)?.[0]).toMatchObject({
        categories: ['dreams'],
      })
    })

    it('a read-only filter hides the composer entirely', async () => {
      vi.mocked(diaryApi.listDiaryFeed).mockResolvedValue(page([NOTE]))
      mount()
      await flush()
      expect(host?.querySelector('.composer')).not.toBeNull()

      const store = useDiaryStore()
      store.setFeedFilters({ categories: ['practices'] })
      await flush()

      // diaryWriteTarget(['practices']) === null -> composer unmounts, so the
      // keyboard can never open on a feed you cannot write to.
      expect(host?.querySelector('.composer')).toBeNull()
    })

    it('the composer switches target with the filter: Сонник writes dreams', async () => {
      vi.mocked(diaryApi.listDiaryFeed).mockResolvedValue(page([NOTE]))
      mount()
      await flush()
      expect(host?.querySelector('textarea')?.placeholder).toBe('Начните писать...')

      const store = useDiaryStore()
      store.setFeedFilters({ categories: ['dreams'] })
      await flush()

      expect(host?.querySelector('textarea')?.placeholder).toBe('Запишите сон...')
    })

    it('search: the inline bar unfolds from «Поиск» and submits the query', async () => {
      vi.mocked(diaryApi.listDiaryFeed).mockResolvedValue(page([NOTE]))
      mount()
      await flush()

      openKebab()
      await flush()
      host?.querySelector<HTMLButtonElement>('button[aria-label="Поиск"]')?.click()
      await flush()

      // Inline bar (owner 2026-09-07): no modal any more -- the field unfolds
      // in the header row's slot. NO scrim/dim (owner 2026-09-09): the
      // screen behind stays fully visible and crisp.
      const bar = present(host?.querySelector('.diary-feed__search--up'), 'the search bar')
      expect(host?.querySelector('.diary-feed__search-scrim')).toBeNull()
      const input = present(bar.querySelector('input'), 'the search input')
      input.value = 'сон'
      input.dispatchEvent(new Event('input'))
      await flush()
      // Enter: remember the query, drop the keyboard -- and FLUSH the
      // pending live pass (a query typed and committed inside the debounce
      // window must not depend on the timer).
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      await flush()

      expect(vi.mocked(diaryApi.listDiaryFeed).mock.calls.at(-1)?.[0]).toMatchObject({
        search: 'сон',
      })
      // A live search keeps the bar up -- it is the filter's only visible
      // indicator -- but the submit ended the MODE. The bar OWNS the header
      // row's slot while any search state is up.
      expect(host?.querySelector('.diary-feed__search--up')).not.toBeNull()
      expect(host?.querySelector('.diary-feed__search-scrim')).toBeNull()
      expect(
        host
          ?.querySelector('.diary-feed__header')
          ?.classList.contains('diary-feed__header--replaced'),
      ).toBe(true)
    })

    it('search: erasing the last letter resets the results and KEEPS the editing session open', async () => {
      vi.mocked(diaryApi.listDiaryFeed)
        .mockResolvedValueOnce(page([NOTE])) // initial
        .mockResolvedValueOnce(page([NOTE])) // the search results
        .mockResolvedValue(page([NOTE])) // the reset feed
      mount()
      await flush()
      const store = useDiaryStore()
      store.runFeedSearch('сон')
      await flush()
      expect(host?.querySelector('.dsr-row')).not.toBeNull()

      // Only the debounce timer is faked (same trick as the live-typing
      // test): setSystemTime is released and re-pinned inside the config.
      vi.useRealTimers()
      vi.useFakeTimers({ now: NOW, toFake: ['Date', 'setTimeout', 'clearTimeout'] })
      const input = present(
        host?.querySelector<HTMLInputElement>('.diary-search__input'),
        'the search input',
      )
      expect(input.value).toBe('сон')

      // Backspace the query away...
      input.value = ''
      input.dispatchEvent(new Event('input'))
      await vi.advanceTimersByTimeAsync(300)
      await flush()

      // ...the results reset (owner 2026-09-09: an empty field is NO
      // filter -- the bug was the stale results staying)...
      expect(store.feedFilters.search).toBeUndefined()
      // The full feed comes back from its held answer: it was asked once, at mount.
      expect(unfilteredReads()).toBe(1)
      expect(host?.querySelector('.timeline')).not.toBeNull()
      // ...but the editing session CONTINUES: the bar stays up in the
      // header slot with the empty, focused field (the mode reopened).
      expect(host?.querySelector('.diary-feed__search--up')).not.toBeNull()
      expect(
        host
          ?.querySelector('.diary-feed__header')
          ?.classList.contains('diary-feed__header--replaced'),
      ).toBe(true)
    })

    it('search: the outer x closes the search and returns everything to its original state', async () => {
      vi.mocked(diaryApi.listDiaryFeed)
        .mockResolvedValueOnce(page([NOTE])) // initial
        .mockResolvedValueOnce(page([NOTE])) // the search results
        .mockResolvedValue(page([NOTE])) // the reset feed
      mount()
      await flush()
      const store = useDiaryStore()
      store.runFeedSearch('сон')
      await flush()

      openKebab()
      await flush()
      host?.querySelector<HTMLButtonElement>('button[aria-label="Поиск"]')?.click()
      await flush()

      // No scrim exists any more -- the OUTER x is the close control.
      expect(host?.querySelector('.diary-feed__search-scrim')).toBeNull()
      host?.querySelector<HTMLButtonElement>('.diary-search__close')?.click()
      await flush()

      // Close = the mode ended AND the active query reset; the bar yields
      // the header row's slot back and the composer returns.
      expect(host?.querySelector('.diary-feed__search--up')).toBeNull()
      expect(
        host
          ?.querySelector('.diary-feed__header')
          ?.classList.contains('diary-feed__header--replaced'),
      ).toBe(false)
      expect(host?.querySelector('.composer')).not.toBeNull()
      expect(store.feedFilters.search).toBeUndefined()
      // The full feed comes back from its held answer: it was asked once, at mount.
      expect(unfilteredReads()).toBe(1)
    })
  })

  describe('search results + jump (live search, 2026-09-09)', () => {
    it('live typing swaps the thread for the compact results list and lifts the scrim', async () => {
      vi.mocked(diaryApi.listDiaryFeed)
        .mockResolvedValueOnce(page([NOTE]))
        .mockResolvedValue(page([NOTE]))
      mount()
      await flush()

      openKebab()
      await flush()
      host?.querySelector<HTMLButtonElement>('button[aria-label="Поиск"]')?.click()
      await flush()

      // No scrim AT ALL (owner 2026-09-09: blur and dimming removed) --
      // before typing and after.
      expect(host?.querySelector('.diary-feed__search-scrim')).toBeNull()

      // Only the debounce timer is faked. setSystemTime (beforeEach) owns
      // Date, so its standalone mock is released first and re-pinned INSIDE
      // the fake-timer config (toFake Date + now) -- the pinned clock the
      // fixtures are literal against keeps holding.
      vi.useRealTimers()
      vi.useFakeTimers({ now: NOW, toFake: ['Date', 'setTimeout', 'clearTimeout'] })
      const input = present(
        host?.querySelector<HTMLInputElement>('.diary-search__input'),
        'the search input',
      )
      input.value = 'сон'
      input.dispatchEvent(new Event('input'))
      await vi.advanceTimersByTimeAsync(300)
      await flush()

      // The debounced live pass reached the API with the typed query...
      expect(vi.mocked(diaryApi.listDiaryFeed).mock.calls.at(-1)?.[0]).toMatchObject({
        search: 'сон',
      })
      // ...the compact list replaced the thread, and the dim lifted so the
      // results read crisp (Telegram reference). The MODE itself is still
      // open -- only its dim ended; no submit happened.
      expect(host?.querySelector('.dsr-row')).not.toBeNull()
      expect(host?.querySelector('.timeline')).toBeNull()
      expect(host?.querySelector('.diary-feed__search-scrim')).toBeNull()
      // The MODE is still open (no submit happened) -- only its dim ended.
      expect(host?.querySelector('.diary-feed__search--up')).not.toBeNull()
      // The bar owns the header row's slot: back + "..." are replaced.
      expect(
        host
          ?.querySelector('.diary-feed__header')
          ?.classList.contains('diary-feed__header--replaced'),
      ).toBe(true)
    })

    it('a search with no hits shows the no-results rung, and «Сбросить поиск» resets it', async () => {
      vi.mocked(diaryApi.listDiaryFeed)
        .mockResolvedValueOnce(page([NOTE]))
        .mockResolvedValueOnce(page([])) // the search matches nothing
        .mockResolvedValue(page([NOTE])) // the reset restores the feed
      mount()
      await flush()

      const store = useDiaryStore()
      store.runFeedSearch('сон')
      await flush()

      // The honest rung: NOT the empty title (i18n:user.screens.diaryFeed.empty.title) -- the diary has entries, the
      // QUERY matched none. The query is echoed back.
      expect(bodyText()).toContain('Ничего не найдено')
      expect(bodyText()).toContain('«сон»')
      expect(bodyText()).not.toContain('Дневник пуст')

      buttonIn(feedBody(), 'Сбросить поиск')?.click()
      await flush()

      // The full feed comes back from its held answer: it was asked once, at mount.
      expect(unfilteredReads()).toBe(1)
      expect(host?.querySelector('.timeline')).not.toBeNull()
      // No query, no bar in the header slot: the row returns as it was.
      expect(host?.querySelector('.diary-feed__search--up')).toBeNull()
      expect(
        host
          ?.querySelector('.diary-feed__header')
          ?.classList.contains('diary-feed__header--replaced'),
      ).toBe(false)
    })

    it("tapping a result jumps to the entry's context window, flashes it, and back returns to the results", async () => {
      const TARGET = feedItem('t1', 'note', '2026-07-10T12:00:00Z', {
        content_preview: 'Найденная запись',
      })
      vi.mocked(diaryApi.listDiaryFeed)
        .mockResolvedValueOnce(page([NOTE])) // initial feed
        .mockResolvedValueOnce(page([TARGET])) // search results
        .mockImplementation(async (params) => {
          // The two window GETs, told apart by their bound.
          if (params?.date_to) {
            return page(
              [
                TARGET,
                feedItem('o1', 'note', '2026-07-10T08:00:00Z', {
                  content_preview: 'Старее цели',
                }),
              ],
              'jump-older-cursor',
            )
          }
          return page([
            feedItem('n1w', 'note', '2026-07-11T15:00:00Z', { content_preview: 'Новее цели' }),
            TARGET,
          ])
        })
      mount()
      await flush()

      useDiaryStore().runFeedSearch('запись')
      await flush()

      const row = present(host?.querySelector<HTMLElement>('.dsr-row'), 'a search result row')
      row.click()
      await flush()

      // Two window GETs bounded by the target's occurred_at (inclusive on
      // both sides server-side -- the target dedupes client-side).
      const windowCalls = vi
        .mocked(diaryApi.listDiaryFeed)
        .mock.calls.filter((c) => c[0]?.date_to !== undefined || c[0]?.date_from !== undefined)
      expect(windowCalls.map((c) => c[0])).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ date_to: '2026-07-10T12:00:00Z' }),
          expect.objectContaining({ date_from: '2026-07-10T12:00:00Z' }),
        ]),
      )

      // The thread renders the JUMP WINDOW (chronological) and the found
      // entry is flashed; the search bar (header slot) stays up over it --
      // its outer x is the way back to the live feed.
      expect(host?.querySelector('.timeline')).not.toBeNull()
      expect(cardPreviews()).toEqual(['Старее цели', 'Найденная запись', 'Новее цели'])
      expect(
        host?.querySelector('[data-entry-id="t1"]')?.classList.contains('diary-feed__flash'),
      ).toBe(true)

      // The outer x (the header row is replaced while the search is up, so
      // the bar owns the way back) closes the search AS A WHOLE from the
      // jump too (owner 2026-09-09): the jump window is left, the query
      // resets, the full feed re-reads and the header row returns.
      expect(
        host
          ?.querySelector('.diary-feed__header')
          ?.classList.contains('diary-feed__header--replaced'),
      ).toBe(true)
      host?.querySelector<HTMLButtonElement>('.diary-search__close')?.click()
      await flush()
      expect(host?.querySelector('.timeline')).not.toBeNull()
      expect(host?.querySelector('.dsr-row')).toBeNull()
      expect(host?.querySelector('.diary-feed__search--up')).toBeNull()
      expect(
        host
          ?.querySelector('.diary-feed__header')
          ?.classList.contains('diary-feed__header--replaced'),
      ).toBe(false)
      expect(push).not.toHaveBeenCalled()
    })

    it('the outer x on the results deactivates the search and returns the header row', async () => {
      vi.mocked(diaryApi.listDiaryFeed)
        .mockResolvedValueOnce(page([NOTE])) // initial
        .mockResolvedValue(page([NOTE])) // results, then the reset feed
      mount()
      await flush()

      useDiaryStore().runFeedSearch('сон')
      await flush()

      // Committed search, mode closed: the outer x is the close control.
      const back = host?.querySelector<HTMLButtonElement>('.diary-search__close')
      expect(back).not.toBeNull()
      back?.click()
      await flush()

      // Deactivation: the query is reset, the full timeline is back, and the
      // header row returns exactly as it was (owner 2026-09-09).
      // The full feed comes back from its held answer: it was asked once, at mount.
      expect(unfilteredReads()).toBe(1)
      expect(host?.querySelector('.timeline')).not.toBeNull()
      expect(host?.querySelector('.diary-feed__search--up')).toBeNull()
      expect(
        host
          ?.querySelector('.diary-feed__header')
          ?.classList.contains('diary-feed__header--replaced'),
      ).toBe(false)
      expect(push).not.toHaveBeenCalled()
    })

    it('a second tap on the same result asks for its window anew', async () => {
      const TARGET = feedItem('t1', 'note', '2026-07-10T12:00:00Z', { content_preview: 'Цель' })
      vi.mocked(diaryApi.listDiaryFeed)
        .mockResolvedValueOnce(page([NOTE]))
        .mockResolvedValue(page([TARGET])) // results and both window sides
      mount()
      await flush()
      useDiaryStore().runFeedSearch('цель')
      await flush()
      host?.querySelector<HTMLElement>('.dsr-row')?.click()
      await flush()
      // Back to the results (the window is left, the query stays).
      useDiaryStore().exitJump()
      await flush()
      const windowReads = () =>
        vi.mocked(diaryApi.listDiaryFeed).mock.calls.filter(([p]) => p?.date_to).length
      expect(windowReads()).toBe(1)

      host?.querySelector<HTMLElement>('.dsr-row')?.click()
      await flush()

      expect(windowReads()).toBe(2)
    })

    it('a window that fails after the search was closed tells nothing', async () => {
      let failWindow!: (e: unknown) => void
      vi.mocked(diaryApi.listDiaryFeed)
        .mockResolvedValueOnce(page([NOTE]))
        .mockResolvedValueOnce(page([NOTE]))
        .mockImplementation((params) =>
          params?.date_to || params?.date_from
            ? new Promise((_, reject) => {
                failWindow = reject
              })
            : Promise.resolve(page([NOTE])),
        )
      mount()
      await flush()
      useDiaryStore().runFeedSearch('сон')
      await flush()
      host?.querySelector<HTMLElement>('.dsr-row')?.click()
      await flush()

      // The reader leaves before the window answers...
      host?.querySelector<HTMLButtonElement>('.diary-search__close')?.click()
      await flush()
      failWindow(new Error('window down'))
      await flush()

      // ...so its failure belongs to nothing on screen.
      expect(toastError).not.toHaveBeenCalled()
      expect(host?.querySelector('.timeline')).not.toBeNull()
    })

    it('a failed window fetch keeps the results list and surfaces the failure', async () => {
      vi.mocked(diaryApi.listDiaryFeed)
        .mockResolvedValueOnce(page([NOTE]))
        .mockResolvedValueOnce(page([NOTE]))
        .mockRejectedValueOnce(new Error('window down'))
        .mockRejectedValueOnce(new Error('window down'))
      mount()
      await flush()

      useDiaryStore().runFeedSearch('сон')
      await flush()

      host?.querySelector<HTMLElement>('.dsr-row')?.click()
      await flush()

      // The jump failed: the results list survives (jumpTargetId was reset,
      // not stranded on a loader) and the boundary that owns the action
      // toasts -- no silent dead tap.
      expect(toastError).toHaveBeenCalled()
      expect(host?.querySelector('.dsr-row')).not.toBeNull()
      expect(host?.querySelector('.timeline')).toBeNull()
    })
  })

  describe('back button (contextual)', () => {
    it('with no filter it exits the diary to the dashboard', async () => {
      vi.mocked(diaryApi.listDiaryFeed).mockResolvedValue(page([NOTE]))
      mount()
      await flush()

      const backBtn = host?.querySelector<HTMLButtonElement>('.diary-feed__back')
      expect(backBtn?.getAttribute('aria-label')).toBe('Выйти из дневника')
      backBtn?.click()
      await flush()

      expect(push).toHaveBeenCalledWith('/user/dashboard')
    })

    it('with a filter active it CLEARS the filter instead of leaving', async () => {
      vi.mocked(diaryApi.listDiaryFeed).mockResolvedValue(page([NOTE]))
      mount()
      await flush()
      const store = useDiaryStore()
      store.setFeedFilters({ categories: ['dreams'] })
      await flush()

      const backBtn = host?.querySelector<HTMLButtonElement>('.diary-feed__back')
      expect(backBtn?.getAttribute('aria-label')).toBe('Сбросить фильтр')
      backBtn?.click()
      await flush()

      // The same control must NOT navigate here -- that is the whole point of the
      // contextual back.
      expect(push).not.toHaveBeenCalled()
      expect(store.feedFilters.categories).toEqual([])
      // The full feed comes back from its held answer: it was asked once, at mount.
      expect(unfilteredReads()).toBe(1)
      expect(cardPreviews()).toEqual(['Сегодня было спокойно'])
    })
  })

  describe('navigation', () => {
    it('tapping a note opens the entry screen by source_id, not by feed-event id', async () => {
      // The card id and the DiaryEntry id are different rows; routing by the feed
      // event's own id would 404 at runtime.
      vi.mocked(diaryApi.listDiaryFeed).mockResolvedValue(page([NOTE]))
      mount()
      await flush()

      feedBody().querySelector<HTMLButtonElement>('.tcard--entry')?.click()
      await flush()

      expect(push).toHaveBeenCalledWith({ name: 'user-diary-entry', params: { id: 'src_n1' } })
    })

    it('tapping a check-in opens the read-only detail typed by kind', async () => {
      vi.mocked(diaryApi.listDiaryFeed).mockResolvedValue(
        page([feedItem('c1', 'checkin', '2026-07-16T10:00:00Z', { mood: 5 })]),
      )
      mount()
      await flush()

      feedBody().querySelector<HTMLButtonElement>('.tcard--checkin')?.click()
      await flush()

      expect(push).toHaveBeenCalledWith({
        name: 'user-diary-detail',
        params: { type: 'checkin', id: 'src_c1' },
      })
    })

    it('tapping a feedback opens the read-only detail typed by kind', async () => {
      vi.mocked(diaryApi.listDiaryFeed).mockResolvedValue(
        page([feedItem('f1', 'feedback', '2026-07-16T10:00:00Z', { rating: 5 })]),
      )
      mount()
      await flush()

      feedBody().querySelector<HTMLButtonElement>('.tcard--feedback')?.click()
      await flush()

      expect(push).toHaveBeenCalledWith({
        name: 'user-diary-detail',
        params: { type: 'feedback', id: 'src_f1' },
      })
    })

    it('a banner card is inert -- no card button, no navigation', async () => {
      vi.mocked(diaryApi.listDiaryFeed).mockResolvedValue(
        page([
          feedItem('b1', 'booking_confirmed', '2026-07-16T10:00:00Z', {
            practice_title: 'Вечерняя медитация',
          }),
        ]),
      )
      mount()
      await flush()

      // Positive pin first: the banner DID render (SC-15).
      expect(feedBody().querySelector('.tcard--banner-teal')).not.toBeNull()
      expect(feedBody().querySelector('button.tcard')).toBeNull()
      expect(push).not.toHaveBeenCalled()
    })

    it('tapping a practice_outcome card routes to the practice detail by source_id', async () => {
      // The thread practice card is a real button (unlike the dormant flat
      // DiaryFeedCard form), so the onTap practice branch (.vue) finally runs.
      vi.mocked(diaryApi.listDiaryFeed).mockResolvedValue(
        page([
          feedItem('p1', 'practice_outcome', '2026-07-16T10:00:00Z', {
            practice_title: 'Утренняя йога',
            outcome_status: 'attended',
          }),
        ]),
      )
      mount()
      await flush()

      const card = feedBody().querySelector<HTMLButtonElement>('.tcard--practice')
      expect(card).not.toBeNull()
      card?.click()
      await flush()

      expect(push).toHaveBeenCalledWith({ name: 'practice-detail', params: { id: 'src_p1' } })
    })
  })

  describe('undo bar (?deleted=)', () => {
    it('a ?deleted query raises the undo bar and strips the param without a history entry', async () => {
      // The watcher is immediate:true (.vue:510), so the query must be seeded
      // BEFORE mount -- seeding after would miss the only firing.
      routeQuery.deleted = 'entry_7'
      vi.mocked(diaryApi.listDiaryFeed).mockResolvedValue(page([NOTE]))
      mount()
      await flush()

      expect(host?.querySelector('.diary-feed__undo')).not.toBeNull()
      expect(host?.textContent).toContain('Запись удалена')
      expect(replace).toHaveBeenCalledWith({ query: {} })
    })

    it('no ?deleted query means no undo bar', async () => {
      vi.mocked(diaryApi.listDiaryFeed).mockResolvedValue(page([NOTE]))
      mount()
      await flush()

      expect(host?.querySelector('.diary-feed__undo')).toBeNull()
      expect(replace).not.toHaveBeenCalled()
    })

    it('«Отменить» restores the entry through the store and dismisses the bar', async () => {
      routeQuery.deleted = 'entry_7'
      vi.mocked(diaryApi.listDiaryFeed).mockResolvedValue(page([NOTE]))
      mount()
      await flush()

      buttonIn(present(host, 'the mounted screen'), 'Отменить')?.click()
      await flush()

      expect(diaryApi.restoreDiaryEntry).toHaveBeenCalledWith('entry_7')
      expect(host?.querySelector('.diary-feed__undo')).toBeNull()
    })

    it('a restored entry comes back on the timeline: the feed reloads its first page', async () => {
      routeQuery.deleted = 'entry_7'
      vi.mocked(diaryApi.listDiaryFeed).mockResolvedValue(page([NOTE]))
      vi.mocked(diaryApi.restoreDiaryEntry).mockResolvedValue(undefined as never)
      mount()
      await flush()
      const RESTORED = feedItem('r1', 'note', '2026-07-16T11:00:00Z', {
        content_preview: 'Вернулась',
      })
      vi.mocked(diaryApi.listDiaryFeed).mockResolvedValue(page([RESTORED, NOTE]))

      buttonIn(present(host, 'the mounted screen'), 'Отменить')?.click()
      await flush()

      expect(unfilteredReads()).toBe(2)
      expect(cardPreviews()).toEqual(['Сегодня было спокойно', 'Вернулась'])
    })

    it('a failed restore surfaces the mapped table phrase for a real code as a toast', async () => {
      // Contrast with the feed path above: THIS failure is not silent. The
      // store returns { ok:false, error } and .vue:524 toasts it.
      // B8 (PROMPT №747): 'conflict' IS a real backend code --
      // extractApiError now returns its table phrase regardless of the
      // mocked detail text.
      routeQuery.deleted = 'entry_7'
      vi.mocked(diaryApi.listDiaryFeed).mockResolvedValue(page([NOTE]))
      vi.mocked(diaryApi.restoreDiaryEntry).mockRejectedValue(
        new ApiResponseError(409, 'Запись уже восстановлена', 'conflict'),
      )
      mount()
      await flush()

      buttonIn(present(host, 'the mounted screen'), 'Отменить')?.click()
      await flush()

      expect(toastError).toHaveBeenCalledWith(
        'Конфликт с текущим состоянием — попробуйте обновить страницу',
      )
      expect(host?.querySelector('.diary-feed__undo')).toBeNull()
    })

    it('re-entry: double-tapping «Отменить» with no tick between restores ONCE', async () => {
      // SC-17: no await between the clicks, so `:disabled="undoing"` has not
      // re-rendered and cannot be what stops the second call. The `undoing` ref
      // guard (.vue:515) is the only thing standing -- rip it out and this fails.
      routeQuery.deleted = 'entry_7'
      vi.mocked(diaryApi.listDiaryFeed).mockResolvedValue(page([NOTE]))
      mount()
      await flush()

      const undo = present(
        buttonIn(present(host, 'the mounted screen'), 'Отменить'),
        'the undo button',
      )
      undo.click()
      undo.click()
      await flush()

      expect(diaryApi.restoreDiaryEntry).toHaveBeenCalledTimes(1)
    })
  })

  // ===========================================================================
  // FE-70: the dashboard's add-entry action arrives as ?compose=note -- a
  // ONE-SHOT intent. The screen focuses the existing note composer once and
  // strips the param via router.replace, keeping every other query param.
  // ===========================================================================
  describe('compose intent (?compose=note, FE-70)', () => {
    it('focuses the composer textarea once and strips ONLY compose (other params survive)', async () => {
      routeQuery.compose = 'note'
      // An unrelated param the screen has no behaviour for: it must ride the
      // replace through untouched (seeding `deleted` here would also fire the
      // undo bar's own query-strip -- a second, unrelated replace). Not in
      // routeQuery's declared type on purpose -- the point is a param the
      // screen does NOT know about.
      ;(routeQuery as Record<string, string | string[]>).foo = 'bar'
      mount()
      await flush()

      // One focus: the caret sits in the composer's textarea without a
      // second tap (the collapsed-preview un-hide is Composer.focusField's).
      expect(document.activeElement).toBe(host?.querySelector('textarea'))
      expect(replace).toHaveBeenCalledTimes(1)
      expect(replace).toHaveBeenCalledWith({ query: { foo: 'bar' } })
    })

    it('a plain entry (no compose param) never focuses the field and never replaces', async () => {
      mount()
      await flush()

      expect(host?.querySelector('textarea')).not.toBeNull()
      expect(document.activeElement).not.toBe(host?.querySelector('textarea'))
      expect(replace).not.toHaveBeenCalled()
    })

    it('a read-only filter (composer hidden) is safe: no crash, the param still strips', async () => {
      routeQuery.compose = 'note'
      useDiaryStore().feedFilters.categories = ['feedbacks']
      mount()
      await flush()

      expect(host?.querySelector('textarea')).toBeNull()
      expect(replace).toHaveBeenCalledWith({ query: {} })
    })
  })

  // FE-351: the composer drops ~20px (class `diary-feed--keyboard`, CSS in the view)
  // only while the on-screen keyboard is up. The class is the whole rule here; what
  // the pixels do in a real browser is e2e/diary-composer-keyboard.spec.ts.
  describe('composer offset follows the keyboard, not the focus (FE-351)', () => {
    const KEYBOARD_CLASS = 'diary-feed--keyboard'

    function screenRoot(): HTMLElement {
      const el = host?.querySelector<HTMLElement>('.diary-feed')
      if (!el) throw new Error('.diary-feed did not render')
      return el
    }

    function field(): HTMLTextAreaElement {
      const el = host?.querySelector('textarea')
      if (!el) throw new Error('the composer textarea did not render')
      return el
    }

    it('at rest: no keyboard class', async () => {
      mount()
      await flush()

      expect(screenRoot().classList.contains(KEYBOARD_CLASS)).toBe(false)
    })

    it('focus without a keyboard (desktop, hardware keyboard) leaves the composer where it was', async () => {
      mount()
      await flush()

      field().dispatchEvent(new Event('focus'))
      await flush()

      // Focus took: the pill is in its writing look...
      expect(host?.querySelector('.composer')?.classList.contains('composer--composing')).toBe(true)
      // ...and the offset did not move.
      expect(screenRoot().classList.contains(KEYBOARD_CLASS)).toBe(false)
    })

    it('the keyboard opening drops the composer, with or without focus', async () => {
      mount()
      await flush()

      keyboardOpenRef.value = true
      await nextTick()
      expect(screenRoot().classList.contains(KEYBOARD_CLASS)).toBe(true)

      field().dispatchEvent(new Event('focus'))
      await flush()
      expect(screenRoot().classList.contains(KEYBOARD_CLASS)).toBe(true)
    })

    it('the keyboard closing under a still-focused field brings the composer back up', async () => {
      mount()
      await flush()
      field().dispatchEvent(new Event('focus'))
      keyboardOpenRef.value = true
      await flush()
      expect(screenRoot().classList.contains(KEYBOARD_CLASS)).toBe(true)

      keyboardOpenRef.value = false
      await nextTick()

      // The field kept focus (swipe-down dismiss, no blur): the offset follows the keyboard.
      expect(host?.querySelector('.composer')?.classList.contains('composer--composing')).toBe(true)
      expect(screenRoot().classList.contains(KEYBOARD_CLASS)).toBe(false)
    })
  })
})

// =============================================================================
// NOT COVERED, deliberately
// =============================================================================
//
// - viewMode 'map' / DiaryTimeline: unreachable. SHOW_VIEW_TOGGLE = false
//   (.vue:345) removes the only entry point, so toggleView() cannot be called by
//   a user. Testing it would assert a mode nobody can reach; the flag flipping
//   back is the trigger to cover it (and the practice-tap finding above with it).
// - Scroll position (scrollToBottom / scrollToTop / feedScrollTop restore /
//   onLoadMore's height-delta compensation, .vue:599-606): happy-dom has NO
//   layout -- scrollHeight and clientHeight are hard 0, so every branch computes
//   0 and "passes" without proving anything. That is the SC-14 shape (a test that
//   cannot fail), so it is left out rather than faked. Genuinely needs a browser.
// - DiaryComposer's own send path (draft persistence, autogrow, the mic stub):
//   covered where the PARENT is involved (target switching, hiding on read-only
//   filters). The composer's internals are a component test, not this screen's.
// - The date-range half of DiaryFilterModal (its calendar grid, tz-correct
//   bounds): that modal's own logic, and the screen only forwards the payload.
// =============================================================================

describe('DiaryFeedView -- composer clearance and the ResizeObserver (FE-362)', () => {
  it('both observers ask for one next frame, again after it ran; leaving drops the request', async () => {
    vi.stubGlobal('ResizeObserver', FiringResizeObserver)
    FiringResizeObserver.all = []
    mount()
    await flush()
    const mine = FiringResizeObserver.all.filter((o) =>
      o.targets.some((el) => el.matches('.diary-feed__body, .diary-feed__composer')),
    )
    expect(mine).toHaveLength(2)
    const frames: FrameRequestCallback[] = []
    const request = vi
      .spyOn(window, 'requestAnimationFrame')
      .mockImplementation((callback) => frames.push(callback))
    const cancel = vi.spyOn(window, 'cancelAnimationFrame')
    onTestFinished(() => {
      request.mockRestore()
      cancel.mockRestore()
    })

    for (const observer of mine) observer.callback()
    expect(request).toHaveBeenCalledTimes(1)

    frames.forEach((frame) => frame(0))
    mine.forEach((observer) => observer.callback())
    expect(request).toHaveBeenCalledTimes(2)

    app?.unmount()
    app = null
    expect(cancel).toHaveBeenCalledWith(2)
  })
})

// -- Optimistic entries (owner decision: optimistic composer) ------------------
describe('DiaryFeedView -- optimistic entries', () => {
  function rowsWithState(state: string): HTMLElement[] {
    return Array.from(
      feedBody().querySelectorAll<HTMLElement>(`.timeline__row[data-state="${state}"]`),
    )
  }

  it('a sent note shows at once as "sending" and the feed item takes over THE SAME row (no remount, no twin)', async () => {
    vi.mocked(diaryApi.listDiaryFeed).mockResolvedValue(page([NOTE]))
    mount()
    await flush()

    let resolveCreate!: (v: { id: string }) => void
    vi.mocked(diaryApi.createDiaryEntry).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveCreate = resolve as never
      }) as never,
    )
    const store = useDiaryStore()
    const sent = store.sendEntry({ content: 'Новая мысль', entry_type: 'note' })
    await flush()

    const pendingRows = rowsWithState('sending')
    expect(pendingRows).toHaveLength(1)
    expect(cardPreviews()).toEqual(['Сегодня было спокойно', 'Новая мысль'])

    // The server answers; the refresh then carries the entry as a feed item.
    vi.mocked(diaryApi.listDiaryFeed).mockResolvedValue(
      page([
        {
          ...feedItem('f9', 'note', '2026-07-16T12:00:00Z', { content_preview: 'Новая мысль' }),
          source_id: 'e9',
        },
        NOTE,
      ]),
    )
    resolveCreate({ id: 'e9' })
    await sent
    await flush()

    const rows = Array.from(feedBody().querySelectorAll<HTMLElement>('.timeline__row'))
    expect(rows).toHaveLength(2)
    expect(rows[1]).toBe(pendingRows[0]) // same node: it only brightened
    expect(rows[1]?.getAttribute('data-state')).toBeNull()
    expect(rows[1]?.getAttribute('data-entry-id')).toBe('f9')
    expect(cardPreviews()).toEqual(['Сегодня было спокойно', 'Новая мысль'])
    expect(store.pendingEntries).toHaveLength(0)
  })

  it('a failed note stays in place marked "not saved"; the store retry goes out under the same key', async () => {
    vi.mocked(diaryApi.listDiaryFeed).mockResolvedValue(page([NOTE]))
    mount()
    await flush()

    vi.mocked(diaryApi.createDiaryEntry).mockRejectedValueOnce(new Error('offline'))
    const store = useDiaryStore()
    await store.sendEntry({ content: 'Не потеряй', entry_type: 'note' })
    await flush()

    expect(rowsWithState('failed')).toHaveLength(1)
    expect(bodyText()).toContain('Не сохранено')
    expect(cardPreviews()).toEqual(['Сегодня было спокойно', 'Не потеряй'])

    vi.mocked(diaryApi.createDiaryEntry).mockResolvedValueOnce({ id: 'e5' } as never)
    const key = store.pendingEntries[0]?.key ?? ''
    await store.retryEntry(key)
    const calls = vi.mocked(diaryApi.createDiaryEntry).mock.calls
    expect(calls[1]?.[1]).toBe(calls[0]?.[1])
  })

  it('an empty diary with a pending note shows the note, never the skeleton or «empty»', async () => {
    mount()
    await flush()

    vi.mocked(diaryApi.createDiaryEntry).mockReturnValueOnce(new Promise(() => {}))
    // The refresh after the send would reload an empty feed from scratch.
    vi.mocked(diaryApi.listDiaryFeed).mockReturnValue(new Promise(() => {}))
    void useDiaryStore().sendEntry({ content: 'Первая запись', entry_type: 'note' })
    await flush()

    expect(feedBody().querySelector('.diary-feed__state--skeleton')).toBeNull()
    expect(cardPreviews()).toEqual(['Первая запись'])
  })

  describe('known data never turns into skeletons', () => {
    it('an answered EMPTY feed: a return revalidates with zero skeleton nodes', async () => {
      mount()
      await flush()
      expect(bodyText()).toContain('Дневник пуст')
      app?.unmount()
      host?.remove()
      vi.mocked(diaryApi.listDiaryFeed).mockReturnValue(new Promise(() => {}))
      mount()
      await flush()
      expect(diaryApi.listDiaryFeed).toHaveBeenCalledTimes(2) // revalidates
      expect(feedBody().querySelector('.diary-feed__state--skeleton')).toBeNull()
      expect(feedBody().querySelector('.v-skeleton-bubbles')).toBeNull()
      expect(bodyText()).toContain('Дневник пуст')
    })
  })
})
