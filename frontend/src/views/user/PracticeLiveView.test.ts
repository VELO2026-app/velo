// =============================================================================
// VELO Frontend -- PracticeLiveView Screen Tests (probekit-screen-test v1.9)
// =============================================================================
//
// 194 lines of script, no test. The practices store and the bookings list (useMyBookings)
// PLUS a platform boundary (@/platform). This is the highest-value untested surface on the user board.
//
// PATTERN: both stores are DEPENDENCIES here, not the thing under test --
// same classification as PracticeDetailView.test.ts, and for the identical
// reason: this screen's OWN derivation (canJoin / the join-409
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
// not as a general loading/error ladder. FE-546: the Check-in button is drawn
// inside the check-in window only; once the booking has its check-in, the sent
// note stands in its place; neither once the practice has started (FE-49,
// product decision 2026-11-02, which also deleted the leave button -- no state
// renders it). The student action never shows for the practice's own master or
// in the master zone.
//
// Both doubles read reactive state (bookingsState, practicesState), so a test
// may change it on a mounted screen, the way a retry does. Most tests set the
// fixture first and mount once.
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
// NOTE: a real failure still enters the call afterwards -- the ticket scoped the fix
// to the toast gate only; if that is wrong too, it is a separate decision.
//
// STANDALONE F4 SUPERSEDES THE LINK. The call runs INSIDE VELO: `openLink` is
// asserted NEVER called. The guest branch inverted (owner decision 12: no
// guest entry from the app -- the not-booked state
// (i18n:user.screens.practiceLive.notBooked) and the way to the practice), and
// the host starts right here. One view, two zones: routeName decides.
//
// BE-422: HOW a service is entered is its connector's screen
// (calls/registry.ts); here it is a double that shows what it was given. What
// each of them does with it -- calls/<connector>/CallScreen.test.ts. The tests of the entry's refusals, the page
// taken over and the safe area went there with the code.
//
// vue-router: mocked, never built. `platform`: mocked via the
// `get platform()` trick (stores/auth.test.ts:52-55) -- required because
// @/stores/auth (pulled in transitively by other screens' precedent) imports
// @/platform eagerly; referencing a spy at the mock factory's top level
// without the getter throws "Cannot access before initialization" the moment
// the mocked module loads, before this file's own consts exist.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createApp, nextTick, reactive, type App } from 'vue'
import { setActivePinia, createPinia, type Pinia } from 'pinia'
import { PiniaColada } from '@pinia/colada'
import { coladaOptions } from '@/composables/queries/setup'
import { APP_SETTINGS_START } from '@/utils/appSettings'
import PracticeLiveView from '@/views/user/PracticeLiveView.vue'
import type { ClosedPractice } from '@/utils/closedPractice'
import type {
  BookingWithPracticeResponse,
  EntryResolveResponse,
  PracticeResponse,
  UserResponse,
} from '@/api/types'
import { ApiResponseError } from '@/api/client'
import { useAuthStore } from '@/stores/auth'
import { useCallOutageStore } from '@/stores/callOutage'
import { SKIN_BRAND } from 'virtual:skin-brand'

// FE-436: the instance's settings never answer unless a test makes them, so
// the start values hold.
const settingsAnswer = vi.hoisted(() => ({
  get: (): Promise<unknown> => new Promise(() => {}),
}))
vi.mock('@/api/settings', () => ({ getAppSettings: () => settingsAnswer.get() }))

const push = vi.fn()
const back = vi.fn()
const routeParams: { practiceId: string } = { practiceId: 'p1' }
const routeState: { name: string } = { name: 'practice-live' }
/** What router.resolve() would give for what follows a call. */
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
}))

const toastError = vi.fn()
const toastInfo = vi.fn()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: toastError, success: vi.fn(), info: toastInfo }),
}))

// T-35: the screen asks the server how THIS user enters. Mocked at the API
// boundary -- the decision under test on this side is what the screen RENDERS
// for each kind, not how the ladder is computed (that lives in the backend's
// resolve_entry and is proved by its own doubles).
const resolveEntry = vi.fn()
const moveMeeting = vi.fn()
vi.mock('@/api/practices', () => ({
  moveMeeting: (id: string, generation: number) => moveMeeting(id, generation),
  resolveEntry: (...args: Parameters<typeof resolveEntry>) => resolveEntry(...args),
}))

/** Whether the call screen's own chunk fails to load. */
const callChunk = { lost: false }
/** The connectors whose screen was asked for, in order. */
const loaded: string[] = []
/** The call screen on the page: what it was given, and its exits. */
const callProps: {
  current:
    | (Record<string, unknown> & {
        prepare: () => Promise<void>
        onClose: (attended: boolean) => void
        onMoved: (entry: EntryResolveResponse | null) => void
      })
    | null
} = { current: null }
vi.mock('@/calls/registry', async () => {
  const { h } = await import('vue')
  const stub = (_: unknown, { attrs }: { attrs: Record<string, unknown> }) => {
    const camel = Object.fromEntries(
      Object.entries(attrs).map(([k, v]) => [k.replace(/-(.)/g, (_m, c) => c.toUpperCase()), v]),
    )
    callProps.current = camel as unknown as typeof callProps.current
    return h('div', { 'data-testid': 'call' })
  }
  const screen = Object.assign(stub, { inheritAttrs: false })
  return {
    knowsConnector: (connector: string) => connector !== 'unheard-of',
    loadCallScreen: (connector: string) => {
      if (callChunk.lost) return Promise.reject(new Error('Failed to fetch the module'))
      loaded.push(connector)
      return Promise.resolve(screen)
    },
  }
})
const call = (): HTMLElement | null => document.querySelector('[data-testid="call"]')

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

// -- practices store (dependency) --
const practicesState = reactive<{
  selected: PracticeResponse | null
  selectedError: string | null
  selectedGone: boolean
  selectedClosed: ClosedPractice | null
}>({
  selected: null,
  selectedError: null,
  selectedGone: false,
  selectedClosed: null,
})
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
const bookingPages = reactive({ hasMore: false, pending: false })
const loadMoreBookings = vi.fn()
const refetchBookings = vi.fn()
const joinBooking = vi.fn()
vi.mock('@/composables/queries/bookings', async () => {
  const { computed } = await import('vue')
  return {
    useMyBookings: () => {
      useMyBookings()
      return {
        bookings: computed(() => bookingsState.bookings),
        settled: computed(() => !bookingPages.pending),
        hasMore: computed(() => bookingPages.hasMore),
        loadMore: loadMoreBookings,
        refetch: refetchBookings,
      }
    },
    useJoinBooking: () => ({ mutateAsync: joinBooking }),
  }
})

/** The server's answers that lead into the first meeting of the practice. */
const PERSONAL = {
  kind: 'personal',
  connector: 'one',
  meeting_generation: 1,
  meeting_can_move: true,
}
const HOST = { ...PERSONAL, kind: 'host' }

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
    entry_state: 'ready',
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

/** A booking whose practice starts `ms` from now. */
function bookingStartingIn(
  ms: number,
  overrides: Partial<BookingWithPracticeResponse> = {},
): BookingWithPracticeResponse {
  const b = booking(overrides)
  const scheduled_at = new Date(Date.now() + ms).toISOString()
  return { ...b, practice: { ...b.practice, scheduled_at } }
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
  app.use(pinia).use(PiniaColada, coladaOptions)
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
/** Press the way in and wait for the call screen. */
async function openCall(label = 'Войти'): Promise<void> {
  buttonByText(label)?.click()
  await vi.waitFor(() => expect(call()).not.toBeNull())
}
/** A button by its visible text -- the guest state's own button is primary
 * too, so «the entry button» is found by what it says. */
function buttonByText(label: string): HTMLButtonElement | undefined {
  return Array.from(host?.querySelectorAll<HTMLButtonElement>('button') ?? []).find(
    (b) => b.textContent?.trim() === label,
  )
}

beforeEach(() => {
  settingsAnswer.get = () => new Promise(() => {})
  pinia = createPinia()
  setActivePinia(pinia)

  practicesState.selected = null
  practicesState.selectedError = null
  practicesState.selectedGone = false
  practicesState.selectedClosed = null
  bookingsState.bookings = []
  bookingPages.hasMore = false
  bookingPages.pending = false
  loadMoreBookings.mockReset()
  refetchBookings.mockReset()
  fetchPractice.mockReset()
  useMyBookings.mockReset()
  joinBooking.mockReset()
  openLink.mockReset()
  // Default: a booked user with a personal entry -- the ordinary case.
  resolveEntry.mockReset()
  resolveEntry.mockResolvedValue(PERSONAL)
  moveMeeting.mockReset()
  callChunk.lost = false
  callProps.current = null
  loaded.length = 0
  platformFlags.cameraBlocked = false
  routeState.name = 'practice-live'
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
  // What used to live here was the client-side ladder of links and the guard
  // that policed them. The remaining decision -- personal / guest / host /
  // pending / failed / cancelled -- is made by the server
  // (GET /practices/{id}/entry), and no link is opened at all.
  //
  // What IS asserted here is that each kind renders honestly and that the
  // button cannot open something that does not exist.
  describe('T-35: rendering the server resolution', () => {
    it('personal: «Войти» opens the call screen of the connector, with what follows it -- no link is opened', async () => {
      practicesState.selected = practice()
      bookingsState.bookings = [booking({ joined_at: '2026-07-20T10:00:00Z' })]
      mount()
      await flush()

      expect(enterBtn()?.disabled).toBe(false)
      await openCall()
      expect(loaded).toEqual(['one'])
      expect(callProps.current).toMatchObject({
        practiceId: 'p1',
        isHost: false,
        generation: 1,
        canMove: true,
        after: '/user/feedback/p1',
      })
      expect(openLink).not.toHaveBeenCalled()
    })

    it('a connector this build has no screen for: «update the app», no button that cannot work', async () => {
      practicesState.selected = practice()
      bookingsState.bookings = [booking()]
      resolveEntry.mockResolvedValue({ ...PERSONAL, connector: 'unheard-of' })
      mount()
      await flush()

      expect(emptyState()?.textContent).toContain('user.screens.practiceLive.unknownCall.title')
      expect(buttonByText('Войти')).toBeUndefined()
      expect(loaded).toEqual([])
    })

    it('none: the practice has no call, said plainly', async () => {
      practicesState.selected = practice()
      bookingsState.bookings = [booking()]
      resolveEntry.mockResolvedValue({ kind: 'none' })
      mount()
      await flush()

      expect(emptyState()?.textContent).toContain('Онлайн-подключение недоступно')
      expect(buttonByText('Войти')).toBeUndefined()
    })

    it('no_place: told to its own master in his words', async () => {
      practicesState.selected = practice()
      resolveEntry.mockResolvedValue({ kind: 'no_place' })
      mount()
      await flush()

      expect(text()).toContain('masterScreens.masterDashboard.meetingNoPlace')
      expect(text()).not.toContain('Не удалось создать встречу')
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
      expect(loaded).toEqual([])
      expect(openLink).not.toHaveBeenCalled()
    })

    it.each(['guest', 'pending', 'failed', 'none'] as const)(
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
        // Inside the check-in window: only the cancellation keeps Check-in away.
        const own = bookingStartingIn(3_600_000)
        bookingsState.bookings = [own]
        if (refused) refuseCard()
        else
          practicesState.selected = practice({
            status: 'cancelled',
            scheduled_at: own.practice.scheduled_at,
          })
        resolveEntry.mockResolvedValue({ kind: 'cancelled' })
        mount()
        await flush()

        expect(text()).toContain('Практика отменена')
        expect(host?.querySelector('.live__info') === null).toBe(refused)
        expect(host?.querySelectorAll('.live__actions button')).toHaveLength(0)
      },
    )

    it.each(['guest', 'pending', 'failed', 'none'] as const)(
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
      resolveEntry.mockResolvedValue(PERSONAL)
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
      expect(loaded).toEqual([])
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
      resolveEntry.mockResolvedValue(HOST)
      mount()
      await flush()

      expect(checkinBtn()).toBeNull()
      await openCall('Начать')
      expect(callProps.current).toMatchObject({ isHost: true, after: '/master/dashboard' })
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

      expect(emptyState()?.textContent).toContain('Вход недоступен')
      expect(emptyState()?.textContent).toContain('поддержку')
      expect(enterBtn()).toBeNull()
    })

    describe('the call screen', () => {
      it('the booking is marked only on the way in', async () => {
        practicesState.selected = practice()
        bookingsState.bookings = [booking()]
        mount()
        await flush()
        await openCall()
        expect(joinBooking).not.toHaveBeenCalled()
        await callProps.current?.prepare()
        expect(joinBooking).toHaveBeenCalledTimes(1)
      })

      it('did not load: said so, and the button works again', async () => {
        practicesState.selected = practice()
        bookingsState.bookings = [booking()]
        mount()
        await flush()
        callChunk.lost = true
        buttonByText('Войти')?.click()
        await vi.waitFor(() =>
          expect(toastError).toHaveBeenCalledWith(
            'Не удалось войти на встречу. Попробуйте ещё раз',
          ),
        )
        await flush()
        expect(call()).toBeNull()
        expect(buttonByText('Войти')?.disabled).toBe(false)
        callChunk.lost = false
        await openCall()
      })

      it('the host has no booking to mark', async () => {
        practicesState.selected = practice()
        bookingsState.bookings = []
        resolveEntry.mockResolvedValue(HOST)
        mount()
        await flush()
        await openCall('Начать')
        await callProps.current?.prepare()
        expect(joinBooking).not.toHaveBeenCalled()
      })

      it.each([
        [PERSONAL, 'Войти', { name: 'user-feedback', params: { practiceId: 'p1' } }],
        [HOST, 'Начать', { name: 'master-dashboard' }],
      ])('after the call %o goes on', async (entry, label, target) => {
        practicesState.selected = practice()
        bookingsState.bookings = [booking()]
        resolveEntry.mockResolvedValue(entry)
        mount()
        await flush()
        await openCall(label)
        callProps.current?.onClose(true)
        expect(push).toHaveBeenCalledWith(target)
      })

      it('closed before the call: back here, with the entry asked anew', async () => {
        practicesState.selected = practice()
        bookingsState.bookings = [booking()]
        mount()
        await flush()
        await openCall()
        resolveEntry.mockResolvedValue({ kind: 'cancelled' })
        callProps.current?.onClose(false)
        await flush()
        expect(call()).toBeNull()
        expect(push).not.toHaveBeenCalled()
        expect(resolveEntry).toHaveBeenCalledTimes(2)
        expect(emptyState()?.textContent).toContain('Практика отменена')
      })

      it('REPEAT: while it is open the button is held, a second press opens nothing', async () => {
        practicesState.selected = practice()
        bookingsState.bookings = [booking()]
        mount()
        await flush()
        await openCall()
        expect(enterBtn()?.classList.contains('v-btn--loading')).toBe(true)
        expect(enterBtn()?.disabled).toBe(true)
        enterBtn()?.click()
        await flush()
        expect(loaded).toEqual(['one'])
      })
    })

    // FE-505, BE-422: the practice goes on at the next service. When the call
    // screen lets do it is its own tests' business.
    describe('moved to the next service', () => {
      const MOVED = 'user.screens.practiceMove.moved.title'
      const ACTION = 'user.screens.practiceMove.action'
      const moved = (kind: string) => ({
        kind,
        connector: kind === 'personal' || kind === 'host' ? 'two' : null,
        meeting_fallback: true,
        meeting_generation: 2,
        meeting_can_move: false,
      })

      beforeEach(() => {
        practicesState.selected = practice()
        bookingsState.bookings = [booking()]
        useAuthStore().user = { id: 'master_1' } as UserResponse
      })

      it('by the host from the call: straight into the new one with the way in the move gave', async () => {
        resolveEntry.mockResolvedValue(HOST)
        mount()
        await flush()
        await openCall('Начать')
        callProps.current?.onMoved(moved('host') as EntryResolveResponse)
        await vi.waitFor(() => expect(callProps.current).toMatchObject({ generation: 2 }))

        expect(resolveEntry).toHaveBeenCalledOnce()
        expect(loaded).toEqual(['one', 'two'])
      })

      it('the person booked follows from the call: asked anew, then into the new one', async () => {
        resolveEntry.mockResolvedValueOnce(PERSONAL)
        resolveEntry.mockResolvedValue(moved('personal'))
        mount()
        await flush()
        await openCall()
        callProps.current?.onMoved(null)
        await vi.waitFor(() => expect(loaded).toEqual(['one', 'two']))
      })

      describe('while the way in is asked anew', () => {
        let answer!: (entry: unknown) => void
        beforeEach(async () => {
          resolveEntry.mockResolvedValueOnce(PERSONAL)
          resolveEntry.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
          mount()
          await flush()
          await openCall()
          callProps.current?.onMoved(null)
          await flush()
        })

        it('the button is held: the call that was left does not open again', async () => {
          expect(call()).toBeNull()
          expect(enterBtn()?.disabled).toBe(true)
          enterBtn()?.click()
          await flush()
          expect(loaded).toEqual(['one'])

          answer(moved('personal'))
          await vi.waitFor(() => expect(call()).not.toBeNull())
          expect(loaded).toEqual(['one', 'two'])
        })

        it('the person left the screen: nothing is entered, the booking not marked', async () => {
          app?.unmount()
          app = null
          answer(moved('personal'))
          await flush()
          expect(joinBooking).not.toHaveBeenCalled()
          expect(loaded).toEqual(['one'])
        })
      })

      it('the same meeting still, or no answer: stays here, enters nothing', async () => {
        mount()
        await flush()
        await openCall()
        callProps.current?.onMoved(null)
        await flush()
        await flush()
        expect(call()).toBeNull()
        await openCall()
        resolveEntry.mockRejectedValue(new Error('offline'))
        callProps.current?.onMoved(null)
        await flush()
        await flush()

        expect(call()).toBeNull()
        expect(loaded).toEqual(['one', 'one'])
      })

      it('opened later: says it moved, and the same button leads there', async () => {
        resolveEntry.mockResolvedValue(moved('personal'))
        mount()
        await flush()
        expect(text()).toContain(MOVED)
        await openCall()
        expect(loaded).toEqual(['two'])
      })

      it.each([
        ['a practice where it began', PERSONAL],
        ['somebody not booked', moved('guest')],
        ['a cancelled one', moved('cancelled')],
      ])('%s: no word of it', async (_label, entry) => {
        resolveEntry.mockResolvedValue(entry)
        mount()
        await flush()
        expect(text()).not.toContain(MOVED)
      })

      it('while the new service registers the person: asked every five seconds until the way in is there', async () => {
        vi.useFakeTimers()
        resolveEntry.mockResolvedValueOnce(moved('pending'))
        resolveEntry.mockRejectedValueOnce(new Error('offline'))
        resolveEntry.mockResolvedValue(moved('personal'))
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
        resolveEntry.mockResolvedValue(moved('pending'))
        mount()
        await flush()
        app?.unmount()
        app = null
        await vi.advanceTimersByTimeAsync(60_000)
        expect(resolveEntry).toHaveBeenCalledTimes(1)
      })

      it('left in the middle of the question: a failed answer starts no new one', async () => {
        vi.useFakeTimers()
        resolveEntry.mockResolvedValueOnce(moved('pending'))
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

      it('pending where it began is not asked about over and over', async () => {
        vi.useFakeTimers()
        resolveEntry.mockResolvedValue({ kind: 'pending', meeting_generation: 1 })
        mount()
        await flush()
        await vi.advanceTimersByTimeAsync(60_000)
        expect(resolveEntry).toHaveBeenCalledTimes(1)
      })

      it('the call did not open: the master moves it here, the start is then in the new one', async () => {
        resolveEntry.mockResolvedValue(HOST)
        moveMeeting.mockResolvedValue(moved('host'))
        mount()
        await flush()
        expect(buttonByText(ACTION)).toBeUndefined()

        useCallOutageStore().remember('p1')
        await flush()
        buttonByText(ACTION)?.click()
        await flush()
        document
          .querySelector<HTMLElement>('[data-testid="move-meeting"] button:last-of-type')
          ?.click()
        await flush()
        await flush()

        expect(moveMeeting).toHaveBeenCalledExactlyOnceWith('p1', 1)
        expect(buttonByText(ACTION)).toBeUndefined()
        expect(loaded).toEqual([])
        await openCall('Начать')
        expect(loaded).toEqual(['two'])
      })

      it.each([
        ['its service is not connected any more', 'unavailable', 'master_1', true, true],
        ['the same with nowhere to go', 'unavailable', 'master_1', false, false],
        ['the same for a person booked', 'unavailable', 'user_1', true, false],
        ['the meeting was never made -- it is asked for again', 'failed', 'master_1', true, false],
      ])(
        '%s: %s for %s, a service further: %s -> offered: %s',
        async (_l, kind, userId, can, offered) => {
          useAuthStore().user = { id: userId } as UserResponse
          resolveEntry.mockResolvedValue({ kind, meeting_generation: 1, meeting_can_move: can })
          mount()
          await flush()
          expect(buttonByText(ACTION) !== undefined).toBe(offered)
        },
      )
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

      resolveEntry.mockResolvedValue(PERSONAL)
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
    it('a fresh booking (never joined): the way in marks it', async () => {
      practicesState.selected = practice()
      bookingsState.bookings = [booking({ id: 'b1', joined_at: null })]
      joinBooking.mockResolvedValue({ id: 'b1' })
      mount()
      // T-35: the button is disabled until the server's resolution arrives --
      // it can no longer be pressed on a screen that has not been told what
      // entry (if any) this person gets.
      expect(enterBtn()?.disabled ?? true).toBe(true)
      await flush()

      await openCall()
      await callProps.current?.prepare()

      expect(joinBooking).toHaveBeenCalledWith('b1')
      expect(toastError).not.toHaveBeenCalled()
      expect(openLink).not.toHaveBeenCalled()
    })

    it('an ALREADY-joined booking (joined_at already set): nothing is marked twice', async () => {
      practicesState.selected = practice()
      bookingsState.bookings = [booking({ id: 'b1', joined_at: '2026-07-20T09:00:00Z' })]
      mount()
      await flush()

      await openCall()
      await callProps.current?.prepare()

      expect(joinBooking).not.toHaveBeenCalled()
    })

    it('the documented 409 "already joined" case (keyed on the machine status, FE-78.2): toast is suppressed, the way in goes on', async () => {
      practicesState.selected = practice()
      bookingsState.bookings = [booking({ id: 'b1', joined_at: null })]
      joinBooking.mockRejectedValue(new ApiResponseError(409, 'Already joined', 'already_joined'))
      mount()
      await flush()

      await openCall()
      await callProps.current?.prepare()

      expect(toastError).not.toHaveBeenCalled()
    })

    it('a REAL join failure (non-409) still toasts; the way in goes on -- FE-78.2 scoped the fix to the toast gate only', async () => {
      practicesState.selected = practice()
      bookingsState.bookings = [booking({ id: 'b1', joined_at: null })]
      // An unmapped code: the screen words it with its own fallback (ADR:
      // the screen turns the raw error into text).
      joinBooking.mockRejectedValue(new ApiResponseError(400, 'Practice is full', 'join_failed'))
      mount()
      await flush()

      await openCall()
      await callProps.current?.prepare()

      expect(toastError).toHaveBeenCalledWith('Не удалось войти в практику')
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

      await openCall()
      const ready = callProps.current?.prepare()
      await flush()
      expect(joinBooking).not.toHaveBeenCalled()

      answer()
      await ready
      expect(joinBooking).toHaveBeenCalledWith('b_old')
    })

    it('a page that FAILED says the entry was not marked and still enters', async () => {
      practicesState.selected = practice()
      bookingPages.hasMore = true
      loadMoreBookings.mockImplementation(() => Promise.reject(new TypeError('offline')))
      mount()
      await flush()

      await openCall()
      await callProps.current?.prepare()

      expect(joinBooking).not.toHaveBeenCalled()
      expect(toastError).toHaveBeenCalledWith('Не удалось войти в практику')
    })

    // FE-546: with no card the booking alone says when the practice starts, so
    // it is looked for under every answer a booked person gets.
    it.each([
      { card: 'failed', kind: 'personal' },
      { card: 'failed', kind: 'pending' },
      { card: 'failed', kind: 'failed' },
      { card: 'failed', kind: 'unavailable' },
      { card: 'failed', kind: 'none' },
      { card: 'refused', kind: 'unavailable' },
    ])(
      'the card $card, $kind: the further page brings the start and Check-in',
      async ({ card, kind }) => {
        if (card === 'refused') refuseCard()
        else practicesState.selectedError = 'boom'
        bookingsState.bookings = [booking({ id: 'b_other', practice_id: 'p_other' })]
        bookingPages.hasMore = true
        loadMoreBookings.mockImplementation(() => {
          bookingsState.bookings = [...bookingsState.bookings, bookingStartingIn(3_600_000)]
          return Promise.resolve()
        })
        resolveEntry.mockResolvedValue({ ...PERSONAL, kind })
        mount()
        await flush()

        expect(buttonByText('Check-in')).toBeDefined()
      },
    )

    it.each([
      { when: 'the card failed, a guest', card: 'failed', kind: 'guest' },
      { when: 'the card failed, cancelled', card: 'failed', kind: 'cancelled' },
      { when: 'the card refused, a stranger', card: 'refused', kind: 'pending' },
      { when: 'the card loaded, not booked', card: 'loaded', kind: 'pending' },
      { when: 'the card not answered yet', card: 'none', kind: 'unavailable' },
    ])('$when: no further page is read for a start', async ({ card, kind }) => {
      if (card === 'failed') practicesState.selectedError = 'boom'
      if (card === 'refused') refuseCard()
      if (card === 'loaded') practicesState.selected = practice()
      bookingPages.hasMore = true
      resolveEntry.mockResolvedValue({ kind })
      mount()
      await flush()

      expect(loadMoreBookings).not.toHaveBeenCalled()
    })

    it.each([
      { zone: 'master-practice-live', reads: 0 },
      { zone: 'practice-live', reads: 1 },
    ])('a card saying «booked» reads on for the student only: $zone', async ({ zone, reads }) => {
      routeState.name = zone
      practicesState.selected = practice({ is_booked: true })
      resolveEntry.mockResolvedValue({ kind: 'pending' })
      bookingPages.hasMore = true
      loadMoreBookings.mockImplementation(() => {
        bookingPages.hasMore = false
        return Promise.resolve()
      })
      mount()
      await flush()

      expect(loadMoreBookings).toHaveBeenCalledTimes(reads)
    })
  })

  describe('check-in (FE-49: hidden, not locked; FE-546: inside the window only)', () => {
    const NOW = new Date('2026-07-20T12:00:00Z')
    const HOUR = 3_600_000
    const SENT = 'user.screens.checkin.sentNote'
    /** The practice starts `ms` from now. */
    function startsIn(ms: number): void {
      practicesState.selected = practice({
        status: 'scheduled',
        scheduled_at: new Date(NOW.getTime() + ms).toISOString(),
      })
    }

    beforeEach(() => {
      vi.useFakeTimers()
      vi.setSystemTime(NOW)
    })

    it('more than 24 hours ahead: neither the button nor the note', async () => {
      startsIn(24 * HOUR + 60_000)
      bookingsState.bookings = [booking({ has_checkin: false })]
      mount()
      await flush()

      expect(buttonByText('Войти')).toBeDefined()
      expect(buttonByText('Check-in')).toBeUndefined()
      expect(text()).not.toContain(SENT)
    })

    it('24 hours ahead: the button is there, enabled, and navigates to the check-in route', async () => {
      startsIn(24 * HOUR)
      bookingsState.bookings = [booking({ has_checkin: false })]
      mount()
      await flush()

      expect(buttonByText('Check-in')?.disabled).toBe(false)
      buttonByText('Check-in')?.click()

      expect(push).toHaveBeenCalledWith({ name: 'user-checkin', params: { practiceId: 'p1' } })
    })

    it('already checked in: the sent note stands in the button place', async () => {
      startsIn(HOUR)
      bookingsState.bookings = [booking({ has_checkin: true })]
      mount()
      await flush()

      expect(buttonByText('Check-in')).toBeUndefined()
      expect(text()).toContain(SENT)
    })

    it('the button appears on the open screen once the window opens', async () => {
      startsIn(24 * HOUR + 30_000)
      bookingsState.bookings = [booking({ has_checkin: false })]
      mount()
      await flush()
      expect(buttonByText('Check-in')).toBeUndefined()

      await vi.advanceTimersByTimeAsync(60_000)

      expect(buttonByText('Check-in')).toBeDefined()
    })

    it('judges by the window the instance sets', async () => {
      settingsAnswer.get = () => Promise.resolve({ ...APP_SETTINGS_START, checkin_window_hours: 2 })
      startsIn(5 * HOUR)
      bookingsState.bookings = [booking({ has_checkin: false })]
      mount()

      await vi.waitFor(() => expect(buttonByText('Check-in')).toBeUndefined())
    })

    it.each([
      { zone: 'master-practice-live', answer: PERSONAL },
      { zone: 'practice-live', answer: HOST },
    ])(
      'the check-in place is a student one: empty in $zone for a $answer.kind entry',
      async ({ zone, answer }) => {
        routeState.name = zone
        startsIn(HOUR)
        bookingsState.bookings = [booking({ has_checkin: true })]
        resolveEntry.mockResolvedValue(answer)
        mount()
        await flush()

        expect(buttonByText('Check-in')).toBeUndefined()
        expect(text()).not.toContain(SENT)
      },
    )

    // The card did not load (5xx, network): the booking's copy of the start.
    it.each([
      { when: 'inside the window', ms: HOUR, done: false, button: true, note: false },
      { when: 'inside the window, sent', ms: HOUR, done: true, button: false, note: true },
      { when: 'before the window', ms: 25 * HOUR, done: false, button: false, note: false },
      { when: 'started', ms: -60_000, done: true, button: false, note: false },
    ])(
      'the card failed, $when: judged by the start the booking has',
      async ({ ms, done, button, note }) => {
        practicesState.selectedError = 'boom'
        bookingsState.bookings = [bookingStartingIn(ms, { has_checkin: done })]
        mount()
        await flush()

        expect(buttonByText('Войти')).toBeDefined()
        expect(!!buttonByText('Check-in')).toBe(button)
        expect(text().includes(SENT)).toBe(note)
      },
    )

    it('the practice has started: neither, checked in or not', async () => {
      startsIn(-60_000)
      bookingsState.bookings = [booking({ has_checkin: false })]
      mount()
      await flush()
      expect(buttonByText('Check-in')).toBeUndefined()
      app?.unmount()
      host?.remove()

      bookingsState.bookings = [booking({ has_checkin: true })]
      mount()
      await flush()
      expect(buttonByText('Check-in')).toBeUndefined()
      expect(text()).not.toContain(SENT)
    })
  })

  // Neither the card nor a booking gave the start: the Check-in place offers to
  // read them again, and never the button itself.
  describe('the start is unknown (FE-546)', () => {
    const own = (): BookingWithPracticeResponse => bookingStartingIn(3_600_000)
    const ownCard = (): PracticeResponse =>
      practice({ scheduled_at: new Date(Date.now() + 3_600_000).toISOString() })
    /** The card as the store keeps it: a new read clears the error, then fails. */
    function cardKeepsFailing(): void {
      practicesState.selectedError = 'boom'
      fetchPractice.mockImplementation(async () => {
        practicesState.selectedError = null
        await Promise.resolve()
        practicesState.selectedError = 'boom'
      })
    }
    const reread = (): HTMLButtonElement | null =>
      host?.querySelector<HTMLButtonElement>('[data-testid="live-reread"]') ?? null

    it.each([
      { entryFails: true, back: 'the card' },
      { entryFails: true, back: 'the bookings' },
      { entryFails: false, back: 'the card' },
      { entryFails: false, back: 'the bookings' },
    ])(
      'the entry failed too: $entryFails; a retry brings $back and Check-in',
      async ({ entryFails, back }) => {
        cardKeepsFailing()
        if (entryFails) {
          resolveEntry.mockRejectedValueOnce(new ApiResponseError(503, 'down', 'server_error'))
        }
        mount()
        await flush()
        expect(buttonByText('Check-in')).toBeUndefined()
        expect(reread() === null).toBe(entryFails)

        if (back === 'the card') {
          fetchPractice.mockImplementation(async () => {
            practicesState.selectedError = null
            practicesState.selected = ownCard()
          })
        } else {
          refetchBookings.mockImplementation(async () => {
            bookingsState.bookings = [own()]
          })
        }
        buttonByText('Повторить')?.click()
        await flush()

        expect(buttonByText('Check-in')).toBeDefined()
        expect(reread()).toBeNull()
      },
    )

    it('a next page that failed is read again by the retry, the entry changed or not', async () => {
      vi.useFakeTimers()
      cardKeepsFailing()
      bookingsState.bookings = [booking({ id: 'b_other', practice_id: 'p_other' })]
      bookingPages.hasMore = true
      loadMoreBookings.mockRejectedValueOnce(new TypeError('offline'))
      loadMoreBookings.mockImplementation(() => {
        bookingsState.bookings = [...bookingsState.bookings, own()]
        return Promise.resolve()
      })
      resolveEntry.mockResolvedValueOnce({ kind: 'pending', meeting_fallback: true })
      resolveEntry.mockResolvedValue(PERSONAL)
      mount()
      await flush()
      // The registration poll brings 'personal'; the stopped search stays so.
      await vi.advanceTimersByTimeAsync(5_000)
      expect(buttonByText('Check-in')).toBeUndefined()
      expect(loadMoreBookings).toHaveBeenCalledTimes(1)

      reread()?.click()
      await vi.advanceTimersByTimeAsync(0)

      expect(loadMoreBookings).toHaveBeenCalledTimes(2)
      expect(buttonByText('Check-in')).toBeDefined()
    })

    it('the retry is held while it reads', async () => {
      cardKeepsFailing()
      mount()
      await flush()
      // The store clears the card's error as a new read starts.
      fetchPractice.mockImplementation(() => {
        practicesState.selectedError = null
        return new Promise(() => {})
      })

      reread()?.click()
      await flush()

      expect(reread()?.disabled).toBe(true)
      expect(reread()?.classList.contains('v-btn--loading')).toBe(true)
    })

    it('a retry that fails again is free, and the next press brings Check-in', async () => {
      cardKeepsFailing()
      mount()
      await flush()

      reread()?.click()
      await flush()

      await vi.waitFor(() => expect(reread()?.disabled).toBe(false))
      expect(reread()?.classList.contains('v-btn--loading')).toBe(false)
      expect(fetchPractice).toHaveBeenCalledTimes(2)

      fetchPractice.mockImplementation(async () => {
        practicesState.selectedError = null
        practicesState.selected = ownCard()
      })
      reread()?.click()
      await flush()

      expect(buttonByText('Check-in')).toBeDefined()
    })

    it.each([
      { when: 'the card has not answered', card: null, kind: 'personal', list: 'read' },
      { when: 'the list has not answered', card: 'boom', kind: 'personal', list: 'pending' },
      { when: 'a further page is on its way', card: 'boom', kind: 'personal', list: 'paging' },
      { when: 'the viewer is a guest', card: 'boom', kind: 'guest', list: 'read' },
    ])('$when: no retry in the Check-in place', async ({ card, kind, list }) => {
      practicesState.selectedError = card
      bookingPages.pending = list === 'pending'
      bookingPages.hasMore = list === 'paging'
      loadMoreBookings.mockReturnValue(new Promise(() => {}))
      resolveEntry.mockResolvedValue({ ...PERSONAL, kind })
      mount()
      await flush()

      expect(reread()).toBeNull()
      expect(buttonByText('Check-in')).toBeUndefined()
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
  // Standalone F4: the call runs inside VELO -- the camera hint, the master zone.
  describe('F4: the call inside the app', () => {
    it('camera hint: shown where the host app blocks the camera and an entry is on screen', async () => {
      platformFlags.cameraBlocked = true
      practicesState.selected = practice()
      resolveEntry.mockResolvedValue(PERSONAL)
      mount()
      await flush()

      expect(text()).toContain(`Чтобы включить камеру, откройте ${SKIN_BRAND} с рабочего стола`)
    })

    it('camera hint: the host too -- the master needs the camera most', async () => {
      platformFlags.cameraBlocked = true
      practicesState.selected = practice()
      resolveEntry.mockResolvedValue(HOST)
      mount()
      await flush()

      expect(text()).toContain(`Чтобы включить камеру, откройте ${SKIN_BRAND} с рабочего стола`)
    })

    it('camera hint: NOT shown where the camera works, nor where there is no entry at all', async () => {
      platformFlags.cameraBlocked = false
      resolveEntry.mockResolvedValue(PERSONAL)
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
      resolveEntry.mockResolvedValue(HOST)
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
      resolveEntry.mockResolvedValue(PERSONAL)
      mount()
      await flush()

      expect(buttonByText('Войти')).toBeDefined()
      expect(checkinBtn()).toBeNull()
    })
  })
})
