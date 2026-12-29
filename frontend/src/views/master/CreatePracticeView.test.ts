// =============================================================================
// VELO Frontend -- CreatePracticeView Screen Tests
// =============================================================================
//
// This form is the only door a practice enters the world through, and it does
// NOT stop at "created". submit() (CreatePracticeView.vue:826-855) does two
// writes back to back:
//
//   createPractice(...)                       -- backend defaults status='draft'
//   updatePractice(created.id, {status:'scheduled'})  -- publishes it
//
// The second call is what makes the practice BOOKABLE by students (:850-855).
// So everything the form gets wrong ships straight to a live listing that people
// book against: a wrong scheduled_at moves a room full of students; a wrong
// recurrence spec fans one evening out into a series; a validation hole reaches
// the API as a 422 the master cannot read.
//
// The assertions that earn their keep are therefore: what can NEVER reach the
// API, the EXACT body that does, that publish sends what it claims and nothing
// else, and that the wall-clock the master typed is interpreted in the MASTER's
// timezone rather than the browser's.
//
// PATTERN C (hybrid). The two halves are driven through DIFFERENT seams, and
// mixing them would gut the test (SKILL.md Step 3):
//   - DATA half: the use-template block (i18n:masterScreens.createPractice.useTemplate)
//     reads the master's practice lists (useMyPractices),
//     and the direction options come from the taxonomy catalog. Both are
//     DEPENDENCIES, not the thing under test -> mocked wholesale behind getters
//     over a mutable object (the guards.test.ts trick, velo-idiom §5).
//   - FORM half: `form` is a local reactive() (:497-525) owned entirely by this
//     screen. It is driven by REAL DOM interaction -- typing into the field,
//     changing the <select>, tapping the real teleported DatePickerSheet, tapping
//     the real VDayPicker. Never by poking `form`, which would assert our own
//     fixture and leave the control -> form -> submit wiring untested.
//
// NO PINIA, verified rather than assumed. `useAuthStore` and the master's
// queries (with `useQueryCache`) are module-mocked below, and NO child in this tree resolves a store of its own
// (grep `use\w*Store\(` over src/components hits only BookingPopup, DiaryComposer
// and RoleSwitchSection -- none of which this screen renders). Installing a real
// Pinia to look like PracticeDetailView.test.ts would be cargo.
//
// TIME IS PINNED (vi.setSystemTime), for three independent reasons:
//   - todayDate = todayLocalISO() feeds the date sheet's :min (W-7, :494) --
//     which day cells are disabled is otherwise a different answer every run.
//   - validate() compares the picked instant against Date.now() (:731).
//   - DatePickerSheet opens on `new Date()` when it has no model value.
// Fixtures are literals relative to the frozen instant.
//
// RUNNER-TIMEZONE ASSUMPTION, stated because it is real: the frozen instant is
// 2026-07-20T12:00:00Z, and the tests that name day 19/20/21 assume the runner's
// LOCAL calendar date at that instant is 2026-07-20. True for every zone from
// UTC-12 to UTC+11 (CI runs UTC); a runner at UTC+12 or further east would see
// 2026-07-21 and those three tests would fail LOUDLY (the day cell throws / the
// disabled flag flips) rather than silently pass. Same exposure the neighbouring
// EditPracticeView.test.ts already carries at the same instant.
//
// Everything else is runner-zone independent on purpose: the MASTER's zone is
// pinned in the mocked auth user (form.timezone = authStore.user?.timezone,
// :517), and both validate() and submit() interpret the picked wall-clock in
// THAT zone via luxon (:728-731, :814-817). Europe/Moscow is UTC+3 with no DST
// since 2014, so the arithmetic is a constant.
//
// NO NBSP NORMALISATION, deliberately. This screen renders no formatMoney: the
// price is typed into a plain field next to the currency's sign (FE-420). The
// money assertions are on the POST BODY's integer cents and on the field's
// value, so the ru U+00A0 trap (velo-idiom §11) cannot bite. Prices here are
// invented.
//
// THE TAXONOMY CATALOG IS SEAMED AT useTaxonomyCatalog(), like the master's
// queries: it is a dependency here. serveCatalog() sets what the screen reads
// and applies the rows to utils/methodTaxonomy, as the real query does (that
// wiring has its own test, composables/queries/taxonomy.test.ts).
//
// NO ORDER DEPENDENCE. Declaration order is execution order, but nothing here
// relies on it. localStorage is cleared per test (the draft autosave, :597).
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import i18n from '@/locales'
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { computed, createApp, nextTick, reactive, type App } from 'vue'
import CreatePracticeView from '@/views/master/CreatePracticeView.vue'
import * as practicesApi from '@/api/practices'
import * as groupsApi from '@/api/groups'
import * as cgApi from '@/api/schools'
import * as mastersApi from '@/api/masters'
import { ApiResponseError } from '@/api/client'
import { applyInstanceConfig } from '@/platform/instance'
import type { TaxonomyListResponse } from '@/api/taxonomy'
import type { ServiceKindResponse } from '@/api/serviceKinds'
import { applyTaxonomyCatalog } from '@/utils/methodTaxonomy'
import { catalogOf } from '@/utils/taxonomy.test.fixture'
import type {
  CreatePracticeRequest,
  MasterProfileResponse,
  MasterPublicResponse,
  PracticeResponse,
  UserResponse,
} from '@/api/types'
import { APP_SETTINGS_START, applyAppSettings } from '@/utils/appSettings'
// FE-436: this suite replaces Pinia Colada, so the settings are read straight
// from the kept values (utils/appSettings): the start values unless a test sets others.
vi.mock('@/composables/queries/appSettings', async () => {
  const { computed } = await import('vue')
  const { appSettings } = await import('@/utils/appSettings')
  return { useAppSettings: () => computed(() => appSettings()) }
})

vi.mock('@/api/practices')
// P5 (PROMPT №594): the audience's specific-groups kind (i18n:practice.audience.groups)
// fetches the
// master's own custom groups on mount. Mocked wholesale (like practicesApi
// above) -- an unmocked call here would hit the real network in EVERY test
// in this file, not just the audience-specific ones below.
vi.mock('@/api/groups')

// FE-24 (GT P5): the fourth option fetches the master's eligible schools on
// mount -- mocked wholesale for the same reason as groups above.
vi.mock('@/api/schools')

// §1.6 delegation: the masterId query resolves the target's display name on
// mount -- mocked wholesale like the other api modules.
vi.mock('@/api/masters')

// The catalog the screen reads (see the banner); serveCatalog() fills it.
const catalogState = reactive<{
  catalog: TaxonomyListResponse | null
  loading: boolean
  failed: boolean
}>({ catalog: null, loading: false, failed: false })
const reloadCatalog = vi.fn()
vi.mock('@/composables/queries/taxonomy', () => ({
  // Real computeds: the template unwraps refs, not look-alikes.
  useTaxonomyCatalog: () => ({
    catalog: computed(() => catalogState.catalog),
    loading: computed(() => catalogState.loading),
    failed: computed(() => catalogState.failed),
    reload: () => reloadCatalog(),
  }),
}))

// The service kinds the screen reads (FE-396): null is "not asked yet", [] an
// instance without kinds -- the default, so a test that is not about them sees no field.
const kindsState = reactive<{ kinds: ServiceKindResponse[] | null; failed: boolean }>({
  kinds: [],
  failed: false,
})
const reloadKinds = vi.fn()
vi.mock('@/composables/queries/serviceKinds', () => ({
  useServiceKinds: () => ({
    kinds: computed(() => kindsState.kinds),
    loading: computed(() => kindsState.kinds === null && !kindsState.failed),
    failed: computed(() => kindsState.failed),
    reload: () => reloadKinds(),
  }),
}))

const serviceKind = (value: string, label: string, order = 1): ServiceKindResponse => ({
  id: `id-${value}`,
  value,
  label,
  display_order: order,
  is_active: true,
  billed_per_event: false,
})

function serveCatalog(catalog: TaxonomyListResponse): void {
  applyTaxonomyCatalog(catalog)
  Object.assign(catalogState, { catalog, loading: false, failed: false })
}

// The rows the fixtures' methods name (the profile in beforeEach).
const CATALOG = catalogOf(
  ['meditation', 'Медитация', [['silence', 'Медитация молчания']]],
  [
    'yoga',
    'Йога',
    [
      ['hatha', 'Хатха-йога'],
      ['kundalini', 'Кундалини-йога'],
    ],
  ],
  ['breathwork', 'Дыхательные практики'],
  ['circles', 'Круги', [['womens', 'Женский круг']]],
)

const push = vi.fn()
const back = vi.fn()
const replace = vi.fn()
// §1.6 delegation: the entry points arrive as query params (masterId from the
// master's public page, schoolId from the school page). Mutable so a test
// mounts WITH its query context.
const routeQuery: Record<string, string> = {}
vi.mock('vue-router', () => ({
  useRouter: () => ({ push, back, replace }),
  useRoute: () => ({ query: routeQuery }),
}))

const toastError = vi.fn()
const toastSuccess = vi.fn()
const toastInfo = vi.fn()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: toastError, success: toastSuccess, info: toastInfo }),
}))

// Both stores are DEPENDENCIES. Getters over a mutable object so tests mutate
// state instead of re-mocking (velo-idiom §5).
const masterState = reactive<{
  practices: PracticeResponse[]
  profile: MasterProfileResponse | null
  profileLoaded: boolean
  profileFailed: boolean
  /** Per list: the read failed with nothing to show / is in flight with nothing to show. */
  listFailed: { upcoming: boolean; past: boolean }
  listLoading: { upcoming: boolean; past: boolean }
}>({
  practices: [],
  profile: null,
  profileFailed: false,
  listFailed: { upcoming: false, past: false },
  listLoading: { upcoming: false, past: false },
  // PROMPT №556: defaults true -- masterStatusGuard (router/guards.ts, meta.requires verified-master) already
  // loads the profile before this screen mounts in the real app, so
  // "not yet loaded" is the abnormal case, not the default one. The two
  // tests that specifically exercise "profile hasn't loaded" override this.
  profileLoaded: true,
})
// The master's queries (composables/queries/master.ts), getters over the
// same object: the profile (its confirmed methods; whether it has answered --
// usePracticeTaxonomyOptions), the practice lists the use-template block
// offers (upcoming = masterState.practices, past empty), and the
// post-create refresh.
const myPracticesChanged = vi.fn()
const reloadProfile = vi.fn()
const refetchList = vi.fn()
vi.mock('@/composables/queries/master', () => ({
  useMasterProfile: () => ({
    profile: {
      get value() {
        return masterState.profile
      },
    },
    loaded: {
      get value() {
        return masterState.profileLoaded
      },
    },
    failed: {
      get value() {
        return masterState.profileFailed
      },
    },
    reload: () => reloadProfile(),
  }),
  useMyPractices: (bucket: 'upcoming' | 'past') => ({
    practices: {
      get value() {
        return bucket === 'upcoming' ? masterState.practices : []
      },
    },
    failed: {
      get value() {
        return masterState.listFailed[bucket]
      },
    },
    loading: {
      get value() {
        return masterState.listLoading[bucket]
      },
    },
    refetch: () => refetchList(bucket),
  }),
  myPracticesChanged: (...args: unknown[]) => myPracticesChanged(...args),
}))
// No Pinia here: the screen only hands the query cache to the functions above.
vi.mock('@pinia/colada', () => ({ useQueryCache: () => ({}) }))

const authState: { user: Partial<UserResponse> | null } = { user: null }
vi.mock('@/stores/auth', () => ({
  useAuthStore: () => ({
    get user() {
      return authState.user
    },
  }),
}))

const NOW = new Date('2026-07-20T12:00:00Z')

/** The frozen day. See the RUNNER-TIMEZONE ASSUMPTION in the banner. */
const TODAY_DAY = 20

const DRAFT_KEY = 'velo:create-practice-draft:u1'

function practice(overrides: Partial<PracticeResponse> = {}): PracticeResponse {
  return {
    id: 'p1',
    master_id: 'master_1',
    master_name: 'Мастер',
    practice_type: 'live',
    status: 'scheduled',
    title: 'Утренняя практика',
    description: 'Описание',
    what_to_prepare: 'Коврик',
    contraindications: 'Беременность',
    scheduled_at: '2026-07-22T10:00:00Z',
    duration_minutes: 60,
    timezone: 'Europe/Moscow',
    max_participants: 10,
    current_participants: 3,
    parent_practice_id: null,
    is_free: true,
    price_cents: 0,
    currency: 'EUR',
    direction: 'yoga',
    style: 'hatha',
    difficulty: 'beginner',
    created_at: '2026-07-01T00:00:00Z',
    updated_at: null,
    ...overrides,
  } as PracticeResponse
}

let app: App | null = null
let host: HTMLElement | null = null

function mount(): HTMLElement {
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp(CreatePracticeView).use(createTestI18n())
  app.mount(host)
  return host
}

// The DEEPEST chain in the file is submit(): await createPractice ->
// await updatePractice -> the fire-and-forget myPracticesChanged()
// continuation -> the finally's submitting=false -> the paint. Four awaits plus
// the paint = five; six leaves margin. (velo-idiom §3: count YOUR chain, do not
// copy a number. This one is counted -- it matches EditPracticeView's six by
// arithmetic, not by copying.)
async function flush(): Promise<void> {
  for (let i = 0; i < 6; i++) await nextTick()
}

function text(): string {
  return host?.textContent ?? ''
}

/** The field errors on show: a closed row keeps its last text for the animation. */
function openErrors(): string[] {
  return Array.from(host?.querySelectorAll('.v-field-error--open') ?? []).map(
    (el) => el.textContent?.trim() ?? '',
  )
}

function button(label: string): HTMLButtonElement | undefined {
  return Array.from(host?.querySelectorAll('button') ?? []).find((b) =>
    b.textContent?.includes(label),
  )
}

function inputByPlaceholder(placeholder: string): HTMLInputElement | null {
  return host?.querySelector<HTMLInputElement>(`input[placeholder="${placeholder}"]`) ?? null
}

function textareaByPlaceholder(placeholder: string): HTMLTextAreaElement | null {
  return host?.querySelector<HTMLTextAreaElement>(`textarea[placeholder="${placeholder}"]`) ?? null
}

function typeInto(el: HTMLInputElement | HTMLTextAreaElement | null, value: string): void {
  if (!el) throw new Error('field not rendered')
  el.value = value
  el.dispatchEvent(new Event('input'))
}

// The four VSelects are identified by their own placeholder <option> (VSelect.vue:23)
// rather than by index: the practice-style select appears and disappears with the
// chosen direction (:97), so an index would silently shift under the test.
function selectByPlaceholder(placeholder: string): HTMLSelectElement | undefined {
  return Array.from(host?.querySelectorAll<HTMLSelectElement>('select.v-select__field') ?? []).find(
    (s) => s.options[0]?.textContent?.trim() === placeholder,
  )
}

/** The direction picker's option labels, its placeholder included. */
function offeredDirections(): (string | undefined)[] {
  return Array.from(selectByPlaceholder('Направление практики')?.options ?? []).map((o) =>
    o.textContent?.trim(),
  )
}

function choose(el: HTMLSelectElement | undefined, value: string): void {
  if (!el) throw new Error('select not rendered')
  el.value = value
  if (el.value !== value) throw new Error(`option "${value}" is not offered`)
  el.dispatchEvent(new Event('change'))
}

/** The date/time trigger plates (PracticeSchedulePicker). The series
 *  end-date picker is the same component, excluded by its own class. */
function pickerTriggers(): HTMLElement[] {
  return Array.from(
    host?.querySelectorAll<HTMLElement>(
      '.practice-schedule-picker:not(.create-practice__end-control) > .practice-schedule-picker__trigger',
    ) ?? [],
  )
}

// -- Teleported sheets (VBottomSheet.vue:18-20) live on document.body, NOT under
//    host (SC-07). Every body query below is scoped to the LIVE overlay, because
//    a CLOSED one is still parked here: VBottomSheet wraps it in a <Transition>
//    whose leave awaits a transitionend happy-dom never fires, so it sits on
//    document.body carrying `v-sheet-leave-active` (SC-13). A bare
//    `document.body.querySelector('.v-sheet__save')` would find that CORPSE first
//    in document order -- and this file opens two or three sheets inside a SINGLE
//    test (date, then time, then the series end-date), so the usual "purge in
//    afterEach" is necessary but NOT sufficient here.
function liveSheet(): Element | null {
  return document.body.querySelector('.v-sheet__overlay:not(.v-sheet-leave-active)')
}

function sheetSave(): HTMLButtonElement | null {
  return liveSheet()?.querySelector<HTMLButtonElement>('.v-sheet__save') ?? null
}

function dayCells(): HTMLButtonElement[] {
  return Array.from(liveSheet()?.querySelectorAll<HTMLButtonElement>('.dps__day') ?? [])
}

/** A day cell of the VIEWED month (adjacent-month cells are .dps__day--dim). */
function dayCell(n: number): HTMLButtonElement | undefined {
  return dayCells().find(
    (b) => !b.classList.contains('dps__day--dim') && b.textContent?.trim() === String(n),
  )
}

async function tapDayAndSave(day: number): Promise<void> {
  const cell = dayCell(day)
  if (!cell) throw new Error(`day ${day} is not in the open month`)
  if (cell.disabled) throw new Error(`day ${day} is disabled by :min`)
  cell.click()
  await flush()
  sheetSave()?.click()
  await flush()
}

/** Drive the REAL teleported DatePickerSheet behind the date trigger. */
async function pickDate(day: number): Promise<void> {
  pickerTriggers()[0]?.click()
  await flush()
  await tapDayAndSave(day)
}

/** Drive the REAL teleported DatePickerSheet behind `Finish -> pick a date`. */
async function pickEndDate(day: number): Promise<void> {
  host
    ?.querySelector<HTMLElement>('.create-practice__end-control .practice-schedule-picker__trigger')
    ?.click()
  await flush()
  await tapDayAndSave(day)
}

/**
 * Drive the REAL teleported TimePickerSheet -- and take its DEFAULT, 12:00.
 *
 * The wheels cannot be moved from a test, and this is a harness limit, not a
 * shortcut: VWheel only emits on a real `scroll` event, debounced 140ms
 * (VWheel.vue:78-89). Tapping an item calls el.scrollTo(), which happy-dom does
 * not follow with a scroll event, and the 140ms debounce needs a macrotask that
 * a nextTick loop never grants. So TimePickerSheet's own initFromModel default
 * of 12:00 (TimePickerSheet.vue:58-71) is the only value reachable through the
 * real sheet -- and it IS the real sheet: the tap, the save button, and the
 * `update:modelValue -> form.time` wiring are all genuinely exercised.
 */
async function pickDefaultTime(): Promise<void> {
  pickerTriggers()[1]?.click()
  await flush()
  sheetSave()?.click()
  await flush()
}

/** The smallest form validate() will pass: 25 July 2026, 12:00 Moscow. */
async function fillMinimalForm(): Promise<void> {
  typeInto(inputByPlaceholder('Название'), 'Утренняя практика')
  choose(selectByPlaceholder('Направление практики'), 'yoga')
  await flush()
  choose(selectByPlaceholder('Уровень сложности'), 'beginner')
  choose(selectByPlaceholder('Длительность'), '60')
  await flush()
  await pickDate(25)
  await pickDefaultTime()
}

function submitForm(): void {
  const btn = button('Создать практику')
  if (!btn) throw new Error('submit button not rendered')
  btn.click()
}

/** The body of the `index`-th POST the screen sent. */
function sentBodyAt(index: number): CreatePracticeRequest {
  const call = vi.mocked(practicesApi.createPractice).mock.calls[index]
  if (!call) throw new Error(`createPractice was not called ${index + 1} times`)
  return call[0]
}

/** The body the screen actually POSTed. */
function sentBody(): CreatePracticeRequest {
  return sentBodyAt(0)
}

beforeEach(() => {
  vi.setSystemTime(NOW)
  localStorage.clear()
  masterState.practices = []
  // Seeded with every direction/style this file's tests actually pick
  // (T21-6, PROMPT №546) -- the confirmed-methods filter is real from here
  // down, not bypassed by the fail-open (no-profile) path. The two tests
  // that specifically exercise "profile hasn't loaded" / "profile narrows
  // to fewer directions" override this per-test.
  masterState.profile = {
    methods: ['Йога', 'Йога — Хатха-йога', 'Дыхательные практики', 'Круги', 'Круги — Женский круг'],
  } as MasterProfileResponse
  masterState.profileLoaded = true
  masterState.profileFailed = false
  masterState.listFailed = { upcoming: false, past: false }
  masterState.listLoading = { upcoming: false, past: false }
  reloadProfile.mockReset()
  refetchList.mockReset()
  authState.user = { id: 'u1', timezone: 'Europe/Moscow' } as Partial<UserResponse>
  serveCatalog(CATALOG)
  reloadCatalog.mockReset()
  Object.assign(kindsState, { kinds: [], failed: false })
  reloadKinds.mockReset()
  // PROMPT №559: status:'draft' -- matches the REAL backend (create_practice
  // always creates as draft; only the follow-up publish PATCH makes it
  // 'scheduled'). Left at the shared factory's default 'scheduled' this
  // would silently defeat the new guard that skips a redundant re-publish
  // PATCH when createPractice already returns an ALREADY-scheduled practice
  // (the duplicate-submission path) -- every test below expects the normal
  // create-then-publish two-call sequence unless it overrides this.
  vi.mocked(practicesApi.createPractice)
    .mockReset()
    .mockResolvedValue(practice({ id: 'p_new', status: 'draft' }))
  vi.mocked(practicesApi.updatePractice)
    .mockReset()
    .mockResolvedValue(practice({ id: 'p_new', status: 'scheduled' }))
  // FE-202: the re-read after a failed publish PATCH. By default the PATCH
  // really did not apply -- the practice is still the created draft.
  vi.mocked(practicesApi.getPractice)
    .mockReset()
    .mockResolvedValue(practice({ id: 'p_new', status: 'draft' }))
  myPracticesChanged.mockReset().mockResolvedValue(undefined)
  vi.mocked(groupsApi.getGroups).mockReset().mockResolvedValue({ items: [] })
  vi.mocked(cgApi.getMySchools).mockReset().mockResolvedValue({ items: [] })
  // §1.6 delegation: no query context and empty lookups by default -- the
  // master section must not render, and the body must carry no master_id.
  for (const key of Object.keys(routeQuery)) delete routeQuery[key]
  vi.mocked(cgApi.getSchoolMembers)
    .mockReset()
    .mockResolvedValue({ items: [], total: 0, limit: 50, offset: 0 })
  vi.mocked(mastersApi.getPublicMaster)
    .mockReset()
    .mockRejectedValue(new Error('getPublicMaster not stubbed in this test'))
  // FE-420: no default price unless a test sets one.
  vi.mocked(mastersApi.getDefaultPracticePrice)
    .mockReset()
    .mockResolvedValue({ currency: 'eur', amount_cents: null })
  push.mockReset()
  back.mockReset()
  replace.mockReset()
  toastError.mockReset()
  toastSuccess.mockReset()
  toastInfo.mockReset()
  window.history.replaceState({}, '')
})

afterEach(() => {
  app?.unmount()
  host?.remove()
  app = null
  host = null

  // MANDATORY (SC-13). A CLOSED teleported overlay survives app.unmount():
  // VBottomSheet wraps it in a <Transition> (VBottomSheet.vue:19-20), and when
  // `open` flips to false Vue holds the leaving element pending a transitionend
  // that happy-dom never fires. It stays parked directly on document.body,
  // outliving the app that owns its handlers. The next test then finds the DEAD
  // sheet first in document order, clicks it, and nothing happens -- the
  // signature is that the FIRST sheet test in the file passes and every later one
  // fails while the screen is perfectly healthy. This screen parks three sheets
  // (date, end-date, time), all .v-sheet__overlay.
  document.body
    .querySelectorAll('.v-sheet__overlay, .v-modal__overlay')
    .forEach((el) => el.remove())

  localStorage.clear()
  window.history.replaceState({}, '')
  applyInstanceConfig(null)
  vi.unstubAllEnvs()
  vi.useRealTimers()
  vi.clearAllMocks()
})

// FE-476: the build with the difficulty hidden (the alt layout, Goodo).
const difficulty = vi.hoisted(() => ({ shown: true }))
vi.mock('@/utils/sessionDifficulty', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/sessionDifficulty')>()),
  isDifficultyShown: () => difficulty.shown,
}))
afterEach(() => {
  difficulty.shown = true
})

describe('CreatePracticeView', () => {
  describe('the form renders before anything has loaded', () => {
    it('offers the whole form immediately, even while the catalog is still on its way', async () => {
      // Unlike its sibling EditPracticeView there is no record to fetch, so this
      // screen has no loading/error/empty ladder at all: an in-flight (or
      // outright failing) template list must never gate the form, because the
      // master can compose a practice without ever having made one.
      Object.assign(catalogState, { catalog: null, loading: true })
      mount()
      await flush()

      expect(inputByPlaceholder('Название')).not.toBeNull()
      expect(button('Создать практику')).toBeDefined()
      expect(selectByPlaceholder('Загружаем…')?.disabled).toBe(true)
    })

    it('offers NOTHING (not the full catalog) while the master profile has not loaded yet (PROMPT №556, OWNER-2 fix)', async () => {
      // REVERSED by PROMPT №556: this used to assert a fail-OPEN fallback to
      // the full catalog while the profile was unloaded -- exactly the gap
      // that let a form present a direction/style the master was never
      // confirmed for. An unknown confirmed-set must never read as
      // "everything is allowed"; masterStatusGuard (router/guards.ts, meta.requires verified-master) already
      // loads the profile before this screen mounts in the real app, so
      // this is a defensive state, not the normal one.
      masterState.profile = null
      masterState.profileLoaded = false
      mount()
      await flush()

      const opts = Array.from(selectByPlaceholder('Направление практики')?.options ?? []).map((o) =>
        o.textContent?.trim(),
      )
      // Only the placeholder option itself remains -- no real direction.
      expect(opts).not.toContain('Йога')
      expect(opts).not.toContain('Медитация')
      expect(opts).toHaveLength(1)
    })

    it("narrows to the master's own confirmed methods once the profile has loaded (T21-6, PROMPT №546)", async () => {
      // The catalog lists every direction; MasterProfileResponse.methods,
      // resolved against it by parseMethods, narrows the picker. A master
      // confirmed for the yoga method
      // (i18n:display.direction.yoga) only must never
      // be offered meditation (i18n:display.direction.meditation)
      // from the create-practice picker (T21-6): that
      // would let them create a practice in a direction they were never
      // verified for.
      masterState.profile = { methods: ['Йога'] } as MasterProfileResponse
      mount()
      await flush()

      const opts = Array.from(selectByPlaceholder('Направление практики')?.options ?? []).map((o) =>
        o.textContent?.trim(),
      )
      expect(opts).toContain('Йога')
      expect(opts).not.toContain('Медитация')
    })

    it('«Вид практики» appears only for a direction that HAS styles', async () => {
      // catalogStylesForDirection returns [] for breathwork. A
      // permanently empty style select would read as a broken required field.
      mount()
      await flush()

      expect(selectByPlaceholder('Вид практики')).toBeUndefined()

      choose(selectByPlaceholder('Направление практики'), 'yoga')
      await flush()
      expect(
        Array.from(selectByPlaceholder('Вид практики')?.options ?? []).map((o) =>
          o.textContent?.trim(),
        ),
      ).toContain('Хатха-йога')

      choose(selectByPlaceholder('Направление практики'), 'breathwork')
      await flush()
      expect(selectByPlaceholder('Вид практики')).toBeUndefined()
    })

    it('changing direction drops a style that belonged to the OLD direction', async () => {
      // onDirectionChange (:562-564). Without the reset, switching yoga -> circles
      // would POST style='hatha' under direction='circles'.
      mount()
      await flush()
      choose(selectByPlaceholder('Направление практики'), 'yoga')
      await flush()
      choose(selectByPlaceholder('Вид практики'), 'hatha')
      await flush()
      expect(selectByPlaceholder('Вид практики')?.value).toBe('hatha')

      choose(selectByPlaceholder('Направление практики'), 'circles')
      await flush()

      expect(selectByPlaceholder('Вид практики')?.value).toBe('')
    })
  })

  describe('the master profile read (FE-256)', () => {
    it('a failed profile read is an error with «Повторить» in place of the direction picker, never a silent empty one; Retry asks the profile again', async () => {
      masterState.profile = null
      masterState.profileLoaded = false
      masterState.profileFailed = true
      mount()
      await flush()

      expect(selectByPlaceholder('Направление практики')).toBeUndefined()
      expect(text()).toContain('Ошибка загрузки')

      // The submit stays refused, and the reason is visible where the picker was.
      typeInto(inputByPlaceholder('Название'), 'Утренняя практика')
      submitForm()
      await flush()
      expect(vi.mocked(practicesApi.createPractice)).not.toHaveBeenCalled()
      expect(text()).toContain('Выберите направление')

      // The retry brings the profile: the picker is back with the master's methods.
      reloadProfile.mockImplementation(() => {
        masterState.profile = { methods: ['Йога'] } as MasterProfileResponse
        masterState.profileLoaded = true
        masterState.profileFailed = false
      })
      button('Повторить')?.click()
      await flush()

      expect(text()).not.toContain('Ошибка загрузки')
      expect(
        Array.from(selectByPlaceholder('Направление практики')?.options ?? []).map((o) =>
          o.textContent?.trim(),
        ),
      ).toEqual(['Направление практики', 'Йога'])
    })

    it("a foreign master's methods read fine but the caller's own profile failed: the picker is an error with «Повторить», not an empty one (FE-256)", async () => {
      routeQuery.masterId = 'm_pub'
      routeQuery.schoolId = 'g1'
      vi.mocked(mastersApi.getPublicMaster).mockResolvedValue({
        display_name: 'Пётр Романов',
        methods: ['Йога', 'Йога — Хатха-йога'],
      } as MasterPublicResponse)
      masterState.profile = null
      masterState.profileLoaded = false
      masterState.profileFailed = true
      mount()
      await flush()

      expect(text()).toContain('Пётр Романов')
      expect(selectByPlaceholder('Направление практики')).toBeUndefined()
      expect(text()).toContain('Ошибка загрузки')

      reloadProfile.mockImplementation(() => {
        masterState.profile = { methods: ['Дыхательные практики'] } as MasterProfileResponse
        masterState.profileLoaded = true
        masterState.profileFailed = false
      })
      button('Повторить')?.click()
      await flush()

      // The options are the TARGET master's, not the caller's.
      expect(text()).not.toContain('Ошибка загрузки')
      expect(
        Array.from(selectByPlaceholder('Направление практики')?.options ?? []).map((o) =>
          o.textContent?.trim(),
        ),
      ).toEqual(['Направление практики', 'Йога'])
    })

    it('a profile with NO confirmed methods is an empty picker, not an error', async () => {
      masterState.profile = { methods: [] } as unknown as MasterProfileResponse
      mount()
      await flush()

      expect(text()).not.toContain('Ошибка загрузки')
      expect(
        Array.from(selectByPlaceholder('Направление практики')?.options ?? []).map((o) =>
          o.textContent?.trim(),
        ),
      ).toEqual(['Направление практики'])
    })
  })

  describe('the direction catalog (FE-374)', () => {
    it('offers the catalog rows in their order, by the server label', async () => {
      masterState.profile = {
        methods: ['Йога', 'Авторская практика'],
      } as MasterProfileResponse
      serveCatalog(catalogOf(['custom-1', 'Авторская практика'], ['yoga', 'Йога']))
      mount()
      await flush()

      expect(offeredDirections()).toEqual(['Направление практики', 'Авторская практика', 'Йога'])
    })

    it('a failed catalog is an error with «Повторить», the submit says why, and Retry brings the picker', async () => {
      Object.assign(catalogState, { catalog: null, failed: true })
      mount()
      await flush()

      expect(selectByPlaceholder('Направление практики')).toBeUndefined()
      expect(text()).toContain('Ошибка загрузки')
      typeInto(inputByPlaceholder('Название'), 'Утренняя практика')
      submitForm()
      await flush()
      expect(practicesApi.createPractice).not.toHaveBeenCalled()
      expect(text()).toContain('Выберите направление')

      reloadCatalog.mockImplementation(() => serveCatalog(CATALOG))
      button('Повторить')?.click()
      await flush()

      expect(reloadCatalog).toHaveBeenCalledTimes(1)
      expect(reloadProfile).not.toHaveBeenCalled()
      expect(offeredDirections()).toContain('Йога')
    })

    it('an empty catalog says so and refuses the submit', async () => {
      serveCatalog(catalogOf())
      mount()
      await flush()

      expect(offeredDirections()).toEqual(['Направление практики'])
      expect(text()).toContain('В справочнике пока нет направлений.')
      submitForm()
      await flush()
      expect(practicesApi.createPractice).not.toHaveBeenCalled()
    })

    it('says so when none of the confirmed methods is an active direction', async () => {
      serveCatalog(catalogOf(['dance', 'Танец']))
      mount()
      await flush()

      expect(text()).toContain('Среди подтверждённых методов нет активных направлений.')
    })

    it('a direction switched off while the form is open leaves the form', async () => {
      mount()
      await flush()
      choose(selectByPlaceholder('Направление практики'), 'yoga')
      await flush()
      choose(selectByPlaceholder('Вид практики'), 'hatha')
      await flush()

      serveCatalog(catalogOf(['breathwork', 'Дыхательные практики']))
      await flush()

      expect(selectByPlaceholder('Направление практики')?.value).toBe('')
      expect(selectByPlaceholder('Вид практики')).toBeUndefined()
    })

    it.each([
      [
        "direction 'yoga' is not an active direction of the catalog (GET /api/v1/taxonomy lists them) [request_id: r1]",
        'Это направление больше недоступно. Выберите другое.',
      ],
      [
        "direction 'yoga' does not admit a style; got 'hatha' [request_id: r1]",
        'Этот вид больше недоступен для выбранного направления.',
      ],
    ])(
      "the backend's catalog refusal reads at its field, not as a toast: %s",
      async (detail, shown) => {
        vi.mocked(practicesApi.createPractice).mockRejectedValue(
          new ApiResponseError(400, detail, 'bad_request'),
        )
        mount()
        await flush()
        await fillMinimalForm()

        submitForm()
        await flush()

        expect(openErrors()).toContain(shown)
        expect(toastError).not.toHaveBeenCalled()
        expect(practicesApi.updatePractice).not.toHaveBeenCalled()
        expect(reloadCatalog).toHaveBeenCalledTimes(1)
      },
    )

    it('picking another style forgets the style refusal', async () => {
      masterState.profile = {
        methods: ['Йога — Хатха-йога', 'Йога — Кундалини-йога'],
      } as MasterProfileResponse
      vi.mocked(practicesApi.createPractice).mockRejectedValue(
        new ApiResponseError(
          400,
          "style for direction 'yoga' must be one of ['kundalini'], got 'hatha'",
          'bad_request',
        ),
      )
      mount()
      await flush()
      await fillMinimalForm()
      choose(selectByPlaceholder('Вид практики'), 'hatha')
      await flush()
      submitForm()
      await flush()
      expect(openErrors()).toContain('Этот вид больше недоступен для выбранного направления.')

      choose(selectByPlaceholder('Вид практики'), 'kundalini')
      await flush()

      expect(openErrors()).toEqual([])
    })

    it('picking another direction forgets the refusal', async () => {
      vi.mocked(practicesApi.createPractice).mockRejectedValue(
        new ApiResponseError(
          400,
          "direction 'yoga' is not an active direction of the catalog",
          'bad_request',
        ),
      )
      mount()
      await flush()
      await fillMinimalForm()
      submitForm()
      await flush()
      expect(openErrors()).toContain('Это направление больше недоступно. Выберите другое.')

      choose(selectByPlaceholder('Направление практики'), 'breathwork')
      await flush()

      expect(openErrors()).toEqual([])
    })
  })

  // FE-436: the bounds of the form are the instance's settings.
  describe('the bounds the instance sets', () => {
    it('offers durations within them and refuses more participants than the limit', async () => {
      applyAppSettings({
        ...APP_SETTINGS_START,
        practice_min_duration_minutes: 45,
        practice_max_duration_minutes: 75,
        practice_max_participants_limit: 20,
      })
      mount()
      await flush()
      await fillMinimalForm()

      const durations = Array.from(
        selectByPlaceholder('Длительность')?.options ?? [],
        (o) => o.value,
      ).filter(Boolean)
      expect(durations).toEqual(['45', '50', '60', '75'])

      typeInto(
        host?.querySelector<HTMLInputElement>('[data-testid="practice-places"]') ?? null,
        '21',
      )
      await flush()
      submitForm()
      await flush()

      expect(practicesApi.createPractice).not.toHaveBeenCalled()
      expect(openErrors()).toContain('Не больше 20 участников')
    })
  })

  describe('validation gates: what can NEVER reach the API', () => {
    it('an empty form names every missing field and POSTs nothing', async () => {
      mount()
      await flush()

      submitForm()
      await flush()

      expect(practicesApi.createPractice).not.toHaveBeenCalled()
      expect(practicesApi.updatePractice).not.toHaveBeenCalled()
      expect(text()).toContain('Введите название')
      expect(text()).toContain('Выберите направление')
      expect(text()).toContain('Выберите сложность')
      expect(text()).toContain('Выберите дату')
      expect(text()).toContain('Выберите время')
      expect(text()).toContain('Выберите длительность')
    })

    it('refuses a whitespace-only title', async () => {
      // `form.title.trim()` (:704). «   » is not a name a student can find.
      mount()
      await flush()
      await fillMinimalForm()
      typeInto(inputByPlaceholder('Название'), '   ')
      await flush()

      submitForm()
      await flush()

      expect(practicesApi.createPractice).not.toHaveBeenCalled()
      expect(text()).toContain('Введите название')
    })

    it('after a failed submit a fixed field loses its own error at once; the rest stay (FE-157)', async () => {
      // Owner TZ 2026-11-01 §6, now ONE watcher over the shared validation
      // (usePracticeForm) instead of nine per-field ones.
      mount()
      await flush()
      submitForm()
      await flush()
      expect(host?.querySelector('.v-input--error')).not.toBeNull()

      typeInto(inputByPlaceholder('Название'), 'Утренняя практика')
      await flush()

      expect(host?.querySelector('.v-input--error')).toBeNull()
      expect(host?.querySelector('.v-select--error')).not.toBeNull()
      expect(practicesApi.createPractice).not.toHaveBeenCalled()
    })

    it('typing never ADDS an error before the first submit (FE-157)', async () => {
      mount()
      await flush()
      typeInto(inputByPlaceholder('Максимум мест'), '0')
      await flush()

      expect(host?.querySelectorAll('.v-field-error--open').length).toBe(0)
    })

    it('refuses a zero seat count', async () => {
      // :740-746. A practice capped at 0 is one nobody can book.
      mount()
      await flush()
      await fillMinimalForm()
      typeInto(inputByPlaceholder('Максимум мест'), '0')
      await flush()

      submitForm()
      await flush()

      expect(practicesApi.createPractice).not.toHaveBeenCalled()
      expect(text()).toContain('Введите положительное число или оставьте пустым')
    })

    it('an EMPTY seat count is allowed -- empty means unlimited, not invalid', async () => {
      // The `if (form.max_participants_raw)` guard (:740) skips the check when
      // blank, and submit sends null (:840).
      mount()
      await flush()
      await fillMinimalForm()

      submitForm()
      await flush()

      expect(practicesApi.createPractice).toHaveBeenCalledTimes(1)
      expect(sentBody().max_participants).toBeNull()
    })

    it("refuses a wall-clock that has already passed in the MASTER's timezone", async () => {
      // :727-735. Frozen at 12:00Z = 15:00 Moscow, so 12:00 Moscow TODAY is three
      // hours gone. The backend rejects a past scheduled_at with a 422 the master
      // cannot read; this gate is the only thing that explains it to them.
      mount()
      await flush()
      typeInto(inputByPlaceholder('Название'), 'Опоздавшая')
      choose(selectByPlaceholder('Направление практики'), 'yoga')
      await flush()
      choose(selectByPlaceholder('Уровень сложности'), 'beginner')
      choose(selectByPlaceholder('Длительность'), '60')
      await flush()
      await pickDate(TODAY_DAY)
      await pickDefaultTime()

      submitForm()
      await flush()

      expect(practicesApi.createPractice).not.toHaveBeenCalled()
      expect(text()).toContain('Дата должна быть в будущем')
    })

    it('the date sheet disables yesterday and leaves today selectable (W-7)', async () => {
      // :min="todayDate" (:361) -> DatePickerSheet.vue:203 disables earlier days.
      // `ymd < min` is strict, so today itself must stay pickable -- a master
      // scheduling for this evening is the normal case.
      mount()
      await flush()

      pickerTriggers()[0]?.click()
      await flush()

      expect(dayCell(TODAY_DAY - 1)?.disabled).toBe(true)
      expect(dayCell(TODAY_DAY)?.disabled).toBe(false)
      expect(dayCell(TODAY_DAY + 1)?.disabled).toBe(false)
    })
  })

  describe('the POST body', () => {
    it('ships exactly what the master filled in -- every field, to the value', async () => {
      // :826-848. This is the whole contract in one assertion: anything wrong
      // here is live and bookable within the same tick, because :855 publishes it.
      mount()
      await flush()
      await fillMinimalForm()
      choose(selectByPlaceholder('Вид практики'), 'hatha')
      typeInto(inputByPlaceholder('Максимум мест'), '12')
      typeInto(textareaByPlaceholder('Расскажите подробнее о вашей практике'), 'Описание')
      typeInto(textareaByPlaceholder('Противопоказания'), 'Травмы спины')
      typeInto(textareaByPlaceholder('Что подготовить'), 'Коврик')
      // T-35: the CONNECTION section (a manual link of a call) is gone from this
      // form -- the column no longer exists, and the POST body below is
      // asserted with toEqual, so its absence is pinned exactly here.
      await flush()

      submitForm()
      await flush()

      expect(sentBody()).toEqual({
        practice_type: 'live',
        direction: 'yoga',
        difficulty: 'beginner',
        style: 'hatha',
        title: 'Утренняя практика',
        description: 'Описание',
        what_to_prepare: 'Коврик',
        contraindications: 'Травмы спины',
        // 12:00 Moscow on 25 July 2026 == 09:00Z. NOT the runner's zone.
        scheduled_at: '2026-07-25T09:00:00.000Z',
        duration_minutes: 60,
        timezone: 'Europe/Moscow',
        max_participants: 12,
        is_free: true,
        price_cents: 0,
        // BE-295: no currency -- the price is in the instance's currency.
        recurrence: null,
        // P5 (PROMPT №594): audience left untouched -> the default.
        // BE-74: school_id always ships too -- null for every
        // non-school kind (it was an empty array of school ids until a
        // practice came to belong to exactly one school).
        audience_kind: 'public',
        group_ids: [],
        school_id: null,
      })
    })

    it('a free practice ships price 0 and no currency', async () => {
      // MONEY. Free is the default, and a default price on offer must not leak
      // into a practice the master left free. BE-295: no currency in the body,
      // the price is in the instance's.
      vi.mocked(mastersApi.getDefaultPracticePrice).mockResolvedValue({
        currency: 'eur',
        amount_cents: 11_100,
      })
      mount()
      await flush()
      await fillMinimalForm()

      submitForm()
      await flush()

      expect(sentBody().is_free).toBe(true)
      expect(sentBody().price_cents).toBe(0)
      expect(sentBody()).not.toHaveProperty('currency')
    })

    it("interprets the typed wall-clock in the MASTER's zone, not the browser's", async () => {
      // :814-817. THE timezone round-trip. The master types 12:00; what is stored
      // is an instant, and every student later sees it rendered in their own zone.
      // A screen that read the browser's zone would schedule a Tokyo master's
      // practice at the wrong moment for everyone who books it -- and the master
      // would never see the error, because their own screen would render it back
      // in the same wrong zone.
      authState.user = { id: 'u1', timezone: 'Asia/Tokyo' } as Partial<UserResponse>
      mount()
      await flush()
      await fillMinimalForm()

      submitForm()
      await flush()

      // 12:00 Tokyo (UTC+9, no DST) on 25 July 2026 == 03:00Z.
      expect(sentBody().scheduled_at).toBe('2026-07-25T03:00:00.000Z')
      expect(sentBody().timezone).toBe('Asia/Tokyo')
    })

    it('falls back to Europe/Moscow when the master has no zone on file', async () => {
      // :517. `?? 'Europe/Moscow'` -- a practice with no timezone is not
      // creatable (the backend field is required), so the default is load-bearing.
      authState.user = { id: 'u1' } as Partial<UserResponse>
      mount()
      await flush()
      await fillMinimalForm()

      submitForm()
      await flush()

      expect(sentBody().timezone).toBe('Europe/Moscow')
      expect(sentBody().scheduled_at).toBe('2026-07-25T09:00:00.000Z')
    })

    it("sends duration as a NUMBER, not the select's string", async () => {
      // parseInt (:838). Shipping "50" to a backend expecting an int is a 422.
      // 50 is the Goodo consultation (FE-399): choose() throws if not offered.
      mount()
      await flush()
      await fillMinimalForm()
      choose(selectByPlaceholder('Длительность'), '50')
      await flush()

      submitForm()
      await flush()

      expect(sentBody().duration_minutes).toBe(50)
    })

    it('trims the title and nulls out every blank optional field', async () => {
      // `.trim() || null` (:831-842) -- an empty string is not "no
      // contraindications", and the backend distinguishes them.
      mount()
      await flush()
      await fillMinimalForm()
      typeInto(inputByPlaceholder('Название'), '  Вечерняя йога  ')
      await flush()

      submitForm()
      await flush()

      expect(sentBody().title).toBe('Вечерняя йога')
      expect(sentBody().style).toBeNull()
      expect(sentBody().description).toBeNull()
      expect(sentBody().what_to_prepare).toBeNull()
      expect(sentBody().contraindications).toBeNull()
    })
  })

  describe('a paid practice (FE-420)', () => {
    function option(label: string): HTMLButtonElement | undefined {
      return Array.from(
        host?.querySelectorAll<HTMLButtonElement>('button[role="radio"]') ?? [],
      ).find((b) => b.textContent?.trim() === label)
    }
    const priceField = (): HTMLInputElement | null =>
      host?.querySelector<HTMLInputElement>('[data-testid="practice-price"]') ?? null

    function serveDefault(amount_cents: number | null): void {
      vi.mocked(mastersApi.getDefaultPracticePrice).mockResolvedValue({
        currency: 'uah',
        amount_cents,
      })
    }

    async function choosePaid(): Promise<void> {
      option('Платно')?.click()
      await flush()
    }

    it('is free by default and shows no price field', async () => {
      mount()
      await flush()

      expect(option('Бесплатно')?.getAttribute('aria-checked')).toBe('true')
      expect(option('Платно')?.getAttribute('aria-checked')).toBe('false')
      expect(priceField()).toBeNull()
    })

    it("starts the price with the admin's default, in the instance's currency", async () => {
      vi.stubEnv('VITE_CURRENCY', 'uah')
      serveDefault(11_150)
      mount()
      await flush()

      await choosePaid()

      expect(priceField()?.value).toBe('111.50')
      expect(priceField()?.closest('.v-input')?.textContent).toContain('₴')
      expect(host?.textContent).not.toContain('€')
    })

    it('sends the typed price in minor units, a comma read as the decimal mark', async () => {
      serveDefault(11_100)
      mount()
      await flush()
      await fillMinimalForm()
      await choosePaid()
      typeInto(priceField(), '222,05')
      await flush()

      submitForm()
      await flush()

      expect(sentBody().is_free).toBe(false)
      expect(sentBody().price_cents).toBe(22_205)
    })

    it('fills an empty field when the default arrives after "paid" was chosen', async () => {
      let answer: (v: { currency: string; amount_cents: number }) => void = () => {}
      vi.mocked(mastersApi.getDefaultPracticePrice).mockReturnValue(
        new Promise((resolve) => {
          answer = resolve
        }),
      )
      mount()
      await flush()
      await choosePaid()
      expect(priceField()?.value).toBe('')

      answer({ currency: 'eur', amount_cents: 11_100 })
      await flush()

      expect(priceField()?.value).toBe('111')
    })

    it('never writes the default over what the master typed', async () => {
      let answer: (v: { currency: string; amount_cents: number }) => void = () => {}
      vi.mocked(mastersApi.getDefaultPracticePrice).mockReturnValue(
        new Promise((resolve) => {
          answer = resolve
        }),
      )
      mount()
      await flush()
      await choosePaid()
      typeInto(priceField(), '333')
      await flush()

      answer({ currency: 'eur', amount_cents: 11_100 })
      await flush()

      expect(priceField()?.value).toBe('333')
    })

    it('leaves a field the master cleared empty', async () => {
      serveDefault(11_100)
      mount()
      await flush()
      await choosePaid()

      typeInto(priceField(), '')
      await flush()

      expect(priceField()?.value).toBe('')
    })

    it.each([
      ['no default holds', null, ''],
      ['the admin switched the default off', 0, ''],
      ['the default is below 1.00', 99, ''],
      ['the default is exactly 1.00', 100, '1'],
    ])('when %s, the field starts with the right text', async (_why, amount, text) => {
      serveDefault(amount)
      mount()
      await flush()

      await choosePaid()

      expect(priceField()?.value).toBe(text)
    })

    it('a failed read of the default leaves the field empty and says nothing', async () => {
      vi.mocked(mastersApi.getDefaultPracticePrice).mockRejectedValue(new TypeError('boom'))
      mount()
      await flush()

      await choosePaid()

      expect(priceField()?.value).toBe('')
      expect(toastError).not.toHaveBeenCalled()
    })

    it.each([
      ['', 'Укажите цену не меньше 1,00\u00a0€'],
      ['0.99', 'Укажите цену не меньше 1,00\u00a0€'],
      ['abc', 'Введите цену числом, не больше двух знаков после запятой'],
      ['10.005', 'Введите цену числом, не больше двух знаков после запятой'],
      ['100000000', 'Слишком большая цена'],
    ])('the price %j is not sent', async (typed, message) => {
      mount()
      await flush()
      await fillMinimalForm()
      await choosePaid()
      typeInto(priceField(), typed)
      await flush()

      submitForm()
      await flush()

      expect(practicesApi.createPractice).not.toHaveBeenCalled()
      expect(openErrors()).toContain(message)
    })

    it('switched back to free, sends no price', async () => {
      serveDefault(11_100)
      mount()
      await flush()
      await fillMinimalForm()
      await choosePaid()
      option('Бесплатно')?.click()
      await flush()

      submitForm()
      await flush()

      expect(sentBody().is_free).toBe(true)
      expect(sentBody().price_cents).toBe(0)
    })

    it('without the option `payments` offers no "paid" and asks for no default', async () => {
      applyInstanceConfig({ options: { payments: 'false' } })
      mount()
      await flush()

      expect(option('Бесплатно')).toBeDefined()
      expect(option('Платно')).toBeUndefined()
      expect(mastersApi.getDefaultPracticePrice).not.toHaveBeenCalled()
    })

    it('without the option, a restored paid draft is free', async () => {
      applyInstanceConfig({ options: { payments: 'false' } })
      localStorage.setItem(
        DRAFT_KEY,
        JSON.stringify({ title: 'Черновик', is_free: false, price_raw: '111' }),
      )
      mount()
      await flush()

      button('Восстановить')?.click()
      await flush()

      expect(option('Бесплатно')?.getAttribute('aria-checked')).toBe('true')
      expect(priceField()).toBeNull()
    })

    it('a draft keeps the choice and the typed price', async () => {
      localStorage.setItem(DRAFT_KEY, JSON.stringify({ is_free: false, price_raw: '222' }))
      serveDefault(11_100)
      mount()
      await flush()

      button('Восстановить')?.click()
      await flush()

      expect(priceField()?.value).toBe('222')
    })

    it('a paid template brings its price, a free one makes the form free again', async () => {
      // MONEY: repeating a paid practice must not publish it free.
      masterState.practices = [
        practice({
          id: 'paid',
          title: 'Платная',
          is_free: false,
          price_cents: 44_400,
          created_at: '2026-06-02T00:00:00Z',
        }),
        practice({ id: 'free', title: 'Даровая', created_at: '2026-06-01T00:00:00Z' }),
      ]
      mount()
      await flush()
      const take = async (title: string): Promise<void> => {
        host?.querySelector<HTMLElement>('.use-template__head')?.click()
        await flush()
        Array.from(host?.querySelectorAll<HTMLElement>('.use-template__card-title') ?? [])
          .find((e) => e.textContent?.trim() === title)
          ?.click()
        await flush()
      }

      await take('Платная')
      expect(option('Платно')?.getAttribute('aria-checked')).toBe('true')
      expect(priceField()?.value).toBe('444')

      await take('Даровая')
      expect(option('Бесплатно')?.getAttribute('aria-checked')).toBe('true')
      // The free template left the price field alone.
      await choosePaid()
      expect(priceField()?.value).toBe('444')
    })

    it('without the option, a paid template is taken as free', async () => {
      applyInstanceConfig({ options: { payments: 'false' } })
      masterState.practices = [practice({ title: 'Платная', is_free: false, price_cents: 44_400 })]
      mount()
      await flush()

      host?.querySelector<HTMLElement>('.use-template__head')?.click()
      await flush()
      host?.querySelector<HTMLElement>('.use-template__card-title')?.click()
      await flush()
      await fillMinimalForm()
      submitForm()
      await flush()

      expect(sentBody().is_free).toBe(true)
      expect(sentBody().price_cents).toBe(0)
    })

    it('the default price reaches the draft only once "paid" is chosen', async () => {
      // The writes of THIS screen are told apart by a title no other test types:
      // a debounced save of an earlier screen may still land here.
      const title = 'Черновик с ценой по умолчанию'
      vi.useFakeTimers()
      vi.setSystemTime(NOW)
      const stored = vi.spyOn(localStorage, 'setItem')
      const ownDraft = (): unknown =>
        stored.mock.calls
          .map(([, value]) => JSON.parse(value) as { title?: string })
          .filter((draft) => draft.title === title)
          .at(-1)
      serveDefault(11_100)
      mount()
      await flush()

      typeInto(inputByPlaceholder('Название'), title)
      await vi.advanceTimersByTimeAsync(1000)
      expect(ownDraft()).toMatchObject({ is_free: true, price_raw: '' })

      await choosePaid()
      await vi.advanceTimersByTimeAsync(1000)
      expect(ownDraft()).toMatchObject({ is_free: false, price_raw: '111' })
      stored.mockRestore()
    })
  })

  describe('the personal format (FE-444)', () => {
    const students = [
      { id: 'u1', name: 'Анна Пример', practices_count: 2 },
      { id: 'u2', name: 'Борис Образец', practices_count: 0 },
    ]

    function serveStudents(items: typeof students): void {
      vi.mocked(mastersApi.getStudents)
        .mockReset()
        .mockResolvedValue({ items, total: items.length, limit: 100, offset: 0 } as never)
    }

    function personalBox(): HTMLButtonElement | null {
      return (
        host?.querySelector<HTMLButtonElement>(
          '[data-testid="personal-format"] button[role="checkbox"]',
        ) ?? null
      )
    }

    async function makePersonal(): Promise<void> {
      personalBox()?.click()
      await flush()
      await flush()
    }

    function studentRows(): string[] {
      return Array.from(host?.querySelectorAll('.pad__list button[role="radio"]') ?? []).map(
        (b) => b.textContent?.trim() ?? '',
      )
    }

    describe('by a one-time link (FE-445)', () => {
      async function chooseByLink(): Promise<void> {
        button('По личной ссылке')?.click()
        await flush()
      }

      it('posts without an addressee, even one picked before, and opens the practice to issue the link', async () => {
        serveStudents(students)
        mount()
        await flush()
        await fillMinimalForm()
        await makePersonal()
        button('Борис Образец')?.click()
        await flush()
        await chooseByLink()

        submitForm()
        await flush()

        expect(sentBody()).toMatchObject({ practice_type: 'one_on_one', addressee_user_id: null })
        expect(replace).toHaveBeenCalledWith({
          name: 'master-practice-detail',
          params: { id: 'p_new' },
          query: { link: 'new' },
        })
      })

      it('needs no student at all', async () => {
        serveStudents(students)
        mount()
        await flush()
        await fillMinimalForm()
        await makePersonal()
        await chooseByLink()

        submitForm()
        await flush()

        expect(sentBody()).toMatchObject({ practice_type: 'one_on_one', addressee_user_id: null })
      })

      it('leads to the list as before when a student is picked', async () => {
        serveStudents(students)
        mount()
        await flush()
        await fillMinimalForm()
        await makePersonal()
        button('Борис Образец')?.click()
        await flush()

        submitForm()
        await flush()

        expect(replace).toHaveBeenCalledWith({ name: 'master-practices' })
      })

      it('says what the link is for in place of the students', async () => {
        serveStudents(students)
        mount()
        await flush()
        await makePersonal()
        expect(text()).not.toContain('После создания вы получите ссылку')

        await chooseByLink()

        expect(text()).toContain('Для человека, которого ещё нет среди ваших учеников.')
        expect(studentRows()).toEqual([])
      })

      it('leads to the list when the personal format was switched off after choosing the link', async () => {
        serveStudents(students)
        mount()
        await flush()
        await fillMinimalForm()
        await makePersonal()
        await chooseByLink()
        await makePersonal()
        expect(personalBox()?.getAttribute('aria-checked')).toBe('false')

        submitForm()
        await flush()

        expect(replace).toHaveBeenCalledWith({ name: 'master-practices' })
      })

      it.each([
        ['without a student opens on the link', null, 'true'],
        ['with a student opens on the students', 'u1', 'false'],
      ])('a personal template %s', async (_name, addressee, checked) => {
        serveStudents(students)
        masterState.practices = [
          practice({
            id: 'tpl',
            title: 'Личный разбор',
            practice_type: 'one_on_one',
            addressee_user_id: addressee,
          }),
        ]
        mount()
        await flush()
        host?.querySelector<HTMLElement>('.use-template__head')?.click()
        await flush()
        host?.querySelector<HTMLElement>('.use-template__card-title')?.click()
        await flush()
        await flush()

        expect(button('По личной ссылке')?.getAttribute('aria-checked')).toBe(checked)
      })

      it('asks for a person again after switching back to the students', async () => {
        serveStudents(students)
        mount()
        await flush()
        await fillMinimalForm()
        await makePersonal()
        await chooseByLink()
        button('Из моих учеников')?.click()
        await flush()

        submitForm()
        await flush()

        expect(practicesApi.createPractice).not.toHaveBeenCalled()
      })
    })

    it('posts one_on_one with the picked student, one place and no audience', async () => {
      serveStudents(students)
      mount()
      await flush()
      await fillMinimalForm()
      typeInto(inputByPlaceholder('Максимум мест'), '12')
      await makePersonal()
      button('Борис Образец')?.click()
      await flush()

      submitForm()
      await flush()

      const body = sentBody()
      expect(body).toMatchObject({
        practice_type: 'one_on_one',
        addressee_user_id: 'u2',
        max_participants: 1,
        recurrence: null,
        group_ids: [],
        school_id: null,
      })
      expect(body).not.toHaveProperty('audience_kind')
    })

    it('takes the recurrence, the places and the audience off the form', async () => {
      serveStudents(students)
      mount()
      await flush()
      expect(inputByPlaceholder('Максимум мест')).not.toBeNull()
      expect(host?.querySelector('.pap')).not.toBeNull()

      await makePersonal()

      expect(inputByPlaceholder('Максимум мест')).toBeNull()
      expect(host?.querySelector('.pap')).toBeNull()
      expect(text()).not.toContain('Повторение')
    })

    it('does not post until somebody is picked', async () => {
      serveStudents(students)
      mount()
      await flush()
      await fillMinimalForm()
      await makePersonal()

      submitForm()
      await flush()

      expect(practicesApi.createPractice).not.toHaveBeenCalled()
      expect(text()).toContain('Выберите ученика')
    })

    it('search narrows the list by name and keeps the picked student on it', async () => {
      serveStudents(students)
      mount()
      await flush()
      await makePersonal()
      expect(studentRows()).toEqual(['Анна Пример', 'Борис Образец'])

      const search = inputByPlaceholder('Искать…')
      typeInto(search, 'борис')
      await flush()
      expect(studentRows()).toEqual(['Борис Образец'])

      button('Борис Образец')?.click()
      typeInto(search, 'анна')
      await flush()
      expect(studentRows()).toEqual(['Борис Образец', 'Анна Пример'])

      typeInto(search, 'нет такого')
      await flush()
      expect(text()).toContain('Никого не найдено')
    })

    it('a failed read of the students is an error with Retry, not an empty list', async () => {
      vi.mocked(mastersApi.getStudents).mockReset().mockRejectedValue(new Error('down'))
      mount()
      await flush()
      await makePersonal()

      expect(text()).not.toContain('У вас пока нет учеников')
      expect(text()).toContain('Повторить')

      serveStudents(students)
      button('Повторить')?.click()
      await flush()
      await flush()
      expect(studentRows()).toEqual(['Анна Пример', 'Борис Образец'])
    })

    it('a master with no students gets the hint and the invite link', async () => {
      serveStudents([])
      mount()
      await flush()
      await makePersonal()

      expect(text()).toContain('У вас пока нет учеников')
      expect(button('Пригласить по ссылке')).toBeDefined()
    })

    it.each([
      ['with other students the list is offered', students],
      ['with no students left the hint is shown', []],
    ])('a draft for a person no longer on the list drops the pick: %s', async (_, items) => {
      serveStudents(items)
      localStorage.setItem(
        DRAFT_KEY,
        JSON.stringify({ title: 'Разбор', is_personal: true, addressee_user_id: 'gone' }),
      )
      mount()
      await flush()

      button('Восстановить')?.click()
      await flush()
      await flush()

      if (items.length) expect(studentRows()).toEqual(['Анна Пример', 'Борис Образец'])
      else expect(text()).toContain('У вас пока нет учеников')
      submitForm()
      await flush()
      expect(text()).toContain('Выберите ученика')
      expect(practicesApi.createPractice).not.toHaveBeenCalled()
    })

    it('is not offered from a school entry', async () => {
      routeQuery.schoolId = 's1'
      mount()
      await flush()

      expect(personalBox()).toBeNull()
    })

    it('a personal template is not offered from a school entry', async () => {
      routeQuery.schoolId = 's1'
      masterState.practices = [
        practice({ id: 'a', title: 'Открытая' }),
        practice({ id: 'b', title: 'Личный разбор', practice_type: 'one_on_one' }),
      ]
      mount()
      await flush()

      host?.querySelector<HTMLElement>('.use-template__head')?.click()
      await flush()

      expect(text()).toContain('Открытая')
      expect(text()).not.toContain('Личный разбор')
    })

    it('a personal draft restored in a school entry is not personal', async () => {
      routeQuery.schoolId = 's1'
      localStorage.setItem(DRAFT_KEY, JSON.stringify({ title: 'Разбор', is_personal: true }))
      mount()
      await flush()

      button('Восстановить')?.click()
      await flush()

      expect(inputByPlaceholder('Название')?.value).toBe('Разбор')
      expect(inputByPlaceholder('Максимум мест')).not.toBeNull()
    })

    it('a personal template keeps the format and the student', async () => {
      serveStudents(students)
      masterState.practices = [
        practice({
          id: 'tpl',
          title: 'Личный разбор',
          practice_type: 'one_on_one',
          addressee_user_id: 'u1',
        }),
      ]
      mount()
      await flush()
      host?.querySelector<HTMLElement>('.use-template__head')?.click()
      await flush()
      host?.querySelector<HTMLElement>('.use-template__card-title')?.click()
      await flush()
      await flush()

      expect(personalBox()?.getAttribute('aria-checked')).toBe('true')
    })
  })

  describe('recurrence: one evening or a whole series', () => {
    function makeRecurring(): void {
      const box = Array.from(
        host?.querySelectorAll<HTMLButtonElement>('button[role="checkbox"]') ?? [],
      ).find((b) => !b.closest('[data-testid="personal-format"]'))
      if (!box) throw new Error('«Сделать регулярной» not rendered')
      box.click()
    }

    function radio(label: string): HTMLButtonElement | undefined {
      return Array.from(
        host?.querySelectorAll<HTMLButtonElement>('button[role="radio"]') ?? [],
      ).find((b) => b.textContent?.includes(label))
    }

    function day(label: string): HTMLButtonElement | undefined {
      return Array.from(host?.querySelectorAll<HTMLButtonElement>('.v-day-picker__day') ?? []).find(
        (b) => b.textContent?.trim() === label,
      )
    }

    it('a NON-recurring practice is a one-off: live, and no spec at all', async () => {
      // :829,847. practice_type is DERIVED from the toggle -- there is no
      // practice_type field on the form.
      mount()
      await flush()
      await fillMinimalForm()

      submitForm()
      await flush()

      expect(sentBody().practice_type).toBe('live')
      expect(sentBody().recurrence).toBeNull()
      expect(host?.querySelector('.v-day-picker')).toBeNull()
    })

    it('the toggle alone flips the practice to a series', async () => {
      mount()
      await flush()
      await fillMinimalForm()
      makeRecurring()
      await flush()
      day('ПН')?.click()
      await flush()

      submitForm()
      await flush()

      expect(sentBody().practice_type).toBe('series')
    })

    it('a weekly series maps weekday CODES to ISO ints, in Mon->Sun order', async () => {
      // WEEKDAY_ISO (:774-782). VDayPicker speaks 'mon'..'sun'; RecurrenceSpec.days
      // wants 1..7. A wrong mapping schedules the whole course on the wrong days,
      // and every occurrence is bookable the moment :855 publishes it. Clicked
      // Sunday-first on purpose: buildRecurrence must not preserve click order.
      mount()
      await flush()
      await fillMinimalForm()
      makeRecurring()
      await flush()
      day('ВС')?.click()
      await flush()
      day('ПН')?.click()
      await flush()

      submitForm()
      await flush()

      expect(sentBody().recurrence).toEqual({ period: 'weekly', end: 'never', days: [1, 7] })
    })

    it('«Каждый день» sends NO days -- and never asks for them', async () => {
      // :210 hides the picker for daily, :791-793 omits the key, and :749 skips
      // the check. All three have to agree or a daily series is either
      // unsubmittable or carries a meaningless day list.
      mount()
      await flush()
      await fillMinimalForm()
      makeRecurring()
      await flush()
      radio('Каждый день')?.click()
      await flush()

      expect(host?.querySelector('.v-day-picker')).toBeNull()

      submitForm()
      await flush()

      expect(sentBody().recurrence).toEqual({ period: 'daily', end: 'never' })
    })

    it('a weekly series with NO weekday chosen never reaches the API', async () => {
      // :749-752. An empty day list is a spec the series engine cannot expand.
      mount()
      await flush()
      await fillMinimalForm()
      makeRecurring()
      await flush()

      submitForm()
      await flush()

      expect(practicesApi.createPractice).not.toHaveBeenCalled()
      expect(text()).toContain('Выберите хотя бы один день недели')
    })

    it('«Раз в две недели» ships biweekly, not weekly', async () => {
      mount()
      await flush()
      await fillMinimalForm()
      makeRecurring()
      await flush()
      radio('Раз в две недели')?.click()
      await flush()
      day('СР')?.click()
      await flush()

      submitForm()
      await flush()

      expect(sentBody().recurrence).toEqual({ period: 'biweekly', end: 'never', days: [3] })
    })

    it('«Выбрать дату» without a date never reaches the API', async () => {
      // :755-758. until_date with a null date is a 422 with no field feedback.
      mount()
      await flush()
      await fillMinimalForm()
      makeRecurring()
      await flush()
      day('ПН')?.click()
      radio('Выбрать дату')?.click()
      await flush()

      submitForm()
      await flush()

      expect(practicesApi.createPractice).not.toHaveBeenCalled()
      expect(text()).toContain('Выберите дату окончания')
    })

    it('an end date picked through the real sheet reaches the spec', async () => {
      mount()
      await flush()
      await fillMinimalForm()
      makeRecurring()
      await flush()
      day('ПН')?.click()
      radio('Выбрать дату')?.click()
      await flush()
      await pickEndDate(31)

      submitForm()
      await flush()

      expect(sentBody().recurrence).toEqual({
        period: 'weekly',
        end: 'until_date',
        days: [1],
        until_date: '2026-07-31',
      })
    })

    it('the end-date sheet cannot be set BEFORE the start date', async () => {
      // :min="form.date || todayDate" (:369). An until_date earlier than the
      // start would describe a series with no occurrences.
      mount()
      await flush()
      await fillMinimalForm() // start = 25 July
      makeRecurring()
      await flush()
      day('ПН')?.click()
      radio('Выбрать дату')?.click()
      await flush()

      host
        ?.querySelector<HTMLElement>(
          '.create-practice__end-control .practice-schedule-picker__trigger',
        )
        ?.click()
      await flush()

      expect(dayCell(24)?.disabled).toBe(true)
      expect(dayCell(25)?.disabled).toBe(false)
    })

    it('«После числа повторений» without a count never reaches the API', async () => {
      // :761-768. The input starts empty (NP-11, :511) and HTML `min` does not
      // block submit, so a cleared count would POST '' -> 422 with no feedback.
      mount()
      await flush()
      await fillMinimalForm()
      makeRecurring()
      await flush()
      day('ПН')?.click()
      radio('После числа повторений')?.click()
      await flush()

      submitForm()
      await flush()

      expect(practicesApi.createPractice).not.toHaveBeenCalled()
      expect(text()).toContain('Укажите число повторений (не меньше 1)')
    })

    it('a count of 0 never reaches the API', async () => {
      mount()
      await flush()
      await fillMinimalForm()
      makeRecurring()
      await flush()
      day('ПН')?.click()
      radio('После числа повторений')?.click()
      await flush()
      typeInto(host?.querySelector<HTMLInputElement>('.create-practice__count-input') ?? null, '0')
      await flush()

      submitForm()
      await flush()

      expect(practicesApi.createPractice).not.toHaveBeenCalled()
      expect(text()).toContain('Укажите число повторений (не меньше 1)')
    })

    it('a typed count ships as a NUMBER on the spec', async () => {
      // v-model.number (:247). A string count is a 422.
      mount()
      await flush()
      await fillMinimalForm()
      makeRecurring()
      await flush()
      day('ПН')?.click()
      radio('После числа повторений')?.click()
      await flush()
      typeInto(host?.querySelector<HTMLInputElement>('.create-practice__count-input') ?? null, '4')
      await flush()

      submitForm()
      await flush()

      expect(sentBody().recurrence).toEqual({
        period: 'weekly',
        end: 'after_count',
        days: [1],
        count: 4,
      })
    })
  })

  describe('publishing: create then make it bookable', () => {
    it('publishes the CREATED id with status=scheduled and nothing else', async () => {
      // :855. The practice the backend just returned as a 'draft' is patched
      // live in the same breath -- this PATCH is what students can book against.
      // Patching the wrong id would publish someone else's draft; smuggling form
      // fields into the same PATCH would ship an edit nobody asked for.
      vi.mocked(practicesApi.createPractice).mockResolvedValue(
        practice({ id: 'p_created', status: 'draft' }),
      )
      mount()
      await flush()
      await fillMinimalForm()

      submitForm()
      await flush()

      expect(practicesApi.updatePractice).toHaveBeenCalledTimes(1)
      expect(practicesApi.updatePractice).toHaveBeenCalledWith('p_created', {
        status: 'scheduled',
      })
    })

    it("PROMPT №559 / A4 V6 (PROMPT №572): a dedup-returned ALREADY-scheduled practice skips the publish PATCH AND is honestly presented as the master's existing practice, not a new one", async () => {
      // The backend's own duplicate-submission check (create_practice)
      // returns the master's EARLIER submission unchanged, status='scheduled'
      // already, when this looks like a retry within its short window --
      // and, since A4 V6, marks the response deduplicated=true. Before V6
      // this branch was reached via the status==='scheduled' heuristic
      // alone and showed the created toast (i18n:masterScreens.createPractice.toast.created)
      // like a real success -- the
      // exact defect V6 closes. A second PATCH .../status=scheduled would
      // ALSO 400 ("Cannot transition from scheduled to scheduled") for no
      // reason, so that part of the original fix still holds.
      vi.mocked(practicesApi.createPractice).mockResolvedValue(
        practice({ id: 'p_existing', status: 'scheduled', deduplicated: true }),
      )
      mount()
      await flush()
      await fillMinimalForm()

      submitForm()
      await flush()

      expect(practicesApi.updatePractice).not.toHaveBeenCalled()
      expect(toastInfo).toHaveBeenCalledWith(
        'Вы уже создавали эту практику — открываем существующую',
      )
      expect(toastSuccess).not.toHaveBeenCalled()
      expect(replace).toHaveBeenCalledWith({
        name: 'master-practice-detail',
        params: { id: 'p_existing' },
      })
    })

    it('A4 V6: a GENUINELY new practice (deduplicated=false/absent) still gets the normal success flow', async () => {
      // The discriminator: without deduplicated=true, status='scheduled' on
      // its own must NOT be read as "existing" -- a series root that
      // legitimately publishes straight to scheduled must still say
      // created (i18n:masterScreens.createPractice.toast.created)
      // and land on the list, not the detail screen.
      vi.mocked(practicesApi.createPractice).mockResolvedValue(
        practice({ id: 'p_new', status: 'scheduled', deduplicated: false }),
      )
      mount()
      await flush()
      await fillMinimalForm()

      submitForm()
      await flush()

      expect(practicesApi.updatePractice).not.toHaveBeenCalled()
      expect(toastSuccess).toHaveBeenCalledWith('Практика создана!')
      expect(toastInfo).not.toHaveBeenCalledWith(
        'Вы уже создавали эту практику — открываем существующую',
      )
      expect(replace).toHaveBeenCalledWith({ name: 'master-practices' })
    })

    it('on success: reports it, invalidates the list cache and REPLACES the route', async () => {
      // replace(), not push() (:869) -- Back must return to the origin, not
      // back onto a filled form that would create a duplicate on a second submit.
      mount()
      await flush()
      await fillMinimalForm()

      submitForm()
      await flush()

      expect(toastSuccess).toHaveBeenCalledWith('Практика создана!')
      expect(replace).toHaveBeenCalledWith({ name: 'master-practices' })
      expect(push).not.toHaveBeenCalled()
      expect(myPracticesChanged).toHaveBeenCalled()
    })

    it('a list refresh that never answers does NOT hold the master on the form (G1)', async () => {
      // The refresh is fire-and-forget (it never rejects: queries/master.ts):
      // the practice is already created AND published, so the screen leaves
      // without waiting for the lists.
      myPracticesChanged.mockReturnValue(new Promise(() => {}))
      mount()
      await flush()
      await fillMinimalForm()

      submitForm()
      await flush()

      expect(toastSuccess).toHaveBeenCalledWith('Практика создана!')
      expect(toastError).not.toHaveBeenCalled()
      expect(replace).toHaveBeenCalledWith({ name: 'master-practices' })
    })

    it('a FAILED create falls back to the generic message (unmapped code) and never claims success', async () => {
      // B8 (PROMPT №747): 'past_date' is not a real backend code -- unmapped,
      // lands on the call site's own fallback.
      vi.mocked(practicesApi.createPractice).mockRejectedValue(
        new ApiResponseError(422, 'Дата практики в прошлом', 'past_date'),
      )
      mount()
      await flush()
      await fillMinimalForm()

      submitForm()
      await flush()

      expect(toastError).toHaveBeenCalledWith('Не удалось создать практику')
      expect(toastSuccess).not.toHaveBeenCalled()
      expect(practicesApi.updatePractice).not.toHaveBeenCalled()
      expect(replace).not.toHaveBeenCalled()
    })

    it('falls back to a generic message on a non-API error', async () => {
      vi.mocked(practicesApi.createPractice).mockRejectedValue(new TypeError('boom'))
      mount()
      await flush()
      await fillMinimalForm()

      submitForm()
      await flush()

      expect(toastError).toHaveBeenCalledWith('Не удалось создать практику')
      expect(replace).not.toHaveBeenCalled()
    })

    it('a create that succeeds but FAILS to publish keeps the master on the form and retries the publish alone (FE-202)', async () => {
      // The POST succeeded, so a draft exists server-side: the failure is the
      // publish, not the create, and a second submit would POST a duplicate.
      // B8 (PROMPT №747): 'bad_state' is not a real backend code -- unmapped.
      vi.mocked(practicesApi.updatePractice).mockRejectedValueOnce(
        new ApiResponseError(409, 'Нельзя опубликовать', 'bad_state'),
      )
      mount()
      await flush()
      await fillMinimalForm()
      expect(inputByPlaceholder('Название')?.closest('[inert]')).toBeNull()

      submitForm()
      await flush()

      expect(practicesApi.createPractice).toHaveBeenCalledTimes(1)
      expect(toastError).toHaveBeenCalledWith('Не удалось опубликовать практику')
      expect(toastSuccess).not.toHaveBeenCalled()
      expect(replace).not.toHaveBeenCalled()
      // The publish-failed banner replaces the submit button: no second POST.
      expect(text()).toContain('Черновик сохранён, но не опубликован')
      expect(button('Создать практику')).toBeUndefined()
      // The retry publishes the draft as created, so the fields are locked:
      // an edit made now would never reach it.
      expect(inputByPlaceholder('Название')?.closest('[inert]')).not.toBeNull()

      button('Опубликовать')?.click()
      await flush()

      expect(practicesApi.createPractice).toHaveBeenCalledTimes(1)
      expect(practicesApi.updatePractice).toHaveBeenCalledTimes(2)
      expect(practicesApi.updatePractice).toHaveBeenLastCalledWith('p_new', {
        status: 'scheduled',
      })
      expect(toastSuccess).toHaveBeenCalledWith('Практика создана!')
      expect(replace).toHaveBeenCalledWith({ name: 'master-practices' })
    })

    it('a retry whose PATCH fails because an earlier one DID publish leaves for the list, no error (FE-202)', async () => {
      // The first PATCH applied on the server but its response was lost; the
      // retry then gets 400 for scheduled to scheduled. The re-read shows the
      // practice is live, so the screen must not loop on the publish error.
      vi.mocked(practicesApi.updatePractice)
        .mockRejectedValueOnce(new TypeError('timeout'))
        .mockRejectedValueOnce(
          new ApiResponseError(400, 'Cannot transition from scheduled to scheduled'),
        )
      mount()
      await flush()
      await fillMinimalForm()

      submitForm()
      await flush()
      expect(toastError).toHaveBeenCalledTimes(1)

      vi.mocked(practicesApi.getPractice).mockResolvedValue(
        practice({ id: 'p_new', status: 'scheduled' }),
      )
      button('Опубликовать')?.click()
      await flush()

      expect(practicesApi.getPractice).toHaveBeenLastCalledWith('p_new')
      expect(toastError).toHaveBeenCalledTimes(1)
      expect(toastSuccess).toHaveBeenCalledWith('Практика создана!')
      expect(replace).toHaveBeenCalledWith({ name: 'master-practices' })
      expect(practicesApi.createPractice).toHaveBeenCalledTimes(1)
    })

    it('after a failed publish, «Открыть черновик» opens the created draft without a second POST (FE-202)', async () => {
      vi.mocked(practicesApi.updatePractice).mockRejectedValue(new TypeError('boom'))
      mount()
      await flush()
      await fillMinimalForm()

      submitForm()
      await flush()
      button('Открыть черновик')?.click()
      await flush()

      expect(practicesApi.createPractice).toHaveBeenCalledTimes(1)
      expect(replace).toHaveBeenCalledWith({
        name: 'master-practice-detail',
        params: { id: 'p_new' },
      })
    })

    it('after a failed publish the local draft is gone: the next visit opens an empty form (FE-202)', async () => {
      // The content already lives in the server-side draft; a restored local
      // copy would offer the same create -- a second POST -- again.
      vi.mocked(practicesApi.updatePractice).mockRejectedValue(new TypeError('boom'))
      mount()
      await flush()
      await fillMinimalForm()
      // Stand in for the debounced autosave, which never fires inside a test
      // (see NOT COVERED #2) -- without seeding, the assertions below would
      // pass against a key that was never written, proving nothing.
      localStorage.setItem(DRAFT_KEY, JSON.stringify({ title: 'Утренняя практика' }))

      submitForm()
      await flush()

      expect(localStorage.getItem(DRAFT_KEY)).toBeNull()

      app?.unmount()
      host?.remove()
      mount()
      await flush()

      expect(text()).not.toContain('Продолжить черновик?')
      expect(inputByPlaceholder('Название')?.value).toBe('')
      expect(button('Создать практику')).toBeDefined()
    })

    it('does NOT create twice when the button is hit twice in flight (FP-04)', async () => {
      // :806. The guard sits BEFORE validate() on purpose: parallel clicks would
      // both pass validate() before a post-validate guard could fire, and the
      // result is two live, bookable practices for one intent.
      let resolve!: (v: PracticeResponse) => void
      vi.mocked(practicesApi.createPractice).mockReturnValue(
        new Promise((r) => {
          resolve = r
        }),
      )
      mount()
      await flush()
      await fillMinimalForm()

      submitForm()
      await nextTick()
      submitForm()
      await nextTick()

      expect(practicesApi.createPractice).toHaveBeenCalledTimes(1)

      resolve(practice({ id: 'p_new' }))
      await flush()
    })
  })

  describe('«Использовать шаблон»', () => {
    it("offers the master's own practices, newest-created first", async () => {
      // :546-548 sorts by created_at DESC because the backend list order is not
      // guaranteed (operator Q2=A).
      masterState.practices = [
        practice({ id: 'a', title: 'Старая', created_at: '2026-01-01T00:00:00Z' }),
        practice({ id: 'b', title: 'Новая', created_at: '2026-06-01T00:00:00Z' }),
      ]
      mount()
      await flush()

      host?.querySelector<HTMLElement>('.use-template__head')?.click()
      await flush()

      const titles = Array.from(host?.querySelectorAll('.use-template__card-title') ?? []).map(
        (e) => e.textContent?.trim(),
      )
      expect(titles).toEqual(['Новая', 'Старая'])
    })

    it('T23-3 (PROMPT №565): a published series offers ONE entry, not one per generated occurrence', async () => {
      // The owner's exact report: the same title three times for three
      // separate July dates --
      // one root (parent_practice_id=null) + two generated children sharing
      // that root's id as their own parent_practice_id. Grouped by
      // parent_practice_id ?? id (.vue), the root wins over its children.
      masterState.practices = [
        practice({
          id: 'root_1',
          title: 'Свист',
          created_at: '2026-07-01T00:00:00Z',
          scheduled_at: '2026-07-23T10:00:00Z',
        }),
        practice({
          id: 'child_1',
          title: 'Свист',
          parent_practice_id: 'root_1',
          created_at: '2026-07-01T00:00:00Z',
          scheduled_at: '2026-07-24T10:00:00Z',
        }),
        practice({
          id: 'child_2',
          title: 'Свист',
          parent_practice_id: 'root_1',
          created_at: '2026-07-01T00:00:00Z',
          scheduled_at: '2026-07-25T10:00:00Z',
        }),
        // An unrelated, genuinely separate practice must still show its own
        // entry -- the dedup groups by series, not by title/master.
        practice({ id: 'other', title: 'Другая практика', created_at: '2026-06-01T00:00:00Z' }),
      ]
      mount()
      await flush()

      host?.querySelector<HTMLElement>('.use-template__head')?.click()
      await flush()

      const titles = Array.from(host?.querySelectorAll('.use-template__card-title') ?? []).map(
        (e) => e.textContent?.trim(),
      )
      expect(titles).toEqual(['Свист', 'Другая практика'])
    })

    it('T23-3: with the root not (yet) loaded, ONE child still represents the whole series (graceful fallback, not a crash or a second entry)', async () => {
      masterState.practices = [
        practice({
          id: 'child_1',
          title: 'Свист',
          parent_practice_id: 'root_1',
          created_at: '2026-07-01T00:00:00Z',
        }),
        practice({
          id: 'child_2',
          title: 'Свист',
          parent_practice_id: 'root_1',
          created_at: '2026-07-01T00:00:00Z',
        }),
      ]
      mount()
      await flush()

      host?.querySelector<HTMLElement>('.use-template__head')?.click()
      await flush()

      const titles = Array.from(host?.querySelectorAll('.use-template__card-title') ?? []).map(
        (e) => e.textContent?.trim(),
      )
      expect(titles).toEqual(['Свист'])
    })

    it('a master with no practices gets a hint, not an empty box', async () => {
      mount()
      await flush()

      host?.querySelector<HTMLElement>('.use-template__head')?.click()
      await flush()

      expect(text()).toContain('Данных пока нет')
      expect(text()).not.toContain('Ошибка загрузки')
    })

    it.each(['upcoming', 'past'] as const)(
      'a failed «%s» read is an error with «Повторить» in the open block, not «no practices»; Retry asks only that list (FE-256)',
      async (bucket) => {
        masterState.listFailed[bucket] = true
        mount()
        await flush()

        host?.querySelector<HTMLElement>('.use-template__head')?.click()
        await flush()

        expect(text()).toContain('Ошибка загрузки')
        expect(text()).not.toContain('Данных пока нет')

        // Only the failed list is asked again, and the retry brings the templates.
        refetchList.mockImplementation((asked: 'upcoming' | 'past') => {
          masterState.listFailed[asked] = false
          masterState.practices = [practice({ id: 'p9', title: 'Дыхание на рассвете' })]
        })
        button('Повторить')?.click()
        await flush()

        expect(refetchList).toHaveBeenCalledTimes(1)
        expect(refetchList).toHaveBeenCalledWith(bucket)
        expect(text()).not.toContain('Ошибка загрузки')
        expect(text()).toContain('Дыхание на рассвете')
      },
    )

    it('while a practices read is in flight the block shows a loader, not the empty hint (FE-256)', async () => {
      masterState.listLoading.upcoming = true
      mount()
      await flush()

      host?.querySelector<HTMLElement>('.use-template__head')?.click()
      await flush()

      expect(host?.querySelector('.use-template__loading')).not.toBeNull()
      expect(text()).not.toContain('Данных пока нет')
      expect(text()).not.toContain('Ошибка загрузки')
    })

    it('picking a template prefills the form but NEVER the date or time', async () => {
      // :572-590. A template must not schedule a practice in the past (Q1=A):
      // date/time stay empty and required, so the master must choose them afresh.
      masterState.practices = [
        practice({
          id: 'a',
          title: 'Шаблон',
          direction: 'yoga',
          style: 'hatha',
          difficulty: 'medium',
          duration_minutes: 90,
          max_participants: 8,
          description: 'Из шаблона',
          what_to_prepare: 'Плед',
          contraindications: 'Нет',
        }),
      ]
      mount()
      await flush()
      host?.querySelector<HTMLElement>('.use-template__head')?.click()
      await flush()

      host?.querySelector<HTMLElement>('.use-template__card')?.click()
      await flush()

      expect(inputByPlaceholder('Название')?.value).toBe('Шаблон')
      expect(selectByPlaceholder('Направление практики')?.value).toBe('yoga')
      expect(selectByPlaceholder('Вид практики')?.value).toBe('hatha')
      expect(selectByPlaceholder('Уровень сложности')?.value).toBe('medium')
      expect(selectByPlaceholder('Длительность')?.value).toBe('90')
      expect(inputByPlaceholder('Максимум мест')?.value).toBe('8')
      expect(textareaByPlaceholder('Расскажите подробнее о вашей практике')?.value).toBe(
        'Из шаблона',
      )
      expect(textareaByPlaceholder('Противопоказания')?.value).toBe('Нет')
      expect(textareaByPlaceholder('Что подготовить')?.value).toBe('Плед')

      // The triggers still show their placeholders (:133, :155).
      expect(pickerTriggers()[0]?.textContent?.trim()).toBe('Дата')
      expect(pickerTriggers()[1]?.textContent?.trim()).toBe('Время')
    })

    it('without the field a create from a template sends the default, not its difficulty (FE-476)', async () => {
      difficulty.shown = false
      masterState.practices = [
        practice({ id: 'a', direction: 'yoga', style: 'hatha', difficulty: 'high' }),
      ]
      mount()
      await flush()
      host?.querySelector<HTMLElement>('.use-template__head')?.click()
      await flush()
      host?.querySelector<HTMLElement>('.use-template__card')?.click()
      await flush()

      expect(selectByPlaceholder('Уровень сложности')).toBeFalsy()
      await pickDate(25)
      await pickDefaultTime()
      submitForm()
      await flush()

      expect(sentBody().difficulty).toBe('beginner')
    })

    it('an UNCAPPED template prefills an empty seats field, not «null» or 0', async () => {
      // `p.max_participants != null ? String(...) : ''` (:582). Rendering null as
      // "0" would cap an open practice the moment the master submits.
      masterState.practices = [practice({ id: 'a', max_participants: null })]
      mount()
      await flush()
      host?.querySelector<HTMLElement>('.use-template__head')?.click()
      await flush()

      host?.querySelector<HTMLElement>('.use-template__card')?.click()
      await flush()

      expect(inputByPlaceholder('Максимум мест')?.value).toBe('')
    })

    it('the block collapses itself after a pick', async () => {
      masterState.practices = [practice({ id: 'a' })]
      mount()
      await flush()
      host?.querySelector<HTMLElement>('.use-template__head')?.click()
      await flush()

      host?.querySelector<HTMLElement>('.use-template__card')?.click()
      await flush()

      expect(host?.querySelector('.use-template__card')).toBeNull()
      expect(host?.querySelector('.use-template__head')?.getAttribute('aria-expanded')).toBe(
        'false',
      )
    })
  })

  describe('the draft banner (B2)', () => {
    function seedDraft(value: unknown, key = DRAFT_KEY): void {
      localStorage.setItem(key, JSON.stringify(value))
    }

    it('a stored draft is offered, NOT silently auto-filled', async () => {
      // :678-693 + the template comment at :39-40. Auto-filling would put words
      // in a master's mouth: the practice they submit must be the one they meant.
      seedDraft({ title: 'Черновик', direction: 'yoga', difficulty: 'medium' })
      mount()
      await flush()

      expect(text()).toContain('Продолжить черновик?')
      expect(inputByPlaceholder('Название')?.value).toBe('')
      expect(selectByPlaceholder('Направление практики')?.value).toBe('')
    })

    it('«Восстановить» fills the form from the stored draft', async () => {
      seedDraft({ title: 'Черновик', direction: 'yoga', difficulty: 'medium' })
      mount()
      await flush()

      button('Восстановить')?.click()
      await flush()

      expect(inputByPlaceholder('Название')?.value).toBe('Черновик')
      expect(selectByPlaceholder('Направление практики')?.value).toBe('yoga')
      expect(selectByPlaceholder('Уровень сложности')?.value).toBe('medium')
      expect(text()).not.toContain('Продолжить черновик?')
    })

    it('without the field a restored draft is created with the default difficulty (FE-476)', async () => {
      difficulty.shown = false
      seedDraft({ title: 'Черновик', direction: 'yoga', difficulty: 'medium' })
      mount()
      await flush()
      button('Восстановить')?.click()
      await flush()

      expect(selectByPlaceholder('Уровень сложности')).toBeFalsy()
      choose(selectByPlaceholder('Длительность'), '60')
      await flush()
      await pickDate(25)
      await pickDefaultTime()
      submitForm()
      await flush()

      expect(sentBody().difficulty).toBe('beginner')
    })

    it('«Начать заново» drops the draft from storage and leaves the form empty', async () => {
      seedDraft({ title: 'Черновик' })
      mount()
      await flush()

      button('Начать заново')?.click()
      await flush()

      expect(localStorage.getItem(DRAFT_KEY)).toBeNull()
      expect(text()).not.toContain('Продолжить черновик?')
      expect(inputByPlaceholder('Название')?.value).toBe('')
    })

    it('a draft of nothing but defaults does not nag -- and is swept up', async () => {
      // isMeaningfulDraft (:603-621). A bare open of the form must not greet the
      // master with the resume-draft banner
      // (i18n:masterScreens.createPractice.draft.resumeConfirm) next visit.
      seedDraft({ title: '   ', direction: '', is_recurring: false })
      mount()
      await flush()

      expect(text()).not.toContain('Продолжить черновик?')
      expect(localStorage.getItem(DRAFT_KEY)).toBeNull()
    })

    it('a malformed draft is dropped, not thrown', async () => {
      // :689-692. A JSON.parse throw during onMounted would take the whole form
      // down over a corrupted string the master cannot see or clear.
      localStorage.setItem(DRAFT_KEY, '{not json')
      mount()
      await flush()

      expect(text()).not.toContain('Продолжить черновик?')
      expect(localStorage.getItem(DRAFT_KEY)).toBeNull()
      expect(button('Создать практику')).toBeDefined()
    })

    it("one master's draft is never offered to another", async () => {
      // DRAFT_KEY is scoped per user id (:597). A shared key would leak one
      // master's unfinished practice into another master's form.
      seedDraft({ title: 'Чужой черновик' }, 'velo:create-practice-draft:u2')
      mount()
      await flush()

      expect(text()).not.toContain('Продолжить черновик?')
    })

    it('a fulfilled draft is dropped on a successful create', async () => {
      // :859-860. Left behind, it would greet the master with the resume-draft
      // banner (i18n:masterScreens.createPractice.draft.resumeConfirm)
      // on the very next create -- offering to restore the practice
      // they just published.
      seedDraft({ title: 'Черновик' })
      mount()
      await flush()
      button('Начать заново')?.click()
      await flush()
      await fillMinimalForm()
      // Prove the key is back (the autosave watch is debounced 500ms and does not
      // fire here), so its absence below is the submit's doing and not a vacuum.
      localStorage.setItem(DRAFT_KEY, JSON.stringify({ title: 'Утренняя практика' }))

      submitForm()
      await flush()

      expect(toastSuccess).toHaveBeenCalledWith('Практика создана!')
      expect(localStorage.getItem(DRAFT_KEY)).toBeNull()
    })
  })

  describe('navigation', () => {
    it('back POPS to the real origin when there is history', async () => {
      // :428-431. Create opens from BOTH the dashboard CTA and the practices
      // screen's "+";
      // pushing a fixed route would send half the masters somewhere they did not
      // come from (operator 2026-06-23). NB: onBack reads window.history.state at
      // CLICK time, not during setup, so seeding it after mount
      // is correct here.
      mount()
      await flush()
      window.history.replaceState({ back: '/master/dashboard' }, '')

      host?.querySelector<HTMLElement>('.v-back')?.click()
      await flush()

      expect(back).toHaveBeenCalledTimes(1)
      expect(push).not.toHaveBeenCalled()
    })

    it('back on a COLD deep-link pushes the list instead of dead-ending', async () => {
      mount()
      await flush()

      host?.querySelector<HTMLElement>('.v-back')?.click()
      await flush()

      expect(push).toHaveBeenCalledWith({ name: 'master-practices' })
      expect(back).not.toHaveBeenCalled()
    })
  })

  describe('«Для кого практика» (P5, PROMPT №594)', () => {
    it('T24-24 (PROMPT №639): «Все мои ученики» sends audience_kind=students', async () => {
      mount()
      await flush()
      await fillMinimalForm()

      button('Все мои ученики')?.click()
      await flush()
      submitForm()
      await flush()

      expect(sentBody().audience_kind).toBe('students')
      expect(sentBody().group_ids).toEqual([])
    })

    it('a getGroups failure is an error with «Повторить» in the groups area, not «no groups»; Retry brings the groups (FE-256)', async () => {
      vi.mocked(groupsApi.getGroups).mockRejectedValueOnce(new TypeError('boom'))
      mount()
      await flush()

      // The view still mounts and the audience selector is usable; the
      // failure is surfaced rather than read as "you have no groups".
      expect(toastError).toHaveBeenCalledWith('Не удалось загрузить группы')
      button('Конкретные группы')?.click()
      await flush()
      expect(text()).toContain('Ошибка загрузки')
      expect(text()).not.toContain('Пока нет ни одной группы')

      // The retry is slow: a loader stands in the groups area, never «no groups».
      let answer: (page: Awaited<ReturnType<typeof groupsApi.getGroups>>) => void = () => {}
      vi.mocked(groupsApi.getGroups).mockReturnValueOnce(new Promise((r) => (answer = r)))
      button('Повторить')?.click()
      await flush()

      expect(host?.querySelector('.pap__loading')).not.toBeNull()
      expect(text()).not.toContain('Ошибка загрузки')
      expect(text()).not.toContain('Пока нет ни одной группы')

      answer({
        items: [{ id: 'g1', kind: 'custom', name: 'VIP', members_count: 3, description: null }],
      })
      await flush()

      expect(host?.querySelector('.pap__loading')).toBeNull()
      expect(text()).toContain('VIP')
    })

    it('an EMPTY groups answer is «no groups», not an error (FE-256)', async () => {
      mount()
      await flush()

      button('Конкретные группы')?.click()
      await flush()

      expect(text()).toContain('Пока нет ни одной группы')
      expect(text()).not.toContain('Ошибка загрузки')
    })

    it('the group multi-select renders ONLY for «Конкретные группы»', async () => {
      vi.mocked(groupsApi.getGroups).mockResolvedValue({
        items: [
          { id: 'g1', kind: 'custom', name: 'VIP', members_count: 3, description: null },
          { id: 'g2', kind: 'custom', name: 'Утро', members_count: 1, description: null },
        ],
      })
      mount()
      await flush()

      expect(text()).not.toContain('VIP')

      button('Конкретные группы')?.click()
      await flush()
      expect(text()).toContain('VIP')
      expect(text()).toContain('Утро')

      button('Публичная')?.click()
      await flush()
      expect(text()).not.toContain('VIP')
    })

    it('picking a group chip sends its id in group_ids', async () => {
      vi.mocked(groupsApi.getGroups).mockResolvedValue({
        items: [{ id: 'g1', kind: 'custom', name: 'VIP', members_count: 3, description: null }],
      })
      mount()
      await flush()
      await fillMinimalForm()

      button('Конкретные группы')?.click()
      await flush()
      const chip = Array.from(host?.querySelectorAll<HTMLElement>('.v-chip') ?? []).find((c) =>
        c.textContent?.includes('VIP'),
      )
      chip?.click()
      await flush()
      submitForm()
      await flush()

      expect(sentBody().audience_kind).toBe('groups')
      expect(sentBody().group_ids).toEqual(['g1'])
    })

    it('«Конкретные группы» with nothing picked blocks submit with a field error', async () => {
      vi.mocked(groupsApi.getGroups).mockResolvedValue({
        items: [{ id: 'g1', kind: 'custom', name: 'VIP', members_count: 3, description: null }],
      })
      mount()
      await flush()
      await fillMinimalForm()

      button('Конкретные группы')?.click()
      await flush()
      submitForm()
      await flush()

      expect(practicesApi.createPractice).not.toHaveBeenCalled()
      expect(text()).toContain('Выберите хотя бы одну группу')
    })
  })

  // ==========================================================================
  // NOT COVERED, deliberately -- the limits of this file's seams, stated rather
  // than faked.
  //
  // 1. ANY TIME OTHER THAN 12:00. VWheel emits only from a real `scroll` event
  //    behind a 140ms debounce (VWheel.vue:78-89); happy-dom fires no scroll for
  //    el.scrollTo() and the debounce needs a macrotask no nextTick loop grants.
  //    So the TimePickerSheet's own 12:00 default is the only value reachable
  //    through the real sheet. Poking form.time instead would mock the FORM half
  //    of Pattern C, which is the one thing Step 3 forbids. The sheet->form->POST
  //    wiring IS exercised at 12:00; only the wheel's own scroll-to-value
  //    behaviour is out of reach, and that belongs to a VWheel unit test, not to
  //    this screen.
  //
  // 2. THE DEBOUNCED AUTOSAVE WATCH (:631-658). scheduleSave() writes localStorage
  //    on a 500ms setTimeout. vi.setSystemTime pins Date without installing fake
  //    timers, so the timer never fires inside a test, and installing fake timers
  //    file-wide would change what every other test here is measuring. The draft
  //    tests above therefore seed localStorage directly -- the same storage
  //    boundary the screen reads -- and cover the whole READ side (offer, restore,
  //    discard, per-user scoping, malformed, cleared-on-success). The WRITE side's
  //    500ms debounce is unproven here.
  // ==========================================================================
})

// -- Schools audience (i18n:practice.audience.schools; FE-24 / GT P5) ----------

describe('CreatePracticeView -- «Школы» audience (FE-24 / GT P5)', () => {
  const school = (id: string, name: string, relation: 'curator' | 'master' | 'student') => ({
    id,
    name,
    description: null,
    curator: { user_id: 'u1', display_name: 'Мария Иванова', avatar_url: null },
    masters_count: 2,
    students_count: 3,
    relation,
  })

  it('no eligible schools: the fourth option stays out of the radio entirely', async () => {
    mount()
    await flush()

    expect(button('Школы')).toBeUndefined()
    expect(text()).not.toContain('Ошибка загрузки')
  })

  it('a failed schools read is an error with «Повторить» under the audience radio, not a radio that just lacks the option; Retry brings the option (FE-256)', async () => {
    vi.mocked(cgApi.getMySchools).mockRejectedValueOnce(new Error('offline'))
    mount()
    await flush()

    expect(button('Школы')).toBeUndefined()
    expect(text()).toContain('Ошибка загрузки')

    // The retry is slow: a loader stands under the radio, neither the error nor the option.
    let answer: (page: Awaited<ReturnType<typeof cgApi.getMySchools>>) => void = () => {}
    vi.mocked(cgApi.getMySchools).mockReturnValueOnce(new Promise((r) => (answer = r)))
    button('Повторить')?.click()
    await flush()

    expect(host?.querySelector('.pap__loading')).not.toBeNull()
    expect(text()).not.toContain('Ошибка загрузки')
    expect(button('Школы')).toBeUndefined()

    answer({ items: [school('g1', 'Школа Лотоса', 'curator')] })
    await flush()

    expect(host?.querySelector('.pap__loading')).toBeNull()
    expect(text()).not.toContain('Ошибка загрузки')
    expect(button('Школы')).toBeDefined()
  })

  it('with eligible schools: option appears, student-relation schools are filtered out, and the picked chip ships school_id', async () => {
    vi.mocked(cgApi.getMySchools).mockResolvedValue({
      items: [
        school('sc1', 'Тихая школа', 'curator'),
        school('sc2', 'Утренняя школа', 'master'),
        school('sc3', 'Ученическая', 'student'),
      ],
    })
    mount()
    await flush()
    await fillMinimalForm()

    button('Школы')?.click()
    await flush()

    // Only curator|master relations are targetable -- the student one is out.
    const chips = Array.from(host?.querySelectorAll<HTMLElement>('.v-chip') ?? [])
    expect(chips.map((c) => c.textContent?.trim())).toEqual(['Тихая школа', 'Утренняя школа'])

    // BE-74: two taps on two schools leave ONE school -- the second
    // replaces the first (it used to ship both, ['sc1', 'sc2'] was a valid
    // body while a practice could target several schools).
    chips[0]?.click()
    await flush()
    chips[1]?.click()
    await flush()
    submitForm()
    await flush()

    expect(sentBody().audience_kind).toBe('schools')
    expect(sentBody().school_id).toBe('sc2')
    // The unused target ships empty.
    expect(sentBody().group_ids).toEqual([])
  })

  it('a school picked and then abandoned for «Публичная» does not ship (school_id is null)', async () => {
    vi.mocked(cgApi.getMySchools).mockResolvedValue({
      items: [school('sc1', 'Тихая школа', 'curator')],
    })
    mount()
    await flush()
    await fillMinimalForm()

    button('Школы')?.click()
    await flush()
    host?.querySelector<HTMLElement>('.v-chip')?.click()
    await flush()
    button('Публичная')?.click()
    await flush()
    submitForm()
    await flush()

    expect(vi.mocked(practicesApi.createPractice)).toHaveBeenCalledTimes(1)
    expect(sentBody().audience_kind).toBe('public')
    expect(sentBody().school_id).toBeNull()
  })

  it('«Школы» with nothing picked blocks submit with the field error', async () => {
    vi.mocked(cgApi.getMySchools).mockResolvedValue({
      items: [school('sc1', 'Тихая школа', 'curator')],
    })
    mount()
    await flush()
    await fillMinimalForm()

    button('Школы')?.click()
    await flush()
    submitForm()
    await flush()

    expect(vi.mocked(practicesApi.createPractice)).not.toHaveBeenCalled()
    expect(text()).toContain('Выберите школу')
  })
})

// =============================================================================
// §1.6 delegation: whose practice is being created (FE-92, BE-102)
// =============================================================================
// masterId + schoolId (the master's public page CTA) and schoolId (the school
// page CTA) surface the master context. The STUB tests that stood here
// ("warns and blocks submit") pinned the interim -- right until BE-102 let
// POST /practices take master_id; their property no longer exists. Now: a
// foreign target sends master_id AND the school (with either school
// audience), the result is the master's draft, and the curator goes back to
// the school. Without the school another master is never offered.
describe('§1.6 delegation: the master context (FE-92)', () => {
  function created(overrides = {}) {
    return practice({ id: 'p_for_master', status: 'draft', ...overrides })
  }

  it('masterId + schoolId: the master is fixed; submit sends master_id AND the school, no second request', async () => {
    routeQuery.masterId = 'm_pub'
    routeQuery.schoolId = 'g1'
    // The target master confirms yoga (i18n:display.direction.yoga) —
    // fillMinimalForm picks exactly that;
    // the master-vs-caller divergence is exercised by the picker tests below.
    vi.mocked(mastersApi.getPublicMaster).mockResolvedValue({
      display_name: 'Анна Ли',
      methods: ['Йога', 'Йога — Хатха-йога'],
    } as MasterPublicResponse)
    vi.mocked(practicesApi.createPractice).mockResolvedValue(created())
    mount()
    await flush()
    expect(text()).toContain('Анна Ли')

    await fillMinimalForm()
    submitForm()
    await flush()

    const body = sentBodyAt(0)
    expect(body.master_id).toBe('m_pub')
    expect(body.school_id).toBe('g1')
    expect(body.audience_kind).toBe('public')
    // BE-102 publish: the backend published it in the create request (this
    // pinned "the draft stays a draft", right under the 1 October ruling);
    // the front sends no second request either way.
    expect(practicesApi.updatePractice).not.toHaveBeenCalled()
    expect(toastSuccess).toHaveBeenCalledWith('Практика опубликована — мастер получит уведомление')
    expect(replace).toHaveBeenCalledWith({ name: 'master-school', params: { id: 'g1' } })
  })

  it("masterId WITHOUT the school: no «Мастер» section, the practice is the caller's own", async () => {
    routeQuery.masterId = 'm_pub'
    vi.mocked(practicesApi.createPractice).mockResolvedValue(created({ status: 'draft' }))
    mount()
    await flush()
    expect(text()).not.toContain('Анна Ли')
    expect(mastersApi.getPublicMaster).not.toHaveBeenCalled()

    await fillMinimalForm()
    submitForm()
    await flush()
    const body = sentBodyAt(0)
    expect(body.master_id).toBeUndefined()
    expect(body.school_id).toBeNull()
  })

  it('a dedup for the master: «Такая практика уже есть у мастера», back to the school', async () => {
    routeQuery.masterId = 'm_pub'
    routeQuery.schoolId = 'g1'
    // fillMinimalForm needs the master's confirmed set to offer yoga
    // (i18n:display.direction.yoga).
    vi.mocked(mastersApi.getPublicMaster).mockResolvedValue({
      display_name: 'Анна Ли',
      methods: ['Йога', 'Йога — Хатха-йога'],
    } as MasterPublicResponse)
    vi.mocked(practicesApi.createPractice).mockResolvedValue({
      ...created(),
      deduplicated: true,
    } as never)
    mount()
    await flush()
    await fillMinimalForm()
    submitForm()
    await flush()
    expect(toastInfo).toHaveBeenCalledWith('Такая практика уже есть у мастера')
    expect(replace).toHaveBeenCalledWith({ name: 'master-school', params: { id: 'g1' } })
  })

  it.each([
    [400, 'master_not_in_school', 'Этот мастер не состоит в школе или не верифицирован'],
    [403, 'curator_only', 'Создавать практику за мастера может только куратор школы'],
    [400, 'master_id_requires_school', 'Выберите школу, в которой создаётся практика'],
    // FE-92 follow-up: the unusable school has its own code now.
    [400, 'school_not_usable', 'Школа недоступна: она отключена или вы в ней больше не состоите'],
  ] as const)('refusal %i %s -> its toast; the form keeps its input', async (status, code, msg) => {
    routeQuery.masterId = 'm_pub'
    routeQuery.schoolId = 'g1'
    // fillMinimalForm needs the master's confirmed set to offer yoga
    // (i18n:display.direction.yoga).
    vi.mocked(mastersApi.getPublicMaster).mockResolvedValue({
      display_name: 'Анна Ли',
      methods: ['Йога', 'Йога — Хатха-йога'],
    } as MasterPublicResponse)
    vi.mocked(practicesApi.createPractice)
      .mockRejectedValueOnce(new ApiResponseError(status, 'refused', code))
      .mockResolvedValueOnce(created())
    mount()
    await flush()
    await fillMinimalForm()
    submitForm()
    await flush()

    expect(toastError).toHaveBeenCalledWith(msg)
    expect(replace).not.toHaveBeenCalled()
    // The input survived: a second submit sends the same form again.
    const first = sentBodyAt(0)
    submitForm()
    await flush()
    const second = sentBodyAt(1)
    expect(second).toEqual(first)
  })

  it('schoolId query: lists visible school masters, «Я» stays creatable', async () => {
    routeQuery.schoolId = 'g1'
    vi.mocked(cgApi.getSchoolMembers).mockResolvedValue({
      items: [
        {
          user_id: 'u1',
          name: 'Сама куратор',
          kind: 'master',
          avatar_url: null,
          joined_at: '2026-09-01T00:00:00Z',
          is_visible: true,
        },
        {
          user_id: 'm2',
          name: 'Пётр Романов',
          kind: 'master',
          avatar_url: null,
          joined_at: '2026-09-01T00:00:00Z',
          is_visible: true,
        },
        {
          user_id: 'm3',
          name: 'Заморожен',
          kind: 'master',
          avatar_url: null,
          joined_at: '2026-09-01T00:00:00Z',
          is_visible: false,
        },
      ],
      total: 3,
      limit: 50,
      offset: 0,
    })
    mount()
    await flush()
    expect(text()).toContain('Пётр Романов')
    // An invisible (suspended) master is not offered.
    expect(text()).not.toContain('Заморожен')
    // Default self pick (i18n:masterScreens.createPractice.audience.me):
    // submit enabled -- the historical flow.
    expect(button('Создать практику')?.disabled).toBe(false)

    await fillMinimalForm()
    submitForm()
    await flush()
    expect(vi.mocked(practicesApi.createPractice)).toHaveBeenCalled()
    // No master_id in the body, ever: the field does not exist on the wire
    // until the backend task lands.
    expect('master_id' in sentBody()).toBe(false)
  })

  it("schoolId query: «Я» alone already sees only the school's two audience kinds (owner 2026-10-05)", async () => {
    routeQuery.schoolId = 'g1'
    mount()
    await flush()

    // The restriction rides the SCHOOL ENTRY, not the master pick: with the
    // default self pick the audience radio still renders (the public option,
    // i18n:practice.audience.public, is on) but
    // neither personal kind is offered.
    const radios = (): HTMLButtonElement[] =>
      Array.from(host?.querySelectorAll<HTMLButtonElement>('button[role="radio"]') ?? [])
    const labels = radios().map((b) => b.textContent ?? '')
    expect(labels.some((l) => l.includes('Публичная'))).toBe(true)
    expect(labels.some((l) => l.includes('Все мои ученики'))).toBe(false)
    expect(labels.some((l) => l.includes('Конкретные группы'))).toBe(false)
  })

  // Step 3 of the school rename, the three twin axes of the entry's query:
  // both keys -> schoolId decides; an empty schoolId is no school entry; the
  // FORMER ?groupId alone (an old link, a history entry) is no school entry
  // either -- owner: no legacy, so it opens the plain personal create.
  it.each([
    [{ schoolId: 'g1', groupId: 'gX' }, true],
    [{ schoolId: '' }, false],
    [{ groupId: 'g1' }, false],
  ] as const)('entry query %o -> school entry: %s', async (query, schoolEntry) => {
    Object.assign(routeQuery, query)
    mount()
    await flush()

    const labels = Array.from(
      host?.querySelectorAll<HTMLButtonElement>('button[role="radio"]') ?? [],
    ).map((b) => b.textContent ?? '')
    expect(labels.some((l) => l.includes('Публичная'))).toBe(true)
    expect(labels.some((l) => l.includes('Все мои ученики'))).toBe(!schoolEntry)
  })

  it("schoolId query: picking a school master limits the audience to the school's two and sends the school with «public» too", async () => {
    routeQuery.schoolId = 'g1'
    vi.mocked(cgApi.getSchoolMembers).mockResolvedValue({
      items: [
        {
          user_id: 'm2',
          name: 'Пётр Романов',
          kind: 'master',
          avatar_url: null,
          joined_at: '2026-09-01T00:00:00Z',
          is_visible: true,
        },
      ],
      total: 1,
      limit: 50,
      offset: 0,
    })
    // The picked master confirms yoga (i18n:display.direction.yoga) —
    // fillMinimalForm picks exactly that.
    vi.mocked(mastersApi.getPublicMaster).mockResolvedValue({
      display_name: 'Пётр Романов',
      methods: ['Йога', 'Йога — Хатха-йога'],
    } as MasterPublicResponse)
    vi.mocked(practicesApi.createPractice).mockResolvedValue(created())
    mount()
    await flush()

    // VRadioGroup options are role="radio" BUTTONS, not labels.
    const radios = (): HTMLButtonElement[] =>
      Array.from(host?.querySelectorAll<HTMLButtonElement>('button[role="radio"]') ?? [])
    const option = radios().find((b) => b.textContent?.includes('Пётр Романов'))
    if (!option) throw new Error('school master option not rendered')
    option.click()
    await flush()

    // Only the public (i18n:practice.audience.public) and school
    // (i18n:practice.audience.schools) kinds remain on offer.
    const audienceLabels = radios().map((b) => b.textContent ?? '')
    expect(audienceLabels.some((l) => l.includes('Все мои ученики'))).toBe(false)

    await fillMinimalForm()
    submitForm()
    await flush()
    const body = sentBodyAt(0)
    expect(body.master_id).toBe('m2')
    expect(body.school_id).toBe('g1')
    expect(['public', 'schools']).toContain(body.audience_kind)
  })

  // FE-92 follow-up: the use-template block
  // (i18n:masterScreens.createPractice.useTemplate) offers the CALLER's
  // practices -- hidden while another master is targeted, shown for the self
  // pick (i18n:masterScreens.createPractice.audience.me).
  function templateSection(): boolean {
    return text().includes('Использовать шаблон')
  }

  it('templates: hidden for a fixed foreign master (masterId + schoolId)', async () => {
    routeQuery.masterId = 'm_pub'
    routeQuery.schoolId = 'g1'
    mount()
    await flush()
    expect(templateSection()).toBe(false)
  })

  it('templates: shown for «Я», hidden once a school master is picked', async () => {
    routeQuery.schoolId = 'g1'
    vi.mocked(cgApi.getSchoolMembers).mockResolvedValue({
      items: [
        {
          user_id: 'm2',
          name: 'Пётр Романов',
          kind: 'master',
          avatar_url: null,
          joined_at: '2026-09-01T00:00:00Z',
          is_visible: true,
        },
      ],
      total: 1,
      limit: 50,
      offset: 0,
    })
    mount()
    await flush()
    expect(templateSection()).toBe(true)
    Array.from(host?.querySelectorAll<HTMLButtonElement>('button[role="radio"]') ?? [])
      .find((b) => b.textContent?.includes('Пётр Романов'))
      ?.click()
    await flush()
    expect(templateSection()).toBe(false)
  })

  // -- The pickers offer the TARGET master's confirmed methods (BE-102): the
  //    backend validates direction/style against the practice's master, so a
  //    picker fed with the caller's own methods produced the submit-time
  //    direction_not_confirmed / style_not_confirmed this suite now
  //    prevents at the source. --

  function directionOptions(): string[] {
    return Array.from(selectByPlaceholder('Направление практики')?.options ?? []).map(
      (o) => o.textContent?.trim() ?? '',
    )
  }

  it("masterId + schoolId: the pickers offer the MASTER's methods — a direction only he holds is creatable", async () => {
    routeQuery.masterId = 'm_pub'
    routeQuery.schoolId = 'g1'
    // The caller (beforeEach) is confirmed for yoga (i18n:display.direction.yoga)
    // but NOT meditation (i18n:display.direction.meditation); the
    // target master is the reverse. Exactly the asymmetry that used to 400
    // on submit.
    vi.mocked(mastersApi.getPublicMaster).mockResolvedValue({
      display_name: 'Анна Ли',
      methods: ['Медитация'],
    } as MasterPublicResponse)
    vi.mocked(practicesApi.createPractice).mockResolvedValue(created())
    mount()
    await flush()

    const opts = directionOptions()
    expect(opts).toContain('Медитация')
    expect(opts).not.toContain('Йога')

    typeInto(inputByPlaceholder('Название'), 'Утренняя практика')
    choose(selectByPlaceholder('Направление практики'), 'meditation')
    await flush()
    choose(selectByPlaceholder('Уровень сложности'), 'beginner')
    choose(selectByPlaceholder('Длительность'), '60')
    await flush()
    await pickDate(25)
    await pickDefaultTime()
    submitForm()
    await flush()

    const body = sentBodyAt(0)
    expect(body.direction).toBe('meditation')
    expect(body.master_id).toBe('m_pub')
  })

  it("schoolId query: picking a school master swaps the direction filter to HIS methods; «Я» restores the caller's", async () => {
    routeQuery.schoolId = 'g1'
    vi.mocked(cgApi.getSchoolMembers).mockResolvedValue({
      items: [
        {
          user_id: 'm2',
          name: 'Пётр Романов',
          kind: 'master',
          avatar_url: null,
          joined_at: '2026-09-01T00:00:00Z',
          is_visible: true,
        },
      ],
      total: 1,
      limit: 50,
      offset: 0,
    })
    // Per-id: the caller confirms yoga, the school master meditation.
    vi.mocked(mastersApi.getPublicMaster).mockImplementation(async (id: string) =>
      id === 'm2'
        ? ({ methods: ['Медитация'] } as MasterPublicResponse)
        : ({ methods: ['Йога'] } as MasterPublicResponse),
    )
    mount()
    await flush()

    // Self pick by default: the caller's own set, no master lookup yet.
    let opts = directionOptions()
    expect(opts).toContain('Йога')
    expect(opts).not.toContain('Медитация')
    expect(mastersApi.getPublicMaster).not.toHaveBeenCalled()

    Array.from(host?.querySelectorAll<HTMLButtonElement>('button[role="radio"]') ?? [])
      .find((b) => b.textContent?.includes('Пётр Романов'))
      ?.click()
    await flush()
    expect(mastersApi.getPublicMaster).toHaveBeenCalledWith('m2')
    opts = directionOptions()
    expect(opts).toContain('Медитация')
    expect(opts).not.toContain('Йога')

    Array.from(host?.querySelectorAll<HTMLButtonElement>('button[role="radio"]') ?? [])
      .find((b) => b.textContent?.includes('Я'))
      ?.click()
    await flush()
    opts = directionOptions()
    expect(opts).toContain('Йога')
    expect(opts).not.toContain('Медитация')
  })

  it('schoolId query: a direction the newly picked master does not confirm is cleared from the form', async () => {
    routeQuery.schoolId = 'g1'
    vi.mocked(cgApi.getSchoolMembers).mockResolvedValue({
      items: [
        {
          user_id: 'm2',
          name: 'Пётр Романов',
          kind: 'master',
          avatar_url: null,
          joined_at: '2026-09-01T00:00:00Z',
          is_visible: true,
        },
      ],
      total: 1,
      limit: 50,
      offset: 0,
    })
    vi.mocked(mastersApi.getPublicMaster).mockResolvedValue({
      methods: ['Медитация'],
    } as MasterPublicResponse)
    mount()
    await flush()

    // Picked while on the self pick (the caller confirms yoga).
    choose(selectByPlaceholder('Направление практики'), 'yoga')
    await flush()

    Array.from(host?.querySelectorAll<HTMLButtonElement>('button[role="radio"]') ?? [])
      .find((b) => b.textContent?.includes('Пётр Романов'))
      ?.click()
    await flush()

    // The stale pick is gone: the select is back on its placeholder -- the
    // value the backend would have refused on submit cannot ride along.
    expect(selectByPlaceholder('Направление практики')?.value).toBe('')
  })

  it("masterId + schoolId: the master's methods failing to load says why in place of the picker, and Retry brings them (FE-256)", async () => {
    routeQuery.masterId = 'm_pub'
    routeQuery.schoolId = 'g1'
    vi.mocked(mastersApi.getPublicMaster).mockRejectedValueOnce(new Error('offline'))
    mount()
    await flush()

    // Fail-CLOSED and loud: no direction picker at all, an error with Retry instead.
    expect(selectByPlaceholder('Направление практики')).toBeUndefined()
    expect(text()).toContain('Ошибка загрузки')
    expect(toastError).toHaveBeenCalledWith('Не удалось загрузить методы мастера')

    // And no direction can ride along to the API: the title is filled, so
    // the choose-direction error (i18n:masterScreens.createPractice.validation.chooseDirection)
    // is what blocks the submit -- and it is visible where the picker was.
    typeInto(inputByPlaceholder('Название'), 'Утренняя практика')
    submitForm()
    await flush()
    expect(vi.mocked(practicesApi.createPractice)).not.toHaveBeenCalled()
    expect(text()).toContain('Выберите направление')

    vi.mocked(mastersApi.getPublicMaster).mockResolvedValue({
      display_name: 'Пётр Романов',
      methods: ['Йога', 'Йога — Хатха-йога'],
    } as MasterPublicResponse)
    button('Повторить')?.click()
    await flush()

    expect(text()).not.toContain('Ошибка загрузки')
    expect(directionOptions()).toEqual(['Направление практики', 'Йога'])
    expect(text()).toContain('Пётр Романов')
  })

  it('schoolId query: a failed masters read is an error with «Повторить» in the Master section, not a section that vanished; Retry brings the masters (FE-256)', async () => {
    routeQuery.schoolId = 'g1'
    vi.mocked(cgApi.getSchoolMembers).mockRejectedValueOnce(new Error('offline'))
    mount()
    await flush()

    expect(text()).toContain('Мастер')
    expect(text()).toContain('Ошибка загрузки')
    const radioLabels = (): string[] =>
      Array.from(host?.querySelectorAll<HTMLButtonElement>('button[role="radio"]') ?? []).map(
        (b) => b.textContent?.trim() ?? '',
      )
    expect(radioLabels()).not.toContain('Я')
    // Whose practice this is stays unknown until the list is read: no submit meanwhile.
    expect(button('Создать практику')?.disabled).toBe(true)

    // The retry is slow: a loader stands in the section, and the submit still waits.
    let answer: (page: Awaited<ReturnType<typeof cgApi.getSchoolMembers>>) => void = () => {}
    vi.mocked(cgApi.getSchoolMembers).mockReturnValueOnce(new Promise((r) => (answer = r)))
    button('Повторить')?.click()
    await flush()

    expect(host?.querySelector('.create-practice__masters-loading')).not.toBeNull()
    expect(text()).not.toContain('Ошибка загрузки')
    expect(button('Создать практику')?.disabled).toBe(true)

    answer({
      items: [
        {
          user_id: 'm2',
          name: 'Пётр Романов',
          kind: 'master',
          avatar_url: null,
          joined_at: '2026-09-01T00:00:00Z',
          is_visible: true,
        },
      ],
      total: 1,
      limit: 50,
      offset: 0,
    })
    await flush()

    expect(host?.querySelector('.create-practice__masters-loading')).toBeNull()
    expect(radioLabels()).toEqual(expect.arrayContaining(['Я', 'Пётр Романов']))
    expect(button('Создать практику')?.disabled).toBe(false)
  })

  it('schoolId query: picking a school master whose methods fail to load shows the error in place of the picker; Retry loads HIS methods (FE-256)', async () => {
    routeQuery.schoolId = 'g1'
    vi.mocked(cgApi.getSchoolMembers).mockResolvedValue({
      items: [
        {
          user_id: 'm2',
          name: 'Пётр Романов',
          kind: 'master',
          avatar_url: null,
          joined_at: '2026-09-01T00:00:00Z',
          is_visible: true,
        },
      ],
      total: 1,
      limit: 50,
      offset: 0,
    })
    vi.mocked(mastersApi.getPublicMaster).mockRejectedValueOnce(new Error('offline'))
    mount()
    await flush()

    Array.from(host?.querySelectorAll<HTMLButtonElement>('button[role="radio"]') ?? [])
      .find((b) => b.textContent?.includes('Пётр Романов'))
      ?.click()
    await flush()

    expect(selectByPlaceholder('Направление практики')).toBeUndefined()
    expect(text()).toContain('Ошибка загрузки')

    vi.mocked(mastersApi.getPublicMaster).mockResolvedValue({
      display_name: 'Пётр Романов',
      methods: ['Йога', 'Йога — Хатха-йога'],
    } as MasterPublicResponse)
    button('Повторить')?.click()
    await flush()

    expect(text()).not.toContain('Ошибка загрузки')
    expect(directionOptions()).toEqual(['Направление практики', 'Йога'])

    // The self option again: the caller's own methods, and no leftover error.
    Array.from(host?.querySelectorAll<HTMLButtonElement>('button[role="radio"]') ?? [])
      .find((b) => b.textContent?.trim() === 'Я')
      ?.click()
    await flush()
    expect(text()).not.toContain('Ошибка загрузки')
  })

  it('no context: no master section at all', async () => {
    mount()
    await flush()
    expect(text()).not.toContain('Мастер')

    await fillMinimalForm()
    submitForm()
    await flush()
    expect(vi.mocked(practicesApi.createPractice)).toHaveBeenCalled()
  })

  it('required sections carry the red * marker; optional ones do not', async () => {
    mount()
    await flush()
    const starred = (title: string): boolean => {
      const h2 = Array.from(host?.querySelectorAll('h2') ?? []).find((x) =>
        x.textContent?.includes(title),
      )
      return h2?.querySelector('.cp-req') != null
    }
    expect(starred('Основное')).toBe(true)
    expect(starred('Расписание')).toBe(true)
    expect(starred('Повторение')).toBe(false)
    expect(starred('Описание')).toBe(false)
  })

  it('a failed submit scrolls the first invalid field into view', async () => {
    if (!('scrollIntoView' in Element.prototype)) {
      Object.defineProperty(Element.prototype, 'scrollIntoView', {
        value: vi.fn(),
        configurable: true,
        writable: true,
      })
    }
    const scrollSpy = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {})
    mount()
    await flush()
    // Nothing filled: validate() fails on the title (the first required).
    submitForm()
    await flush()
    expect(vi.mocked(practicesApi.createPractice)).not.toHaveBeenCalled()
    expect(scrollSpy).toHaveBeenCalledTimes(1)
    // The scroll lands ON the first unfilled required field, not elsewhere.
    const scrolled = scrollSpy.mock.instances[0] as Element | undefined
    expect(scrolled).toBe(host?.querySelector('.v-input--error'))
    expect(scrolled?.querySelector('input')?.placeholder).toBe('Название')
    expect(text()).toContain('Введите название')
    scrollSpy.mockRestore()
  })

  it('with the title filled, the scroll targets the NEXT unfilled field', async () => {
    if (!('scrollIntoView' in Element.prototype)) {
      Object.defineProperty(Element.prototype, 'scrollIntoView', {
        value: vi.fn(),
        configurable: true,
        writable: true,
      })
    }
    const scrollSpy = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {})
    mount()
    await flush()
    typeInto(inputByPlaceholder('Название'), 'Утренняя практика')
    submitForm()
    await flush()
    expect(vi.mocked(practicesApi.createPractice)).not.toHaveBeenCalled()
    // The first unfilled required field is now the direction select.
    const scrolled = scrollSpy.mock.instances[0] as Element | undefined
    expect(scrolled).toBe(host?.querySelector('.v-select--error'))
    expect(scrolled?.textContent).toContain('Выберите направление')
    scrollSpy.mockRestore()
  })

  it('error rows are always mounted, 0px closed: a failed submit opens rows without inserting nodes', async () => {
    // Owner TZ 2026-11-01: the 17px constant slots are gone -- every row is a
    // VFieldError, closed = exactly 0px. The failed submit only OPENS rows
    // that already exist (no node insertion, nothing below can jump), and
    // clearing a field collapses its row smoothly instead of blinking.
    mount()
    await flush()
    const rows = (): number => host?.querySelectorAll('.v-field-error').length ?? 0
    const before = rows()
    expect(before).toBeGreaterThan(0)
    expect(host?.querySelectorAll('.v-field-error--open').length).toBe(0)
    submitForm()
    await flush()
    expect(rows()).toBe(before)
    expect(host?.querySelectorAll('.v-field-error--open').length).toBeGreaterThan(0)
  })
})

// FE-396 (BE-318): the service kind of a new practice.
describe('CreatePracticeView: service kind', () => {
  const field = (): HTMLSelectElement | undefined => selectByPlaceholder('Вид услуги')
  const kindError = (): string[] => openErrors().filter((m) => m.includes('вид услуги'))

  it('an instance without kinds has no such field, and the body carries no service_kind', async () => {
    mount()
    await flush()
    await fillMinimalForm()

    expect(field()).toBeUndefined()
    submitForm()
    await flush()

    expect(practicesApi.createPractice).toHaveBeenCalledTimes(1)
    expect(sentBodyAt(0)).not.toHaveProperty('service_kind')
  })

  it('kinds on offer: the field lists them in the catalog order and the picked one goes in the body', async () => {
    kindsState.kinds = [
      serviceKind('consultation', 'Консультация'),
      serviceKind('webinar', 'Вебинар', 2),
    ]
    mount()
    await flush()
    await fillMinimalForm()

    expect(Array.from(field()?.options ?? [], (o) => o.textContent?.trim())).toEqual([
      'Вид услуги',
      'Консультация',
      'Вебинар',
    ])
    choose(field(), 'webinar')
    await flush()
    submitForm()
    await flush()

    expect(sentBodyAt(0)).toMatchObject({ service_kind: 'webinar' })
  })

  it('kinds on offer and none picked: the form says so at the field and sends nothing', async () => {
    kindsState.kinds = [serviceKind('consultation', 'Консультация')]
    mount()
    await flush()
    await fillMinimalForm()

    submitForm()
    await flush()

    expect(kindError()).toEqual(['Выберите вид услуги'])
    expect(practicesApi.createPractice).not.toHaveBeenCalled()

    choose(field(), 'consultation')
    await flush()
    expect(kindError()).toEqual([])
  })

  it('the kinds are not read yet: the field is a disabled loader and the submit is refused', async () => {
    kindsState.kinds = null
    mount()
    await flush()
    await fillMinimalForm()

    expect(selectByPlaceholder('Загрузка…')?.disabled ?? true).toBe(true)
    submitForm()
    await flush()

    expect(practicesApi.createPractice).not.toHaveBeenCalled()
  })

  it('the kinds could not be read: an error with Retry in place of the field, and the submit is refused', async () => {
    kindsState.kinds = null
    kindsState.failed = true
    mount()
    await flush()
    await fillMinimalForm()

    expect(field()).toBeUndefined()
    expect(openErrors()).toEqual([])
    submitForm()
    await flush()
    expect(practicesApi.createPractice).not.toHaveBeenCalled()
    expect(kindError()).toEqual(['Выберите вид услуги'])

    button('Повторить')?.click()
    await flush()
    expect(reloadKinds).toHaveBeenCalledTimes(1)
  })

  it("the backend's refusal of the kind reads at the field, not as a toast; the kinds are asked again", async () => {
    kindsState.kinds = [serviceKind('webinar', 'Вебинар')]
    vi.mocked(practicesApi.createPractice).mockRejectedValue(
      new ApiResponseError(400, 'service_kind is not active', 'service_kind_not_active'),
    )
    mount()
    await flush()
    await fillMinimalForm()
    choose(field(), 'webinar')
    await flush()

    submitForm()
    await flush()

    expect(openErrors()).toContain('Этот вид услуги больше недоступен. Выберите другой.')
    expect(toastError).not.toHaveBeenCalled()
    expect(reloadKinds).toHaveBeenCalledTimes(1)
  })

  it('picking another kind forgets the refusal', async () => {
    kindsState.kinds = [serviceKind('webinar', 'Вебинар'), serviceKind('training', 'Тренинг', 2)]
    vi.mocked(practicesApi.createPractice).mockRejectedValue(
      new ApiResponseError(400, 'service_kind is not active', 'service_kind_not_active'),
    )
    mount()
    await flush()
    await fillMinimalForm()
    choose(field(), 'webinar')
    await flush()
    submitForm()
    await flush()
    expect(kindError()).toHaveLength(1)

    choose(field(), 'training')
    await flush()

    expect(openErrors()).toEqual([])
  })

  it('a new submit forgets the previous refusal of the kind', async () => {
    kindsState.kinds = [serviceKind('webinar', 'Вебинар')]
    vi.mocked(practicesApi.createPractice)
      .mockRejectedValueOnce(
        new ApiResponseError(400, 'service_kind is not active', 'service_kind_not_active'),
      )
      .mockRejectedValueOnce(new Error('offline'))
    mount()
    await flush()
    await fillMinimalForm()
    choose(field(), 'webinar')
    await flush()
    submitForm()
    await flush()
    expect(kindError()).toHaveLength(1)

    submitForm()
    await flush()

    expect(openErrors()).toEqual([])
  })

  it('a kind the catalog switched off meanwhile is dropped from the pick, not sent', async () => {
    kindsState.kinds = [serviceKind('webinar', 'Вебинар'), serviceKind('training', 'Тренинг', 2)]
    mount()
    await flush()
    await fillMinimalForm()
    choose(field(), 'training')
    await flush()

    kindsState.kinds = [serviceKind('webinar', 'Вебинар')]
    await flush()

    expect(field()?.value).toBe('')
  })

  it('a template brings its kind only while the kind is still active', async () => {
    kindsState.kinds = [serviceKind('webinar', 'Вебинар')]
    masterState.practices = [
      practice({ id: 'a', title: 'Живой', service_kind: 'webinar' }),
      practice({ id: 'b', title: 'Старый', service_kind: 'training' }),
    ]
    mount()
    await flush()
    host?.querySelector<HTMLElement>('.use-template__head')?.click()
    await flush()

    const cards = Array.from(host?.querySelectorAll<HTMLElement>('.use-template__card') ?? [])
    const card = (title: string): HTMLElement | undefined =>
      cards.find((c) => c.textContent?.includes(title))
    card('Живой')?.click()
    await flush()
    expect(field()?.value).toBe('webinar')

    host?.querySelector<HTMLElement>('.use-template__head')?.click()
    await flush()
    Array.from(host?.querySelectorAll<HTMLElement>('.use-template__card') ?? [])
      .find((c) => c.textContent?.includes('Старый'))
      ?.click()
    await flush()
    expect(field()?.value).toBe('')
  })

  // FE-457: a one-to-one kind (billed per participant) starts with one place.
  const event = { ...serviceKind('webinar', 'Вебинар', 2), billed_per_event: true }
  const places = (): HTMLInputElement | null => inputByPlaceholder('Максимум мест')

  it('a one-to-one kind puts 1 into the places; an event kind has no limit', async () => {
    kindsState.kinds = [serviceKind('consultation', 'Консультация'), event]
    mount()
    await flush()
    await fillMinimalForm()
    expect(places()?.value).toBe('')

    choose(field(), 'consultation')
    await flush()
    expect(places()?.value).toBe('1')

    choose(field(), 'webinar')
    await flush()
    expect(places()?.value).toBe('')
    submitForm()
    await flush()

    expect(sentBodyAt(0).max_participants).toBeNull()
  })

  it('the master may change the 1, and the changed number is sent', async () => {
    kindsState.kinds = [serviceKind('consultation', 'Консультация')]
    mount()
    await flush()
    await fillMinimalForm()
    choose(field(), 'consultation')
    await flush()

    typeInto(places(), '2')
    await flush()
    submitForm()
    await flush()

    expect(sentBodyAt(0).max_participants).toBe(2)
  })

  async function useTemplate(title: string): Promise<void> {
    host?.querySelector<HTMLElement>('.use-template__head')?.click()
    await flush()
    Array.from(host?.querySelectorAll<HTMLElement>('.use-template__card') ?? [])
      .find((c) => c.textContent?.includes(title))
      ?.click()
    await flush()
  }

  it('a template without a number takes 1 for a one-to-one kind; a saved number is copied', async () => {
    kindsState.kinds = [serviceKind('consultation', 'Консультация')]
    masterState.practices = [
      practice({
        id: 'a',
        title: 'Без числа',
        service_kind: 'consultation',
        max_participants: null,
      }),
      practice({
        id: 'b',
        title: 'Пара',
        service_kind: 'consultation',
        max_participants: 2,
      }),
    ]
    mount()
    await flush()

    await useTemplate('Без числа')
    expect(places()?.value).toBe('1')
    await useTemplate('Пара')
    expect(places()?.value).toBe('2')
  })

  it('a 1 the master typed before any kind stays through a one-to-one kind and an event', async () => {
    kindsState.kinds = [serviceKind('consultation', 'Консультация'), event]
    mount()
    await flush()
    typeInto(places(), '1')
    await flush()

    choose(field(), 'consultation')
    await flush()
    choose(field(), 'webinar')
    await flush()

    expect(places()?.value).toBe('1')
  })

  it('a 1 the master typed back over the default stays on an event', async () => {
    kindsState.kinds = [serviceKind('consultation', 'Консультация'), event]
    mount()
    await flush()
    choose(field(), 'consultation')
    await flush()
    typeInto(places(), '3')
    await flush()
    typeInto(places(), '1')
    await flush()

    choose(field(), 'webinar')
    await flush()

    expect(places()?.value).toBe('1')
  })

  it('a 1 saved in a template stays on an event, also over the default 1', async () => {
    kindsState.kinds = [serviceKind('consultation', 'Консультация'), event]
    masterState.practices = [
      practice({
        id: 'a',
        title: 'Один',
        service_kind: 'consultation',
        max_participants: 1,
      }),
    ]
    mount()
    await flush()
    choose(field(), 'consultation')
    await flush()

    await useTemplate('Один')
    choose(field(), 'webinar')
    await flush()

    expect(places()?.value).toBe('1')
  })

  it("a restored draft's 1 stays on an event, also over the default 1", async () => {
    kindsState.kinds = [serviceKind('consultation', 'Консультация'), event]
    localStorage.setItem(
      DRAFT_KEY,
      JSON.stringify({
        title: 'Черновик',
        service_kind: 'consultation',
        max_participants_raw: '1',
      }),
    )
    mount()
    await flush()
    choose(field(), 'consultation')
    await flush()

    button('Восстановить')?.click()
    await flush()
    choose(field(), 'webinar')
    await flush()

    expect(places()?.value).toBe('1')
  })

  it('a template applied before the kinds are read gets 1 once they are, and saves no draft', async () => {
    vi.useFakeTimers()
    // By this title only: an earlier case's debounced save may still land.
    const stored = vi.spyOn(localStorage, 'setItem')
    kindsState.kinds = null
    masterState.practices = [
      practice({
        id: 'a',
        title: 'Без числа',
        service_kind: 'consultation',
        max_participants: null,
      }),
    ]
    mount()
    await flush()
    await useTemplate('Без числа')
    expect(places()?.value).toBe('')

    kindsState.kinds = [serviceKind('consultation', 'Консультация')]
    await flush()
    await vi.advanceTimersByTimeAsync(1000)

    expect(places()?.value).toBe('1')
    expect(stored.mock.calls.filter(([, value]) => value.includes('Без числа'))).toEqual([])
    stored.mockRestore()
  })
})

describe('CreatePracticeView: field limits (FE-550)', () => {
  // The words are the brand packages'; a stand-in that shows the two numbers.
  beforeAll(() =>
    i18n.global.mergeLocaleMessage('ru', { common: { fieldTooLong: '{have}/{max}' } }),
  )

  const places = (): HTMLInputElement | null =>
    host?.querySelector<HTMLInputElement>('[data-testid="practice-places"]') ?? null

  it('stops the title at 200 characters at the field', async () => {
    mount()
    await flush()

    expect(inputByPlaceholder('Название')?.maxLength).toBe(200)
  })

  it('takes only a whole count into the places, on a keypad of digits', async () => {
    mount()
    await flush()
    expect(places()?.getAttribute('inputmode')).toBe('numeric')

    typeInto(places(), '12')
    await flush()
    for (const refused of ['12a', '1.5', '1e3', '-12']) {
      typeInto(places(), refused)
      await flush()
      expect(places()?.value).toBe('12')
    }
  })

  it('takes only a whole count into the number of repeats', async () => {
    mount()
    await flush()
    const press = (selector: string, label: string): void => {
      Array.from(host?.querySelectorAll<HTMLButtonElement>(selector) ?? [])
        .find(
          (b) => !b.closest('[data-testid="personal-format"]') && b.textContent?.includes(label),
        )
        ?.click()
    }
    press('button[role="checkbox"]', '')
    await flush()
    press('button[role="radio"]', 'После числа повторений')
    await flush()
    const count = (): HTMLInputElement | null =>
      host?.querySelector<HTMLInputElement>('.create-practice__count-input') ?? null
    expect(count()?.getAttribute('inputmode')).toBe('numeric')

    typeInto(count(), '4')
    await flush()
    for (const refused of ['4a', '4.5', '4e1']) {
      typeInto(count(), refused)
      await flush()
      expect(count()?.value).toBe('4')
    }

    typeInto(count(), '')
    await flush()
    expect(count()?.value).toBe('')
  })

  it('says at each long text how far over the limit it is, and sends nothing', async () => {
    mount()
    await flush()
    await fillMinimalForm()
    const fields = [
      ['Расскажите подробнее о вашей практике', 5001],
      ['Противопоказания', 5002],
      ['Что подготовить', 5003],
    ] as const
    for (const [placeholder, length] of fields) {
      typeInto(textareaByPlaceholder(placeholder), 'a'.repeat(length))
    }
    await flush()

    submitForm()
    await flush()

    expect(practicesApi.createPractice).not.toHaveBeenCalled()
    expect(openErrors()).toEqual(['5001/5000', '5002/5000', '5003/5000'])
  })
})
