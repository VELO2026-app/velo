// =============================================================================
// VELO Frontend -- MasterDashboardView Screen Tests
// =============================================================================
//
// The master's home screen, and the first thing they see every session. Nothing
// on it is stored: ten computeds turn a raw practice page plus one stats payload
// into the two numbers, the two cards and the one CTA a master reads to decide
// what to do today. Every value is DERIVED, so a wrong one is silent -- there is
// nothing on the screen to contradict it. Hence: these tests assert the VALUES
// the computeds produce (the composed "Tomorrow, 07:00, 45 min" line, "+23%",
// "12"), not that a
// fetch fired (SC-02). The two call-shape assertions in this file are flagged
// where they appear, and each is there because the argument IS the behaviour and
// nothing rendered can distinguish it.
//
// PATTERN C (hybrid), and both halves are driven per the skill's warning that
// mocking one layer for both guts the test:
//   - DATA HALF: the profile and the practice lists from the REAL Colada
//     queries (useMasterProfile, useMyPractices); role / user / updateProfile
//     from a REAL useAuthStore. Real holders, not mocked ones --
//     `nearestPractices` hangs off the reactive upcoming list and
//     `isNewMaster` off the two lists' totals,
//     and a hand-rolled fake is exactly the kind of thing that is quietly
//     non-reactive: the test would then prove the fixture, not the screen.
//   - LOCAL-REF HALF: `period`, `stats` and the 60s `now` clock are the screen's
//     OWN refs (.vue:240,256,302), fed by a direct getMasterStats call. The
//     period toggle is driven by a real DOM click on the real VSegmentTrack.
//   Both stores read `@/api/masters` / `@/api/users`, so mocking those two
//   modules seams every half at once. ONE real Pinia goes to setActivePinia AND
//   app.use (SC-03).
//
// TIME IS PINNED to 2026-07-20T12:00:00Z, with fake timers, because this screen
// reads the WALL CLOCK in two places that decide what renders:
//   - `now = ref(Date.now())` + a 60s setInterval (.vue:302-303,384-386), which
//     `nearestPractices` cuts on via practiceHasEnded (.vue:308).
//   - formatDateShort (utils/format.ts:65-85) internally compares against
//     `new Date()` to emit the today / tomorrow labels
//     (i18n:common.today / i18n:common.tomorrow).
// Unpinned, the card list and every date line below are a different answer at a
// different hour, and a different one again in CI (SC-04). All fixtures are
// LITERAL datetimes chosen against that frozen instant, never `Date.now() + n`.
//
// THE RUNNER'S TIMEZONE CANNOT LEAK either, and that is a property of the
// FIXTURES, not of the config: this screen renders each practice in the
// practice's OWN zone (`formatDateShort(p.scheduled_at, p.timezone)`, .vue:319-320),
// so every fixture below carries an explicit `timezone` and no formatter is
// ever left to default to the host. TZ_SORT_A / TZ_SORT_B deliberately carry
// NON-UTC zones whose local-wall-clock order disagrees with their absolute
// order -- the only way to prove ordering is server-owned (T22-3, PROMPT №561:
// the old client-side localSortKey re-sort is retired) rather than re-derived.
//
// v-if, not v-show (SC-14): grepped -- this template has no v-show, so a pane
// that is not on screen is genuinely absent from the DOM and host.textContent
// spans only what is rendered. Queries are still scoped per practice block.
//
// NBSP (velo-idiom §11): no money is formatted here -- income_cents is returned
// by the stats endpoint and deliberately NOT rendered (.vue:253-254), formatMoney
// is not imported. The trap still gets its guard: Intl's date/time formatters
// emit U+00A0 on some ICU builds, and norm() costs nothing. Written as ESCAPES,
// never literal characters -- a literal NBSP is invisible in a diff and the next
// editor "tidies" it into a plain space without ever seeing what they broke.
// U+2212 (MINUS SIGN, the screen's own negative sign, .vue:274) and U+2014 (EM
// DASH, the "no data" placeholder, .vue:263) go through MINUS / DASH for the same
// reason: the glyphs are indistinguishable from their ASCII lookalikes.
//
// SC-13 -- the reap. This screen teleports ONE thing: the onboarding overlay
// (.vue:203-211). Unlike VModal / VBottomSheet it is a bare `v-if` with NO
// <Transition>, so app.unmount() really does reap it and SC-13b does not apply
// (`toBeNull()` on it is honest, and is used below). The afterEach purge is here
// anyway: unconditional, idempotent, free when unnecessary, and the day someone
// wraps that overlay in a <Transition> it is the difference between one red test
// and an afternoon debugging a healthy screen.
//
// TWO COMMENTS IN THE SOURCE ARE STALE, and the tests below assert the CODE:
//   - .vue:20-21 claimed "Stats: only the practices total is real;
//     participants/income + all deltas and the week/month period scoping have
//     no API -> toggle visual-only". Untrue since E7: loadStats really calls
//     GET /masters/me/stats?period and watch(period) really refetches
//     (.vue:258-260,288-292). Asserted as the live behaviour it is.
//   - The old "My students (stub -- no screen yet)" claim. Untrue: onGroups()
//     pushes to
//     'master-groups' (P2, PROMPT №591 -- was onStudents/'master-students')
//     and that route exists and resolves MasterGroupsView. It navigates.
// Both reported. Neither faked.
//
// No order dependence: every test mounts its own app, beforeEach builds a fresh
// Pinia and re-arms every mock. Declaration order is execution order (no shuffle
// is configured), but nothing here relies on it.
// =============================================================================

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createTestI18n } from '@/locales/testing'
import { declarationsOf } from '@/styles/declarationsOf.test.fixture'
import { describe, it, expect, vi, beforeEach, afterEach, onTestFinished } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import { setActivePinia, createPinia, type Pinia } from 'pinia'
import { PiniaColada } from '@pinia/colada'
import { coladaOptions } from '@/composables/queries/setup'
import MasterDashboardView from '@/views/master/MasterDashboardView.vue'
import { pressOnDots } from '@/views/carousel.test.fixture'
import * as mastersApi from '@/api/masters'
import * as usersApi from '@/api/users'
import * as practicesApi from '@/api/practices'
import * as notificationsApi from '@/api/notifications'
import { ApiResponseError } from '@/api/client'
import { useAuthStore } from '@/stores/auth'
import { applyInstanceConfig } from '@/platform/instance'
import { useCallOutageStore } from '@/stores/callOutage'
import { masterWebFrame } from '@/utils/masterWeb'
import type {
  PracticeResponse,
  MasterProfileResponse,
  MasterStatsResponse,
  UserResponse,
} from '@/api/types'
import type { NotificationList } from '@/api/notifications'

// Both real stores under this screen read from these two modules, so auto-mocking
// them seams the data half whole. ApiResponseError stays REAL (it lives in
// @/api/client, untouched), so the profile-error branch is driven by the real class.
vi.mock('@/api/masters')
vi.mock('@/api/users')
// T-26 (PROMPT №704): the bell badge's seam.
vi.mock('@/api/notifications')

// The retry and the move are the network calls worth mocking; the rest of the
// module stays real.
vi.mock('@/api/practices', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/practices')>()
  return { ...actual, retryMeeting: vi.fn(), moveMeeting: vi.fn() }
})

const push = vi.fn()
vi.mock('vue-router', () => ({
  useRouter: () => ({ push, back: vi.fn() }),
}))

const toastInfo = vi.fn()
const toastError = vi.fn()
const toastSuccess = vi.fn()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ info: toastInfo, success: toastSuccess, error: toastError }),
}))

// The button of the call routes through the platform abstraction (.vue:339-345), not
// window.open -- mocking the seam the screen imports (velo-idiom §4). `name` is
// here because the REAL auth store imports this module too (stores/auth.ts:19).
//
// A GETTER over a mutable module-scope object, not a bare `openLink` in the
// literal (velo-idiom §5, verbatim from stores/auth.test.ts:53-59). This is not
// style: vi.mock is hoisted above the imports, and stores/auth.ts imports
// @/platform, so this factory RUNS during the import of the .vue -- before the
// test file's own consts are initialised. A bare reference is evaluated right
// there and dies with «Cannot access 'openLink' before initialization». The
// vue-router / useToast factories above survive it only because their spies sit
// inside a NESTED arrow (useRouter()) that nobody calls until mount. The getter
// buys this one the same deferral.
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
// The frozen instant, and the characters that lie in a diff
// -----------------------------------------------------------------------------

const NOW = new Date('2026-07-20T12:00:00Z')

/** U+2212 MINUS SIGN -- the screen's own negative delta sign (.vue:274), NOT '-'. */
const MINUS = '\u2212'
/** U+2014 EM DASH -- the "no data yet" stat placeholder (.vue:263,266). */
const DASH = '\u2014'

const EMPTY_NEW = `Данных пока нет ${DASH} создайте первую практику`

// -----------------------------------------------------------------------------
// Fixtures. Every datetime is a literal picked against NOW; every practice
// carries an explicit timezone (see the banner).
// -----------------------------------------------------------------------------

// T-26 (PROMPT №704) -> FE-11 recipe (owner ask 2026-09-08): the bell dot's
// only input. Items are irrelevant to this screen (it only reads `.unread`)
// -- MasterInboxView.test.ts covers items.
function notificationPage(overrides: Partial<NotificationList> = {}): NotificationList {
  return { items: [], next_cursor: null, unread: 0, ...overrides }
}

function practice(id: string, overrides: Partial<PracticeResponse> = {}): PracticeResponse {
  return {
    id,
    master_id: 'm1',
    master_name: 'Мастер',
    practice_type: 'live',
    status: 'scheduled',
    title: `Практика ${id}`,
    description: null,
    scheduled_at: '2026-07-25T10:00:00Z',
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
    entry_state: 'pending',
    ...overrides,
  }
}

// Tomorrow 07:00 UTC, 45 min -> the "Tomorrow, 07:00, 45 min" card line. The
// soonest.
const P_SOON = practice('p1', {
  title: 'Утренняя практика',
  scheduled_at: '2026-07-21T07:00:00Z',
  duration_minutes: 45,
  current_participants: 5,
  max_participants: 20,
  checkin_count: 3,
})
// Five days out, 90 min -> the "25 July, 10:00, 1 h 30 m" line. Second in the
// list.
const P_LATER = practice('p2', {
  title: 'Вечерняя практика',
  scheduled_at: '2026-07-25T10:00:00Z',
  duration_minutes: 90,
  current_participants: 8,
  max_participants: 12,
})
// Third-soonest: exists only to prove the slice(0,2) preview cap (.vue:313).
const P_THIRD = practice('p3', {
  title: 'Третья практика',
  scheduled_at: '2026-07-28T10:00:00Z',
})
// Started 15 min ago, still running -> practiceHasEnded is false, status 'live'.
// Sorts FIRST, ahead of P_SOON.
const P_LIVE = practice('p4', {
  title: 'Идёт сейчас',
  status: 'live',
  scheduled_at: '2026-07-20T11:45:00Z',
  duration_minutes: 60,
})
// Ends at EXACTLY the frozen instant (11:00 + 60 min = 12:00:00Z). practiceHasEnded
// is `nowMs >= end` (utils/practiceStatus.ts:54), so this is the boundary case and
// it must be treated as OVER. Chosen deliberately: an off-by-one to `>` would keep
// a finished practice on the dashboard, and only an exact-boundary fixture catches it.
const P_JUST_ENDED = practice('p5', {
  title: 'Только что закончилась',
  scheduled_at: '2026-07-20T11:00:00Z',
  duration_minutes: 60,
})
const P_DRAFT = practice('p6', { title: 'Черновик', status: 'draft' })
const P_CANCELLED = practice('p7', { title: 'Отменённая', status: 'cancelled' })
const P_COMPLETED = practice('p8', { title: 'Завершённая', status: 'completed' })

// A series, for the meta rows the live card renders only when the data exists.
const P_SERIES = practice('s1', {
  title: 'Серия',
  practice_type: 'series',
  scheduled_at: '2026-07-22T09:00:00Z',
  recurrence_days: [1, 3, 5],
  total_sessions: 8,
  completed_sessions: 3,
  checkin_count: 4,
  max_participants: 10,
  current_participants: 6,
})

const PROFILE: MasterProfileResponse = {
  user_id: 'm1',
  status: 'verified',
  display_name: 'Мастер',
  bio: null,
  methods: [],
  languages: [],
  topic_ids: [],
  gender: null,
  experience_years: 3,
  frozen_cents: 0,
  available_cents: 0,
  min_withdrawal_cents: 1000,
  withdrawal_fee_cents: 0,
  payout: null,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: null,
  rejection_reason: null,
}

// Week vs month differ on EVERY figure on purpose -- equal numbers would let a
// toggle that refetches nothing pass. -8.6 rounds to -9 (JS rounds away from
// zero), which is the rounding the screen relies on (.vue:272).
const STATS_WEEK: MasterStatsResponse = {
  practices_count: 12,
  practices_delta_pct: 23.4,
  participants_count: 148,
  participants_delta_pct: -8.6,
  income_cents: 123456,
  income_delta_pct: 10,
}
// practices_delta_pct: 0 -> «0%» + muted. participants_delta_pct: null -> hidden.
const STATS_MONTH: MasterStatsResponse = {
  practices_count: 40,
  practices_delta_pct: 0,
  participants_count: 500,
  participants_delta_pct: null,
  income_cents: 900000,
  income_delta_pct: null,
}
// FE-66: quarter joins the toggle (BE-28). Same rule as the pair above: every
// figure differs from both week and month, so a toggle that refetches nothing
// cannot pass. All deltas positive this time -- a growing quarter reads upward.
const STATS_QUARTER: MasterStatsResponse = {
  practices_count: 131,
  practices_delta_pct: 12.5,
  participants_count: 1421,
  participants_delta_pct: 5.4,
  income_cents: 3456000,
  income_delta_pct: 7.7,
}
// Owner 2026-10-01: day 1 of a month/quarter -- the backend's honest calendar
// answer when nothing has completed yet. The -100 deltas ride along to prove
// the screen withholds the chip for a zero value instead of showing them.
const STATS_ZERO_DAY: MasterStatsResponse = {
  practices_count: 0,
  practices_delta_pct: -100,
  participants_count: 0,
  participants_delta_pct: -100,
  income_cents: 0,
  income_delta_pct: null,
}

function user(overrides: Partial<UserResponse> = {}): UserResponse {
  return {
    id: 'm1',
    telegram_id: 1,
    role: 'master',
    first_name: 'Мастер',
    last_name: null,
    avatar_url: null,
    timezone: 'UTC',
    language: 'ru',
    is_active: true,
    balance_cents: 0,
    created_at: '2026-01-01T00:00:00Z',
    last_login_at: null,
    onboarding_completed: true,
    // The steady state: a master who has already seen the carousel. Set false in
    // the onboarding block below, and ONLY there -- otherwise the overlay would
    // sit over every other test in this file.
    master_onboarding_completed: true,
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

function page(items: PracticeResponse[], total = items.length, offset = 0) {
  return { items, total, limit: 20, offset }
}

// T22-3 (PROMPT №561): the server now owns both the filter AND the ordering
// per bucket -- nearestPractices no longer re-sorts client-side (.vue), so
// the fake server must actually behave like one. Mirrors
// listing_service.py's bucket semantics: "upcoming" = draft/scheduled/live,
// nearest first BY ABSOLUTE INSTANT (not local wall-clock -- that re-sort is
// retired, see the CR-1 test below); "past" = completed only, most-recent
// first. The dashboard reads BOTH lists (upcoming cards, the totals), so every test that mocks
// getMyPractices needs a bucket-aware response regardless of which bucket
// the test cares about.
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

// The SAME pinia instance goes to setActivePinia and app.use (SC-03): two
// instances means the test drives one store while the screen renders another,
// and every assertion passes while proving nothing.
function mount(): HTMLElement {
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp(MasterDashboardView).use(createTestI18n())
  app.use(pinia).use(PiniaColada, coladaOptions)
  app.mount(host)
  return host
}

// COUNTED, not copied (velo-idiom §3, SC-08). The deepest chain onMounted
// (.vue:383-397) kicks off is the practices one (the profile query loads
// alongside it, on its own):
//   (1)-(2) the profile query's getMyMasterProfile, in parallel
//   (3) await getMyPractices inside the Colada infinite query
//   (4)-(6) the entry's state lands -> the computed lists
//   (7) the final re-render.
// loadStats() runs alongside and is 2 deep. Seven counted;
// ten written. Over-counting is free, under-counting fails loudly, and this
// chain grows the moment anything joins that onMounted.
async function flush(): Promise<void> {
  for (let i = 0; i < 10; i++) await nextTick()
}

// Intl groups / spaces with U+00A0, U+202F or U+2009 depending on the Node/ICU
// build, so all three are flattened rather than pinning one and breaking on a
// runtime upgrade for no reason. ESCAPES, never literals (see the banner).
function norm(s: string | null | undefined): string {
  return (s ?? '').replace(/[\u00A0\u202F\u2009]/g, ' ')
}

function text(): string {
  return norm(host?.textContent)
}

// -----------------------------------------------------------------------------
// Scoped queries
// -----------------------------------------------------------------------------

function blocks(): HTMLElement[] {
  return Array.from(host?.querySelectorAll<HTMLElement>('.master-dashboard__practice-block') ?? [])
}
/** The practice block at `index`; the test fails when it is not on screen. */
function blockAt(index: number): HTMLElement {
  const block = blocks()[index]
  if (!block) throw new Error(`no practice block at ${index}`)
  return block
}
function titles(): string[] {
  return blocks().map(
    (b) => b.querySelector('.master-dashboard__practice-title')?.textContent?.trim() ?? '',
  )
}
function subOf(b: HTMLElement): string {
  return norm(b.querySelector('.master-dashboard__practice-sub')?.textContent).trim()
}
function metaOf(b: HTMLElement): string[] {
  return Array.from(b.querySelectorAll('.master-dashboard__meta-item')).map((e) =>
    norm(e.textContent).trim(),
  )
}
/** The card body (tappable), as distinct from the actions row beneath it. */
function cardOf(b: HTMLElement): HTMLElement {
  const card = b.querySelector<HTMLElement>('.master-dashboard__practice-card')
  if (!card) throw new Error('the practice card did not render')
  return card
}
function actionIn(b: HTMLElement, label: string): HTMLButtonElement | undefined {
  return Array.from(
    b.querySelectorAll<HTMLButtonElement>('.master-dashboard__practice-actions button'),
  ).find((btn) => btn.textContent?.trim() === label)
}

/** A stat card's value / delta, found by its LABEL -- the cards are positional otherwise. */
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
function statDelta(label: string): HTMLElement | null {
  return statCard(label).querySelector<HTMLElement>('.v-stat__delta')
}

function periodButton(label: string): HTMLButtonElement | undefined {
  return Array.from(host?.querySelectorAll<HTMLButtonElement>('.v-segment-track__btn') ?? []).find(
    (b) => b.textContent?.trim() === label,
  )
}

/** VCards in document order: [0] is the nearest-practices empty card,
 *  present only when there is nothing to show. ([owner pass] the
 *  weekly-summary (i18n:masterScreens.masterSummary.title)
 *  teaser card that used to be [0] is removed with its section.) */
function cards(): HTMLElement[] {
  return Array.from(host?.querySelectorAll<HTMLElement>('.v-card') ?? [])
}
function nearestEmptyCard(): HTMLElement | undefined {
  return cards()[0]
}

function sectionTitles(): string[] {
  return Array.from(host?.querySelectorAll('.velo-section-title') ?? []).map(
    (h) => h.textContent?.trim() ?? '',
  )
}

/** The zero-state CTA (.vue:89-96). Matched on exact text so the call / Check-ins
 *  card actions can never be mistaken for it. */
function createCta(): HTMLButtonElement | undefined {
  return Array.from(host?.querySelectorAll<HTMLButtonElement>('button.v-btn') ?? []).find(
    (b) => b.textContent?.trim() === 'Создать практику',
  )
}

/** The error states' retry buttons (i18n:common.retry). */
function retryButtons(): HTMLButtonElement[] {
  return Array.from(host?.querySelectorAll('button') ?? []).filter((b) =>
    (b.textContent ?? '').includes('Повторить'),
  )
}

function onboardingOverlay(): HTMLElement | null {
  return document.body.querySelector<HTMLElement>('.master-onboarding-overlay')
}

// -----------------------------------------------------------------------------

beforeEach(() => {
  // Fake timers, not a bare setSystemTime: the screen installs a 60s setInterval
  // (.vue:384-386) that this file drives directly in the clock test below. Nothing
  // in the mount chain awaits a timer (the API is mocked and the Colada lists hold
  // none), and microtasks are not faked, so flush() is unaffected.
  vi.useFakeTimers()
  vi.setSystemTime(NOW)

  pinia = createPinia()
  setActivePinia(pinia)

  vi.mocked(mastersApi.getMyMasterProfile).mockReset().mockResolvedValue(PROFILE)
  vi.mocked(mastersApi.getMyPractices).mockReset()
  mockBucketedPractices([P_LATER, P_SOON, P_THIRD])
  vi.mocked(mastersApi.getMasterStats)
    .mockReset()
    .mockImplementation(async (period) =>
      period === 'quarter' ? STATS_QUARTER : period === 'month' ? STATS_MONTH : STATS_WEEK,
    )
  vi.mocked(usersApi.updateMe)
    .mockReset()
    .mockImplementation(async () => user({ master_onboarding_completed: true }))
  vi.mocked(notificationsApi.listNotifications).mockReset().mockResolvedValue(notificationPage())

  useAuthStore().user = user()

  push.mockReset()
  toastInfo.mockReset()
  toastError.mockReset()
  toastSuccess.mockReset()
  platformState.openLink.mockReset()
  vi.mocked(practicesApi.retryMeeting).mockReset()
})

afterEach(() => {
  vi.unstubAllEnvs()
  app?.unmount()
  host?.remove()
  app = null
  host = null

  // SC-13. This screen's ONLY teleport is the onboarding overlay (.vue:203-211),
  // and it is a bare v-if with no <Transition>, so unmount() genuinely reaps it
  // and this purge is a no-op today. Kept unconditional and idempotent because
  // the day it gains a leave-transition, Vue will park the closed overlay on
  // document.body pending a transitionend happy-dom never fires -- and the next
  // test would then read a corpse belonging to an unmounted app while this
  // screen was innocent. Free insurance against the most expensive mistake in
  // this skill's history.
  document.body.querySelectorAll('.master-onboarding-overlay').forEach((el) => el.remove())

  vi.useRealTimers()
  vi.clearAllMocks()
})

describe('MasterDashboardView', () => {
  // ===========================================================================
  describe('the ladder', () => {
    it('loading: shows the skeleton and NOTHING else while the profile is in flight', async () => {
      vi.mocked(mastersApi.getMyMasterProfile).mockReturnValue(new Promise(() => {}))
      mount()
      await flush()

      expect(host?.querySelector('.master-dashboard__skeleton')).not.toBeNull()
      // The whole body is behind the same v-if (.vue:28-34), so the bell, the
      // stats and the sections must all be absent -- not merely "the loader is
      // also there".
      expect(host?.querySelector('.master-dashboard__bell')).toBeNull()
      expect(host?.querySelectorAll('.v-stat')).toHaveLength(0)
      expect(sectionTitles()).toEqual([])
    })

    it('loading: the practices half has its OWN loader, under a resolved profile', async () => {
      // .vue:120-124 -- practicesLoading gates only the nearest-practices
      // section (i18n:masterScreens.masterDashboard.nearest),
      // so the stats stay on screen while it spins.
      vi.mocked(mastersApi.getMyPractices).mockReturnValue(new Promise(() => {}))
      mount()
      await flush()

      expect(host?.querySelector('.master-dashboard__skeleton')).toBeNull()
      expect(host?.querySelector('.master-dashboard__loading-row')).not.toBeNull()
      expect(blocks()).toHaveLength(0)
      expect(statValue('Практик')).toBe('12')
    })

    it('empty: a brand-new master gets the zero state, not an empty list', async () => {
      mockBucketedPractices([])
      mount()
      await flush()

      expect(blocks()).toHaveLength(0)
      expect(createCta()).toBeDefined()
      expect(norm(nearestEmptyCard()?.textContent).trim()).toBe(EMPTY_NEW)
      expect(sectionTitles()).toEqual(['Ближайшая практика'])
      expect(text()).not.toContain('Не удалось загрузить')
    })

    it('content: renders each upcoming practice with its own date, time and duration', async () => {
      mount()
      await flush()

      expect(titles()).toEqual(['Утренняя практика', 'Вечерняя практика'])
      // FE-300: `DD.MM • HH:MM • duration`, the day and the time read in the
      // practice's zone.
      expect(subOf(blockAt(0))).toBe('21.07 • 07:00 • 45 мин')
      expect(subOf(blockAt(1))).toBe('25.07 • 10:00 • 1 ч 30 м')
      expect(host?.querySelector('.master-dashboard__loading-row')).toBeNull()
      expect(nearestEmptyCard()).toBeUndefined()
    })

    it('content: the meta row carries participants and the owner check-in count', async () => {
      mount()
      await flush()

      // formatParticipants -> «5/20»; checkinLabel -> «3/20» (checkin_count /
      // max_participants, utils/practiceCardMeta.ts:32-36).
      expect(metaOf(blockAt(0))).toEqual(['5/20', '3/20'])
    })

    it('FE-53: a remount re-reads the upcoming bucket, so student-side numbers are not frozen', async () => {
      // The repro: a student books and checks in while the master's app is
      // open. A tab switch remounts this screen over the SAME warm Pinia, and
      // the old mount path (lazy fetchMyPractices) skipped the network on
      // every load after the first -- the card kept rendering the session's
      // first snapshot forever. Asserted on the VALUES (SC-02): only a real
      // refetch can change what the card shows.
      mount()
      await flush()
      expect(metaOf(blockAt(0))).toEqual(['5/20', '3/20'])

      app?.unmount()
      host?.remove()
      app = null
      host = null

      // The student acted: one more booking, one more PRE check-in.
      mockBucketedPractices([
        { ...P_SOON, current_participants: 6, checkin_count: 4 },
        P_LATER,
        P_THIRD,
      ])
      mount()
      await flush()

      expect(titles()).toEqual(['Утренняя практика', 'Вечерняя практика'])
      expect(metaOf(blockAt(0))).toEqual(['6/20', '4/20'])
    })

    it('FE-53: a FAILED remount refresh keeps the previous cards (no zero-state wipe)', async () => {
      // The other half of the fix: refreshInPlace, not refresh. refresh()
      // reset()s the bucket, so a transient failure while RE-entering the
      // dashboard would have wiped cards already on screen into the
      // no-upcoming-practices empty state
      // (i18n:masterScreens.masterDashboard.emptyUpcoming) + the create CTA
      // -- worse than the stale figures
      // it replaced. The freshness check is passive: on failure the old page
      // stays (the stats row, by contrast, shows its error: FE-257).
      mount()
      await flush()
      expect(metaOf(blockAt(0))).toEqual(['5/20', '3/20'])

      app?.unmount()
      host?.remove()
      app = null
      host = null

      vi.mocked(mastersApi.getMyPractices).mockRejectedValue(new TypeError('network down'))
      mount()
      await flush()

      expect(titles()).toEqual(['Утренняя практика', 'Вечерняя практика'])
      expect(metaOf(blockAt(0))).toEqual(['5/20', '3/20'])
      expect(createCta()).toBeUndefined()
    })

    it('content: omits the check-in badge entirely when the count is null', async () => {
      // checkin_count is null for a non-owner read. «0/12» there would fabricate
      // a count for a viewer not entitled to one, so the v-if drops the badge
      // (.vue:156-158). P_LATER carries no checkin_count.
      mount()
      await flush()

      expect(metaOf(blockAt(1))).toEqual(['8/12'])
    })

    it('content: a series adds its weekday list and its remaining-sessions row', async () => {
      mockBucketedPractices([P_SERIES])
      mount()
      await flush()

      // recurrenceLabel([1,3,5]) -> the weekday abbreviations; 8 - 3 = 5 left.
      expect(metaOf(blockAt(0))).toEqual(['6/10', '4/10', 'Пн, Ср, Пт', 'Осталось 5 из 8 занятий'])
      expect(blocks()[0]?.querySelector('.master-dashboard__practice-meta--row2')).not.toBeNull()
    })

    it('a FAILED profile load shows an error with «Повторить», not a normal dashboard (FE-200)', async () => {
      vi.mocked(mastersApi.getMyMasterProfile).mockRejectedValue(
        new ApiResponseError(503, 'Профиль недоступен', 'profile_down'),
      )
      mount()
      await flush()

      expect(host?.querySelector('.master-dashboard__skeleton')).toBeNull()
      expect(host?.querySelector('.master-dashboard__bell')).toBeNull()
      expect(text()).toContain('Не удалось загрузить')
      expect(text()).toContain('Проверьте соединение')

      vi.mocked(mastersApi.getMyMasterProfile).mockReset().mockResolvedValue(PROFILE)
      expect(retryButtons()).toHaveLength(1)
      retryButtons()[0]?.click()
      await flush()

      expect(text()).not.toContain('Не удалось загрузить')
      expect(host?.querySelector('.master-dashboard__bell')).not.toBeNull()
    })

    it('a FAILED practices load shows an error with «Повторить», not «no practices» and no create CTA (FE-200)', async () => {
      vi.mocked(mastersApi.getMyPractices).mockRejectedValue(new TypeError('network down'))
      mount()
      await flush()

      expect(blocks()).toHaveLength(0)
      expect(text()).toContain('Не удалось загрузить')
      expect(nearestEmptyCard()).toBeFalsy()
      expect(createCta()).toBeUndefined()
      expect(host?.querySelector('.master-dashboard__loading-row')).toBeNull()
      expect(retryButtons()).toHaveLength(1)

      mockBucketedPractices([P_SOON])
      retryButtons()[0]?.click()
      await flush()

      expect(text()).not.toContain('Не удалось загрузить')
      expect(titles()).toEqual(['Утренняя практика'])
    })

    it('a FAILED past list is not «new master»: an error with «Повторить», then the truth (FE-257)', async () => {
      // Nothing is upcoming, so the card would call this master new on the strength
      // of a past list that never answered.
      vi.mocked(mastersApi.getMyPractices).mockImplementation(async (bucket) => {
        if (bucket === 'past') throw new TypeError('network down')
        return page([])
      })
      mount()
      await flush()

      expect(text()).toContain('Не удалось загрузить')
      expect(text()).not.toContain(EMPTY_NEW)
      expect(nearestEmptyCard()).toBeFalsy()
      expect(retryButtons()).toHaveLength(1)
      // The error is about the past list: it must not stand under the nearest-practice heading.
      expect(sectionTitles()).toEqual([])

      mockBucketedPractices([P_COMPLETED])
      retryButtons()[0]?.click()
      await flush()

      expect(text()).not.toContain('Не удалось загрузить')
      expect(norm(nearestEmptyCard()?.textContent).trim()).toBe('Нет предстоящих практик')
      expect(sectionTitles()).toEqual(['Ближайшая практика'])
    })

    it('the zero state waits for the past list: a loader, never «new master» in the meantime (FE-257)', async () => {
      let answerPast: (v: ReturnType<typeof page>) => void = () => {}
      vi.mocked(mastersApi.getMyPractices).mockImplementation(async (bucket) => {
        if (bucket === 'upcoming') return page([])
        return new Promise((resolve) => (answerPast = resolve))
      })
      mount()
      await flush()

      expect(host?.querySelector('.master-dashboard__loading-row')).not.toBeNull()
      expect(text()).not.toContain(EMPTY_NEW)
      expect(text()).not.toContain('Нет предстоящих практик')
      expect(sectionTitles()).toEqual([])

      answerPast(page([P_COMPLETED]))
      await flush()

      expect(host?.querySelector('.master-dashboard__loading-row')).toBeNull()
      expect(norm(nearestEmptyCard()?.textContent).trim()).toBe('Нет предстоящих практик')
      expect(sectionTitles()).toEqual(['Ближайшая практика'])
    })

    it('a 403 on the profile keeps the screen as before: retrying cannot change it (FE-200)', async () => {
      vi.mocked(mastersApi.getMyMasterProfile).mockRejectedValue(
        new ApiResponseError(403, 'Master access required', 'forbidden'),
      )
      mount()
      await flush()

      expect(text()).not.toContain('Не удалось загрузить')
      expect(retryButtons()).toHaveLength(0)
      expect(host?.querySelector('.master-dashboard__bell')).not.toBeNull()
    })
  })

  // ===========================================================================
  describe('nearestPractices -- which practices survive the filter', () => {
    it('keeps only scheduled and live, dropping draft / cancelled / completed', async () => {
      mockBucketedPractices([P_DRAFT, P_CANCELLED, P_COMPLETED, P_SOON])
      mount()
      await flush()

      expect(titles()).toEqual(['Утренняя практика'])
    })

    it('keeps a LIVE practice and sorts it ahead of the next scheduled one', async () => {
      mockBucketedPractices([P_SOON, P_LIVE])
      mount()
      await flush()

      expect(titles()).toEqual(['Идёт сейчас', 'Утренняя практика'])
    })

    it('drops a practice the instant it ends -- boundary is inclusive', async () => {
      // P_JUST_ENDED ends at EXACTLY the frozen instant. practiceHasEnded is
      // `now >= end`, so it is over; P_LIVE ends 45 min later and stays.
      mockBucketedPractices([P_JUST_ENDED, P_LIVE])
      mount()
      await flush()

      expect(titles()).toEqual(['Идёт сейчас'])
    })

    it('caps the preview at 2, regardless of how many are upcoming', async () => {
      mockBucketedPractices([P_THIRD, P_LATER, P_SOON])
      mount()
      await flush()

      expect(blocks()).toHaveLength(2)
      expect(titles()).toEqual(['Утренняя практика', 'Вечерняя практика'])
      expect(text()).not.toContain('Третья практика')
    })

    it('the 60s clock drops a card the moment its practice ends', async () => {
      // The whole point of `now` being a REACTIVE ref on a 60s interval
      // (.vue:302-303,384-386) rather than a value read once at setup: a master
      // who leaves the dashboard open must not keep seeing a finished practice.
      // P_LIVE ends at 12:45Z.
      mockBucketedPractices([P_LIVE, P_LATER])
      mount()
      await flush()
      expect(titles()).toEqual(['Идёт сейчас', 'Вечерняя практика'])

      vi.setSystemTime(new Date('2026-07-20T12:46:00Z'))
      await vi.advanceTimersByTimeAsync(60_000)
      await flush()

      expect(titles()).toEqual(['Вечерняя практика'])
    })

    it('the heading follows the count: singular for one, plural for two', async () => {
      mockBucketedPractices([P_SOON])
      mount()
      await flush()
      expect(sectionTitles()).toEqual(['Ближайшая практика'])

      app?.unmount()
      host?.remove()
      pinia = createPinia()
      setActivePinia(pinia)
      useAuthStore().user = user()
      mockBucketedPractices([P_SOON, P_LATER])
      mount()
      await flush()

      expect(sectionTitles()).toEqual(['Ближайшие практики'])
    })
  })

  // ===========================================================================
  describe('isNewMaster -- the zero state is about PRACTICES EVER, not upcoming', () => {
    it('a master with only past practices is NOT new: the plain empty card, not the new-master one', async () => {
      // practicesTotal is 3 even though nothing is upcoming (.vue:247-249).
      // The Statistics / My-statistics heading is GONE from the screen
      // (owner ask 2026-09-08) -- asserted absent for everyone below.
      vi.mocked(mastersApi.getMyPractices).mockResolvedValue(
        page([P_COMPLETED, P_JUST_ENDED, P_CANCELLED]),
      )
      mount()
      await flush()

      // ...and the empty card says no-upcoming
      // (i18n:masterScreens.masterDashboard.emptyUpcoming), not a generic
      // no-data wording.
      expect(norm(nearestEmptyCard()?.textContent).trim()).toBe('Нет предстоящих практик')
      expect(text()).not.toContain('Не удалось загрузить')
    })

    it('past practices alone (nothing upcoming at all) still make the master NOT new', async () => {
      // The total is upcoming + past: the past list's total counts even when
      // the upcoming one is empty.
      mockBucketedPractices([P_COMPLETED])
      mount()
      await flush()

      expect(norm(nearestEmptyCard()?.textContent).trim()).toBe('Нет предстоящих практик')
    })

    it('but still offers «Создать практику» -- the CTA tracks UPCOMING, not ever', async () => {
      // .vue:87-88: shown whenever there is no upcoming practice, not only to
      // brand-new masters. The "first" wording was dropped for exactly this.
      mockBucketedPractices([P_COMPLETED])
      mount()
      await flush()

      expect(createCta()).toBeDefined()
    })

    it('a brand-new master gets the new-master empty card (the heading is gone for everyone)', async () => {
      mockBucketedPractices([])
      mount()
      await flush()

      expect(norm(nearestEmptyCard()?.textContent).trim()).toBe(EMPTY_NEW)
      expect(text()).not.toContain('Не удалось загрузить')
    })

    it('hides the CTA once something is upcoming', async () => {
      mount()
      await flush()

      expect(createCta()).toBeUndefined()
    })
  })

  // ===========================================================================
  describe('the stats row (E7 -- period-scoped, despite the header comment)', () => {
    it('reads «—», not «0», before the fetch resolves', async () => {
      // .vue:262-267: `stats.value ? ... : '—'`. A 0 there would be the claim
      // that this master ran nothing this week; the em dash says "not known yet".
      vi.mocked(mastersApi.getMasterStats).mockReturnValue(new Promise(() => {}))
      mount()
      await flush()

      expect(statValue('Практик')).toBe(DASH)
      expect(statValue('Участников')).toBe(DASH)
      expect(statDelta('Практик')).toBeNull()
    })

    it('renders the week figures with signed, rounded, toned deltas', async () => {
      mount()
      await flush()

      expect(statValue('Практик')).toBe('12')
      expect(norm(statDelta('Практик')?.textContent).trim()).toBe('+23%')
      expect(statDelta('Практик')?.className).toContain('v-stat__delta--up')

      expect(statValue('Участников')).toBe('148')
      // -8.6 -> Math.round -> -9, rendered with U+2212, NOT an ASCII hyphen.
      expect(norm(statDelta('Участников')?.textContent).trim()).toBe(`${MINUS}9%`)
      expect(statDelta('Участников')?.className).toContain('v-stat__delta--down')
    })

    it('«Месяц» refetches and every figure moves', async () => {
      mount()
      await flush()
      expect(statValue('Практик')).toBe('12')

      periodButton('Месяц')?.click()
      await flush()

      expect(statValue('Практик')).toBe('40')
      expect(statValue('Участников')).toBe('500')
      expect(periodButton('Месяц')?.getAttribute('aria-selected')).toBe('true')
      expect(periodButton('Неделя')?.getAttribute('aria-selected')).toBe('false')
    })

    it('«Квартал» refetches and every figure moves', async () => {
      // FE-66: the third segment went live with the backend's quarter period
      // (BE-28). toHaveBeenLastCalledWith is the second call-shape assertion in
      // this file: the payload swap is invisible in the segment labels alone.
      mount()
      await flush()
      expect(statValue('Практик')).toBe('12')

      periodButton('Квартал')?.click()
      await flush()

      expect(mastersApi.getMasterStats).toHaveBeenLastCalledWith('quarter')
      expect(statValue('Практик')).toBe('131')
      expect(statValue('Участников')).toBe('1421')
      expect(periodButton('Квартал')?.getAttribute('aria-selected')).toBe('true')
      expect(periodButton('Месяц')?.getAttribute('aria-selected')).toBe('false')
      expect(periodButton('Неделя')?.getAttribute('aria-selected')).toBe('false')
    })

    it('a flat period reads «0%» and is toned muted, not up', async () => {
      // deltaTone (.vue:277-280) returns 'muted' for a rounded zero: a teal «0%»
      // would read as growth. STATS_MONTH.practices_delta_pct is 0.
      mount()
      await flush()
      periodButton('Месяц')?.click()
      await flush()

      expect(norm(statDelta('Практик')?.textContent).trim()).toBe('0%')
      expect(statDelta('Практик')?.className).toContain('v-stat__delta--muted')
    })

    it('hides the delta entirely when the backend sends null', async () => {
      // null = the previous period had no baseline. «0%» there would claim flat.
      // deltaStr returns '' and VStatCard's `v-if="delta"` drops the node.
      mount()
      await flush()
      periodButton('Месяц')?.click()
      await flush()

      expect(statValue('Участников')).toBe('500')
      expect(statDelta('Участников')).toBeNull()
    })

    it('a zero value carries no delta chip: a day-1 month reads «0», not «-100%»', async () => {
      // Owner 2026-10-01: day 1 of a month/quarter the backend's honest
      // calendar math is 0 against a fully elapsed previous period -> -100%,
      // which a healthy master reads as a broken dashboard. The screen
      // withholds the chip for a zero value (deltaChip); the -100 deltas in
      // the fixture prove the suppression, not a missing field.
      vi.mocked(mastersApi.getMasterStats)
        .mockResolvedValueOnce(STATS_WEEK)
        .mockResolvedValueOnce(STATS_ZERO_DAY)
      mount()
      await flush()
      periodButton('Месяц')?.click()
      await flush()

      expect(statValue('Практик')).toBe('0')
      expect(statDelta('Практик')).toBeNull()
      expect(statValue('Участников')).toBe('0')
      expect(statDelta('Участников')).toBeNull()
      // An empty period is zeros, not a failed read.
      expect(text()).not.toContain('Не удалось загрузить')
    })

    it('a FAILED stats fetch is an error with «Повторить», not a row of dashes; the rest stays alive (FE-257)', async () => {
      vi.mocked(mastersApi.getMasterStats).mockRejectedValueOnce(new TypeError('boom'))
      mount()
      await flush()

      expect(text()).toContain('Не удалось загрузить')
      expect(host?.querySelectorAll('.v-stat')).toHaveLength(0)
      expect(titles()).toEqual(['Утренняя практика', 'Вечерняя практика'])
      expect(text()).not.toContain('boom')

      retryButtons()[0]?.click()
      await flush()

      expect(text()).not.toContain('Не удалось загрузить')
      expect(statValue('Практик')).toBe('12')
    })

    it("a failed REFETCH on another period is the error, never the old period's figures under the new label (FE-257)", async () => {
      mount()
      await flush()
      expect(statValue('Практик')).toBe('12')

      vi.mocked(mastersApi.getMasterStats).mockRejectedValueOnce(new TypeError('boom'))
      periodButton('Месяц')?.click()
      await flush()

      expect(text()).toContain('Не удалось загрузить')
      expect(host?.querySelectorAll('.v-stat')).toHaveLength(0)
      expect(periodButton('Месяц')?.getAttribute('aria-selected')).toBe('true')

      retryButtons()[0]?.click()
      await flush()

      expect(mastersApi.getMasterStats).toHaveBeenLastCalledWith('month')
      expect(statValue('Практик')).toBe('40')
      expect(statValue('Участников')).toBe('500')
    })

    it("an older period's late reply neither overwrites the figures nor raises an error (FE-257)", async () => {
      // Month is asked first and answers last: the request-id guard in loadStats.
      const month = { resolve: (_v: MasterStatsResponse) => {}, reject: (_e: unknown) => {} }
      mount()
      await flush()
      vi.mocked(mastersApi.getMasterStats).mockImplementation(async (period) => {
        if (period === 'month') {
          return new Promise<MasterStatsResponse>((resolve, reject) => {
            month.resolve = resolve
            month.reject = reject
          })
        }
        return STATS_QUARTER
      })

      periodButton('Месяц')?.click()
      await flush()
      periodButton('Квартал')?.click()
      await flush()
      expect(statValue('Практик')).toBe('131')

      month.resolve(STATS_MONTH)
      await flush()
      expect(statValue('Практик')).toBe('131')
      expect(statValue('Участников')).toBe('1421')

      // The same race on the failing side: a late month error must not hide the quarter.
      periodButton('Неделя')?.click()
      await flush()
      periodButton('Месяц')?.click()
      await flush()
      periodButton('Квартал')?.click()
      await flush()
      month.reject(new TypeError('late'))
      await flush()

      expect(text()).not.toContain('Не удалось загрузить')
      expect(statValue('Практик')).toBe('131')
    })

    it('re-picking the CURRENT period does not refetch', async () => {
      // watch(period) fires on CHANGE only. One of two call-shape assertions in
      // this file: a no-op refetch renders identically, so nothing on screen can
      // distinguish it.
      mount()
      await flush()
      expect(mastersApi.getMasterStats).toHaveBeenCalledTimes(1)
      expect(mastersApi.getMasterStats).toHaveBeenCalledWith('week')

      periodButton('Неделя')?.click()
      await flush()

      expect(mastersApi.getMasterStats).toHaveBeenCalledTimes(1)
    })

    it('renders exactly two stat cards -- income is NOT one of them', async () => {
      // income_cents IS in the payload (STATS_WEEK: 123456) and is deliberately
      // not rendered here (.vue:61,253-254) -- it lives on Finance/Analytics.
      // This is also why the ru NBSP money trap does not bite this screen.
      mount()
      await flush()

      expect(host?.querySelectorAll('.v-stat')).toHaveLength(2)
      expect(text()).not.toContain('1 234,56')
      expect(text()).not.toContain('Доход')
    })
  })

  // ===========================================================================
  describe('navigation', () => {
    it('tapping a practice card opens THAT practice, with its own id', async () => {
      mount()
      await flush()

      cardOf(blockAt(1)).click()
      await flush()

      expect(push).toHaveBeenCalledWith({ name: 'master-practice-detail', params: { id: 'p2' } })
    })

    it('«Check-ins» opens attendance for THAT practice, not the detail screen', async () => {
      mount()
      await flush()

      actionIn(blockAt(0), 'Check-ins')?.click()
      await flush()

      expect(push).toHaveBeenCalledTimes(1)
      expect(push).toHaveBeenCalledWith({ name: 'master-attendance', params: { id: 'p1' } })
    })

    it('«Создать практику» opens the create form', async () => {
      mockBucketedPractices([])
      mount()
      await flush()

      createCta()?.click()
      await flush()

      expect(push).toHaveBeenCalledWith({ name: 'master-practice-new' })
    })

    it('«Мои группы» navigates to master-groups (P2, PROMPT №591)', async () => {
      mount()
      await flush()

      host?.querySelector<HTMLElement>('.v-menu-row')?.click()
      await flush()

      expect(push).toHaveBeenCalledWith({ name: 'master-groups' })
      expect(toastInfo).not.toHaveBeenCalled()
    })
  })

  // ===========================================================================
  // FE-301: the Goodo design of the header and the grid of the screen. happy-dom
  // draws no boxes, so what is pinned here is the STRUCTURE the grid classes act on
  // (the pixels are measured in a browser, see the PR): which element sits in which
  // block. Move the toggle back into the title row, or split the figures block, and
  // the screen is a different layout that no value-level test above would notice.
  describe('the header and the grid of blocks (FE-301)', () => {
    const TITLE = 'Главная мастера'

    function screenRoot(): HTMLElement {
      const el = host?.querySelector<HTMLElement>('.master-dashboard')
      if (!el) throw new Error('the dashboard did not render')
      return el
    }
    function topRow(): HTMLElement {
      const el = host?.querySelector<HTMLElement>('.master-dashboard__top-row')
      if (!el) throw new Error('the title row did not render')
      return el
    }
    /** One entry per direct child of the screen root: its grid classes, or `button` for a lone button. */
    function blockClasses(): string[] {
      return Array.from(screenRoot().children).map((el) =>
        el.tagName === 'BUTTON' ? 'button' : el.className.trim(),
      )
    }

    it('the screen is a stack of three blocks: header, figures, nearest practices', async () => {
      mount()
      await flush()

      expect(screenRoot().classList.contains('velo-stack')).toBe(true)
      expect(blockClasses()).toEqual(['velo-block', 'velo-items velo-items--column', 'velo-block'])
    })

    it('the title stands first in the row and the bell last: left and right, one row', async () => {
      mount()
      await flush()

      const row = topRow()
      expect(Array.from(row.children).map((el) => el.tagName)).toEqual(['H1', 'BUTTON'])
      expect(norm(row.querySelector('h1')?.textContent).trim()).toBe(TITLE)
      // The page heading: one h1, and the list heading under it is an h2 (heading order).
      expect(host?.querySelectorAll('h1')).toHaveLength(1)
      expect(row.querySelector('h1')?.classList.contains('velo-type-heading')).toBe(true)
      expect(row.querySelector('button')?.getAttribute('aria-label')).toBe('Уведомления')
    })

    it('the period toggle is the second item of the header block, under the title row', async () => {
      mount()
      await flush()

      const header = topRow().parentElement as HTMLElement
      expect(header.classList.contains('velo-block')).toBe(true)
      expect(Array.from(header.children)).toHaveLength(2)
      expect(header.children[0]).toBe(topRow())
      expect(header.children[1]?.querySelector('.v-segment-track')).not.toBeNull()
      // Not in the title row any more: before FE-301 it shared the row with the bell.
      expect(topRow().querySelector('.v-segment-track')).toBeNull()
      expect(periodButton('Неделя')?.getAttribute('aria-selected')).toBe('true')
    })

    it('the stat cards and «Мои группы» are ONE block: two equal cards, then the row', async () => {
      mount()
      await flush()

      const figures = screenRoot().children[1] as HTMLElement
      expect(Array.from(figures.children).map((el) => el.className.trim())).toEqual([
        'velo-items velo-items--fill',
        'v-menu-row',
      ])
      expect(figures.querySelectorAll('.velo-items--fill > .v-stat')).toHaveLength(2)
    })

    it('a failed stats read keeps «Мои группы» in the same block, under the error', async () => {
      vi.mocked(mastersApi.getMasterStats).mockRejectedValueOnce(new TypeError('boom'))
      mount()
      await flush()

      const figures = screenRoot().children[1] as HTMLElement
      expect(figures.classList.contains('velo-items--column')).toBe(true)
      expect(figures.querySelector('.v-stat')).toBeNull()
      expect(figures.querySelector('.v-menu-row')).not.toBeNull()
      expect(norm(figures.textContent)).toContain('Не удалось загрузить')
    })

    it('the list heading and the practice cards are one block, the cards 10 px apart in a column', async () => {
      mount()
      await flush()

      const nearest = screenRoot().children[2] as HTMLElement
      expect(nearest.classList.contains('velo-block')).toBe(true)
      expect(Array.from(nearest.children).map((el) => el.tagName)).toEqual(['H2', 'DIV'])
      const list = nearest.children[1] as HTMLElement
      expect(list.className.trim()).toBe('velo-items velo-items--column')
      expect(Array.from(list.children)).toEqual(blocks())
      // A practice block is a column of its own: card, actions, and the note on the call.
      for (const block of blocks()) {
        expect(block.classList.contains('velo-items--column')).toBe(true)
      }
    })

    it('the zero-state button is a block of its own: a direct child of the stack', async () => {
      mockBucketedPractices([])
      mount()
      await flush()

      expect(createCta()?.parentElement).toBe(screenRoot())
      expect(blockClasses()).toEqual([
        'velo-block',
        'velo-items velo-items--column',
        'button',
        'velo-block',
      ])
    })

    // happy-dom computes no SFC styles, so the two rules that carry the look are read
    // from the <style> of the view as text (the way type-roles.test.ts reads VHeader).
    describe('the rules of the view that happy-dom cannot compute', () => {
      const sfc = readFileSync(
        resolve(process.cwd(), 'src/views/master/MasterDashboardView.vue'),
        'utf8',
      )
      const style = sfc.slice(sfc.indexOf('<style scoped>'))

      it('the period toggle fills the working area, its three options in equal shares', () => {
        expect(declarationsOf(style, '.master-dashboard__period :deep(.v-segment-track)')).toEqual({
          width: '100%',
        })
        expect(
          declarationsOf(style, '.master-dashboard__period :deep(.v-segment-track__btn)'),
        ).toEqual({ flex: '1 1 0', 'min-width': '0' })
      })

      it("the gaps of the screen are the grid's: no flex column and no gap of the root's own", () => {
        const root = declarationsOf(style, '.master-dashboard')
        expect(root).not.toHaveProperty('display')
        expect(root).not.toHaveProperty('gap')
        // The card actions keep their own two-column grid, on the 10 px item gap.
        expect(declarationsOf(style, '.master-dashboard__practice-actions').gap).toBe(
          'var(--velo-gap-10)',
        )
      })
    })
  })

  // ===========================================================================
  // The 'stub actions (SC-09)' describe used to live here with exactly one
  // test (the bell). T-26 (PROMPT №704) retired the stub; the block had no
  // other occupant, so it is gone rather than left holding nothing.
  describe('the bell (presence dot, the user dashboard recipe -- owner ask 2026-09-08)', () => {
    it('unread > 0 shows the DOT and never a number (FE-11 ruling, both zones)', async () => {
      vi.mocked(notificationsApi.listNotifications).mockResolvedValue(
        notificationPage({ unread: 3 }),
      )
      mount()
      await flush()

      expect(host?.querySelector('.master-dashboard__bell-dot')).not.toBeNull()
      // never a number: the button's own text stays empty (the dot is aria-hidden)
      expect(host?.querySelector('.master-dashboard__bell')?.textContent?.trim()).toBe('')
    })

    it('unread=0 renders no dot at all (v-if, not a hidden zero)', async () => {
      vi.mocked(notificationsApi.listNotifications).mockResolvedValue(
        notificationPage({ unread: 0 }),
      )
      mount()
      await flush()

      expect(host?.querySelector('.master-dashboard__bell-dot')).toBeNull()
    })

    it('a failed fetch leaves the dot off -- a courtesy, not a break', async () => {
      vi.mocked(notificationsApi.listNotifications).mockRejectedValue(new Error('down'))
      mount()
      await flush()

      expect(host?.querySelector('.master-dashboard__bell-dot')).toBeNull()
      expect(host?.querySelector('.master-dashboard__bell')).not.toBeNull() // the dashboard itself lives
    })

    it('tapping the bell navigates to the inbox and toasts nothing', async () => {
      vi.mocked(notificationsApi.listNotifications).mockResolvedValue(notificationPage())
      mount()
      await flush()

      host?.querySelector<HTMLElement>('.master-dashboard__bell')?.click()
      await flush()

      expect(push).toHaveBeenCalledWith({ name: 'master-inbox' })
      expect(toastInfo).not.toHaveBeenCalled()
    })
  })

  // ===========================================================================
  describe('the call', () => {
    it('T21-1: while the meeting is being made the button is disabled (not just a nudge on click)', async () => {
      mount()
      await flush()

      // blocks()[1] has its meeting still being made (T21-1
      // PROMPT №541 supersedes the old "click a live button, get a toast"
      // behaviour -- the button itself is now disabled, same posture as the
      // user-facing screens).
      const startBtn = actionIn(blockAt(1), 'Начать')
      expect(startBtn?.disabled).toBe(true)
    })

    // Standalone F4: these four tests pinned the start-ticket flow -- ticket
    // request, the backend redirect URL, its fail-closed env check, and the
    // in-flight lock. That flow is removed: the button opens the master's
    // practice screen, where the meeting starts INSIDE VELO; the server decides there. What stays true and is pinned here:
    // the button is enabled exactly when the server says ready, it goes to
    // the master zone's practice screen, and it never opens a link.
    it('F4: a meeting that is ready -- «Начать» opens the master practice screen, never a link', async () => {
      vi.mocked(mastersApi.getMyPractices).mockResolvedValue(
        page([practice('active1', { title: 'Активная', entry_state: 'ready' })]),
      )
      mount()
      await flush()

      const startBtn = actionIn(blockAt(0), 'Начать')
      expect(startBtn?.disabled).toBe(false)
      startBtn?.click()
      await flush()

      expect(push).toHaveBeenCalledWith({
        name: 'master-practice-live',
        params: { practiceId: 'active1' },
      })
    })

    it('a meeting with no way in -- «Начать» disabled, and said so', async () => {
      vi.mocked(mastersApi.getMyPractices).mockResolvedValue(
        page([practice('gone1', { entry_state: 'unavailable' })]),
      )
      mount()
      await flush()

      const startBtn = actionIn(blockAt(0), 'Начать')
      expect(startBtn?.disabled).toBe(true)
    })

    describe('a call that did not open (FE-505)', () => {
      const ACTION = 'user.screens.practiceMove.action'
      const offer = (): HTMLButtonElement | undefined =>
        Array.from(blockAt(0).querySelectorAll('button')).find(
          (b) => b.textContent?.trim() === ACTION,
        )

      it('«Начать» opens the live screen; no move while nothing went wrong', async () => {
        vi.mocked(mastersApi.getMyPractices).mockResolvedValue(
          page([
            practice('meet1', {
              entry_state: 'ready',
              meeting_generation: 1,
              meeting_can_move: true,
            }),
          ]),
        )
        mount()
        await flush()

        expect(offer()).toBeUndefined()
        actionIn(blockAt(0), 'Начать')?.click()
        expect(push).toHaveBeenCalledWith({
          name: 'master-practice-live',
          params: { practiceId: 'meet1' },
        })
      })

      it('its call did not open: moved from the card, then on to the live screen', async () => {
        vi.mocked(mastersApi.getMyPractices).mockResolvedValue(
          page([
            practice('meet1', {
              entry_state: 'ready',
              meeting_generation: 1,
              meeting_can_move: true,
            }),
          ]),
        )
        vi.mocked(practicesApi.moveMeeting).mockResolvedValue({ kind: 'host', connector: 'next' })
        useCallOutageStore().remember('meet1')
        mount()
        await flush()
        expect(blockAt(0).textContent).toContain('user.screens.practiceMove.lostTitle')

        offer()?.click()
        await flush()
        expect(push).not.toHaveBeenCalled()
        document
          .querySelector<HTMLElement>('[data-testid="move-meeting"] button:last-of-type')
          ?.click()
        await flush()

        expect(practicesApi.moveMeeting).toHaveBeenCalledExactlyOnceWith('meet1', 1)
        expect(push).toHaveBeenCalledWith({
          name: 'master-practice-live',
          params: { practiceId: 'meet1' },
        })
        expect(offer()).toBeUndefined()
      })

      it('moved already, nowhere further to go: the old outage offers nothing', async () => {
        vi.mocked(mastersApi.getMyPractices).mockResolvedValue(
          page([
            practice('meet1', {
              entry_state: 'ready',
              meeting_generation: 2,
              meeting_can_move: false,
            }),
          ]),
        )
        useCallOutageStore().remember('meet1')
        mount()
        await flush()

        expect(offer()).toBeUndefined()
        expect(actionIn(blockAt(0), 'Начать')?.disabled).toBe(false)
      })
    })

    // =========================================================================
    // A4 V2 (PROMPT №572): a meeting that was not made turns the button into
    // the retry (i18n:common.retry).
    // Before this, create_failed and pending_creation both rendered the
    // identical disabled button -- indistinguishable to the master,
    // and no way to act on the permanent one.
    // =========================================================================
    describe('failed: "Повторить" (A4 V2, PROMPT №572)', () => {
      it('shows "Повторить" instead of "Начать", plus the honest failed badge', async () => {
        vi.mocked(mastersApi.getMyPractices).mockResolvedValue(
          page([practice('failed1', { entry_state: 'failed' })]),
        )
        mount()
        await flush()

        expect(actionIn(blockAt(0), 'Начать')).toBeUndefined()
        expect(actionIn(blockAt(0), 'Повторить')).toBeDefined()
        expect(host?.textContent).toContain('Не удалось создать встречу')
      })

      it('pending (still queued) keeps the disabled "Начать" button -- no "Повторить"', async () => {
        // The discriminator: pending must NOT get the retry button.
        vi.mocked(mastersApi.getMyPractices).mockResolvedValue(
          page([practice('pending1', { entry_state: 'pending' })]),
        )
        mount()
        await flush()

        expect(actionIn(blockAt(0), 'Повторить')).toBeUndefined()
        expect(actionIn(blockAt(0), 'Начать')?.disabled).toBe(true)
      })

      it('a retry that was taken says so and refreshes the list', async () => {
        vi.mocked(mastersApi.getMyPractices).mockResolvedValue(
          page([practice('failed1', { title: 'Провалившаяся', entry_state: 'failed' })]),
        )
        vi.mocked(practicesApi.retryMeeting).mockResolvedValue(
          practice('failed1', { title: 'Провалившаяся', entry_state: 'ready' }),
        )
        mount()
        await flush()
        const callsBefore = vi.mocked(mastersApi.getMyPractices).mock.calls.length

        actionIn(blockAt(0), 'Повторить')?.click()
        await flush()

        expect(practicesApi.retryMeeting).toHaveBeenCalledWith('failed1')
        expect(toastSuccess).toHaveBeenCalledWith('Создаём встречу')
        expect(toastError).not.toHaveBeenCalled()
        // myPracticesChanged() re-fetches the lists -- proof the list
        // was actually invalidated, not just the toast fired.
        expect(vi.mocked(mastersApi.getMyPractices).mock.calls.length).toBeGreaterThan(callsBefore)
      })

      // Until BE-422 the retry made the meeting before it answered, and a second
      // failure was read off the answer. It is made in the background now: a
      // refusal of the request is what there is to tell.
      it('a retry that is refused is told, by why', async () => {
        vi.mocked(mastersApi.getMyPractices).mockResolvedValue(
          page([practice('failed1', { entry_state: 'failed' })]),
        )
        vi.mocked(practicesApi.retryMeeting)
          .mockRejectedValueOnce(new ApiResponseError(400, 'made', 'meeting_not_failed'))
          .mockRejectedValueOnce(new Error('offline'))
        mount()
        await flush()

        actionIn(blockAt(0), 'Повторить')?.click()
        await flush()
        expect(toastInfo).toHaveBeenCalledWith('Статус встречи уже обновился')
        await vi.waitFor(() => expect(actionIn(blockAt(0), 'Повторить')?.disabled).toBe(false))

        actionIn(blockAt(0), 'Повторить')?.click()
        await flush()
        expect(toastError).toHaveBeenCalledExactlyOnceWith('Не удалось повторить попытку')
        expect(toastSuccess).not.toHaveBeenCalled()
      })

      it('no place at any service: said in its own words, with the same retry', async () => {
        vi.mocked(mastersApi.getMyPractices).mockResolvedValue(
          page([practice('full1', { entry_state: 'no_place' })]),
        )
        mount()
        await flush()

        expect(actionIn(blockAt(0), 'Повторить')).toBeDefined()
        expect(blockAt(0).textContent).toContain('masterScreens.masterDashboard.meetingNoPlace')
        expect(blockAt(0).textContent).not.toContain('Не удалось создать встречу')
      })

      it.each([
        ['on', 'true', true],
        ['off', 'false', false],
      ])('a practice with no meeting, the calls %s: asked for or not', async (_l, stream, asks) => {
        applyInstanceConfig({ options: { stream } })
        onTestFinished(() => applyInstanceConfig(null))
        vi.mocked(mastersApi.getMyPractices).mockResolvedValue(
          page([practice('bare1', { entry_state: 'none' })]),
        )
        mount()
        await flush()

        expect(actionIn(blockAt(0), 'Повторить') !== undefined).toBe(asks)
        expect(actionIn(blockAt(0), 'Начать')).toBeUndefined()
        expect(actionIn(blockAt(0), 'Check-ins')).toBeDefined()
      })

      it('the button is disabled while a retry is in flight, and does not double-submit', async () => {
        vi.mocked(mastersApi.getMyPractices).mockResolvedValue(
          page([practice('failed1', { entry_state: 'failed' })]),
        )
        let resolveRetry!: (v: PracticeResponse) => void
        vi.mocked(practicesApi.retryMeeting).mockReturnValue(
          new Promise((resolve) => {
            resolveRetry = resolve
          }),
        )
        mount()
        await flush()

        const btn = actionIn(blockAt(0), 'Повторить')
        btn?.click()
        await nextTick()
        expect(actionIn(blockAt(0), 'Повторить')?.disabled).toBe(true)
        btn?.click()
        await nextTick()

        expect(practicesApi.retryMeeting).toHaveBeenCalledTimes(1)

        resolveRetry(practice('failed1', { entry_state: 'ready' }))
        await flush()
      })
    })
  })

  // ===========================================================================
  describe('the post-approval onboarding overlay', () => {
    function armCarousel(): void {
      useAuthStore().user = user({ master_onboarding_completed: false })
    }

    it('shows for a verified master who has never completed it', async () => {
      armCarousel()
      mount()
      await flush()

      expect(onboardingOverlay()).not.toBeNull()
      expect(onboardingOverlay()?.textContent).toContain('Добро пожаловать')
    })

    it('stays away once the persisted server flag says done', async () => {
      // The default fixture: master_onboarding_completed true (E15).
      mount()
      await flush()

      expect(onboardingOverlay()).toBeNull()
    })

    it('stays away while the profile is not verified', async () => {
      armCarousel()
      vi.mocked(mastersApi.getMyMasterProfile).mockResolvedValue({ ...PROFILE, status: 'pending' })
      mount()
      await flush()

      expect(onboardingOverlay()).toBeNull()
    })

    it('stays away for an account that is not a master', async () => {
      useAuthStore().user = user({ role: 'user', master_onboarding_completed: false })
      mount()
      await flush()

      expect(onboardingOverlay()).toBeNull()
    })

    it('«Пропустить» hides it AND persists the flag', async () => {
      // toBeNull() is honest here, unlike on a VModal (SC-13b): this overlay is a
      // bare v-if inside the Teleport with NO <Transition> (.vue:203-211), so
      // there is no leave to park. Pinned present first, so it cannot always-pass.
      armCarousel()
      mount()
      await flush()
      expect(onboardingOverlay()).not.toBeNull()

      onboardingOverlay()?.querySelector<HTMLButtonElement>('.master-onboarding__skip')?.click()
      await flush()

      expect(onboardingOverlay()).toBeNull()
      // The second and last call-shape assertion in this file: persistence is
      // invisible in the DOM, and the WHOLE point of the E15 flag is that the
      // carousel stays gone on the next device. Nothing rendered can prove it.
      expect(usersApi.updateMe).toHaveBeenCalledWith({ master_onboarding_completed: true })
    })

    it('«Завершить» on the last slide finishes it too', async () => {
      armCarousel()
      mount()
      await flush()

      const primary = (): HTMLButtonElement | null =>
        onboardingOverlay()?.querySelector<HTMLButtonElement>('.master-onboarding__button') ?? null
      // FE-300: the slides turn by the dots; End goes to the last one.
      await pressOnDots(onboardingOverlay(), 'End')
      expect(primary()?.textContent?.trim()).toBe('Завершить')

      primary()?.click()
      await flush()

      expect(onboardingOverlay()).toBeNull()
      expect(usersApi.updateMe).toHaveBeenCalledWith({ master_onboarding_completed: true })
    })

    it('a FAILED persist still keeps it hidden for this session', async () => {
      // .vue:371-380 is best-effort by design: the session guard already stops a
      // re-show, so a PATCH failure must never bounce the carousel back over the
      // dashboard the master is already reading.
      armCarousel()
      vi.mocked(usersApi.updateMe).mockRejectedValue(new TypeError('boom'))
      mount()
      await flush()

      onboardingOverlay()?.querySelector<HTMLButtonElement>('.master-onboarding__skip')?.click()
      await flush()

      expect(onboardingOverlay()).toBeNull()
      expect(text()).not.toContain('boom')
    })

    it('the session guard survives a remount, so it cannot re-show', async () => {
      // The guard lives in the STORE, not in the view (.vue:349-354,367), so
      // navigating away and back must not replay the carousel. Same pinia, same
      // store instance -- exactly what a route change does.
      armCarousel()
      mount()
      await flush()
      onboardingOverlay()?.querySelector<HTMLButtonElement>('.master-onboarding__skip')?.click()
      await flush()

      app?.unmount()
      host?.remove()
      // The PATCH round-trip is what would normally flip the server flag; keep
      // the user object stale on purpose, so the SESSION guard is the only thing
      // that can be holding the overlay back.
      useAuthStore().user = user({ master_onboarding_completed: false })
      mount()
      await flush()

      expect(onboardingOverlay()).toBeNull()
    })
  })

  // ===========================================================================
  // NOT COVERED, deliberately
  //
  // The unread bell BADGE used to be listed here as unreachable (`unreadCount`
  // was a hardcoded `computed(() => 0)`). T-26 (PROMPT №704) made it real --
  // see 'the bell' describe block above, which covers exactly what this note
  // used to say could not be tested: the positive count, the zero-hides-it
  // case, the failed-fetch courtesy, and the navigation.
  // - The practice ICON (`practiceIconFor`, .vue:141): a pure direction ->
  //   component lookup with its own test (utils/displayHelpers.test.ts). This
  //   screen only forwards `practice` to it.
  // - Keyboard activation of the practice card (@keydown.enter.space, .vue:137):
  //   the handler is the same openPractice already covered through the click
  //   path; a second test would assert Vue's modifier, not this screen.
  // - `contentSafeTopCss` on the onboarding overlay: this screen only binds
  //   the value; which value (Telegram formula vs env(safe-area-inset-top)
  //   outside Telegram, BE-149) is useSafeArea's own contract, pinned in
  //   composables/useSafeArea.test.ts. The Telegram formula itself reads
  //   viewport signals that never mount in happy-dom -- Telegram-runtime
  //   behaviour, out of reach here.
  // - VStatCard / VSegmentTrack / VMenuRow / VCard internals: DS primitives with
  //   their own homes. Asserted here only through the values this screen feeds
  //   them and the classes it reads back.
  // - masterNoProfileGuard on this route (router/index.ts): guards are exercised
  //   BARE in router/guards.test.ts, per velo-idiom §6. A screen test that
  //   mocks vue-router cannot reach it, and building a real router to try is the
  //   thing that idiom exists to forbid.
  // - The onboarding CAROUSEL's own slide content and dots: MasterOnboardingView
  //   is a separate presentational view; this file asserts only the GATE that
  //   decides whether it appears and the `done` contract that dismisses it.
  // ===========================================================================
})

// FE-429: at the computer workplace the menu beside the screen has «Notifications», so the bell
// would be a second door to the same place. A phone keeps it (the tests above).
describe('MasterDashboardView at the computer workplace', () => {
  afterEach(() => {
    masterWebFrame.value = false
  })

  it('has its title and no bell', async () => {
    masterWebFrame.value = true
    mount()
    await flush()

    expect(host?.querySelector('.master-dashboard__title')).not.toBeNull()
    expect(host?.querySelector('.master-dashboard__bell')).toBeNull()
  })

  // The menu beside the screen reads the badge (useMasterUnreadDot): not the screen too.
  it('leaves the badge to the menu, and asks for it once the window draws the bell again', async () => {
    masterWebFrame.value = true
    mount()
    await flush()
    expect(notificationsApi.listNotifications).not.toHaveBeenCalled()

    vi.mocked(notificationsApi.listNotifications).mockResolvedValue(notificationPage({ unread: 2 }))
    masterWebFrame.value = false
    await flush()

    expect(notificationsApi.listNotifications).toHaveBeenCalledTimes(1)
    expect(host?.querySelector('.master-dashboard__bell-dot')).not.toBeNull()
  })

  it('on a phone the same screen has the bell', async () => {
    mount()
    await flush()

    expect(host?.querySelector('.master-dashboard__bell')).not.toBeNull()
  })

  // FE-432: under the title the workplace draws the console's dashboard (MasterWebDashboard, loaded
  // on demand). The view still owns the queries, the stats and the navigation: these tests drive it
  // through the real DOM of the web dashboard, as the phone's tests above drive the phone's blocks.
  describe('the console-style dashboard (FE-432)', () => {
    async function mountWeb(): Promise<void> {
      masterWebFrame.value = true
      mount()
      await flush()
      // The web dashboard is its own chunk: a lazy import, then the render.
      await vi.dynamicImportSettled()
      await flush()
    }

    function webRows(): HTMLElement[] {
      return Array.from(
        host?.querySelectorAll<HTMLElement>('[data-testid="console-table-row"]') ?? [],
      )
    }
    function webRowTitles(): string[] {
      return webRows().map((row) =>
        norm(row.querySelector('.master-web-dashboard__name')?.textContent).trim(),
      )
    }
    function webTiles(): string[][] {
      return Array.from(host?.querySelectorAll('[data-testid="figure-tile"]') ?? []).map((tile) => [
        norm(tile.querySelector('.figure-tile__value')?.textContent).trim(),
        norm(tile.querySelector('.delta__value')?.textContent).trim(),
      ])
    }
    function webButton(scope: ParentNode | null | undefined, label: string) {
      return Array.from(scope?.querySelectorAll<HTMLButtonElement>('button') ?? []).find(
        (b) => norm(b.textContent).trim() === label,
      )
    }
    function webCardTitle(): string | undefined {
      const title = host?.querySelector('[data-testid="master-web-nearest"] .console-card__title')
      return title ? norm(title.textContent).trim() : undefined
    }

    it("draws the figures and the two nearest practices as the console does, not the phone's blocks", async () => {
      await mountWeb()

      expect(webTiles()).toEqual([
        ['12', '+23%'],
        ['148', '-9%'],
      ])
      // P_THIRD is the third nearest: the preview is still two.
      expect(webRowTitles()).toEqual(['Утренняя практика', 'Вечерняя практика'])
      expect(host?.querySelector('.master-dashboard__practice-block')).toBeNull()
      expect(host?.querySelector('.v-stat')).toBeNull()
      // The period switch is the dashboard's own, not the phone's under the title.
      expect(host?.querySelector('.v-segment-track')).toBeNull()
      expect(host?.querySelectorAll('.v-segment')).toHaveLength(1)
    })

    it("writes a series' weekdays, remaining sessions and check-ins into its row, as the phone's card does", async () => {
      mockBucketedPractices([P_SERIES])
      await mountWeb()

      const row = webRows()[0]
      expect(
        norm(
          row?.querySelector('.master-web-dashboard__practice .master-web-dashboard__meta')
            ?.textContent,
        ).trim(),
      ).toBe('Пн, Ср, Пт · Осталось 5 из 8 занятий')
      // Seats 6 of 10 and 4 check-ins (the phone's «4/10»).
      expect(
        Array.from(row?.querySelectorAll('[role="cell"]') ?? [])
          .map((cell) => norm(cell.textContent).trim())
          .at(3),
      ).toBe('4/10')
    })

    it("asks the stats of the period it is switched to and shows that period's figures", async () => {
      await mountWeb()

      webButton(host, 'Месяц')?.click()
      await flush()

      // 40 practices, 0% against the period before; 500 participants, no base to compare with.
      expect(webTiles()).toEqual([
        ['40', '0%'],
        ['500', ''],
      ])
    })

    it('opens a practice from its row, takes the check-ins and the groups to their screens', async () => {
      await mountWeb()

      webRows()[1]?.click()
      expect(push).toHaveBeenLastCalledWith({
        name: 'master-practice-detail',
        params: { id: 'p2' },
      })

      webButton(webRows()[0], 'Check-ins')?.click()
      expect(push).toHaveBeenLastCalledWith({
        name: 'master-attendance',
        params: { id: 'p1' },
      })

      webButton(host, 'Мои группы')?.click()
      expect(push).toHaveBeenLastCalledWith({ name: 'master-groups' })
    })

    it('enters a ready meeting through «Начать» and retries a failed one', async () => {
      vi.mocked(practicesApi.retryMeeting).mockResolvedValue(
        practice('failed1', { entry_state: 'ready' }),
      )
      vi.mocked(mastersApi.getMyPractices).mockResolvedValue(
        page([
          practice('active1', {
            title: 'Активная',
            scheduled_at: '2026-07-21T07:00:00Z',
            entry_state: 'ready',
          }),
          practice('failed1', {
            title: 'Сорвавшаяся',
            scheduled_at: '2026-07-22T07:00:00Z',
            entry_state: 'failed',
          }),
        ]),
      )
      await mountWeb()

      webButton(webRows()[0], 'Начать')?.click()
      expect(push).toHaveBeenLastCalledWith({
        name: 'master-practice-live',
        params: { practiceId: 'active1' },
      })

      webButton(webRows()[1], 'Повторить')?.click()
      await flush()
      expect(practicesApi.retryMeeting).toHaveBeenCalledExactlyOnceWith('failed1')
    })

    it('offers to create a practice when none is coming, and says whether this master is new', async () => {
      mockBucketedPractices([])
      await mountWeb()

      expect(text()).toContain(EMPTY_NEW)
      expect(webCardTitle()).toBe('Ближайшая практика')
      // One door to creating: the card's, not the phone's block button as well.
      expect(
        Array.from(host?.querySelectorAll('button') ?? []).filter(
          (b) => norm(b.textContent).trim() === 'Создать практику',
        ),
      ).toHaveLength(1)
      webButton(host, 'Создать практику')?.click()
      expect(push).toHaveBeenLastCalledWith({ name: 'master-practice-new' })
    })

    it('a FAILED practices load is an error with «Повторить», not «no practices»; retrying brings the list', async () => {
      vi.mocked(mastersApi.getMyPractices).mockRejectedValue(new TypeError('network down'))
      await mountWeb()

      expect(text()).toContain('Не удалось загрузить')
      expect(webButton(host, 'Создать практику')).toBeUndefined()
      expect(webRows()).toHaveLength(0)

      mockBucketedPractices([P_SOON])
      webButton(host, 'Повторить')?.click()
      await flush()

      expect(text()).not.toContain('Не удалось загрузить')
      expect(webRowTitles()).toEqual(['Утренняя практика'])
    })

    it('a FAILED past list is not «new master»: an error without the heading, then the truth', async () => {
      vi.mocked(mastersApi.getMyPractices).mockImplementation(async (bucket) => {
        if (bucket === 'past') throw new TypeError('network down')
        return page([])
      })
      await mountWeb()

      expect(text()).toContain('Не удалось загрузить')
      expect(text()).not.toContain(EMPTY_NEW)
      expect(webCardTitle()).toBeUndefined()

      mockBucketedPractices([P_COMPLETED])
      webButton(host, 'Повторить')?.click()
      await flush()

      expect(text()).toContain('Нет предстоящих практик')
      expect(webCardTitle()).toBe('Ближайшая практика')
    })

    it('waits for the past list before it says «new master»', async () => {
      let answerPast: (v: ReturnType<typeof page>) => void = () => {}
      vi.mocked(mastersApi.getMyPractices).mockImplementation(async (bucket) => {
        if (bucket === 'upcoming') return page([])
        return new Promise((resolve) => (answerPast = resolve))
      })
      await mountWeb()

      expect(host?.querySelector('[data-testid="master-web-nearest-loading"]')).not.toBeNull()
      expect(text()).not.toContain(EMPTY_NEW)
      expect(webCardTitle()).toBeUndefined()

      answerPast(page([P_COMPLETED]))
      await flush()

      expect(text()).toContain('Нет предстоящих практик')
      expect(webCardTitle()).toBe('Ближайшая практика')
    })

    it('a FAILED stats read is an error in place of the tiles; retrying brings the figures', async () => {
      vi.mocked(mastersApi.getMasterStats).mockRejectedValueOnce(new TypeError('boom'))
      await mountWeb()

      expect(webTiles()).toEqual([])
      expect(host?.querySelector('[data-testid="master-web-stats-failed"]')).not.toBeNull()

      webButton(
        host?.querySelector('[data-testid="master-web-stats-failed"]'),
        'Повторить',
      )?.click()
      await flush()

      expect(webTiles()).toEqual([
        ['12', '+23%'],
        ['148', '-9%'],
      ])
    })
  })
})
