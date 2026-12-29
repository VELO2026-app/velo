// =============================================================================
// VELO Frontend -- CheckinView Screen Tests
// =============================================================================
//
// WHY: this screen is the user zone's only WRITE that the UI refuses to let you
// take back. `POST /practices/{id}/checkin` records how you felt before a
// practice, and the screen enforces "one check-in per booking" (.vue:125) by
// swapping the whole form for a success screen the moment `has_checkin` is true
// -- there is no edit affordance and no delete. So every gate that stands
// between a tap and that POST is the product here, and the negative space (the
// POST that must NOT happen) is worth more than the happy path.
//
// It is also time-dependent: `windowClosed` (.vue:119) compares a reactive
// `nowMs` against the practice's `scheduled_at`, and a 60s interval re-reads the
// wall clock so the form self-disables while the user sits on it.
//
// PATTERN A (store-backed), all three stores REAL. The seams are the api
// wrappers the stores import: @/api/practices, @/api/bookings, @/api/diary. The
// deciding factor was the re-entry guard: `onSubmit` (.vue:137) gates on
// `diaryStore.checkinSubmitting`, a ref that only the REAL store flips. Mock the
// diary store and that ref is a frozen `false`, so the double-click test would
// exercise nothing and pass for the wrong reason. Real stores also make
// `alreadyCheckedIn` genuinely reactive (a plain-object store mock cannot notify
// the watch at .vue:196) and let the post-submit refresh be proven at the
// NETWORK (getMyBookings called twice) rather than as a spy call count.
// One pinia instance goes to both setActivePinia and app.use (SC-03).
//
// PINNED INSTANT: 2026-07-20T12:00:00.000Z. Every fixture is a literal against
// it (SC-04) -- no `Date.now() + 86400000`. Timezone is pinned via
// useAuthStore().user.timezone (SW4 fix, PROMPT №577): this screen renders the
// scheduled date via formatDate(scheduled_at, viewerTz.value), matching its
// flow siblings PracticeDetailView/EntryView -- so the viewer's profile
// timezone, not the practice's own, is what the runner's local zone could
// otherwise drift.
//
// FAKE TIMERS are on for the whole file (not just setSystemTime). They are
// load-bearing for exactly one test -- "the tick race" below -- which fires the
// 60s interval SYNCHRONOUSLY to reach the .vue:137 windowClosed guard in the one
// frame where the button has not re-rendered yet. Everywhere else they are inert.
//
// TICKS = 10. Counted, not copied (SC-08). The submit chain is the deep one:
//   onSubmit -> submitCheckin -> await upsertCheckin (1) ->
//   await diaryFeedChanged -> await Promise.allSettled([feed.refresh()])
//   -> feed.refresh -> await loadMore -> await listDiaryFeed (2,3) -> refresh
//   resumes (4) -> allSettled (5) -> diaryFeedChanged resumes (6) ->
//   submitCheckin returns (7) -> onSubmit resumes, sets submitted (the booking
//   keys were marked stale by the store, FE-166) -> +1 final re-render = ~8.
// The mount chain is shallower (~5): useMyBookings (Colada) -> fetch ->
// await getMyBookings -> entry state -> re-render, plus the
// DETACHED fetchPractice (.vue:202 is not awaited). 10 is two over the deeper
// chain; an over-count is harmless (velo-idiom §3) and an under-count would fail
// loudly on the toEqual body assertions rather than silently.
//
// TRAPS PRESENT:
//  - SC-17, and this file is the reason to read it: `windowClosed` and
//    `alreadyCheckedIn` are BOTH double-gated -- once at the DOM (VButton's
//    `:disabled="disabled || loading"`, VButton.vue:27; and the success screen
//    replacing the form entirely) and once again inside onSubmit (.vue:137). A
//    plain click test can only ever reach the first. So each guard is proven
//    TWICE and separately: once at the rung a user actually meets, and once at
//    .vue:137 through the RACE that is the only way to reach it -- state moves,
//    the DOM has not repainted, the tap lands. The race tests assert the button
//    is still enabled / the form is still on screen BEFORE tapping, so they
//    cannot pass vacuously.
//  - SC-17 (the re-entry half): the double click has NO tick between the two
//    clicks. With a tick, VButton's disabled attribute swallows the second and
//    the test would credit `checkinSubmitting` for work the DOM did. The
//    disabled rung is asserted separately, attributed to the right mechanism.
//  - Two guards, not one, sit behind the double click: the view's (.vue:137) and
//    the store's own (diary.ts:70). `upsertCheckin` called once proves only that
//    ONE of them held. $onAction counts the VIEW's calls, isolating .vue:137.
//  - SC-15: `not.toHaveBeenCalled()` on upsertCheckin is satisfied by a mount
//    that rendered nothing. Every such test first pins the positive -- the form
//    is up, the button exists, the button is enabled -- so the exclusion is real.
//  - SC-14b: 'Check-in' is the header's back-label AND a prefix of both the
//    closed hint and the success title, so `text()).toContain('Check-in')` can
//    never fail. The hint is read off .form-shell__disabled-hint and the success
//    title off .result-screen__title, never off the host.
//  - Wall clock: `nowMs = ref(Date.now())` (.vue:116) + a 60s interval (.vue:211).
//
// TRAPS ABSENT (grepped the whole tree -- CheckinView, FormShell, MoodSlider,
// ResultScreen, PracticeHeroCard, VHeader, VTextarea, VButton, VLoader -- so the
// next agent does not cargo-cult setup onto a screen that has none):
//  - NO overlays. Nothing here mounts VModal or VBottomSheet, so there is no
//    `.v-*__overlay` to reap and no SC-13/13b/13c afterEach purge. VHeader owns
//    the tree's only <Teleport>, and it is `:disabled="!floating"` with
//    `floating = inject(KEY, false)` -- no MobileLayout ancestor in a bare mount,
//    so it renders INLINE inside host. Nothing ever lands on document.body.
//  - NO v-show anywhere. FormShell is `v-if="submitted"` / `v-else`, so the form
//    and the success screen are never both mounted -- SC-14's impossible
//    assertion cannot happen here and whole-host queries are safe.
//  - NO money. No formatMoney, no Intl.NumberFormat, so no ru NBSP trap
//    (velo-idiom §11) and no norm() helper. The date assertions are split into
//    two toContain calls (the day-month date and '13:00') purely to dodge ICU separator
//    variance between Node builds -- that is not the NBSP rule.
//  - NO IntersectionObserver, no scroll/layout reads, no navigator.clipboard, no
//    window.location assignment, no window.history.state, no waitUntilReady.
//  - @/platform is NOT mocked and needs no seam: platform/index.ts picks
//    standalonePlatform when window.Telegram.WebApp.initData is absent (it is),
//    and standalone's hapticFeedback() is a no-op. The .vue:146 call is inside a
//    try/catch besides. Left real on purpose.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import { setActivePinia, createPinia, type Pinia } from 'pinia'
import { PiniaColada, setInfiniteQueryData, useQueryCache } from '@pinia/colada'
import { coladaOptions } from '@/composables/queries/setup'
import { keys } from '@/composables/queries/keys'
import CheckinView from '@/views/user/CheckinView.vue'
import { useBookingsStore } from '@/stores/bookings'
import { usePracticesStore } from '@/stores/practices'
import { ApiResponseError } from '@/api/client'
import { upsertCheckin, listDiaryFeed } from '@/api/diary'
import { getMyBookings, skipCheckin } from '@/api/bookings'
import { getPractice } from '@/api/practices'
import { useAuthStore } from '@/stores/auth'
import { APP_SETTINGS_START } from '@/utils/appSettings'
import type { BookingWithPracticeResponse, PracticeResponse, UserResponse } from '@/api/types'

// FE-436: the instance's settings never answer here -- the start values hold.
// FE-436: the settings request fails unless a test answers it, so the start
// values hold.
const settingsAnswer = vi.hoisted(() => ({
  get: (): Promise<unknown> => Promise.reject(new Error('no settings')),
}))
vi.mock('@/api/settings', () => ({ getAppSettings: () => settingsAnswer.get() }))
// -- seams: the api wrappers the three real stores import (velo-idiom §4).
// importActual + spread keeps every other export real; only the network
// boundary is faked.
vi.mock('@/api/diary', async () => {
  const actual = await vi.importActual<typeof import('@/api/diary')>('@/api/diary')
  return { ...actual, upsertCheckin: vi.fn(), listDiaryFeed: vi.fn() }
})
vi.mock('@/api/bookings', async () => {
  const actual = await vi.importActual<typeof import('@/api/bookings')>('@/api/bookings')
  return { ...actual, getMyBookings: vi.fn(), skipCheckin: vi.fn() }
})
vi.mock('@/api/practices', async () => {
  const actual = await vi.importActual<typeof import('@/api/practices')>('@/api/practices')
  return { ...actual, getPractice: vi.fn() }
})

const push = vi.fn()
const routeParams: { practiceId: string } = { practiceId: 'p1' }
vi.mock('vue-router', () => ({
  useRouter: () => ({ push, back: vi.fn(), replace: vi.fn() }),
  useRoute: () => ({ params: routeParams }),
}))

const toastError = vi.fn()
const toastInfo = vi.fn()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: toastError, info: toastInfo, success: vi.fn() }),
}))

// The two gates of the voice comment (FE-305): the `llm` option (the real constant is read once at
// import and is on in a test run, no options block) and the skin's layout of this screen family
// (`layouts.checkin`, contract 2.6). A test flips them through this state.
const voiceGate = vi.hoisted(() => ({ llm: true, layouts: {} as Record<string, string> }))
vi.mock('@/utils/constants', async () => {
  const actual = await vi.importActual<typeof import('@/utils/constants')>('@/utils/constants')
  return {
    ...actual,
    get TEXTAREA_VOICE_INPUT() {
      return voiceGate.llm
    },
  }
})
vi.mock('virtual:skin-brand', async (importOriginal) => {
  const actual = await importOriginal<typeof import('virtual:skin-brand')>()
  return {
    ...actual,
    get SKIN_LAYOUTS() {
      return voiceGate.layouts
    },
  }
})

const upsertCheckinMock = vi.mocked(upsertCheckin)
const listDiaryFeedMock = vi.mocked(listDiaryFeed)
const getMyBookingsMock = vi.mocked(getMyBookings)
const skipCheckinMock = vi.mocked(skipCheckin)
const getPracticeMock = vi.mocked(getPractice)

// -- the pinned instant. Everything below is a literal against it.
const NOW = new Date('2026-07-20T12:00:00.000Z')
const NOW_MS = NOW.getTime()

/** Default: starts in one hour -- the check-in window is OPEN. */
function practice(overrides: Partial<PracticeResponse> = {}): PracticeResponse {
  return {
    id: 'p1',
    master_id: 'm1',
    master_name: 'Мастер Аня',
    practice_type: 'live',
    status: 'scheduled',
    title: 'Утренняя практика',
    description: null,
    scheduled_at: '2026-07-20T13:00:00.000Z',
    duration_minutes: 60,
    timezone: 'UTC',
    max_participants: 10,
    current_participants: 3,
    parent_practice_id: null,
    is_free: false,
    price_cents: 2500,
    currency: 'EUR',
    direction: null,
    difficulty: null,
    ...overrides,
  } as PracticeResponse
}

// SW4: the viewer's profile timezone, distinct from every fixture's own
// practice.timezone (default 'UTC') -- proves formattedDate reads the
// VIEWER's tz, not the practice's own.
const VIEWER_TZ = 'Europe/Moscow' // UTC+3

function user(overrides: Partial<UserResponse> = {}): UserResponse {
  return {
    id: 'u1',
    telegram_id: 1,
    role: 'user',
    first_name: 'Аня',
    last_name: null,
    avatar_url: null,
    timezone: VIEWER_TZ,
    language: 'ru',
    is_active: true,
    balance_cents: 0,
    created_at: '2026-01-01T00:00:00Z',
    last_login_at: null,
    onboarding_completed: true,
    master_onboarding_completed: false,
    phone: null,
    bio: null,
    email: null,
    has_password: false,
    role_switch: null,
    birth_date: null,
    request_topic_ids: [],
    request_text: null,
    ...overrides,
  }
}

function booking(
  overrides: Partial<BookingWithPracticeResponse> = {},
): BookingWithPracticeResponse {
  return {
    id: 'b1',
    practice_id: 'p1',
    user_id: 'u1',
    status: 'confirmed',
    purchase_id: null,
    cancelled_at: null,
    cancellation_reason: null,
    joined_at: null,
    left_at: null,
    checkin_skipped: false,
    created_at: '2026-07-01T00:00:00.000Z',
    updated_at: null,
    has_feedback: false,
    has_checkin: false,
    has_reflection: false,
    ...overrides,
    practice: {
      id: 'p1',
      title: 'Утренняя практика',
      practice_type: 'live',
      status: 'scheduled',
      scheduled_at: '2026-07-20T13:00:00.000Z',
      duration_minutes: 60,
      timezone: 'UTC',
      master_id: 'm1',
      master_name: 'Мастер Аня',
      direction: null,
      is_free: false,
      price_cents: 2500,
      currency: 'EUR',
    },
  } as BookingWithPracticeResponse
}

function bookingsPage(items: BookingWithPracticeResponse[]) {
  return { items, total: items.length, limit: 20, offset: 0 }
}

let app: App | null = null
let host: HTMLElement | null = null
let pinia: Pinia

function mount(): void {
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp(CheckinView).use(createTestI18n())
  app.use(pinia).use(PiniaColada, coladaOptions)
  app.mount(host)
}

/** Write the bookings list straight into the Colada entry the screen reads (as a refetch would). */
function setBookingsList(items: BookingWithPracticeResponse[]): void {
  useQueryCache(pinia).setQueryData(keys.bookings.list(), {
    pages: [bookingsPage(items)],
    pageParams: [0],
  })
}

async function flush(): Promise<void> {
  for (let i = 0; i < 10; i++) await nextTick()
}

function text(): string {
  return host?.textContent ?? ''
}

function button(label: string): HTMLButtonElement | undefined {
  return Array.from(host?.querySelectorAll('button') ?? []).find((b) =>
    b.textContent?.includes(label),
  )
}

/** The primary submit. Only rendered on the FORM half of FormShell's v-if. */
function submitBtn(): HTMLButtonElement | undefined {
  return button('Отправить')
}

/** Scoped read (SC-14b): 'Check-in' also appears in the header back-label. */
function disabledHint(): string {
  return host?.querySelector('.form-shell__disabled-hint')?.textContent?.trim() ?? ''
}

/** Scoped read (SC-14b): the success title, not any 'Check-in' on the page. */
function successTitle(): string {
  return host?.querySelector('.result-screen__title')?.textContent?.trim() ?? ''
}

function typeComment(value: string): void {
  const ta = host?.querySelector('textarea') as HTMLTextAreaElement
  ta.value = value
  ta.dispatchEvent(new Event('input'))
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  pinia = createPinia()
  setActivePinia(pinia)
  useAuthStore().user = user()
  routeParams.practiceId = 'p1'
  voiceGate.llm = true
  voiceGate.layouts = {}

  getPracticeMock.mockReset().mockResolvedValue(practice())
  getMyBookingsMock.mockReset().mockResolvedValue(bookingsPage([booking()]))
  upsertCheckinMock.mockReset().mockResolvedValue({ id: 'c1' } as never)
  listDiaryFeedMock.mockReset().mockResolvedValue({ items: [], next_cursor: null } as never)
  skipCheckinMock.mockReset().mockResolvedValue({ id: 'b1' } as never)
  push.mockReset()
  toastError.mockReset()
  settingsAnswer.get = () => Promise.reject(new Error('no settings'))
  toastInfo.mockReset()
})

afterEach(() => {
  app?.unmount()
  host?.remove()
  app = null
  host = null
  vi.useRealTimers()
  vi.clearAllMocks()
  // No overlay purge: nothing in this tree teleports to document.body. See the
  // "TRAPS ABSENT" note in the banner -- this omission is deliberate, not missed.
})

/** The unfiltered diary feed held in the cache, as a visit to the diary leaves it. */
function seedDiaryFeed(): void {
  setInfiniteQueryData(useQueryCache(), keys.diary.feed({}), {
    pages: [{ items: [], next_cursor: null }],
    pageParams: [null],
  })
}

describe('CheckinView', () => {
  describe('state ladder', () => {
    it('loading: shows the practice loader while the practice is in flight', async () => {
      getPracticeMock.mockReturnValue(new Promise(() => {}))
      mount()
      await flush()

      expect(host?.querySelector('.form-shell__loader')).not.toBeNull()
      expect(host?.querySelector('.hero-card')).toBeNull()
    })

    it('the form still RENDERS while the practice is in flight, but submit is held (№444)', async () => {
      // Half of this survived №444 and half of it was inverted, deliberately.
      //
      // The form is still fillable -- the check-in is about the USER's state and
      // the practiceId comes from the route, not the fetch, so blanking it behind
      // a slow catalog request would be the bug.
      //
      // But submit is now HELD while the start time is unknown, because
      // windowClosed fails CLOSED (.vue:130). The button is disabled here because
      // we do not KNOW the window, not because it is shut -- which is exactly why
      // the hint must stay empty (see below). It re-enables the moment the
      // practice lands.
      getPracticeMock.mockReturnValue(new Promise(() => {}))
      mount()
      await flush()

      expect(text()).toContain('Как вы себя чувствуете?')
      expect(submitBtn()).toBeDefined()
      expect(submitBtn()?.disabled).toBe(true)
    })

    it('while loading, the disabled button does NOT claim the practice already started', async () => {
      // The hint is gated on `practice` (.vue:22). Without that gate, failing
      // closed would make the screen assert the window-closed hint
      // (i18n:user.screens.checkin.windowClosedHint) about a practice it has
      // not even loaded -- trading a live button for a confident lie.
      // Disabled-and-silent is the honest state.
      getPracticeMock.mockReturnValue(new Promise(() => {}))
      mount()
      await flush()

      expect(submitBtn()?.disabled).toBe(true)
      expect(disabledHint()).toBe('')
    })

    it('a loaded practice inside the window RE-ENABLES submit (the fail-closed default lifts)', async () => {
      // The non-vacuous other side: if windowClosed simply returned true forever,
      // every test above would still pass. This is what proves the default lifts.
      getPracticeMock.mockResolvedValue(practice())
      mount()
      await flush()

      expect(submitBtn()?.disabled).toBe(false)
      expect(disabledHint()).toBe('')
    })

    it('content: renders the practice the store actually holds', async () => {
      getPracticeMock.mockResolvedValue(
        practice({ title: 'Вечерняя йога (эфир)', master_name: 'Мастер Лена' }),
      )
      mount()
      await flush()

      // cleanPracticeTitle strips the live-broadcast title suffix (FormShell.vue:172).
      expect(host?.querySelector('.hero-card__title')?.textContent?.trim()).toBe('Вечерняя йога')
      expect(text()).toContain('Мастер Лена')
    })

    it("SW4: the date is rendered in the VIEWER's timezone, not the practice's own", async () => {
      // formatDate(scheduled_at, viewerTz.value) -- .vue:153-154 (PROMPT №577
      // fix), matching PracticeDetailView/EntryView, this flow's siblings. The
      // fixture's practice.timezone (America/New_York, UTC-4 in July) is
      // deliberately DIFFERENT from the viewer's profile tz (Europe/Moscow,
      // UTC+3, set in beforeEach) so the two branches render different
      // HH:MM -- 13:00 UTC is "09:00" in the practice's own tz (the OLD buggy
      // value) but "16:00" in the viewer's (the correct one). Split into two
      // toContain so an ICU separator change between Node builds cannot break
      // a test that is really about the timezone and the instant.
      getPracticeMock.mockResolvedValue(
        practice({ scheduled_at: '2026-07-20T13:00:00.000Z', timezone: 'America/New_York' }),
      )
      mount()
      await flush()

      expect(text()).toContain('20 июля')
      expect(text()).toContain('16:00')
      expect(text()).not.toContain('09:00')
    })

    it('does NOT re-fetch a practice the store already holds', async () => {
      // .vue:201 -- arriving from the detail card, `selected` is already this
      // practice. Re-fetching would be a wasted request on every check-in tap.
      const store = usePracticesStore()
      store.selected = practice({ title: 'Уже загружена' })
      mount()
      await flush()

      expect(getPracticeMock).not.toHaveBeenCalled()
      expect(host?.querySelector('.hero-card__title')?.textContent?.trim()).toBe('Уже загружена')
    })

    it('fetches the practice on a cold deep-link', async () => {
      mount()
      await flush()

      expect(getPracticeMock).toHaveBeenCalledWith('p1')
    })
  })

  // ===========================================================================
  // GATE 1 -- windowClosed (.vue:119, :137). Both sides of the boundary.
  // ===========================================================================
  describe('the check-in window', () => {
    it('OPEN: an hour before the start, submit is live and no hint is shown', async () => {
      getPracticeMock.mockResolvedValue(practice({ scheduled_at: '2026-07-20T13:00:00.000Z' }))
      mount()
      await flush()

      expect(submitBtn()?.disabled).toBe(false)
      expect(disabledHint()).toBe('')
    })

    it('CLOSED: one millisecond after the start, submit is dead and says why', async () => {
      getPracticeMock.mockResolvedValue(practice({ scheduled_at: '2026-07-20T11:59:59.999Z' }))
      mount()
      await flush()

      expect(submitBtn()?.disabled).toBe(true)
      expect(disabledHint()).toBe('Check-in закрыт — практика уже началась')
    })

    it('the boundary is STRICTLY greater: at the exact start instant the window is still OPEN', async () => {
      // `nowMs.value > new Date(s).getTime()` (.vue:122). A `>=` here would slam
      // the door on the user who taps at exactly the scheduled second, and the
      // backend's own window is inclusive of the start.
      getPracticeMock.mockResolvedValue(practice({ scheduled_at: '2026-07-20T12:00:00.000Z' }))
      mount()
      await flush()

      expect(submitBtn()?.disabled).toBe(false)
      expect(disabledHint()).toBe('')
    })

    it('CLOSED: the POST never leaves -- the disabled button swallows the tap', async () => {
      getPracticeMock.mockResolvedValue(practice({ scheduled_at: '2026-07-20T11:00:00.000Z' }))
      mount()
      await flush()

      // SC-15: pin the positive first -- the form IS up and the button IS there,
      // so `not.toHaveBeenCalled()` cannot pass on an empty mount.
      const btn = submitBtn()
      expect(btn).toBeDefined()
      expect(btn?.disabled).toBe(true)

      btn?.click()
      await flush()

      expect(upsertCheckinMock).not.toHaveBeenCalled()
    })

    it('the .vue:137 windowClosed guard holds the TICK RACE, where the disabled attribute cannot', async () => {
      // THE reason the guard at .vue:137 exists, and the only way to reach it.
      // The user opens the form with 30s to go, sits there, the practice starts.
      // The 60s interval (.vue:211) fires and moves `nowMs` -- but Vue's
      // re-render is queued as a microtask, so for one frame the button in the
      // DOM is still enabled. The tap lands in that frame.
      getPracticeMock.mockResolvedValue(practice({ scheduled_at: '2026-07-20T12:00:30.000Z' }))
      mount()
      await flush()
      expect(submitBtn()?.disabled).toBe(false)

      // The wall clock moves past the start, then the interval fires
      // SYNCHRONOUSLY -- no await, so nothing has repainted.
      vi.setSystemTime(new Date(NOW_MS + 90_000))
      vi.advanceTimersByTime(60_000)

      // Self-proving: if this were already true we would be testing the disabled
      // attribute again (SC-17) and the guard below would never be reached.
      const btn = submitBtn()
      expect(btn?.disabled).toBe(false)

      btn?.click()
      await flush()

      expect(upsertCheckinMock).not.toHaveBeenCalled()
      // ...and the repaint that follows does close the door properly.
      expect(submitBtn()?.disabled).toBe(true)
      expect(disabledHint()).toBe('Check-in закрыт — практика уже началась')
    })

    it('a FAILED practice load renders the error rung with the generic fallback (no code set), not a form (№444)', async () => {
      // Both halves of the ruling, and they are halves: the rung alone would leave
      // the button live while loading, and failing closed alone would leave a dead
      // button and a mystery. Previously this pinned the opposite -- no rung at all
      // (FormShell had no error state and .vue never read selectedError) and submit
      // live with the window unknown.
      // B8 (PROMPT №747): no third arg means code defaults to 'unknown' --
      // unmapped, lands on practices.ts's own fallback
      // (i18n:practice.loadFailed), which happens to read identically to this
      // screen's own static title -- both now render, one static and one dynamic.
      getPracticeMock.mockRejectedValue(new ApiResponseError(404, 'Практика не найдена'))
      mount()
      await flush()

      // The rung is there and carries the generic fallback, not the raw detail.
      expect(text()).toContain('Не удалось загрузить практику')
      // ...and the form is gone rather than offered for a POST that cannot land.
      expect(text()).not.toContain('Как вы себя чувствуется?')
      expect(submitBtn()).toBeUndefined()
      expect(host?.querySelector('.hero-card')).toBeNull()
      expect(host?.querySelector('.form-shell__loader')).toBeNull()
    })

    it('the error rung is not a dead end -- «Повторить» re-fetches', async () => {
      // A dead-end error state was its own bug class in this repo (11 of them,
      // fixed in 22dc824). Not adding a twelfth.
      getPracticeMock.mockRejectedValue(new ApiResponseError(404, 'Практика не найдена'))
      mount()
      await flush()
      getPracticeMock.mockClear()

      const retry = Array.from(host?.querySelectorAll('button') ?? []).find((b) =>
        b.textContent?.includes('Повторить'),
      )
      expect(retry).toBeDefined()
      retry?.click()
      await flush()

      expect(getPracticeMock).toHaveBeenCalledWith('p1')
    })

    it('an UNKNOWN start time now fails CLOSED -- no data, no submit (№444)', async () => {
      // `if (!s) return true` (.vue:130). Driven through the store directly so the
      // window gate is proven on its own, independently of the error rung above --
      // otherwise the rung hiding the button would be doing all the work and this
      // would prove nothing about windowClosed.
      getPracticeMock.mockResolvedValue(practice())
      mount()
      await flush()
      expect(submitBtn()?.disabled).toBe(false)

      usePracticesStore().selected = null
      await flush()

      expect(submitBtn()?.disabled).toBe(true)
      expect(disabledHint()).toBe('')
    })
  })

  // ===========================================================================
  // GATE 2 -- alreadyCheckedIn (.vue:128, :137). A UI gate over a PERMISSIVE api:
  // upsertCheckin is an upsert and would accept a second call, overwriting the
  // recorded mood/comment (api/diary.ts:50-55). So the backend will not catch a
  // bug here and these tests are the only thing holding the gate.
  // ===========================================================================
  describe('one check-in per booking', () => {
    it('an existing check-in replaces the FORM with the success screen at mount', async () => {
      getMyBookingsMock.mockResolvedValue(bookingsPage([booking({ has_checkin: true })]))
      mount()
      await flush()

      expect(successTitle()).toBe('Check-in отправлен')
      expect(submitBtn()).toBeUndefined()
      expect(text()).not.toContain('Как вы себя чувствуете?')
    })

    it('a FAILED bookings list shows the error rung, not a form that could overwrite a check-in (FE-242)', async () => {
      getMyBookingsMock.mockRejectedValueOnce(new ApiResponseError(500, 'boom'))
      mount()
      await flush()

      expect(text()).toContain('Ошибка загрузки')
      expect(submitBtn()).toBeUndefined()

      getMyBookingsMock.mockResolvedValue(bookingsPage([booking({ has_checkin: false })]))
      button('Повторить')?.click()
      await flush()

      expect(submitBtn()).toBeDefined()
    })

    it('submit is held while the bookings list is in flight: has_checkin is unknown (FE-242)', async () => {
      getMyBookingsMock.mockReturnValue(new Promise(() => {}))
      mount()
      await flush()

      expect(submitBtn()?.disabled).toBe(true)
      expect(disabledHint()).toBe('')
    })

    it('a check-in on a DIFFERENT practice does not lock this one', async () => {
      // `alreadyCheckedIn` keys on practice_id (.vue:129). Matching on the wrong
      // field would lock a user out of every later check-in after their first.
      getMyBookingsMock.mockResolvedValue(
        bookingsPage([booking({ id: 'b9', practice_id: 'p_other', has_checkin: true })]),
      )
      mount()
      await flush()

      expect(successTitle()).toBe('')
      expect(submitBtn()).toBeDefined()
      expect(submitBtn()?.disabled).toBe(false)
    })

    it('a booking with has_checkin FALSE leaves the form up', async () => {
      getMyBookingsMock.mockResolvedValue(bookingsPage([booking({ has_checkin: false })]))
      mount()
      await flush()

      expect(text()).toContain('Как вы себя чувствуете?')
      expect(successTitle()).toBe('')
    })

    // FE-551: check-in sent, booking cancelled, booked again. The server keeps
    // the check-in on the cancelled row, and the new row has none.
    it('a check-in of a CANCELLED booking does not lock the new one', async () => {
      getPracticeMock.mockResolvedValue(practice({ is_booked: true }))
      getMyBookingsMock.mockResolvedValue(
        bookingsPage([
          booking({ id: 'b2' }),
          booking({ id: 'b1', status: 'cancelled', has_checkin: true }),
        ]),
      )
      mount()
      await flush()

      expect(successTitle()).toBe('')
      submitBtn()?.click()
      await flush()

      expect(upsertCheckinMock).toHaveBeenCalledWith('p1', { mood: 5, comment: null })
    })

    it('a list that does not hold the new booking yet keeps the form up', async () => {
      // A cached list read before the rebooking: the success screen it raised
      // here would stay after the refetch brought the new booking.
      const cancelled = booking({ id: 'b1', status: 'cancelled', has_checkin: true })
      getMyBookingsMock.mockResolvedValue(bookingsPage([cancelled]))
      mount()
      await flush()
      expect(successTitle()).toBe('')

      setBookingsList([booking({ id: 'b2' }), cancelled])
      await flush()

      expect(successTitle()).toBe('')
      expect(submitBtn()).toBeDefined()
    })

    it('a check-in landing AFTER mount swaps the form out (the .vue:196 watch)', async () => {
      mount()
      await flush()
      expect(submitBtn()).toBeDefined()

      // The bookings list refreshes from elsewhere (another device, the
      // dashboard) and now carries has_checkin.
      setBookingsList([booking({ has_checkin: true })])
      await flush()

      expect(successTitle()).toBe('Check-in отправлен')
      expect(submitBtn()).toBeUndefined()
    })

    it('the .vue:137 alreadyCheckedIn guard holds the race before the watch repaints', async () => {
      // Same shape as the tick race: the state flips, the watch is queued as a
      // microtask, and for one frame the form is still on screen. Without the
      // guard this tap would silently overwrite a check-in the user already
      // recorded -- the exact thing "one check-in per booking" forbids.
      mount()
      await flush()

      setBookingsList([booking({ has_checkin: true })])

      // No await: the watch has not run and the form is still mounted.
      const btn = submitBtn()
      expect(btn).toBeDefined()
      expect(btn?.disabled).toBe(false)

      btn?.click()
      await flush()

      expect(upsertCheckinMock).not.toHaveBeenCalled()
      expect(successTitle()).toBe('Check-in отправлен')
    })
  })

  // ===========================================================================
  // GATE 3 -- checkinSubmitting (.vue:137). Re-entry.
  // ===========================================================================
  describe('a booking beyond the first page of the list (FE-472)', () => {
    /** 25 bookings, 20 per page; this practice's one is the oldest. */
    function serve(mine: Partial<BookingWithPracticeResponse>, secondPage?: () => Promise<never>) {
      const others = Array.from({ length: 24 }, (_, i) =>
        booking({ id: `o${i}`, practice_id: `p-other-${i}` }),
      )
      const all = [...others, booking(mine)]
      getPracticeMock.mockResolvedValue(practice({ is_booked: true }))
      getMyBookingsMock.mockImplementation((_status, limit = 20, offset = 0) =>
        offset > 0 && secondPage
          ? secondPage()
          : Promise.resolve({ items: all.slice(offset, offset + limit), total: 25, limit, offset }),
      )
    }

    it('its existing check-in is found: the success screen, not the form again', async () => {
      serve({ has_checkin: true })
      mount()

      await vi.waitFor(() => expect(host?.querySelector('.result-screen__title')).not.toBeNull())
    })

    it('a page that FAILED leaves the question open: the error rung, not a form', async () => {
      serve({ has_checkin: true }, () => Promise.reject(new ApiResponseError(500, 'boom')))
      mount()

      await vi.waitFor(() => expect(text()).toContain('Повторить'))
      expect(host?.querySelector('.mood-slider, textarea')).toBeNull()
    })

    it('a loaded practice that is not booked requests no further pages', async () => {
      serve({})
      usePracticesStore().selected = practice({ is_booked: false })
      mount()
      await flush()
      await flush()

      expect(getMyBookingsMock).toHaveBeenCalledTimes(1)
    })

    it('the skip is persisted against it', async () => {
      serve({ id: 'b-old' })
      mount()
      await flush()
      await flush()
      button('Пропустить')?.click()

      await vi.waitFor(() => expect(skipCheckinMock).toHaveBeenCalledWith('b-old'))
    })
  })

  describe('re-entry', () => {
    it('two taps with NO repaint between them still send exactly ONE check-in', async () => {
      // SC-17: no `await` between the clicks. With one, VButton's
      // `:disabled="disabled || loading"` (VButton.vue:27) would have swallowed
      // the second tap and this test would be crediting the ref guard for the
      // DOM's work. `submitCheckin` flips checkinSubmitting SYNCHRONOUSLY before
      // its first await (diary.ts:71), so the ref really is the only defence in
      // this frame.
      let resolve!: (v: unknown) => void
      upsertCheckinMock.mockReturnValue(
        new Promise((r) => {
          resolve = r
        }) as never,
      )
      mount()
      await flush()

      const btn = submitBtn()
      expect(btn).toBeDefined()
      btn?.click()
      btn?.click()

      expect(upsertCheckinMock).toHaveBeenCalledTimes(1)

      resolve({ id: 'c1' })
      await flush()
    })

    it('the button also disables itself while the check-in is in flight', async () => {
      // The OTHER mechanism, asserted separately and attributed correctly
      // (SC-17): FormShell binds `:loading="submitting"` (FormShell.vue:112) to
      // diaryStore.checkinSubmitting, and VButton folds loading into disabled.
      // This is the DOM rung; the test above is the ref rung.
      let resolve!: (v: unknown) => void
      upsertCheckinMock.mockReturnValue(
        new Promise((r) => {
          resolve = r
        }) as never,
      )
      mount()
      await flush()

      expect(submitBtn()?.disabled).toBe(false)
      submitBtn()?.click()
      await flush()

      expect(submitBtn()?.disabled).toBe(true)

      resolve({ id: 'c1' })
      await flush()
    })
  })

  // ===========================================================================
  // The write itself.
  // ===========================================================================
  describe('submitting the check-in', () => {
    it('sends the DEFAULT mood and a null comment, and shows the success screen', async () => {
      // moodScore defaults to the EXACT 5, the neutral mood label
      // (i18n:mood.neutral, tz-mood-scale §2.4): a user who taps submit
      // without touching the scale sends 5 -- not a
      // card's click value (6) and not an empty body the backend would reject.
      mount()
      await flush()

      submitBtn()?.click()
      await flush()

      expect(upsertCheckinMock).toHaveBeenCalledTimes(1)
      expect(upsertCheckinMock).toHaveBeenCalledWith('p1', { mood: 5, comment: null })
      expect(successTitle()).toBe('Check-in отправлен')
      expect(text()).toContain('Ваше состояние записано, хорошей практики!')
    })

    it('sends the mood the SLIDER chose and the comment the user typed, trimmed', async () => {
      mount()
      await flush()

      // Tap the third card (the neutral mood label, i18n:mood.neutral) -> its
      // click value 6 (MoodSlider radios select the pair's TOP score, not a
      // zone centre).
      const cards = host?.querySelectorAll('.mood-slider__card')
      expect(cards?.length).toBe(5)
      ;(cards?.[2] as HTMLElement).click()
      typeComment('   Хорошо спал   ')
      await flush()

      submitBtn()?.click()
      await flush()

      expect(upsertCheckinMock).toHaveBeenCalledWith('p1', { mood: 6, comment: 'Хорошо спал' })
    })

    it('a whitespace-only comment is sent as null, not as blanks', async () => {
      // `comment.value.trim() || null` (.vue:141).
      mount()
      await flush()

      typeComment('    ')
      await flush()
      submitBtn()?.click()
      await flush()

      expect(upsertCheckinMock).toHaveBeenCalledWith('p1', { mood: 5, comment: null })
    })

    it('sends the check-in for the practice in the ROUTE, not the one in the store', async () => {
      // practiceId is read off route.params (.vue:101) and is what the POST is
      // keyed on. A store-sourced id would write the check-in to whichever
      // practice happened to be `selected`.
      routeParams.practiceId = 'p42'
      getPracticeMock.mockResolvedValue(practice({ id: 'p42' }))
      getMyBookingsMock.mockResolvedValue(bookingsPage([booking({ practice_id: 'p42' })]))
      mount()
      await flush()

      submitBtn()?.click()
      await flush()

      expect(upsertCheckinMock).toHaveBeenCalledWith('p42', { mood: 5, comment: null })
    })

    it('refreshes the bookings after a successful submit -- at the NETWORK, not just a spy', async () => {
      // FE-166: the submit marks the booking keys stale (diary store ->
      // invalidateAfter('submitCheckin')), and the list this screen holds
      // refetches. If that ever regresses, has_checkin stays stale and the
      // dashboard keeps offering a check-in the user already made. One GET at
      // mount, one after the submit.
      mount()
      await flush()
      expect(getMyBookingsMock).toHaveBeenCalledTimes(1)

      submitBtn()?.click()
      await flush()

      expect(getMyBookingsMock).toHaveBeenCalledTimes(2)
    })

    it('refreshes the diary feed too -- the check-in is a timeline event', async () => {
      // submitCheckin -> diaryFeedChanged -> the feed's first page reloaded.
      // Verified one level down rather than from the .vue comment.
      mount()
      await flush()
      expect(listDiaryFeedMock).not.toHaveBeenCalled()

      // The diary as a visit left it: the submit reloads its first page
      // (composables/queries/diary.ts, diaryFeedChanged).
      seedDiaryFeed()
      submitBtn()?.click()
      await flush()

      expect(listDiaryFeedMock).toHaveBeenCalledTimes(1)
    })

    it('a FAILED feed refresh does not fail the check-in -- the POST already landed', async () => {
      // Promise.allSettled (diary.ts:235). The write succeeded server-side;
      // telling the user it failed would push them into a duplicate submit.
      listDiaryFeedMock.mockRejectedValue(new ApiResponseError(500, 'Лента недоступна'))
      mount()
      await flush()

      submitBtn()?.click()
      await flush()

      expect(successTitle()).toBe('Check-in отправлен')
      expect(toastError).not.toHaveBeenCalled()
    })

    it('a FAILED submit falls back to the generic message (no code set) and never claims success', async () => {
      // B8 (PROMPT №747): extractApiError no longer reads e.detail at all.
      // No third arg means code defaults to 'unknown' -- unmapped, and
      // closedPracticeMessage() (.vue:192-206, its own small point-branch
      // table for blocked_by_master/not_a_student/not_in_audience) also
      // returns null for 'unknown', so this falls through to
      // diaryStore.submitCheckin's own fallback
      // (i18n:storeErrors.diary.sendCheckin, stores/diary.ts).
      upsertCheckinMock.mockRejectedValue(new ApiResponseError(400, 'Check-in window has closed'))
      mount()
      await flush()

      submitBtn()?.click()
      await flush()

      expect(toastError).toHaveBeenCalledWith('Не удалось отправить check-in')
      expect(successTitle()).toBe('')
      expect(text()).toContain('Как вы себя чувствуете?')
    })

    it('a FAILED submit does NOT refresh the bookings -- nothing changed', async () => {
      upsertCheckinMock.mockRejectedValue(new ApiResponseError(400, 'Check-in window has closed'))
      mount()
      await flush()
      expect(getMyBookingsMock).toHaveBeenCalledTimes(1)

      submitBtn()?.click()
      await flush()

      expect(getMyBookingsMock).toHaveBeenCalledTimes(1)
    })

    it("a non-API failure falls back to the store's own message", async () => {
      upsertCheckinMock.mockRejectedValue(new TypeError('boom'))
      mount()
      await flush()

      submitBtn()?.click()
      await flush()

      expect(toastError).toHaveBeenCalledWith('Не удалось отправить check-in')
      expect(successTitle()).toBe('')
    })

    // BE-92: the backend's check-in refusals carry their own codes now --
    // each reaches the screen as its own phrase from ERROR_MESSAGES, none of
    // them as the generic not-found (i18n:errors.not_found) or bad-request
    // (i18n:errors.bad_request) phrases they used to fall back to.
    describe('honest check-in codes (BE-92)', () => {
      it.each([
        [404, 'no_active_booking', 'У вас нет подтверждённой брони на эту практику'],
        [400, 'checkin_window_closed', 'Check-in закрыт — практика уже началась'],
        // The number is the frontend mirror of the backend window, not a literal.
        [
          400,
          'checkin_window_not_open',
          `Check-in на практику откроется за ${APP_SETTINGS_START.checkin_window_hours} ч до старта`,
        ],
      ])('%s %s shows its own phrase', async (status, code, phrase) => {
        upsertCheckinMock.mockRejectedValue(new ApiResponseError(status, 'English detail', code))
        mount()
        await flush()

        submitBtn()?.click()
        // A refusal that names the window asks for it first (FE-436).
        await vi.waitFor(() => expect(toastError).toHaveBeenCalledWith(phrase))

        expect(toastError).not.toHaveBeenCalledWith('Запрошенный ресурс не найден')
        expect(toastError).not.toHaveBeenCalledWith('Некорректный запрос')
        expect(successTitle()).toBe('')
      })

      // FE-436: the window is the instance's setting. The refusal asks for it,
      // whatever screen sent the check-in.
      const refuseTooEarly = async (): Promise<void> => {
        upsertCheckinMock.mockRejectedValue(
          new ApiResponseError(400, 'English detail', 'checkin_window_not_open'),
        )
        mount()
        await flush()
        submitBtn()?.click()
        await flush()
      }

      it('names the window the server answers at the refusal', async () => {
        settingsAnswer.get = () =>
          Promise.resolve({ ...APP_SETTINGS_START, checkin_window_hours: 6 })

        await refuseTooEarly()

        await vi.waitFor(() =>
          expect(toastError).toHaveBeenCalledWith(
            'Check-in на практику откроется за 6 ч до старта',
          ),
        )
      })

      it('does not wait for a settings request that hangs', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true })
        settingsAnswer.get = () => new Promise(() => {})

        await refuseTooEarly()
        expect(toastError).not.toHaveBeenCalled()
        await vi.advanceTimersByTimeAsync(3_000)

        expect(toastError).toHaveBeenCalledWith('Check-in на практику откроется за 24 ч до старта')
      })
    })

    // P5 (PROMPT №594): the audience/block gate on POST .../checkin
    // (upsert_checkin, audience_service.py) -- covers the retroactive case
    // (a booking made before the master narrowed the audience or blocked
    // this viewer). The store surfaces the machine `code`; the view maps it
    // to the app's own Russian message, composing the groups case from the
    // ALREADY-LOADED practice's own audience_group_names (no raw backend
    // string, no second round-trip).
    describe('the closed-practice gate (P5, PROMPT №594)', () => {
      it('blocked_by_master shows the exact copy', async () => {
        upsertCheckinMock.mockRejectedValue(
          new ApiResponseError(403, 'You are blocked', 'blocked_by_master'),
        )
        mount()
        await flush()

        submitBtn()?.click()
        await flush()

        expect(toastError).toHaveBeenCalledWith('Мастер ограничил вам доступ к этой практике')
      })

      it('not_a_student shows the exact copy', async () => {
        upsertCheckinMock.mockRejectedValue(
          new ApiResponseError(403, 'Students only', 'not_a_student'),
        )
        mount()
        await flush()

        submitBtn()?.click()
        await flush()

        expect(toastError).toHaveBeenCalledWith('Эта практика доступна только ученикам мастера')
      })

      it('not_in_audience composes the group name(s) from the loaded practice', async () => {
        getPracticeMock.mockResolvedValue(practice({ audience_group_names: ['VIP', 'Утро'] }))
        upsertCheckinMock.mockRejectedValue(
          new ApiResponseError(403, 'Not a group member', 'not_in_audience'),
        )
        mount()
        await flush()

        submitBtn()?.click()
        await flush()

        expect(toastError).toHaveBeenCalledWith('Вы не состоите в группе «VIP», «Утро»')
      })

      it('not_in_audience with no group names on the practice falls back to a generic phrasing', async () => {
        getPracticeMock.mockResolvedValue(practice({ audience_group_names: [] }))
        upsertCheckinMock.mockRejectedValue(
          new ApiResponseError(403, 'Not a group member', 'not_in_audience'),
        )
        mount()
        await flush()

        submitBtn()?.click()
        await flush()

        expect(toastError).toHaveBeenCalledWith(
          'Вы не состоите в группе, которой открыта эта практика',
        )
      })
    })

    it('the form is submittable again after a failure -- the ref is released', async () => {
      // `finally { checkinSubmitting.value = false }` (diary.ts:82). A guard
      // left latched would strand the user on a form that ignores every tap.
      upsertCheckinMock.mockRejectedValueOnce(new ApiResponseError(500, 'Сервер недоступен'))
      mount()
      await flush()

      submitBtn()?.click()
      await flush()
      expect(successTitle()).toBe('')

      upsertCheckinMock.mockResolvedValue({ id: 'c1' } as never)
      submitBtn()?.click()
      await flush()

      expect(upsertCheckinMock).toHaveBeenCalledTimes(2)
      expect(successTitle()).toBe('Check-in отправлен')
    })
  })

  // ===========================================================================
  // Skip / navigation.
  // ===========================================================================
  describe('skipping', () => {
    it('persists the skip against the BOOKING id, dismisses it locally, and leaves', async () => {
      // .vue:169-171 looks the booking up by practice_id and sends
      // booking.id -- two different ids one line apart. Sending the practiceId
      // here would 404 (or worse, hit another resource) while the optimistic
      // dismiss still made it look like it worked.
      getMyBookingsMock.mockResolvedValue(bookingsPage([booking({ id: 'b77', practice_id: 'p1' })]))
      mount()
      await flush()

      button('Пропустить')?.click()
      await flush()

      expect(skipCheckinMock).toHaveBeenCalledWith('b77')
      expect(useBookingsStore().dismissedCheckins).toContain('p1')
      expect(toastInfo).toHaveBeenCalledWith('Check-in пропущен')
      expect(push).toHaveBeenCalledWith({ name: 'user-dashboard' })
    })

    it('with no booking loaded, the skip still dismisses and navigates -- and calls no endpoint', async () => {
      // .vue:170 `if (booking)`. Fire-and-forget by design: the session dismiss
      // and the navigation must not depend on the list having loaded.
      getMyBookingsMock.mockResolvedValue(bookingsPage([]))
      mount()
      await flush()

      expect(button('Пропустить')).toBeDefined()
      button('Пропустить')?.click()
      await flush()

      expect(skipCheckinMock).not.toHaveBeenCalled()
      expect(useBookingsStore().dismissedCheckins).toContain('p1')
      expect(push).toHaveBeenCalledWith({ name: 'user-dashboard' })
    })

    it('a CANCELLED booking is not the one to skip', async () => {
      getMyBookingsMock.mockResolvedValue(bookingsPage([booking({ status: 'cancelled' })]))
      mount()
      await flush()

      button('Пропустить')?.click()
      await flush()

      expect(skipCheckinMock).not.toHaveBeenCalled()
    })
  })

  describe('voice dictation in the comment (FE-305)', () => {
    it('alt layout and llm on: the comment plate carries the mic disc inside it', async () => {
      voiceGate.layouts = { checkin: 'alt' }
      mount()
      await flush()

      const mic = host?.querySelector('[data-testid="voice-mic"]')
      expect(mic).not.toBeNull()
      // The disc sits in the field's own row: the plate, not a band beside the form.
      expect(host?.querySelector('.v-textarea__row')?.contains(mic ?? null)).toBe(true)
      expect(host?.querySelector('textarea')?.getAttribute('maxlength')).toBe('1000')
    })

    it('classic layout (the core, a package without the field): the plain field, no mic, llm on or not', async () => {
      mount()
      await flush()

      expect(host?.querySelector('[data-testid="voice-mic"]')).toBeNull()
      const field = host?.querySelector('textarea')
      expect(field).not.toBeNull()
      expect(field?.getAttribute('rows')).toBe('3')
      expect(field?.getAttribute('maxlength')).toBe('1000')
    })

    it('alt layout but llm off (the instance without transcription): no mic, the plain field', async () => {
      voiceGate.layouts = { checkin: 'alt' }
      voiceGate.llm = false
      mount()
      await flush()

      expect(host?.querySelector('[data-testid="voice-mic"]')).toBeNull()
      expect(host?.querySelector('textarea')?.getAttribute('rows')).toBe('3')
    })

    it('typing still reaches the submitted comment on the alt layout', async () => {
      voiceGate.layouts = { checkin: 'alt' }
      mount()
      await flush()

      typeComment('  Спокойно  ')
      await flush()
      submitBtn()?.click()
      await flush()

      expect(upsertCheckinMock).toHaveBeenCalledTimes(1)
      expect(upsertCheckinMock.mock.calls[0]?.[1]).toMatchObject({ comment: 'Спокойно' })
    })
  })

  describe('plain skip button on the alt layout (FE-300)', () => {
    // The outlines are CSS (happy-dom has none): what the screen decides is the `plainSkip`
    // flag of the shell, and that the class its rule hangs on sits on the skip button.
    it('alt layout: the shell is plain-skip and the skip button carries the hook', async () => {
      voiceGate.layouts = { checkin: 'alt' }
      mount()
      await flush()

      expect(host?.querySelector('.form-shell')?.classList.contains('form-shell--plain-skip')).toBe(
        true,
      )
      const skip = host?.querySelector('.form-shell__skip')
      expect(skip?.tagName).toBe('BUTTON')
      expect(skip?.textContent?.trim()).toBe('Пропустить')
    })

    // The mode itself (another family, an unknown value) is read and tested in platform/layout.test.ts.
    it('classic layout: the shell is not plain-skip, the outline stays', async () => {
      mount()
      await flush()

      expect(host?.querySelector('.form-shell')?.classList.contains('form-shell--plain-skip')).toBe(
        false,
      )
    })
  })

  describe('mood thumb on the alt layout (FE-332)', () => {
    // The geometry is the browser's; what the screen decides is whether the slider centres the
    // neutral pair, and the thumb's percent shows it.
    const thumbLeft = (): string =>
      (host?.querySelector('.mood-slider__thumb') as HTMLElement | null)?.style.left ?? ''

    it('alt layout: the default 5 rests on the middle of the track', async () => {
      voiceGate.layouts = { checkin: 'alt' }
      mount()
      await flush()

      expect(thumbLeft()).toBe('50%')
    })

    it('classic layout: the thumb stays on the linear scale', async () => {
      mount()
      await flush()

      expect(parseFloat(thumbLeft())).toBeCloseTo(44.44, 1)
    })
  })

  describe('navigation', () => {
    it('back goes to the DASHBOARD, never router.back()', async () => {
      // .vue:177-182: router.back() here bounced the user into the detail card,
      // which itself calls router.back() -- a check-in <-> detail loop.
      mount()
      await flush()

      const backBtn = host?.querySelector('.v-back') as HTMLElement
      expect(backBtn).not.toBeNull()
      backBtn.click()
      await flush()

      expect(push).toHaveBeenCalledWith({ name: 'user-dashboard' })
    })

    it('«Начать практику» goes to the live screen for THIS practice', async () => {
      routeParams.practiceId = 'p42'
      getPracticeMock.mockResolvedValue(practice({ id: 'p42' }))
      getMyBookingsMock.mockResolvedValue(
        bookingsPage([booking({ practice_id: 'p42', has_checkin: true })]),
      )
      mount()
      await flush()

      expect(successTitle()).toBe('Check-in отправлен')
      button('Начать практику')?.click()
      await flush()

      expect(push).toHaveBeenCalledWith({ name: 'practice-live', params: { practiceId: 'p42' } })
    })

    it('«На главную» goes to the dashboard', async () => {
      getMyBookingsMock.mockResolvedValue(bookingsPage([booking({ has_checkin: true })]))
      mount()
      await flush()

      button('На главную')?.click()
      await flush()

      expect(push).toHaveBeenCalledWith({ name: 'user-dashboard' })
    })
  })

  // NOT COVERED, deliberately -- limits of this file's seams, stated rather than
  // faked:
  //
  // 1. platform.hapticFeedback('medium') on a successful submit (.vue:146). It
  //    is wrapped in a bare try/catch with a silent fallback and returns
  //    nothing, so on the standalone platform this mount resolves to it is a
  //    no-op with no observable effect. Proving it fired would mean mocking
  //    @/platform purely to assert the mock (SC-02) -- the call has no product
  //    behaviour behind it to assert instead.
  //
  // 2. The 60s interval's normal duty cycle -- re-reading the clock every minute
  //    for the whole time the user sits on the form. The ONE frame that matters
  //    (the tick that closes the window, and the guard behind it) IS covered
  //    above; what is not covered is that it keeps ticking indefinitely, or that
  //    clearInterval on unmount (.vue:216-218) actually stops it. happy-dom
  //    plus fake timers can show the handle is cleared, but not that a leaked
  //    interval would cost anything, so the assertion would be circular.
  //
  // 3. [CLOSED in №444] There used to be no error rung to test -- the screen never
  //    read practicesStore.selectedError and FormShell had no error state, so a
  //    failed deep link rendered a live form for a POST the backend would refuse.
  //    Both halves are now covered above: the rung (with the real message and a
  //    working retry button (i18n:common.retry)), and windowClosed failing CLOSED.
})
