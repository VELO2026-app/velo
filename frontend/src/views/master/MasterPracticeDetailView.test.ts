// =============================================================================
// VELO Frontend -- MasterPracticeDetailView Screen Tests
// =============================================================================
//
// The master's «…» menu fires the two actions on this screen that CANNOT be
// walked back: cancelPractice (POST /practices/{id}/cancel -- the backend
// refunds every confirmed booking atomically; there is no un-refund endpoint)
// and deletePractice (DELETE -- soft-delete to status=deleted, no inverse
// wired to the client). Everything a bug here costs is somebody else's money or
// somebody else's practice, so the assertions that earn their keep are:
//
//   1. WHICH endpoint the destructive item hits. openDestructive branches on
//      isDraft ALONE (.vue:533-536): a draft deletes, anything else cancels.
//      Invert that branch and either a real scheduled practice is soft-deleted
//      with its participants still holding paid bookings, or a never-published
//      draft runs a refund sweep over bookings that do not exist. Both are
//      asserted in BOTH directions (the endpoint that must fire, and the one
//      that must NOT).
//   2. WITH WHAT ARGS. cancelPractice's `scope` decides whether the refund
//      stops at this occurrence or walks the whole series (.vue:538-552).
//      'this_and_future' reached by accident is a mass refund.
//   3. THAT THE MENU IS NOT THERE AT ALL on a finished practice -- isUpcoming
//      gates it (.vue:44). A completed practice's money is already settled.
//
// PATTERN: B (local-ref) with a store-DEPENDENCY layer. Called out because it
// reads like Pattern A and is not: practice / attendance / loading / error are
// this screen's OWN refs (.vue:356-359), filled by direct @/api/practices calls
// in load() (.vue:571-593). That module is the seam, auto-mocked. The master's
// practice lists (Colada) and the diary store are not where the state lives --
// the lists contribute a warm CACHE to read through (cachedMyPractice) plus
// myPracticesChanged() as a post-mutation side-effect, and the insights reader
// (usePracticeInsights, composables/queries/diary.ts) contributes the CACHE the PAST hero
// badges read. Both are dependencies, so both are mocked wholesale behind
// getters over mutable objects (velo-idiom §5). Mocking the API seam alone
// would leave the cache-hit branch unreachable; mocking the stores alone would
// leave every ladder rung unreachable.
//
// insightsCache is mocked as a REAL reactive(new Map()) and the loadInsights
// mock WRITES to it, mirroring the Colada cache the real reader reads. The
// screen derives `insights` from the reader's get() (.vue:371-372), so
// a plain Map would render the badges only if pre-seeded and would never prove
// the reactive read. The write path is the thing under test.
//
// TIME IS PINNED (vi.setSystemTime). whenLabel -> formatDateShort compares the
// practice against `new Date()` to emit the relative labels
// (i18n:common.today / i18n:common.tomorrow; utils/format.ts:65-85). Unpinned,
// the hero's date line is a different string every day and the tomorrow test
// below would be green only on 2026-07-21. Fixtures are
// literals relative to the frozen instant.
//
// SC-13 -- THE OVERLAY REAP IS MANDATORY HERE. Both confirm dialogs
// (CancelPracticeDialog, VConfirmDialog) render through VModal, which is
// `Teleport to="body"` inside a <Transition> (VModal.vue:20-22). A CLOSED
// overlay is held by Vue pending a transitionend happy-dom never fires, and
// app.unmount() does not reap it -- it stays parked on document.body. The next
// test then finds the DEAD overlay first in document order and clicks a handler
// belonging to an unmounted app: the first dialog test passes, every later one
// fails, and the screen is innocent. afterEach purges .v-modal__overlay.
//
// No money is FORMATTED on this screen -- the price stat card was removed
// (operator 2026-06-18) and formatMoney is not imported, so the ru NBSP trap
// (velo-idiom §11) does not bite. text() normalises the three space variants
// anyway: Intl emits U+00A0 from the date/time formatters on some ICU builds,
// and the cost of the guard is nothing.
//
// No order dependence: every test mounts its own app and beforeEach resets all
// fixtures and mocks. Declaration order is execution order (no shuffle), but
// nothing here relies on it.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { describe, it, expect, vi, beforeEach, afterEach, onTestFinished } from 'vitest'
import { createApp, nextTick, reactive, type App } from 'vue'
import { setActivePinia, createPinia, type Pinia } from 'pinia'
import MasterPracticeDetailView from '@/views/master/MasterPracticeDetailView.vue'
import { APP_SETTINGS_START, applyAppSettings } from '@/utils/appSettings'
import * as practicesApi from '@/api/practices'
import { ApiResponseError } from '@/api/client'
import { applyInstanceConfig } from '@/platform/instance'
import { useMeetOutageStore } from '@/stores/meetOutage'
import { masterWebFrame } from '@/utils/masterWeb'
import type {
  PracticeResponse,
  AttendanceResponse,
  AttendanceItemResponse,
  PracticeInsightsResponse,
  ScoreZoneCounts,
  ReviewItem,
} from '@/api/types'

// The wrapper seam this screen imports (.vue:304-310). Auto-mocked: nothing in
// this module needs preserving -- ApiResponseError lives in @/api/client, which
// stays REAL so the error-detail branch is tested against the real class.
vi.mock('@/api/practices')
// FE-385: the settings as the app keeps them; a test turns the late-change rule on.
vi.mock('@/composables/queries/appSettings', async () => {
  const { computed } = await import('vue')
  const { appSettings } = await import('@/utils/appSettings')
  return { useAppSettings: () => computed(() => appSettings()) }
})

const push = vi.fn()
const back = vi.fn()
const replace = vi.fn()
const routeParams: { id: string } = { id: 'p1' }
vi.mock('vue-router', () => ({
  useRouter: () => ({ push, back, replace }),
  useRoute: () => ({ params: routeParams }),
}))

// FE-445: the link-and-request card is a lazy part with its own tests
// (PersonalLinkPanel.test.ts). Here it is a stub that shows what the screen
// hands it and lets a test fire its event.
const personalPanel = vi.hoisted(() => ({ changed: (): void => {} }))
vi.mock('@/views/master/PersonalLinkPanel.vue', async () => {
  const { defineComponent, h } = await import('vue')
  return {
    // defineAsyncComponent takes `default` only from what says it is a module.
    __esModule: true,
    default: defineComponent({
      props: { practice: { type: Object, required: true }, attendance: { type: Object } },
      emits: ['changed'],
      setup(props, { emit }) {
        personalPanel.changed = () => emit('changed')
        return () => {
          const handed = props.attendance as AttendanceResponse | null
          return h(
            'div',
            { 'data-testid': 'personal-stub' },
            `${(props.practice as PracticeResponse).id}|${handed ? handed.total : 'none'}`,
          )
        }
      },
    }),
  }
})

const toastError = vi.fn()
const toastSuccess = vi.fn()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: toastError, success: toastSuccess, info: vi.fn() }),
}))

// -- auth store (dependency): user.id decides whose practice this is, which is
// what offers «Zoom» (FE-413) --
const authState: { user: { id: string } } = { user: { id: 'master_1' } }
vi.mock('@/stores/auth', () => ({
  useAuthStore: () => ({
    get user() {
      return authState.user
    },
  }),
}))

// -- the master's practice lists (dependency, composables/queries/master.ts):
// the warm cache + the post-mutation refresh --
const masterState: { practices: PracticeResponse[] } = { practices: [] }
const myPracticesChangedSpy = vi.fn()
vi.mock('@/composables/queries/master', () => ({
  cachedMyPractice: (_queryCache: unknown, id: string) =>
    masterState.practices.find((p) => p.id === id),
  myPracticesChanged: (...args: unknown[]) => myPracticesChangedSpy(...args),
}))

// -- insights reader (dependency): the cache the PAST hero badges read --
// A real reactive Map standing in for the Colada cache (get() reads it
// reactively, like the real reader). The reader must close over the SAME map
// every call -- a fresh Map per usePracticeInsights() would hand the screen a
// map nobody writes to.
const insightsCache = reactive(new Map<string, PracticeInsightsResponse>())
const loadInsights = vi.fn()
vi.mock('@/composables/queries/diary', () => ({
  usePracticeInsights: () => ({
    get: (id: string) => insightsCache.get(id),
    has: (id: string) => insightsCache.has(id),
    load: loadInsights,
  }),
}))

const NOW = new Date('2026-07-20T12:00:00Z')

function practice(overrides: Partial<PracticeResponse> = {}): PracticeResponse {
  return {
    id: 'p1',
    master_id: 'master_1',
    master_name: 'Мастер',
    practice_type: 'live',
    status: 'scheduled',
    title: 'Утренняя практика',
    description: null,
    what_to_prepare: null,
    contraindications: null,
    // Two days out: neither the today nor the tomorrow label, so whenLabel
    // is the stable non-relative date line (resolved via `formatDateShort` +
    // `formatTime`) that the content assertions read.
    scheduled_at: '2026-07-22T10:00:00Z',
    duration_minutes: 60,
    timezone: 'UTC',
    max_participants: 10,
    current_participants: 3,
    parent_practice_id: null,
    is_free: false,
    price_cents: 2500,
    currency: 'EUR',
    direction: 'yoga',
    style: null,
    difficulty: null,
    recurrence_days: null,
    created_at: '2026-07-01T00:00:00Z',
    updated_at: null,
    ...overrides,
  } as PracticeResponse
}

function rosterItem(
  n: number,
  overrides: Partial<AttendanceItemResponse> = {},
): AttendanceItemResponse {
  return {
    booking_id: `b${n}`,
    user_id: `user_${n}0000000`,
    status: 'confirmed',
    joined_at: null,
    left_at: null,
    user_display_name: `Участник ${n}`,
    user_avatar_url: null,
    checkin: null,
    email: null,
    companies: [],
    request: null,
    ...overrides,
  }
}

function attendance(overrides: Partial<AttendanceResponse> = {}): AttendanceResponse {
  return {
    practice_id: 'p1',
    total: 3,
    attended: 0,
    no_show: 0,
    pending: 3,
    items: [rosterItem(1), rosterItem(2), rosterItem(3)],
    ...overrides,
  }
}

// BE-77: feedbacks are the five zones (was fire / good / confused);
// unnamed zones are 0.
function insights(feedbacks: Partial<ScoreZoneCounts>): PracticeInsightsResponse {
  const five: ScoreZoneCounts = { bad: 0, low: 0, neutral: 0, good: 0, fire: 0, ...feedbacks }
  return {
    practice_id: 'p1',
    participants: five.bad + five.low + five.neutral + five.good + five.fire,
    checkins: { bad: 0, low: 0, neutral: 0, good: 0, fire: 0 },
    feedbacks: five,
    comments_count: 0,
  }
}

/** The hero badges, best zone first (fire, good, neutral, low, bad). */
function badgeTexts(): string[] {
  return Array.from(host?.querySelectorAll('.v-rating-badges__badge') ?? []).map((b) =>
    norm(b.textContent).trim(),
  )
}

function review(n: number, overrides: Partial<ReviewItem> = {}): ReviewItem {
  return {
    user_id: `user_${n}`,
    reviewer_name: `Рецензент ${n}`,
    avatar_url: null,
    rating: 'fire',
    comment: null,
    created_at: '2026-07-19T10:00:00Z',
    ...overrides,
  }
}

function reviewsPage(items: ReviewItem[], total = items.length) {
  return { items, total, limit: 20, offset: 0 }
}

let app: App | null = null
let host: HTMLElement | null = null
let pinia: Pinia
// T24-38 (PROMPT №643): navigator.clipboard does not exist in happy-dom --
// defined per test, same pattern as MasterGroupDetailView.test.ts's
// writeText mock.
let writeText: ReturnType<typeof vi.fn>

// A real Pinia is installed even though BOTH stores this screen reads are
// module-mocked above. No child of this screen resolves a store today, but
// children are not stubbed (velo-idiom §2) and one that grows a store would
// otherwise kill the mount with "getActivePinia() was called but there was no
// active Pinia" -- a failure with nothing to do with the change that caused it.
// The mocked stores never reach Pinia, so the two coexist. ONE instance is
// handed to both setActivePinia and app.use (SC-03: two instances = the test
// mutates one store while the component renders another, and everything passes
// while proving nothing).
function mount(): HTMLElement {
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp(MasterPracticeDetailView).use(createTestI18n())
  app.use(pinia)
  app.mount(host)
  return host
}

// COUNTED, not copied (velo-idiom §3, SC-08). load() (.vue:571-593) spends:
// (1) await getPractice -> (2,3) await Promise.all over getAttendance +
// loadInsights (Promise.all costs a tick of its own beyond its members) ->
// (4) the fire-and-forget `void loadReviews()` awaits getPracticeReviews ->
// (5) reviewsLoading flips false -> (6) the final re-render. That is six on the
// PAST branch, the deepest one. Ten, because over-counting is free and this
// chain grows the moment anything else is added to that Promise.all.
async function flush(): Promise<void> {
  for (let i = 0; i < 10; i++) await nextTick()
}

// Intl groups with U+00A0 / U+202F / U+2009 depending on the Node/ICU build.
// Written as ESCAPES, never as literal characters: a literal NBSP is invisible
// in a diff and the next editor "tidies" it into a plain space without ever
// seeing what they broke.
function norm(s: string | null | undefined): string {
  return (s ?? '').replace(/[\u00A0\u202F\u2009]/g, ' ')
}

function text(): string {
  return norm(host?.textContent)
}

function byAria(label: string): HTMLButtonElement | null {
  return host?.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`) ?? null
}

/** Open the «…» menu and hit the destructive (trash) item. */
async function openDestructive(): Promise<void> {
  const kebab = byAria('Меню')
  if (!kebab) throw new Error('the «…» menu is not rendered')
  kebab.click()
  await flush()

  const item = byAria('Удалить') ?? byAria('Отменить практику')
  if (!item) throw new Error('the destructive menu item is not rendered')
  item.click()
  await flush()
}

/**
 * A button inside the teleported dialog. Queried from document.body, NOT from
 * the mount root (SC-07: VModal teleports, so host.querySelector finds nothing
 * and the test would conclude the dialog never opened). Matched on the EXACT
 * trimmed label -- the keep button (i18n:practiceCancel.keep) and the cancel
 * button share a stem and an `includes()` match would eventually pick the
 * wrong one.
 */
function dialogButton(label: string): HTMLButtonElement | undefined {
  return Array.from(
    document.body.querySelectorAll<HTMLButtonElement>('.v-modal__overlay button'),
  ).find((b) => b.textContent?.trim() === label)
}

function dialogText(): string {
  return norm(document.body.querySelector('.v-modal__overlay')?.textContent)
}

/**
 * Whether the screen DISMISSED the dialog (`showCancel/showDelete -> false`).
 *
 * Deliberately not `querySelector('.v-modal__overlay') === null`: that is the
 * obvious assertion and it FAILS while the product is correct. VModal's overlay
 * is `v-if="open"` inside a <Transition>, so flipping `open` to false starts a
 * LEAVE that Vue completes on a transitionend -- which happy-dom never fires.
 * The node therefore lingers, stamped `v-modal-leave-active`, forever. (This is
 * SC-13's mechanism seen from the other side: the same stuck leave that makes
 * the afterEach purge mandatory also makes "is it gone?" unanswerable here.)
 *
 * So the observable is the leave STARTING, which is a real product state
 * change: an overlay that is absent, or present-and-leaving, is dismissed; one
 * sitting there with no leave class is not.
 */
function dialogDismissed(): boolean {
  const overlay = document.body.querySelector('.v-modal__overlay')
  return overlay === null || overlay.classList.contains('v-modal-leave-active')
}

// -- FE-385: a late cancellation or move of a booked practice --

/** The instance asks for the master's word closer than 24 hours to the start. */
function askForReason(): void {
  applyAppSettings({ ...APP_SETTINGS_START, late_master_change_requires_reason: true })
}

/** The server's refusal without the word (BE-319). */
function needsReason(): ApiResponseError {
  const e = new ApiResponseError(409, 'say why', 'late_change_needs_reason')
  e.extra = { deadline_hours: 24 }
  return e
}

function lateReasonField(): HTMLTextAreaElement | null {
  return document.body.querySelector('.v-modal__overlay textarea')
}

/** Tick "agreed with the client" and write the reason in the open dialog. */
async function answerLate(reason: string): Promise<void> {
  document.body.querySelector<HTMLElement>('.v-modal__overlay [role="checkbox"]')?.click()
  const el = lateReasonField()
  if (!el) throw new Error('the reason is not asked')
  el.value = reason
  el.dispatchEvent(new Event('input'))
  await flush()
}

beforeEach(() => {
  vi.setSystemTime(NOW)
  pinia = createPinia()
  setActivePinia(pinia)

  routeParams.id = 'p1'
  authState.user = { id: 'master_1' }
  masterState.practices = []
  insightsCache.clear()

  vi.mocked(practicesApi.getPractice).mockReset().mockResolvedValue(practice())
  vi.mocked(practicesApi.getAttendance).mockReset().mockResolvedValue(attendance())
  vi.mocked(practicesApi.getPracticeReviews).mockReset().mockResolvedValue(reviewsPage([]))
  vi.mocked(practicesApi.cancelPractice)
    .mockReset()
    .mockResolvedValue(practice({ status: 'cancelled' }))
  vi.mocked(practicesApi.deletePractice).mockReset().mockResolvedValue(undefined)
  vi.mocked(practicesApi.retryZoomMeeting).mockReset()

  // Mirrors the real reader's load(): fills the reactive cache
  // the screen reads. Tests that want badges seed `insightsFixture` first.
  loadInsights.mockReset().mockImplementation(async (id: string) => {
    if (insightsFixture) insightsCache.set(id, insightsFixture)
  })
  myPracticesChangedSpy.mockReset().mockResolvedValue(undefined)

  push.mockReset()
  back.mockReset()
  toastError.mockReset()
  toastSuccess.mockReset()
  insightsFixture = null

  writeText = vi.fn().mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    writable: true,
    value: { writeText },
  })
})

// T-35: the view's local PracticeWithSharedLink extension is gone -- the
// field it stood in for is native on PracticeResponse after the T-35 regen,
// and it is OUR link now (zoom_public_link), never a raw Zoom URL.
function withPublicLink(p: PracticeResponse, url: string | null): PracticeResponse {
  return { ...p, zoom_public_link: url }
}

let insightsFixture: PracticeInsightsResponse | null = null

afterEach(() => {
  app?.unmount()
  host?.remove()
  app = null
  host = null

  // SC-13. A CLOSED teleported overlay outlives app.unmount(): VModal wraps it
  // in a <Transition> (VModal.vue:21-22) and Vue holds the leaving element
  // pending a transitionend happy-dom never fires. Left behind, it is found
  // FIRST in document order by the next test, which then clicks a dead node
  // owned by an unmounted app -- the first dialog test passes and every later
  // one fails while the screen is perfectly healthy. Unconditional and
  // idempotent: cheap when unnecessary, load-bearing when not.
  document.body.querySelectorAll('.v-modal__overlay').forEach((el) => el.remove())
  document.body.querySelectorAll('.v-sheet__overlay').forEach((el) => el.remove())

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

describe('MasterPracticeDetailView', () => {
  describe('state ladder', () => {
    it('shows the loader while the practice is in flight', async () => {
      vi.mocked(practicesApi.getPractice).mockReturnValue(new Promise(() => {}))
      mount()
      await flush()

      expect(host?.querySelector('.practice-detail__loader')).not.toBeNull()
      expect(host?.querySelector('.hero-card')).toBeNull()
    })

    it('error: shows the mapped table phrase for a real code, not the raw detail', async () => {
      // .vue:83 -- title is a static constant, :description binds
      // extractApiError's result (.vue:626). B8 (PROMPT №747):
      // 'practice_not_found' IS in the table (defensive entry -- not
      // currently raised by the backend, only named in exceptions.py's own
      // usage-example comment, but covered anyway) -- its table phrase wins
      // over the mocked detail text.
      vi.mocked(practicesApi.getPractice).mockRejectedValue(
        new ApiResponseError(404, 'Практика не найдена или удалена', 'practice_not_found'),
      )
      mount()
      await flush()

      expect(text()).toContain('Не удалось загрузить практику')
      expect(text()).toContain('Практика не найдена')
    })

    it('error: falls back to a generic message on a non-API error', async () => {
      vi.mocked(practicesApi.getPractice).mockRejectedValue(new TypeError('boom'))
      mount()
      await flush()

      expect(text()).toContain('Ошибка загрузки')
    })

    it('FE-157: a failing ATTENDANCE call does not error the screen -- it gets its own retry note', async () => {
      vi.mocked(practicesApi.getAttendance)
        .mockRejectedValueOnce(
          new ApiResponseError(500, 'Список участников недоступен', 'server_error'),
        )
        .mockResolvedValue(attendance({ total: 7 }))
      mount()
      await flush()

      // The hero stays up; only the attendance block reports the failure.
      expect(host?.querySelector('.hero-card')).not.toBeNull()
      expect(text()).not.toContain('Ошибка загрузки')
      expect(text()).toContain('Не удалось загрузить посещаемость')

      const retry = Array.from(host?.querySelectorAll('button') ?? []).find(
        (b) => b.textContent?.trim() === 'Повторить',
      )
      retry?.click()
      await flush()

      expect(practicesApi.getAttendance).toHaveBeenCalledTimes(2)
      expect(text()).not.toContain('Не удалось загрузить посещаемость')
    })

    it('FE-157: attendance leaves in parallel with the practice read', async () => {
      let resolvePractice: (v: ReturnType<typeof practice>) => void = () => {}
      vi.mocked(practicesApi.getPractice).mockReturnValue(
        new Promise((r) => {
          resolvePractice = r
        }),
      )
      mount()
      await flush()

      expect(practicesApi.getAttendance).toHaveBeenCalledTimes(1)
      resolvePractice(practice())
      await flush()
      expect(host?.querySelector('.hero-card')).not.toBeNull()
    })

    it('«Повторить» re-runs the load and recovers', async () => {
      // B8 (PROMPT №747): 'unavailable' is not a real backend code --
      // unmapped, lands on load()'s own fallback (.vue:626).
      vi.mocked(practicesApi.getPractice)
        .mockRejectedValueOnce(new ApiResponseError(503, 'Сервис недоступен', 'unavailable'))
        .mockResolvedValue(practice({ title: 'Вечерняя йога' }))
      mount()
      await flush()
      expect(text()).toContain('Ошибка загрузки')

      const retry = Array.from(host?.querySelectorAll('button') ?? []).find(
        (b) => b.textContent?.trim() === 'Повторить',
      )
      expect(retry).toBeDefined()
      retry?.click()
      await flush()

      expect(text()).toContain('Вечерняя йога')
      expect(text()).not.toContain('Сервис недоступен')
    })

    it('content: renders the practice the API actually returned', async () => {
      vi.mocked(practicesApi.getPractice).mockResolvedValue(
        practice({ title: 'Вечерняя йога', duration_minutes: 90 }),
      )
      mount()
      await flush()

      expect(text()).toContain('Вечерняя йога')
      expect(text()).toContain('90 мин')
      // formatDateShort + formatTime against the practice's own timezone.
      expect(text()).toContain('22 июля, 10:00')
    })

    it("fetches this route's practice, not a hardcoded one", async () => {
      routeParams.id = 'p42'
      mount()
      await flush()

      expect(practicesApi.getPractice).toHaveBeenCalledWith('p42')
      expect(practicesApi.getAttendance).toHaveBeenCalledWith('p42')
    })
  })

  describe('the master-store cache read (.vue:575)', () => {
    it('paints a warm cached practice at once, before the server answers', async () => {
      masterState.practices = [practice({ id: 'p1', title: 'Из кэша' })]
      vi.mocked(practicesApi.getPractice).mockReturnValue(new Promise(() => {}))
      mount()
      await flush()

      expect(text()).toContain('Из кэша')
      // Attendance is never cached -- it must still be fetched.
      expect(practicesApi.getAttendance).toHaveBeenCalledWith('p1')
    })

    it("replaces the row with the server's answer", async () => {
      masterState.practices = [practice({ title: 'Из кэша' })]
      vi.mocked(practicesApi.getPractice).mockResolvedValue(practice({ title: 'С сервера' }))
      mount()
      await flush()

      expect(practicesApi.getPractice).toHaveBeenCalledExactlyOnceWith('p1')
      expect(text()).toContain('С сервера')
      expect(text()).not.toContain('Из кэша')
    })

    it('asks for the reviews when the practice ended since the row was read', async () => {
      masterState.practices = [practice({ status: 'live' })]
      vi.mocked(practicesApi.getPractice).mockResolvedValue(practice({ status: 'completed' }))
      mount()
      await flush()

      expect(loadInsights).toHaveBeenCalledExactlyOnceWith('p1')
      expect(practicesApi.getPracticeReviews).toHaveBeenCalledTimes(1)
    })
  })

  describe('the status branch (isPast / isUpcoming, .vue:362-367)', () => {
    it.each(['draft', 'scheduled', 'live'] as const)(
      '%s renders the UPCOMING hub: «Практика» + the «…» menu',
      async (status) => {
        vi.mocked(practicesApi.getPractice).mockResolvedValue(practice({ status }))
        mount()
        await flush()

        expect(text()).toContain('Практика')
        expect(text()).not.toContain('Прошедшая практика')
        expect(byAria('Меню')).not.toBeNull()
        expect(text()).toContain('Записалось')
      },
    )

    it.each(['completed', 'cancelled'] as const)(
      '%s renders the PAST read-only detail and NO «…» menu',
      async (status) => {
        // The menu is the only way to reach cancel/delete. A finished or
        // already-cancelled practice has settled money behind it -- offering
        // either action would be a refund sweep the backend rejects, or worse,
        // does not.
        vi.mocked(practicesApi.getPractice).mockResolvedValue(practice({ status }))
        mount()
        await flush()

        expect(text()).toContain('Прошедшая практика')
        expect(byAria('Меню')).toBeNull()
        expect(text()).toContain('Присутствовало')
        expect(text()).toContain('Не пришли')
      },
    )

    it('the destructive item reads «Удалить» for a draft and «Отменить практику» otherwise', async () => {
      // destructiveLabel (.vue:368) is the ONLY thing telling the master which
      // irreversible action the trash glyph is about to run.
      vi.mocked(practicesApi.getPractice).mockResolvedValue(practice({ status: 'draft' }))
      mount()
      await flush()
      byAria('Меню')?.click()
      await flush()
      expect(byAria('Удалить')).not.toBeNull()
      expect(byAria('Отменить практику')).toBeNull()

      app?.unmount()
      host?.remove()

      vi.mocked(practicesApi.getPractice).mockResolvedValue(practice({ status: 'scheduled' }))
      mount()
      await flush()
      byAria('Меню')?.click()
      await flush()
      expect(byAria('Отменить практику')).not.toBeNull()
      expect(byAria('Удалить')).toBeNull()
    })
  })

  describe('upcoming hub: stat cards', () => {
    it('«Записалось» shows the attendance total the API returned', async () => {
      vi.mocked(practicesApi.getAttendance).mockResolvedValue(attendance({ total: 7 }))
      mount()
      await flush()

      const values = Array.from(host?.querySelectorAll('.v-stat') ?? []).map((c) =>
        norm(c.textContent),
      )
      expect(values.find((v) => v.includes('Записалось'))).toContain('7')
    })

    it('«Мест» shows the cap, and ∞ when the practice is UNCAPPED', async () => {
      // capacityStat (.vue:413-416): max_participants null = no limit. Rendering
      // a bare null (or 0) would read as a full practice.
      vi.mocked(practicesApi.getPractice).mockResolvedValue(practice({ max_participants: null }))
      mount()
      await flush()

      const seats = Array.from(host?.querySelectorAll('.v-stat') ?? []).find((c) =>
        c.textContent?.includes('Мест'),
      )
      expect(norm(seats?.textContent)).toContain('∞')
    })

    it('«Мест» shows the real cap when one is set', async () => {
      vi.mocked(practicesApi.getPractice).mockResolvedValue(practice({ max_participants: 12 }))
      mount()
      await flush()

      const seats = Array.from(host?.querySelectorAll('.v-stat') ?? []).find((c) =>
        c.textContent?.includes('Мест'),
      )
      expect(norm(seats?.textContent)).toContain('12')
    })
  })

  // T-35: the master copies OUR link, never Zoom's. THE RISK THIS PINS is
  // not "wrong value" but "the raw Zoom URL comes back": handing a master a
  // guest link to paste into a channel is what produced NO_SHOW for booked
  // students who clicked it, so the assertion below is on the exact string
  // reaching the clipboard. Plus the two states around it -- absent when the
  // server sent no link, and an honest toast when the clipboard refuses.
  describe('upcoming hub: T-35 public practice link', () => {
    it('is ABSENT when the server sent no public link (a non-owner response, or a practice that has none)', async () => {
      mount()
      await flush()

      expect(host?.querySelector('.pd-shared-link')).toBeNull()
      expect(text()).not.toContain('Ссылка на практику')
    })

    it('RENDERS the label and Копировать button when the server sent our link', async () => {
      vi.mocked(practicesApi.getPractice).mockResolvedValue(
        withPublicLink(practice(), 'https://velo.link/z/EREREStERERM0RETURVVVQ'),
      )
      mount()
      await flush()

      expect(host?.querySelector('.pd-shared-link')).not.toBeNull()
      expect(text()).toContain('Ссылка на практику')
      const copyBtn = Array.from(host?.querySelectorAll<HTMLElement>('button') ?? []).find(
        (b) => b.textContent?.trim() === 'Копировать',
      )
      expect(copyBtn).toBeDefined()
    })

    it('copying writes a message with OUR link to the clipboard -- never a zoom.us URL, which is the whole point of the wrapper', async () => {
      // The practice is today: the screen says so (i18n:common.today), the
      // message, read later, must give the date in the practice's zone and offset.
      const today = practice({ scheduled_at: '2026-07-20T16:00:00Z', timezone: 'Europe/Kyiv' })
      vi.mocked(practicesApi.getPractice).mockResolvedValue(
        withPublicLink(today, 'https://velo.link/z/EREREStERERM0RETURVVVQ'),
      )
      mount()
      await flush()

      const copyBtn = Array.from(host?.querySelectorAll<HTMLElement>('button') ?? []).find(
        (b) => b.textContent?.trim() === 'Копировать',
      )
      copyBtn?.click()
      await flush()

      expect(writeText).toHaveBeenCalledWith(
        'Утренняя практика\n20 июля, 19:00 (UTC+3)\nhttps://velo.link/z/EREREStERERM0RETURVVVQ',
      )
      expect(writeText).not.toHaveBeenCalledWith(expect.stringContaining('zoom.us'))
      expect(toastSuccess).toHaveBeenCalledWith('Сообщение скопировано')
      expect(toastError).not.toHaveBeenCalled()
    })

    it('FE-454: a draft offers no link to copy -- the link of a draft answers 404', async () => {
      vi.mocked(practicesApi.getPractice).mockResolvedValue(
        withPublicLink(practice({ status: 'draft' }), 'https://velo.link/z/EREREStERERM0RETURVVVQ'),
      )
      mount()
      await flush()

      expect(host?.querySelector('.hero-card')).not.toBeNull()
      expect(host?.querySelector('.pd-shared-link')).toBeNull()
    })

    it('a REJECTED clipboard write surfaces the error toast, not a silent no-op', async () => {
      writeText.mockRejectedValue(new Error('clipboard denied'))
      vi.mocked(practicesApi.getPractice).mockResolvedValue(
        withPublicLink(practice(), 'https://velo.link/z/EREREStERERM0RETURVVVQ'),
      )
      mount()
      await flush()

      const copyBtn = Array.from(host?.querySelectorAll<HTMLElement>('button') ?? []).find(
        (b) => b.textContent?.trim() === 'Копировать',
      )
      copyBtn?.click()
      await flush()

      expect(toastError).toHaveBeenCalledWith('Не удалось скопировать сообщение')
      expect(toastSuccess).not.toHaveBeenCalled()
    })

    it('FE-503, FE-504: a practice for the own people has its own hint and is copied without its title', async () => {
      vi.mocked(practicesApi.getPractice).mockResolvedValue({
        ...withPublicLink(practice(), 'https://velo.link/z/EREREStERERM0RETURVVVQ'),
        link_access: 'own',
      })
      mount()
      await flush()

      expect(host?.querySelector('.pd-shared-link__label')?.textContent).toBe(
        'masterScreens.masterPracticeDetail.shareLinkHintOwn',
      )
      host?.querySelector<HTMLElement>('.pd-shared-link button')?.click()
      await flush()

      expect(writeText).toHaveBeenCalledExactlyOnceWith(
        expect.stringMatching(/^masterScreens\.shareMessage\.ownTitle\n/),
      )
    })
  })

  describe('the link of a practice opened from the list (FE-503)', () => {
    const LINK = 'https://velo.link/z/EREREStERERM0RETURVVVQ'
    const open = withPublicLink(practice({ link_access: 'guests' }), LINK)
    const own: PracticeResponse = { ...open, link_access: 'own' }

    async function copied(): Promise<string> {
      host?.querySelector<HTMLElement>('.pd-shared-link button')?.click()
      await flush()
      return String(writeText.mock.calls[0]?.[0])
    }

    it('an audience closed since the list was read: the new hint, and no title in the copy', async () => {
      masterState.practices = [open]
      vi.mocked(practicesApi.getPractice).mockResolvedValue(own)
      mount()
      await flush()

      expect(host?.querySelector('.pd-shared-link__label')?.textContent).toBe(
        'masterScreens.masterPracticeDetail.shareLinkHintOwn',
      )
      expect(await copied()).not.toContain('Утренняя практика')
    })

    it.each([
      ['has not answered yet', () => new Promise<never>(() => {})],
      ['could not be asked', () => Promise.reject(new Error('offline'))],
    ])('the server %s: the message goes without the title', async (_when, answer) => {
      masterState.practices = [open]
      vi.mocked(practicesApi.getPractice).mockImplementation(answer)
      mount()
      await flush()

      const message = await copied()
      expect(message).toContain(LINK)
      expect(message).not.toContain('Утренняя практика')
    })

    it('an open practice confirmed by the server is named', async () => {
      masterState.practices = [own]
      vi.mocked(practicesApi.getPractice).mockResolvedValue(open)
      mount()
      await flush()

      expect(await copied()).toMatch(/^Утренняя практика\n/)
    })
  })

  describe('a personal practice (FE-444)', () => {
    const personal = (over: Partial<PracticeResponse> = {}): PracticeResponse =>
      withPublicLink(
        practice({ practice_type: 'one_on_one', addressee_name: 'Анна Пример', ...over }),
        'https://example.test/z/abc',
      )

    it.each(['scheduled', 'completed'] as const)('says who it is for when %s', async (status) => {
      vi.mocked(practicesApi.getPractice).mockResolvedValue(personal({ status }))
      mount()
      await flush()

      const line = host?.querySelector('.hero-card [data-testid="practice-addressee"]')
      expect(line?.textContent?.trim()).toBe('Личная практика для Анна Пример')
    })

    it('opened from the list, reads the practice itself: a list row carries no name', async () => {
      masterState.practices = [personal({ addressee_name: null })]
      vi.mocked(practicesApi.getPractice).mockResolvedValue(personal())
      mount()
      await flush()

      expect(practicesApi.getPractice).toHaveBeenCalledWith('p1')
      expect(text()).toContain('Анна Пример')
      expect(text()).not.toContain('ученик не выбран')
    })

    it.each(['scheduled', 'completed'] as const)(
      'says nobody is picked when there is no student, %s',
      async (status) => {
        vi.mocked(practicesApi.getPractice).mockResolvedValue(
          personal({ status, addressee_name: null }),
        )
        mount()
        await flush()

        expect(
          host?.querySelector('.hero-card [data-testid="practice-addressee"]')?.textContent?.trim(),
        ).toBe('Личная практика · ученик не выбран')
      },
    )

    it('has no link to share, even if one came with the record', async () => {
      vi.mocked(practicesApi.getPractice).mockResolvedValue(personal({ status: 'scheduled' }))
      mount()
      await flush()

      expect(host?.querySelector('.pd-shared-link')).toBeNull()
    })

    it.each(['scheduled', 'completed'] as const)(
      'a live-format practice says nothing about a student, %s',
      async (status) => {
        vi.mocked(practicesApi.getPractice).mockResolvedValue(practice({ status }))
        mount()
        await flush()

        expect(host?.querySelector('.hero-card')).not.toBeNull()
        expect(host?.querySelector('[data-testid="practice-addressee"]')).toBeNull()
      },
    )
  })

  describe('upcoming hub: the roster (Записались)', () => {
    it('renders the display names the API returned', async () => {
      vi.mocked(practicesApi.getAttendance).mockResolvedValue(
        attendance({ items: [rosterItem(1, { user_display_name: 'Анна Петрова' })] }),
      )
      mount()
      await flush()

      expect(text()).toContain('Записались')
      expect(text()).toContain('Анна Петрова')
    })

    it('shows the address of a participant who has one (FE-489)', async () => {
      vi.mocked(practicesApi.getAttendance).mockResolvedValue(
        attendance({ items: [rosterItem(1, { email: 'client@example.com' }), rosterItem(2)] }),
      )
      mount()
      await flush()

      const lines = document.querySelectorAll('[data-testid="client-email"]')
      expect([...lines].map((line) => line.textContent)).toEqual(['client@example.com'])
    })

    it("shows a participant's request under the name, only where the server sent one (FE-483)", async () => {
      vi.mocked(practicesApi.getAttendance).mockResolvedValue(
        attendance({
          items: [
            rosterItem(1, {
              email: 'client@example.com',
              request: { topics: [{ id: 'sleep', label: 'Сон' }], text: 'Плохо сплю' },
            }),
            rosterItem(2),
            rosterItem(3, { request: { topics: [], text: null } }),
          ],
        }),
      )
      mount()
      await flush()

      const blocks = document.querySelectorAll('[data-testid="client-request"]')
      expect([...blocks].map((block) => block.textContent)).toEqual(['Цели: СонПлохо сплю'])
      // The row of the first participant: the name, the address, then the request.
      const who = blocks[0]?.parentElement
      expect(who?.querySelector('[data-testid="client-email"]')?.textContent).toBe(
        'client@example.com',
      )
      expect(who?.lastElementChild).toBe(blocks[0])
    })

    it('falls back to a short user id when the participant has no name', async () => {
      // displayName (.vue:429-431). A blank row would be a participant the
      // master cannot identify at the door.
      vi.mocked(practicesApi.getAttendance).mockResolvedValue(
        attendance({
          items: [rosterItem(1, { user_display_name: null, user_id: 'abcdef1234567890' })],
        }),
      )
      mount()
      await flush()

      expect(text()).toContain('#abcdef12')
    })

    it('the section is HIDDEN entirely when nobody is enrolled', async () => {
      vi.mocked(practicesApi.getAttendance).mockResolvedValue(attendance({ total: 0, items: [] }))
      mount()
      await flush()

      expect(text()).not.toContain('Записались')
      expect(host?.querySelectorAll('.pd-prow')).toHaveLength(0)
    })

    it('caps the preview at 5 and offers «+ ещё N участников» for the rest', async () => {
      const items = Array.from({ length: 8 }, (_, i) => rosterItem(i + 1))
      vi.mocked(practicesApi.getAttendance).mockResolvedValue(attendance({ total: 8, items }))
      mount()
      await flush()

      expect(host?.querySelectorAll('.pd-prow')).toHaveLength(5)
      expect(text()).toContain('+ ещё 3 участника')
      expect(text()).toContain('Участник 5')
      expect(text()).not.toContain('Участник 6')
    })

    it('expanding reveals every participant and retires the pill', async () => {
      const items = Array.from({ length: 8 }, (_, i) => rosterItem(i + 1))
      vi.mocked(practicesApi.getAttendance).mockResolvedValue(attendance({ total: 8, items }))
      mount()
      await flush()

      host?.querySelector<HTMLButtonElement>('.v-show-more')?.click()
      await flush()

      expect(host?.querySelectorAll('.pd-prow')).toHaveLength(8)
      expect(text()).toContain('Участник 8')
      expect(host?.querySelector('.v-show-more')).toBeNull()
    })

    it('exactly 5 participants shows no pill -- the boundary is not off by one', async () => {
      const items = Array.from({ length: 5 }, (_, i) => rosterItem(i + 1))
      vi.mocked(practicesApi.getAttendance).mockResolvedValue(attendance({ total: 5, items }))
      mount()
      await flush()

      expect(host?.querySelectorAll('.pd-prow')).toHaveLength(5)
      expect(host?.querySelector('.v-show-more')).toBeNull()
    })

    it('a BROKEN avatar falls back to initials instead of a dead glyph', async () => {
      // .vue:437-442 (2026-07-14): this roster paints <img> directly rather than
      // going through VAvatar, so it carries its own broken-image guard. The
      // t.me userpic host was pulled at the registry level, so this is the
      // common case, not the edge.
      vi.mocked(practicesApi.getAttendance).mockResolvedValue(
        attendance({
          items: [
            rosterItem(1, {
              user_display_name: 'Анна Петрова',
              user_avatar_url: 'https://t.me/i/userpic/dead.jpg',
            }),
          ],
        }),
      )
      mount()
      await flush()

      const img = host?.querySelector<HTMLImageElement>('.pd-prow__ava-img')
      expect(img).not.toBeNull()

      img?.dispatchEvent(new Event('error'))
      await flush()

      expect(host?.querySelector('.pd-prow__ava-img')).toBeNull()
      expect(norm(host?.querySelector('.pd-prow__ava')?.textContent).trim()).toBe('А')
    })

    it('one broken avatar does NOT blank out the others -- the guard is keyed by booking', async () => {
      // brokenAvatars is a Set keyed on booking_id (.vue:442). A boolean flag
      // would take the whole roster down with one dead image.
      vi.mocked(practicesApi.getAttendance).mockResolvedValue(
        attendance({
          items: [
            rosterItem(1, { user_avatar_url: 'https://t.me/dead.jpg' }),
            rosterItem(2, { user_avatar_url: 'https://t.me/alive.jpg' }),
          ],
        }),
      )
      mount()
      await flush()

      expect(host?.querySelectorAll('.pd-prow__ava-img')).toHaveLength(2)
      host
        ?.querySelectorAll<HTMLImageElement>('.pd-prow__ava-img')[0]
        ?.dispatchEvent(new Event('error'))
      await flush()

      expect(host?.querySelectorAll('.pd-prow__ava-img')).toHaveLength(1)
    })
  })

  describe('upcoming hub: hero meta', () => {
    it('«Завтра» is relative to the FROZEN clock, not to whenever this runs', async () => {
      vi.mocked(practicesApi.getPractice).mockResolvedValue(
        practice({ scheduled_at: '2026-07-21T08:30:00Z' }),
      )
      mount()
      await flush()

      expect(text()).toContain('Завтра, 08:30')
    })

    it("renders the practice's OWN timezone, not the runner's", async () => {
      // whenLabel passes practice.timezone into both formatters (.vue:375-380).
      // 10:00 UTC is 13:00 in Moscow; a master in Lisbon must still see the time
      // their Moscow practice actually starts at.
      vi.mocked(practicesApi.getPractice).mockResolvedValue(
        practice({ scheduled_at: '2026-07-22T10:00:00Z', timezone: 'Europe/Moscow' }),
      )
      mount()
      await flush()

      expect(text()).toContain('13:00')
    })

    it.each([
      ['beginner', 1],
      ['medium', 2],
      ['high', 3],
    ] as const)('difficulty %s fills %i dot(s)', async (difficulty, expected) => {
      vi.mocked(practicesApi.getPractice).mockResolvedValue(practice({ difficulty }))
      mount()
      await flush()

      expect(host?.querySelectorAll('.hero-card__difficulty-dot--on')).toHaveLength(expected)
    })

    it('a build that hides the difficulty draws no dots for a stored one (FE-476)', async () => {
      difficulty.shown = false
      vi.mocked(practicesApi.getPractice).mockResolvedValue(practice({ difficulty: 'high' }))
      mount()
      await flush()

      expect(host?.querySelector('.hero-card')).not.toBeNull()
      expect(host?.querySelector('.hero-card__difficulty')).toBeNull()
    })

    it('no difficulty hides the block entirely (0 dots, not 3 empty ones)', async () => {
      vi.mocked(practicesApi.getPractice).mockResolvedValue(practice({ difficulty: null }))
      mount()
      await flush()

      expect(host?.querySelector('.hero-card__difficulty')).toBeNull()
    })

    it('a SERIES shows its recurrence days', async () => {
      vi.mocked(practicesApi.getPractice).mockResolvedValue(
        practice({ practice_type: 'series', recurrence_days: [1, 3, 5] }),
      )
      mount()
      await flush()

      expect(text()).toContain('Пн, Ср, Пт')
    })

    it('a SERIES with no day list falls back to «Регулярная»', async () => {
      vi.mocked(practicesApi.getPractice).mockResolvedValue(
        practice({ practice_type: 'series', recurrence_days: [] }),
      )
      mount()
      await flush()

      expect(text()).toContain('Регулярная')
    })

    it('a NON-series hides the chip -- recurrenceLabel is null (FORK2)', async () => {
      vi.mocked(practicesApi.getPractice).mockResolvedValue(
        practice({ practice_type: 'live', recurrence_days: [1, 3, 5] }),
      )
      mount()
      await flush()

      // recurrence_days is deliberately POPULATED here: the gate is
      // practice_type, not the day list (.vue:389-392). Anchored on the hero
      // rendering so "no chip" cannot pass against a blank screen.
      expect(text()).toContain('Утренняя практика')
      expect(text()).not.toContain('Пн, Ср, Пт')
      expect(text()).not.toContain('Регулярная')
    })
  })

  describe('upcoming hub: the accordions', () => {
    it('renders the text and opens all three by default (operator PD-C1)', async () => {
      vi.mocked(practicesApi.getPractice).mockResolvedValue(
        practice({
          description: 'Мягкая утренняя разминка',
          contraindications: 'Травмы спины',
          what_to_prepare: 'Коврик и плед',
        }),
      )
      mount()
      await flush()

      expect(host?.querySelectorAll('.pd-acc--open')).toHaveLength(3)
      expect(text()).toContain('Мягкая утренняя разминка')
      expect(text()).toContain('Травмы спины')
      expect(text()).toContain('Коврик и плед')
    })

    it('collapsing one hides its body and leaves the others open', async () => {
      vi.mocked(practicesApi.getPractice).mockResolvedValue(
        practice({ description: 'Мягкая разминка', contraindications: 'Травмы спины' }),
      )
      mount()
      await flush()

      host?.querySelector<HTMLButtonElement>('.pd-acc__hd')?.click()
      await flush()

      expect(text()).not.toContain('Мягкая разминка')
      expect(text()).toContain('Травмы спины')
      expect(host?.querySelector('.pd-acc__hd')?.getAttribute('aria-expanded')).toBe('false')
    })

    it('the whole section is gone when the practice carries none of the three', async () => {
      mount()
      await flush()

      expect(host?.querySelector('.pd-acc')).toBeNull()
      expect(text()).not.toContain('Описание')
    })

    it('only the fields that exist get a card', async () => {
      vi.mocked(practicesApi.getPractice).mockResolvedValue(
        practice({ description: 'Только описание' }),
      )
      mount()
      await flush()

      expect(host?.querySelectorAll('.pd-acc')).toHaveLength(1)
      expect(text()).toContain('Описание')
      expect(text()).not.toContain('Противопоказания')
    })
  })

  describe('past detail: stats and rating badges', () => {
    it('renders attended / no_show from the attendance the API returned', async () => {
      vi.mocked(practicesApi.getPractice).mockResolvedValue(practice({ status: 'completed' }))
      vi.mocked(practicesApi.getAttendance).mockResolvedValue(
        attendance({ total: 10, attended: 7, no_show: 3, items: [] }),
      )
      mount()
      await flush()

      const cards = Array.from(host?.querySelectorAll('.v-stat') ?? []).map((c) =>
        norm(c.textContent),
      )
      expect(cards.find((c) => c.includes('Присутствовало'))).toContain('7')
      expect(cards.find((c) => c.includes('Не пришли'))).toContain('3')
    })

    it('loads insights for the PAST branch and renders the distribution as PERCENTAGES', async () => {
      // zonePercents turns raw counts into percents. fire 6 / good 3 / bad 1
      // of 10 -> 60/30/0/0/10 (all five zones, BE-77). Rendering the raw counts
      // as "%" would be a silent lie about how the practice landed.
      insightsFixture = insights({ fire: 6, good: 3, bad: 1 })
      vi.mocked(practicesApi.getPractice).mockResolvedValue(practice({ status: 'completed' }))
      mount()
      await flush()

      expect(badgeTexts()).toEqual(['60%', '30%', '0%', '0%', '10%'])
    })

    it('rounds rather than truncates (1/3 -> 33/33/33)', async () => {
      insightsFixture = insights({ fire: 1, neutral: 1, bad: 1 })
      vi.mocked(practicesApi.getPractice).mockResolvedValue(practice({ status: 'completed' }))
      mount()
      await flush()

      expect(badgeTexts()).toEqual(['33%', '0%', '33%', '0%', '33%'])
    })

    it('ZERO feedbacks hides the badges -- it does not render 0/0/0', async () => {
      // hasRating gates on totalFeedbacks > 0 (.vue:449). 0/0/0 would read as a
      // practice everyone hated rather than one nobody rated.
      insightsFixture = insights({})
      vi.mocked(practicesApi.getPractice).mockResolvedValue(practice({ status: 'completed' }))
      mount()
      await flush()

      expect(host?.querySelector('.v-rating-badges')).toBeNull()
    })

    it('no insights at all hides the badges', async () => {
      insightsFixture = null
      vi.mocked(practicesApi.getPractice).mockResolvedValue(practice({ status: 'completed' }))
      mount()
      await flush()

      expect(host?.querySelector('.v-rating-badges')).toBeNull()
    })

    it('does NOT load insights or reviews for an UPCOMING practice', async () => {
      // .vue:580-587 gates both on isPast. An upcoming practice has no feedback
      // and no reviews; fetching them is two dead round-trips per open.
      mount()
      await flush()

      expect(loadInsights).not.toHaveBeenCalled()
      expect(practicesApi.getPracticeReviews).not.toHaveBeenCalled()
    })
  })

  describe('past detail: named reviews', () => {
    it('renders reviewer names and comments from the API', async () => {
      vi.mocked(practicesApi.getPractice).mockResolvedValue(practice({ status: 'completed' }))
      vi.mocked(practicesApi.getPracticeReviews).mockResolvedValue(
        reviewsPage([review(1, { reviewer_name: 'Анна', comment: 'Очень мягко' })]),
      )
      mount()
      await flush()

      expect(text()).toContain('Анна')
      expect(text()).toContain('«Очень мягко»')
    })

    it('asks for the first page: limit 20, offset 0', async () => {
      vi.mocked(practicesApi.getPractice).mockResolvedValue(practice({ status: 'completed' }))
      mount()
      await flush()

      expect(practicesApi.getPracticeReviews).toHaveBeenCalledWith('p1', 20, 0)
    })

    it('shows the empty note when the practice has no reviews', async () => {
      vi.mocked(practicesApi.getPractice).mockResolvedValue(practice({ status: 'completed' }))
      vi.mocked(practicesApi.getPracticeReviews).mockResolvedValue(reviewsPage([]))
      mount()
      await flush()

      expect(text()).toContain('Отзывов пока нет')
    })

    it('a FAILING reviews call is non-fatal -- the rest of the screen survives', async () => {
      // loadReviews swallows (.vue:495-497) and is fired with `void` outside the
      // Promise.all. The detail must stay usable.
      vi.mocked(practicesApi.getPractice).mockResolvedValue(
        practice({ status: 'completed', title: 'Прошедшая йога' }),
      )
      vi.mocked(practicesApi.getPracticeReviews).mockRejectedValue(
        new ApiResponseError(500, 'reviews down', 'server_error'),
      )
      mount()
      await flush()

      expect(text()).toContain('Прошедшая йога')
      expect(text()).toContain('Присутствовало')
      // FE-242: the section says "error + Retry", not "no reviews yet".
      expect(text()).not.toContain('Отзывов пока нет')
      // The message is visible, not just a bare button (the `note` variant shows
      // only its slot).
      expect(host?.querySelector('[data-testid="screen-error"]')?.textContent).toContain(
        'Ошибка загрузки',
      )
      expect(text()).not.toContain('Не удалось загрузить практику')

      vi.mocked(practicesApi.getPracticeReviews).mockResolvedValue({
        items: [],
        total: 0,
        limit: 10,
        offset: 0,
      })
      Array.from(host?.querySelectorAll('button') ?? [])
        .find((b) => b.textContent?.includes('Повторить'))
        ?.click()
      await flush()

      expect(host?.querySelector('[data-testid="screen-error"]')).toBeNull()
      expect(text()).toContain('Отзывов пока нет')
    })

    it('caps the preview at 10 and offers «посмотреть еще»', async () => {
      const items = Array.from({ length: 15 }, (_, i) => review(i + 1))
      vi.mocked(practicesApi.getPractice).mockResolvedValue(practice({ status: 'completed' }))
      vi.mocked(practicesApi.getPracticeReviews).mockResolvedValue(reviewsPage(items, 15))
      mount()
      await flush()

      expect(host?.querySelectorAll('.practice-detail__review')).toHaveLength(10)
      expect(text()).toContain('посмотреть еще')
    })

    it('expanding a fully-loaded page reveals the rest without another call', async () => {
      const items = Array.from({ length: 15 }, (_, i) => review(i + 1))
      vi.mocked(practicesApi.getPractice).mockResolvedValue(practice({ status: 'completed' }))
      vi.mocked(practicesApi.getPracticeReviews).mockResolvedValue(reviewsPage(items, 15))
      mount()
      await flush()

      host?.querySelector<HTMLButtonElement>('.v-show-more')?.click()
      await flush()

      expect(host?.querySelectorAll('.practice-detail__review')).toHaveLength(15)
      // hasMoreReviews is false (15 loaded of 15) -> expandReviews must not
      // fetch a page that does not exist (.vue:479-482).
      expect(practicesApi.getPracticeReviews).toHaveBeenCalledTimes(1)
    })

    it('expanding a PARTIAL page fetches the next one at the right offset', async () => {
      const first = Array.from({ length: 20 }, (_, i) => review(i + 1))
      const second = [review(21), review(22), review(23), review(24), review(25)]
      vi.mocked(practicesApi.getPractice).mockResolvedValue(practice({ status: 'completed' }))
      vi.mocked(practicesApi.getPracticeReviews)
        .mockResolvedValueOnce(reviewsPage(first, 25))
        .mockResolvedValueOnce({ items: second, total: 25, limit: 20, offset: 20 })
      mount()
      await flush()

      host?.querySelector<HTMLButtonElement>('.v-show-more')?.click()
      await flush()

      // offset = reviews.length at call time (.vue:506), i.e. 20 -- not a page
      // counter, and not 0 again.
      expect(practicesApi.getPracticeReviews).toHaveBeenLastCalledWith('p1', 20, 20)
      expect(host?.querySelectorAll('.practice-detail__review')).toHaveLength(25)
      expect(text()).toContain('Рецензент 25')
    })

    it('does NOT re-fetch the same page when «Показать ещё» is hit twice in flight', async () => {
      // The reviewsLoading re-entry guard (.vue:503). A double hit would append
      // the SAME page twice -- duplicate reviews on screen.
      const first = Array.from({ length: 20 }, (_, i) => review(i + 1))
      let resolveSecond!: (v: unknown) => void
      vi.mocked(practicesApi.getPractice).mockResolvedValue(practice({ status: 'completed' }))
      vi.mocked(practicesApi.getPracticeReviews)
        .mockResolvedValueOnce(reviewsPage(first, 40))
        .mockReturnValueOnce(
          new Promise((r) => {
            resolveSecond = r as (v: unknown) => void
          }),
        )
      mount()
      await flush()

      host?.querySelector<HTMLButtonElement>('.v-show-more')?.click()
      await nextTick()
      const more = Array.from(host?.querySelectorAll('button') ?? []).find(
        (b) => b.textContent?.trim() === 'Показать ещё',
      )
      // Without this the guard is never exercised: a missing button makes the
      // second click a no-op and the call count lands on 2 regardless.
      expect(more).toBeDefined()
      more?.click()
      await nextTick()

      expect(practicesApi.getPracticeReviews).toHaveBeenCalledTimes(2)

      resolveSecond(reviewsPage([review(21)], 40))
      await flush()
    })
  })

  describe('CANCEL -- the refund path (irreversible)', () => {
    it('opens the cancel dialog, NOT the delete one, for a scheduled practice', async () => {
      vi.mocked(practicesApi.getPractice).mockResolvedValue(practice({ status: 'scheduled' }))
      mount()
      await flush()
      await openDestructive()

      expect(dialogText()).toContain('Отменить практику?')
      expect(dialogText()).not.toContain('Удалить черновик практики?')
      // Doubles as the discrimination check for dialogDismissed(): an OPEN
      // dialog must report false, or the two «closes the dialog» tests below
      // are asserting a helper that always says yes.
      expect(dialogDismissed()).toBe(false)
    })

    it('the dialog names the practice and its participant count before the master commits', async () => {
      vi.mocked(practicesApi.getPractice).mockResolvedValue(
        practice({ status: 'scheduled', title: 'Утренняя йога', current_participants: 4 }),
      )
      mount()
      await flush()
      await openDestructive()

      expect(dialogText()).toContain('Утренняя йога')
      expect(dialogText()).toContain('4 участника')
      expect(dialogText()).toContain('Оплаты вернутся автоматически')
    })

    it.each([
      ['a free practice', { is_free: true, price_cents: 0, current_participants: 4 }],
      ['a paid practice nobody booked', { current_participants: 0 }],
    ])('FE-192: %s has no payment to return, so no refund line', async (_name, fields) => {
      vi.mocked(practicesApi.getPractice).mockResolvedValue(
        practice({ status: 'scheduled', ...fields }),
      )
      mount()
      await flush()
      await openDestructive()

      expect(dialogText()).toContain('Участникам будет отправлено уведомление.')
      expect(dialogText()).not.toContain('Оплаты вернутся')
    })

    it('confirming hits cancelPractice with THIS id and scope «this» for a non-series', async () => {
      routeParams.id = 'p42'
      vi.mocked(practicesApi.getPractice).mockResolvedValue(
        practice({ id: 'p42', status: 'scheduled', practice_type: 'live' }),
      )
      mount()
      await flush()
      await openDestructive()

      dialogButton('Отменить')?.click()
      await flush()

      expect(practicesApi.cancelPractice).toHaveBeenCalledWith('p42', 'this', undefined)
      // The other irreversible endpoint must stay untouched.
      expect(practicesApi.deletePractice).not.toHaveBeenCalled()
    })

    it('a SERIES defaults to «this» -- the wider refund is never the default', async () => {
      // CancelPracticeDialog seeds scope='one' (CancelPracticeDialog.vue:83) and
      // maps it to 'this'. A default of 'this_and_future' would refund every
      // future occurrence on a single mis-tap.
      vi.mocked(practicesApi.getPractice).mockResolvedValue(
        practice({ status: 'scheduled', practice_type: 'series', recurrence_days: [1, 3] }),
      )
      mount()
      await flush()
      await openDestructive()

      expect(dialogText()).toContain('Это регулярная практика')
      dialogButton('Отменить')?.click()
      await flush()

      expect(practicesApi.cancelPractice).toHaveBeenCalledWith('p1', 'this', undefined)
    })

    it('FE-192: a paid series with nobody on this date names the refund only for «Эту и будущие»', async () => {
      // The future dates hold bookings this card does not count.
      vi.mocked(practicesApi.getPractice).mockResolvedValue(
        practice({
          status: 'scheduled',
          practice_type: 'series',
          recurrence_days: [1, 3],
          current_participants: 0,
        }),
      )
      mount()
      await flush()
      await openDestructive()

      expect(dialogText()).not.toContain('Оплаты вернутся')
      Array.from(
        document.body.querySelectorAll<HTMLButtonElement>('.v-modal__overlay [role="radio"]'),
      )
        .find((b) => b.textContent?.includes('Эту и будущие'))
        ?.click()
      await flush()
      expect(dialogText()).toContain('Оплаты вернутся автоматически.')

      Array.from(
        document.body.querySelectorAll<HTMLButtonElement>('.v-modal__overlay [role="radio"]'),
      )
        .find((b) => b.textContent?.includes('Только эту'))
        ?.click()
      await flush()
      expect(dialogText()).not.toContain('Оплаты вернутся')
    })

    it('choosing «Эту и будущие» sends scope «this_and_future»', async () => {
      vi.mocked(practicesApi.getPractice).mockResolvedValue(
        practice({ status: 'scheduled', practice_type: 'series', recurrence_days: [1, 3] }),
      )
      mount()
      await flush()
      await openDestructive()

      const future = Array.from(
        document.body.querySelectorAll<HTMLButtonElement>('.v-modal__overlay [role="radio"]'),
      ).find((b) => b.textContent?.includes('Эту и будущие'))
      expect(future).toBeDefined()
      future?.click()
      await flush()

      dialogButton('Отменить')?.click()
      await flush()

      expect(practicesApi.cancelPractice).toHaveBeenCalledWith('p1', 'this_and_future', undefined)
    })

    it('a NON-series never offers the scope radio -- it has no siblings to refund', async () => {
      vi.mocked(practicesApi.getPractice).mockResolvedValue(
        practice({ status: 'scheduled', practice_type: 'live' }),
      )
      mount()
      await flush()
      await openDestructive()

      // Anchored on the dialog being OPEN: "no radio" is trivially true of a
      // dialog that never rendered.
      expect(dialogText()).toContain('Отменить практику?')
      expect(dialogText()).not.toContain('Это регулярная практика')
      expect(document.body.querySelectorAll('.v-modal__overlay [role="radio"]')).toHaveLength(0)
    })

    it.each([
      ['nothing behind it, leads home (FE-467)', null, 'home'],
      ['a screen behind it, goes there', { back: '/x' }, 'back'],
    ] as const)(
      'on success: toasts, refreshes the master cache, and leaves: %s',
      async (_what, state, goes) => {
        window.history.replaceState(state, '')
        onTestFinished(() => window.history.replaceState(null, ''))
        back.mockClear()
        replace.mockClear()
        // myPracticesChangedSpy matters: the cache this very screen reads through
        // (.vue:575) would otherwise keep serving the practice as `scheduled`
        // after it was cancelled.
        vi.mocked(practicesApi.getPractice).mockResolvedValue(practice({ status: 'scheduled' }))
        mount()
        await flush()
        await openDestructive()

        dialogButton('Отменить')?.click()
        await flush()

        expect(toastSuccess).toHaveBeenCalledWith('Практика отменена')
        expect(myPracticesChangedSpy).toHaveBeenCalled()
        expect(replace.mock.calls).toEqual(goes === 'home' ? [[{ name: 'master-dashboard' }]] : [])
        expect(back).toHaveBeenCalledTimes(goes === 'back' ? 1 : 0)
      },
    )

    it('«Не отменять» closes the dialog and calls NOTHING', async () => {
      vi.mocked(practicesApi.getPractice).mockResolvedValue(practice({ status: 'scheduled' }))
      mount()
      await flush()
      await openDestructive()

      // Asserted DEFINED before clicking: `?.click()` on an undefined button is
      // a silent no-op, and a not.toHaveBeenCalled() below it would then pass
      // for the wrong reason. Every negative-space test in this file anchors on
      // the control existing first.
      expect(dialogButton('Не отменять')).toBeDefined()
      dialogButton('Не отменять')?.click()
      await flush()

      expect(practicesApi.cancelPractice).not.toHaveBeenCalled()
      expect(back).not.toHaveBeenCalled()
      expect(dialogDismissed()).toBe(true)
    })

    it('falls back to the generic message on failure (unmapped code) and does NOT claim success', async () => {
      // Telling a master their practice is cancelled when it is not leaves
      // participants showing up to a session nobody runs.
      // B8 (PROMPT №747): 'practice_live' is not a real backend code --
      // unmapped, lands on doCancel's own fallback (.vue:584).
      vi.mocked(practicesApi.getPractice).mockResolvedValue(practice({ status: 'scheduled' }))
      vi.mocked(practicesApi.cancelPractice).mockRejectedValue(
        new ApiResponseError(409, 'Практика уже началась', 'practice_live'),
      )
      mount()
      await flush()
      await openDestructive()

      dialogButton('Отменить')?.click()
      await flush()

      expect(toastError).toHaveBeenCalledWith('Не удалось отменить практику')
      expect(toastSuccess).not.toHaveBeenCalled()
      expect(back).not.toHaveBeenCalled()
      expect(myPracticesChangedSpy).not.toHaveBeenCalled()
    })

    it('falls back to a generic message on a non-API error', async () => {
      vi.mocked(practicesApi.getPractice).mockResolvedValue(practice({ status: 'scheduled' }))
      vi.mocked(practicesApi.cancelPractice).mockRejectedValue(new TypeError('offline'))
      mount()
      await flush()
      await openDestructive()

      dialogButton('Отменить')?.click()
      await flush()

      expect(toastError).toHaveBeenCalledWith('Не удалось отменить практику')
      expect(back).not.toHaveBeenCalled()
    })

    it('does NOT fire two refunds when the button is hit twice in flight', async () => {
      // The `cancelling` re-entry guard (.vue:539). Two POSTs to /cancel is two
      // refund sweeps over the same bookings.
      let resolve!: (v: PracticeResponse) => void
      vi.mocked(practicesApi.getPractice).mockResolvedValue(practice({ status: 'scheduled' }))
      vi.mocked(practicesApi.cancelPractice).mockReturnValue(
        new Promise((r) => {
          resolve = r
        }),
      )
      mount()
      await flush()
      await openDestructive()

      dialogButton('Отменить')?.click()
      await nextTick()
      dialogButton('Отменить')?.click()
      await nextTick()

      expect(practicesApi.cancelPractice).toHaveBeenCalledTimes(1)

      resolve(practice({ status: 'cancelled' }))
      await flush()
    })
  })

  describe('FE-385: a late cancellation of a booked practice', () => {
    const IN_10_HOURS = new Date(NOW.getTime() + 10 * 3_600_000).toISOString()

    it('10 hours before: the cancellation waits for the word and carries it', async () => {
      askForReason()
      vi.mocked(practicesApi.getPractice).mockResolvedValue(
        practice({ scheduled_at: IN_10_HOURS, current_participants: 1 }),
      )
      mount()
      await flush()
      await openDestructive()

      expect(dialogText()).toContain('masterScreens.lateChange.notice')
      expect(dialogButton('Отменить')?.disabled).toBe(true)
      dialogButton('Отменить')?.click()
      await flush()
      expect(practicesApi.cancelPractice).not.toHaveBeenCalled()

      await answerLate('Заболел')
      dialogButton('Отменить')?.click()
      await flush()

      expect(practicesApi.cancelPractice).toHaveBeenCalledExactlyOnceWith('p1', 'this', {
        agreed_with_client: true,
        reason: 'Заболел',
      })
      expect(toastSuccess).toHaveBeenCalledWith('Практика отменена')
    })

    it.each([
      ['the rule is off', false, 1],
      ['nobody is booked', true, 0],
    ])('asks nothing when %s', async (_name, on, participants) => {
      if (on) askForReason()
      vi.mocked(practicesApi.getPractice).mockResolvedValue(
        practice({ scheduled_at: IN_10_HOURS, current_participants: participants }),
      )
      mount()
      await flush()
      await openDestructive()

      expect(lateReasonField()).toBeNull()
      expect(dialogButton('Отменить')?.disabled).toBe(false)
    })

    it("the server's refusal keeps the dialog and asks there, with no error toast", async () => {
      // Somebody booked after the screen was read.
      vi.mocked(practicesApi.getPractice).mockResolvedValue(
        practice({ scheduled_at: IN_10_HOURS, current_participants: 0 }),
      )
      vi.mocked(practicesApi.cancelPractice).mockRejectedValueOnce(needsReason())
      mount()
      await flush()
      await openDestructive()
      dialogButton('Отменить')?.click()
      await flush()

      expect(dialogDismissed()).toBe(false)
      expect(toastError).not.toHaveBeenCalled()

      await answerLate('Заболел')
      dialogButton('Отменить')?.click()
      await flush()
      expect(practicesApi.cancelPractice).toHaveBeenLastCalledWith('p1', 'this', {
        agreed_with_client: true,
        reason: 'Заболел',
      })
      expect(dialogDismissed()).toBe(true)
    })

    it('a refusal that comes after the dialog was closed opens it again', async () => {
      let refuse!: (e: ApiResponseError) => void
      vi.mocked(practicesApi.getPractice).mockResolvedValue(
        practice({ scheduled_at: IN_10_HOURS, current_participants: 0 }),
      )
      vi.mocked(practicesApi.cancelPractice).mockReturnValueOnce(
        new Promise((_, reject) => {
          refuse = reject
        }),
      )
      mount()
      await flush()
      await openDestructive()
      dialogButton('Отменить')?.click()
      await flush()
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
      await flush()
      expect(dialogDismissed()).toBe(true)

      refuse(needsReason())
      await flush()

      expect(dialogDismissed()).toBe(false)
      expect(lateReasonField()).not.toBeNull()
    })

    it('any other failure keeps the dialog with the reason already written', async () => {
      askForReason()
      vi.mocked(practicesApi.getPractice).mockResolvedValue(
        practice({ scheduled_at: IN_10_HOURS, current_participants: 1 }),
      )
      vi.mocked(practicesApi.cancelPractice).mockRejectedValueOnce(new TypeError('offline'))
      mount()
      await flush()
      await openDestructive()
      await answerLate('Заболел')
      dialogButton('Отменить')?.click()
      await flush()

      expect(toastError).toHaveBeenCalledWith('Не удалось отменить практику')
      expect(dialogDismissed()).toBe(false)
      expect(lateReasonField()?.value).toBe('Заболел')
      expect(dialogButton('Отменить')?.disabled).toBe(false)
    })
  })

  describe('DELETE -- the draft path (irreversible)', () => {
    it('opens the delete confirm, NOT the cancel dialog, for a draft', async () => {
      vi.mocked(practicesApi.getPractice).mockResolvedValue(practice({ status: 'draft' }))
      mount()
      await flush()
      await openDestructive()

      expect(dialogText()).toContain('Удалить черновик практики? Это действие необратимо.')
      expect(dialogText()).not.toContain('Отменить практику?')
    })

    it('confirming hits deletePractice with THIS id and never cancelPractice', async () => {
      // The branch that matters most on this screen (.vue:533-536). A draft has
      // no bookings and no money: routing it to /cancel would run a refund
      // sweep over nothing while leaving the draft alive.
      routeParams.id = 'p42'
      vi.mocked(practicesApi.getPractice).mockResolvedValue(
        practice({ id: 'p42', status: 'draft' }),
      )
      mount()
      await flush()
      await openDestructive()

      dialogButton('Удалить')?.click()
      await flush()

      expect(practicesApi.deletePractice).toHaveBeenCalledWith('p42')
      expect(practicesApi.cancelPractice).not.toHaveBeenCalled()
    })

    it.each([
      ['nothing behind it, leads home (FE-467)', null, 'home'],
      ['a screen behind it, goes there', { back: '/x' }, 'back'],
    ] as const)(
      'on success: toasts, refreshes the master cache, and leaves: %s',
      async (_what, state, goes) => {
        window.history.replaceState(state, '')
        onTestFinished(() => window.history.replaceState(null, ''))
        back.mockClear()
        replace.mockClear()
        vi.mocked(practicesApi.getPractice).mockResolvedValue(practice({ status: 'draft' }))
        mount()
        await flush()
        await openDestructive()

        dialogButton('Удалить')?.click()
        await flush()

        expect(toastSuccess).toHaveBeenCalledWith('Черновик удалён')
        expect(myPracticesChangedSpy).toHaveBeenCalled()
        expect(replace.mock.calls).toEqual(goes === 'home' ? [[{ name: 'master-dashboard' }]] : [])
        expect(back).toHaveBeenCalledTimes(goes === 'back' ? 1 : 0)
      },
    )

    it('«Отмена» closes the confirm and calls NOTHING', async () => {
      vi.mocked(practicesApi.getPractice).mockResolvedValue(practice({ status: 'draft' }))
      mount()
      await flush()
      await openDestructive()

      expect(dialogButton('Отмена')).toBeDefined()
      dialogButton('Отмена')?.click()
      await flush()

      expect(practicesApi.deletePractice).not.toHaveBeenCalled()
      expect(back).not.toHaveBeenCalled()
      expect(dialogDismissed()).toBe(true)
    })

    it('falls back to the generic message on failure (unmapped code) and does NOT claim success', async () => {
      // B8 (PROMPT №747): 'not_a_draft' is not a real backend code --
      // unmapped, lands on doDelete's own fallback (.vue:600).
      vi.mocked(practicesApi.getPractice).mockResolvedValue(practice({ status: 'draft' }))
      vi.mocked(practicesApi.deletePractice).mockRejectedValue(
        new ApiResponseError(409, 'Черновик уже опубликован', 'not_a_draft'),
      )
      mount()
      await flush()
      await openDestructive()

      dialogButton('Удалить')?.click()
      await flush()

      expect(toastError).toHaveBeenCalledWith('Не удалось удалить практику')
      expect(toastSuccess).not.toHaveBeenCalled()
      expect(back).not.toHaveBeenCalled()
    })

    it('falls back to a generic message on a non-API error', async () => {
      vi.mocked(practicesApi.getPractice).mockResolvedValue(practice({ status: 'draft' }))
      vi.mocked(practicesApi.deletePractice).mockRejectedValue(new TypeError('offline'))
      mount()
      await flush()
      await openDestructive()

      dialogButton('Удалить')?.click()
      await flush()

      expect(toastError).toHaveBeenCalledWith('Не удалось удалить практику')
      expect(back).not.toHaveBeenCalled()
    })

    it('does NOT double-delete when the button is hit twice in flight', async () => {
      let resolve!: () => void
      vi.mocked(practicesApi.getPractice).mockResolvedValue(practice({ status: 'draft' }))
      vi.mocked(practicesApi.deletePractice).mockReturnValue(
        new Promise<void>((r) => {
          resolve = r
        }),
      )
      mount()
      await flush()
      await openDestructive()

      dialogButton('Удалить')?.click()
      await nextTick()
      dialogButton('Удалить')?.click()
      await nextTick()

      expect(practicesApi.deletePractice).toHaveBeenCalledTimes(1)

      resolve()
      await flush()
    })
  })

  describe('navigation', () => {
    it('«Изменить» goes to the edit screen for THIS practice', async () => {
      routeParams.id = 'p42'
      vi.mocked(practicesApi.getPractice).mockResolvedValue(practice({ id: 'p42' }))
      mount()
      await flush()

      byAria('Меню')?.click()
      await flush()
      byAria('Редактировать')?.click()
      await flush()

      expect(push).toHaveBeenCalledWith({
        name: 'master-practice-edit',
        params: { id: 'p42' },
      })
    })

    it('Check-ins and Посещаемость go to their own routes (PAST branch)', async () => {
      routeParams.id = 'p42'
      vi.mocked(practicesApi.getPractice).mockResolvedValue(
        practice({ id: 'p42', status: 'completed' }),
      )
      mount()
      await flush()

      const btn = (label: string) =>
        Array.from(host?.querySelectorAll('button') ?? []).find(
          (b) => b.textContent?.trim() === label,
        )

      btn('Check-ins')?.click()
      await flush()
      expect(push).toHaveBeenCalledWith({ name: 'master-attendance', params: { id: 'p42' } })

      btn('Посещаемость')?.click()
      await flush()
      expect(push).toHaveBeenCalledWith({
        name: 'master-attendance-roster',
        params: { id: 'p42' },
      })
    })

    // FE-467: a reminder opens the app on this screen, with nothing behind it.
    it.each([
      ['nothing behind it, leads home (FE-467)', null, 'home'],
      ['a screen behind it, goes there', { back: '/x' }, 'back'],
    ] as const)('the header back button: %s', async (_what, state, goes) => {
      window.history.replaceState(state, '')
      onTestFinished(() => window.history.replaceState(null, ''))
      replace.mockClear()
      mount()
      await flush()

      byAria('Назад')?.click()
      await flush()

      expect(replace.mock.calls).toEqual(goes === 'home' ? [[{ name: 'master-dashboard' }]] : [])
      expect(back).toHaveBeenCalledTimes(goes === 'back' ? 1 : 0)
    })
  })

  // NOT COVERED, deliberately -- stated rather than faked:
  //
  // 1. Route reuse. `practiceId` is read ONCE from route.params during setup
  //    (.vue:353) and there is no watch on it, so this screen relies on Vue
  //    Router remounting it between practices. `useRoute` is mocked as a plain
  //    object (velo-idiom §6 -- never build a real router), so a test here
  //    would only assert the mock's own mutation. This is a real fragility of
  //    the screen, but proving it needs the routing layer, not this file.
  //
  // 2. The insights cache's LRU eviction and its already-loading skip
  //    (stores/diary.ts:363-374) belong to the store's own tests. The mock here
  //    reproduces only the write, which is all this screen observes.
})

// -- Audience-unavailable warning (FE-24 / GT P5) ------------------------------

describe('MasterPracticeDetailView -- «Zoom» (FE-413: the dashboard card button)', () => {
  const HALF_HOUR = 30 * 60_000

  function zoomButton(): HTMLButtonElement | undefined {
    return buttonByText('Zoom')
  }

  function buttonByText(label: string): HTMLButtonElement | undefined {
    return Array.from(host?.querySelectorAll('button') ?? []).find(
      (b) => b.textContent?.trim() === label,
    )
  }

  async function open(overrides: Partial<PracticeResponse>): Promise<void> {
    vi.mocked(practicesApi.getPractice).mockResolvedValue(
      practice({ zoom_meeting_status: 'active', ...overrides }),
    )
    mount()
    await flush()
  }

  it('opens the master live screen of THIS practice and moves no status', async () => {
    await open({})
    zoomButton()?.click()

    expect(push).toHaveBeenCalledWith({
      name: 'master-practice-live',
      params: { practiceId: 'p1' },
    })
    expect(practicesApi.updatePractice).not.toHaveBeenCalled()
  })

  it('stays while the session runs', async () => {
    await open({
      status: 'live',
      scheduled_at: new Date(NOW.getTime() - HALF_HOUR).toISOString(),
    })

    expect(zoomButton()?.disabled).toBe(false)
  })

  it('is gone once the session is over, even before the status catches up', async () => {
    await open({
      status: 'live',
      scheduled_at: new Date(NOW.getTime() - 4 * HALF_HOUR).toISOString(),
    })

    expect(zoomButton()).toBeUndefined()
  })

  it('is not offered on a draft', async () => {
    await open({ status: 'draft' })

    expect(zoomButton()).toBeUndefined()
  })

  it("is not offered on somebody else's practice", async () => {
    authState.user = { id: 'master_2' }
    await open({})

    expect(zoomButton()).toBeUndefined()
  })

  it('is disabled while the meeting is still being created', async () => {
    await open({ zoom_meeting_status: 'pending_creation' })

    expect(zoomButton()?.disabled).toBe(true)
  })

  it('zoom option off (FE-163): no entry at all', async () => {
    applyInstanceConfig({ options: { zoom: 'false' } })
    onTestFinished(() => applyInstanceConfig(null))
    await open({ zoom_meeting_status: 'create_failed' })

    expect(zoomButton()).toBeUndefined()
    expect(buttonByText('Повторить')).toBeUndefined()
  })

  it('a failed meeting offers the retry, and a successful one brings «Zoom» back', async () => {
    vi.mocked(practicesApi.retryZoomMeeting).mockResolvedValue(
      practice({ zoom_meeting_status: 'active' }),
    )
    await open({ zoom_meeting_status: 'create_failed' })
    expect(zoomButton()).toBeUndefined()
    expect(text()).toContain('Не удалось создать встречу Zoom')

    vi.mocked(practicesApi.getPractice).mockResolvedValue(
      practice({ zoom_meeting_status: 'active' }),
    )
    buttonByText('Повторить')?.click()
    await flush()

    expect(practicesApi.retryZoomMeeting).toHaveBeenCalledWith('p1')
    expect(myPracticesChangedSpy).toHaveBeenCalled()
    expect(zoomButton()?.disabled).toBe(false)
  })

  it('an answer asked for before the retry does not undo it', async () => {
    let late: (p: PracticeResponse) => void = () => {}
    const failed = practice({ zoom_meeting_status: 'create_failed' })
    vi.mocked(practicesApi.retryZoomMeeting).mockResolvedValue(
      practice({ zoom_meeting_status: 'active' }),
    )
    masterState.practices = [failed]
    vi.mocked(practicesApi.getPractice)
      .mockReturnValueOnce(new Promise((resolve) => (late = resolve)))
      .mockResolvedValue(practice({ zoom_meeting_status: 'active' }))
    mount()
    await flush()
    buttonByText('Повторить')?.click()
    await flush()
    late(failed)
    await flush()

    expect(zoomButton()?.disabled).toBe(false)
  })

  it('a re-read that fails after the retry keeps the screen as it was', async () => {
    vi.mocked(practicesApi.retryZoomMeeting).mockResolvedValue(
      practice({ zoom_meeting_status: 'active' }),
    )
    await open({ zoom_meeting_status: 'create_failed' })

    vi.mocked(practicesApi.getPractice).mockRejectedValue(new Error('offline'))
    buttonByText('Повторить')?.click()
    await flush()

    expect(buttonByText('Повторить')).toBeDefined()
    expect(toastError).not.toHaveBeenCalled()
  })

  describe('on meet (FE-505)', () => {
    const ACTION = 'user.screens.meetCall.move.action'

    async function confirmMove(): Promise<void> {
      buttonByText(ACTION)?.click()
      await flush()
      document
        .querySelector<HTMLElement>('[data-testid="move-to-zoom"] button:last-of-type')
        ?.click()
      await flush()
    }

    it('«Начать», and no move while nothing went wrong', async () => {
      await open({ zoom_meeting_status: null, meeting_platform: 'meet' })

      expect(buttonByText('Начать')?.disabled).toBe(false)
      expect(buttonByText(ACTION)).toBeUndefined()
    })

    it('its call did not open: moved from here, then on to the live screen', async () => {
      useMeetOutageStore().remember('p1')
      vi.mocked(practicesApi.moveToZoom).mockResolvedValue({ kind: 'host', platform: 'zoom' })
      await open({ zoom_meeting_status: null, meeting_platform: 'meet' })
      await confirmMove()

      expect(push).toHaveBeenCalledWith({
        name: 'master-practice-live',
        params: { practiceId: 'p1' },
      })
    })

    it('refused for good: the screen asks where the practice meets now', async () => {
      useMeetOutageStore().remember('p1')
      vi.mocked(practicesApi.moveToZoom).mockRejectedValue(
        new ApiResponseError(409, 'over', 'practice_over'),
      )
      await open({ zoom_meeting_status: null, meeting_platform: 'meet' })
      vi.mocked(practicesApi.getPractice).mockResolvedValue(
        practice({ zoom_meeting_status: 'active', meeting_platform: 'zoom' }),
      )
      await confirmMove()

      expect(buttonByText(ACTION)).toBeUndefined()
      expect(zoomButton()?.disabled).toBe(false)
    })
  })

  it('re-asks for a cached meeting that was still being created', async () => {
    masterState.practices = [practice({ zoom_meeting_status: 'pending_creation' })]
    await open({})

    expect(practicesApi.getPractice).toHaveBeenCalledWith('p1')
    expect(zoomButton()?.disabled).toBe(false)
  })
})

describe('MasterPracticeDetailView -- audience_unavailable (FE-24 / GT P5)', () => {
  it('flag true: the warning renders and offers no way into the editor (BE-74)', async () => {
    // Before BE-74 the banner said "Change the audience" and its button opened
    // the edit screen -- right while a school audience could be swapped there.
    // BE-74 made a school practice's audience and school read-only on that
    // screen, and every flagged practice belongs to a school (the flag is set
    // only for 'schools', which the CHECK forbids without one). So the
    // jump led to a screen with nothing to change: the advice and the button
    // are gone, the statement stays.
    vi.mocked(practicesApi.getPractice).mockResolvedValue(
      practice({
        audience_kind: 'schools',
        school_id: 'sc1',
        school_name: 'Тихая школа',
        audience_unavailable: true,
      }),
    )
    mount()
    await flush()

    // THE PAIR: the warning is there and says what it means ...
    const warn = host?.querySelector<HTMLElement>('.pd-audience-warn')
    expect(warn).toBeTruthy()
    expect(warn?.textContent).toContain('Школа недоступна')
    expect(warn?.textContent).toContain('кроме вас и уже записавшихся')
    // ... and carries no control.
    expect(warn?.querySelectorAll('button')).toHaveLength(0)
    warn?.click()
    await flush()
    expect(push).not.toHaveBeenCalledWith({
      name: 'master-practice-edit',
      params: { id: 'p1' },
    })
  })

  it('flag absent/false: no warning at all', async () => {
    mount()
    await flush()

    expect(text()).not.toContain('Школа недоступна')
  })
})

// FE-433: at the computer workplace the screen keeps its header and its data and hands the blocks to
describe('MasterPracticeDetailView -- a personal practice (FE-445)', () => {
  function personal(overrides: Partial<PracticeResponse> = {}): PracticeResponse {
    return practice({ practice_type: 'one_on_one', ...overrides })
  }

  async function mountWith(p: PracticeResponse, { web = false } = {}): Promise<void> {
    vi.mocked(practicesApi.getPractice).mockResolvedValue(p)
    masterWebFrame.value = web
    onTestFinished(() => {
      masterWebFrame.value = false
    })
    mount()
    await flush()
    await vi.dynamicImportSettled()
    await flush()
  }

  function stub(): HTMLElement | null {
    return host?.querySelector<HTMLElement>('[data-testid="personal-stub"]') ?? null
  }

  it('hands the card the practice and its participants', async () => {
    await mountWith(personal())
    expect(stub()?.textContent).toBe('p1|3')
  })

  it('draws the card inside the computer workplace too', async () => {
    await mountWith(personal(), { web: true })
    expect(
      host?.querySelector('[data-testid="master-web-practice"] [data-testid="personal-stub"]'),
    ).not.toBeNull()
  })

  it.each([false, true])('draws no card for another format (computer: %s)', async (web) => {
    await mountWith(practice(), { web })
    expect(stub()).toBeNull()
  })

  it.each([false, true])('draws no card on a finished practice (computer: %s)', async (web) => {
    await mountWith(personal({ status: 'completed' }), { web })
    expect(stub()).toBeNull()
  })

  it('reads the practice and the participants again when the card says something moved', async () => {
    await mountWith(personal())
    vi.mocked(practicesApi.getPractice).mockResolvedValue(personal({ title: 'Теперь для Анны' }))
    vi.mocked(practicesApi.getAttendance).mockResolvedValue(attendance({ total: 1 }))

    personalPanel.changed()
    await flush()

    expect(text()).toContain('Теперь для Анны')
    expect(stub()?.textContent).toBe('p1|1')
  })

  it('keeps what is on screen when the read after a change does not come', async () => {
    await mountWith(personal({ title: 'Как было' }))
    vi.mocked(practicesApi.getPractice).mockClear().mockRejectedValue(new Error('offline'))

    personalPanel.changed()
    await flush()

    expect(practicesApi.getPractice).toHaveBeenCalledTimes(1)
    expect(text()).toContain('Как было')
    expect(stub()).not.toBeNull()
  })
})

// MasterWebPracticeDetail (a lazy chunk). These tests drive the view through the real DOM of that
// component, as the tests above drive the phone's blocks.
describe('MasterPracticeDetailView at the computer workplace (FE-433)', () => {
  async function mountWeb(): Promise<void> {
    masterWebFrame.value = true
    onTestFinished(() => {
      masterWebFrame.value = false
    })
    mount()
    await flush()
    // The web practice is its own chunk: a lazy import, then the render.
    await vi.dynamicImportSettled()
    await flush()
  }

  function webButton(label: string): HTMLButtonElement | undefined {
    return Array.from(
      host?.querySelectorAll<HTMLButtonElement>('[data-testid="master-web-practice"] button') ?? [],
    ).find((b) => norm(b.textContent).trim() === label)
  }

  function rowTexts(): string[][] {
    return Array.from(host?.querySelectorAll('[data-testid="console-table-row"]') ?? []).map(
      (row) =>
        Array.from(row.querySelectorAll('[role="cell"]')).map((cell) =>
          // The "who" cell holds an avatar with initials: the name is its own line.
          norm(cell.querySelector('.person-cell__name')?.textContent ?? cell.textContent).trim(),
        ),
    )
  }

  function figures(): string[][] {
    return Array.from(host?.querySelectorAll('.console-stat') ?? []).map((stat) => [
      norm(stat.querySelector('.console-stat__label')?.textContent).trim(),
      norm(stat.querySelector('.console-stat__value')?.textContent).trim(),
    ])
  }

  describe('an upcoming practice', () => {
    it('a personal practice opened from the list says who it is for (FE-444)', async () => {
      masterState.practices = [practice({ practice_type: 'one_on_one', addressee_name: null })]
      vi.mocked(practicesApi.getPractice).mockResolvedValue(
        practice({ practice_type: 'one_on_one', addressee_name: 'Анна Пример' }),
      )
      await mountWeb()

      expect(
        host?.querySelector('[data-testid="master-web-practice-addressee"]')?.textContent,
      ).toContain('Анна Пример')
    })

    it("names the screen by the practice and draws the console's blocks, not the phone's", async () => {
      await mountWeb()

      expect(norm(host?.querySelector('.v-header__title')?.textContent).trim()).toBe(
        'Утренняя практика',
      )
      expect(host?.querySelector('[data-testid="master-web-practice"]')).not.toBeNull()
      expect(host?.querySelector('.hero-card')).toBeNull()
      expect(host?.querySelector('.pd-prow')).toBeNull()
      expect(host?.querySelector('.v-stat')).toBeNull()
      // The «…» menu is the phone's: the workplace has the buttons.
      expect(byAria('Меню')).toBeNull()
    })

    it('lists the booked participants with their status and counts the free seats', async () => {
      await mountWeb()

      expect(rowTexts()).toEqual([
        ['Участник 1', 'Записан'],
        ['Участник 2', 'Записан'],
        ['Участник 3', 'Записан'],
      ])
      // Three of ten seats are taken.
      expect(figures()).toEqual([
        ['Записалось', '3'],
        ['Свободно', '7'],
      ])
      expect(
        norm(host?.querySelector('[data-testid="master-web-practice-state"]')?.textContent).trim(),
      ).toBe('Предстоит')
    })

    it('shows the practice data on the right and only the text blocks the practice has', async () => {
      vi.mocked(practicesApi.getPractice).mockResolvedValue(
        practice({
          description: 'Про дыхание',
          contraindications: null,
          what_to_prepare: 'Коврик',
        }),
      )
      await mountWeb()

      expect(
        norm(host?.querySelector('[data-testid="master-web-practice-when"]')?.textContent),
      ).toContain('22 июля')
      expect(text()).toContain('Про дыхание')
      expect(text()).toContain('Коврик')
      expect(text()).not.toContain('Противопоказания')
    })

    it('«Edit» opens the edit screen of THIS practice', async () => {
      await mountWeb()
      webButton('Редактировать')?.click()

      expect(push).toHaveBeenCalledWith({ name: 'master-practice-edit', params: { id: 'p1' } })
    })

    it('cancels a scheduled practice through the same dialog as the phone: «cancel», never «delete»', async () => {
      await mountWeb()
      webButton('Отменить практику')?.click()
      await flush()

      expect(dialogText()).toContain('Отменить практику?')
      expect(dialogText()).not.toContain('Удалить черновик практики?')

      dialogButton('Отменить')?.click()
      await flush()

      expect(practicesApi.cancelPractice).toHaveBeenCalledExactlyOnceWith('p1', 'this', undefined)
      expect(practicesApi.deletePractice).not.toHaveBeenCalled()
    })

    it('deletes a draft, and only through its own confirmation', async () => {
      vi.mocked(practicesApi.getPractice).mockResolvedValue(practice({ status: 'draft' }))
      await mountWeb()
      expect(
        norm(host?.querySelector('[data-testid="master-web-practice-state"]')?.textContent).trim(),
      ).toBe('Черновик')

      webButton('Удалить')?.click()
      await flush()
      expect(dialogText()).toContain('Удалить черновик практики?')
      expect(practicesApi.deletePractice).not.toHaveBeenCalled()

      dialogButton('Удалить')?.click()
      await flush()

      expect(practicesApi.deletePractice).toHaveBeenCalledExactlyOnceWith('p1')
      expect(practicesApi.cancelPractice).not.toHaveBeenCalled()
    })

    it.each(['draft', 'completed', 'cancelled'] as const)(
      'FE-454: offers no link to copy for a %s practice',
      async (status) => {
        vi.mocked(practicesApi.getPractice).mockResolvedValue(
          withPublicLink(practice({ status }), 'https://velo.example/z/Ab12'),
        )
        await mountWeb()

        expect(host?.querySelector('[data-testid="master-web-practice-about"]')).not.toBeNull()
        expect(host?.querySelector('[data-testid="master-web-practice-link"]')).toBeNull()
      },
    )

    it('copies the message with OUR public link, and offers none when the API gave none', async () => {
      vi.mocked(practicesApi.getPractice).mockResolvedValue(
        withPublicLink(practice(), 'https://velo.example/z/Ab12'),
      )
      await mountWeb()
      webButton('Копировать')?.click()
      await flush()

      expect(writeText).toHaveBeenCalledExactlyOnceWith(
        'Утренняя практика\n22 июля, 10:00 (UTC±0)\nhttps://velo.example/z/Ab12',
      )
      expect(toastSuccess).toHaveBeenCalled()

      app?.unmount()
      host?.remove()
      vi.mocked(practicesApi.getPractice).mockResolvedValue(withPublicLink(practice(), null))
      await mountWeb()
      expect(webButton('Копировать')).toBeUndefined()
    })

    it('«Zoom» enters the live screen of the master own practice; a failed meeting is the retry', async () => {
      vi.mocked(practicesApi.getPractice).mockResolvedValue(
        practice({ zoom_meeting_status: 'active' }),
      )
      await mountWeb()
      webButton('Zoom')?.click()

      expect(push).toHaveBeenCalledWith({
        name: 'master-practice-live',
        params: { practiceId: 'p1' },
      })

      app?.unmount()
      host?.remove()
      vi.mocked(practicesApi.retryZoomMeeting).mockResolvedValue(
        practice({ zoom_meeting_status: 'active' }),
      )
      vi.mocked(practicesApi.getPractice).mockResolvedValue(
        practice({ zoom_meeting_status: 'create_failed' }),
      )
      await mountWeb()
      expect(webButton('Zoom')).toBeUndefined()
      expect(text()).toContain('Не удалось создать встречу Zoom')

      webButton('Повторить')?.click()
      await flush()
      expect(practicesApi.retryZoomMeeting).toHaveBeenCalledExactlyOnceWith('p1')
    })

    it("offers no «Zoom» on somebody else's practice", async () => {
      authState.user = { id: 'master_2' }
      vi.mocked(practicesApi.getPractice).mockResolvedValue(
        practice({ zoom_meeting_status: 'active' }),
      )
      await mountWeb()

      expect(webButton('Zoom')).toBeUndefined()
    })

    it('switched-off Zoom option (FE-163): neither «Zoom» nor the retry of a failed meeting', async () => {
      applyInstanceConfig({ options: { zoom: 'false' } })
      onTestFinished(() => applyInstanceConfig(null))
      vi.mocked(practicesApi.getPractice).mockResolvedValue(
        practice({ zoom_meeting_status: 'create_failed' }),
      )
      await mountWeb()

      expect(webButton('Zoom')).toBeUndefined()
      expect(webButton('Повторить')).toBeUndefined()
      expect(text()).not.toContain('Не удалось создать встречу Zoom')
    })

    it('says so when the school stopped matching, with no control in the warning', async () => {
      vi.mocked(practicesApi.getPractice).mockResolvedValue(
        practice({ audience_unavailable: true }),
      )
      await mountWeb()

      const warn = host?.querySelector('[data-testid="master-web-practice-audience"]')
      expect(warn?.textContent).toContain('Школа недоступна')
      expect(warn?.querySelectorAll('button')).toHaveLength(0)
    })

    it('a failed attendance read keeps the screen, shows dashes and retries on its own button', async () => {
      vi.mocked(practicesApi.getAttendance)
        .mockRejectedValueOnce(new ApiResponseError(500, 'Не отвечает', 'server_error'))
        .mockResolvedValue(attendance({ total: 7 }))
      await mountWeb()

      expect(text()).toContain('Не удалось загрузить посещаемость')
      expect(text()).not.toContain('Ошибка загрузки')
      expect(figures()[0]).toEqual(['Записалось', '—'])
      expect(rowTexts()).toEqual([])

      webButton('Повторить')?.click()
      await flush()

      expect(practicesApi.getAttendance).toHaveBeenCalledTimes(2)
      expect(text()).not.toContain('Не удалось загрузить посещаемость')
      expect(figures()[0]).toEqual(['Записалось', '7'])
    })

    it('says that nobody has booked yet instead of drawing an empty table', async () => {
      vi.mocked(practicesApi.getAttendance).mockResolvedValue(attendance({ total: 0, items: [] }))
      await mountWeb()

      expect(text()).toContain('Пока никто не записался')
      expect(figures()).toEqual([
        ['Записалось', '0'],
        ['Свободно', '10'],
      ])
    })
  })

  describe('a finished practice', () => {
    beforeEach(() => {
      vi.mocked(practicesApi.getPractice).mockResolvedValue(practice({ status: 'completed' }))
      vi.mocked(practicesApi.getAttendance).mockResolvedValue(
        attendance({
          total: 3,
          attended: 2,
          no_show: 1,
          pending: 0,
          items: [
            rosterItem(1, { status: 'attended', checkin: { mood: 9, comment: null } }),
            rosterItem(2, { status: 'attended' }),
            rosterItem(3, { status: 'no_show' }),
          ],
        }),
      )
    })

    it('tells who came and who did not, with the check-in mood of those who left one', async () => {
      await mountWeb()

      expect(rowTexts().map((row) => [row[0], row[2]])).toEqual([
        ['Участник 1', 'Был'],
        ['Участник 2', 'Был'],
        ['Участник 3', 'Не пришёл'],
      ])
      // A mood face for the one who checked in, a dash for the rest.
      const moods = Array.from(
        host?.querySelectorAll('[data-testid="console-table-row"]') ?? [],
      ).map((row) => row.querySelectorAll('[role="cell"]')[1]?.querySelector('svg, img') !== null)
      expect(moods).toEqual([true, false, false])
      expect(figures()).toEqual([
        ['Записалось', '3'],
        ['Присутствовало', '2'],
        ['Не пришли', '1'],
      ])
      expect(
        norm(host?.querySelector('[data-testid="master-web-practice-state"]')?.textContent).trim(),
      ).toBe('Завершена')
    })

    it('offers the check-ins and the attendance list, and no edit, cancel or Zoom', async () => {
      await mountWeb()

      webButton('Check-ins')?.click()
      expect(push).toHaveBeenLastCalledWith({ name: 'master-attendance', params: { id: 'p1' } })
      webButton('Посещаемость')?.click()
      expect(push).toHaveBeenLastCalledWith({
        name: 'master-attendance-roster',
        params: { id: 'p1' },
      })
      expect(webButton('Редактировать')).toBeUndefined()
      expect(webButton('Отменить практику')).toBeUndefined()
      expect(webButton('Zoom')).toBeUndefined()
    })

    it("lists the participants' reviews and the rating shares, 10 first and the rest on request", async () => {
      insightsFixture = insights({ fire: 1, good: 1 })
      const many = Array.from({ length: 12 }, (_, i) =>
        review(i + 1, { comment: i === 0 ? 'Спасибо!' : null }),
      )
      vi.mocked(practicesApi.getPracticeReviews).mockResolvedValue(reviewsPage(many, 12))
      await mountWeb()

      const reviewsCard = host?.querySelector('[data-testid="master-web-practice-reviews"]')
      expect(
        reviewsCard?.querySelectorAll('[data-testid="master-web-practice-review"]'),
      ).toHaveLength(10)
      expect(norm(reviewsCard?.textContent)).toContain('«Спасибо!»')
      expect(badgeTexts()).toHaveLength(5)

      webButton('посмотреть еще')?.click()
      await flush()

      expect(
        reviewsCard?.querySelectorAll('[data-testid="master-web-practice-review"]'),
      ).toHaveLength(12)
    })

    it('offers no "more" button while ten reviews or fewer are all there is', async () => {
      vi.mocked(practicesApi.getPracticeReviews).mockResolvedValue(
        reviewsPage(Array.from({ length: 10 }, (_, i) => review(i + 1))),
      )
      await mountWeb()

      expect(host?.querySelectorAll('[data-testid="master-web-practice-review"]')).toHaveLength(10)
      expect(webButton('посмотреть еще')).toBeUndefined()
      expect(webButton('Показать ещё')).toBeUndefined()
    })

    it('opening the page reads the next one at once, and «Show more» goes on while there is more', async () => {
      const page = (from: number, count: number) =>
        Array.from({ length: count }, (_, i) => review(from + i))
      vi.mocked(practicesApi.getPracticeReviews)
        .mockResolvedValueOnce(reviewsPage(page(1, 20), 45))
        .mockResolvedValueOnce(reviewsPage(page(21, 20), 45))
        .mockResolvedValueOnce(reviewsPage(page(41, 5), 45))
      await mountWeb()
      const shown = () =>
        host?.querySelectorAll('[data-testid="master-web-practice-review"]').length

      webButton('посмотреть еще')?.click()
      await flush()
      // Opening the preview asks for the page after the first (the phone's rule).
      expect(practicesApi.getPracticeReviews).toHaveBeenLastCalledWith('p1', 20, 20)
      expect(shown()).toBe(40)

      webButton('Показать ещё')?.click()
      await flush()

      expect(practicesApi.getPracticeReviews).toHaveBeenLastCalledWith('p1', 20, 40)
      expect(shown()).toBe(45)
      expect(webButton('Показать ещё')).toBeUndefined()
    })

    it('says "no reviews yet", and a failed read is a retry, not "no reviews"', async () => {
      await mountWeb()
      expect(text()).toContain('Отзывов пока нет')

      app?.unmount()
      host?.remove()
      vi.mocked(practicesApi.getPracticeReviews)
        .mockRejectedValueOnce(new Error('offline'))
        .mockResolvedValue(reviewsPage([review(1)]))
      await mountWeb()
      expect(text()).not.toContain('Отзывов пока нет')
      expect(
        host?.querySelector('[data-testid="master-web-practice-reviews-failed"]'),
      ).not.toBeNull()

      webButton('Повторить')?.click()
      await flush()

      expect(host?.querySelectorAll('[data-testid="master-web-practice-review"]')).toHaveLength(1)
    })

    it('a cancelled practice reads "Cancelled" and offers the same read-only actions', async () => {
      vi.mocked(practicesApi.getPractice).mockResolvedValue(practice({ status: 'cancelled' }))
      await mountWeb()

      expect(
        norm(host?.querySelector('[data-testid="master-web-practice-state"]')?.textContent).trim(),
      ).toBe('Отменена')
      expect(webButton('Check-ins')).toBeDefined()
      expect(webButton('Отменить практику')).toBeUndefined()
    })
  })

  it("leaves the phone's screen as it was while the workplace is off", async () => {
    mount()
    await flush()

    expect(host?.querySelector('[data-testid="master-web-practice"]')).toBeNull()
    expect(host?.querySelector('.hero-card')).not.toBeNull()
    expect(byAria('Меню')).not.toBeNull()
    expect(norm(host?.querySelector('.v-header__title')?.textContent).trim()).toBe('Практика')
  })
})
