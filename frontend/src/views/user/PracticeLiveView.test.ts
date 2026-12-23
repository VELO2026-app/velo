// =============================================================================
// VELO Frontend -- PracticeLiveView Screen Tests (probekit-screen-test v1.9)
// =============================================================================
//
// 194 lines of script, no test. The practices store and the bookings list (useMyBookings)
// PLUS a platform boundary (@/platform) PLUS a real SECURITY control
// (AUDIT-0520-02: a Zoom link is only ever opened when it starts with
// "https://"). This is the highest-value untested surface on the user board.
//
// PATTERN: both stores are DEPENDENCIES here, not the thing under test --
// same classification as PracticeDetailView.test.ts, and for the identical
// reason: this screen's OWN derivation (hasValidZoom / canJoin / the join-409
// no-op / the FE-49 button-hiding rules -- Check-in hidden once done or
// started, the leave button never rendered at all) is what needs proving,
// not the stores' internal fetch/refresh plumbing (already covered by
// stores/bookings.test.ts and stores/practices' own tests). Both mocked
// wholesale behind getters over a mutable object (velo-idiom §5), exactly
// PracticeDetailView.test.ts:59-97's shape. Real Pinia still installed so any
// real child that resolves its own store does not crash on a missing
// getActivePinia().
//
// PROVEN ABSENT (do not cargo-cult onto this screen): NO loading/error ladder.
// Grepped the template -- no VLoader, no v-if on any loading/error flag.
// Every field access goes through `practice?.x ?? fallback` (.vue:47-48), so
// the screen renders its full shape immediately and swaps in real values once
// the store resolves; there is nothing that "shows a loader" to assert.
//
// FE-403: the live badge (i18n:user.screens.practiceLive.liveBadge) is NOT a
// given of this screen -- the way here is open hours before the start. It
// shows only inside start <= now < start + duration, for a scheduled or live
// practice, and only from the practice the route names.
//
// VEmptyState is used for three T-35 states (host / cancelled / resolve-404),
// not as a general loading/error ladder. FE-49 (product decision
// 2026-11-02): Check-in is HIDDEN once the booking has one or the practice
// has started (the locked "checked-in" plate is gone with the button), and
// the leave button is deleted entirely -- no state renders it; the student
// action still never shows for the practice's own master or in the master
// zone.
//
// Because both stores are mocked getters (not reactive refs), state must be
// set BEFORE mount() -- mutating bookingsState/practicesState mid-test does
// NOT trigger a recompute (same caveat as PracticeDetailView.test.ts:60-97;
// the getters read a plain closure variable, so Vue's reactivity system has
// nothing to track). Every test sets its fixture, then mounts once.
//
// T-35 SUPERSEDES TWO THINGS THIS FILE USED TO COVER, and the report says so
// rather than letting the coverage look silently dropped:
//   (a) the AUDIT-0520-02 https guard. It policed a master-typed string; that
//       field no longer exists, and every URL this screen can open now comes
//       from our own database through the resolve endpoint.
//   (b) N1's not-booked empty state (i18n:user.screens.practiceLive.notBooked).
//       A person with no booking is no
//       longer stonewalled -- they are offered the guest entry, which is what
//       the wrapper is for. The honest "will not be counted" mark took its
//       place.
//
// ⚠ FINDING RESOLVED (FE-78.2, 2026-10-03): the gate now keys on the machine
// status (`result.status !== 409`) instead of matching the word "already" in
// the human-readable error. The 409 case is suppressed, a real failure toasts.
// NOTE: a real failure still opens Zoom afterwards -- the ticket scoped the fix
// to the toast gate only; if that is wrong too, it is a separate decision.
//
// STANDALONE F4 SUPERSEDES THE LINK. Zoom now runs INSIDE VELO (Meeting SDK,
// client view): the join/start buttons (i18n:user.screens.practiceLive.join /
// i18n:user.screens.practiceLive.start) ask the server for SDK parameters
// (joinZoomSdk) and hand them to platform/zoom-sdk.ts (enterZoomMeeting). Every
// assertion that used to read `openLink(<zoom url>)` now reads those two
// calls, and `openLink` is asserted NEVER called. The guest branch inverted
// (owner decision 12: no guest entry from the app -- the not-booked state
// (i18n:user.screens.practiceLive.notBooked) and the
// way to the practice), and the host branch no longer sends the owner away:
// he starts right here. One view, two zones: routeName decides.
//
// vue-router: mocked, never built. `platform`: mocked via the
// `get platform()` trick (stores/auth.test.ts:52-55) -- required because
// @/stores/auth (pulled in transitively by other screens' precedent) imports
// @/platform eagerly; referencing a spy at the mock factory's top level
// without the getter throws "Cannot access before initialization" the moment
// the mocked module loads, before this file's own consts exist.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { describe, it, expect, vi, beforeEach, afterEach, onTestFinished } from 'vitest'
import { createApp, nextTick, reactive, ref, type App } from 'vue'
import { setActivePinia, createPinia, type Pinia } from 'pinia'
import PracticeLiveView from '@/views/user/PracticeLiveView.vue'
import type { ClosedPractice } from '@/utils/closedPractice'
import type {
  BookingWithPracticeResponse,
  EntryResolveResponse,
  PracticeResponse,
  UserResponse,
} from '@/api/types'
import { ApiResponseError } from '@/api/client'
import { applyInstanceConfig } from '@/platform/instance'
import { useAuthStore } from '@/stores/auth'
import { useMeetOutageStore } from '@/stores/meetOutage'
import { SKIN_BRAND } from 'virtual:skin-brand'

const push = vi.fn()
const back = vi.fn()
const routeParams: { practiceId: string } = { practiceId: 'p1' }
const routeState: { name: string } = { name: 'practice-live' }
/** The guard the screen registers with onBeforeRouteLeave (F4). */
let leaveGuard: (() => boolean) | null = null
/** What router.resolve() would give for the two leaveUrl targets. */
function hrefFor(to: { name: string; params?: { practiceId?: string } }): string {
  if (to.name === 'user-feedback') return `/user/feedback/${to.params?.practiceId}`
  if (to.name === 'master-dashboard') return '/master/dashboard'
  throw new Error(`unexpected resolve target ${to.name}`)
}
vi.mock('vue-router', () => ({
  useRouter: () => ({
    push,
    back,
    resolve: (to: { name: string; params?: { practiceId?: string } }) => ({ href: hrefFor(to) }),
  }),
  useRoute: () => ({ params: routeParams, name: routeState.name }),
  onBeforeRouteLeave: (fn: () => boolean) => {
    leaveGuard = fn
  },
}))

const toastError = vi.fn()
const toastInfo = vi.fn()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: toastError, success: vi.fn(), info: toastInfo }),
}))

// T-35: the screen asks the server how THIS user enters. Mocked at the API
// boundary -- the decision under test on this side is what the screen RENDERS
// for each kind, not how the ladder is computed (that lives in the backend's
// resolve_zoom_entry and is proved by its own doubles).
const resolveEntry = vi.fn()
const joinZoomSdk = vi.fn()
const moveToZoom = vi.fn()
vi.mock('@/api/practices', () => ({
  moveToZoom: (id: string) => moveToZoom(id),
  resolveEntry: (...args: Parameters<typeof resolveEntry>) => resolveEntry(...args),
  joinZoomSdk: (...args: Parameters<typeof joinZoomSdk>) => joinZoomSdk(...args),
}))

/** Whether the call screen's own chunk fails to load. */
const callChunk = { lost: false }
/** The call screen of a practice on meet: what it was given, and its exit. */
const meetCallProps: {
  current:
    | (Record<string, unknown> & {
        prepare: () => Promise<void>
        onClose: (attended: boolean) => void
        onZoom: (entry: EntryResolveResponse | null) => void
      })
    | null
} = { current: null }
vi.mock('@/views/user/meetCall/MeetCall.vue', async () => {
  const { h } = await import('vue')
  const stub = (_: unknown, { attrs }: { attrs: Record<string, unknown> }) => {
    const camel = Object.fromEntries(
      Object.entries(attrs).map(([k, v]) => [k.replace(/-(.)/g, (_m, c) => c.toUpperCase()), v]),
    )
    meetCallProps.current = camel as unknown as typeof meetCallProps.current
    return h('div', { 'data-testid': 'call' })
  }
  const screen = Object.assign(stub, { inheritAttrs: false })
  return {
    __esModule: true,
    get default() {
      if (callChunk.lost) throw new Error('Failed to fetch dynamically imported module')
      return screen
    },
  }
})

const openLink = vi.fn()
const hapticFeedback = vi.fn()
const platformFlags = { cameraBlocked: false }
vi.mock('@/platform', () => ({
  get platform() {
    return {
      name: 'standalone' as const,
      openLink,
      hapticFeedback,
      cameraBlockedByHost: () => platformFlags.cameraBlocked,
    }
  },
}))

// F4: the SDK boundary. Mocked as a module -- loading the real SDK in
// happy-dom would be both slow and meaningless; what this screen owns is
// WHAT it hands over and WHERE leaving goes, not Zoom's own client.
const enterZoomMeeting = vi.fn()
const leaveZoomMeeting = vi.fn()
const setZoomInsetTop = vi.fn()
const sdkState = { loaded: false }
vi.mock('@/platform/zoom-sdk', () => ({
  enterZoomMeeting: (...args: unknown[]) => enterZoomMeeting(...args),
  leaveZoomMeeting: () => leaveZoomMeeting(),
  setZoomInsetTop: (v: string) => setZoomInsetTop(v),
  zoomSdkLoaded: () => sdkState.loaded,
  appUrl: (path: string) => `https://app.test${path}`,
}))

// F4 fix: the top safe area comes from useSafeArea() -- the app's single
// source. A real ref so a change can be observed by the screen's watch.
const safeTop = ref('59px')
vi.mock('@/composables/useSafeArea', () => ({
  useSafeArea: () => ({ contentSafeTopCss: safeTop }),
}))

/** The server's SDK parameters for an attendee (role 0). */
const ATTENDEE_JOIN = {
  sdk_key: 'sdk-key',
  signature: 'sig',
  meeting_number: '123456',
  password: 'pw',
  user_name: 'Ученик User',
  role: 0,
  tk: 'tk-abc',
  user_email: 'user-1@users.velo.invalid',
  zak: null,
}
/** The server's SDK parameters for the host (role 1). */
const HOST_JOIN = { ...ATTENDEE_JOIN, role: 1, tk: null, user_email: null, zak: 'zak-xyz' }

// -- practices store (dependency) --
const practicesState: {
  selected: PracticeResponse | null
  selectedError: string | null
  selectedGone: boolean
  selectedClosed: ClosedPractice | null
} = {
  selected: null,
  selectedError: null,
  selectedGone: false,
  selectedClosed: null,
}
/** The card is refused, as the store keeps it; `closed` -- the server says whose it is. */
function refuseCard(closed: ClosedPractice | null = null): void {
  practicesState.selectedError = 'refused'
  practicesState.selectedGone = true
  practicesState.selectedClosed = closed
}
const fetchPractice = vi.fn()
vi.mock('@/stores/practices', () => ({
  usePracticesStore: () => ({
    get selected() {
      return practicesState.selected
    },
    get selectedError() {
      return practicesState.selectedError
    },
    get selectedGone() {
      return practicesState.selectedGone
    },
    get selectedClosed() {
      return practicesState.selectedClosed
    },
    fetchPractice,
  }),
}))

// -- the bookings list and the join mutation (dependencies, FE-166 step 3):
//    how the list loads and what the join refreshes is
//    composables/queries/bookings.test.ts's business. `useMyBookings` counts
//    its readers (the list's query loads itself when read); `joinBooking`
//    stands for mutateAsync: it resolves on success and rejects with the raw
//    API error. FE-49: there is no leave mutation -- the screen no longer
//    consumes one (the leave button is deleted). --
const bookingsState = reactive<{ bookings: BookingWithPracticeResponse[] }>({ bookings: [] })
const useMyBookings = vi.fn()
// The next page of the list: a test sets the two to put a booking beyond the first page.
const bookingPages = reactive({ hasMore: false })
const loadMoreBookings = vi.fn()
const joinBooking = vi.fn()
vi.mock('@/composables/queries/bookings', async () => {
  const { computed } = await import('vue')
  return {
    useMyBookings: () => {
      useMyBookings()
      return {
        bookings: computed(() => bookingsState.bookings),
        settled: computed(() => true),
        hasMore: computed(() => bookingPages.hasMore),
        loadMore: loadMoreBookings,
      }
    },
    useJoinBooking: () => ({ mutateAsync: joinBooking }),
  }
})

function practice(overrides: Partial<PracticeResponse> = {}): PracticeResponse {
  return {
    id: 'p1',
    master_id: 'master_1',
    master_name: 'Мастер',
    practice_type: 'live',
    status: 'live',
    title: 'Утренняя медитация',
    description: null,
    scheduled_at: '2026-07-20T10:00:00Z',
    duration_minutes: 60,
    timezone: 'UTC',
    max_participants: 20,
    current_participants: 5,
    parent_practice_id: null,
    is_free: true,
    price_cents: 0,
    currency: 'EUR',
    direction: 'meditation',
    created_at: '2026-07-01T00:00:00Z',
    updated_at: null,
    ...overrides,
  }
}

function booking(
  overrides: Partial<BookingWithPracticeResponse> = {},
): BookingWithPracticeResponse {
  return {
    id: 'b1',
    practice_id: 'p1',
    user_id: 'user_1',
    status: 'confirmed',
    purchase_id: null,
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
    practice: {
      id: 'p1',
      title: 'Утренняя медитация',
      practice_type: 'live',
      status: 'live',
      scheduled_at: '2026-07-20T10:00:00Z',
      duration_minutes: 60,
      timezone: 'UTC',
      master_id: 'master_1',
      master_name: 'Мастер',
      direction: 'meditation',
      is_free: true,
      price_cents: 0,
      currency: 'EUR',
    },
    ...overrides,
  }
}

let app: App | null = null
let host: HTMLElement | null = null
let pinia: Pinia

// Real Pinia installed even though every store this screen reads is mocked
// wholesale above -- its children resolve stores of their own (VButton/VCard
// do not, but the pattern is load-bearing repo-wide; kept for consistency
// with every other screen test, PracticeDetailView.test.ts:190-196).
function mount(): HTMLElement {
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp(PracticeLiveView).use(createTestI18n())
  app.use(pinia)
  app.mount(host)
  return host
}

async function flush(): Promise<void> {
  await nextTick()
  await nextTick()
  await nextTick()
}

function text(): string {
  return host?.textContent ?? ''
}
function enterBtn(): HTMLButtonElement | null {
  return host?.querySelector<HTMLButtonElement>('.v-btn--primary') ?? null
}
function checkinBtn(): HTMLButtonElement | null {
  return host?.querySelector<HTMLButtonElement>('.v-btn--secondary') ?? null
}
function liveBadge(): HTMLElement | null {
  return host?.querySelector<HTMLElement>('.live__badge') ?? null
}
function backBtn(): HTMLButtonElement | null {
  return host?.querySelector<HTMLButtonElement>('.live__back') ?? null
}
function emptyState(): HTMLElement | null {
  return host?.querySelector('.v-empty') ?? null
}
/** A button by its visible text -- the guest state's own button is primary
 * too, so «the entry button» is found by what it says. */
function buttonByText(label: string): HTMLButtonElement | undefined {
  return Array.from(host?.querySelectorAll<HTMLButtonElement>('button') ?? []).find(
    (b) => b.textContent?.trim() === label,
  )
}

beforeEach(() => {
  pinia = createPinia()
  setActivePinia(pinia)

  practicesState.selected = null
  practicesState.selectedError = null
  practicesState.selectedGone = false
  practicesState.selectedClosed = null
  bookingsState.bookings = []
  bookingPages.hasMore = false
  loadMoreBookings.mockReset()
  fetchPractice.mockReset()
  useMyBookings.mockReset()
  joinBooking.mockReset()
  openLink.mockReset()
  // Default: a booked user with a personal entry -- the ordinary case every
  // non-Zoom test in this file assumes. F4: the body carries `kind` only.
  resolveEntry.mockReset()
  resolveEntry.mockResolvedValue({ kind: 'personal' })
  joinZoomSdk.mockReset()
  joinZoomSdk.mockResolvedValue(ATTENDEE_JOIN)
  enterZoomMeeting.mockReset()
  enterZoomMeeting.mockResolvedValue(undefined)
  leaveZoomMeeting.mockReset()
  sdkState.loaded = false
  platformFlags.cameraBlocked = false
  routeState.name = 'practice-live'
  leaveGuard = null
  safeTop.value = '59px'
  setZoomInsetTop.mockReset()
  toastInfo.mockReset()
  hapticFeedback.mockReset()
  toastError.mockReset()
  push.mockReset()
  back.mockReset()
  routeParams.practiceId = 'p1'
})

afterEach(() => {
  app?.unmount()
  host?.remove()
  app = null
  host = null
  vi.clearAllMocks()
  vi.useRealTimers()
})

describe('PracticeLiveView', () => {
  // ===========================================================================
  describe('content', () => {
    it('before the practice resolves: renders the fallback title/master, not blank', () => {
      mount()

      expect(text()).toContain('Практика')
      expect(text()).toContain('с Мастером')
    })

    it('with the practice loaded: renders its real title and master', () => {
      practicesState.selected = practice({ title: 'Вечерняя йога', master_name: 'Анна' })
      mount()

      expect(text()).toContain('Вечерняя йога')
      expect(text()).toContain('с Анна')
    })

    it("another screen's practice still in the store: the fallback, not its title or badge", () => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2026-07-20T10:30:00Z'))
      practicesState.selected = practice({ id: 'p2', title: 'Вечерняя йога' })
      mount()

      expect(text()).toContain('Практика')
      expect(text()).not.toContain('Вечерняя йога')
      expect(liveBadge()).toBeNull()
    })
  })

  // ===========================================================================
  // FE-403. The default fixture runs 2026-07-20 10:00-11:00 UTC.
  describe('live badge: only while the practice runs', () => {
    function at(iso: string): void {
      vi.useFakeTimers()
      vi.setSystemTime(new Date(iso))
    }

    it.each([
      ['ten hours before the start', '2026-07-20T00:00:00Z', false],
      ['at the start', '2026-07-20T10:00:00Z', true],
      ['a second before the end', '2026-07-20T10:59:59Z', true],
      ['at the end', '2026-07-20T11:00:00Z', false],
    ])('%s: shown = %s', (_label, time, shown) => {
      at(time)
      practicesState.selected = practice()
      mount()

      expect(liveBadge() !== null).toBe(shown)
    })

    it.each([
      // The server flips to 'live' on a poll, so it can lag the start.
      ['scheduled', true],
      ['live', true],
      ['completed', false],
      ['cancelled', false],
    ] as const)('inside the window, status %s: shown = %s', (status, shown) => {
      at('2026-07-20T10:30:00Z')
      practicesState.selected = practice({ status })
      mount()

      expect(liveBadge() !== null).toBe(shown)
    })

    it('follows the clock while the screen stays open: appears at the start, goes at the end', async () => {
      at('2026-07-20T09:59:00Z')
      practicesState.selected = practice({ status: 'scheduled' })
      mount()
      expect(liveBadge()).toBeNull()

      await vi.advanceTimersByTimeAsync(60_000)
      expect(liveBadge()?.textContent).toContain('В эфире')

      await vi.advanceTimersByTimeAsync(60 * 60_000)
      expect(liveBadge()).toBeNull()
    })
  })

  // ===========================================================================
  describe('onMounted data fetch', () => {
    it('fetches the practice when nothing is selected yet', () => {
      mount()

      expect(fetchPractice).toHaveBeenCalledWith('p1')
    })

    it('refetches even the already selected practice: it may have moved since (FE-403)', () => {
      practicesState.selected = practice({ id: 'p1' })
      mount()

      expect(fetchPractice).toHaveBeenCalledWith('p1')
    })
  })
  // ===========================================================================
  // T-35: THE SCREEN NO LONGER CHOOSES A LINK.
  //
  // What used to live here was the client-side ladder (personal link, else the
  // manual practice.zoom_link, else "pending") plus the AUDIT-0520-02 https
  // guard that policed it. Both are gone from this file because both are gone
  // from the screen: the manual rung was deleted with its column, and the
  // remaining decision -- personal / guest / host / pending / failed /
  // cancelled -- is made by the server (GET /practices/{id}/entry).
  //
  // The https guard is not "dropped": every URL this screen can now open came
  // out of our own database via that endpoint, not out of a field a master
  // typed. There is no longer an untrusted string to guard.
  //
  // What IS asserted here is that each kind renders honestly and that the
  // button cannot open something that does not exist.
  describe('T-35: rendering the server resolution', () => {
    it('personal: Войти enters THROUGH THE SDK with the server parameters, leaving to feedback -- no link is opened', async () => {
      // F4: this opened the personal link (openLink) -- right while Zoom was
      // outside. The same outcome now: the person whose attendance can be
      // recorded enters with HIS entry, inside VELO.
      practicesState.selected = practice()
      bookingsState.bookings = [booking({ joined_at: '2026-07-20T10:00:00Z' })]
      resolveEntry.mockResolvedValue({ kind: 'personal' })
      mount()
      await flush()

      expect(enterBtn()?.disabled).toBe(false)
      enterBtn()?.click()
      await flush()
      expect(joinZoomSdk).toHaveBeenCalledWith('p1')
      expect(enterZoomMeeting).toHaveBeenCalledWith(
        ATTENDEE_JOIN,
        'https://app.test/user/feedback/p1',
        // F4 fix: + the top safe area for the meeting's root (useSafeArea).
        { insetTop: '59px' },
      )
      expect(openLink).not.toHaveBeenCalled()
    })

    it('guest: «Вы не записаны» and the way to the practice -- NO entry inside the app (owner decision 12)', async () => {
      // F4 inverts what this asserted (a guest let in by the shared link):
      // the app offers no guest entry; booking is where the entry comes from.
      practicesState.selected = practice()
      bookingsState.bookings = []
      resolveEntry.mockResolvedValue({ kind: 'guest' })
      mount()
      await flush()

      expect(emptyState()?.textContent).toContain('Вы не записаны')
      expect(buttonByText('Войти')).toBeUndefined()
      buttonByText('К практике')?.click()
      await flush()
      expect(push).toHaveBeenCalledWith({ name: 'practice-detail', params: { id: 'p1' } })
      expect(joinZoomSdk).not.toHaveBeenCalled()
      expect(openLink).not.toHaveBeenCalled()
    })

    it.each(['guest', 'pending', 'failed'] as const)(
      'closed to this viewer (%s, the card is 404): the explanation replaces the card and every action (FE-447)',
      async (kind) => {
        refuseCard()
        resolveEntry.mockResolvedValue({ kind })
        mount()
        await flush()

        expect(emptyState()?.textContent).toContain('Страница недоступна')
        expect(emptyState()?.textContent).toContain('только ученикам мастера')
        expect(host?.querySelector('.live__info')).toBeNull()
        expect(host?.querySelector('.live__video')).toBeNull()
        expect(host?.querySelectorAll('.live__actions button')).toHaveLength(0)
      },
    )

    // The words live in the brand packages: with no package the key shows.
    it('closed, and the server says whose: the only action is the message to the master (FE-447)', async () => {
      refuseCard({ audience: 'group', masterId: 'master_1', masterName: 'Анна' })
      resolveEntry.mockResolvedValue({ kind: 'guest' })
      mount()
      await flush()

      expect(emptyState()?.textContent).toContain('user.screens.practiceClosed.group')
      expect(text()).not.toContain('Страница недоступна')
      expect(host?.querySelector('.live__info')).toBeNull()
      const actions = Array.from(host?.querySelectorAll('.live__actions button') ?? [])
      expect(actions.map((b) => b.textContent?.trim())).toEqual(['Написать сообщение'])
    })

    it.each([
      ['refused', true],
      ['not refused', false],
    ])(
      'cancelled, the card is %s: it says so and offers no Check-in (FE-447)',
      async (_, refused) => {
        if (refused) refuseCard()
        else
          practicesState.selected = practice({
            status: 'cancelled',
            scheduled_at: '2099-01-01T10:00:00Z',
          })
        resolveEntry.mockResolvedValue({ kind: 'cancelled' })
        mount()
        await flush()

        expect(text()).toContain('Практика отменена')
        expect(host?.querySelector('.live__info') === null).toBe(refused)
        expect(host?.querySelectorAll('.live__actions button')).toHaveLength(0)
      },
    )

    it.each(['guest', 'pending', 'failed'] as const)(
      'the card has not answered yet (%s): no action a stranger would lose (FE-447)',
      async (kind) => {
        resolveEntry.mockResolvedValue({ kind })
        mount()
        await flush()

        expect(host?.querySelector('[data-testid="live-undecided"]')).not.toBeNull()
        expect(host?.querySelectorAll('.live__actions button')).toHaveLength(0)
      },
    )

    it('the entry has not answered yet: no action either (FE-447)', () => {
      refuseCard()
      resolveEntry.mockReturnValue(new Promise(() => {}))
      mount()

      expect(host?.querySelectorAll('.live__actions button')).toHaveLength(0)
    })

    it('the card failed otherwise: a person not booked still gets the way to the practice (FE-447)', async () => {
      practicesState.selectedError = 'boom'
      resolveEntry.mockResolvedValue({ kind: 'guest' })
      mount()
      await flush()

      expect(text()).toContain('К практике')
    })

    it('a 404 card never takes away an entry the server gave', async () => {
      refuseCard()
      resolveEntry.mockResolvedValue({ kind: 'personal' })
      mount()
      await flush()

      expect(text()).not.toContain('Страница недоступна')
      expect(enterBtn()?.disabled).toBe(false)
    })

    it('pending: honest wait, button disabled, nothing entered -- a confirmed booking is NEVER downgraded to a guest entry (that is what produced the false NO_SHOW)', async () => {
      practicesState.selected = practice()
      bookingsState.bookings = [booking()]
      resolveEntry.mockResolvedValue({ kind: 'pending' })
      mount()
      await flush()

      expect(text()).toContain('Вход готовится')
      expect(enterBtn()?.disabled).toBe(true)
      enterBtn()?.click()
      await flush()
      expect(joinZoomSdk).not.toHaveBeenCalled()
    })

    it('failed: distinct from pending -- the permanent-failure copy, not the spinner copy', async () => {
      practicesState.selected = practice()
      bookingsState.bookings = [booking()]
      resolveEntry.mockResolvedValue({ kind: 'failed' })
      mount()
      await flush()

      expect(text()).toContain('Не удалось создать встречу')
      expect(text()).not.toContain('Вход готовится')
      expect(enterBtn()?.disabled).toBe(true)
    })

    it('host: the owner starts his meeting HERE, as host, leaving to his dashboard -- and is never handed a guest seat or the student actions', async () => {
      // F4: this told the owner to go and start from the master screen (the
      // start-ticket flow lived there). He now starts right here, inside VELO.
      practicesState.selected = practice()
      bookingsState.bookings = []
      resolveEntry.mockResolvedValue({ kind: 'host' })
      joinZoomSdk.mockResolvedValue(HOST_JOIN)
      mount()
      await flush()

      expect(checkinBtn()).toBeNull()
      buttonByText('Начать')?.click()
      await flush()
      // F4 fix: + the top safe area for the meeting's root (useSafeArea).
      expect(enterZoomMeeting).toHaveBeenCalledWith(
        HOST_JOIN,
        'https://app.test/master/dashboard',
        {
          insetTop: '59px',
        },
      )
      expect(openLink).not.toHaveBeenCalled()
    })

    it('cancelled: honest state, no entry offered', async () => {
      practicesState.selected = practice()
      bookingsState.bookings = [booking()]
      resolveEntry.mockResolvedValue({ kind: 'cancelled' })
      mount()
      await flush()

      expect(emptyState()?.textContent).toContain('Практика отменена')
      expect(enterBtn()).toBeNull()
    })

    // Links (D4): 'unavailable' fell into the generic join branch
    // (i18n:user.screens.practiceLive.join).
    it('unavailable: honest state, no «Войти» (a live booking whose entry will not come)', async () => {
      practicesState.selected = practice()
      bookingsState.bookings = [booking()]
      resolveEntry.mockResolvedValue({ kind: 'unavailable' })
      mount()
      await flush()

      expect(emptyState()?.textContent).toContain('Вход в Zoom недоступен')
      expect(emptyState()?.textContent).toContain('поддержку')
      expect(enterBtn()).toBeNull()
    })

    // FE-197: a practice on meet is entered through our own call screen, never
    // through the Zoom SDK. The screen itself is covered by e2e/meet-call.spec.ts
    // and its composables' tests; here it is a double.
    describe('platform meet', () => {
      const call = (): HTMLElement | null => document.querySelector('[data-testid="call"]')
      /** Press the way in and wait for the screen's own chunk. */
      const openCall = async (label: string): Promise<void> => {
        buttonByText(label)?.click()
        await vi.waitFor(() => expect(call()).not.toBeNull())
      }
      beforeEach(() => (meetCallProps.current = null))

      it('the button opens the call; the booking is marked only on the way in', async () => {
        practicesState.selected = practice()
        bookingsState.bookings = [booking()]
        resolveEntry.mockResolvedValue({ kind: 'personal', platform: 'meet' })
        mount()
        await flush()
        await openCall('Войти')
        expect(meetCallProps.current).toMatchObject({ practiceId: 'p1', isHost: false })
        expect(joinZoomSdk).not.toHaveBeenCalled()
        expect(joinBooking).not.toHaveBeenCalled()
        await meetCallProps.current?.prepare()
        expect(joinBooking).toHaveBeenCalledTimes(1)
      })

      it('the screen did not load: said so, and the button works again', async () => {
        practicesState.selected = practice()
        bookingsState.bookings = [booking()]
        resolveEntry.mockResolvedValue({ kind: 'personal', platform: 'meet' })
        mount()
        await flush()
        callChunk.lost = true
        buttonByText('Войти')?.click()
        await vi.waitFor(() =>
          expect(toastError).toHaveBeenCalledWith('user.screens.meetCall.end.failed.title'),
        )
        await flush()
        expect(call()).toBeNull()
        expect(buttonByText('Войти')?.disabled).toBe(false)
        callChunk.lost = false
        await openCall('Войти')
      })

      it('the host opens it as the host, with no booking to mark', async () => {
        practicesState.selected = practice()
        bookingsState.bookings = []
        resolveEntry.mockResolvedValue({ kind: 'host', platform: 'meet' })
        mount()
        await flush()
        await openCall('Начать')

        expect(meetCallProps.current).toMatchObject({ isHost: true })
        await meetCallProps.current?.prepare()
        expect(joinBooking).not.toHaveBeenCalled()
      })

      it.each([
        ['personal', { name: 'user-feedback', params: { practiceId: 'p1' } }],
        ['host', { name: 'master-dashboard' }],
      ])('after the call %s goes on to %o', async (kind, target) => {
        practicesState.selected = practice()
        bookingsState.bookings = [booking()]
        resolveEntry.mockResolvedValue({ kind, platform: 'meet' })
        mount()
        await flush()
        await openCall(kind === 'host' ? 'Начать' : 'Войти')
        meetCallProps.current?.onClose(true)
        expect(push).toHaveBeenCalledWith(target)
      })

      it('closed before the call: back here, with the entry asked anew', async () => {
        practicesState.selected = practice()
        bookingsState.bookings = [booking()]
        resolveEntry.mockResolvedValue({ kind: 'personal', platform: 'meet' })
        mount()
        await flush()
        await openCall('Войти')
        meetCallProps.current?.onClose(false)
        await flush()
        expect(call()).toBeNull()
        expect(push).not.toHaveBeenCalled()
        expect(resolveEntry).toHaveBeenCalledTimes(2)
      })

      // FE-505: the session goes on in Zoom. Whom the call screen lets do it
      // is meetCall/MeetCall.test.ts's business.
      describe('moved to Zoom', () => {
        const MOVED = 'user.screens.meetCall.end.moved.title'
        const ACTION = 'user.screens.meetCall.move.action'
        const inZoom = (kind: string) => ({ kind, platform: 'zoom', meeting_fallback: true })
        const onMeet = (kind: string) => ({ kind, platform: 'meet' })

        beforeEach(() => {
          moveToZoom.mockReset()
          practicesState.selected = practice()
          bookingsState.bookings = [booking()]
          useAuthStore().user = { id: 'master_1' } as UserResponse
        })

        it('by the host from the call: straight into Zoom with the way in the move gave', async () => {
          resolveEntry.mockResolvedValue(onMeet('host'))
          joinZoomSdk.mockResolvedValue(HOST_JOIN)
          mount()
          await flush()
          await openCall('Начать')
          meetCallProps.current?.onZoom(inZoom('host') as EntryResolveResponse)
          await flush()

          expect(call()).toBeNull()
          expect(resolveEntry).toHaveBeenCalledOnce()
          expect(enterZoomMeeting).toHaveBeenCalledOnce()
        })

        it('the person booked follows from the call: asked anew, then into Zoom', async () => {
          resolveEntry.mockResolvedValueOnce(onMeet('personal'))
          resolveEntry.mockResolvedValue(inZoom('personal'))
          mount()
          await flush()
          await openCall('Войти')
          meetCallProps.current?.onZoom(null)
          await flush()
          await flush()

          expect(call()).toBeNull()
          expect(enterZoomMeeting).toHaveBeenCalledOnce()
        })

        describe('while the way in is asked anew', () => {
          let answer!: (entry: unknown) => void
          beforeEach(async () => {
            resolveEntry.mockResolvedValueOnce(onMeet('personal'))
            resolveEntry.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
            mount()
            await flush()
            await openCall('Войти')
            meetCallProps.current?.onZoom(null)
            await flush()
          })

          it('the button is held: the call that was left does not open again', async () => {
            expect(call()).toBeNull()
            expect(enterBtn()?.disabled).toBe(true)
            enterBtn()?.click()
            await flush()
            expect(call()).toBeNull()

            answer(inZoom('personal'))
            await flush()
            await flush()
            expect(call()).toBeNull()
            expect(enterZoomMeeting).toHaveBeenCalledOnce()
            await vi.waitFor(() => expect(enterBtn()?.disabled).toBe(false))
          })

          it('the person left the screen: Zoom is not entered, the booking not marked', async () => {
            app?.unmount()
            app = null
            answer(inZoom('personal'))
            await flush()
            expect(joinBooking).not.toHaveBeenCalled()
            expect(joinZoomSdk).not.toHaveBeenCalled()
          })
        })

        it('left while Zoom is asked for its parameters: the page is not taken over', async () => {
          let params!: (join: unknown) => void
          joinZoomSdk.mockReturnValue(new Promise((resolve) => (params = resolve)))
          resolveEntry.mockResolvedValue(onMeet('host'))
          mount()
          await flush()
          await openCall('Начать')
          meetCallProps.current?.onZoom(inZoom('host') as EntryResolveResponse)
          await flush()
          expect(joinZoomSdk).toHaveBeenCalledOnce()
          app?.unmount()
          app = null
          params(HOST_JOIN)
          await flush()
          expect(enterZoomMeeting).not.toHaveBeenCalled()
        })

        it('the way in still says meet, or does not answer: stays here, enters nothing', async () => {
          resolveEntry.mockResolvedValue(onMeet('personal'))
          mount()
          await flush()
          await openCall('Войти')
          meetCallProps.current?.onZoom(null)
          await flush()
          await openCall('Войти')
          resolveEntry.mockRejectedValue(new Error('offline'))
          meetCallProps.current?.onZoom(null)
          await flush()

          expect(call()).toBeNull()
          expect(joinZoomSdk).not.toHaveBeenCalled()
        })

        it('opened later: says where the session went, and the same button leads there', async () => {
          resolveEntry.mockResolvedValue(inZoom('personal'))
          mount()
          await flush()
          expect(text()).toContain(MOVED)
          buttonByText('Войти')?.click()
          await flush()
          expect(enterZoomMeeting).toHaveBeenCalledOnce()
        })

        it.each([
          ['a session that was always in Zoom', { kind: 'personal', platform: 'zoom' }],
          ['somebody not booked', inZoom('guest')],
          ['a cancelled one', inZoom('cancelled')],
        ])('%s: no word of it', async (_label, entry) => {
          resolveEntry.mockResolvedValue(entry)
          mount()
          await flush()
          expect(text()).not.toContain(MOVED)
        })

        it('while Zoom registers the person: asked every five seconds until the way in is there', async () => {
          vi.useFakeTimers()
          resolveEntry.mockResolvedValueOnce(inZoom('pending'))
          resolveEntry.mockRejectedValueOnce(new Error('offline'))
          resolveEntry.mockResolvedValue(inZoom('personal'))
          mount()
          await flush()
          expect(text()).toContain(MOVED)
          await vi.advanceTimersByTimeAsync(4_999)
          expect(resolveEntry).toHaveBeenCalledTimes(1)
          await vi.advanceTimersByTimeAsync(1)
          expect(resolveEntry).toHaveBeenCalledTimes(2)
          await vi.advanceTimersByTimeAsync(5_000)
          expect(buttonByText('Войти')?.disabled).toBe(false)
          await vi.advanceTimersByTimeAsync(60_000)
          expect(resolveEntry).toHaveBeenCalledTimes(3)
        })

        it('left while it registers: asked no more', async () => {
          vi.useFakeTimers()
          resolveEntry.mockResolvedValue(inZoom('pending'))
          mount()
          await flush()
          app?.unmount()
          app = null
          await vi.advanceTimersByTimeAsync(60_000)
          expect(resolveEntry).toHaveBeenCalledTimes(1)
        })

        it('left in the middle of the question: a failed answer starts no new one', async () => {
          vi.useFakeTimers()
          resolveEntry.mockResolvedValueOnce(inZoom('pending'))
          let fail!: (e: Error) => void
          resolveEntry.mockReturnValueOnce(new Promise((_resolve, reject) => (fail = reject)))
          mount()
          await flush()
          await vi.advanceTimersByTimeAsync(5_000)
          app?.unmount()
          app = null
          fail(new Error('offline'))
          await vi.advanceTimersByTimeAsync(60_000)
          expect(resolveEntry).toHaveBeenCalledTimes(2)
        })

        it('pending on meet is not asked about over and over', async () => {
          vi.useFakeTimers()
          resolveEntry.mockResolvedValue(onMeet('pending'))
          mount()
          await flush()
          await vi.advanceTimersByTimeAsync(60_000)
          expect(resolveEntry).toHaveBeenCalledTimes(1)
        })

        it('the call did not open: the master moves it here, the start is then in Zoom', async () => {
          resolveEntry.mockResolvedValue(onMeet('host'))
          moveToZoom.mockResolvedValue(inZoom('host'))
          joinZoomSdk.mockResolvedValue(HOST_JOIN)
          mount()
          await flush()
          expect(buttonByText(ACTION)).toBeUndefined()

          useMeetOutageStore().remember('p1')
          await flush()
          buttonByText(ACTION)?.click()
          await flush()
          document
            .querySelector<HTMLElement>('[data-testid="move-to-zoom"] button:last-of-type')
            ?.click()
          await flush()
          await flush()

          expect(moveToZoom).toHaveBeenCalledExactlyOnceWith('p1')
          expect(buttonByText(ACTION)).toBeUndefined()
          expect(enterZoomMeeting).not.toHaveBeenCalled()
          buttonByText('Начать')?.click()
          await flush()
          expect(enterZoomMeeting).toHaveBeenCalledOnce()
        })

        it.each([
          ['the meeting was never made', 'failed', 'master_1', true],
          ['the server says it is unavailable', 'unavailable', 'master_1', true],
          ['the same for a person booked', 'unavailable', 'user_1', false],
        ])('%s: move offered = %s for %s', async (_label, kind, userId, offered) => {
          useAuthStore().user = { id: userId } as UserResponse
          resolveEntry.mockResolvedValue(onMeet(kind))
          mount()
          await flush()
          expect(buttonByText(ACTION) !== undefined).toBe(offered)
        })

        it('zoom option off (FE-163): no move', async () => {
          applyInstanceConfig({ options: { zoom: 'false' } })
          onTestFinished(() => applyInstanceConfig(null))
          resolveEntry.mockResolvedValue(onMeet('unavailable'))
          mount()
          await flush()
          expect(buttonByText(ACTION)).toBeUndefined()
        })
      })

      // The words of a meet practice live in the brand packages; in a unit
      // test their keys stand in for them.
      it.each([
        ['guest', 'user.screens.meetCall.entry.notBookedHint'],
        ['unavailable', 'user.screens.meetCall.entry.unavailableText'],
      ])('%s: explained without a word about Zoom', async (kind, key) => {
        practicesState.selected = practice()
        bookingsState.bookings = []
        resolveEntry.mockResolvedValue({ kind, platform: 'meet' })
        mount()
        await flush()
        expect(emptyState()?.textContent).toContain(key)
        expect(emptyState()?.textContent).not.toContain('Zoom')
      })
    })

    it('the resolve call 404s (a well-formed deep link naming a deleted practice): an honest error, NEVER an empty screen', async () => {
      practicesState.selected = practice()
      bookingsState.bookings = []
      resolveEntry.mockRejectedValue(new ApiResponseError(404, 'Not found', 'not_found'))
      mount()
      await flush()

      expect(emptyState()?.textContent).toContain('Практика не найдена')
      expect(enterBtn()).toBeNull()
    })

    it('the resolve call fails on the network / 5xx: a load error with Retry, NOT «not found» (FE-242)', async () => {
      practicesState.selected = practice()
      bookingsState.bookings = []
      resolveEntry.mockRejectedValueOnce(new ApiResponseError(503, 'down', 'server_error'))
      mount()
      await flush()

      expect(emptyState()?.textContent).toContain('Ошибка загрузки')
      expect(emptyState()?.textContent).not.toContain('Практика не найдена')

      resolveEntry.mockResolvedValue({ kind: 'personal' })
      buttonByText('Повторить')?.click()
      await flush()

      expect(emptyState()).toBeNull()
    })

    it('asks the server keyed by PRACTICE ID -- not by a code the screen would have to encode', async () => {
      practicesState.selected = practice()
      mount()
      await flush()

      expect(resolveEntry).toHaveBeenCalledWith('p1')
    })
  })

  // ===========================================================================
  describe('join flow', () => {
    it('a fresh booking (never joined): calls joinBooking, then haptic + the SDK entry (F4: was openLink)', async () => {
      practicesState.selected = practice()
      bookingsState.bookings = [booking({ id: 'b1', joined_at: null })]
      joinBooking.mockResolvedValue({ id: 'b1' })
      mount()
      // T-35: the button is disabled until the server's resolution arrives --
      // it can no longer be pressed on a screen that has not been told what
      // entry (if any) this person gets.
      await flush()

      enterBtn()?.click()
      await flush()

      expect(joinBooking).toHaveBeenCalledWith('b1')
      expect(toastError).not.toHaveBeenCalled()
      expect(hapticFeedback).toHaveBeenCalledWith('medium')
      expect(joinBooking.mock.invocationCallOrder[0]).toBeLessThan(
        joinZoomSdk.mock.invocationCallOrder[0] ?? 0,
      )
      expect(enterZoomMeeting).toHaveBeenCalledTimes(1)
      expect(openLink).not.toHaveBeenCalled()
    })

    it('shows the loading state on Войти while the join call is pending', async () => {
      practicesState.selected = practice()
      bookingsState.bookings = [booking({ id: 'b1', joined_at: null })]
      joinBooking.mockReturnValue(new Promise(() => {})) // never resolves
      mount()
      // T-35: the button is disabled until the server's resolution arrives --
      // it can no longer be pressed on a screen that has not been told what
      // entry (if any) this person gets.
      await flush()

      enterBtn()?.click()
      await flush()

      expect(enterBtn()?.classList.contains('v-btn--loading')).toBe(true)
      expect(enterBtn()?.disabled).toBe(true)
    })

    it('an ALREADY-joined booking (joined_at already set): skips calling joinBooking and enters Zoom directly', async () => {
      practicesState.selected = practice()
      bookingsState.bookings = [booking({ id: 'b1', joined_at: '2026-07-20T09:00:00Z' })]
      mount()
      // T-35: the button is disabled until the server's resolution arrives --
      // it can no longer be pressed on a screen that has not been told what
      // entry (if any) this person gets.
      await flush()

      enterBtn()?.click()
      await flush()

      expect(joinBooking).not.toHaveBeenCalled()
      expect(enterZoomMeeting).toHaveBeenCalledTimes(1)
    })

    it('the documented 409 "already joined" case (keyed on the machine status, FE-78.2): toast is suppressed, Zoom is still entered', async () => {
      practicesState.selected = practice()
      bookingsState.bookings = [booking({ id: 'b1', joined_at: null })]
      joinBooking.mockRejectedValue(new ApiResponseError(409, 'Already joined', 'already_joined'))
      mount()
      // T-35: the button is disabled until the server's resolution arrives --
      // it can no longer be pressed on a screen that has not been told what
      // entry (if any) this person gets.
      await flush()

      enterBtn()?.click()
      await flush()

      expect(toastError).not.toHaveBeenCalled()
      expect(enterZoomMeeting).toHaveBeenCalledTimes(1)
    })

    it('a REAL join failure (non-409) still toasts; Zoom is still entered -- FE-78.2 scoped the fix to the toast gate only', async () => {
      practicesState.selected = practice()
      bookingsState.bookings = [booking({ id: 'b1', joined_at: null })]
      // An unmapped code: the screen words it with its own fallback (ADR:
      // the screen turns the raw error into text).
      joinBooking.mockRejectedValue(new ApiResponseError(400, 'Practice is full', 'join_failed'))
      mount()
      // T-35: the button is disabled until the server's resolution arrives --
      // it can no longer be pressed on a screen that has not been told what
      // entry (if any) this person gets.
      await flush()

      enterBtn()?.click()
      await flush()

      expect(toastError).toHaveBeenCalledWith('Не удалось войти в практику')
      expect(enterZoomMeeting).toHaveBeenCalledTimes(1)
    })
  })

  // ===========================================================================
  // FE-49 (product decision 2026-11-02): the button HIDES -- the locked
  // "checked-in" variant is gone with the label it showed. The default practice() fixture
  // (2026-07-20) is already in the past, so every positive case here names a
  // far-future start and every hidden-because-started case a far-past one --
  // clock-independent, like every date in this file.
  describe('a booking beyond the first page of the list (FE-472)', () => {
    it('Войти waits for the page that holds the booking, then marks the attendance', async () => {
      practicesState.selected = practice()
      bookingsState.bookings = [booking({ id: 'b_other', practice_id: 'p_other' })]
      bookingPages.hasMore = true
      let answer = (): void => {}
      loadMoreBookings.mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            answer = () => {
              bookingsState.bookings = [
                ...bookingsState.bookings,
                booking({ id: 'b_old', joined_at: null }),
              ]
              bookingPages.hasMore = false
              resolve()
            }
          }),
      )
      joinBooking.mockResolvedValue({ id: 'b_old' })
      mount()
      await flush()

      enterBtn()?.click()
      await flush()
      expect(enterZoomMeeting).not.toHaveBeenCalled()

      answer()

      await vi.waitFor(() => expect(enterZoomMeeting).toHaveBeenCalledTimes(1))
      expect(joinBooking).toHaveBeenCalledWith('b_old')
    })

    it('a page that FAILED says the entry was not marked and still enters', async () => {
      practicesState.selected = practice()
      bookingPages.hasMore = true
      loadMoreBookings.mockImplementation(() => Promise.reject(new TypeError('offline')))
      mount()
      await flush()

      enterBtn()?.click()
      await flush()

      expect(joinBooking).not.toHaveBeenCalled()
      expect(toastError).toHaveBeenCalledWith('Не удалось войти в практику')
      expect(enterZoomMeeting).toHaveBeenCalledTimes(1)
    })

    it('the master zone requests no further pages', async () => {
      routeState.name = 'master-practice-live'
      practicesState.selected = practice()
      resolveEntry.mockResolvedValue({ kind: 'host' })
      bookingPages.hasMore = true
      mount()
      await flush()

      expect(loadMoreBookings).not.toHaveBeenCalled()
    })
  })

  describe('check-in (FE-49: hidden, not locked)', () => {
    it('before the practice and not yet checked in: the button is there and navigates to the check-in route', () => {
      practicesState.selected = practice({ scheduled_at: '2100-01-01T10:00:00Z' })
      bookingsState.bookings = [booking({ has_checkin: false })]
      mount()

      checkinBtn()?.click()

      expect(push).toHaveBeenCalledWith({ name: 'user-checkin', params: { practiceId: 'p1' } })
    })

    it('already checked in: NO button (the "Check-in сделан" lock went with FE-49)', () => {
      practicesState.selected = practice({ scheduled_at: '2100-01-01T10:00:00Z' })
      bookingsState.bookings = [booking({ has_checkin: true })]
      mount()

      expect(checkinBtn()).toBeNull()
    })

    it('the practice has started: NO button, checked in or not', () => {
      practicesState.selected = practice({ scheduled_at: '2020-01-01T10:00:00Z' })
      bookingsState.bookings = [booking({ has_checkin: false })]
      mount()
      expect(checkinBtn()).toBeNull()
      app?.unmount()
      host?.remove()

      bookingsState.bookings = [booking({ has_checkin: true })]
      mount()
      expect(checkinBtn()).toBeNull()
    })
  })

  // ===========================================================================
  // ===========================================================================
  describe('navigation', () => {
    it('the back button navigates to the dashboard (breaks the check-in <-> live loop, not router.back())', () => {
      mount()

      backBtn()?.click()

      expect(push).toHaveBeenCalledWith({ name: 'user-dashboard' })
    })
  })
  // ===========================================================================
  // Standalone F4: entering through the Meeting SDK -- the refusals, the SDK
  // failing, the camera hint, the master zone, leaving while inside.
  describe('F4: Zoom inside the app', () => {
    it('zoom_sdk_not_configured: the screen SAYS so instead of a button that cannot work', async () => {
      practicesState.selected = practice()
      bookingsState.bookings = [booking({ joined_at: '2026-07-20T10:00:00Z' })]
      joinZoomSdk.mockRejectedValue(
        new ApiResponseError(409, 'not configured', 'zoom_sdk_not_configured'),
      )
      mount()
      await flush()

      enterBtn()?.click()
      await flush()
      await flush()

      expect(emptyState()?.textContent).toContain('Zoom внутри приложения не настроен')
      expect(buttonByText('Войти')).toBeUndefined()
      expect(enterZoomMeeting).not.toHaveBeenCalled()
    })

    it('zoom_entry_not_joinable: the state changed under us -- re-resolve and show the new one', async () => {
      practicesState.selected = practice()
      bookingsState.bookings = [booking({ joined_at: '2026-07-20T10:00:00Z' })]
      joinZoomSdk.mockRejectedValue(
        new ApiResponseError(409, 'not joinable', 'zoom_entry_not_joinable'),
      )
      mount()
      await flush()
      resolveEntry.mockResolvedValue({ kind: 'cancelled' })

      enterBtn()?.click()
      await flush()
      await flush()

      expect(resolveEntry).toHaveBeenCalledTimes(2)
      expect(toastInfo).toHaveBeenCalledWith('Состояние практики изменилось')
      expect(emptyState()?.textContent).toContain('Практика отменена')
      expect(enterZoomMeeting).not.toHaveBeenCalled()
    })

    it('Zoom did not answer (502 zoom_unavailable): its phrase, the button is usable again', async () => {
      practicesState.selected = practice()
      bookingsState.bookings = [booking({ joined_at: '2026-07-20T10:00:00Z' })]
      joinZoomSdk.mockRejectedValue(new ApiResponseError(502, 'zoom down', 'zoom_unavailable'))
      mount()
      await flush()

      enterBtn()?.click()
      await flush()
      await flush()

      expect(toastError).toHaveBeenCalledWith('Zoom не ответил. Попробуйте ещё раз через минуту')
      expect(enterBtn()?.disabled).toBe(false)
      expect(enterZoomMeeting).not.toHaveBeenCalled()
    })

    it('the SDK itself fails to load or join: an honest toast, never a silent stall', async () => {
      practicesState.selected = practice()
      bookingsState.bookings = [booking({ joined_at: '2026-07-20T10:00:00Z' })]
      enterZoomMeeting.mockRejectedValue(new Error('Zoom SDK load failed'))
      mount()
      await flush()

      enterBtn()?.click()
      await flush()
      await flush()

      expect(toastError).toHaveBeenCalledWith('Не удалось открыть Zoom. Попробуйте ещё раз')
      expect(enterBtn()?.disabled).toBe(false)
    })

    it('REPEAT: a second press while the first is in flight asks the server once', async () => {
      practicesState.selected = practice()
      bookingsState.bookings = [booking({ joined_at: '2026-07-20T10:00:00Z' })]
      joinZoomSdk.mockReturnValue(new Promise(() => {}))
      mount()
      await flush()

      enterBtn()?.click()
      enterBtn()?.click()
      await flush()

      expect(joinZoomSdk).toHaveBeenCalledTimes(1)
    })

    it('camera hint: shown where the host app blocks the camera and an entry is on screen', async () => {
      platformFlags.cameraBlocked = true
      practicesState.selected = practice()
      resolveEntry.mockResolvedValue({ kind: 'personal' })
      mount()
      await flush()

      expect(text()).toContain(`Чтобы включить камеру, откройте ${SKIN_BRAND} с рабочего стола`)
    })

    it('camera hint: the host too -- the master needs the camera most', async () => {
      platformFlags.cameraBlocked = true
      practicesState.selected = practice()
      resolveEntry.mockResolvedValue({ kind: 'host' })
      mount()
      await flush()

      expect(text()).toContain(`Чтобы включить камеру, откройте ${SKIN_BRAND} с рабочего стола`)
    })

    it('camera hint: NOT shown where the camera works, nor where there is no entry at all', async () => {
      platformFlags.cameraBlocked = false
      resolveEntry.mockResolvedValue({ kind: 'personal' })
      mount()
      await flush()
      expect(text()).not.toContain('Чтобы включить камеру')
      app?.unmount()
      host?.remove()

      platformFlags.cameraBlocked = true
      resolveEntry.mockResolvedValue({ kind: 'cancelled' })
      mount()
      await flush()
      expect(text()).not.toContain('Чтобы включить камеру')
    })

    it('master zone: back goes to the master dashboard, and no student actions are shown', async () => {
      routeState.name = 'master-practice-live'
      practicesState.selected = practice()
      resolveEntry.mockResolvedValue({ kind: 'host' })
      mount()
      await flush()

      expect(checkinBtn()).toBeNull()
      backBtn()?.click()
      expect(push).toHaveBeenCalledWith({ name: 'master-dashboard' })
    })

    it("master zone hides the student actions for ANY answer, not only host (a master booked into another master's practice)", async () => {
      routeState.name = 'master-practice-live'
      practicesState.selected = practice()
      bookingsState.bookings = [booking()]
      resolveEntry.mockResolvedValue({ kind: 'personal' })
      mount()
      await flush()

      expect(buttonByText('Войти')).toBeDefined()
      expect(checkinBtn()).toBeNull()
    })

    // F4 fix (iPhone): the meeting's root keeps the SAME top safe area as our
    // screens (useSafeArea) and follows it while the meeting is on.
    it('a changed top inset follows into the meeting -- and only while there is one', async () => {
      practicesState.selected = practice()
      bookingsState.bookings = [booking({ joined_at: '2026-07-20T10:00:00Z' })]
      mount()
      await flush()

      safeTop.value = '61px' // before entering: nothing to follow
      await flush()
      expect(setZoomInsetTop).not.toHaveBeenCalled()

      enterBtn()?.click()
      await flush()
      await flush()
      safeTop.value = '70px'
      await flush()

      expect(setZoomInsetTop).toHaveBeenCalledWith('70px')
    })

    it('after a failed entry the inset is no longer followed', async () => {
      practicesState.selected = practice()
      bookingsState.bookings = [booking({ joined_at: '2026-07-20T10:00:00Z' })]
      enterZoomMeeting.mockRejectedValue(new Error('Zoom SDK init failed'))
      mount()
      await flush()

      enterBtn()?.click()
      await flush()
      await flush()
      safeTop.value = '70px'
      await flush()

      expect(setZoomInsetTop).not.toHaveBeenCalled()
    })

    it('leaving the screen while INSIDE the meeting leaves the meeting instead (its leaveUrl reloads the app)', async () => {
      mount()
      await flush()
      expect(leaveGuard).not.toBeNull()

      sdkState.loaded = false
      expect(leaveGuard?.()).toBe(true)
      expect(leaveZoomMeeting).not.toHaveBeenCalled()

      sdkState.loaded = true
      expect(leaveGuard?.()).toBe(false)
      expect(leaveZoomMeeting).toHaveBeenCalledTimes(1)
    })
  })
})
