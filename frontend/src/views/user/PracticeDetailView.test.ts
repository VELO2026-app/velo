// =============================================================================
// VELO Frontend -- PracticeDetailView Screen Tests (T8, PROMPT №432)
// =============================================================================
//
// The buy button. This is where a user spends their balance on a practice, and
// it carries the most branching logic of any screen in the app (21 computeds).
// The money-critical properties: the PRICE shown is the practice's own, a free
// practice is never sold as paid, a full practice cannot be bought, and a
// started/owned/finished practice offers no CTA at all -- the backend rejects
// each of those, so a dangling button is a user who is told "no" after
// committing.
//
// PATTERN A (store-backed) -- but BOTH stores are DEPENDENCIES here, not the
// thing under test, so both are mocked wholesale behind getters over mutable
// objects (the guards.test.ts trick, velo-idiom §5). What IS under test is this
// screen's own derivation: booked / canCancel / practiceStarted / the windows /
// the CTA ladder. Driving that through real stores would mean faking two API
// surfaces to reach state the screen computes anyway -- more setup, same
// assertions, and a slower test that proves less about THIS file.
//
// TIME IS PINNED (vi.setSystemTime). The screen keeps a reactive `now` seeded
// from Date.now() and re-read every 60s (PracticeDetailView.vue:~76, ~340), and
// practiceStarted / the check-in + feedback windows / canCancel all compare
// against it. Fixtures are literals relative to the frozen instant.
// useViewerTimezone is mocked to a FIXED zone -- it reads the auth profile, and
// an unpinned zone would drift formatDate.
//
// setInterval: the screen starts a 60s clock and clears it onUnmounted. Fake
// timers are NOT used to drive it -- the tests set `now` state through fixtures
// instead. The interval is harmless under vi.setSystemTime and the unmount in
// afterEach clears it.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { APP_SETTINGS_START } from '@/utils/appSettings'
import { describe, it, expect, vi, beforeEach, afterEach, onTestFinished } from 'vitest'
import { createApp, nextTick, shallowReactive, type App } from 'vue'
import { setActivePinia, createPinia, type Pinia } from 'pinia'
import * as chatsApi from '@/api/chats'
import * as oneOnOneApi from '@/api/oneOnOne'
import { PiniaColada } from '@pinia/colada'
import { coladaOptions } from '@/composables/queries/setup'
import PracticeDetailView from '@/views/user/PracticeDetailView.vue'
import type { ClosedPractice } from '@/utils/closedPractice'
import type {
  BookingWithPracticeResponse,
  OneOnOneRequestResponse,
  SchoolMineItem,
  PracticeResponse,
} from '@/api/types'
import { ApiResponseError } from '@/api/client'
import { applyInstanceConfig } from '@/platform/instance'
import { readBookingTopup, saveBookingTopup, type BookingTopup } from '@/composables/bookingTopup'

const push = vi.fn()
const back = vi.fn()
const replace = vi.fn()
const current = { value: { meta: {} as { alone?: boolean } } }
const routeParams: { id: string } = { id: 'p1' }
// FE-436: the instance's settings never answer unless a test makes them, so
// the start values hold.
const settingsAnswer = vi.hoisted(() => ({
  get: (): Promise<unknown> => new Promise(() => {}),
}))
vi.mock('@/api/settings', () => ({ getAppSettings: () => settingsAnswer.get() }))
vi.mock('vue-router', () => ({
  useRouter: () => ({ push, back, replace, currentRoute: current }),
  useRoute: () => ({ params: routeParams }),
}))

const toastError = vi.fn()
const toastSuccess = vi.fn()
const toastInfo = vi.fn()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: toastError, success: toastSuccess, info: toastInfo }),
}))

vi.mock('@/composables/useViewerTimezone', async () => {
  const { computed } = await import('vue')
  return { useViewerTimezone: () => computed(() => 'UTC') }
})

// -- practices store (dependency) --
// shallowReactive: a practice that closes under the open screen (FE-446).
const practicesState = shallowReactive<{
  selected: PracticeResponse | null
  selectedLoading: boolean
  selectedError: string | null
  selectedGone: boolean
  selectedClosed: ClosedPractice | null
}>({
  selected: null,
  selectedLoading: false,
  selectedError: null,
  selectedGone: false,
  selectedClosed: null,
})
const fetchPractice = vi.fn()
const openPractice = vi.fn()
const clearSelected = vi.fn()
vi.mock('@/stores/practices', () => ({
  usePracticesStore: () => ({
    get selected() {
      return practicesState.selected
    },
    get selectedLoading() {
      return practicesState.selectedLoading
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
    openPractice,
    clearSelected,
  }),
}))

// -- the bookings list and the cancel mutation (dependencies, FE-157 4F /
//    FE-166 step 3): how the list is fetched and what the cancel refreshes is
//    composables/queries/bookings.test.ts's business; this screen owns what it
//    derives from the list, the B30 refetch on open, the cancel call, the
//    double-tap guard and the toasts. `cancelBooking` stands for mutateAsync:
//    it resolves on success and rejects with the API error. --
// shallowReactive: the recording watcher must see a later swap of the booking.
const bookingsState = shallowReactive<{ bookings: BookingWithPracticeResponse[] }>({
  bookings: [],
})
const refetchMyBookings = vi.fn()
// The next page of the list: a test sets the two to put a booking beyond the first page.
const bookingPages = shallowReactive({ hasMore: false })
const loadMoreBookings = vi.fn()
const cancelBooking = vi.fn()
const purchaseBooking = vi.fn<() => Promise<unknown>>()
vi.mock('@/composables/queries/bookings', async () => {
  const { computed, ref } = await import('vue')
  return {
    useMyBookings: () => ({
      bookings: computed(() => bookingsState.bookings),
      fetching: ref(false),
      settled: ref(true),
      hasMore: computed(() => bookingPages.hasMore),
      loadMore: loadMoreBookings,
      refetch: refetchMyBookings,
    }),
    useCancelBooking: () => ({ mutateAsync: cancelBooking }),
    // The booking popup (a child) books through this one.
    usePurchaseBooking: () => ({ mutateAsync: purchaseBooking }),
    useBookingMade: () => vi.fn(),
  }
})

// -- auth store (dependency): user.id drives isMaster; role gates the manage
//    kebab (the /master shell's roleGuard would bounce any other role, so the
//    kebab must not show outside the master role) --
const authState: {
  user: { id: string; balance_cents?: number } | null
  role: 'user' | 'master' | 'admin' | null
} = { user: { id: 'user_1' }, role: 'user' }
vi.mock('@/stores/auth', () => ({
  useAuthStore: () => ({
    get user() {
      return authState.user
    },
    get role() {
      return authState.role
    },
    // The booking popup reads the balance through it when it opens.
    fetchMe: () => Promise.resolve(),
  }),
}))

// -- the schools hub (dependency): the BE-63 curator check reads my schools
//    (relation + id are all the screen consumes; items are cast per fixture
//    like the PracticeResponse one) --
const schoolsHubState: { mine: SchoolMineItem[] } = { mine: [] }
vi.mock('@/composables/queries/schools', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/composables/queries/schools')>()),
  useMySchools: () => ({
    get value() {
      return schoolsHubState.mine
    },
  }),
}))

// -- REC-1 (PROMPT №620): recording link fetch + external-open, both mocked --
const getBookingRecording = vi.fn()
// Who pays, asked by the packages block (FE-459) and the company block (FE-387).
const previewPurchase = vi.fn<() => Promise<unknown>>()
const getMyCompanySessions = vi.fn<() => Promise<unknown>>()
vi.mock('@/api/companySessions', () => ({
  getMyCompanySessions: () => getMyCompanySessions(),
}))
// The directions are the server catalog's (FE-374).
vi.mock('@/api/taxonomy', async () => {
  const { TEST_CATALOG: catalog } = await import('@/utils/taxonomy.test.fixture')
  return { getActiveTaxonomy: vi.fn(async () => catalog) }
})
vi.mock('@/api/bookings', () => ({
  getBookingRecording: (...args: Parameters<typeof getBookingRecording>) =>
    getBookingRecording(...args),
  previewPurchase: () => previewPurchase(),
}))

// FE-437: the packages block under the actions; its own tests are beside it.
vi.mock('@/api/packages', () => ({
  getMyPackages: vi.fn(() => Promise.resolve([])),
  buyPackage: vi.fn(),
}))

vi.mock('@/api/chats')
// FE-446: the viewer's own request on a one-on-one session.
vi.mock('@/api/oneOnOne')

const openLink = vi.fn()
vi.mock('@/platform', () => ({
  get platform() {
    return { name: 'standalone' as const, openLink }
  },
}))

const NOW = new Date('2026-07-20T12:00:00Z')
const NOW_MS = NOW.getTime()
const HOUR = 3600_000

function practice(overrides: Partial<PracticeResponse> = {}): PracticeResponse {
  return {
    id: 'p1',
    title: 'Утренняя практика',
    description: null,
    what_to_prepare: null,
    contraindications: null,
    practice_type: 'online',
    status: 'scheduled',
    // 2 days out -- comfortably not started, outside every window.
    scheduled_at: '2026-07-22T10:00:00Z',
    duration_minutes: 60,
    timezone: 'UTC',
    master_id: 'master_1',
    master_name: 'Мастер',
    direction: null,
    difficulty: null,
    is_free: false,
    price_cents: 2500,
    currency: 'EUR',
    max_participants: 10,
    current_participants: 3,
    ...overrides,
  } as PracticeResponse
}

// A booking carries a NESTED practice summary, and it is load-bearing here:
// canCancel calls hasEnded(booking), which reads booking.practice.scheduled_at
// (utils/bookingStatus.ts:41-43) -- NOT the store's selected practice. So the
// nested summary must mirror the practice under test or the cancel gate is
// computed against the wrong clock. `nested` defaults to the same schedule as
// the practice fixture; tests that move the practice in time pass it too.
function booking(
  overrides: Partial<BookingWithPracticeResponse> = {},
  nested: Partial<BookingWithPracticeResponse['practice']> = {},
): BookingWithPracticeResponse {
  return {
    id: 'b1',
    practice_id: 'p1',
    user_id: 'user_1',
    status: 'confirmed',
    purchase_id: null,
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
    practice: {
      id: 'p1',
      title: 'Утренняя практика',
      practice_type: 'online',
      status: 'scheduled',
      scheduled_at: '2026-07-22T10:00:00Z',
      duration_minutes: 60,
      timezone: 'UTC',
      master_id: 'master_1',
      master_name: 'Мастер',
      direction: null,
      is_free: false,
      price_cents: 2500,
      currency: 'EUR',
      ...nested,
    },
  } as BookingWithPracticeResponse
}

let app: App | null = null
let host: HTMLElement | null = null
let pinia: Pinia

// Real Pinia is installed even though every store THIS screen touches is
// module-mocked above. Its CHILDREN are not stubbed (velo-idiom §2), and they
// resolve stores of their own -- without an active Pinia they throw
// "getActivePinia() was called but there was no active Pinia" and the mount
// dies before a single assertion runs. The mocked stores never reach Pinia, so
// the two coexist: mocks for what this screen reads, a real Pinia underneath so
// the real children can mount.
function mount(): HTMLElement {
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp(PracticeDetailView).use(createTestI18n())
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

function button(label: string): HTMLButtonElement | undefined {
  return Array.from(host?.querySelectorAll('button') ?? []).find((b) =>
    b.textContent?.includes(label),
  )
}

// FE-470: the cancel question is a VConfirmDialog, teleported to <body>. A
// closing one lingers with Transition leave classes, so it does not count.
function dialog(): HTMLElement | null {
  const overlay = Array.from(document.body.querySelectorAll('.v-modal__overlay')).find(
    (o) => !o.className.includes('leave'),
  )
  return overlay?.querySelector<HTMLElement>('[role="dialog"]') ?? null
}

function dialogButton(label: string): HTMLButtonElement | undefined {
  return Array.from(dialog()?.querySelectorAll('button') ?? []).find(
    (b) => b.textContent?.trim() === label,
  )
}

/** Tap the red button, then confirm in the question. */
async function confirmCancel(): Promise<void> {
  button('Отменить бронирование')?.click()
  await flush()
  dialogButton('Отменить бронирование')?.click()
  await flush()
}

// Icon-only controls (VMenu trigger, VMenuItem) carry no text -- match by
// their aria-label, same as the master-zone detail tests.
function byAria(label: string): HTMLButtonElement | null {
  return host?.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`) ?? null
}

/** One row of GET /schools/mine, narrowed to what the screen reads. */
function school(id: string, relation: SchoolMineItem['relation']): SchoolMineItem {
  return {
    id,
    name: 'Школа',
    description: null,
    curator: { user_id: 'u1', display_name: 'Куратор', avatar_url: null },
    masters_count: 1,
    students_count: 1,
    relation,
  } as SchoolMineItem
}

beforeEach(() => {
  settingsAnswer.get = () => new Promise(() => {})
  vi.setSystemTime(NOW)
  pinia = createPinia()
  setActivePinia(pinia)
  routeParams.id = 'p1'
  practicesState.selected = practice()
  practicesState.selectedLoading = false
  practicesState.selectedError = null
  practicesState.selectedGone = false
  practicesState.selectedClosed = null
  bookingsState.bookings = []
  bookingPages.hasMore = false
  loadMoreBookings.mockReset()
  authState.user = { id: 'user_1' }
  authState.role = 'user'
  schoolsHubState.mine = []
  fetchPractice.mockReset()
  openPractice.mockReset()
  clearSelected.mockReset()
  refetchMyBookings.mockReset()
  cancelBooking.mockReset().mockResolvedValue(undefined)
  push.mockReset()
  back.mockReset()
  toastError.mockReset()
  toastSuccess.mockReset()
  toastInfo.mockReset()
  // Default: no recording -- most tests never book a past practice at all,
  // and for the ones that do but don't care about this feature, 'unavailable'
  // is the harmless default (matches "nothing exists yet" for most fixtures).
  getBookingRecording.mockReset().mockResolvedValue({ status: 'unavailable', url: null })
  previewPurchase.mockReset().mockResolvedValue({ company_school_id: null, package_id: null })
  getMyCompanySessions.mockReset().mockResolvedValue([])
  openLink.mockReset()
  vi.mocked(oneOnOneApi.getMyOneOnOneRequest).mockReset().mockResolvedValue(null)
  localStorage.clear()
})

afterEach(() => {
  app?.unmount()
  host?.remove()
  app = null
  host = null
  vi.useRealTimers()
  vi.clearAllMocks()
})

// FE-476: the build with the difficulty hidden (the alt layout, Goodo).
const difficulty = vi.hoisted(() => ({ shown: true }))
vi.mock('@/utils/sessionDifficulty', () => ({
  isDifficultyShown: () => difficulty.shown,
}))
afterEach(() => {
  difficulty.shown = true
})

describe('PracticeDetailView', () => {
  describe('state ladder', () => {
    it('shows the loader while the practice is in flight', async () => {
      practicesState.selectedLoading = true
      practicesState.selected = null
      mount()
      await flush()

      expect(host?.querySelector('.detail__loader')).not.toBeNull()
    })

    it('a 404 card: explains who it may be for instead of an error (FE-447)', async () => {
      practicesState.selectedLoading = false
      practicesState.selected = null
      practicesState.selectedError = 'Practice not found'
      practicesState.selectedGone = true
      mount()
      // The screen first asks whether a request of the viewer explains it (FE-446).
      await vi.waitFor(() => expect(text()).toContain('Страница недоступна'))

      expect(text()).toContain('только ученикам мастера')
      // Neither the server's wording nor the error marker of the crash detector.
      expect(text()).not.toContain('Practice not found')
      expect(host?.querySelector('[data-testid="screen-error"]')).toBeNull()
      expect(button('Повторить')).toBeUndefined()
      window.history.replaceState({ back: '/x' }, '')
      onTestFinished(() => window.history.replaceState(null, ''))
      button('Назад')?.click()
      expect(back).toHaveBeenCalled()
    })

    // The words live in the brand packages: with no package the key shows.
    it('closed, and the server says whose: the explanation, the message to the master, Back (FE-447)', async () => {
      practicesState.selected = null
      practicesState.selectedError = 'Only for students'
      practicesState.selectedGone = true
      practicesState.selectedClosed = {
        audience: 'students',
        masterId: 'master_1',
        masterName: 'Анна',
      }
      mount()
      await vi.waitFor(() => expect(text()).toContain('user.screens.practiceClosed.students'))

      expect(text()).not.toContain('Страница недоступна')
      expect(host?.querySelector('[data-testid="screen-error"]')).toBeNull()
      expect(button('Назад')).toBeDefined()
      button('Написать сообщение')?.click()
      await flush()
      const composer = Array.from(document.body.querySelectorAll('.send-msg')).at(-1)
      expect(composer?.textContent).toContain('Анна')
    })

    it('network failure: a load error with Retry, not "not found" (FE-242)', async () => {
      practicesState.selectedLoading = false
      practicesState.selected = null
      practicesState.selectedError = 'Не удалось загрузить практику'
      practicesState.selectedGone = false
      mount()
      await flush()

      expect(text()).toContain('Ошибка загрузки')
      // The store's own message, not a hardcoded fallback.
      expect(text()).toContain('Не удалось загрузить практику')
      expect(text()).not.toContain('Страница недоступна')
      fetchPractice.mockClear()
      button('Повторить')?.click()
      expect(fetchPractice).toHaveBeenCalledWith('p1')
    })

    it('content: renders the practice the store actually holds', async () => {
      practicesState.selected = practice({ title: 'Вечерняя йога' })
      mount()
      await flush()

      expect(text()).toContain('Вечерняя йога')
    })

    it('fetches the practice and refetches the bookings on mount (B30: not only when stale)', async () => {
      mount()
      await flush()

      expect(openPractice).toHaveBeenCalledWith('p1')
      expect(refetchMyBookings).toHaveBeenCalled()
    })
  })

  describe('price', () => {
    it("renders the price in the practice's OWN currency", async () => {
      practicesState.selected = practice({ price_cents: 2500, currency: 'EUR', is_free: false })
      mount()
      await flush()

      expect(host?.querySelector('.detail__price-value')?.textContent).toContain('25,00')
    })

    it('a FREE practice reads «Бесплатно», not «0,00»', async () => {
      // formatMoney's allowZero defaults to false here (PracticeDetailView.vue:
      // formattedPrice passes no flag), which is correct on this screen: a
      // 0-cent practice IS free and should say so.
      practicesState.selected = practice({ price_cents: 0, is_free: true })
      mount()
      await flush()

      expect(host?.querySelector('.detail__price-value')?.textContent).toContain('Бесплатно')
    })

    it('a free practice offers «Записаться бесплатно», a paid one «Забронировать»', async () => {
      // bookButtonText (PracticeDetailView.vue:~240). Offering the paid
      // book CTA (i18n:user.screens.practiceDetail.cta.book) on a free
      // practice is a needless payment framing; the reverse is worse.
      practicesState.selected = practice({ is_free: true, price_cents: 0 })
      mount()
      await flush()
      expect(button('Записаться бесплатно')).toBeDefined()

      app?.unmount()
      host?.remove()
      practicesState.selected = practice({ is_free: false, price_cents: 2500 })
      mount()
      await flush()
      expect(button('Забронировать')).toBeDefined()
      expect(button('Записаться бесплатно')).toBeUndefined()
    })

    it('the price row is HIDDEN once booked -- it is already paid for', async () => {
      bookingsState.bookings = [booking({ status: 'confirmed' })]
      mount()
      await flush()

      expect(host?.querySelector('.detail__price-row')).toBeNull()
    })
  })

  // The words live in the brand packages: with no package the key shows.
  describe('a company at the price (FE-387)', () => {
    const DUE = 'user.screens.companyDue'
    const own = { is_free: false, price_cents: 2500, school_id: 's1' }
    const quote = (overrides: Record<string, unknown> = {}) => ({
      amount_cents: 2500,
      paid_cents: 2500,
      discount_cents: 0,
      currency: 'EUR',
      company_school_id: null,
      package_id: null,
      ...overrides,
    })
    const company = (limit: number | null) => ({
      school_id: 's1',
      school_name: 'Acme',
      session_limit: limit,
    })
    const due = (): Element | null => host?.querySelector('[data-testid="company-due"]') ?? null
    const priceRow = (): Element | null => host?.querySelector('.detail__price-row') ?? null

    async function settle(): Promise<void> {
      for (let i = 0; i < 10; i++) await nextTick()
    }

    it('the company pays: zero to pay, and the booking is offered as free', async () => {
      practicesState.selected = practice(own)
      previewPurchase.mockResolvedValue(
        quote({ amount_cents: 0, paid_cents: 0, company_school_id: 's1' }),
      )
      mount()
      await settle()

      expect(due()?.textContent).toContain('0,00')
      expect(due()?.textContent).toContain(`${DUE}.covered`)
      expect(due()?.textContent).not.toContain(`${DUE}.spent`)
      expect(priceRow()).toBeNull()
      expect(button('Записаться бесплатно')).toBeDefined()
    })

    it('the limit is used up: the server price, and the way to pay it oneself', async () => {
      practicesState.selected = practice(own)
      previewPurchase.mockResolvedValue(quote())
      getMyCompanySessions.mockResolvedValue([company(3)])
      mount()
      await settle()

      expect(due()?.textContent).toContain('25,00')
      expect(due()?.textContent).toContain(`${DUE}.spent`)
      expect(priceRow()).toBeNull()
      button(`${DUE}.payCta`)?.click()
      await settle()
      expect(document.body.textContent).toContain(`${DUE}.selfPays`)
    })

    it.each([
      ['another school’s practice', { school_id: 's2' }, [company(3)], quote()],
      ['a company with no limit', {}, [company(null)], quote()],
      ['a company paying events alone', {}, [company(0)], quote()],
      ['a package paying instead', {}, [company(3)], quote({ package_id: 'pkg1' })],
      ['a person with no company', {}, [], quote()],
    ])('%s: the ordinary price', async (_who, overrides, companies, answer) => {
      practicesState.selected = practice({ ...own, ...overrides })
      previewPurchase.mockResolvedValue(answer)
      getMyCompanySessions.mockResolvedValue(companies)
      mount()
      await settle()

      expect(due()).toBeNull()
      expect(priceRow()?.textContent).toContain('25,00')
      expect(button('Забронировать')).toBeDefined()
    })

    it.each([
      ['the price preview', () => previewPurchase.mockRejectedValue(new Error('offline'))],
      ['the company list', () => getMyCompanySessions.mockRejectedValue(new Error('offline'))],
    ])('%s drops on the network: the ordinary price, no claim', async (_what, drop) => {
      practicesState.selected = practice(own)
      previewPurchase.mockResolvedValue(quote())
      getMyCompanySessions.mockResolvedValue([company(3)])
      drop()
      mount()
      await settle()

      expect(due()).toBeNull()
      expect(priceRow()?.textContent).toContain('25,00')
      expect(button('Забронировать')).toBeDefined()
    })

    it('a practice of no school asks about no company', async () => {
      mount()
      await settle()

      expect(getMyCompanySessions).not.toHaveBeenCalled()
    })

    it.each([
      ['a free session, whatever price it carries', { is_free: true }],
      ['a session with no price', { price_cents: 0 }],
      ['a started session', { scheduled_at: '2026-07-20T11:00:00Z' }],
      ['a cancelled session', { status: 'cancelled' as const }],
      ['the viewer’s own session', { master_id: 'user_1' }],
    ])('%s: nobody is asked who pays', async (_what, overrides) => {
      practicesState.selected = practice({ ...own, ...overrides })
      previewPurchase.mockResolvedValue(quote({ company_school_id: 's1' }))
      mount()
      await settle()

      expect(due()).toBeNull()
      expect(getMyCompanySessions).not.toHaveBeenCalled()
      expect(previewPurchase).not.toHaveBeenCalled()
    })

    // The packages block under the actions still asks who pays here.
    it.each([
      ['a session the viewer missed', {}, [booking({ status: 'no_show' })]],
      [
        'a one-on-one session meant for someone else',
        { practice_type: 'one_on_one' as const, addressee_user_id: 'user_2' },
        [],
      ],
    ])('%s: the company is not spoken of', async (_what, overrides, bookings) => {
      practicesState.selected = practice({ ...own, ...overrides })
      bookingsState.bookings = bookings
      previewPurchase.mockResolvedValue(quote({ company_school_id: 's1' }))
      mount()
      await settle()

      expect(due()).toBeNull()
      expect(getMyCompanySessions).not.toHaveBeenCalled()
    })

    it('with payments off nobody is asked who pays', async () => {
      applyInstanceConfig({ options: { payments: 'false' } })
      onTestFinished(() => applyInstanceConfig(null))
      practicesState.selected = practice(own)
      mount()
      await settle()

      expect(previewPurchase).not.toHaveBeenCalled()
      expect(getMyCompanySessions).not.toHaveBeenCalled()
    })

    it('once booked there is nothing left to pay: no block', async () => {
      practicesState.selected = practice(own)
      previewPurchase.mockResolvedValue(quote({ company_school_id: 's1' }))
      bookingsState.bookings = [booking({ status: 'confirmed' })]
      mount()
      await settle()

      expect(due()).toBeNull()
      expect(priceRow()).toBeNull()
    })
  })

  describe('payments option off (FE-163, PM-22 p.2)', () => {
    beforeEach(() => {
      applyInstanceConfig({ options: { payments: 'false' } })
      onTestFinished(() => applyInstanceConfig(null))
    })

    it('a paid practice, not booked: no price, no book button, «Запись недоступна»', async () => {
      practicesState.selected = practice({ is_free: false, price_cents: 2500 })
      mount()
      await flush()

      expect(host?.querySelector('.detail__price-row')).toBeNull()
      expect(button('Забронировать')).toBeUndefined()
      expect(text()).toContain('Запись недоступна')
    })

    it('a paid practice, already booked: nothing changes -- status, cancel stay', async () => {
      practicesState.selected = practice({ is_free: false, price_cents: 2500 })
      bookingsState.bookings = [booking({ status: 'confirmed' })]
      mount()
      await flush()

      expect(text()).toContain('Вы записаны')
      expect(text()).not.toContain('Запись недоступна')
      expect(button('Отменить бронирование')).toBeDefined()
    })

    it('a free practice is untouched: price row «Бесплатно» and the book button', async () => {
      practicesState.selected = practice({ is_free: true, price_cents: 0 })
      mount()
      await flush()

      expect(host?.querySelector('.detail__price-value')?.textContent).toContain('Бесплатно')
      expect(button('Записаться бесплатно')).toBeDefined()
      expect(text()).not.toContain('Запись недоступна')
    })
  })

  describe('difficulty (FE-476)', () => {
    it.each([
      [true, 1],
      [false, 0],
    ])('shown by the build: %s -> %i indicator(s)', async (shown, blocks) => {
      difficulty.shown = shown
      practicesState.selected = practice({ difficulty: 'high' })
      const el = mount()
      await nextTick()

      expect(el.querySelectorAll('.hero-card__difficulty')).toHaveLength(blocks)
    })
  })

  describe('capacity', () => {
    it('a full practice says «Мест нет» and the button is disabled', async () => {
      practicesState.selected = practice({ current_participants: 10, max_participants: 10 })
      mount()
      await flush()

      const btn = button('Мест нет')
      expect(btn).toBeDefined()
      expect(btn?.disabled).toBe(true)
    })

    it('a practice with room is bookable', async () => {
      practicesState.selected = practice({ current_participants: 9, max_participants: 10 })
      mount()
      await flush()

      expect(button('Забронировать')?.disabled).toBe(false)
    })

    it('an UNCAPPED practice is never full', async () => {
      // max_participants null = no limit. Treating null as 0 would lock every
      // open practice behind the sold-out label
      // (i18n:user.screens.practiceDetail.state.soldOut).
      practicesState.selected = practice({ current_participants: 999, max_participants: null })
      mount()
      await flush()

      expect(button('Забронировать')?.disabled).toBe(false)
      expect(button('Мест нет')).toBeUndefined()
    })
  })

  describe('who may NOT book (the CTA must not dangle)', () => {
    it('the practice OWNER gets no book button', async () => {
      // The backend rejects self-booking; showing the button would be a dead end
      // (PracticeDetailView.vue:~50).
      authState.user = { id: 'master_1' }
      practicesState.selected = practice({ master_id: 'master_1' })
      mount()
      await flush()

      expect(button('Забронировать')).toBeUndefined()
    })

    it('a STARTED practice gets no book button', async () => {
      // practiceStarted compares scheduled_at against the reactive `now`. The
      // booking endpoint rejects a started practice.
      practicesState.selected = practice({
        scheduled_at: new Date(NOW_MS - HOUR).toISOString(),
      })
      mount()
      await flush()

      expect(button('Забронировать')).toBeUndefined()
    })

    it('a practice starting in a minute is STILL bookable -- the guard is <=, not fuzzy', async () => {
      practicesState.selected = practice({
        scheduled_at: new Date(NOW_MS + 60_000).toISOString(),
      })
      mount()
      await flush()

      expect(button('Забронировать')).toBeDefined()
    })

    it('an ATTENDED booking gets no re-book button', async () => {
      practicesState.selected = practice({
        scheduled_at: new Date(NOW_MS - 48 * HOUR).toISOString(),
      })
      bookingsState.bookings = [booking({ status: 'attended', has_feedback: true })]
      mount()
      await flush()

      expect(button('Забронировать')).toBeUndefined()
    })

    it('a CANCELLED booking on a future practice CAN re-book', async () => {
      // isPastBooking is attended/no_show only (PracticeDetailView.vue:121-124).
      // A cancelled booking must not lock the user out of a practice they still
      // want -- and still want to pay for.
      bookingsState.bookings = [booking({ status: 'cancelled' })]
      mount()
      await flush()

      expect(button('Забронировать')).toBeDefined()
    })
  })

  describe('write to the master (FE-468)', () => {
    it.each([
      ['before booking', []],
      ['after booking', [booking({ status: 'confirmed' })]],
    ])('%s: the composer writes to the master of this practice', async (_name, bookings) => {
      vi.mocked(chatsApi.newIdempotencyKey).mockReturnValue('key-1')
      vi.mocked(chatsApi.openChat).mockResolvedValue({
        id: 'thread-1',
        channel: 'chat',
        created_at: NOW.toISOString(),
        last_message: null,
      })
      bookingsState.bookings = bookings
      practicesState.selected = practice({ master_id: 'master_1' })
      mount()
      await flush()
      button('Написать сообщение')?.click()
      await flush()

      // The last one: a previous case's teleported composer may still be leaving.
      const composer = Array.from(document.body.querySelectorAll('.send-msg')).at(-1)
      const field = composer?.querySelector('textarea')
      if (!field) throw new Error('the composer did not open')
      field.value = 'Привет'
      field.dispatchEvent(new Event('input'))
      await flush()
      Array.from(composer?.querySelectorAll('button') ?? [])
        .find((b) => b.textContent?.trim() === 'Отправить')
        ?.click()
      await flush()

      expect(chatsApi.openChat).toHaveBeenCalledWith('master_1')
    })

    it.each([
      ['Book is on the screen', {}, [], 'secondary'],
      ['full, Book is disabled', { current_participants: 10, max_participants: 10 }, [], 'primary'],
      ['booked, no window open', {}, [booking({ status: 'confirmed' })], 'primary'],
      [
        'started, nothing to book',
        { scheduled_at: new Date(NOW_MS - HOUR).toISOString() },
        [],
        'primary',
      ],
    ])('%s: the write-message button', async (_name, overrides, bookings, variant) => {
      bookingsState.bookings = bookings
      practicesState.selected = practice(overrides)
      mount()
      await flush()

      expect(button('Написать сообщение')?.classList).toContain(`v-btn--${variant}`)
    })

    it('the master of the practice gets no button to write to themselves', async () => {
      authState.user = { id: 'master_1' }
      practicesState.selected = practice({ master_id: 'master_1' })
      mount()
      await flush()

      expect(button('Написать сообщение')).toBeUndefined()
    })
  })

  describe('booked state', () => {
    it('an active booking shows the status row and NO book button', async () => {
      bookingsState.bookings = [booking({ status: 'confirmed' })]
      mount()
      await flush()

      expect(text()).toContain('Вы записаны')
      expect(button('Забронировать')).toBeUndefined()
    })

    // FE-332 (DSGN-44): once the practice is over the status row says what My
    // bookings says. The backend leaves a booking of a call CONFIRMED until
    // the attendance report ripens, so it must not stay booked
    // (i18n:user.screens.practiceDetail.state.booked, AT-2).
    it.each([
      { status: 'confirmed', label: 'Завершена' },
      { status: 'pending', label: 'Завершена' },
      // The miss (i18n:user.screens.practiceDetail.state.noShow) outranks
      // completed: one badge.
      { status: 'no_show', label: 'Вы не пришли' },
      { status: 'cancelled', label: 'Отменена' },
    ] as const)(
      'a $status booking of a completed practice reads «$label»',
      async ({ status, label }) => {
        const ended = new Date(NOW_MS - 3 * HOUR).toISOString()
        const over = { status: 'completed', scheduled_at: ended, duration_minutes: 60 } as const
        practicesState.selected = practice(over)
        bookingsState.bookings = [booking({ status }, over)]
        mount()
        await flush()

        const badges = host?.querySelectorAll('.detail__status-row .v-badge') ?? []
        expect(Array.from(badges, (b) => b.textContent?.trim())).toEqual([label])
      },
    )

    it('a booking for a DIFFERENT practice does not count as booked', async () => {
      // The whole `booked` computed keys on practice_id. A mismatch here would
      // either block a purchase or fake one.
      bookingsState.bookings = [booking({ practice_id: 'p_other', status: 'confirmed' })]
      mount()
      await flush()

      expect(button('Забронировать')).toBeDefined()
      expect(text()).not.toContain('Вы записаны')
    })

    it('the header reads «Моя практика» when a booking exists, «Практика» otherwise', async () => {
      mount()
      await flush()
      expect(text()).toContain('Практика')

      app?.unmount()
      host?.remove()
      bookingsState.bookings = [booking({ status: 'confirmed' })]
      mount()
      await flush()
      expect(text()).toContain('Моя практика')
    })

    it('a CANCELLED booking still shows its status row -- the history survives', async () => {
      // myAnyBooking keeps ANY status (PracticeDetailView.vue:~95-110).
      bookingsState.bookings = [booking({ status: 'cancelled' })]
      mount()
      await flush()

      expect(text()).toContain('Отменена')
    })

    it('an ACTIVE booking wins over an older cancelled one', async () => {
      // Selection order matters: showing the cancelled label
      // (i18n:user.screens.practiceDetail.state.cancelled) to someone who
      // re-booked and holds a paid confirmed booking is a support ticket.
      bookingsState.bookings = [
        booking({ id: 'b_old', status: 'cancelled', created_at: '2026-07-10T00:00:00Z' }),
        booking({ id: 'b_new', status: 'confirmed', created_at: '2026-07-01T00:00:00Z' }),
      ]
      mount()
      await flush()

      expect(text()).toContain('Вы записаны')
      expect(text()).not.toContain('Отменена')
    })

    it('with no active booking, the LATEST by created_at is shown', async () => {
      bookingsState.bookings = [
        booking({ id: 'b_old', status: 'cancelled', created_at: '2026-07-01T00:00:00Z' }),
        booking({ id: 'b_new', status: 'no_show', created_at: '2026-07-10T00:00:00Z' }),
      ]
      mount()
      await flush()

      // B30 (PROMPT №746, owner wording): was the old no-show label.
      expect(text()).toContain('Вы не пришли')
      expect(text()).not.toContain('Отменена')
    })
  })

  describe('a booking beyond the first page of the list (FE-472)', () => {
    it('loads further pages for a booked practice and offers the cancel', async () => {
      practicesState.selected = practice({ is_booked: true })
      bookingsState.bookings = [booking({ id: 'b_other', practice_id: 'p_other' })]
      bookingPages.hasMore = true
      loadMoreBookings.mockImplementation(async () => {
        bookingsState.bookings = [...bookingsState.bookings, booking({ id: 'b_old' })]
        bookingPages.hasMore = false
      })
      mount()
      await flush()
      await flush()

      expect(loadMoreBookings).toHaveBeenCalledTimes(1)
      expect(button('Отменить')).toBeDefined()
    })

    it('a page that FAILED shows the error with a retry, and the retry brings the cancel', async () => {
      practicesState.selected = practice({ is_booked: true })
      bookingPages.hasMore = true
      loadMoreBookings.mockImplementation(() => Promise.reject(new TypeError('offline')))
      mount()

      await vi.waitFor(() => expect(button('Повторить')).toBeDefined())
      expect(button('Отменить')).toBeUndefined()

      loadMoreBookings.mockImplementation(async () => {
        bookingsState.bookings = [booking({ id: 'b_old' })]
        bookingPages.hasMore = false
      })
      button('Повторить')?.click()

      await vi.waitFor(() => expect(button('Отменить')).toBeDefined())
      expect(button('Повторить')).toBeUndefined()
    })

    it('the refetch on open starts before the search asks for a page', async () => {
      practicesState.selected = practice({ is_booked: true })
      bookingPages.hasMore = true
      loadMoreBookings.mockReturnValue(new Promise(() => {}))
      mount()
      await flush()

      expect(refetchMyBookings.mock.invocationCallOrder[0]).toBeLessThan(
        loadMoreBookings.mock.invocationCallOrder[0] ?? 0,
      )
    })

    it('while the booking is not loaded, is_booked alone hides the book button', async () => {
      practicesState.selected = practice({ is_booked: true })
      bookingPages.hasMore = true
      loadMoreBookings.mockReturnValue(new Promise(() => {}))
      mount()
      await flush()

      expect(button('Забронировать')).toBeUndefined()
    })

    it('a cancelled row outranks a stale is_booked: the book button is back', async () => {
      practicesState.selected = practice({ is_booked: true })
      bookingsState.bookings = [booking({ status: 'cancelled' })]
      mount()
      await flush()

      expect(button('Забронировать')).toBeDefined()
    })

    it('a practice the server calls not booked requests no further pages', async () => {
      practicesState.selected = practice({ is_booked: false })
      bookingPages.hasMore = true
      mount()
      await flush()

      expect(loadMoreBookings).not.toHaveBeenCalled()
    })
  })

  describe('check-in / feedback windows', () => {
    it('offers check-in for a confirmed booking inside the window', async () => {
      practicesState.selected = practice({
        scheduled_at: new Date(NOW_MS + HOUR).toISOString(),
      })
      bookingsState.bookings = [booking({ status: 'confirmed', has_checkin: false })]
      mount()
      await flush()

      expect(button('Check-in перед практикой')).toBeDefined()
    })

    it('does NOT offer check-in twice -- has_checkin drops it', async () => {
      practicesState.selected = practice({
        scheduled_at: new Date(NOW_MS + HOUR).toISOString(),
      })
      bookingsState.bookings = [booking({ status: 'confirmed', has_checkin: true })]
      mount()
      await flush()

      expect(button('Check-in перед практикой')).toBeUndefined()
      expect(text()).toContain('Вы записаны')
      // The words live in the brand packages: with no package the key shows.
      expect(text()).toContain('user.screens.checkin.sentNote')
    })

    it('a sent check-in of a started practice leaves no note (FE-546)', async () => {
      practicesState.selected = practice({
        scheduled_at: new Date(NOW_MS - 60_000).toISOString(),
      })
      bookingsState.bookings = [booking({ status: 'confirmed', has_checkin: true })]
      mount()
      await flush()

      expect(text()).toContain('Вы записаны')
      expect(text()).not.toContain('user.screens.checkin.sentNote')
    })

    it('a cancelled booking with a check-in leaves no note (FE-546)', async () => {
      practicesState.selected = practice({
        scheduled_at: new Date(NOW_MS + HOUR).toISOString(),
      })
      bookingsState.bookings = [booking({ status: 'cancelled', has_checkin: true })]
      mount()
      await flush()

      expect(text()).toContain('Отменена')
      expect(text()).not.toContain('user.screens.checkin.sentNote')
    })

    it('does NOT offer check-in far outside the window', async () => {
      practicesState.selected = practice({
        scheduled_at: new Date(NOW_MS + 72 * HOUR).toISOString(),
      })
      bookingsState.bookings = [booking({ status: 'confirmed' })]
      mount()
      await flush()

      expect(button('Check-in перед практикой')).toBeUndefined()
      expect(text()).not.toContain('user.screens.checkin.sentNote')
    })

    it('offers check-in on the open screen once the window opens (FE-546)', async () => {
      vi.useFakeTimers()
      vi.setSystemTime(NOW)
      onTestFinished(() => void vi.useRealTimers())
      practicesState.selected = practice({
        scheduled_at: new Date(NOW_MS + 24 * HOUR + 30_000).toISOString(),
      })
      bookingsState.bookings = [booking({ status: 'confirmed' })]
      mount()
      await flush()
      expect(button('Check-in перед практикой')).toBeUndefined()

      await vi.advanceTimersByTimeAsync(60_000)

      expect(button('Check-in перед практикой')).toBeDefined()
    })

    it('offers feedback for an attended booking inside the window', async () => {
      practicesState.selected = practice({
        scheduled_at: new Date(NOW_MS - 2 * HOUR).toISOString(),
        duration_minutes: 60,
      })
      bookingsState.bookings = [booking({ status: 'attended', has_feedback: false })]
      mount()
      await flush()

      expect(button('Оставить feedback')).toBeDefined()
    })

    it('does NOT offer feedback twice -- has_feedback drops it', async () => {
      practicesState.selected = practice({
        scheduled_at: new Date(NOW_MS - 2 * HOUR).toISOString(),
        duration_minutes: 60,
      })
      bookingsState.bookings = [booking({ status: 'attended', has_feedback: true })]
      mount()
      await flush()

      expect(button('Оставить feedback')).toBeUndefined()
    })

    it('check-in navigates to the check-in screen for THIS practice', async () => {
      practicesState.selected = practice({
        id: 'p42',
        scheduled_at: new Date(NOW_MS + HOUR).toISOString(),
      })
      bookingsState.bookings = [booking({ practice_id: 'p42', status: 'confirmed' })]
      mount()
      await flush()

      button('Check-in перед практикой')?.click()
      await flush()

      expect(push).toHaveBeenCalledWith({ name: 'user-checkin', params: { practiceId: 'p42' } })
    })

    // FE-436: the windows are the instance's settings (GET /settings).
    describe('the windows the instance sets', () => {
      beforeEach(() => {
        // 5 hours ahead: inside the start window of 24 hours.
        practicesState.selected = practice({
          scheduled_at: new Date(NOW_MS + 5 * HOUR).toISOString(),
        })
        bookingsState.bookings = [booking({ status: 'confirmed', has_checkin: false })]
      })

      it('holds the start window while the settings have not answered', async () => {
        mount()
        await flush()

        expect(button('Check-in перед практикой')).toBeDefined()
      })

      it('keeps the start window when the request fails', async () => {
        const failed = vi.fn(() => Promise.reject(new Error('offline')))
        settingsAnswer.get = failed
        mount()
        await vi.waitFor(() => expect(failed).toHaveBeenCalled())
        await flush()

        expect(button('Check-in перед практикой')).toBeDefined()
      })

      it('judges check-in by the window the server answers', async () => {
        let answer: (settings: unknown) => void = () => {}
        settingsAnswer.get = () => new Promise((resolve) => (answer = resolve))
        mount()
        await flush()
        // The screen is drawn by the start window first: the absence below is
        // the server's answer, not an empty screen.
        expect(button('Check-in перед практикой')).toBeDefined()

        answer({ ...APP_SETTINGS_START, checkin_window_hours: 2 })

        await vi.waitFor(() => expect(button('Check-in перед практикой')).toBeUndefined())
        expect(text()).toContain('Вы записаны')
      })

      it('asks again on a return to the app and judges by the new window', async () => {
        const answered = vi.fn(() => Promise.resolve({ ...APP_SETTINGS_START }))
        settingsAnswer.get = answered
        mount()
        await vi.waitFor(() => expect(answered).toHaveBeenCalled())
        await flush()
        expect(button('Check-in перед практикой')).toBeDefined()

        settingsAnswer.get = () =>
          Promise.resolve({ ...APP_SETTINGS_START, checkin_window_hours: 2 })
        document.dispatchEvent(new Event('visibilitychange'))

        await vi.waitFor(() => expect(button('Check-in перед практикой')).toBeUndefined())
      })

      it('judges feedback by the window the server answers', async () => {
        settingsAnswer.get = () =>
          Promise.resolve({ ...APP_SETTINGS_START, feedback_window_hours: 100 })
        // Ended 90 hours ago: past the start window of 72 hours.
        practicesState.selected = practice({
          scheduled_at: new Date(NOW_MS - 91 * HOUR).toISOString(),
          duration_minutes: 60,
        })
        bookingsState.bookings = [booking({ status: 'attended', has_feedback: false })]
        mount()

        await vi.waitFor(() => expect(button('Оставить feedback')).toBeDefined())
      })
    })
  })

  describe('the way into the call (FE-413: the dashboard card button, on the screen the reminder opens)', () => {
    const ready = { entry_state: 'ready' } as const

    it('opens the live screen of THIS practice', async () => {
      routeParams.id = 'p42'
      practicesState.selected = practice({ id: 'p42' })
      bookingsState.bookings = [booking({ practice_id: 'p42', ...ready })]
      mount()
      await flush()
      button('Войти')?.click()

      expect(push).toHaveBeenCalledWith({ name: 'practice-live', params: { practiceId: 'p42' } })
    })

    it('stays while the session runs -- the tester opened it after the start', async () => {
      const scheduled_at = new Date(NOW_MS - HOUR / 2).toISOString()
      practicesState.selected = practice({ scheduled_at })
      bookingsState.bookings = [booking(ready, { scheduled_at })]
      mount()
      await flush()

      expect(button('Войти')?.disabled).toBe(false)
    })

    it('is gone once the session is over', async () => {
      const scheduled_at = new Date(NOW_MS - 2 * HOUR).toISOString()
      practicesState.selected = practice({ scheduled_at })
      bookingsState.bookings = [booking(ready, { scheduled_at })]
      mount()
      await flush()

      expect(button('Войти')).toBeUndefined()
    })

    it.each(['cancelled', 'pending', 'no_show'] as const)(
      'is not offered for a %s booking',
      async (status) => {
        bookingsState.bookings = [booking({ status, ...ready })]
        mount()
        await flush()

        expect(button('Войти')).toBeUndefined()
      },
    )

    it('is not offered without a booking of THIS practice', async () => {
      bookingsState.bookings = [booking({ practice_id: 'other', ...ready })]
      mount()
      await flush()

      expect(button('Войти')).toBeUndefined()
    })

    it('takes the confirmed booking when a cancelled one stands first in the list', async () => {
      bookingsState.bookings = [
        booking({ id: 'old', status: 'cancelled' }),
        booking({ id: 'new', ...ready }),
      ]
      mount()
      await flush()

      expect(button('Войти')?.disabled).toBe(false)
    })

    it('is disabled, with no note, while the entry is still being prepared', async () => {
      bookingsState.bookings = [booking({ entry_state: 'pending' })]
      mount()
      await flush()

      expect(button('Войти')?.disabled).toBe(true)
      expect(host?.querySelector('.detail__entry-note')).toBeNull()
    })

    it('says so when the meeting could not be created', async () => {
      bookingsState.bookings = [booking({ entry_state: 'failed' })]
      mount()
      await flush()

      expect(button('Войти')?.disabled).toBe(true)
      expect(text()).toContain('Не удалось создать встречу — обратитесь к мастеру')
    })

    it('says so when the personal entry will never come (FE-91)', async () => {
      bookingsState.bookings = [booking({ entry_state: 'unavailable' })]
      mount()
      await flush()

      expect(button('Войти')?.disabled).toBe(true)
      expect(text()).toContain('Вход недоступен')
    })

    it('moved, not registered yet (FE-505): says so, and «Войти» opens the live screen', async () => {
      bookingsState.bookings = [booking({ entry_state: 'pending' }, { meeting_fallback: true })]
      mount()
      await flush()

      expect(text()).toContain('user.screens.practiceMove.moved.title')
      button('Войти')?.click()
      expect(push).toHaveBeenCalledWith({ name: 'practice-live', params: { practiceId: 'p1' } })
    })

    it('where it began (FE-505): «Войти» with no word of a move', async () => {
      bookingsState.bookings = [booking(ready)]
      mount()
      await flush()

      expect(button('Войти')?.disabled).toBe(false)
      expect(text()).not.toContain('user.screens.practiceMove.moved.title')
    })

    // Until BE-422 the instance's option hid the button; the meeting decides now
    // (one made before the calls were turned off still opens).
    it('a practice with no call (FE-163): a plain note, no button', async () => {
      bookingsState.bookings = [booking({ entry_state: 'none' })]
      mount()
      await flush()

      expect(button('Войти')).toBeUndefined()
      expect(host?.querySelector('.detail__entry-note')).toBeNull()
      expect(text()).toContain('Онлайн-подключение недоступно')
    })
  })

  describe('a one-on-one session by a one-time link (FE-446)', () => {
    function request(overrides: Partial<OneOnOneRequestResponse> = {}): OneOnOneRequestResponse {
      return {
        id: 'r1',
        practice_id: 'p1',
        status: 'open',
        held_cents: 2500,
        ...overrides,
      } as OneOnOneRequestResponse
    }

    function answers(value: OneOnOneRequestResponse | null): void {
      vi.mocked(oneOnOneApi.getMyOneOnOneRequest).mockResolvedValue(value)
    }

    beforeEach(() => {
      practicesState.selected = practice({ practice_type: 'one_on_one', addressee_user_id: null })
    })

    it('holds the action until it knows whether a request is already there', async () => {
      vi.mocked(oneOnOneApi.getMyOneOnOneRequest).mockReturnValue(new Promise(() => {}))
      mount()
      await flush()

      const primary = host?.querySelector<HTMLButtonElement>('[data-testid="request-book"]')
      expect(primary?.disabled).toBe(true)
    })

    it('no request yet: offers to book, and the window it opens sends a request', async () => {
      mount()
      await vi.waitFor(() => expect(button('Записаться')?.disabled).toBe(false))
      expect(oneOnOneApi.getMyOneOnOneRequest).toHaveBeenCalledWith('p1')
      expect(button('Забронировать')).toBeUndefined()

      button('Записаться')?.click()

      await vi.waitFor(() => expect(document.body.textContent).toContain('Запрос на запись'))
    })

    it('a request that is open: waiting for the master, nothing to press', async () => {
      answers(request({ held_cents: 0 }))
      mount()

      await vi.waitFor(() => expect(text()).toContain('Запрос отправлен'))
      expect(text()).toContain('Мастер подтвердит запись, мы пришлём уведомление.')
      expect(text()).not.toContain('деньги вернутся на баланс')
      expect(button('Записаться')).toBeUndefined()
      expect(button('Забронировать')).toBeUndefined()
    })

    it('money held for the request: says it comes back on a refusal', async () => {
      answers(request({ held_cents: 2500 }))
      mount()

      await vi.waitFor(() =>
        expect(text()).toContain('Если запрос отклонят, деньги вернутся на баланс.'),
      )
    })

    it('a request still open at the start: says the time has passed', async () => {
      practicesState.selected = practice({
        practice_type: 'one_on_one',
        addressee_user_id: null,
        scheduled_at: new Date(NOW_MS - HOUR).toISOString(),
      })
      answers(request())
      mount()

      await vi.waitFor(() => expect(text()).toContain('Мастер не ответил до начала.'))
      expect(text()).not.toContain('Запрос отправлен')
    })

    it('no request and the start has passed: no action at all', async () => {
      practicesState.selected = practice({
        practice_type: 'one_on_one',
        addressee_user_id: null,
        scheduled_at: new Date(NOW_MS - HOUR).toISOString(),
      })
      mount()
      await vi.waitFor(() => expect(oneOnOneApi.getMyOneOnOneRequest).toHaveBeenCalled())
      await flush()

      expect(button('Записаться')).toBeUndefined()
      expect(button('Забронировать')).toBeUndefined()
      expect(text()).not.toContain('Запрос отправлен')
    })

    it('a paid session with payments off takes no new request', async () => {
      applyInstanceConfig({ options: { payments: 'false' } })
      onTestFinished(() => applyInstanceConfig(null))
      mount()

      await vi.waitFor(() => expect(host?.querySelector('.detail__booking-closed')).not.toBeNull())
      expect(button('Записаться')).toBeUndefined()
    })

    it('a read that failed: offers a retry, and the retry brings the action', async () => {
      vi.mocked(oneOnOneApi.getMyOneOnOneRequest).mockRejectedValue(new Error('offline'))
      mount()

      await vi.waitFor(() => expect(text()).toContain('Не удалось проверить ваш запрос'))
      expect(button('Записаться')).toBeUndefined()

      answers(null)
      button('Повторить')?.click()

      await vi.waitFor(() => expect(button('Записаться')?.disabled).toBe(false))
    })

    it('the person the session is for books it like any session', async () => {
      practicesState.selected = practice({
        practice_type: 'one_on_one',
        addressee_user_id: 'user_1',
      })
      mount()
      await flush()

      expect(button('Забронировать')).toBeDefined()
      expect(button('Записаться')).toBeUndefined()
      expect(oneOnOneApi.getMyOneOnOneRequest).not.toHaveBeenCalled()
    })

    it("somebody else's session offers nothing to book", async () => {
      practicesState.selected = practice({
        practice_type: 'one_on_one',
        addressee_user_id: 'user_2',
      })
      mount()
      await flush()

      expect(text()).toContain('Утренняя практика')
      expect(button('Забронировать')).toBeUndefined()
      expect(button('Записаться')).toBeUndefined()
      expect(oneOnOneApi.getMyOneOnOneRequest).not.toHaveBeenCalled()
    })

    it("somebody else's paid session with payments off shows no closed note either", async () => {
      applyInstanceConfig({ options: { payments: 'false' } })
      onTestFinished(() => applyInstanceConfig(null))
      practicesState.selected = practice({
        practice_type: 'one_on_one',
        addressee_user_id: 'user_2',
      })
      mount()
      await flush()

      expect(text()).toContain('Утренняя практика')
      expect(host?.querySelector('.detail__booking-closed')).toBeNull()
    })

    it('the curator of its school is not asked to request a seat', async () => {
      practicesState.selected = practice({
        practice_type: 'one_on_one',
        addressee_user_id: null,
        school_id: 'school_1',
      })
      schoolsHubState.mine = [school('school_1', 'curator')]
      mount()
      await flush()

      expect(button('Записаться')).toBeUndefined()
      expect(button('Забронировать')).toBeUndefined()
      expect(oneOnOneApi.getMyOneOnOneRequest).not.toHaveBeenCalled()
    })

    it('an ordinary practice never asks for a request', async () => {
      practicesState.selected = practice()
      mount()
      await flush()

      expect(button('Забронировать')).toBeDefined()
      expect(oneOnOneApi.getMyOneOnOneRequest).not.toHaveBeenCalled()
    })

    it('a booking that is already there wins over the request', async () => {
      bookingsState.bookings = [booking({ status: 'confirmed' })]
      answers(request({ status: 'accepted' }))
      mount()
      await flush()

      expect(text()).toContain('Вы записаны')
      expect(host?.querySelector('[data-testid="request-book"]')).toBeNull()
      expect(text()).not.toContain('Запрос отправлен')
    })

    it('a request already accepted on the first read: reads the practice and the bookings again', async () => {
      answers(request({ status: 'accepted' }))
      mount()

      await vi.waitFor(() => expect(fetchPractice).toHaveBeenCalledWith('p1'))
      // Once for the mount itself (B30), once for the decision.
      expect(refetchMyBookings).toHaveBeenCalledTimes(2)
    })

    it('the master answers while the screen is open: a return to the app picks it up', async () => {
      answers(request())
      mount()
      await vi.waitFor(() => expect(text()).toContain('Запрос отправлен'))
      expect(fetchPractice).not.toHaveBeenCalled()

      answers(request({ status: 'accepted' }))
      document.dispatchEvent(new Event('visibilitychange'))

      await vi.waitFor(() => expect(fetchPractice).toHaveBeenCalledWith('p1'))
    })

    it('a failed refresh keeps the answer on screen and says it may be old', async () => {
      answers(request())
      mount()
      await vi.waitFor(() => expect(text()).toContain('Запрос отправлен'))

      vi.mocked(oneOnOneApi.getMyOneOnOneRequest).mockRejectedValue(new Error('offline'))
      document.dispatchEvent(new Event('visibilitychange'))

      await vi.waitFor(() => expect(text()).toContain('Не удалось обновить'))
      expect(text()).toContain('Запрос отправлен')
    })

    it('the session closes under the open screen: asks again why', async () => {
      answers(request({ held_cents: 0 }))
      mount()
      await vi.waitFor(() => expect(text()).toContain('Запрос отправлен'))

      // The answer held here still says "open": neither screen is true until the new one lands.
      let answer: (value: OneOnOneRequestResponse) => void = () => {}
      vi.mocked(oneOnOneApi.getMyOneOnOneRequest).mockReturnValue(
        new Promise((resolve) => (answer = resolve)),
      )
      practicesState.selected = null
      practicesState.selectedError = 'Practice not found'
      practicesState.selectedGone = true
      await flush()
      expect(host?.querySelector('.detail__loader')).not.toBeNull()
      expect(text()).not.toContain('Страница недоступна')

      answer(request({ status: 'declined', held_cents: 0 }))

      await vi.waitFor(() => expect(text()).toContain('Приглашение отменено'))
    })

    describe('the master accepted and the session could not be read again', () => {
      it('offers a retry in place of the spinning button, and the retry finishes the job', async () => {
        let readOver: () => void = () => {}
        fetchPractice.mockReturnValue(new Promise<void>((resolve) => (readOver = resolve)))
        answers(request({ status: 'accepted' }))
        mount()
        await vi.waitFor(() => expect(fetchPractice).toHaveBeenCalled())
        await flush()
        expect(
          host?.querySelector<HTMLButtonElement>('[data-testid="request-book"]')?.disabled,
        ).toBe(true)
        expect(button('Повторить')).toBeUndefined()

        // The store keeps the shown practice when a refresh fails.
        readOver()
        await vi.waitFor(() =>
          expect(text()).toContain('Ответ на ваш запрос пришёл, но страница не обновилась'),
        )
        expect(host?.querySelector('[data-testid="request-book"]')).toBeNull()

        fetchPractice.mockImplementation(async () => {
          practicesState.selected = practice({
            practice_type: 'one_on_one',
            addressee_user_id: 'user_1',
          })
          bookingsState.bookings = [booking()]
        })
        button('Повторить')?.click()

        await vi.waitFor(() => expect(text()).toContain('Вы записаны'))
        expect(text()).not.toContain('страница не обновилась')
      })
    })

    describe('packages of sessions', () => {
      const buy = (): Element | null =>
        host?.querySelector('[data-testid="practice-buy-package"]') ?? null

      // FE-563: the page's own company queries are off once booked and share
      // their cache entries with the block's.
      it('on a booked session are offered once the company limit is used up', async () => {
        practicesState.selected = practice({ school_id: 's1' })
        bookingsState.bookings = [booking()]
        previewPurchase.mockResolvedValue({ company_school_id: null, package_id: null })
        getMyCompanySessions.mockResolvedValue([{ school_id: 's1', session_limit: 3 }])
        mount()
        await vi.waitFor(() => expect(buy()).not.toBeNull())
      })

      it('on a booked session are not offered as a first purchase', async () => {
        practicesState.selected = practice()
        bookingsState.bookings = [booking()]
        mount()
        await vi.waitFor(() => expect(previewPurchase).toHaveBeenCalled())
        for (let i = 0; i < 10; i++) await nextTick()
        expect(buy()).toBeNull()
      })

      it.each([
        ['before the request is sent', null, 'Записаться'],
        ['while the master decides', request(), 'Запрос отправлен'],
      ])('are not sold to the holder of the link %s', async (_when, value, shown) => {
        // An ordinary practice first: the block has its answers and draws the offer.
        practicesState.selected = practice()
        mount()
        await vi.waitFor(() => expect(buy()).not.toBeNull())

        answers(value)
        practicesState.selected = practice({ practice_type: 'one_on_one', addressee_user_id: null })

        await vi.waitFor(() => expect(text()).toContain(shown))
        expect(buy()).toBeNull()
      })

      it('are sold to the person once the session is theirs', async () => {
        practicesState.selected = practice({
          practice_type: 'one_on_one',
          addressee_user_id: 'user_1',
        })
        mount()

        await vi.waitFor(() => expect(buy()).not.toBeNull())
      })
    })

    describe('the session closed to the person', () => {
      beforeEach(() => {
        practicesState.selected = null
        practicesState.selectedError = 'Practice not found'
        practicesState.selectedGone = true
      })

      it.each([
        ['no request of the viewer', () => Promise.resolve(null)],
        ['a request that is still open', () => Promise.resolve(request())],
        ['the reason could not be read', () => Promise.reject(new Error('offline'))],
      ])('%s: a return to the app keeps the screen, no loader', async (_what, first) => {
        const read = vi.mocked(oneOnOneApi.getMyOneOnOneRequest)
        read.mockImplementation(first)
        mount()
        await vi.waitFor(() => expect(text()).toContain('Страница недоступна'))

        read.mockClear().mockReturnValue(new Promise(() => {}))
        document.dispatchEvent(new Event('visibilitychange'))
        // The background read has to be in flight for the absence below to mean anything.
        await vi.waitFor(() => expect(read).toHaveBeenCalled())
        await flush()

        expect(host?.querySelector('.detail__loader')).toBeNull()
        expect(text()).toContain('Страница недоступна')
      })

      it('closed again before the first answer: the loader waits for the second', async () => {
        const read = vi.mocked(oneOnOneApi.getMyOneOnOneRequest)
        const hold = (): ((value: OneOnOneRequestResponse) => void) => {
          let answer: (value: OneOnOneRequestResponse) => void = () => {}
          read.mockReturnValue(new Promise((resolve) => (answer = resolve)))
          return (value) => answer(value)
        }
        const show = async (open: boolean): Promise<void> => {
          practicesState.selected = open
            ? practice({ practice_type: 'one_on_one', addressee_user_id: null })
            : null
          practicesState.selectedError = open ? null : 'Practice not found'
          practicesState.selectedGone = !open
          await flush()
        }
        await show(true)
        answers(request())
        mount()
        await vi.waitFor(() => expect(text()).toContain('Запрос отправлен'))

        const first = hold()
        await show(false)
        await show(true)
        const second = hold()
        await show(false)

        first(request())
        await new Promise((resolve) => setTimeout(resolve, 0))
        await flush()
        expect(host?.querySelector('.detail__loader')).not.toBeNull()
        expect(text()).not.toContain('Страница недоступна')

        second(request({ status: 'declined', held_cents: 0 }))
        await vi.waitFor(() => expect(text()).toContain('Приглашение отменено'))
      })

      it('keeps the loader until the reason has answered', async () => {
        vi.mocked(oneOnOneApi.getMyOneOnOneRequest).mockReturnValue(new Promise(() => {}))
        mount()
        await flush()

        expect(host?.querySelector('.detail__loader')).not.toBeNull()
        expect(text()).not.toContain('Страница недоступна')
      })

      it.each([
        ['declined', 'Приглашение отменено', 'Записаться по этому приглашению больше нельзя.'],
        ['expired', 'Запрос истёк', 'Мастер не ответил до начала.'],
        ['cancelled', 'Запись отменена', 'Встречу отменили.'],
      ] as const)('%s: says so', async (status, title, body) => {
        answers(request({ status, held_cents: 0 }))
        mount()

        await vi.waitFor(() => expect(text()).toContain(title))
        expect(text()).toContain(body)
        expect(text()).not.toContain('Страница недоступна')
        expect(text()).not.toContain('Деньги вернулись на баланс')
      })

      it('money was held: says it is back on the balance', async () => {
        answers(request({ status: 'declined', held_cents: 2500 }))
        mount()

        await vi.waitFor(() => expect(text()).toContain('Деньги вернулись на баланс.'))
      })

      it('the back button leaves the screen', async () => {
        answers(request({ status: 'declined' }))
        mount()
        await vi.waitFor(() => expect(text()).toContain('Приглашение отменено'))

        window.history.replaceState({ back: '/x' }, '')
        onTestFinished(() => window.history.replaceState(null, ''))
        button('Назад')?.click()

        expect(back).toHaveBeenCalled()
      })

      it.each([
        ['no request of the viewer', null],
        ['a request that is still open', request()],
      ])('%s: the ordinary unavailable screen', async (_what, value) => {
        answers(value)
        mount()

        await vi.waitFor(() => expect(text()).toContain('Страница недоступна'))
        expect(text()).not.toContain('Приглашение отменено')
      })

      it('the reason could not be read: the ordinary unavailable screen', async () => {
        vi.mocked(oneOnOneApi.getMyOneOnOneRequest).mockRejectedValue(new Error('offline'))
        mount()

        await vi.waitFor(() => expect(text()).toContain('Страница недоступна'))
      })
    })
  })

  describe('cancelling a booking', () => {
    it('offers cancel for a confirmed booking on a future practice', async () => {
      bookingsState.bookings = [booking({ status: 'confirmed' })]
      mount()
      await flush()

      expect(button('Отменить бронирование')).toBeDefined()
    })

    it('does NOT offer cancel once the practice has ENDED', async () => {
      // G4 (PracticeDetailView.vue:~267-272): the backend keeps a booking
      // confirmed until the lifecycle worker finalizes it, so status alone would
      // dangle the cancel CTA (i18n:user.screens.practiceDetail.cancelBooking)
      // on a practice that is already over.
      const ended = new Date(NOW_MS - 3 * HOUR).toISOString()
      practicesState.selected = practice({ scheduled_at: ended, duration_minutes: 60 })
      // The nested summary moves too -- hasEnded reads THAT, not the store's.
      bookingsState.bookings = [
        booking({ status: 'confirmed' }, { scheduled_at: ended, duration_minutes: 60 }),
      ]
      mount()
      await flush()

      expect(button('Отменить бронирование')).toBeUndefined()
    })

    // FE-470: the red button only asks. The request leaves after the person
    // confirms in the dialog (teleported to <body>, so it is queried there).
    it('the cancel button asks first and sends nothing', async () => {
      bookingsState.bookings = [booking({ status: 'confirmed' })]
      mount()
      await flush()

      button('Отменить бронирование')?.click()
      await flush()

      expect(dialog()?.textContent).toContain('Отменить бронирование?')
      expect(cancelBooking).not.toHaveBeenCalled()
    })

    it('a paid booking: the question names the refund rule before the cancel', async () => {
      bookingsState.bookings = [booking({ status: 'confirmed' })]
      mount()
      await flush()

      button('Отменить бронирование')?.click()
      await flush()

      expect(dialog()?.textContent).toContain('При поздней отмене оплата не вернётся')
    })

    it('a free booking: the question says nothing about money', async () => {
      practicesState.selected = practice({ is_free: true, price_cents: 0 })
      bookingsState.bookings = [booking({ status: 'confirmed' })]
      mount()
      await flush()

      button('Отменить бронирование')?.click()
      await flush()

      expect(dialog()?.textContent).toContain('Место освободится для других')
      expect(dialog()?.textContent).not.toContain('оплат')
    })

    it('payments off: a paid booking still hears the refund rule (paid before the switch)', async () => {
      applyInstanceConfig({ options: { payments: 'false' } })
      onTestFinished(() => applyInstanceConfig(null))
      practicesState.selected = practice({ is_free: false, price_cents: 2500 })
      bookingsState.bookings = [booking({ status: 'confirmed' })]
      mount()
      await flush()

      button('Отменить бронирование')?.click()
      await flush()

      expect(dialog()?.textContent).toContain('При поздней отмене оплата не вернётся')
    })

    it('a booking a company paid: the question names no payment', async () => {
      practicesState.selected = practice({ is_free: false, price_cents: 2500 })
      bookingsState.bookings = [booking({ status: 'confirmed', company_school_id: 's1' })]
      mount()
      await flush()

      button('Отменить бронирование')?.click()
      await flush()

      expect(dialog()?.textContent).toContain('Место освободится для других')
      expect(dialog()?.textContent).not.toContain('оплат')
    })

    it.each([
      ['left the list', (): BookingWithPracticeResponse[] => []],
      ['is cancelled already', () => [booking({ status: 'cancelled' })]],
    ])(
      'the booking %s while the question was open: the confirm closes it, sends nothing',
      async (_, after) => {
        bookingsState.bookings = [booking({ status: 'confirmed' })]
        mount()
        await flush()

        button('Отменить бронирование')?.click()
        await flush()
        bookingsState.bookings = after()
        await flush()
        dialogButton('Отменить бронирование')?.click()
        await flush()

        expect(cancelBooking).not.toHaveBeenCalled()
        expect(dialog()).toBeNull()
      },
    )

    it('«Не отменять» closes the question and keeps the booking', async () => {
      bookingsState.bookings = [booking({ status: 'confirmed' })]
      mount()
      await flush()

      button('Отменить бронирование')?.click()
      await flush()
      dialogButton('Не отменять')?.click()
      await flush()

      expect(dialog()).toBeNull()
      expect(cancelBooking).not.toHaveBeenCalled()
    })

    it('cancels through the cancel mutation after the confirm and reports success', async () => {
      bookingsState.bookings = [booking({ id: 'b7', status: 'confirmed' })]
      mount()
      await flush()

      await confirmCancel()

      expect(cancelBooking).toHaveBeenCalledWith({ bookingId: 'b7', practiceId: 'p1' })
      expect(toastSuccess).toHaveBeenCalledWith('Бронирование отменено')
      expect(dialog()).toBeNull()
    })

    it("surfaces the server's REAL error and does NOT claim success", async () => {
      // The mutation rejects with the API error and raises no toast itself;
      // the screen maps the code to its catalog phrase
      // (i18n:errors.practice_completed). Swallowing this would tell a user
      // their money-back cancel worked when it did not.
      cancelBooking.mockRejectedValue(
        new ApiResponseError(400, 'practice completed', 'practice_completed'),
      )
      bookingsState.bookings = [booking({ status: 'confirmed' })]
      mount()
      await flush()

      await confirmCancel()

      expect(toastError).toHaveBeenCalledWith(
        'Эта практика уже завершена — отменить бронирование нельзя',
      )
      expect(toastSuccess).not.toHaveBeenCalled()
      expect(dialog()).toBeNull()
    })

    it('an unmapped error code falls back to the generic cancel message', async () => {
      // 'cancel_window_closed' is not a real backend code, so the catalog has
      // no phrase for it and the call site's own fallback
      // (i18n:storeErrors.bookings.cancel) is shown.
      cancelBooking.mockRejectedValue(
        new ApiResponseError(400, 'Too close to start time', 'cancel_window_closed'),
      )
      bookingsState.bookings = [booking({ status: 'confirmed' })]
      mount()
      await flush()

      await confirmCancel()

      expect(toastError).toHaveBeenCalledWith('Не удалось отменить бронирование')
      expect(toastSuccess).not.toHaveBeenCalled()
    })

    it('a non-API error falls back to the generic cancel message', async () => {
      cancelBooking.mockRejectedValue(new Error('boom'))
      bookingsState.bookings = [booking({ status: 'confirmed' })]
      mount()
      await flush()

      await confirmCancel()

      expect(toastError).toHaveBeenCalledWith('Не удалось отменить бронирование')
      expect(toastSuccess).not.toHaveBeenCalled()
    })

    it('does NOT double-cancel when the confirm is hit twice in flight', async () => {
      let resolve!: (v: undefined) => void
      cancelBooking.mockReturnValue(
        new Promise((r) => {
          resolve = r
        }),
      )
      bookingsState.bookings = [booking({ status: 'confirmed' })]
      mount()
      await flush()

      button('Отменить бронирование')?.click()
      await flush()
      dialogButton('Отменить бронирование')?.click()
      await nextTick()
      dialogButton('Отменить бронирование')?.click()
      await nextTick()

      expect(cancelBooking).toHaveBeenCalledTimes(1)

      resolve(undefined)
      await flush()
    })
  })

  describe('watch recording (REC-1)', () => {
    // A confirmed/attended/no_show booking on a practice that ended 3 hours
    // ago -- past hasEnded() in every case, so refreshRecording's own gate
    // always calls through to the mocked API.
    const ended = new Date(NOW_MS - 3 * HOUR).toISOString()

    it('status=available renders the button, opens the URL via platform.openLink', async () => {
      getBookingRecording.mockResolvedValue({
        status: 'available',
        url: 'https://calls.example.test/rec/share/abc?pwd=xyz',
      })
      practicesState.selected = practice({ scheduled_at: ended, duration_minutes: 60 })
      // has_feedback: true -- an attended booking still inside the feedback
      // window would show THAT button instead (recording sits after it in
      // the ladder on purpose); already-left feedback isolates this case.
      bookingsState.bookings = [
        booking(
          { id: 'b1', status: 'attended', has_feedback: true },
          { scheduled_at: ended, duration_minutes: 60 },
        ),
      ]
      mount()
      await flush()

      expect(getBookingRecording).toHaveBeenCalledWith('b1')
      const btn = button('Посмотреть запись')
      expect(btn).toBeDefined()

      btn?.click()
      await flush()
      expect(openLink).toHaveBeenCalledWith('https://calls.example.test/rec/share/abc?pwd=xyz')
    })

    it('a no_show booking gets the SAME button as attended -- entitlement is the booking', async () => {
      getBookingRecording.mockResolvedValue({
        status: 'available',
        url: 'https://calls.example.test/rec/x',
      })
      practicesState.selected = practice({ scheduled_at: ended, duration_minutes: 60 })
      bookingsState.bookings = [
        booking({ id: 'b1', status: 'no_show' }, { scheduled_at: ended, duration_minutes: 60 }),
      ]
      mount()
      await flush()

      expect(button('Посмотреть запись')).toBeDefined()
    })

    it('status=unavailable renders no button at all', async () => {
      getBookingRecording.mockResolvedValue({ status: 'unavailable', url: null })
      practicesState.selected = practice({ scheduled_at: ended, duration_minutes: 60 })
      bookingsState.bookings = [
        booking({ id: 'b1', status: 'attended' }, { scheduled_at: ended, duration_minutes: 60 }),
      ]
      mount()
      await flush()

      expect(button('Посмотреть запись')).toBeUndefined()
    })

    it('status=error renders no button either -- owner ruling: error reads exactly like unavailable', async () => {
      getBookingRecording.mockResolvedValue({ status: 'error', url: null })
      practicesState.selected = practice({ scheduled_at: ended, duration_minutes: 60 })
      bookingsState.bookings = [
        booking({ id: 'b1', status: 'attended' }, { scheduled_at: ended, duration_minutes: 60 }),
      ]
      mount()
      await flush()

      expect(button('Посмотреть запись')).toBeUndefined()
    })

    it('a rejected request (network/auth failure) also renders no button, never a toast', async () => {
      getBookingRecording.mockRejectedValue(new Error('network down'))
      practicesState.selected = practice({ scheduled_at: ended, duration_minutes: 60 })
      bookingsState.bookings = [
        booking({ id: 'b1', status: 'attended' }, { scheduled_at: ended, duration_minutes: 60 }),
      ]
      mount()
      await flush()

      expect(button('Посмотреть запись')).toBeUndefined()
      expect(toastError).not.toHaveBeenCalled()
    })

    it('never calls the API for a booking that has not ended yet', async () => {
      // hasEnded() gates the CALL, not just the render -- a premature call
      // would be wasted (the backend 404s), and the button must not appear
      // even if a stale mock were left resolving 'available'.
      getBookingRecording.mockResolvedValue({
        status: 'available',
        url: 'https://calls.example.test/rec/x',
      })
      bookingsState.bookings = [booking({ id: 'b1', status: 'confirmed' })]
      mount()
      await flush()

      expect(getBookingRecording).not.toHaveBeenCalled()
      expect(button('Посмотреть запись')).toBeUndefined()
    })

    it('a CONFIRMED booking past its practice (attendance still pending) still qualifies', async () => {
      // Owner ruling: entitlement is the booking, not the attendance
      // verdict -- confirmed-and-ended (the report still pending) must not
      // be treated as ineligible just because attended/no_show isn't decided.
      getBookingRecording.mockResolvedValue({
        status: 'available',
        url: 'https://calls.example.test/rec/x',
      })
      practicesState.selected = practice({ scheduled_at: ended, duration_minutes: 60 })
      bookingsState.bookings = [
        booking({ id: 'b1', status: 'confirmed' }, { scheduled_at: ended, duration_minutes: 60 }),
      ]
      mount()
      await flush()

      expect(getBookingRecording).toHaveBeenCalledWith('b1')
      expect(button('Посмотреть запись')).toBeDefined()
    })

    it('FE-157: a slow link for a superseded booking is dropped, not shown', async () => {
      let resolveOld!: (v: { status: string; url: string }) => void
      getBookingRecording.mockReturnValueOnce(
        new Promise((r) => {
          resolveOld = r
        }),
      )
      practicesState.selected = practice({ scheduled_at: ended, duration_minutes: 60 })
      bookingsState.bookings = [
        booking({ id: 'b1', status: 'confirmed' }, { scheduled_at: ended, duration_minutes: 60 }),
      ]
      mount()
      await flush()
      expect(getBookingRecording).toHaveBeenCalledWith('b1')

      // The booking is cancelled meanwhile: the watcher resets the link and
      // the (still pending) answer for b1 must not resurrect it.
      bookingsState.bookings = [
        booking({ id: 'b1', status: 'cancelled' }, { scheduled_at: ended, duration_minutes: 60 }),
      ]
      await flush()
      resolveOld({ status: 'available', url: 'https://calls.example.test/rec/old' })
      await flush()

      expect(button('Посмотреть запись')).toBeUndefined()
    })

    it('a CANCELLED booking never qualifies, even past end', async () => {
      getBookingRecording.mockResolvedValue({
        status: 'available',
        url: 'https://calls.example.test/rec/x',
      })
      practicesState.selected = practice({ scheduled_at: ended, duration_minutes: 60 })
      bookingsState.bookings = [
        booking({ id: 'b1', status: 'cancelled' }, { scheduled_at: ended, duration_minutes: 60 }),
      ]
      mount()
      await flush()

      expect(getBookingRecording).not.toHaveBeenCalled()
      expect(button('Посмотреть запись')).toBeUndefined()
    })
  })

  describe('manage kebab (BE-63: the master or the school curator)', () => {
    async function openAndEdit(): Promise<void> {
      byAria('Меню')?.click()
      await flush()
      byAria('Редактировать')?.click()
      await flush()
    }

    it('the practice OWNER in the master role gets «Редактировать» -> the master edit screen', async () => {
      authState.user = { id: 'master_1' }
      authState.role = 'master'
      practicesState.selected = practice({ master_id: 'master_1' })
      mount()
      await flush()

      await openAndEdit()

      expect(push).toHaveBeenCalledWith({
        name: 'master-practice-edit',
        params: { id: 'p1' },
      })
    })

    it("the CURATOR of the practice's school gets it too (BE-63)", async () => {
      // A curator-created practice (master_id is the school's master, the
      // school rides school_id) seen by its curator: the manager rule
      // is master OR curator-of-school, so the kebab shows for both.
      practicesState.selected = practice({ school_id: 'sc1' })
      authState.user = { id: 'curator_1' }
      authState.role = 'master'
      schoolsHubState.mine = [school('sc1', 'curator')]
      mount()
      await flush()

      await openAndEdit()

      expect(push).toHaveBeenCalledWith({
        name: 'master-practice-edit',
        params: { id: 'p1' },
      })
    })

    it('a MASTER MEMBER of the school is not its curator -- no kebab', async () => {
      practicesState.selected = practice({ school_id: 'sc1' })
      authState.user = { id: 'member_1' }
      authState.role = 'master'
      schoolsHubState.mine = [school('sc1', 'master')]
      mount()
      await flush()

      expect(byAria('Меню')).toBeNull()
      expect(push).not.toHaveBeenCalled()
    })

    it('a curator of ANOTHER school gets no kebab', async () => {
      practicesState.selected = practice({ school_id: 'sc1' })
      authState.user = { id: 'curator_1' }
      authState.role = 'master'
      schoolsHubState.mine = [school('sc2', 'curator')]
      mount()
      await flush()

      expect(byAria('Меню')).toBeNull()
    })

    it('no kebab on a finished practice (editable statuses only)', async () => {
      authState.user = { id: 'master_1' }
      authState.role = 'master'
      practicesState.selected = practice({ master_id: 'master_1', status: 'completed' })
      mount()
      await flush()

      expect(byAria('Меню')).toBeNull()
    })

    it('no kebab outside the master role (roleGuard would bounce silently)', async () => {
      // The owner IS this practice's master, but the session browses in the
      // user role: pushing to a /master route answers with a redirect to
      // /user/dashboard, so the entry must not dangle.
      authState.user = { id: 'master_1' }
      practicesState.selected = practice({ master_id: 'master_1' })
      mount()
      await flush()

      expect(byAria('Меню')).toBeNull()
    })

    it('a stranger on a school practice: no kebab, the booking ladder intact', async () => {
      practicesState.selected = practice({ school_id: 'sc1' })
      schoolsHubState.mine = [school('sc1', 'student')]
      mount()
      await flush()

      expect(byAria('Меню')).toBeNull()
      expect(button('Забронировать')).toBeDefined()
    })
  })

  describe('no-show reflection (BE-108)', () => {
    const ended = new Date(NOW_MS - 3 * HOUR).toISOString()
    const LABEL = 'Поделиться, как вы'

    function endedPractice(): void {
      practicesState.selected = practice({ scheduled_at: ended, duration_minutes: 60 })
    }

    function allLabels(): string[] {
      return Array.from(host?.querySelectorAll('button') ?? []).map(
        (b) => b.textContent?.trim() ?? '',
      )
    }

    it('a no_show booking without a reflection is offered «Поделиться, как вы»', async () => {
      endedPractice()
      bookingsState.bookings = [
        booking({ status: 'no_show', has_reflection: false }, { scheduled_at: ended }),
      ]
      mount()
      await flush()

      expect(button(LABEL)).toBeDefined()
      expect(button(LABEL)?.className).toContain('secondary')
    })

    it('the server flag hides it -- has_reflection drops the button', async () => {
      // Positive half first (SC-15): the same booking IS a no_show and the screen
      // rendered -- the status row says so.
      endedPractice()
      bookingsState.bookings = [
        booking({ status: 'no_show', has_reflection: true }, { scheduled_at: ended }),
      ]
      mount()
      await flush()

      expect(text()).toContain('Вы не пришли')
      expect(button(LABEL)).toBeUndefined()
    })

    it.each(['confirmed', 'pending', 'attended', 'cancelled'] as const)(
      'a %s booking is never offered a reflection',
      async (status) => {
        endedPractice()
        bookingsState.bookings = [
          booking({ status, has_reflection: false }, { scheduled_at: ended }),
        ]
        mount()
        await flush()

        expect(button(LABEL)).toBeUndefined()
      },
    )

    it('no booking at all -- no reflection', async () => {
      endedPractice()
      bookingsState.bookings = []
      mount()
      await flush()

      expect(host?.querySelector('.detail')).not.toBeNull()
      expect(button(LABEL)).toBeUndefined()
    })

    it('reads the no_show booking, not a cancelled earlier one of the same practice', async () => {
      // `myBooking` is the first in list order -- here the cancelled one. The
      // button reads `myAnyBooking`, which falls back to the latest.
      endedPractice()
      bookingsState.bookings = [
        booking(
          { id: 'b0', status: 'cancelled', created_at: '2026-06-01T00:00:00Z' },
          { scheduled_at: ended },
        ),
        booking(
          { id: 'b1', status: 'no_show', created_at: '2026-07-01T00:00:00Z' },
          { scheduled_at: ended },
        ),
      ]
      mount()
      await flush()

      expect(button(LABEL)).toBeDefined()
    })

    it('with a recording, BOTH buttons show -- the recording first', async () => {
      getBookingRecording.mockResolvedValue({
        status: 'available',
        url: 'https://calls.example.test/rec/x',
      })
      endedPractice()
      bookingsState.bookings = [
        booking({ id: 'b1', status: 'no_show', has_reflection: false }, { scheduled_at: ended }),
      ]
      mount()
      await flush()

      const labels = allLabels()
      const rec = labels.indexOf('Посмотреть запись')
      const refl = labels.indexOf(LABEL)
      expect(rec).toBeGreaterThanOrEqual(0)
      expect(refl).toBeGreaterThan(rec)
    })

    it('navigates to the reflection screen for THIS practice', async () => {
      practicesState.selected = practice({ id: 'p42', scheduled_at: ended, duration_minutes: 60 })
      bookingsState.bookings = [
        booking({ practice_id: 'p42', status: 'no_show' }, { id: 'p42', scheduled_at: ended }),
      ]
      mount()
      await flush()

      button(LABEL)?.click()
      await flush()

      expect(push).toHaveBeenCalledWith({ name: 'user-reflection', params: { practiceId: 'p42' } })
    })
  })

  // NOT COVERED, deliberately -- two limits of this file's seams, stated rather
  // than faked:
  //
  // 1. The F-01 route-reuse watch (PracticeDetailView.vue:~350-360): Vue Router
  //    reuses this instance between practices, so onMounted does not re-fire and
  //    a watch on route.params.id re-fetches. `useRoute` is mocked as a PLAIN
  //    object (velo-idiom §6 -- never build a real router), and a plain object
  //    cannot notify Vue, so the watch never fires here. Any test of it would be
  //    asserting the mock's own mutation. Covering it needs a real router, which
  //    this repo's idiom rules out; it belongs to whatever exercises routing.
  //
  // 2. The 60s clock tick (PracticeDetailView.vue:~76): every time-gated state
  //    IS covered above, but by fixtures placed relative to a frozen instant --
  //    not by advancing the interval. The tick itself (button appears live when
  //    the start time passes) would need fake timers driving setInterval AND a
  //    reactive store seam; the stores here are plain mocks read at mount, so
  //    post-mount re-renders are not reachable. The computeds are proven; the
  //    tick that re-runs them is not.
})

// FE-425: a link may open this screen alone at a computer (no tab bar); a new
// tab from a letter has nothing behind it.
it.each([
  ['alone with nothing behind it, leads home', true, null, 'home'],
  ['alone with a screen behind it, goes there', true, { back: '/x' }, 'back'],
  ['not alone with nothing behind it, leads home (FE-467)', false, null, 'home'],
  ['not alone with a screen behind it, goes there', false, { back: '/x' }, 'back'],
] as const)('back: %s', async (_what, alone, state, goes) => {
  window.history.replaceState(state, '')
  current.value.meta = { alone }
  mount()
  await flush()
  back.mockClear()
  replace.mockClear()

  document.querySelector<HTMLButtonElement>('.v-back')?.click()

  expect(replace.mock.calls).toEqual(goes === 'home' ? [[{ name: 'user-dashboard' }]] : [])
  expect(back).toHaveBeenCalledTimes(goes === 'back' ? 1 : 0)
  current.value.meta = {}
  window.history.replaceState(null, '')
})

describe('PracticeDetailView · back from a top-up made for this session (FE-561)', () => {
  const paid = { is_free: false, price_cents: 2500 }

  beforeEach(() => {
    // What the top-up credited covers the price.
    authState.user = { id: 'user_1', balance_cents: 2500 }
  })

  function credited(practiceId = 'p1', overrides: Partial<BookingTopup> = {}): void {
    saveBookingTopup('user_1', {
      practiceId,
      waitlistId: null,
      invoiceId: 'inv-1',
      amountCents: 2500,
      credited: true,
      autoReturn: true,
      ...overrides,
    })
  }

  async function open(): Promise<void> {
    openPractice.mockResolvedValue(undefined)
    mount()
    for (let i = 0; i < 10; i++) await nextTick()
  }

  const popup = (): Element | null =>
    document.body.querySelector('[data-testid="booking-topped-up"]')

  it('opens the confirmation and says the money arrived and nothing is booked yet', async () => {
    practicesState.selected = practice(paid)
    credited()
    await open()

    expect(popup()?.textContent).toContain('25,00')
    expect(popup()?.textContent).toContain('Вы ещё не записаны — подтвердите запись')
    expect(readBookingTopup('user_1')).toBeNull()
  })

  it('a session booked already is just shown', async () => {
    practicesState.selected = practice({ ...paid, is_booked: true })
    credited()
    await open()

    expect(popup()).toBeNull()
    expect(toastInfo).not.toHaveBeenCalled()
    expect(readBookingTopup('user_1')).toBeNull()
  })

  it('a session that has filled up says so, and where the money is', async () => {
    practicesState.selected = practice({ ...paid, current_participants: 10 })
    credited()
    await open()

    expect(popup()).toBeNull()
    expect(text()).toContain('Деньги зачислены и остаются на вашем балансе')
  })

  it('a session that can no longer be booked says so in a toast', async () => {
    practicesState.selected = practice({ ...paid, scheduled_at: '2026-07-20T11:00:00Z' })
    credited()
    await open()

    expect(popup()).toBeNull()
    expect(toastInfo).toHaveBeenCalledWith(expect.stringContaining('Записаться уже нельзя'))
  })

  it('a session that was cancelled meanwhile opens no confirmation', async () => {
    practicesState.selected = practice({ ...paid, status: 'cancelled' })
    credited()
    await open()

    expect(popup()).toBeNull()
    expect(toastInfo).toHaveBeenCalledWith(expect.stringContaining('Записаться уже нельзя'))
  })

  it('a one-on-one session waits for the request read, then offers the request', async () => {
    let answer: (request: null) => void = () => {}
    vi.mocked(oneOnOneApi.getMyOneOnOneRequest).mockReturnValue(
      new Promise((resolve) => {
        answer = resolve
      }),
    )
    practicesState.selected = practice({ ...paid, practice_type: 'one_on_one' })
    credited()
    await open()
    expect(popup()).toBeNull()
    expect(toastInfo).not.toHaveBeenCalled()

    answer(null)
    await new Promise((resolve) => setTimeout(resolve, 0))
    for (let i = 0; i < 10; i++) await nextTick()

    expect(popup()?.textContent).toContain('Заявка ещё не отправлена')
  })

  it('a failed request read decides nothing and keeps the top-up', async () => {
    vi.mocked(oneOnOneApi.getMyOneOnOneRequest).mockRejectedValue(new TypeError('net'))
    practicesState.selected = practice({ ...paid, practice_type: 'one_on_one' })
    credited()
    await open()
    await new Promise((resolve) => setTimeout(resolve, 0))
    for (let i = 0; i < 10; i++) await nextTick()

    expect(toastInfo).not.toHaveBeenCalled()
    expect(readBookingTopup('user_1')).not.toBeNull()
  })

  it.each([
    ['not credited yet', { credited: false }],
    ['made for a freed spot', { waitlistId: 'w1' }],
  ])('a top-up %s opens nothing here', async (_what, overrides) => {
    practicesState.selected = practice(paid)
    credited('p1', overrides)
    await open()

    expect(popup()).toBeNull()
    expect(readBookingTopup('user_1')).not.toBeNull()
  })

  async function settle(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 0))
    for (let i = 0; i < 10; i++) await nextTick()
  }

  const inBody = (label: string): HTMLButtonElement | undefined =>
    Array.from(document.body.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === label,
    )

  it.each([
    ['payments were switched off meanwhile', false],
    ['the viewer has missed it', true],
  ])('no confirmation when %s', async (_what, missed) => {
    if (missed) bookingsState.bookings = [booking({ status: 'no_show' })]
    else {
      applyInstanceConfig({ options: { payments: 'false' } })
      onTestFinished(() => applyInstanceConfig(null))
    }
    practicesState.selected = practice(paid)
    credited()
    await open()

    expect(popup()).toBeNull()
    expect(toastInfo).toHaveBeenCalledWith(expect.stringContaining('Записаться уже нельзя'))
  })

  it('the next opening of the confirmation says nothing of the old top-up', async () => {
    practicesState.selected = practice(paid)
    credited()
    await open()
    expect(popup()).not.toBeNull()

    inBody('Отмена')?.click()
    await settle()
    button('Забронировать')?.click()
    await settle()

    expect(inBody('Оплатить')).toBeDefined()
    expect(popup()).toBeNull()
  })

  it('a later race for the last spot is told in the usual words', async () => {
    practicesState.selected = practice({ ...paid, current_participants: 10 })
    credited()
    await open()
    expect(text()).toContain('Деньги зачислены и остаются на вашем балансе')
    button('Закрыть')?.click()

    // A spot frees up, and is taken again while the person confirms.
    practicesState.selected = practice(paid)
    await settle()
    purchaseBooking
      .mockReset()
      .mockRejectedValue(new ApiResponseError(409, 'full', 'practice_full'))
    button('Забронировать')?.click()
    await settle()
    inBody('Оплатить')?.click()
    await settle()

    expect(text()).toContain('Места закончились')
    expect(text()).not.toContain('Деньги зачислены')
  })

  it('a request already with the master is not called closed', async () => {
    vi.mocked(oneOnOneApi.getMyOneOnOneRequest).mockResolvedValue({
      id: 'r1',
      practice_id: 'p1',
      user_id: 'user_1',
      user_name: 'Ada',
      status: 'open',
      held_cents: 2500,
      created_at: '2026-07-01T00:00:00Z',
      decided_at: null,
    })
    practicesState.selected = practice({ ...paid, practice_type: 'one_on_one' })
    credited()
    await open()
    await settle()

    expect(popup()).toBeNull()
    expect(toastInfo).not.toHaveBeenCalled()
    expect(readBookingTopup('user_1')).toBeNull()
  })

  it('a one-on-one session that has started takes no request', async () => {
    practicesState.selected = practice({
      ...paid,
      practice_type: 'one_on_one',
      scheduled_at: '2026-07-20T11:00:00Z',
    })
    credited()
    await open()
    await settle()

    expect(popup()).toBeNull()
    expect(toastInfo).toHaveBeenCalledWith(expect.stringContaining('Записаться уже нельзя'))
  })

  it('a session that cannot be read any more says the money stays and forgets the top-up', async () => {
    practicesState.selected = null
    practicesState.selectedGone = true
    credited()
    await open()

    expect(toastInfo).toHaveBeenCalledWith(expect.stringContaining('Записаться уже нельзя'))
    expect(readBookingTopup('user_1')).toBeNull()
  })

  it('a session that did not load for now keeps the top-up', async () => {
    practicesState.selected = null
    practicesState.selectedError = 'Нет связи'
    credited()
    await open()

    expect(toastInfo).not.toHaveBeenCalled()
    expect(readBookingTopup('user_1')).not.toBeNull()
  })

  it('the top-up of another session outlives this one being gone', async () => {
    practicesState.selected = null
    practicesState.selectedGone = true
    credited('p2')
    await open()

    expect(toastInfo).not.toHaveBeenCalled()
    expect(readBookingTopup('user_1')).not.toBeNull()
  })

  it('a top-up for another session opens nothing here', async () => {
    practicesState.selected = practice(paid)
    credited('p2')
    await open()

    expect(popup()).toBeNull()
    expect(readBookingTopup('user_1')).not.toBeNull()
  })
})
