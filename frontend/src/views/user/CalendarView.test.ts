// =============================================================================
// VELO Frontend -- CalendarView Screen Tests (probekit-screen-test v1.9)
// =============================================================================
//
// 476 lines, no test. One store (useCalendarStore), a real loading/error/empty
// ladder with a length-guard (.vue:114), timezone-dependent date formatting,
// and a 6-kind filter-chip surface.
//
// PATTERN A -- cleaner than the last two screens, but confirmed by reading
// every import, not assumed: the ONLY store this screen touches is
// useCalendarStore (real, its one API seam @/api/practices mocked). There is
// NO second direct-call layer on THIS screen the way EditProfileView had
// submitMethodChangeRequest/updateMasterLanguages. There IS a second module
// needing a mock, same shape as EditProfileView's fourth layer: the real,
// unstubbed child CalendarFilterModal ALWAYS mounts (.vue's template has no
// v-if on it -- confirmed by reading the template, matching the child's own
// header comment "this component itself mounts as soon as CalendarView
// does") and fetches its OWN taxonomy catalog on mount via
// ensureTaxonomyCatalog() (@/utils/methodTaxonomy -> @/api/taxonomy's
// getActiveTaxonomy) -- independent of anything this screen's own script
// calls directly (this screen never calls the taxonomy API itself; it only
// reads the shared LABEL cache via directionLabel() for chip text). Mocked
// to reject, same reasoning as before: both catalogDirectionOptions(null)
// and directionLabel's fallback resolve to the identical hardcoded taxonomy
// on a failed fetch (checked directly in utils/practiceOptions.ts), so a
// rejection is the real offline code path, not a shortcut.
//
// THE LADDER'S GUARD, READ LITERALLY: loading is gated on
// `store.loading && store.weekPractices.length === 0` (.vue:114) -- checking
// whether ANY week data exists at all, not whether the CURRENTLY SELECTED
// day has any. Error and empty follow as v-else-if, so precedence is
// correct when they fire (a template ordering bug, the "one line apart"
// class this session keeps finding, is NOT present here -- error is checked
// before empty, and loadWeek()'s catch clears weekPractices alongside
// setting error, so an error never falls through to the empty state
// (i18n:user.screens.calendar.emptyPlain); a
// dedicated test proves this ordering, not just assumes it from reading).
//
// A REAL FINDING lives in what that guard does NOT check (see the report,
// not fixed here): shiftWindow() (nextWeek/prevWeek) updates `selectedDate`
// SYNCHRONOUSLY, before the new week's fetch resolves -- so for the
// duration of that fetch, `weekPractices` still holds the OLD week's
// (non-empty) items while `selectedDate` already points at the NEW week.
// The loading guard's `weekPractices.length === 0` is therefore false (old
// data exists), loading does not render, and `dayPractices` (filtered
// against the NEW selectedDate) is empty -- so the empty state
// (i18n:user.screens.calendar.emptyPlain) renders while
// the app is still genuinely loading. Reproduced with hard evidence during
// authoring (a green test asserting exactly that DOM state) and PULLED from
// this commit -- reported to the navigator separately with the reproduction
// steps rather than landed silently in the batch (skill Step 6 / operator
// rule: a
// real find is reported, not silently patched inside a test task).
//
// TIMEZONE (SW2, fixed PROMPT №577): dayLabel now derives from the VIEWER's
// profile timezone (viewerTz, .vue:205-208), matching the store's own
// selectedDayPractices bucketing (store.ts:165-175) and CalendarPracticeCard's
// rendered time -- previously it read the FIRST practice's OWN `.timezone`
// field, which could disagree with the cards underneath the same header. A
// fixture below carries a practice timezone that differs from both the
// viewer's profile tz and UTC, landing on a DIFFERENT calendar day than the
// viewer-tz bucketing -- so only reading the viewer's tz produces the correct
// label. (dayLabel previously had a "no practices" fallback branch that was
// dead code -- unreachable because dayLabel is rendered ONLY inside the
// template's `v-else` content block, gated on `dayPractices.length > 0` --
// removed in the batch that added this banner note.)
//
// NAME TRAP (per the operator's explicit warning): this screen's OWN dayLabel
// uses formatDateShort (utils/format.ts). CalendarPracticeCard.vue -- the
// child rendering each row -- imports a DIFFERENT function, formatShortDate
// (this session's 98e9a94 bug lived there), but only calls it when its own
// `showDate` prop is true. CalendarView never passes `showDate` (default
// false), so formatShortDate is dead code IN THIS SCREEN'S CONTEXT -- the
// card's `time` computed uses formatTime instead. Verified by reading
// CalendarPracticeCard.vue's props usage, not assumed from the name.
//
// MONEY (NBSP, velo-idiom §11): CalendarPracticeCard's badge falls back to
// formatMoney(price_cents, currency) for a practice that is neither
// is_paid nor is_free (.vue:82-93) -- the one live money path in this
// screen's tree. A fixture priced over 999 is asserted through norm() with
// the ESCAPES from the skill, typed via the Write tool, never a heredoc.
//
// SC-13/SC-13b: CalendarFilterModal wraps VModal (Teleport + Transition,
// same as EditProfileView's delete modal). Purge in afterEach is load-
// bearing; overlay-open assertions use the leave-active check, not
// toBeNull() (SC-13b already cost two red assertions on the LAST screen --
// applied correctly from the start here).
//
// The OUTER Teleport (.vue:28, into `.mobile-layout__island`) is a DIFFERENT
// mechanism -- no <Transition>, and useFloatingHeader() returns false with
// no MobileLayout ancestor providing it (checked the composable directly:
// `inject(KEY, false)`), so `:disabled="!floating"` is true and this
// Teleport renders INLINE, at its natural DOM position, in every test here.
// No teleport-target crash risk, no purge needed for it.
//
// Guard: user-calendar has no per-route beforeEnter (checked router/
// index.ts) -- covered by the root roleRedirect guard already tested in
// guards.test.ts. Not duplicated.
//
// No order dependence: every test mounts its own app + fresh Pinia.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createApp, nextTick, reactive, type App } from 'vue'
import { setActivePinia, createPinia, type Pinia } from 'pinia'
import { PiniaColada, useQueryCache } from '@pinia/colada'
import { coladaOptions } from '@/composables/queries/setup'
import { keys } from '@/composables/queries/keys'
import { APP_SETTINGS_START, applyAppSettings } from '@/utils/appSettings'
import CalendarView from '@/views/user/CalendarView.vue'
import * as practicesApi from '@/api/practices'
import * as cgApi from '@/api/schools'
import * as taxonomyApi from '@/api/taxonomy'
import * as topicsApi from '@/api/topics'
import { useAuthStore } from '@/stores/auth'
import { useCalendarStore } from '@/stores/calendar'
import { ApiResponseError } from '@/api/client'
import type { PracticeResponse, PaginatedPracticesResponse, UserResponse } from '@/api/types'
// FE-436: the instance's settings never answer unless a test makes them -- the
// start values hold.
const settingsAnswer = vi.hoisted(() => ({
  get: (): Promise<unknown> => new Promise(() => {}),
}))
vi.mock('@/api/settings', () => ({ getAppSettings: () => settingsAnswer.get() }))
vi.mock('@/api/topics')

vi.mock('@/api/practices')
// Rejected -- both CalendarFilterModal's ensureTaxonomyCatalog() and this
// screen's own directionLabel() calls fall back to the identical hardcoded
// taxonomy on a failed fetch (see banner).
vi.mock('@/api/taxonomy')
// School mode (owner 2026-10-01): the stacked school calendar feeds off the
// school's own practices endpoint, not @/api/practices.
vi.mock('@/api/schools')

const push = vi.fn()
const back = vi.fn()
// Master mode (owner 2026-09-30): the stacked route carries :masterId.
// Owner 2026-10-03: it may also carry ?schoolId (the curator's school context).
// Reactive, like the real route: a navigation changes what the screen's
// computeds read (the scope reset on unmount depends on it).
const routeState = reactive({
  params: {} as Record<string, string>,
  query: {} as Record<string, string | undefined>,
})
vi.mock('vue-router', () => ({
  useRouter: () => ({ push, back }),
  useRoute: () => routeState,
}))

// -----------------------------------------------------------------------------
// Fixtures
// -----------------------------------------------------------------------------

const NOW = new Date('2026-07-20T12:00:00Z') // a Monday
const VIEWER_TZ = 'Europe/Moscow' // UTC+3 -- distinct from every fixture below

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

function practice(id: string, overrides: Partial<PracticeResponse> = {}): PracticeResponse {
  return {
    id,
    master_id: 'master_1',
    master_name: 'Мастер',
    master_avatar_url: null,
    master_methods: [],
    practice_type: 'live',
    status: 'scheduled',
    title: `Практика ${id}`,
    description: null,
    scheduled_at: '2026-07-20T15:00:00Z', // NOW + 3h -- future, same UTC day as NOW
    duration_minutes: 60,
    timezone: 'UTC',
    max_participants: 20,
    current_participants: 5,
    parent_practice_id: null,
    is_free: true,
    price_cents: 0,
    currency: 'EUR',
    direction: null,
    style: null,
    difficulty: null,
    is_paid: false,
    created_at: '2026-07-01T00:00:00Z',
    updated_at: null,
    ...overrides,
  }
}

function page(items: PracticeResponse[], total = items.length): PaginatedPracticesResponse {
  return { items, total, limit: 100, offset: 0 }
}

// -----------------------------------------------------------------------------
// Mount
// -----------------------------------------------------------------------------

let app: App | null = null
let host: HTMLElement | null = null
let pinia: Pinia

function mount(
  routeParams: Record<string, string> = {},
  routeQuery: Record<string, string | undefined> = {},
): HTMLElement {
  routeState.params = routeParams
  routeState.query = routeQuery
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp(CalendarView).use(createTestI18n())
  app.use(pinia)
  // The week is a Colada query (composables/queries/calendar.ts); the cache
  // lives in this test's Pinia, installed once (beforeEach).
  app.mount(host)
  return host
}

// COUNTED (velo-idiom §3). onMounted -> store.init() -> await loadWeek() ->
// await getPractices (1) -> re-render (1). In PARALLEL, the always-mounted
// CalendarFilterModal child's own onMounted awaits ensureTaxonomyCatalog()
// -> getActiveTaxonomy (1) -> re-render (1). Neither awaited by the other.
// Generous, matching the last two screens' precedent for a multi-seam mount.
async function flush(): Promise<void> {
  for (let i = 0; i < 8; i++) await nextTick()
}

function norm(s: string | null | undefined): string {
  return (s ?? '').replace(/[\u00A0\u202F\u2009]/g, ' ')
}
function text(): string {
  return norm(host?.textContent)
}

function loader(): HTMLElement | null {
  return host?.querySelector('.calendar__loader') ?? null
}
function emptyByTitle(t: string): HTMLElement | undefined {
  return Array.from(host?.querySelectorAll<HTMLElement>('.v-empty') ?? []).find(
    (e) => e.querySelector('.v-empty__title')?.textContent?.trim() === t,
  )
}
function dateHeader(): string {
  return norm(host?.querySelector('.calendar__date-header')?.textContent).trim()
}
function practiceCards(): HTMLElement[] {
  return Array.from(host?.querySelectorAll<HTMLElement>('.practice-list-card') ?? [])
}
function cardTitle(c: HTMLElement): string {
  return norm(c.querySelector('.practice-list-card__title')?.textContent).trim()
}
function cardBadge(c: HTMLElement): string {
  return norm(c.querySelector('.v-badge')?.textContent).trim()
}
function dayCellByNum(num: number): HTMLButtonElement | undefined {
  // [ribbon] The pill label is DD.MM now -- match the day part before the dot
  // so every "find day N" call site keeps its original intent.
  return Array.from(host?.querySelectorAll<HTMLButtonElement>('.week-strip__day') ?? []).find(
    (b) => Number(b.querySelector('.week-strip__num')?.textContent?.trim().split('.')[0]) === num,
  )
}
function dayCellHasDot(b: HTMLButtonElement): boolean {
  return !!b.querySelector('.week-strip__dot--visible')
}
function selectPill(): HTMLButtonElement | undefined {
  return host?.querySelector<HTMLButtonElement>('.calendar__select-expand') ?? undefined
}
function funnel(): HTMLButtonElement | undefined {
  return host?.querySelector<HTMLButtonElement>('.calendar__funnel') ?? undefined
}
function collapseBtn(): HTMLButtonElement | undefined {
  return host?.querySelector<HTMLButtonElement>('.calendar__collapse') ?? undefined
}
function activeChipEls(): HTMLButtonElement[] {
  return Array.from(host?.querySelectorAll<HTMLButtonElement>('.calendar__chip--on') ?? [])
}
function activeChipTexts(): string[] {
  return activeChipEls().map((c) => norm(c.textContent).trim())
}
function chipByText(t: string): HTMLButtonElement | undefined {
  return activeChipEls().find((c) => norm(c.textContent).trim() === t)
}

// Modal is teleported to document.body (SC-07).
function modalOverlay(): HTMLElement | null {
  return document.body.querySelector<HTMLElement>('.v-modal__overlay')
}
// SC-13b: a closing VModal is parked at `.v-modal-leave-active`, not removed.
function modalIsOpen(): boolean {
  const el = modalOverlay()
  return !!el && !el.classList.contains('v-modal-leave-active')
}

// -----------------------------------------------------------------------------

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)

  pinia = createPinia()
  createApp({}).use(pinia).use(PiniaColada, coladaOptions)
  setActivePinia(pinia)

  vi.mocked(practicesApi.getPractices)
    .mockReset()
    .mockResolvedValue(page([practice('p1')]))
  vi.mocked(cgApi.getSchoolPractices)
    .mockReset()
    .mockResolvedValue({ items: [], total: 0, limit: 100, offset: 0 })
  vi.mocked(taxonomyApi.getActiveTaxonomy)
    .mockReset()
    .mockRejectedValue(new Error('offline in test'))

  useAuthStore().user = user()

  settingsAnswer.get = () => new Promise(() => {})
  vi.mocked(topicsApi.getTopics).mockReset().mockResolvedValue({ topics: [] })

  routeState.params = {}
  routeState.query = {}
  // The back-control tests key off window.history.state.back (Vue Router's
  // own marker) -- clear it so tests cannot leak state into each other.
  window.history.replaceState(null, '')
  push.mockReset()
  back.mockReset()
})

afterEach(() => {
  app?.unmount()
  host?.remove()
  app = null
  host = null

  document.body
    .querySelectorAll('.v-modal__overlay, .v-sheet__overlay')
    .forEach((el) => el.remove())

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

describe('CalendarView', () => {
  // ===========================================================================
  describe('the ladder', () => {
    it('loading (initial): shows the loader and nothing else while the first fetch is in flight', async () => {
      vi.mocked(practicesApi.getPractices).mockReturnValue(new Promise(() => {}))
      mount()
      await flush()

      expect(loader()).not.toBeNull()
      expect(emptyByTitle('Не удалось загрузить')).toBeUndefined()
      expect(emptyByTitle('Нет практик')).toBeUndefined()
      expect(practiceCards()).toHaveLength(0)
    })

    it('error: shows the generic fallback (unmapped code), and the ordering means error wins over empty (not "Нет практик")', async () => {
      // B8 (PROMPT №747): extractApiError no longer surfaces e.detail at all
      // -- the old comment's premise is gone. An unmapped code lands on the
      // call site's own fallback ('service_unavailable' has a phrase since
      // FE-192, so the fixture names a code the catalog does not carry).
      vi.mocked(practicesApi.getPractices).mockImplementation(() =>
        Promise.reject(new ApiResponseError(503, 'Сервис недоступен', 'practices_down')),
      )
      mount()
      await flush()

      const err = emptyByTitle('Не удалось загрузить')
      expect(err).toBeDefined()
      expect(norm(err?.querySelector('.v-empty__desc')?.textContent)).toBe(
        'Не удалось загрузить календарь',
      )
      // The same underlying condition (weekPractices=[]) that would show
      // "empty" is ALSO true here -- proving error precedes it, not just
      // that error renders in isolation.
      expect(emptyByTitle('Нет практик')).toBeUndefined()
    })

    it('error fallback: a non-ApiResponseError shows the hardcoded fallback, not a raw exception message (SC-05)', async () => {
      vi.mocked(practicesApi.getPractices).mockRejectedValue(new Error('ECONNRESET'))
      mount()
      await flush()

      const err = emptyByTitle('Не удалось загрузить')
      expect(norm(err?.querySelector('.v-empty__desc')?.textContent)).toBe(
        'Не удалось загрузить календарь',
      )
    })

    it('error: Retry re-calls loadWeek through the store (not a page reload)', async () => {
      vi.mocked(practicesApi.getPractices).mockRejectedValue(new Error('Сервис недоступен'))
      mount()
      await flush()
      vi.mocked(practicesApi.getPractices)
        .mockClear()
        .mockResolvedValue(page([practice('p1')]))

      const retryBtn = Array.from(
        emptyByTitle('Не удалось загрузить')?.querySelectorAll<HTMLButtonElement>('button') ?? [],
      ).find((b) => b.textContent?.trim() === 'Повторить')
      expect(retryBtn).toBeDefined()
      retryBtn?.click()
      await flush()

      expect(practicesApi.getPractices).toHaveBeenCalledTimes(1)
      expect(emptyByTitle('Не удалось загрузить')).toBeUndefined()
      expect(practiceCards()).toHaveLength(1)
    })

    it('empty: a genuinely empty day (no fetch error) shows "Нет практик", not the error state', async () => {
      vi.mocked(practicesApi.getPractices).mockResolvedValue(page([]))
      mount()
      await flush()

      expect(emptyByTitle('Нет практик')).toBeDefined()
      expect(emptyByTitle('Не удалось загрузить')).toBeUndefined()
      expect(loader()).toBeNull()
    })

    it("content: renders the selected day's practices with real titles and badges", async () => {
      vi.mocked(practicesApi.getPractices).mockResolvedValue(
        page([
          practice('p1', { title: 'Утренняя медитация', is_free: true }),
          practice('p2', { title: 'Вечерняя йога', is_free: false, is_paid: true }),
        ]),
      )
      mount()
      await flush()

      const cards = practiceCards()
      expect(cards).toHaveLength(2)
      const titles = cards.map(cardTitle)
      expect(titles).toEqual(['Утренняя медитация', 'Вечерняя йога'])
      expect(cardBadge(at(cards, 0))).toBe('Бесплатно')
      expect(cardBadge(at(cards, 1))).toBe('Оплачено')
    })
  })

  // ===========================================================================
  describe('day label + timezone', () => {
    it("SW2: uses the VIEWER profile timezone, not the practice's own -- distinguishing fixture", async () => {
      // 20:00 UTC on the 20th (after NOW=12:00Z, so not filtered as
      // already-started). In the VIEWER's Moscow (UTC+3) that's 23:00 on the
      // 20th -- the SAME calendar day as NOW there (15:00 on the 20th), which
      // is also the store's default selectedDate (bucketed in viewer tz,
      // store.ts:165-175) -- so this practice IS the day's content and the
      // correct label is the today label (i18n:common.today). In the practice's OWN tz (Asia/
      // Yekaterinburg, UTC+5, no DST) the same instant is 01:00 on the 21st,
      // while NOW there is still 17:00 on the 20th -- so the OLD buggy
      // behaviour (reading practice.timezone) renders the tomorrow label
      // (i18n:common.tomorrow) instead. Two
      // genuinely different strings -- unlike the previous version of this
      // test, the today label (i18n:common.today) alone can't be produced by
      // both branches by coincidence.
      vi.mocked(practicesApi.getPractices).mockResolvedValue(
        page([
          practice('p1', { scheduled_at: '2026-07-20T20:00:00Z', timezone: 'Asia/Yekaterinburg' }),
        ]),
      )
      mount()
      await flush()

      expect(dateHeader()).toBe('Сегодня')
    })

    it("dot-marker bucketing uses the VIEWER profile timezone, not the practice's own -- distinguishing fixture", async () => {
      // 22:30 UTC on the 20th: in the practice's OWN tz (UTC, if unset -> the
      // fixture default) it's still the 20th, but in the VIEWER's Moscow
      // (UTC+3) it's already 01:30 on the 21st. daysWithPractices buckets by
      // VIEWER tz (store.ts's own comment, confirmed): the dot must land on
      // the 21st's cell, not the 20th's -- this is the one place a
      // viewerTz-vs-practice-tz mix-up would be directly observable.
      vi.mocked(practicesApi.getPractices).mockResolvedValue(
        page([practice('p_late', { scheduled_at: '2026-07-20T22:30:00Z', timezone: 'UTC' })]),
      )
      mount()
      await flush()

      const day20 = dayCellByNum(20)
      const day21 = dayCellByNum(21)
      expect(day20).toBeDefined()
      expect(day21).toBeDefined()
      expect(dayCellHasDot(must(day20, 'the 20th'))).toBe(false)
      expect(dayCellHasDot(must(day21, 'the 21st'))).toBe(true)
    })
  })

  // ===========================================================================
  describe('week navigation', () => {
    it('selecting a different day within the loaded week does NOT refetch (client-side slice)', async () => {
      vi.mocked(practicesApi.getPractices).mockResolvedValue(
        page([
          practice('today', { scheduled_at: '2026-07-20T15:00:00Z' }),
          practice('tomorrow', { scheduled_at: '2026-07-21T15:00:00Z', title: 'Завтрашняя' }),
        ]),
      )
      mount()
      await flush()
      expect(practicesApi.getPractices).toHaveBeenCalledTimes(1)
      expect(practiceCards()).toHaveLength(1)

      dayCellByNum(21)?.click()
      await flush()

      expect(practicesApi.getPractices).toHaveBeenCalledTimes(1) // still just the initial load
      expect(practiceCards().map(cardTitle)).toEqual(['Завтрашняя'])
    })

    it('next/prev week reload with a shifted date range (arrows removed, owner pass -- the store action stays the seam)', async () => {
      mount()
      await flush()

      expect(practicesApi.getPractices).toHaveBeenCalledTimes(1)

      useCalendarStore().nextWeek()
      await flush()

      expect(practicesApi.getPractices).toHaveBeenCalledTimes(2)
    })

    it('next-week loading: while the shifted week\'s fetch is in flight, the loader shows and stale old-week data does not flash "Нет практик" (regression, BUG №461)', async () => {
      // shiftWindow() moves selectedDate SYNCHRONOUSLY; weekPractices still
      // holds the OLD week's (non-empty) items until the new fetch resolves.
      // A guard keyed on weekPractices.length would read that stale non-empty
      // list as "not loading" and fall through to dayPractices (now filtered
      // against the NEW date -- always empty, since a 7-day shift never
      // overlaps the old week) -- rendering the empty state
      // (i18n:user.screens.calendar.emptyPlain) while genuinely
      // still loading.
      mount()
      await flush()
      expect(practiceCards()).toHaveLength(1) // sanity: current week has content

      vi.mocked(practicesApi.getPractices).mockReturnValue(new Promise(() => {}))
      void useCalendarStore().nextWeek()
      await flush()

      expect(loader()).not.toBeNull()
      expect(emptyByTitle('Нет практик')).toBeUndefined()
      expect(practiceCards()).toHaveLength(0)
    })
  })

  // ===========================================================================
  describe('the "Выбрать практики" selector', () => {
    it('collapsed by default: pill + funnel, no chips row', async () => {
      mount()
      await flush()

      expect(selectPill()).toBeDefined()
      expect(activeChipEls()).toHaveLength(0)
    })

    it('funnel opens the filter modal directly, WITHOUT expanding the chip row', async () => {
      mount()
      await flush()

      funnel()?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await flush()

      expect(modalIsOpen()).toBe(true)
      expect(selectPill()).toBeDefined() // still collapsed -- funnel didn't expand
    })

    it('a11y: the pill holds two sibling buttons (no nested interactive), the funnel is labelled', async () => {
      mount()
      await flush()

      const f = funnel()
      expect(f?.tagName).toBe('BUTTON')
      expect(f?.getAttribute('type')).toBe('button')
      expect(f?.getAttribute('aria-label')).toBe('Фильтр')
      expect(f?.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true')
      expect(host?.querySelectorAll('.calendar__select-pill button')).toHaveLength(2)
      expect(host?.querySelector('button button')).toBeNull()
      // Native buttons are tab stops: neither is taken out of the focus order.
      expect(selectPill()?.getAttribute('tabindex')).toBeNull()
      expect(f?.getAttribute('tabindex')).toBeNull()
    })

    it('tapping the pill body (not the funnel) expands to the chip row; collapse returns to the pill', async () => {
      mount()
      await flush()

      selectPill()?.click()
      await flush()

      expect(selectPill()).toBeUndefined()
      expect(text()).toContain('Фильтры не выбраны')

      collapseBtn()?.click()
      await flush()

      expect(selectPill()).toBeDefined()
    })
  })

  // ===========================================================================
  describe('active filter chips', () => {
    it('renders one chip per active facet, with the RIGHT label per kind (6 kinds, style deliberately excluded)', async () => {
      const store = (await import('@/stores/calendar')).useCalendarStore()
      store.filters.direction = ['meditation']
      store.filters.difficulty = ['beginner', 'high']
      store.filters.practice_type = ['live', 'replay']
      store.filters.duration_bucket = 'short'
      store.filters.time_of_day = 'morning'
      store.filters.style = ['silence'] // must NOT produce a visible chip
      mount()
      await flush()
      // Chips only render once expanded -- the collapsed pill shows neither
      // chips nor a count (.vue:49-61 vs :64-110, mutually exclusive v-if).
      selectPill()?.click()
      await flush()

      expect(activeChipTexts().sort()).toEqual(
        [
          'Медитация', // direction (directionLabel, hardcoded fallback)
          'Начальная', // difficulty
          'Высокая', // difficulty
          'Live', // practice_type
          'Записи', // practice_type
          'До 1 часа', // duration_bucket
          'Утро', // time_of_day
        ].sort(),
      )
      // Style never renders as its own chip (documented exclusion, .vue:261-264).
      expect(chipByText('silence')).toBeUndefined()
      expect(chipByText('Медитация')).toBeDefined()
    })

    it('a language filter (FE-482) is a chip named in the interface language; removing one keeps the other facets', async () => {
      const store = (await import('@/stores/calendar')).useCalendarStore()
      store.filters.language = ['English', 'Українська']
      store.filters.time_of_day = 'morning'
      mount()
      await flush()
      selectPill()?.click()
      await flush()

      expect(activeChipTexts().sort()).toEqual(['Английский', 'Украинский', 'Утро'].sort())
      vi.mocked(practicesApi.getPractices).mockClear()

      chipByText('Английский')?.click()
      await flush()

      expect(store.filters.language).toEqual(['Українська'])
      expect(store.filters.time_of_day).toBe('morning')
      expect(practicesApi.getPractices).toHaveBeenCalledTimes(1)

      chipByText('Украинский')?.click()
      await flush()
      expect(store.filters.language).toBeUndefined()
    })

    it('a gender filter (FE-488) is a removable chip only where the instance shows genders', async () => {
      const store = (await import('@/stores/calendar')).useCalendarStore()
      store.filters.gender = 'female'
      store.filters.time_of_day = 'morning'
      mount()
      await flush()
      selectPill()?.click()
      await flush()
      expect(activeChipTexts()).toEqual(['Утро'])

      applyAppSettings({ ...APP_SETTINGS_START, master_gender_enabled: true })
      await flush()
      expect(activeChipTexts().sort()).toEqual(['Женщина', 'Утро'].sort())

      // Removing another facet keeps the gender one.
      chipByText('Утро')?.click()
      await flush()
      expect(store.filters.gender).toBe('female')

      chipByText('Женщина')?.click()
      await flush()
      expect(store.filters.gender).toBeUndefined()
      applyAppSettings(APP_SETTINGS_START)
    })

    it('a saved difficulty makes no chip while the build hides it (FE-476)', async () => {
      difficulty.shown = false
      const store = (await import('@/stores/calendar')).useCalendarStore()
      store.filters.difficulty = ['beginner', 'high']
      store.filters.time_of_day = 'morning'
      mount()
      await flush()
      selectPill()?.click()
      await flush()

      expect(activeChipTexts()).toEqual(['Утро'])
    })

    it('no active filters: shows "Фильтры не выбраны" in the expanded row', async () => {
      mount()
      await flush()
      selectPill()?.click()
      await flush()

      expect(text()).toContain('Фильтры не выбраны')
      expect(activeChipEls()).toHaveLength(0)
    })

    it('removing a MULTI-select chip (difficulty) keeps the other value and every other facet', async () => {
      const store = (await import('@/stores/calendar')).useCalendarStore()
      store.filters.difficulty = ['beginner', 'high']
      store.filters.time_of_day = 'morning'
      mount()
      await flush()
      selectPill()?.click()
      await flush()
      vi.mocked(practicesApi.getPractices).mockClear()

      chipByText('Начальная')?.click()
      await flush()

      expect(store.filters.difficulty).toEqual(['high'])
      expect(store.filters.time_of_day).toBe('morning') // untouched
      expect(practicesApi.getPractices).toHaveBeenCalledTimes(1) // reloaded
    })

    it('removing a SINGLE-select chip (duration_bucket) clears just that axis', async () => {
      const store = (await import('@/stores/calendar')).useCalendarStore()
      store.filters.duration_bucket = 'short'
      store.filters.direction = ['yoga']
      mount()
      await flush()
      selectPill()?.click()
      await flush()

      chipByText('До 1 часа')?.click()
      await flush()

      expect(store.filters.duration_bucket).toBeUndefined()
      expect(store.filters.direction).toEqual(['yoga'])
    })

    it('removing the LAST direction cascades to clear style too (an orphaned style is meaningless)', async () => {
      const store = (await import('@/stores/calendar')).useCalendarStore()
      store.filters.direction = ['meditation']
      store.filters.style = ['silence']
      mount()
      await flush()
      selectPill()?.click()
      await flush()

      chipByText('Медитация')?.click()
      await flush()

      expect(store.filters.direction).toBeUndefined()
      expect(store.filters.style).toBeUndefined()
    })
  })

  // ===========================================================================
  describe('the topic facet (FE-383)', () => {
    const TOPICS = [
      { id: 'anxiety', label: 'Тревога' },
      { id: 'burnout', label: 'Выгорание' },
    ]

    function ask(): void {
      settingsAnswer.get = () =>
        Promise.resolve({ ...APP_SETTINGS_START, master_topics_enabled: true })
      vi.mocked(topicsApi.getTopics).mockResolvedValue({ topics: TOPICS })
    }

    async function openExpanded(): Promise<void> {
      mount()
      await flush()
      // The clock is faked: the answers of the two reads land on its queue.
      await vi.advanceTimersByTimeAsync(0)
      await flush()
      selectPill()?.click()
      await flush()
    }

    it('a picked topic narrows the week and is a chip with its name; removing it keeps the rest', async () => {
      ask()
      const store = (await import('@/stores/calendar')).useCalendarStore()
      store.filters.topic = ['anxiety', 'burnout']
      store.filters.time_of_day = 'morning'
      await openExpanded()

      expect(activeChipTexts().sort()).toEqual(['Выгорание', 'Тревога', 'Утро'])
      expect(practicesApi.getPractices).toHaveBeenLastCalledWith(
        expect.objectContaining({ topic: ['anxiety', 'burnout'] }),
        100,
        0,
      )

      chipByText('Тревога')?.click()
      await flush()

      expect(store.filters.topic).toEqual(['burnout'])
      expect(store.filters.time_of_day).toBe('morning')
      expect(practicesApi.getPractices).toHaveBeenLastCalledWith(
        expect.objectContaining({ topic: ['burnout'] }),
        100,
        0,
      )
    })

    it('a topic the list no longer offers leaves the filter', async () => {
      ask()
      const store = (await import('@/stores/calendar')).useCalendarStore()
      store.filters.topic = ['hidden', 'burnout']
      await openExpanded()

      expect(store.filters.topic).toEqual(['burnout'])
      expect(activeChipTexts()).toEqual(['Выгорание'])
    })

    it('where the instance does not ask for topics a held one neither narrows the week nor makes a chip', async () => {
      settingsAnswer.get = () => Promise.resolve(APP_SETTINGS_START)
      const store = (await import('@/stores/calendar')).useCalendarStore()
      store.filters.topic = ['burnout']
      store.filters.time_of_day = 'morning'
      await openExpanded()

      expect(practicesApi.getPractices).toHaveBeenLastCalledWith(
        expect.objectContaining({ topic: undefined, time_of_day: 'morning' }),
        100,
        0,
      )
      expect(activeChipTexts()).toEqual(['Утро'])
      expect(topicsApi.getTopics).not.toHaveBeenCalled()
    })

    it('a list that failed to load keeps the picked topics', async () => {
      ask()
      vi.mocked(topicsApi.getTopics).mockRejectedValue(new Error('offline'))
      const store = (await import('@/stores/calendar')).useCalendarStore()
      store.filters.topic = ['burnout']
      await openExpanded()

      expect(store.filters.topic).toEqual(['burnout'])
    })
  })

  // ===========================================================================
  describe('card navigation', () => {
    it('clicking a practice card routes to practice-detail with its id', async () => {
      vi.mocked(practicesApi.getPractices).mockResolvedValue(page([practice('p1')]))
      mount()
      await flush()

      practiceCards()[0]?.click()
      await flush()

      expect(push).toHaveBeenCalledWith({ name: 'practice-detail', params: { id: 'p1' } })
    })
  })

  // ===========================================================================
  describe('money (NBSP)', () => {
    it('a priced, non-free, non-paid practice renders the REAL formatted price above 999 (NBSP-safe)', async () => {
      vi.mocked(practicesApi.getPractices).mockResolvedValue(
        page([
          practice('p1', { is_free: false, is_paid: false, price_cents: 152350, currency: 'EUR' }),
        ]),
      )
      mount()
      await flush()

      expect(cardBadge(at(practiceCards(), 0))).toContain('1 523,50')
    })
  })

  // ===========================================================================
  describe('master mode (user-calendar-master, owner 2026-09-30)', () => {
    it("mounts with :masterId and fetches THAT master's scheduled practices; the viewer filter UI sits out", async () => {
      mount({ masterId: 'm9' })
      await flush()

      expect(practicesApi.getPractices).toHaveBeenCalledWith(
        expect.objectContaining({ master_id: 'm9', status: 'scheduled' }),
        100,
        0,
      )
      expect(text()).toContain('Практики мастера')
      expect(text()).not.toContain('Выбрать практики')
    })

    it('the back control is a true RETURN: history-back when the profile is behind (keeps its ?schoolId), profile-push on a deep link', async () => {
      mount({ masterId: 'm9' })
      await flush()

      const backBtn = host?.querySelector<HTMLButtonElement>('.calendar__back')
      expect(backBtn).not.toBeNull()

      // Arrived from the profile (Vue Router marked the in-app origin): true
      // back -- the profile re-enters WITH its query, curator context intact.
      window.history.replaceState({ back: '/user/masters/m9?schoolId=g1' }, '')
      must(backBtn, 'the back button').click()
      expect(back).toHaveBeenCalledTimes(1)
      expect(push).not.toHaveBeenCalled()

      // Deep link (no in-app history): deterministic landing on the profile.
      window.history.replaceState(null, '')
      must(backBtn, 'the back button').click()
      expect(push).toHaveBeenCalledWith({
        name: 'user-master-public',
        params: { id: 'm9' },
      })
    })

    it('leaving the screen resets the master scope -- the shared store must not poison the tab calendar', async () => {
      mount({ masterId: 'm9' })
      await flush()

      const store = useCalendarStore()
      expect(store.masterScope).toBe('m9')

      app?.unmount()
      host?.remove()
      app = null
      host = null

      expect(store.masterScope).toBeNull()
    })

    it('owner 2026-10-03: ?schoolId on the master route scopes the feed to THAT school -- scope and school filter both reach the store, and reset together', async () => {
      mount({ masterId: 'm9' }, { schoolId: 'g1' })
      await flush()

      const store = useCalendarStore()
      expect(store.masterScope).toBe('m9')
      expect(store.masterSchoolFilter).toBe('g1')

      app?.unmount()
      host?.remove()
      app = null
      host = null

      // The school filter resets WITH the scope -- a leaked filter would keep
      // hiding practices in the viewer's own tab calendar forever.
      expect(store.masterScope).toBeNull()
      expect(store.masterSchoolFilter).toBeNull()
    })

    it('owner 2026-10-03: the school filter is CLIENT-side -- the request is still the plain public master feed', async () => {
      mount({ masterId: 'm9' }, { schoolId: 'g1' })
      await flush()

      expect(practicesApi.getPractices).toHaveBeenCalledWith(
        expect.objectContaining({ master_id: 'm9', status: 'scheduled' }),
        100,
        0,
      )
    })
  })

  describe('school mode (user-calendar-school, owner 2026-10-01)', () => {
    it('mounts with :schoolId, feeds off the school endpoint, and sits the personal filter UI out', async () => {
      vi.mocked(cgApi.getSchoolPractices).mockResolvedValue({
        items: [practice('sp1')],
        total: 1,
        limit: 100,
        offset: 0,
      })
      mount({ schoolId: 'g7' })
      await flush()

      // The feed comes from the school's own endpoint, never the personal
      // week feed -- the two answer different questions.
      expect(cgApi.getSchoolPractices).toHaveBeenCalledWith('g7', 100, 0)
      expect(practicesApi.getPractices).not.toHaveBeenCalled()
      expect(text()).toContain('Практики школы')
      expect(text()).not.toContain('Выбрать практики')
      expect(practiceCards()).toHaveLength(1)
      expect(cardTitle(at(practiceCards(), 0))).toBe('Практика sp1')
    })

    it('the back control returns to the school page on a deep link', async () => {
      mount({ schoolId: 'g7' })
      await flush()

      const backBtn = host?.querySelector<HTMLButtonElement>('.calendar__back')
      expect(backBtn).not.toBeNull()

      // Arrived in-app: true back -- the school page re-enters as it was.
      window.history.replaceState({ back: '/user/schools/g7' }, '')
      must(backBtn, 'the back button').click()
      expect(back).toHaveBeenCalledTimes(1)
      expect(push).not.toHaveBeenCalled()

      // Deep link (no in-app history): deterministic landing on the school.
      window.history.replaceState(null, '')
      must(backBtn, 'the back button').click()
      expect(push).toHaveBeenCalledWith({
        name: 'user-school',
        params: { id: 'g7' },
      })
    })

    it('leaving the screen resets the school scope and feed -- the shared store must not poison the tab calendar', async () => {
      vi.mocked(cgApi.getSchoolPractices).mockResolvedValue({
        items: [practice('sp1')],
        total: 1,
        limit: 100,
        offset: 0,
      })
      mount({ schoolId: 'g7' })
      await flush()

      const store = useCalendarStore()
      expect(store.schoolScope).toBe('g7')
      expect(store.weekParams.school).toBe('g7')
      expect(cgApi.getSchoolPractices).toHaveBeenCalledWith('g7', 100, 0)

      app?.unmount()
      host?.remove()
      app = null
      host = null

      // The feed itself is a Colada entry keyed by the school: with the scope
      // gone, the tab calendar's key is the viewer's own week again.
      expect(store.schoolScope).toBeNull()
      expect(store.weekParams.school).toBeNull()
    })
  })

  describe('the month sheet (FE-402)', () => {
    const inSheet = <T extends HTMLElement>(selector: string): T | null =>
      document.body.querySelector<T>(`.v-sheet__overlay:not(.v-sheet-leave-active) ${selector}`)
    const sheetDay = (key: string) =>
      must(inSheet<HTMLButtonElement>(`[data-day="${key}"]`), `the sheet day ${key}`)
    const sheetMonth = () => inSheet('.month-sheet__month')?.textContent?.trim()
    const dottedSheetDays = () =>
      Array.from(document.body.querySelectorAll('.month-sheet__day--marked'), (el) =>
        el.getAttribute('data-day'),
      )
    async function openMonth(): Promise<void> {
      host?.querySelector<HTMLButtonElement>('.week-strip__month-chip')?.click()
      await flush()
    }

    it('opens on the month of the selected day and asks for that month under the chosen filters', async () => {
      const store = (await import('@/stores/calendar')).useCalendarStore()
      store.filters.time_of_day = 'morning'
      mount()
      await flush()
      vi.mocked(practicesApi.getPractices).mockClear()

      await openMonth()

      expect(sheetMonth()).toBe('Июль 2026')
      expect(practicesApi.getPractices).toHaveBeenCalledTimes(1)
      const [query] = at(vi.mocked(practicesApi.getPractices).mock.calls, 0)
      expect(query).toMatchObject({ time_of_day: 'morning', sort_by: 'scheduled_at' })
      // Every instant that can read as 1..31 July in the viewer's own zone.
      const range = query as { date_from: string; date_to: string }
      expect(Date.parse(range.date_from)).toBeLessThanOrEqual(Date.parse('2026-06-30T12:00:00Z'))
      expect(Date.parse(range.date_to)).toBeGreaterThanOrEqual(Date.parse('2026-08-01T09:00:00Z'))
    })

    it('asks nothing for a month while the sheet is closed', async () => {
      mount()
      await flush()

      expect(practicesApi.getPractices).toHaveBeenCalledTimes(1) // the week only
      expect(inSheet('.month-sheet')).toBeNull()
    })

    it('dots the days its list would fill: not the started ones, not those taken by another', async () => {
      vi.mocked(practicesApi.getPractices).mockResolvedValue(
        page([
          practice('p1', { scheduled_at: '2026-07-20T09:00:00Z' }), // started
          practice('p2', { scheduled_at: '2026-07-28T09:00:00Z' }),
          // 22:00 UTC is the next day in the viewer's zone.
          practice('p3', { scheduled_at: '2026-07-29T22:00:00Z' }),
          practice('p4', {
            scheduled_at: '2026-07-24T09:00:00Z',
            max_participants: 1,
            current_participants: 1,
          }),
        ]),
      )
      mount()
      await flush()

      await openMonth()

      expect(dottedSheetDays()).toEqual(['2026-07-28', '2026-07-30'])
    })

    it('a day picked there is selected on the strip and its list is shown, filters kept', async () => {
      vi.mocked(practicesApi.getPractices).mockResolvedValue(
        page([practice('later', { scheduled_at: '2026-07-28T09:00:00Z' })]),
      )
      const store = (await import('@/stores/calendar')).useCalendarStore()
      store.filters.time_of_day = 'morning'
      mount()
      await flush()
      expect(practiceCards()).toHaveLength(0)
      await openMonth()

      sheetDay('2026-07-28').click()
      await flush()

      expect(inSheet('.month-sheet')).toBeNull()
      expect(dayCellByNum(28)?.getAttribute('aria-pressed')).toBe('true')
      expect(practiceCards().map(cardTitle)).toEqual(['Практика later'])
      expect(store.filters.time_of_day).toBe('morning')
    })

    it('turning the month keeps the selected day; closing keeps it too', async () => {
      mount()
      await flush()
      const store = useCalendarStore()
      const selected = store.selectedDate
      await openMonth()

      inSheet<HTMLButtonElement>('.month-sheet__next')?.click()
      await flush()
      expect(sheetMonth()).toBe('Август 2026')
      expect(store.selectedDate).toBe(selected)

      inSheet<HTMLButtonElement>('[aria-label="Закрыть"]')?.click()
      await flush()

      expect(inSheet('.month-sheet')).toBeNull()
      expect(store.selectedDate).toBe(selected)
    })

    it('shows a loader while the month is on its way, also on a retry after a failure', async () => {
      mount()
      await flush()
      vi.mocked(practicesApi.getPractices).mockRejectedValue(new Error('offline'))
      await openMonth()
      vi.mocked(practicesApi.getPractices).mockReturnValue(new Promise(() => {}))

      inSheet<HTMLButtonElement>('.month-sheet__foot button')?.click()
      await flush()

      expect(inSheet('.month-sheet__foot [role="status"]')).not.toBeNull()
      expect(inSheet('.month-sheet__foot button')).toBeNull()
    })

    it("a curator's school context marks only that school's sessions of the master", async () => {
      vi.mocked(practicesApi.getPractices).mockResolvedValue(
        page([
          practice('own', { scheduled_at: '2026-07-28T09:00:00Z' }),
          practice('school', { scheduled_at: '2026-07-30T09:00:00Z', school_id: 'g1' }),
        ]),
      )
      mount({ masterId: 'm9' }, { schoolId: 'g1' })
      await flush()

      await openMonth()

      expect(dottedSheetDays()).toEqual(['2026-07-30'])
    })

    it('a month that did not load says so and retries', async () => {
      mount()
      await flush()
      vi.mocked(practicesApi.getPractices).mockRejectedValue(new Error('offline'))

      await openMonth()

      expect(inSheet('.month-sheet__foot')?.textContent).toContain('Не удалось загрузить календарь')
      vi.mocked(practicesApi.getPractices).mockResolvedValue(
        page([practice('p2', { scheduled_at: '2026-07-28T09:00:00Z' })]),
      )
      inSheet<HTMLButtonElement>('.month-sheet__foot button')?.click()
      await flush()

      expect(dottedSheetDays()).toEqual(['2026-07-28'])
    })

    it("a school's calendar marks the month from the school's own feed", async () => {
      vi.mocked(cgApi.getSchoolPractices).mockResolvedValue({
        items: [practice('sp1', { scheduled_at: '2026-07-28T09:00:00Z' })],
        total: 1,
        limit: 100,
        offset: 0,
      })
      mount({ schoolId: 'g7' })
      await flush()

      await openMonth()

      expect(dottedSheetDays()).toEqual(['2026-07-28'])
      expect(practicesApi.getPractices).not.toHaveBeenCalled()
    })

    it("a school's feed that did not load is said in the sheet, and «Повторить» reads it", async () => {
      vi.mocked(cgApi.getSchoolPractices).mockRejectedValue(new Error('offline'))
      mount({ schoolId: 'g7' })
      await flush()

      await openMonth()

      expect(inSheet('.month-sheet__foot button')).not.toBeNull()
      let answer: (feed: PaginatedPracticesResponse) => void = () => {}
      vi.mocked(cgApi.getSchoolPractices).mockReturnValue(
        new Promise((resolve) => {
          answer = resolve
        }),
      )
      inSheet<HTMLButtonElement>('.month-sheet__foot button')?.click()
      await flush()
      expect(inSheet('.month-sheet__foot [role="status"]')).not.toBeNull()

      answer(page([practice('sp1', { scheduled_at: '2026-07-28T09:00:00Z' })]))
      await flush()
      expect(dottedSheetDays()).toEqual(['2026-07-28'])
    })

    it('opens the month the ribbon was scrolled to, the selected day kept', async () => {
      mount()
      await flush()
      const store = useCalendarStore()
      const selected = store.selectedDate
      store.shiftDays(20) // the five visible days: 9..13 August
      await flush()

      await openMonth()

      expect(sheetMonth()).toBe('Август 2026')
      expect(store.selectedDate).toBe(selected)
    })

    it('reads a busy month past the five pages a week reads', async () => {
      // One session a day, two a page: each page after the first adds one day.
      const dates = [21, 22, 23, 24, 25, 26, 27, 28].map((d) => `2026-07-${d}`)
      const busy = dates.map((d) => practice(d, { scheduled_at: `${d}T09:00:00Z` }))
      vi.mocked(practicesApi.getPractices).mockImplementation(async (query) => {
        const from = Date.parse((query as { date_from: string }).date_from)
        const rest = busy.filter((p) => Date.parse(p.scheduled_at) >= from)
        return page(rest.slice(0, 2), rest.length)
      })
      mount()
      await flush()

      await openMonth()
      await flush()

      expect(dottedSheetDays()).toEqual(dates)
    })

    it('a reset of the practice lists rereads the open month, its dots kept meanwhile and after a failure', async () => {
      vi.mocked(practicesApi.getPractices).mockResolvedValue(
        page([practice('p2', { scheduled_at: '2026-07-28T09:00:00Z' })]),
      )
      mount()
      await flush()
      await openMonth()
      let fail: () => void = () => {}
      const held = new Promise<PaginatedPracticesResponse>((_, reject) => {
        fail = () => reject(new Error('offline'))
      })
      vi.mocked(practicesApi.getPractices).mockClear().mockReturnValue(held)

      void useQueryCache(pinia)
        .invalidateQueries({ key: keys.practices.lists() })
        .catch(() => {})
      await flush()

      // The week asks again, and so does the month.
      expect(practicesApi.getPractices).toHaveBeenCalledTimes(2)
      expect(inSheet('.month-sheet__foot [role="status"]')).toBeNull()
      fail()
      await flush()
      expect(inSheet('.month-sheet__foot button')).toBeNull()
      expect(dottedSheetDays()).toEqual(['2026-07-28'])
    })

    it("leaves a school's calendar rereading after a reset, on a return and after the sheet", async () => {
      vi.mocked(cgApi.getSchoolPractices).mockResolvedValue({
        items: [],
        total: 0,
        limit: 100,
        offset: 0,
      })
      mount({ schoolId: 'g7' })
      await flush()
      // The screen again, over the feed still cached: nothing re-reads it on its own.
      app?.unmount()
      host?.remove()
      mount({ schoolId: 'g7' })
      await flush()
      await openMonth()
      inSheet<HTMLButtonElement>('[aria-label="Закрыть"]')?.click()
      await flush()
      expect(cgApi.getSchoolPractices).toHaveBeenCalledTimes(1)

      await useQueryCache(pinia).invalidateQueries({ key: keys.practices.lists() })

      expect(cgApi.getSchoolPractices).toHaveBeenCalledTimes(2)
    })
  })

  describe('leaving a stacked calendar through a route change (FE-178 review)', () => {
    function leave(): void {
      app?.unmount()
      host?.remove()
      app = null
      host = null
    }

    it('master: the scope this screen set is cleared although the route already moved on', async () => {
      mount({ masterId: 'm1' })
      await flush()
      const store = useCalendarStore()
      expect(store.masterScope).toBe('m1')

      // router.back() to the master profile: the route is the next one by unmount.
      routeState.params = { id: 'm1' }
      await nextTick()
      leave()

      expect(store.masterScope).toBeNull()
      expect(store.weekParams.master).toBeNull()
    })

    it('school: the same, for the school scope', async () => {
      mount({ schoolId: 'g7' })
      await flush()
      const store = useCalendarStore()
      expect(store.schoolScope).toBe('g7')

      routeState.params = { id: 'g7' }
      await nextTick()
      leave()

      expect(store.schoolScope).toBeNull()
    })

    it('a scope another screen set meanwhile is left alone', async () => {
      mount({ masterId: 'm1' })
      await flush()
      const store = useCalendarStore()
      // A newer stacked calendar took the store over before this one unmounted.
      store.setMasterScope('m2')

      leave()

      expect(store.masterScope).toBe('m2')
    })

    it('a retry after an error shows the loader, not the old error', async () => {
      vi.mocked(practicesApi.getPractices).mockRejectedValue(new Error('offline'))
      mount()
      await flush()
      expect(host?.textContent).toContain('Повторить')

      vi.mocked(practicesApi.getPractices).mockReturnValue(new Promise(() => {}))
      const retry = [...(host?.querySelectorAll('button') ?? [])].find((b) =>
        b.textContent?.includes('Повторить'),
      )
      retry?.click()
      await flush()

      expect(host?.textContent).not.toContain('Повторить')
      expect(loader()).not.toBeNull()
    })
  })
})
