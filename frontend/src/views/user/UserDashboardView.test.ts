// =============================================================================
// VELO Frontend -- UserDashboardView Screen Tests (probekit-screen-test v1.9)
// =============================================================================
//
// The user's main screen (rank #1 of the untested user queue, 590 lines). Three
// independent alert banners, a live-aware nearest-practice list, and a progress/
// AI-summary pair -- all derived from two data seams into one screen with no
// state of its own beyond a 60s clock ref.
//
// PATTERN: hybrid, but NOT the skill's canonical Pattern C (store + local
// FORM) -- this is query-backed DATA (bookings, via the REAL Colada cache, FE-166)
// alongside a SECOND, independently-fetched local-ref DATA half (`stats`, a
// direct getMyStats() call in the screen's own onMounted, .vue:230,422-428).
// Both halves route through the SAME module, @/api/bookings, which is why one
// `vi.mock('@/api/bookings')` seams everything -- but the skill's warning still
// applies in a different shape here: the module exports THREE independent
// functions (getMyBookings, getUpcomingBookings, getMyStats) and mocking one
// while forgetting another does not throw, it silently returns `undefined` from
// an unconfigured vi.fn() auto-mock. `await undefined` resolves to `undefined`,
// stats.value ends up undefined, and attendedCount's `?? 0` fallback renders
// the SAME "0" a real empty stats payload would -- a forgotten mock and a
// genuine zero are indistinguishable on screen. Every test below that reads a
// non-zero stat value is therefore proof the seam is read, not just defaulted.
//
// A THIRD trap: there are TWO booking lists. The upcoming query
// (getUpcomingBookings: confirmed + not-ended, scheduled_at ASC) feeds the
// nearest-practice section, while the bookings list (getMyBookings: a
// created_at-ordered PAGINATED page) used to feed the check-in banner as well -- which is exactly the
// FE-56 bug: the page's first in-window item could be a LATER practice, so
// the banner offered check-in for the wrong session while a sooner one sat
// in the nearest list. [FE-56] the banner now picks from the SAME upcoming
// source + candidate rule as the list (selectActionableBookings -- the
// UNCAPPED pool behind selectNearestBookings, so a >3-deep in-window stack
// cannot lose a check-in to the list's top-3 cap), and the dashboard no
// longer warms the page itself (every bookings-page screen fetches on its
// own mount). The banner fixtures below ride the up_* seam, and the bk_*
// DECOY is written INTO the bookings-list cache entry (the state the pre-fix
// banner read from, as another screen would have left it)
// so a wire-back to the page is a visibly wrong title/id, not an accidental
// pass.
//
// TIME IS PINNED to 2026-07-20T12:00:00Z with fake timers -- this screen reads
// the wall clock in FOUR places that decide what renders: the reactive `now`
// ref + 60s setInterval (.vue:225-226,459-461) driving isInCheckinWindow/
// isLiveNow; and formatDateShort internally
// compare against `new Date()` for the relative day labels
// (i18n:common.today / i18n:common.tomorrow; utils/format.ts:67,176).
// All fixture datetimes are literals relative to that frozen instant.
//
// VIEWER TIMEZONE: the profile timezone is 'Europe/Moscow' (UTC+3), not 'UTC'
// -- every practice below is UTC, so a screen that silently defaulted to UTC
// instead of reading authStore.user.timezone (useViewerTimezone.ts:31) would
// still produce plausible-looking but WRONG times, and a UTC fixture could
// not have caught it. useViewerTimezone reads a REAL useAuthStore, set
// directly (.user = user()) rather than mocked -- .vue:390 only reads it, not
// @/api/users, so no third API module needs mocking for this.
//
// THE ERROR RUNG IS A TOAST, NOT INLINE (W15 fix, .vue:452-456) -- and the DOM
// does NOT distinguish it from the empty state: upcomingError only ever
// surfaces via toast.error() in onMounted's .then(); the template's v-else-if
// for "nothing upcoming" is driven purely by `nearestBookings.length === 0`,
// which is equally true whether the fetch returned [] on purpose or crashed and
// the store's catch block set `upcoming.value = []` (stores/bookings.ts:149).
// The "empty" and "error" tests below therefore assert the SAME DOM state and
// differ ONLY in whether toast.error fired and with what message -- that is
// the whole point of W15, and a test that checked only the DOM could not tell
// the two apart (exactly the bug W15 fixed).
//
// isInCheckinWindow / isInFeedbackWindow (composables/usePracticeWindows.ts)
// have NO existing unit test of their own (grepped: no usePracticeWindows.test.ts
// in the repo). [FE-13] this file used to exercise BOTH via three banners;
// the feedback/reflection banners are gone (notification-center move, FE-12),
// so only isInCheckinWindow's boundaries are still proven here, from both
// sides (in-window shows the banner, out-of-window does not), per the
// operator's explicit ask. isInFeedbackWindow has no boundary test in-repo
// again until FE-12's notification center needs it.
//
// v-if throughout (grepped: zero v-show in this template or its direct
// children -- Banner.vue, PracticeListCard.vue, VCard.vue, VStatCard.vue,
// VBadge.vue), so SC-14 does not apply and host.textContent is always exactly
// what is currently rendered.
//
// TRAP SURFACES CHECKED ABSENT (Step 4 -- proving absence, not just silence):
// grepped this screen and its direct children for Teleport/VBottomSheet/VModal
// (SC-13), window.location, navigator.clipboard, window.history.state,
// IntersectionObserver/ResizeObserver, scrollHeight, getComputedStyle,
// waitUntilReady, and formatMoney -- ZERO hits on every one. No overlay reap,
// no clipboard/location/history stubs, no NBSP-in-money guard needed. Intl's
// date/time formatters can still emit U+00A0 on some ICU builds, so norm() is
// kept anyway -- it costs nothing and the trap does not announce itself before
// it bites (velo-idiom §11, §4 pattern).
//
// PLATFORM MOCK uses a GETTER over a mutable module-scope object, not a bare
// literal (velo-idiom §5, precedent MasterDashboardView.test.ts:133-142) --
// `vi.mock` factories are hoisted above this file's consts, and stores/auth.ts
// imports @/platform eagerly (this screen does too, .vue:206), so a bare
// `openLink: openLinkSpy` reference would throw "Cannot access before
// initialization" the moment the .vue module (which imports the auth store
// transitively via useViewerTimezone) is imported.
//
// GUARD: user-dashboard has no PER-ROUTE beforeEnter of its own (grepped
// router/index.ts) -- role routing lives entirely in the root `roleRedirect`
// guard, already covered exhaustively by router/guards.test.ts. Not duplicated
// here; a screen test's job is the screen, and this route sits behind a guard
// this file does not own.
//
// No order dependence: every test mounts its own app + fresh Pinia; declaration
// order is execution order (no shuffle configured) but nothing here relies on it.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import { setActivePinia, createPinia, type Pinia } from 'pinia'
import { PiniaColada, useQueryCache } from '@pinia/colada'
import { coladaOptions } from '@/composables/queries/setup'
import { APP_SETTINGS_START } from '@/utils/appSettings'
import { keys } from '@/composables/queries/keys'
import { persistSlot } from '@/composables/queries/persist'
import { upcomingBookingsQuery } from '@/composables/queries/bookings'
import UserDashboardView from '@/views/user/UserDashboardView.vue'
import * as bookingsApi from '@/api/bookings'
import * as notificationsApi from '@/api/notifications'
import { useAuthStore } from '@/stores/auth'
import { useBookingsStore } from '@/stores/bookings'
import { ApiResponseError } from '@/api/client'
import { flushPersisted, setPersistOwner, writePersisted } from '@/composables/persistedCache'
import type {
  BookingWithPracticeResponse,
  PaginatedBookingsResponse,
  PracticeSummary,
  UserResponse,
  UserStatsResponse,
} from '@/api/types'

// FE-436: the instance's settings never answer unless a test makes them, so
// the start values hold.
const settingsAnswer = vi.hoisted(() => ({
  get: (): Promise<unknown> => new Promise(() => {}),
}))
vi.mock('@/api/settings', () => ({ getAppSettings: () => settingsAnswer.get() }))
// Auto-mock: every export becomes an unconfigured vi.fn() until .mockResolvedValue
// is set per-test. No non-function export needs preserving here (ApiResponseError
// lives in @/api/client, untouched -- imported directly below, real class).
vi.mock('@/api/bookings')

// The floating-header bell reads the unread badge query, which calls
// listNotifications on this screen's mount -- seam it like every API boundary.
vi.mock('@/api/notifications')

const push = vi.fn()
const back = vi.fn()
vi.mock('vue-router', () => ({
  useRouter: () => ({ push, back }),
}))

const toastError = vi.fn()
const toastInfo = vi.fn()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: toastError, info: toastInfo, success: vi.fn() }),
}))

// Getter over a mutable module-scope object -- see banner. TDZ-safe against
// stores/auth.ts's eager `import { platform } from '@/platform'`.
const platformState = { openLink: vi.fn() }
vi.mock('@/platform', () => ({
  platform: {
    name: 'standalone',
    get openLink() {
      return platformState.openLink
    },
    close: vi.fn(),
  },
}))

// -----------------------------------------------------------------------------
// The frozen instant + the viewer's (non-UTC) profile timezone
// -----------------------------------------------------------------------------

const NOW = new Date('2026-07-20T12:00:00Z')
const VIEWER_TZ = 'Europe/Moscow' // UTC+3, fixed (no DST) -- distinct from every fixture's UTC scheduled_at

// -----------------------------------------------------------------------------
// Fixtures
// -----------------------------------------------------------------------------

function user(overrides: Partial<UserResponse> = {}): UserResponse {
  return {
    id: 'user_1',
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

function practice(id: string, overrides: Partial<PracticeSummary> = {}): PracticeSummary {
  return {
    id,
    title: `Практика ${id}`,
    practice_type: 'live',
    status: 'scheduled',
    scheduled_at: '2026-07-25T10:00:00Z',
    duration_minutes: 60,
    timezone: 'UTC',
    master_id: 'master_1',
    master_name: 'Мастер',
    direction: null,
    is_free: false,
    price_cents: 1000,
    currency: 'EUR',
    ...overrides,
  }
}

function booking(
  id: string,
  overrides: Partial<BookingWithPracticeResponse> = {},
  practiceOverrides: Partial<PracticeSummary> = {},
): BookingWithPracticeResponse {
  return {
    id,
    practice_id: `pr_${id}`,
    user_id: 'user_1',
    status: 'confirmed',
    purchase_id: 'purchase_1',
    company_school_id: null,
    cancelled_at: null,
    cancellation_reason: null,
    joined_at: null,
    left_at: null,
    checkin_skipped: false,
    created_at: '2026-07-01T00:00:00Z',
    updated_at: null,
    has_feedback: false,
    has_checkin: false,
    has_reflection: false,
    entry_state: 'pending',
    ...overrides,
    practice: practice(`pr_${id}`, practiceOverrides),
  }
}

function page(
  items: BookingWithPracticeResponse[],
  total = items.length,
): PaginatedBookingsResponse {
  return { items, total, limit: 20, offset: 0 }
}

function stats(overrides: Partial<UserStatsResponse> = {}): UserStatsResponse {
  return { practices_attended: 7, hours_attended: 5.5, has_unread_messages: false, ...overrides }
}

// -- Nearest-practice fixtures (the upcoming query, getUpcomingBookings) --
// UP_LIVE: started 10 min ago, still running (ends 12:50Z) -> isLiveNow TRUE
// client-time, but backend practice.status stays 'scheduled' -- proves the
// badge (client-time) and the click-routing (backend status) are genuinely
// two different signals, not one relabeled.
const UP_LIVE = booking(
  'up_live',
  { status: 'confirmed' },
  {
    title: 'Утренняя практика (эфир)',
    scheduled_at: '2026-07-20T11:50:00Z',
    duration_minutes: 60,
    status: 'scheduled',
    is_free: false,
  },
)
// UP_SOON: tomorrow, free, its call still being made, already checked in -- exercises
// the free badge, the disabled way into the call, and [FE-47] the Check-in HIDDEN
// state (has_checkin true -> not rendered, not disabled) on ONE card.
const UP_SOON = booking(
  'up_soon',
  { status: 'confirmed', has_checkin: true },
  {
    title: 'Завтрашняя практика',
    scheduled_at: '2026-07-21T05:00:00Z',
    duration_minutes: 45,
    is_free: true,
  },
)

// -- Check-in banner fixtures (the upcoming query, getUpcomingBookings) --
// [FE-56] the banner's candidates are the SAME live-aware nearest selection as
// the list, so these ride the up_* seam too.
// UP_CHECKIN: 2h out -- inside the 24h check-in window, the SOONEST of the pair.
const UP_CHECKIN = booking(
  'up_checkin',
  { status: 'confirmed', has_checkin: false, checkin_skipped: false },
  { title: 'Вечерняя практика', scheduled_at: '2026-07-20T14:00:00Z', duration_minutes: 60 },
)
// UP_CHECKIN_LATER: 4h out -- also inside the window, but NOT the nearest.
const UP_CHECKIN_LATER = booking(
  'up_checkin_later',
  { status: 'confirmed', has_checkin: false, checkin_skipped: false },
  { title: 'Послеобеденная практика', scheduled_at: '2026-07-20T16:00:00Z', duration_minutes: 60 },
)
// UP_CHECKIN_OUT: +30h -- outside the 24h check-in window (window opens at
// scheduled-24h).
const UP_CHECKIN_OUT = booking(
  'up_checkin_out',
  { status: 'confirmed', has_checkin: false, checkin_skipped: false },
  { title: 'Далёкая практика', scheduled_at: '2026-07-21T18:00:00Z', duration_minutes: 60 },
)
// BK_PAGE_FIRST: the FIRST item of the paginated getMyBookings page -- the
// DECOY (see banner). Same 16:00 slot as UP_CHECKIN_LATER but a bk_* id: the
// pre-FE-56 banner searched that page unsorted-by-scheduled_at and would have
// picked exactly this one.
const BK_PAGE_FIRST = booking(
  'bk_page_first',
  { status: 'confirmed', has_checkin: false, checkin_skipped: false },
  { title: 'Поздняя практика', scheduled_at: '2026-07-20T16:00:00Z', duration_minutes: 60 },
)
// [FE-13] FEEDBACK_IN/FEEDBACK_OUT/REFLECT_IN/REFLECT_OUT fixtures removed
// together with the banners and their describe blocks.

// -----------------------------------------------------------------------------
// Mount
// -----------------------------------------------------------------------------

let app: App | null = null
let host: HTMLElement | null = null
let pinia: Pinia

// SAME pinia instance to setActivePinia AND app.use (SC-03) -- two instances
// means the test drives one cache while the screen renders another.

/** The Colada query cache of this test's pinia. */
function cache() {
  return useQueryCache(pinia)
}
function mount(): HTMLElement {
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp(UserDashboardView).use(createTestI18n())
  app.use(pinia).use(PiniaColada, coladaOptions)
  app.mount(host)
  return host
}

// COUNTED, not copied (velo-idiom §3, SC-08). INDEPENDENT chains fire at mount,
// none awaited by the caller:
//   the upcoming query + loadUpcoming's refresh().then(cb) -> await
//     getUpcomingBookings -> Colada's fetch settles the entry (then/catch/
//     finally) -> refresh's catch -> the .then() continuation, calling
//     toast.error when it applies -> re-render. A rejection walks the longest
//     path: ~12 microtasks, measured.
//   the stats query -> await getMyStats -> entry -> re-render.
// Rounded well up to 20 (over-counting is harmless, under-counting fails
// loudly -- velo-idiom §3).
async function flush(): Promise<void> {
  for (let i = 0; i < 20; i++) await nextTick()
}

// Intl can emit U+00A0/U+202F/U+2009 depending on ICU build (velo-idiom §11) --
// flattened defensively even though no money is formatted on this screen.
function norm(s: string | null | undefined): string {
  return (s ?? '').replace(/[\u00A0\u202F\u2009]/g, ' ')
}
function text(): string {
  return norm(host?.textContent)
}

function loader(): HTMLElement | null {
  return host?.querySelector('.dashboard__loader') ?? null
}
function emptyState(): HTMLElement | null {
  return host?.querySelector('.dashboard__empty') ?? null
}
function emptyCta(): HTMLButtonElement | undefined {
  return Array.from(emptyState()?.querySelectorAll<HTMLButtonElement>('button') ?? []).find(
    (b) => b.textContent?.trim() === 'Найти практику',
  )
}
function nearestBlocks(): HTMLElement[] {
  return Array.from(host?.querySelectorAll<HTMLElement>('.dashboard__nearest-item') ?? [])
}
function titleOf(b: HTMLElement): string {
  return norm(b.querySelector('.practice-list-card__title')?.textContent).trim()
}
function badgeOf(b: HTMLElement): string {
  return norm(b.querySelector('.v-badge')?.textContent).trim()
}
function whenOf(b: HTMLElement): string {
  return norm(b.querySelector('.practice-list-card__when')?.textContent).trim()
}
function durOf(b: HTMLElement): string {
  return norm(b.querySelector('.practice-list-card__dur')?.textContent).trim()
}
function cardOf(b: HTMLElement): HTMLElement {
  const card = b.querySelector<HTMLElement>('.practice-list-card')
  if (!card) throw new Error('the practice card did not render')
  return card
}
function actionIn(b: HTMLElement, label: string): HTMLButtonElement | undefined {
  return Array.from(
    b.querySelectorAll<HTMLButtonElement>('.dashboard__practice-actions button'),
  ).find((btn) => btn.textContent?.trim() === label)
}
function banners(): HTMLElement[] {
  return Array.from(host?.querySelectorAll<HTMLElement>('.banner') ?? [])
}
function bannerTitled(t: string): HTMLElement | undefined {
  return banners().find((b) => b.querySelector('.banner__title')?.textContent?.trim() === t)
}
function bannerBody(b: HTMLElement): string {
  return norm(b.querySelector('.banner__body')?.textContent).trim()
}
function statCard(label: string): HTMLElement {
  const card = Array.from(host?.querySelectorAll<HTMLElement>('.v-stat') ?? []).find(
    (c) => c.querySelector('.v-stat__label')?.textContent?.trim() === label,
  )
  if (!card) throw new Error(`no stat card labelled «${label}»`)
  return card
}
function statValue(label: string): string {
  return norm(statCard(label).querySelector('.v-stat__value')?.textContent).trim()
}

// -----------------------------------------------------------------------------

beforeEach(() => {
  settingsAnswer.get = () => new Promise(() => {})
  vi.useFakeTimers()
  vi.setSystemTime(NOW)

  pinia = createPinia()
  // Colada on this pinia before any test touches the cache (as app.ts installs
  // it before the first screen): the first-screen gate fills it pre-mount.
  createApp({}).use(pinia).use(PiniaColada, coladaOptions)
  setActivePinia(pinia)

  vi.mocked(bookingsApi.getMyBookings).mockReset().mockResolvedValue(page([]))
  vi.mocked(bookingsApi.getUpcomingBookings).mockReset().mockResolvedValue([])
  vi.mocked(bookingsApi.getMyStats).mockReset().mockResolvedValue(stats())
  vi.mocked(notificationsApi.listNotifications)
    .mockReset()
    .mockResolvedValue({ items: [], next_cursor: null, unread: 0 })

  useAuthStore().user = user()

  push.mockReset()
  back.mockReset()
  toastError.mockReset()
  toastInfo.mockReset()
  platformState.openLink.mockReset()
})

afterEach(() => {
  app?.unmount()
  host?.remove()
  app = null
  host = null

  // No teleport on this screen (see banner) -- purge kept unconditional and
  // idempotent anyway, per SC-13's own precedent, in case that ever changes.
  document.body.querySelectorAll('.v-sheet__overlay').forEach((el) => el.remove())
  document.body.querySelectorAll('.v-modal__overlay').forEach((el) => el.remove())

  vi.useRealTimers()
  vi.clearAllMocks()
})

/** `list[index]`, or a loud failure: the tests read the element, never a non-null assertion. */
function at<T>(list: readonly T[], index: number): T {
  const item = list[index]
  if (item === undefined) throw new Error(`no element at index ${index}`)
  return item
}

/** The value, or a loud failure naming what is missing. */
function must<T>(value: T | null | undefined, what: string): T {
  if (value === null || value === undefined) throw new Error(`${what} is missing`)
  return value
}

describe('UserDashboardView', () => {
  // ===========================================================================
  describe('nearest-practices ladder', () => {
    it('loading: shows the loader and nothing else while upcoming is in flight', async () => {
      vi.mocked(bookingsApi.getUpcomingBookings).mockReturnValue(new Promise(() => {}))
      mount()
      await flush()

      expect(loader()).not.toBeNull()
      expect(emptyState()).toBeNull()
      expect(nearestBlocks()).toHaveLength(0)
    })

    it('empty: a genuinely empty result shows the empty state and does NOT toast', async () => {
      vi.mocked(bookingsApi.getUpcomingBookings).mockResolvedValue([])
      mount()
      await flush()

      expect(loader()).toBeNull()
      expect(emptyState()).not.toBeNull()
      expect(text()).toContain('Нет предстоящих практик')
      expect(toastError).not.toHaveBeenCalled()
    })

    it('error: shows the load error with Retry, NOT the empty copy, and toasts the fallback (FE-242)', async () => {
      // B8 (PROMPT №747): an unmapped code lands on bookings.ts's own
      // fallback. (FE-192 gave 'service_unavailable' a phrase, so the
      // fixture names a code the catalog does not carry.)
      // FE-242 supersedes W15's "same DOM as empty": an error that reads as
      // "nothing upcoming" hides a practice the user may have booked.
      vi.mocked(bookingsApi.getUpcomingBookings).mockRejectedValueOnce(
        new ApiResponseError(503, 'Сервис бронирований недоступен', 'bookings_down'),
      )
      mount()
      await flush()

      expect(host?.querySelector('[data-testid="screen-error"]')).not.toBeNull()
      expect(text()).not.toContain('Нет предстоящих практик')
      expect(toastError).toHaveBeenCalledWith('Не удалось загрузить ближайшую практику')

      vi.mocked(bookingsApi.getUpcomingBookings).mockResolvedValue([])
      const retry = Array.from(host?.querySelectorAll('button') ?? []).find((b) =>
        b.textContent?.includes('Повторить'),
      )
      must(retry, 'the retry button').click()
      await flush()

      expect(host?.querySelector('[data-testid="screen-error"]')).toBeNull()
      expect(text()).toContain('Нет предстоящих практик')
    })

    it('error fallback: a non-ApiResponseError toasts the fallback, not a raw exception message (SC-05)', async () => {
      vi.mocked(bookingsApi.getUpcomingBookings).mockRejectedValue(new Error('ECONNRESET'))
      mount()
      await flush()

      expect(toastError).toHaveBeenCalledWith('Не удалось загрузить ближайшую практику')
    })

    it('content: renders both cards with real dates/times/badges, live pinned first', async () => {
      vi.mocked(bookingsApi.getUpcomingBookings).mockResolvedValue([UP_SOON, UP_LIVE])
      mount()
      await flush()

      const blocks = nearestBlocks()
      expect(blocks).toHaveLength(2)
      // selectNearestBookings pins the active session first regardless of input order.
      expect(titleOf(at(blocks, 0))).toBe('Утренняя практика') // live-marker suffix stripped
      expect(badgeOf(at(blocks, 0))).toBe('В эфире')
      // FE-300: the date line is `DD.MM • HH:MM` in the viewer's zone; the duration cell holds the duration alone.
      expect(whenOf(at(blocks, 0))).toBe('20.07 • 14:50')
      expect(durOf(at(blocks, 0))).toBe('1 час')

      expect(titleOf(at(blocks, 1))).toBe('Завтрашняя практика')
      expect(badgeOf(at(blocks, 1))).toBe('Бесплатно')
      expect(whenOf(at(blocks, 1))).toBe('21.07 • 08:00')
    })
  })

  // ===========================================================================
  describe('nearest-practice actions', () => {
    it('the call: opens the practice screen, where it runs inside VELO -- never a link', async () => {
      // Standalone F4: this pinned openLink(the personal https link) -- right
      // while the button left the app. The call runs on the practice screen
      // now and the button routes there; nothing is opened outside at all.
      const withPersonal = booking(
        'up_live_personal',
        { status: 'confirmed', entry_state: 'ready' },
        {
          title: 'Утренняя практика (эфир)',
          scheduled_at: '2026-07-20T11:50:00Z',
          duration_minutes: 60,
          status: 'scheduled',
        },
      )
      vi.mocked(bookingsApi.getUpcomingBookings).mockResolvedValue([withPersonal])
      mount()
      await flush()

      actionIn(at(nearestBlocks(), 0), 'Войти')?.click()
      await flush()

      expect(push).toHaveBeenCalledWith({
        name: 'practice-live',
        params: { practiceId: withPersonal.practice_id },
      })
      expect(platformState.openLink).not.toHaveBeenCalled()
    })

    it.each([
      ['moved, not registered yet', 'pending', { meeting_fallback: true }, true],
      ['where it began', 'ready', { meeting_fallback: false }, false],
    ] as const)(
      '%s (FE-505): «Войти» opens it, the word of a move: %o',
      async (_l, entry_state, meeting, moved) => {
        const b = booking(
          'up_moved',
          { status: 'confirmed', entry_state },
          { scheduled_at: '2026-07-20T11:50:00Z', duration_minutes: 60, ...meeting },
        )
        vi.mocked(bookingsApi.getUpcomingBookings).mockResolvedValue([b])
        mount()
        await flush()

        const block = at(nearestBlocks(), 0)
        expect(block.textContent?.includes('user.screens.practiceMove.moved.title')).toBe(moved)
        actionIn(block, 'Войти')?.click()
        expect(push).toHaveBeenCalledWith({
          name: 'practice-live',
          params: { practiceId: b.practice_id },
        })
      },
    )

    it('the call: disabled (not just inert) when the row cannot be entered yet', async () => {
      vi.mocked(bookingsApi.getUpcomingBookings).mockResolvedValue([UP_SOON])
      mount()
      await flush()

      const enterBtn = actionIn(at(nearestBlocks(), 0), 'Войти')
      expect(enterBtn?.disabled).toBe(true)
      // A disabled <button> does not dispatch click to its handler (native DOM
      // behaviour, not a test convention) -- proven, not asserted from the
      // attribute alone.
      enterBtn?.click()
      await flush()
      expect(platformState.openLink).not.toHaveBeenCalled()
      expect(push).not.toHaveBeenCalledWith(expect.objectContaining({ name: 'practice-live' }))
    })

    // -- T-35: one entry or none; the manual rung is gone with its column --
    // Standalone F4: "the personal registrant link is what opens" -- no link
    // opens any more; the server's word is what enables the button.
    it('the call: «ready» is what enables the button', async () => {
      const withPersonal = booking(
        'up_personal',
        { status: 'confirmed', entry_state: 'ready' },
        {
          scheduled_at: '2026-07-20T11:50:00Z',
          duration_minutes: 60,
        },
      )
      vi.mocked(bookingsApi.getUpcomingBookings).mockResolvedValue([withPersonal])
      mount()
      await flush()

      expect(actionIn(at(nearestBlocks(), 0), 'Войти')?.disabled).toBe(false)
    })

    it('T-35: no personal entry -- the button is DISABLED, and no "не засчитается" fallback is offered', async () => {
      // The inverse of what this test used to assert. With a manual
      // link of a call the button was ENABLED and merely marked as not
      // counting attendance -- which is precisely the state that produced a
      // NO_SHOW for someone who attended. There is nothing to fall back to
      // now: either this person's own registrant link exists or the honest
      // answer is "not yet".
      vi.mocked(bookingsApi.getUpcomingBookings).mockResolvedValue([UP_LIVE])
      mount()
      await flush()

      expect(actionIn(at(nearestBlocks(), 0), 'Войти')?.disabled).toBe(true)
      expect(host?.textContent).not.toContain('посещение не засчитается')
    })

    it('the call: a personal entry present -- no "не засчитается" mark anywhere', async () => {
      const withPersonal = booking(
        'up_personal2',
        { status: 'confirmed', entry_state: 'ready' },
        {
          scheduled_at: '2026-07-20T11:50:00Z',
          duration_minutes: 60,
        },
      )
      vi.mocked(bookingsApi.getUpcomingBookings).mockResolvedValue([withPersonal])
      mount()
      await flush()

      expect(host?.textContent).not.toContain('посещение не засчитается')
    })

    // A4 V2 (PROMPT №572): before this, create_failed and pending_creation
    // both rendered as the SAME disabled button with no explanation --
    // a participant could not tell "still preparing" from "will never
    // happen unless the master acts".
    it('the call: failed -- disabled AND the honest failure badge shows, distinct from a plain unlinked practice', async () => {
      const failedMeeting = booking(
        'up_failed',
        { status: 'confirmed', entry_state: 'failed' },
        { scheduled_at: '2026-07-20T11:50:00Z', duration_minutes: 60 },
      )
      vi.mocked(bookingsApi.getUpcomingBookings).mockResolvedValue([failedMeeting])
      mount()
      await flush()

      expect(actionIn(at(nearestBlocks(), 0), 'Войти')?.disabled).toBe(true)
      expect(host?.textContent).toContain('Не удалось создать встречу')
    })

    it('the call: pending stays a plain disabled button -- no failure badge', async () => {
      const pending = booking(
        'up_pending',
        { status: 'confirmed', entry_state: 'pending' },
        { scheduled_at: '2026-07-20T11:50:00Z', duration_minutes: 60 },
      )
      vi.mocked(bookingsApi.getUpcomingBookings).mockResolvedValue([pending])
      mount()
      await flush()

      expect(actionIn(at(nearestBlocks(), 0), 'Войти')?.disabled).toBe(true)
      expect(host?.textContent).not.toContain('Не удалось создать встречу')
    })

    // FE-91 (BE-72's frontend half): a registrant that exhausted its retries
    // (or got an answer without a link) used to fall into the SAME
    // 'pending' branch as a link still being prepared -- the student stared
    // at an eternally "still preparing" row for a link that would never arrive.
    // The word is the server's, the same the entry route answers, so this row
    // and the practice screen it opens cannot disagree.
    it('the call: unavailable -- disabled AND the «Вход недоступен» badge, not «готовится», not the failed-meeting text', async () => {
      const noLink = booking(
        'up_no_link',
        {
          status: 'confirmed',
          entry_state: 'unavailable',
        },
        {
          scheduled_at: '2026-07-20T11:50:00Z',
          duration_minutes: 60,
        },
      )
      vi.mocked(bookingsApi.getUpcomingBookings).mockResolvedValue([noLink])
      mount()
      await flush()

      const block = at(nearestBlocks(), 0)
      expect(actionIn(block, 'Войти')?.disabled).toBe(true)
      expect(host?.textContent).toContain('Вход недоступен')
      // Not the failed-meeting wording (the meeting was created)...
      expect(host?.textContent).not.toContain('Не удалось создать встречу')
    })

    it('the call: pending is a plain disabled button with no badge under it', async () => {
      // The pair of the test above (FE-91): only a way in that will not come has one.
      const stillPreparing = booking(
        'up_still_preparing',
        {
          status: 'confirmed',
          entry_state: 'pending',
        },
        {
          scheduled_at: '2026-07-20T11:50:00Z',
          duration_minutes: 60,
        },
      )
      vi.mocked(bookingsApi.getUpcomingBookings).mockResolvedValue([stillPreparing])
      mount()
      await flush()

      const block = at(nearestBlocks(), 0)
      expect(actionIn(block, 'Войти')?.disabled).toBe(true)
      // No note badge under the actions row at all.
      expect(block.querySelector('.dashboard__entry-note')).toBeNull()
      expect(host?.textContent).not.toContain('Вход недоступен')
    })

    it('[FE-47] Check-in: NOT rendered while live or already checked in -- the lone call keeps the row intact', async () => {
      vi.mocked(bookingsApi.getUpcomingBookings).mockResolvedValue([UP_SOON, UP_LIVE])
      mount()
      await flush()

      const blocks = nearestBlocks()
      // blocks[0] is UP_LIVE (pinned live-first): session in progress
      // (live badge, i18n:user.screens.userDashboard.liveBadge) -> NO
      // Check-in button at all -- hidden, not disabled.
      expect(actionIn(at(blocks, 0), 'Check-in')).toBeUndefined()
      // blocks[1] is UP_SOON: has_checkin true -> NO Check-in either, the
      // sent note stands in its place (FE-546; the words live in the brand
      // packages, with no package the key shows).
      expect(actionIn(at(blocks, 1), 'Check-in')).toBeUndefined()
      expect(
        norm(at(blocks, 1).querySelector('.dashboard__practice-actions')?.textContent),
      ).toContain('user.screens.checkin.sentNote')
      expect(at(blocks, 0).textContent).not.toContain('user.screens.checkin.sentNote')

      // Grid rebuild: the call is now each row's ONLY child -> one button, no
      // empty twin column (the :only-child rule spans it; DOM-wise the row
      // must hold exactly one action).
      const liveActions = must(
        at(blocks, 0).querySelector('.dashboard__practice-actions'),
        'the actions row',
      )
      expect(liveActions.children.length).toBe(1)
      expect(liveActions.children[0]?.textContent?.trim()).toBe('Войти')
      expect(actionIn(at(blocks, 0), 'Войти')).toBeDefined()
    })

    it('[FE-47] Check-in: rendered, enabled and routes while upcoming and not yet checked in (the call keeps its column)', async () => {
      // Fresh upcoming booking: not live (starts tomorrow), has_checkin false.
      const fresh = booking(
        'up_fresh',
        { status: 'confirmed', has_checkin: false },
        {
          title: 'Свежая практика',
          scheduled_at: '2026-07-21T05:00:00Z',
          duration_minutes: 45,
        },
      )
      vi.mocked(bookingsApi.getUpcomingBookings).mockResolvedValue([fresh])
      mount()
      await flush()

      // Both actions present -- the two-column row is intact.
      const actions = must(
        at(nearestBlocks(), 0).querySelector('.dashboard__practice-actions'),
        'the actions row',
      )
      expect(actions.children.length).toBe(2)

      const checkin = actionIn(at(nearestBlocks(), 0), 'Check-in')
      expect(checkin).toBeDefined()
      expect(must(checkin, 'the check-in button').disabled).toBe(false)

      must(checkin, 'the check-in button').click()
      await flush()
      expect(push).toHaveBeenCalledWith({
        name: 'user-checkin',
        params: { practiceId: 'pr_up_fresh' },
      })
    })

    it('[FE-546] Check-in: more than 24 hours ahead there is neither button nor note -- the call spans the row', async () => {
      vi.mocked(bookingsApi.getUpcomingBookings).mockResolvedValue([UP_CHECKIN_OUT])
      mount()
      await flush()

      const actions = must(
        at(nearestBlocks(), 0).querySelector('.dashboard__practice-actions'),
        'the actions row',
      )
      expect(actions.children.length).toBe(1)
      expect(actionIn(at(nearestBlocks(), 0), 'Check-in')).toBeUndefined()
      expect(text()).not.toContain('user.screens.checkin.sentNote')
    })

    it('[FE-546] Check-in: a live session keeps no sent note', async () => {
      vi.mocked(bookingsApi.getUpcomingBookings).mockResolvedValue([
        { ...UP_LIVE, has_checkin: true },
      ])
      mount()
      await flush()

      expect(at(nearestBlocks(), 0).textContent).not.toContain('user.screens.checkin.sentNote')
      expect(actionIn(at(nearestBlocks(), 0), 'Войти')).toBeDefined()
    })

    it('[FE-546] Check-in: appears on the open screen once the window opens', async () => {
      // 30 seconds short of the window at mount.
      const edge = booking(
        'up_edge',
        { status: 'confirmed' },
        { title: 'На пороге', scheduled_at: '2026-07-21T12:00:30Z', duration_minutes: 60 },
      )
      vi.mocked(bookingsApi.getUpcomingBookings).mockResolvedValue([edge])
      mount()
      await flush()
      expect(actionIn(at(nearestBlocks(), 0), 'Check-in')).toBeUndefined()

      await vi.advanceTimersByTimeAsync(60_000)
      await flush()

      expect(actionIn(at(nearestBlocks(), 0), 'Check-in')?.disabled).toBe(false)
    })

    it('card click: routes by BACKEND status (practice-live), not the client-time badge', async () => {
      const liveBackend = booking(
        'up_backend_live',
        { status: 'confirmed' },
        {
          title: 'Идёт сейчас',
          scheduled_at: '2026-07-20T11:55:00Z',
          duration_minutes: 60,
          status: 'live',
        },
      )
      vi.mocked(bookingsApi.getUpcomingBookings).mockResolvedValue([liveBackend])
      mount()
      await flush()

      cardOf(at(nearestBlocks(), 0)).click()
      await flush()

      expect(push).toHaveBeenCalledWith({
        name: 'practice-live',
        params: { practiceId: 'pr_up_backend_live' },
      })
    })

    it('card click: routes to practice-detail when backend status is not live, even while the badge shows "В эфире"', async () => {
      // UP_LIVE is client-time live (badge shows it) but backend status stays
      // 'scheduled' -- .vue:365-368 documents this as deliberate, not a bug.
      vi.mocked(bookingsApi.getUpcomingBookings).mockResolvedValue([UP_LIVE])
      mount()
      await flush()

      expect(badgeOf(at(nearestBlocks(), 0))).toBe('В эфире')
      cardOf(at(nearestBlocks(), 0)).click()
      await flush()

      expect(push).toHaveBeenCalledWith({ name: 'practice-detail', params: { id: 'pr_up_live' } })
    })

    it('badge: "Оплачено" for a paid, non-live upcoming booking', async () => {
      const paid = booking(
        'up_paid',
        { status: 'confirmed' },
        {
          title: 'Платная практика',
          scheduled_at: '2026-07-22T09:00:00Z',
          duration_minutes: 60,
          is_free: false,
        },
      )
      vi.mocked(bookingsApi.getUpcomingBookings).mockResolvedValue([paid])
      mount()
      await flush()

      expect(badgeOf(at(nearestBlocks(), 0))).toBe('Оплачено')
    })

    it('empty state CTA routes to the calendar', async () => {
      mount()
      await flush()

      expect(emptyCta()).toBeDefined()
      emptyCta()?.click()
      await flush()

      expect(push).toHaveBeenCalledWith({ name: 'user-calendar' })
    })
  })

  // ===========================================================================
  // FE-436: the check-in window is the instance's setting (GET /settings).
  describe('the check-in window the instance sets', () => {
    beforeEach(() => {
      // UP_CHECKIN starts 2 hours from now.
      vi.mocked(bookingsApi.getUpcomingBookings).mockResolvedValue([UP_CHECKIN])
    })

    it('keeps the start window when the request fails', async () => {
      const failed = vi.fn(() => Promise.reject(new Error('offline')))
      settingsAnswer.get = failed
      mount()
      await vi.waitFor(() => expect(failed).toHaveBeenCalled())
      await flush()

      expect(bannerTitled('Пора на Check-in!')).toBeDefined()
    })

    it('drops the banner when the server answers a narrower window', async () => {
      settingsAnswer.get = () => Promise.resolve({ ...APP_SETTINGS_START, checkin_window_hours: 1 })
      mount()
      await flush()

      await vi.waitFor(() => expect(bannerTitled('Пора на Check-in!')).toBeUndefined())
    })
  })

  // ===========================================================================
  describe('check-in banner', () => {
    it('in-window: shows the banner with the real countdown and navigates on click', async () => {
      vi.mocked(bookingsApi.getUpcomingBookings).mockResolvedValue([UP_CHECKIN])
      mount()
      await flush()

      const b = bannerTitled('Пора на Check-in!')
      expect(b).toBeDefined()
      expect(bannerBody(must(b, 'the banner'))).toBe('Вечерняя практика • через 2 ч')

      must(b, 'the banner').click()
      await flush()
      expect(push).toHaveBeenCalledWith({
        name: 'user-checkin',
        params: { practiceId: 'pr_up_checkin' },
      })
    })

    it('[FE-56] shows the FIRST nearest practice, not the first item of the paginated bookings page', async () => {
      // The reported bug: the banner searched the bookings list (a
      // created_at-ordered page, unsorted by scheduled_at), so with a LATER
      // in-window booking first on that page it offered check-in for the
      // wrong session while a sooner one sat in the nearest list. The decoy
      // page is written INTO the bookings-list cache entry (the dashboard
      // itself never fetches it -- the state another screen would have left
      // behind); the upcoming source
      // (deliberately unsorted input -- the selection sorts itself) holds
      // both a 16:00 and a sooner 14:00 booking. Only reading the same
      // upcoming pool as the list picks the 14:00 one.
      cache().setQueryData(keys.bookings.list(), {
        pages: [page([BK_PAGE_FIRST])],
        pageParams: [0],
      })
      vi.mocked(bookingsApi.getUpcomingBookings).mockResolvedValue([UP_CHECKIN_LATER, UP_CHECKIN])
      mount()
      await flush()

      const b = bannerTitled('Пора на Check-in!')
      expect(b).toBeDefined()
      expect(bannerBody(must(b, 'the banner'))).toBe('Вечерняя практика • через 2 ч')
      expect(text()).not.toContain('Поздняя практика')

      must(b, 'the banner').click()
      await flush()
      expect(push).toHaveBeenCalledWith({
        name: 'user-checkin',
        params: { practiceId: 'pr_up_checkin' },
      })
    })

    it('[FE-56] a 3-deep in-window stack: the banner finds the third booking even past the list top-3 cap', async () => {
      // The 24h window can easily hold several practices at once. The list
      // caps at 2 upcoming cards (nothing live here), so the 17:00 booking
      // is NOT rendered -- yet it is the first one still checkable (the two
      // shown ones are exhausted: one already checked in, one persistently
      // skipped), and the banner must offer exactly it. A banner wired to
      // the list's output would have shown nothing.
      vi.mocked(bookingsApi.getUpcomingBookings).mockResolvedValue([
        { ...UP_CHECKIN, has_checkin: true }, // 14:00 -- checked in already
        { ...UP_CHECKIN_LATER, checkin_skipped: true }, // 16:00 -- skipped (B2)
        booking(
          'up_third',
          { status: 'confirmed', has_checkin: false, checkin_skipped: false },
          { title: 'Третья практика', scheduled_at: '2026-07-20T17:00:00Z', duration_minutes: 60 },
        ),
      ])
      mount()
      await flush()

      // The list shows only the top-2 upcoming; the third card is capped out.
      expect(nearestBlocks()).toHaveLength(2)

      const b = bannerTitled('Пора на Check-in!')
      expect(b).toBeDefined()
      expect(bannerBody(must(b, 'the banner'))).toBe('Третья практика • через 5 ч')

      must(b, 'the banner').click()
      await flush()
      expect(push).toHaveBeenCalledWith({
        name: 'user-checkin',
        params: { practiceId: 'pr_up_third' },
      })
    })

    it('out-of-window: does not show (too early, outside the 24h check-in window)', async () => {
      vi.mocked(bookingsApi.getUpcomingBookings).mockResolvedValue([UP_CHECKIN_OUT])
      mount()
      await flush()

      expect(bannerTitled('Пора на Check-in!')).toBeUndefined()
    })

    it('hidden once already checked in, even inside the window', async () => {
      vi.mocked(bookingsApi.getUpcomingBookings).mockResolvedValue([
        { ...UP_CHECKIN, has_checkin: true },
      ])
      mount()
      await flush()

      expect(bannerTitled('Пора на Check-in!')).toBeUndefined()
    })

    it('hidden when the user persistently skipped this booking (checkin_skipped, B2)', async () => {
      vi.mocked(bookingsApi.getUpcomingBookings).mockResolvedValue([
        { ...UP_CHECKIN, checkin_skipped: true },
      ])
      mount()
      await flush()

      expect(bannerTitled('Пора на Check-in!')).toBeUndefined()
    })

    it('hidden when dismissed THIS SESSION (store state, driven directly per Pattern A idiom)', async () => {
      vi.mocked(bookingsApi.getUpcomingBookings).mockResolvedValue([UP_CHECKIN])
      mount()
      // Real store, real action -- proves the screen reads dismissedCheckins,
      // not that dismissCheckin itself works (that lives elsewhere).
      useBookingsStore().dismissCheckin('pr_up_checkin')
      await flush()

      expect(bannerTitled('Пора на Check-in!')).toBeUndefined()
    })
  })

  // ===========================================================================
  describe('the 60s clock', () => {
    it('a check-in banner appears the moment the window opens, with no reload', async () => {
      // UP_CHECKIN_OUT opens its window at scheduled-24h = 2026-07-20T18:00:00Z.
      // Advance system time there and let the screen's own interval re-evaluate.
      vi.mocked(bookingsApi.getUpcomingBookings).mockResolvedValue([UP_CHECKIN_OUT])
      mount()
      await flush()
      expect(bannerTitled('Пора на Check-in!')).toBeUndefined()

      vi.setSystemTime(new Date('2026-07-20T18:00:01Z'))
      await vi.advanceTimersByTimeAsync(60_000)
      await flush()

      expect(bannerTitled('Пора на Check-in!')).toBeDefined()
    })
  })

  // ===========================================================================
  describe('progress stats', () => {
    it('renders the REAL fetched numbers (not the silent-degrade default) in the progress cards', async () => {
      vi.mocked(bookingsApi.getMyStats).mockResolvedValue(
        stats({ practices_attended: 12, hours_attended: 9 }),
      )
      mount()
      await flush()

      expect(statValue('Практик пройдено')).toBe('12')
      expect(statValue('Часов в практике')).toBe('9')
    })

    it('half-decimal hours render with a comma, not a dot (ru locale)', async () => {
      vi.mocked(bookingsApi.getMyStats).mockResolvedValue(stats({ hours_attended: 5.5 }))
      mount()
      await flush()

      expect(statValue('Часов в практике')).toBe('5,5')
    })

    it('silent degrade to 0/0 on a failed stats fetch -- no error rung by design (loadStats swallows, .vue:422-428)', async () => {
      vi.mocked(bookingsApi.getMyStats).mockRejectedValue(new Error('boom'))
      mount()
      await flush()

      expect(statValue('Практик пройдено')).toBe('0')
      expect(statValue('Часов в практике')).toBe('0')
      // No error rung exists for this section by design -- confirming ABSENCE,
      // not skipping the check.
      expect(host?.querySelector('.dashboard__stats-grid .dashboard__error')).toBeNull()
    })
  })

  // ===========================================================================
  describe('viewer timezone', () => {
    it('renders practice times in the VIEWER profile timezone, not UTC', async () => {
      // UP_LIVE is 11:50Z; in the viewer's UTC+3 Moscow profile that is 14:50 --
      // a UTC-defaulting bug would render 11:50 instead, and this fixture is
      // the only thing that could catch it (both times "look like" a time).
      vi.mocked(bookingsApi.getUpcomingBookings).mockResolvedValue([UP_LIVE])
      mount()
      await flush()

      expect(whenOf(at(nearestBlocks(), 0))).toContain('14:50')
      expect(whenOf(at(nearestBlocks(), 0))).not.toContain('11:50')
    })
  })

  // ===========================================================================
  describe('notification bell (floating header)', () => {
    // No MobileLayout hosts this mount, so VHeader renders INLINE (its
    // teleport is disabled without the island) -- the header, its title and
    // the action-slot bell are all in the host DOM. Queried INSIDE
    // .v-header__right -- pins the bell to the header's action side, not
    // merely somewhere on the screen.
    function bellButton(): HTMLButtonElement | undefined {
      return (
        host?.querySelector<HTMLButtonElement>('.v-header__right .dashboard__bell') ?? undefined
      )
    }

    it('rides the header: «Главная» left, bell right; mount refreshes unread once', async () => {
      mount()
      await flush()

      const header = host?.querySelector('.v-header')
      expect(header?.querySelector('.v-header__title')?.textContent).toContain('Главная')
      expect(bellButton()?.getAttribute('aria-label')).toBe('Уведомления')
      expect(notificationsApi.listNotifications).toHaveBeenCalledTimes(1)
    })

    it('no dot while nothing is unread', async () => {
      mount()
      await flush()

      expect(host?.querySelector('.dashboard__bell-dot')).toBeNull()
    })

    it('presence dot when the feed reports unread > 0 -- decorative, no number', async () => {
      vi.mocked(notificationsApi.listNotifications).mockResolvedValue({
        items: [],
        next_cursor: null,
        unread: 2,
      })
      mount()
      await flush()

      const dot = host?.querySelector('.dashboard__bell-dot')
      expect(dot).not.toBeNull()
      expect(dot?.getAttribute('aria-hidden')).toBe('true')
      expect(dot?.textContent).toBe('') // presence only -- never a count
    })

    it('tap opens the inbox route', async () => {
      mount()
      await flush()

      bellButton()?.click()
      await flush()

      expect(push).toHaveBeenCalledWith({ name: 'user-inbox' })
    })
  })

  // ===========================================================================
  describe('bell freshness (foreground poll)', () => {
    // happy-dom ships visibilityState as an overridable property -- the
    // established useRoleFreshness.test.ts seam: redefine + dispatch.
    function setVisibility(state: 'visible' | 'hidden'): void {
      Object.defineProperty(document, 'visibilityState', {
        value: state,
        configurable: true,
      })
      Object.defineProperty(document, 'hidden', {
        value: state === 'hidden',
        configurable: true,
      })
      document.dispatchEvent(new Event('visibilitychange'))
    }

    afterEach(() => {
      // Restore SILENTLY (no dispatch): this hook runs before the file-level
      // afterEach unmounts the app, so a dispatched event would still find
      // live listeners.
      Object.defineProperty(document, 'visibilityState', {
        value: 'visible',
        configurable: true,
      })
      Object.defineProperty(document, 'hidden', {
        value: false,
        configurable: true,
      })
    })

    it('a 60s foreground tick refetches -- the dot appears when unread arrives late', async () => {
      vi.mocked(notificationsApi.listNotifications).mockResolvedValue({
        items: [],
        next_cursor: null,
        unread: 0,
      })
      mount()
      await flush()
      expect(host?.querySelector('.dashboard__bell-dot')).toBeNull()

      vi.mocked(notificationsApi.listNotifications).mockResolvedValue({
        items: [],
        next_cursor: null,
        unread: 3,
      })
      await vi.advanceTimersByTimeAsync(60_000)
      await flush()

      expect(notificationsApi.listNotifications).toHaveBeenCalledTimes(2)
      expect(host?.querySelector('.dashboard__bell-dot')).not.toBeNull()
    })

    it('hidden pauses the poll (zero background requests); visible refetches immediately, then resumes ticking', async () => {
      vi.mocked(notificationsApi.listNotifications).mockResolvedValue({
        items: [],
        next_cursor: null,
        unread: 0,
      })
      mount()
      await flush()
      expect(notificationsApi.listNotifications).toHaveBeenCalledTimes(1)

      setVisibility('hidden')
      await vi.advanceTimersByTimeAsync(180_000)
      // Well past several would-be intervals -- the count must stay flat.
      expect(notificationsApi.listNotifications).toHaveBeenCalledTimes(1)

      vi.mocked(notificationsApi.listNotifications).mockResolvedValue({
        items: [],
        next_cursor: null,
        unread: 1,
      })
      setVisibility('visible')
      await flush()
      expect(notificationsApi.listNotifications).toHaveBeenCalledTimes(2) // the resume-check itself
      expect(host?.querySelector('.dashboard__bell-dot')).not.toBeNull()

      await vi.advanceTimersByTimeAsync(60_000)
      expect(notificationsApi.listNotifications).toHaveBeenCalledTimes(3) // the interval resumed
    })

    it('unmount tears the poll down -- no leaked ticks', async () => {
      mount()
      await flush()
      expect(notificationsApi.listNotifications).toHaveBeenCalledTimes(1)

      app?.unmount()
      await vi.advanceTimersByTimeAsync(180_000)
      await flush()

      expect(notificationsApi.listNotifications).toHaveBeenCalledTimes(1)
    })
  })

  // ===========================================================================
  // FE-70: the quick-access section (i18n:user.screens.userDashboard.quickAccess.title)
  // -- two one-tap entries into writing, placed between the nearest practices
  // and the progress stats.
  // ===========================================================================
  describe('quick access (FE-70)', () => {
    function sectionTitles(): string[] {
      return Array.from(host?.querySelectorAll('.dashboard__section-title') ?? []).map((t) =>
        norm(t.textContent).trim(),
      )
    }
    function quickBtn(label: string): HTMLButtonElement {
      const btn = Array.from(
        host?.querySelectorAll<HTMLButtonElement>('.dashboard__quick-btn') ?? [],
      ).find((b) => norm(b.textContent).trim() === label)
      if (!btn) throw new Error(`quick-action «${label}» did not render`)
      return btn
    }

    it('sits between «Ближайшие практики» and «Ваш прогресс»; the removed «Добавить запись» leaves no empty row (owner 2026-10-02)', async () => {
      mount()
      await flush()

      expect(sectionTitles()).toEqual(['Ближайшие практики', 'Быстрый доступ', 'Ваш прогресс'])
      const quickBtns = host?.querySelectorAll('.dashboard__quick-btn')
      expect(quickBtns?.length).toBe(1)
      expect(quickBtn('Внести активность')).toBeTruthy()
    })

    it('stays while nearest practices are loading', async () => {
      vi.mocked(bookingsApi.getUpcomingBookings).mockReturnValue(new Promise(() => {}))
      mount()
      await flush()

      expect(host?.querySelector('.dashboard__loader')).not.toBeNull()
      expect(quickBtn('Внести активность')).toBeTruthy()
    })

    it('stays when the nearest list is empty', async () => {
      vi.mocked(bookingsApi.getUpcomingBookings).mockResolvedValue([])
      mount()
      await flush()

      expect(emptyState()).not.toBeNull()
      expect(sectionTitles()).toContain('Быстрый доступ')
    })

    it('a curator account (founding-right holder) keeps the quick access too (owner 2026-10-12)', async () => {
      // The user zone's surfaces follow the ACTIVE ROLE: curator capability
      // removes nothing. (The screen no longer reads the schoolsHub store.)
      useAuthStore().user = user()
      mount()
      await flush()

      expect(sectionTitles()).toContain('Быстрый доступ')
      expect(quickBtn('Внести активность')).toBeTruthy()
    })

    it('«Внести активность» routes to the external-activity form', async () => {
      mount()
      await flush()

      quickBtn('Внести активность').click()
      await flush()

      expect(push).toHaveBeenCalledWith({ name: 'user-diary-activity-new' })
    })

    it('a quick-action tap does not open the practice card beneath it', async () => {
      vi.mocked(bookingsApi.getUpcomingBookings).mockResolvedValue([UP_SOON])
      mount()
      await flush()

      quickBtn('Внести активность').click()
      await flush()

      expect(push).toHaveBeenCalledTimes(1)
      expect(push).toHaveBeenCalledWith({ name: 'user-diary-activity-new' })
    })
  })
})

// -----------------------------------------------------------------------------
// Known data never turns into skeleton cards (an EMPTY answer is data too)
// -----------------------------------------------------------------------------

describe('UserDashboardView -- no skeleton once the answer is known', () => {
  function skeletonCards(): number {
    return host?.querySelectorAll('.v-skeleton-practice').length ?? 0
  }

  it('control: a first-ever load past the delay does show the skeleton cards', async () => {
    vi.mocked(bookingsApi.getUpcomingBookings).mockReturnValue(new Promise(() => {}))
    mount()
    await flush()
    await vi.advanceTimersByTimeAsync(1000)
    expect(skeletonCards()).toBeGreaterThan(0)
  })

  it('an empty list from the last session: zero skeletons on mount and while revalidating', async () => {
    setPersistOwner('user_1') // the signed-in account (auth._setUser in the app)
    // The Colada slot of the upcoming query (composables/queries/persist.ts).
    writePersisted(persistSlot(JSON.stringify(keys.bookings.upcoming())), [])
    flushPersisted()
    vi.mocked(bookingsApi.getUpcomingBookings).mockReturnValue(new Promise(() => {}))
    mount()
    await flush()
    expect(skeletonCards()).toBe(0)
    await vi.advanceTimersByTimeAsync(2000)
    expect(skeletonCards()).toBe(0)
    expect(emptyState()).not.toBeNull()
  })

  it('a return to the tab (cache already answered, empty): the refetch shows no skeleton', async () => {
    mount()
    await flush()
    app?.unmount()
    host?.remove()
    // Past the freshness window: the return revalidates.
    await vi.advanceTimersByTimeAsync(11_000)
    vi.mocked(bookingsApi.getUpcomingBookings).mockReturnValue(new Promise(() => {}))
    mount()
    await flush()
    await vi.advanceTimersByTimeAsync(2000)
    expect(cache().get(keys.bookings.upcoming())?.asyncStatus.value).toBe('loading')
    expect(skeletonCards()).toBe(0)
    expect(emptyState()).not.toBeNull()
  })
})

// -----------------------------------------------------------------------------
// The first screen paints once: no motion for hydrated data, nothing for an
// equal revalidation
// -----------------------------------------------------------------------------

describe('UserDashboardView -- paints once', () => {
  function watchMutations(): { count: () => number; stop: () => void } {
    let n = 0
    const mo = new MutationObserver((records) => {
      n += records.length
    })
    mo.observe(must(host, 'the host'), {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
    })
    return {
      count: () => {
        n += mo.takeRecords().length
        return n
      },
      stop: () => mo.disconnect(),
    }
  }

  it('data already in the cache (first-screen gate): no enter animation, no height glide', async () => {
    vi.mocked(bookingsApi.getUpcomingBookings).mockResolvedValue([UP_SOON])
    // What the gate's warmer does (router/dataPrefetch.ts).
    await cache().refresh(cache().ensure(upcomingBookingsQuery()))
    mount()
    await nextTick()
    expect(nearestBlocks().length).toBe(1)
    expect(host?.querySelector('[class*="-enter-"]')).toBeNull()
    expect(host?.querySelector('.v-loading-swap--sizing')).toBeNull()
    expect(host?.querySelector('.v-skeleton-practice')).toBeNull()
    // and the mount does not ask again (fresh within UPCOMING_STALE_MS)
    expect(bookingsApi.getUpcomingBookings).toHaveBeenCalledTimes(1)
  })

  it('a revalidation answering the SAME data changes nothing in the DOM', async () => {
    vi.mocked(bookingsApi.getUpcomingBookings).mockResolvedValue([UP_SOON])
    mount()
    await flush()
    await vi.advanceTimersByTimeAsync(1000)
    const card = nearestBlocks()[0]
    expect(card).toBeDefined()
    const shown = cache().getQueryData(keys.bookings.upcoming())
    const mutations = watchMutations()
    // A fresh copy of the same payload (new object refs, as from the network).
    vi.mocked(bookingsApi.getUpcomingBookings).mockResolvedValue(
      JSON.parse(JSON.stringify([UP_SOON])) as BookingWithPracticeResponse[],
    )
    await cache().invalidateQueries({ key: keys.bookings.upcoming() })
    await flush()
    await vi.advanceTimersByTimeAsync(1000)
    expect(cache().getQueryData(keys.bookings.upcoming())).toBe(shown) // same reference kept
    expect(nearestBlocks()[0]).toBe(card)
    expect(mutations.count()).toBe(0)
    mutations.stop()
  })

  it('a revalidation with a CHANGED row updates it (sharing never hides a change)', async () => {
    vi.mocked(bookingsApi.getUpcomingBookings).mockResolvedValue([UP_SOON])
    mount()
    await flush()
    vi.mocked(bookingsApi.getUpcomingBookings).mockResolvedValue([
      booking('up_soon', { has_checkin: true }, { ...UP_SOON.practice, title: 'Новое название' }),
    ])
    await cache().invalidateQueries({ key: keys.bookings.upcoming() })
    await flush()
    expect(titleOf(at(nearestBlocks(), 0))).toBe('Новое название')
  })
})
