// =============================================================================
// VELO Frontend -- EditPracticeView Screen Tests
// =============================================================================
//
// The only screen a master can destroy a practice from, and both ways out are
// one-way doors:
//
//   cancelPractice() (EditPracticeView.vue:588) POSTs /practices/:id/cancel,
//   which refunds EVERY confirmed booking on the backend, atomically
//   (api/practices.ts:115-125). There is no un-cancel endpoint. Money has left.
//   The screen's own success toast says it out loud: refunds were issued
//   (i18n:masterScreens.editPractice.toast.cancelledRefunded).
//
//   deletePractice() (:615) soft-deletes a draft. The screen's own confirm text
//   says it cannot be undone
//   (i18n:masterScreens.editPractice.draft.deleteConfirm) (:603).
//
// So the assertions that earn their keep here are: neither action fires on a
// single click, each one reaches the RIGHT id, cancel carries the RIGHT scope
// (a wrong scope refunds a whole series instead of one evening), delete is
// offered on a draft and NOWHERE else, and a failure never claims success nor
// navigates away.
//
// PATTERN C (hybrid) -- the two halves are driven through DIFFERENT seams, and
// mixing them would gut the test (velo-idiom §3 of Step 3):
//   - DATA half: the practice arrives from the master's loaded lists
//     (cachedMyPractice) OR, on a miss, from getPractice(). The lists are a
//     DEPENDENCY, not the thing
//     under test, so it is mocked wholesale behind getters over a mutable object
//     (the guards.test.ts trick, velo-idiom §5); @/api/practices is the other
//     seam.
//   - FORM half: `form` is a local reactive() the screen fills from the fetched
//     practice (populateForm, :430-454). It is driven by REAL DOM interaction --
//     typing into the field, tapping the real teleported DatePickerSheet -- never
//     by poking `form`. Faking the form would mean asserting our own fixture.
//
// NO PINIA. Verified rather than assumed: the master's queries are
// module-mocked above (and `useQueryCache` with them), and NO child this screen renders resolves a store of its own (grep for
// use*Store over src/components hits only BookingPopup and RoleSwitchSection,
// neither of which is in this tree). The PracticeDetailView precedent installs a
// real Pinia because ITS children need one; ours do not, and installing one to
// look consistent would be cargo.
//
// TIME IS PINNED (vi.setSystemTime), for two independent reasons:
//   - todayLocalISO() feeds the date picker's :min from the wall clock (W-8,
//     :374) -- which day cells are disabled is otherwise a different answer
//     every run.
//   - CancelPracticeDialog renders formatDateShort(), which compares against
//     `new Date()` for its today/tomorrow labels (utils/format.ts:65-85).
// Fixtures are literals relative to the frozen instant.
//
// TIMEZONE: the FIXTURE's zone is pinned (Europe/Moscow), the RUNNER's is not,
// and the assertions are written so it need not be. populateForm renders the
// stored UTC instant as wall-clock in the PRACTICE's own zone (:441-443) and
// save() converts it back through that same zone (:523-531) -- a round-trip that
// is stable in every runner zone. That is the property under test; Moscow is
// UTC+3 with no DST since 2014, so the arithmetic is a constant.
//
// NO NBSP NORMALISATION, deliberately. This screen renders no formatMoney: the
// price is typed into a plain field next to the currency's sign (FE-420), and
// CancelPracticeDialog shows title / when / participant count, no amounts. The
// money assertions are on the PATCH BODY's integer cents and on the field's
// value, so the ru U+00A0 trap (velo-idiom §11) cannot bite. Prices here are
// invented.
//
// THE TAXONOMY CATALOG IS SEAMED AT useTaxonomyCatalog(), like the master's
// queries: it is a dependency here. serveCatalog() sets what the screen reads
// and applies the rows to utils/methodTaxonomy, as the real query does (that
// wiring has its own test, composables/queries/taxonomy.test.ts).
//
// NO ORDER DEPENDENCE. Declaration order is execution order, but nothing here
// relies on it.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import i18n from '@/locales'
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { computed, createApp, h, nextTick, reactive, type App } from 'vue'
import {
  createRouter,
  createWebHistory,
  RouterView,
  type NavigationGuard,
  type Router,
} from 'vue-router'
import EditPracticeView from '@/views/master/EditPracticeView.vue'
import { heldByLeaveGate } from '@/composables/useLeaveGate'
import * as practicesApi from '@/api/practices'
import * as groupsApi from '@/api/groups'
import * as cgApi from '@/api/schools'
import * as mastersApi from '@/api/masters'
import { t } from '@/locales'
import { ApiResponseError } from '@/api/client'
import { applyInstanceConfig } from '@/platform/instance'
import type { TaxonomyListResponse } from '@/api/taxonomy'
import type { ServiceKindResponse } from '@/api/serviceKinds'
import type { MasterProfileResponse, PracticeResponse, UpdatePracticeRequest } from '@/api/types'
import { applyTaxonomyCatalog } from '@/utils/methodTaxonomy'
import { catalogOf, TEST_CATALOG } from '@/utils/taxonomy.test.fixture'
import { APP_SETTINGS_START, applyAppSettings } from '@/utils/appSettings'
// FE-436: this suite replaces Pinia Colada, so the settings are read straight
// from the kept values (utils/appSettings): the start values unless a test sets others.
vi.mock('@/composables/queries/appSettings', async () => {
  const { computed } = await import('vue')
  const { appSettings } = await import('@/utils/appSettings')
  return { useAppSettings: () => computed(() => appSettings()) }
})

vi.mock('@/api/practices')
// P5 port (PROMPT №606): the audience's specific-groups kind
// (i18n:practice.audience.groups) fetches
// the master's own custom groups on mount, same as CreatePracticeView.
// Mocked wholesale -- an unmocked call here would hit the real network in
// EVERY test in this file, not just the audience-specific ones below.
vi.mock('@/api/groups')

// FE-24 (GT P5): the schools fetch for the fourth option -- same reason.
vi.mock('@/api/schools')

// FE-420: the default price the payment block reads on mount.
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

const push = vi.fn()
const back = vi.fn()
const routeParams: { id: string } = { id: 'p1' }
// FE-535: the leaving tests run a real router (its history and leave guard are
// what they check); every other test keeps the stubs.
const live = vi.hoisted(() => ({ router: false }))
vi.mock('vue-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('vue-router')>()
  return {
    ...actual,
    useRouter: () => (live.router ? actual.useRouter() : { push, back, replace: vi.fn() }),
    useRoute: () => (live.router ? actual.useRoute() : { params: routeParams }),
    onBeforeRouteLeave: (guard: NavigationGuard) => {
      if (live.router) actual.onBeforeRouteLeave(guard)
    },
  }
})

const toastError = vi.fn()
const toastSuccess = vi.fn()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: toastError, success: toastSuccess, info: vi.fn() }),
}))

// The master store is a DEPENDENCY: the screen reads its practices cache and
// asks it to invalidate after a mutation. Getters over a mutable object so tests
// mutate state instead of re-mocking (velo-idiom §5).
//
// A4 V3 (PROMPT №571): profile/profileLoaded added -- directionOptions/
// styleOptionsForForm now filter to the master's own confirmed methods,
// same as CreatePracticeView.test.ts's masterState.
const masterState = reactive<{
  practices: PracticeResponse[]
  profile: MasterProfileResponse | null
  profileLoaded: boolean
  profileFailed: boolean
}>({ practices: [], profile: null, profileLoaded: true, profileFailed: false })
const reloadProfile = vi.fn()
// The master's queries (composables/queries/master.ts), getters over the
// same object: the profile (its confirmed methods; whether it has answered --
// usePracticeTaxonomyOptions), the practice lists as a warm cache
// (masterState.practices), and the post-mutation refresh.
const myPracticesChanged = vi.fn()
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
  cachedMyPractice: (_queryCache: unknown, id: string) =>
    masterState.practices.find((p) => p.id === id),
  myPracticesChanged: (...args: unknown[]) => myPracticesChanged(...args),
}))
// No Pinia here: the screen only hands the query cache to the functions above.
vi.mock('@pinia/colada', () => ({ useQueryCache: () => ({}) }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ user: { id: 'm1' } }) }))

const NOW = new Date('2026-07-20T12:00:00Z')

// Europe/Moscow (UTC+3, no DST) on purpose: it is NOT the runner's zone, so a
// screen that rendered the editor's zone instead of the practice's would show
// 10:00 here and fail loudly.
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
    // 2 days out, 13:00 Moscow wall-clock.
    scheduled_at: '2026-07-22T10:00:00Z',
    duration_minutes: 60,
    timezone: 'Europe/Moscow',
    max_participants: 10,
    current_participants: 3,
    parent_practice_id: null,
    is_free: false,
    price_cents: 2599,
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
  app = createApp(EditPracticeView).use(createTestI18n())
  app.mount(host)
  return host
}

/**
 * Put the practice in the store cache and mount. The cache is only a
 * placeholder: the server record (same here) is what fills the form.
 */
function mountCached(p: PracticeResponse): HTMLElement {
  masterState.practices = [p]
  vi.mocked(practicesApi.getPractice).mockResolvedValue(p)
  routeParams.id = p.id
  return mount()
}

// onMounted's network branch awaits getPractice() then re-renders; the deepest
// chain in the file is cancel(): await cancelPractice -> await myPracticesChanged
// -> push -> re-render. Three awaits plus the paint; six leaves margin.
// (velo-idiom §3: count YOUR chain, do not copy a number. This one is counted.)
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

function titleField(): HTMLInputElement | null {
  return host?.querySelector<HTMLInputElement>('.v-input__field') ?? null
}

function field(selector: string): HTMLInputElement | null {
  return host?.querySelector<HTMLInputElement>(selector) ?? null
}

function typeInto(el: HTMLInputElement | null, value: string): void {
  if (!el) throw new Error('field not rendered')
  el.value = value
  el.dispatchEvent(new Event('input'))
}

// A4 V3: this screen's VSelects carry no `placeholder` prop (unlike
// CreatePracticeView's), so there is no first placeholder <option> to key
// off of (VSelect.vue:23) -- identify by the rendered <label> text instead.
function selectByLabel(label: string): HTMLSelectElement | undefined {
  const wrappers = Array.from(host?.querySelectorAll('.v-select') ?? [])
  const wrapper = wrappers.find(
    (w) => w.querySelector('.v-select__label')?.textContent?.trim() === label,
  )
  return wrapper?.querySelector<HTMLSelectElement>('select.v-select__field') ?? undefined
}

/** The option labels a labelled select offers, in order. */
function offered(label: string): (string | undefined)[] {
  return Array.from(selectByLabel(label)?.options ?? []).map((o) => o.textContent?.trim())
}

function choose(el: HTMLSelectElement | undefined, value: string): void {
  if (!el) throw new Error('select not rendered')
  el.value = value
  if (el.value !== value) throw new Error(`option "${value}" is not offered`)
  el.dispatchEvent(new Event('change'))
}

// -- Teleported overlays (VModal.vue:20, VBottomSheet.vue:18) live on
//    document.body, NOT under host (SC-07). Each is scoped to its OWN dialog:
//    VConfirmDialog and CancelPracticeDialog are BOTH always in the tree (only
//    :open differs), and a dead one may still be parked from earlier in the same
//    test -- a bare document.body button search would click the wrong dialog.

/** The branded cancel modal's confirm button
 * (i18n:practiceCancel.cancel; CancelPracticeDialog.vue:52). */
function cancelModalConfirm(): HTMLButtonElement | undefined {
  const actions = document.body.querySelector('.cpd__actions')
  return Array.from(actions?.querySelectorAll('button') ?? []).find(
    (b) => b.textContent?.trim() === 'Отменить',
  )
}

/** The branded cancel modal's dismiss button (i18n:practiceCancel.keep). */
function cancelModalDismiss(): HTMLButtonElement | undefined {
  const actions = document.body.querySelector('.cpd__actions')
  return Array.from(actions?.querySelectorAll('button') ?? []).find(
    (b) => b.textContent?.trim() === 'Не отменять',
  )
}

/** The generic VConfirmDialog's confirm button (VConfirmDialog.vue:27-33). */
function confirmDialogConfirm(label: string): HTMLButtonElement | undefined {
  const actions = document.body.querySelector('.v-confirm__actions')
  return Array.from(actions?.querySelectorAll('button') ?? []).find(
    (b) => b.textContent?.trim() === label,
  )
}

/** Drive the REAL teleported DatePickerSheet: open it, tap `day`, save. */
async function pickDay(day: number): Promise<void> {
  host?.querySelector<HTMLElement>('.practice-schedule-picker__trigger')?.click()
  await flush()

  const cell = Array.from(document.body.querySelectorAll<HTMLButtonElement>('.dps__day')).find(
    (b) => !b.disabled && b.textContent?.trim() === String(day),
  )
  if (!cell) throw new Error(`day ${day} is not selectable in the open month`)
  cell.click()
  await flush()

  const save = document.body.querySelector<HTMLButtonElement>('.v-sheet__save')
  if (!save) throw new Error('sheet save button not rendered')
  save.click()
  await flush()
}

/** Make the form dirty with the smallest edit: a new title. */
async function editTitle(value = 'Новое имя'): Promise<void> {
  typeInto(titleField(), value)
  await flush()
}

/** The body the screen actually PATCHed. */
function sentBody(): UpdatePracticeRequest {
  const call = vi.mocked(practicesApi.updatePractice).mock.calls[0]
  if (!call) throw new Error('updatePractice was never called')
  return call[1]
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

/** A button of the late-move dialog. */
function moveButton(label: string): HTMLButtonElement | undefined {
  return Array.from(
    document.body.querySelectorAll<HTMLButtonElement>('[data-testid="move-practice"] button'),
  ).find((b) => b.textContent?.trim() === label)
}

/** Whether a modal is on show: a closed one stays in the DOM, leaving. */
function modalShown(): boolean {
  return document.body.querySelector('.v-modal__overlay:not(.v-modal-leave-active)') !== null
}

beforeEach(() => {
  vi.setSystemTime(NOW)
  masterState.practices = []
  // A4 V3: matches the default practice() fixture's direction='yoga'/
  // style='hatha' -- keeps every pre-existing test (none of which cares
  // about taxonomy) on a CONFIRMED value, so directionOptions/
  // styleOptionsForForm never empty out from under them. The tests that
  // specifically exercise the filter/rejection override this per-test.
  masterState.profile = { methods: ['Йога', 'Йога — Хатха-йога'] } as MasterProfileResponse
  masterState.profileLoaded = true
  masterState.profileFailed = false
  reloadProfile.mockReset()
  routeParams.id = 'p1'
  serveCatalog(TEST_CATALOG)
  reloadCatalog.mockReset()
  Object.assign(kindsState, { kinds: [], failed: false })
  reloadKinds.mockReset()
  vi.mocked(practicesApi.getPractice).mockReset().mockResolvedValue(practice())
  vi.mocked(practicesApi.updatePractice).mockReset().mockResolvedValue(practice())
  // Owner Q15 (PROMPT №613): default to "nobody stranded" so every
  // pre-existing save test proceeds silently, same as before this dry-run
  // check existed -- tests that specifically exercise the warning override
  // this per-test.
  vi.mocked(practicesApi.previewAudienceChange).mockReset().mockResolvedValue({ stranded_count: 0 })
  vi.mocked(practicesApi.deletePractice).mockReset().mockResolvedValue(undefined)
  vi.mocked(practicesApi.cancelPractice)
    .mockReset()
    .mockResolvedValue(practice({ status: 'cancelled' }))
  vi.mocked(groupsApi.getGroups).mockReset().mockResolvedValue({ items: [] })
  vi.mocked(cgApi.getMySchools).mockReset().mockResolvedValue({ items: [] })
  vi.mocked(mastersApi.getDefaultPracticePrice)
    .mockReset()
    .mockResolvedValue({ currency: 'eur', amount_cents: null })
  myPracticesChanged.mockReset().mockResolvedValue(undefined)
  push.mockReset()
  back.mockReset()
  toastError.mockReset()
  toastSuccess.mockReset()
  window.history.replaceState({}, '')
})

afterEach(() => {
  app?.unmount()
  host?.remove()
  app = null
  host = null

  // MANDATORY (SC-13). A CLOSED teleported overlay survives app.unmount():
  // VModal/VBottomSheet wrap it in a <Transition> (VModal.vue:21-22,
  // VBottomSheet.vue:19-20), and when `open` flips to false Vue holds the leaving
  // element pending a transitionend that happy-dom never fires. It stays parked
  // directly on document.body, outliving the app that owns its handlers. The next
  // test then finds the DEAD dialog first in document order, clicks it, and
  // nothing happens -- the signature is that the FIRST modal test in the file
  // passes and every later one fails while the screen is perfectly healthy.
  // This screen parks three of them: VConfirmDialog + CancelPracticeDialog (both
  // .v-modal__overlay) and the two picker sheets (.v-sheet__overlay).
  document.body
    .querySelectorAll('.v-modal__overlay, .v-sheet__overlay')
    .forEach((el) => el.remove())

  window.history.replaceState({}, '')
  applyInstanceConfig(null)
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

describe('EditPracticeView', () => {
  describe('the state ladder', () => {
    it('shows the loader while the practice is in flight', async () => {
      vi.mocked(practicesApi.getPractice).mockReturnValue(new Promise(() => {}))
      mount()
      await flush()

      expect(host?.querySelector('.edit-practice__loader')).not.toBeNull()
      expect(button('Сохранить')).toBeUndefined()
    })

    it('a cache HIT shows the placeholder at once, locks Save, then fills the form from the server', async () => {
      let resolve!: (v: PracticeResponse) => void
      vi.mocked(practicesApi.getPractice).mockReturnValue(
        new Promise((r) => {
          resolve = r
        }),
      )
      masterState.practices = [practice({ title: 'Кэш' })]
      mount()
      await flush()

      // Placeholder: no spinner, cached values, but Save cannot fire yet.
      expect(host?.querySelector('.edit-practice__loader')).toBeNull()
      expect(titleField()?.value).toBe('Кэш')
      expect(button('Сохранить')?.disabled).toBe(true)

      resolve(practice({ title: 'Свежая' }))
      await flush()

      expect(practicesApi.getPractice).toHaveBeenCalledWith('p1')
      expect(titleField()?.value).toBe('Свежая')
      expect(button('Сохранить')?.disabled).toBe(false)
    })

    it('a stale cache never reaches the PATCH: only the edited field is sent, on the fresh base', async () => {
      let resolve!: (v: PracticeResponse) => void
      vi.mocked(practicesApi.getPractice).mockReturnValue(
        new Promise((r) => {
          resolve = r
        }),
      )
      masterState.practices = [practice({ description: 'старое' })]
      mount()
      await flush()
      // The master edits the title while the refresh is still in flight.
      await editTitle('Моя правка')
      resolve(practice({ description: 'чужая правка' }))
      await flush()

      // The edit survives; the other field took the fresh server value.
      expect(titleField()?.value).toBe('Моя правка')
      button('Сохранить')?.click()
      await flush()

      expect(sentBody()).toEqual({ title: 'Моя правка' })
    })

    it.each(['high', null])(
      'without the field a save keeps the stored difficulty (%s) out of the PATCH (FE-476)',
      async (stored) => {
        difficulty.shown = false
        vi.mocked(practicesApi.getPractice).mockResolvedValue(practice({ difficulty: stored }))
        mount()
        await flush()
        await editTitle('Моя правка')
        button('Сохранить')?.click()
        await flush()

        expect(sentBody()).toEqual({ title: 'Моя правка' })
      },
    )

    it('a failed refresh behind a placeholder drops the form instead of leaving stale data to save', async () => {
      masterState.practices = [practice()]
      vi.mocked(practicesApi.getPractice).mockRejectedValue(new TypeError('boom'))
      mount()
      await flush()

      expect(button('Сохранить')).toBeUndefined()
    })

    it('a cache MISS fetches THIS practice by the route id', async () => {
      routeParams.id = 'p42'
      vi.mocked(practicesApi.getPractice).mockResolvedValue(
        practice({ id: 'p42', title: 'Из сети' }),
      )
      mount()
      await flush()

      expect(practicesApi.getPractice).toHaveBeenCalledWith('p42')
      expect(titleField()?.value).toBe('Из сети')
    })

    it('a cached OTHER practice is not mistaken for this one', async () => {
      // `.find(p => p.id === practiceId)` (:465). Matching loosely here would
      // load a master's other practice into an editor titled with this one's id
      // -- and then PATCH it.
      masterState.practices = [practice({ id: 'p_other', title: 'Чужая' })]
      routeParams.id = 'p1'
      mount()
      await flush()

      expect(practicesApi.getPractice).toHaveBeenCalledWith('p1')
      expect(titleField()?.value).toBe('Утренняя практика')
    })

    it('a failed fetch shows the mapped table phrase for a real code, and offers no form', async () => {
      // The empty state's not-found copy (i18n:masterScreens.editPractice.notFound)
      // is the screen's OWN constant
      // (:58) -- the backend's message reaches the master only through the toast
      // (:611). Asserting both, and claiming neither is the other (SC-05).
      // B8 (PROMPT №747): 'not_found' IS a real backend code --
      // extractApiError now returns its table phrase regardless of the
      // mocked detail text.
      vi.mocked(practicesApi.getPractice).mockRejectedValue(
        new ApiResponseError(404, 'Практика удалена', 'not_found'),
      )
      mount()
      await flush()

      expect(toastError).toHaveBeenCalledWith('Запрошенный ресурс не найден')
      expect(text()).toContain('Практика не найдена')
      expect(titleField()).toBeNull()
      expect(button('Сохранить')).toBeUndefined()
    })

    it('falls back to a generic message on a non-API error, as a load error with Retry (FE-242)', async () => {
      vi.mocked(practicesApi.getPractice).mockRejectedValueOnce(new TypeError('boom'))
      mount()
      await flush()

      expect(toastError).toHaveBeenCalledWith('Не удалось загрузить практику')
      expect(text()).toContain('Ошибка загрузки')
      expect(text()).not.toContain('Практика не найдена')

      vi.mocked(practicesApi.getPractice).mockResolvedValue(practice())
      button('Повторить')?.click()
      await flush()

      expect(titleField()).not.toBeNull()
    })

    it.each([404, 403])(
      'a %i is «not found» with Back only, never a Retry (FE-242)',
      async (status) => {
        vi.mocked(practicesApi.getPractice).mockRejectedValue(
          new ApiResponseError(status, 'gone', 'not_found'),
        )
        mount()
        await flush()

        expect(text()).toContain('Практика не найдена')
        expect(host?.querySelector('[data-testid="not-found"]')).not.toBeNull()
        expect(button('Повторить')).toBeUndefined()
      },
    )

    it('the not-found state offers a way back to the list', async () => {
      vi.mocked(practicesApi.getPractice).mockRejectedValue(
        new ApiResponseError(404, 'gone', 'not_found'),
      )
      mount()
      await flush()

      button('Назад')?.click()
      await flush()

      expect(push).toHaveBeenCalledWith({ name: 'master-practices' })
    })
  })

  describe("the form holds the practice's own values", () => {
    it("renders the date and time in the PRACTICE's timezone, not the editor's", async () => {
      // :441-443. 10:00Z is 13:00 in Europe/Moscow. A screen that rendered the
      // browser's zone would show a master a time their students will not see,
      // and then save that time back.
      mountCached(practice())
      await flush()

      const pickers = Array.from(host?.querySelectorAll('.practice-schedule-picker__trigger') ?? [])
      expect(pickers[0]?.textContent?.trim()).toBe('22 июля 2026')
      expect(pickers[1]?.textContent?.trim()).toBe('13:00')
    })

    it('an UNCAPPED practice shows an empty seats field, not «null» or 0', async () => {
      // `p.max_participants != null ? String(...) : ''` (:446). Rendering null as
      // "0" would cap an open practice the moment the master saves anything.
      mountCached(practice({ max_participants: null }))
      await flush()

      expect(field('[data-testid="practice-places"]')?.value).toBe('')
    })

    it("renders the practice's own text fields", async () => {
      mountCached(practice({ contraindications: 'Травмы спины' }))
      await flush()

      const areas = Array.from(host?.querySelectorAll('textarea') ?? [])
      expect(areas.map((a) => a.value)).toContain('Травмы спины')
    })
  })

  describe('Направление/Вид: confirmed-methods parity with CreatePracticeView (A4 V3, PROMPT №571)', () => {
    it('offers nothing but the saved direction (not the whole catalogue) while the master profile has not loaded yet', async () => {
      // Mirrors CreatePracticeView's identical test (PROMPT №556, OWNER-2).
      // Before this fix, EditPracticeView's directionOptions was
      // catalogDirectionOptions(catalog.value) unconditionally -- it never
      // consulted profileLoaded/confirmedMethods at all, so this state was
      // indistinguishable from "profile loaded, everything confirmed".
      masterState.profile = null
      masterState.profileLoaded = false
      mountCached(practice())
      await flush()

      expect(offered('Направление')).toEqual(['Йога'])
    })

    it('a failed profile read is an error with «Повторить» in place of the direction picker, not an empty one; Retry asks the profile again (FE-256)', async () => {
      masterState.profile = null
      masterState.profileLoaded = false
      masterState.profileFailed = true
      mountCached(practice())
      await flush()

      expect(selectByLabel('Направление')).toBeUndefined()
      expect(text()).toContain('Ошибка загрузки')

      // The retry brings the profile: the picker is back with the master's methods.
      reloadProfile.mockImplementation(() => {
        masterState.profile = { methods: ['Йога', 'Йога — Хатха-йога'] } as MasterProfileResponse
        masterState.profileLoaded = true
        masterState.profileFailed = false
      })
      button('Повторить')?.click()
      await flush()

      expect(text()).not.toContain('Ошибка загрузки')
      expect(
        Array.from(selectByLabel('Направление')?.options ?? []).map((o) => o.textContent?.trim()),
      ).toContain('Йога')
    })

    it("a failed profile read is the error even when the practice carries its owner's methods: the options wait for the profile either way (FE-256)", async () => {
      masterState.profile = null
      masterState.profileLoaded = false
      masterState.profileFailed = true
      mountCached(practice({ master_methods: ['Йога', 'Йога — Хатха-йога'] }))
      await flush()

      expect(selectByLabel('Направление')).toBeUndefined()
      expect(text()).toContain('Ошибка загрузки')
    })

    it('a profile with NO confirmed methods is an empty picker, not an error (FE-256)', async () => {
      masterState.profile = { methods: [] } as unknown as MasterProfileResponse
      mountCached(practice())
      await flush()

      expect(text()).not.toContain('Ошибка загрузки')
      expect(selectByLabel('Направление')).toBeDefined()
    })

    it("narrows Направление to the master's own confirmed methods, not the whole catalogue", async () => {
      // The real break this closes: before the fix, a master confirmed for
      // ONLY yoga (i18n:display.direction.yoga) still saw the full catalogue
      // (meditation, breathwork, ...)
      // on the edit screen, unlike CreatePracticeView which
      // already narrows this (T21-6, PROMPT №546).
      masterState.profile = { methods: ['Йога', 'Йога — Хатха-йога'] } as MasterProfileResponse
      mountCached(practice())
      await flush()

      const opts = Array.from(selectByLabel('Направление')?.options ?? []).map((o) =>
        o.textContent?.trim(),
      )
      expect(opts).toContain('Йога')
      expect(opts).not.toContain('Медитация')
    })

    it('narrows Вид практики to the confirmed styles for the CURRENT direction', async () => {
      masterState.profile = { methods: ['Йога', 'Йога — Хатха-йога'] } as MasterProfileResponse
      mountCached(practice({ direction: 'yoga', style: 'hatha' }))
      await flush()

      const opts = Array.from(selectByLabel('Вид практики')?.options ?? []).map((o) =>
        o.textContent?.trim(),
      )
      expect(opts).toContain('Хатха-йога')
      // The kundalini style (i18n:practice.styles.kundalini) is NOT in this
      // master's confirmed methods.
      expect(opts).not.toContain('Кундалини-йога')
    })

    it('picking a different CONFIRMED direction reaches the PATCH body', async () => {
      // Exercises the filtered select through a REAL interaction, not just
      // its option list -- confirms the fix actually WIRES into form.direction
      // and onDirectionChange still resets the now-stale style.
      masterState.profile = { methods: ['Йога', 'Медитация'] } as MasterProfileResponse
      mountCached(practice({ direction: 'yoga', style: 'hatha' }))
      await flush()

      choose(selectByLabel('Направление'), 'meditation')
      await flush()

      button('Сохранить')?.click()
      await flush()

      expect(sentBody().direction).toBe('meditation')
      expect(sentBody().style).toBeNull()
    })

    it("a curator editing a school practice is filtered by the OWNER's methods (practice.master_methods), not his own", async () => {
      // BE-63: the curator is the backend's other PATCH manager, and it
      // validates direction/style against the practice's OWNER. The detail
      // response carries the owner's confirmed set (master_methods), so the
      // picker must read it -- filtering by the editor's own profile was
      // exactly CreatePracticeView's late-400 bug, on this screen too.
      // Cache miss (a foreign practice is never in /masters/me/practices),
      // so the screen fetches the detail response below.
      masterState.profile = { methods: ['Йога', 'Йога — Хатха-йога'] } as MasterProfileResponse
      vi.mocked(practicesApi.getPractice).mockResolvedValue(
        practice({
          master_id: 'm2',
          master_name: 'Пётр Романов',
          master_methods: ['Медитация', 'Медитация — Медитация молчания'],
          direction: 'meditation',
          style: 'silence',
        }),
      )
      mount()
      await flush()

      // The editor's own confirmed direction is NOT offered: the backend
      // would refuse it on save (it is not the owner's).
      expect(offered('Направление')).toEqual(['Медитация'])
      expect(offered('Вид практики')).toEqual(['Медитация молчания'])
    })
  })

  describe('the stored pair and the catalog (FE-374)', () => {
    const MASTER = { methods: ['Йога', 'Йога — Хатха-йога', 'Медитация'] } as MasterProfileResponse
    const RETIRED_DIRECTION =
      'Это направление отключено в справочнике. Можно оставить его или выбрать другое.'
    const RETIRED_STYLE = 'Этот вид отключён в справочнике. Можно оставить его или выбрать другой.'

    async function saveTitle(): Promise<UpdatePracticeRequest> {
      await editTitle()
      button('Сохранить')?.click()
      await flush()
      return sentBody()
    }

    beforeEach(() => {
      masterState.profile = MASTER
    })

    it('a switched-off direction stays selected, says so, and an unrelated save does not send it', async () => {
      serveCatalog(catalogOf(['meditation', 'Медитация']))
      mountCached(practice())
      await flush()

      expect(selectByLabel('Направление')?.value).toBe('yoga')
      expect(offered('Направление')).toEqual(['Медитация', 'Йога (отключено)'])
      expect(text()).toContain(RETIRED_DIRECTION)
      // The direction's note speaks for its style too.
      expect(selectByLabel('Вид практики')?.value).toBe('hatha')
      expect(text()).not.toContain(RETIRED_STYLE)

      const body = await saveTitle()
      expect(body).not.toHaveProperty('direction')
      expect(body).not.toHaveProperty('style')
    })

    it('leaving a switched-off direction sends the new one with an empty style', async () => {
      serveCatalog(catalogOf(['meditation', 'Медитация']))
      mountCached(practice())
      await flush()

      choose(selectByLabel('Направление'), 'meditation')
      await flush()

      expect(text()).not.toContain(RETIRED_DIRECTION)
      // The stored style belongs to the stored direction alone.
      expect(selectByLabel('Вид практики')).toBeUndefined()
      const body = await saveTitle()
      expect(body.direction).toBe('meditation')
      expect(body.style).toBeNull()
    })

    it('going back to the stored direction restores its stored style, and nothing is sent', async () => {
      serveCatalog(catalogOf(['meditation', 'Медитация']))
      mountCached(practice())
      await flush()

      choose(selectByLabel('Направление'), 'meditation')
      await flush()
      choose(selectByLabel('Направление'), 'yoga')
      await flush()

      expect(selectByLabel('Вид практики')?.value).toBe('hatha')
      const body = await saveTitle()
      expect(body).not.toHaveProperty('direction')
      expect(body).not.toHaveProperty('style')
    })

    it('a stored pair the master no longer holds stays on offer, and is not called switched off', async () => {
      masterState.profile = { methods: ['Медитация'] } as MasterProfileResponse
      mountCached(practice())
      await flush()

      expect(offered('Направление')).toEqual(['Медитация', 'Йога'])
      expect(offered('Вид практики')).toEqual(['Хатха-йога'])
      expect(text()).not.toContain(RETIRED_DIRECTION)
      expect(text()).not.toContain(RETIRED_STYLE)
      expect(await saveTitle()).not.toHaveProperty('style')
    })

    it('a newly picked style switched off while the form is open gives way to the stored one', async () => {
      masterState.profile = {
        methods: ['Йога — Хатха-йога', 'Йога — Кундалини-йога'],
      } as MasterProfileResponse
      mountCached(practice())
      await flush()
      choose(selectByLabel('Вид практики'), 'kundalini')
      await flush()

      serveCatalog(catalogOf(['yoga', 'Йога', [['hatha', 'Хатха-йога']]]))
      await flush()

      expect(selectByLabel('Вид практики')?.value).toBe('hatha')
      expect(await saveTitle()).not.toHaveProperty('style')
    })

    it('a switched-off style stays selected, says so, and an unrelated save does not send it', async () => {
      serveCatalog(catalogOf(['yoga', 'Йога', [['kundalini', 'Кундалини-йога']]]))
      mountCached(practice())
      await flush()

      expect(selectByLabel('Вид практики')?.value).toBe('hatha')
      expect(offered('Вид практики')).toEqual(['Хатха-йога (отключено)'])
      expect(text()).toContain(RETIRED_STYLE)
      expect(text()).not.toContain(RETIRED_DIRECTION)

      const body = await saveTitle()
      expect(body).not.toHaveProperty('direction')
      expect(body).not.toHaveProperty('style')
    })

    it('a removed custom direction is named in words, never by its raw value', async () => {
      serveCatalog(catalogOf(['meditation', 'Медитация']))
      mountCached(practice({ direction: 'custom-7f3a', style: 'custom-9b1c' }))
      await flush()

      expect(offered('Направление')).toContain('Другое направление (отключено)')
      expect(offered('Вид практики')).toEqual(['Другой вид (отключено)'])
      expect(text()).not.toContain('custom-')
    })

    it('an empty catalog keeps the stored pair and says the catalog is empty', async () => {
      serveCatalog(catalogOf())
      mountCached(practice())
      await flush()

      expect(offered('Направление')).toEqual(['Йога (отключено)'])
      expect(text()).toContain('В справочнике пока нет направлений.')
      expect(text()).not.toContain(RETIRED_DIRECTION)
      expect(await saveTitle()).not.toHaveProperty('direction')
    })

    it('a practice without a direction saves without one', async () => {
      mountCached(practice({ direction: null, style: null }))
      await flush()

      expect(selectByLabel('Направление')?.value).toBe('')
      const body = await saveTitle()
      expect(body.title).toBe('Новое имя')
      expect(body).not.toHaveProperty('direction')
      expect(body).not.toHaveProperty('style')
    })

    it('while the catalog loads the picker is locked on the stored direction, and calls nothing switched off', async () => {
      Object.assign(catalogState, { catalog: null, loading: true })
      mountCached(practice())
      await flush()

      expect(selectByLabel('Направление')?.disabled).toBe(true)
      expect(selectByLabel('Направление')?.value).toBe('yoga')
      expect(offered('Направление')).toEqual(['Йога'])
      expect(text()).not.toContain('отключено')

      serveCatalog(TEST_CATALOG)
      await flush()
      expect(selectByLabel('Направление')?.disabled).toBe(false)
      expect(selectByLabel('Вид практики')?.value).toBe('hatha')
    })

    it('a failed catalog is an error with «Повторить»; the other fields still save, and Retry asks again', async () => {
      Object.assign(catalogState, { catalog: null, failed: true })
      mountCached(practice())
      await flush()

      expect(selectByLabel('Направление')).toBeUndefined()
      expect(selectByLabel('Вид практики')).toBeUndefined()
      expect(text()).toContain('Ошибка загрузки')
      const body = await saveTitle()
      expect(body.title).toBe('Новое имя')
      expect(body).not.toHaveProperty('direction')

      reloadCatalog.mockImplementation(() => serveCatalog(TEST_CATALOG))
      button('Повторить')?.click()
      await flush()

      expect(reloadCatalog).toHaveBeenCalledTimes(1)
      expect(reloadProfile).not.toHaveBeenCalled()
      expect(selectByLabel('Направление')?.value).toBe('yoga')
    })

    it.each([
      [
        'direction',
        "direction 'meditation' is not an active direction of the catalog (GET /api/v1/taxonomy lists them) [request_id: r1]",
        'Это направление больше недоступно. Выберите другое.',
      ],
      [
        'style',
        "style for direction 'meditation' must be one of ['presence'], got 'silence' [request_id: r1]",
        'Этот вид больше недоступен для выбранного направления.',
      ],
    ])(
      "the backend's %s refusal reads at its field, not as a toast, and the catalog is asked again",
      async (_field, detail, shown) => {
        vi.mocked(practicesApi.updatePractice).mockRejectedValue(
          new ApiResponseError(400, detail, 'bad_request'),
        )
        mountCached(practice())
        await flush()
        choose(selectByLabel('Направление'), 'meditation')
        await flush()

        button('Сохранить')?.click()
        await flush()

        expect(openErrors()).toContain(shown)
        expect(text()).not.toContain('active direction')
        expect(toastError).not.toHaveBeenCalled()
        expect(toastSuccess).not.toHaveBeenCalled()
        expect(reloadCatalog).toHaveBeenCalledTimes(1)
      },
    )

    it('a refusal after the audience warning closes the warning, so the field can be read', async () => {
      vi.mocked(practicesApi.previewAudienceChange).mockResolvedValue({ stranded_count: 2 })
      vi.mocked(practicesApi.updatePractice).mockRejectedValue(
        new ApiResponseError(
          400,
          "direction 'meditation' is not an active direction of the catalog",
          'bad_request',
        ),
      )
      mountCached(practice({ audience_kind: 'public' }))
      await flush()
      button('Все мои ученики')?.click()
      choose(selectByLabel('Направление'), 'meditation')
      await flush()
      button('Сохранить')?.click()
      await flush()

      confirmDialogConfirm('Сохранить всё равно')?.click()
      await flush()

      expect(openErrors()).toContain('Это направление больше недоступно. Выберите другое.')
      const overlay = confirmDialogConfirm('Сохранить всё равно')?.closest('.v-modal__overlay')
      // A closed VModal stays parked with its leave classes under happy-dom.
      expect(overlay == null || overlay.className.includes('leave')).toBe(true)
    })
  })

  describe('what each status is allowed to do', () => {
    it('a DRAFT offers publish and delete, never cancel', async () => {
      // Cancelling a draft is meaningless -- nobody has paid for it yet, so
      // there is nothing to refund. Delete is its one-way door (:221-231).
      mountCached(practice({ status: 'draft' }))
      await flush()

      expect(button('Опубликовать практику')).toBeDefined()
      expect(button('Удалить черновик')).toBeDefined()
      expect(button('Отменить практику')).toBeUndefined()
    })

    it('a SCHEDULED practice offers cancel, never delete', async () => {
      // The inverse of the draft case, and the sharper half: DELETE has no
      // refund path (api/practices.ts:110-113). Offering it on a practice
      // students have paid for would strip the record out from under their money.
      mountCached(practice({ status: 'scheduled' }))
      await flush()

      expect(button('Отменить практику')).toBeDefined()
      expect(button('Удалить черновик')).toBeUndefined()
      expect(button('Опубликовать практику')).toBeUndefined()
    })

    it('a LIVE practice offers cancel, never delete', async () => {
      mountCached(practice({ status: 'live' }))
      await flush()

      expect(button('Отменить практику')).toBeDefined()
      expect(button('Удалить черновик')).toBeUndefined()
    })

    it('a COMPLETED practice is readonly -- no save, no actions', async () => {
      // isTerminal (:408-413). Editing or cancelling a practice that already
      // happened would rewrite history that students have already been billed for.
      mountCached(practice({ status: 'completed' }))
      await flush()

      expect(host?.querySelector('.edit-practice__readonly-banner')).not.toBeNull()
      expect(text()).toContain('Редактирование недоступно')
      expect(text()).toContain('Завершена')
      expect(button('Сохранить')).toBeUndefined()
      expect(button('Отменить практику')).toBeUndefined()
      expect(button('Удалить черновик')).toBeUndefined()
    })

    it('a locked practice is one keyboard stop, named by the banner (its fields take no focus)', async () => {
      // Every field of a completed practice is disabled, so without a stop of its
      // own the scrolling screen has nothing a keyboard can reach (WCAG 2.1.1).
      mountCached(practice({ status: 'completed' }))
      await flush()

      const screen = host?.querySelector<HTMLElement>('.edit-practice')
      expect(screen?.getAttribute('tabindex')).toBe('0')
      const nameId = screen?.getAttribute('aria-labelledby') ?? ''
      expect(host?.querySelector(`[id="${nameId}"]`)?.textContent?.trim()).toBe(
        'Редактирование недоступно',
      )
    })

    it('an editable practice adds no keyboard stop: its own fields take the focus', async () => {
      mountCached(practice({ status: 'scheduled' }))
      await flush()

      expect(host?.querySelector('.edit-practice')?.hasAttribute('tabindex')).toBe(false)
    })

    it('a CANCELLED practice is readonly and cannot be cancelled AGAIN', async () => {
      // A second cancel would be a second refund run against the same bookings.
      mountCached(practice({ status: 'cancelled' }))
      await flush()

      expect(text()).toContain('Отменена')
      expect(text()).toContain('Редактирование недоступно')
      expect(button('Отменить практику')).toBeUndefined()
      expect(button('Сохранить')).toBeUndefined()
    })

    it('a DELETED practice is readonly with no badge at all', async () => {
      // masterPracticeBadge('deleted') is null (practiceStatus.ts:38-41), so the
      // v-if drops it -- the banner still has to say the screen is readonly, or a
      // deleted practice would look editable.
      mountCached(practice({ status: 'deleted' }))
      await flush()

      expect(host?.querySelector('.edit-practice__readonly-banner')).not.toBeNull()
      expect(text()).toContain('Редактирование недоступно')
      expect(button('Сохранить')).toBeUndefined()
    })
  })

  describe('cancelling: real refunds, no inverse', () => {
    it('«Отменить практику» does NOT cancel -- it only opens the branded modal', async () => {
      // One click must never refund a room full of students (:578-580).
      mountCached(practice({ status: 'scheduled' }))
      await flush()

      button('Отменить практику')?.click()
      await flush()

      expect(practicesApi.cancelPractice).not.toHaveBeenCalled()
      expect(cancelModalConfirm()).toBeDefined()
    })

    it('the modal warns that money will move, and names THIS practice', async () => {
      // The master's entire basis for the decision: which practice, when, and
      // how many people are about to be refunded (CancelPracticeDialog.vue:24-40).
      mountCached(practice({ status: 'scheduled', title: 'Вечерняя йога' }))
      await flush()

      button('Отменить практику')?.click()
      await flush()

      const modal = document.body.querySelector('.cpd')?.textContent ?? ''
      expect(modal).toContain('Отменить практику?')
      expect(modal).toContain('Вечерняя йога')
      expect(modal).toContain('Оплаты вернутся автоматически')
      expect(modal).toContain('3 участника')
      // Rendered in the practice's own zone: 10:00Z = 13:00 Moscow, 22 July.
      expect(modal).toContain('22 июля, 13:00')
    })

    it('«Не отменять» closes the modal and refunds nothing', async () => {
      mountCached(practice({ status: 'scheduled' }))
      await flush()
      button('Отменить практику')?.click()
      await flush()

      cancelModalDismiss()?.click()
      await flush()

      expect(practicesApi.cancelPractice).not.toHaveBeenCalled()
      expect(push).not.toHaveBeenCalled()
    })

    it('confirming cancels THIS practice, scoped to «this» only', async () => {
      // A non-series practice has no siblings, so the scope radio is hidden and
      // the dialog's 'one' default maps to 'this' (CancelPracticeDialog.vue:91-93).
      // Shipping 'this_and_future' here would be a wider refund than asked for.
      mountCached(practice({ id: 'p7', status: 'scheduled', practice_type: 'live' }))
      await flush()
      button('Отменить практику')?.click()
      await flush()

      cancelModalConfirm()?.click()
      await flush()

      expect(practicesApi.cancelPractice).toHaveBeenCalledTimes(1)
      expect(practicesApi.cancelPractice).toHaveBeenCalledWith('p7', 'this', undefined)
    })

    it('a non-series practice offers NO scope radio', async () => {
      mountCached(practice({ status: 'scheduled', practice_type: 'live' }))
      await flush()

      button('Отменить практику')?.click()
      await flush()

      expect(document.body.querySelector('.cpd__recur')).toBeNull()
      // Scoped to the dialog's own root (.cpd), not the whole document: the
      // audience block added to the main form by the P5 port (PROMPT №606)
      // renders its OWN .v-radio (the public / all-students / specific-groups
      // options: i18n:practice.audience.public, i18n:practice.audience.students,
      // i18n:practice.audience.groups),
      // which a global query would also match. This assertion's actual
      // claim is "the cancel dialog itself offers no scope radio", not
      // "nothing on the page renders a .v-radio".
      expect(document.body.querySelectorAll('.cpd .v-radio')).toHaveLength(0)
    })

    it('a SERIES defaults to «Только эту» -- the narrow refund, not the wide one', async () => {
      // The default decides what happens to every FUTURE occurrence's bookings.
      // Defaulting wide would refund a whole course because a master cancelled
      // one evening (CancelPracticeDialog.vue:83).
      mountCached(practice({ id: 'p7', status: 'scheduled', practice_type: 'series' }))
      await flush()
      button('Отменить практику')?.click()
      await flush()

      expect(document.body.querySelector('.cpd__recur')?.textContent).toContain(
        'Это регулярная практика',
      )
      // Scoped to .cpd for the same reason as the test above.
      const radios = Array.from(document.body.querySelectorAll('.cpd .v-radio'))
      expect(radios[0]?.getAttribute('aria-checked')).toBe('true')
      expect(radios[0]?.textContent).toContain('Только эту')

      cancelModalConfirm()?.click()
      await flush()

      expect(practicesApi.cancelPractice).toHaveBeenCalledWith('p7', 'this', undefined)
    })

    it('picking «Эту и будущие» on a series sends this_and_future', async () => {
      // The radio's own vocabulary is 'one'/'future'; the backend's is
      // 'this'/'this_and_future' (api/practices.ts:120-124). The mapping is the
      // only thing standing between the two, and it decides the refund's blast
      // radius.
      mountCached(practice({ id: 'p7', status: 'scheduled', practice_type: 'series' }))
      await flush()
      button('Отменить практику')?.click()
      await flush()

      const wide = Array.from(document.body.querySelectorAll<HTMLButtonElement>('.v-radio')).find(
        (b) => b.textContent?.includes('Эту и будущие'),
      )
      expect(wide).toBeDefined()
      wide?.click()
      await flush()

      cancelModalConfirm()?.click()
      await flush()

      expect(practicesApi.cancelPractice).toHaveBeenCalledWith('p7', 'this_and_future', undefined)
    })

    it('on success: says the refunds ran, invalidates the cache, leaves the editor', async () => {
      // myPracticesChanged is not cosmetic (:592): the list still holds the
      // pre-cancel record, and THIS screen loads from that cache (:465) -- a
      // stale entry would re-open a cancelled practice with a live cancel button.
      mountCached(practice({ status: 'scheduled' }))
      await flush()
      button('Отменить практику')?.click()
      await flush()

      cancelModalConfirm()?.click()
      await flush()

      expect(toastSuccess).toHaveBeenCalledWith('Практика отменена, возвраты выполнены')
      expect(myPracticesChanged).toHaveBeenCalled()
      expect(push).toHaveBeenCalledWith({ name: 'master-practices' })
    })

    it('a FAILED cancel falls back to the generic message (unmapped code) and never claims the refunds ran', async () => {
      // Telling a master the refunds ran
      // (i18n:masterScreens.editPractice.toast.cancelledRefunded) when the POST
      // failed is the worst
      // outcome on this screen: they walk away believing their students were
      // paid back.
      // B8 (PROMPT №747): 'already_live' is not a real backend code --
      // unmapped, lands on the call site's own fallback (.vue:822).
      vi.mocked(practicesApi.cancelPractice).mockRejectedValue(
        new ApiResponseError(409, 'Практика уже началась', 'already_live'),
      )
      mountCached(practice({ status: 'scheduled' }))
      await flush()
      button('Отменить практику')?.click()
      await flush()

      cancelModalConfirm()?.click()
      await flush()

      expect(toastError).toHaveBeenCalledWith('Не удалось отменить')
      expect(toastSuccess).not.toHaveBeenCalled()
      expect(push).not.toHaveBeenCalled()
      expect(myPracticesChanged).not.toHaveBeenCalled()
    })

    it('falls back to a generic message on a non-API error', async () => {
      vi.mocked(practicesApi.cancelPractice).mockRejectedValue(new TypeError('boom'))
      mountCached(practice({ status: 'scheduled' }))
      await flush()
      button('Отменить практику')?.click()
      await flush()

      cancelModalConfirm()?.click()
      await flush()

      expect(toastError).toHaveBeenCalledWith('Не удалось отменить')
      expect(push).not.toHaveBeenCalled()
    })

    it('does NOT refund twice when confirm is hit twice in flight', async () => {
      // The `cancelling` re-entry guard (:585). A second POST here is a second
      // refund run against the same bookings.
      let resolve!: (v: PracticeResponse) => void
      vi.mocked(practicesApi.cancelPractice).mockReturnValue(
        new Promise((r) => {
          resolve = r
        }),
      )
      mountCached(practice({ status: 'scheduled' }))
      await flush()
      button('Отменить практику')?.click()
      await flush()

      cancelModalConfirm()?.click()
      await nextTick()
      cancelModalConfirm()?.click()
      await nextTick()

      expect(practicesApi.cancelPractice).toHaveBeenCalledTimes(1)

      resolve(practice({ status: 'cancelled' }))
      await flush()
    })
  })

  describe('deleting a draft: «нельзя отменить»', () => {
    it('«Удалить черновик» does NOT delete -- it only opens the confirm', async () => {
      mountCached(practice({ status: 'draft' }))
      await flush()

      button('Удалить черновик')?.click()
      await flush()

      expect(practicesApi.deletePractice).not.toHaveBeenCalled()
      expect(confirmDialogConfirm('Удалить')).toBeDefined()
    })

    it('the confirm says the action cannot be undone', async () => {
      // :603. The screen makes this promise to the master; it is the only warning
      // between them and an irreversible soft-delete.
      mountCached(practice({ status: 'draft' }))
      await flush()

      button('Удалить черновик')?.click()
      await flush()

      expect(document.body.querySelector('.v-confirm__text')?.textContent).toBe(
        'Удалить черновик? Это действие нельзя отменить.',
      )
    })

    it('«Отмена» in the confirm deletes nothing', async () => {
      mountCached(practice({ status: 'draft' }))
      await flush()
      button('Удалить черновик')?.click()
      await flush()

      confirmDialogConfirm('Отмена')?.click()
      await flush()

      expect(practicesApi.deletePractice).not.toHaveBeenCalled()
    })

    it('confirming deletes THIS draft by id, invalidates the cache and leaves', async () => {
      mountCached(practice({ id: 'p7', status: 'draft' }))
      await flush()
      button('Удалить черновик')?.click()
      await flush()

      confirmDialogConfirm('Удалить')?.click()
      await flush()

      expect(practicesApi.deletePractice).toHaveBeenCalledTimes(1)
      expect(practicesApi.deletePractice).toHaveBeenCalledWith('p7')
      expect(toastSuccess).toHaveBeenCalledWith('Черновик удалён')
      expect(myPracticesChanged).toHaveBeenCalled()
      expect(push).toHaveBeenCalledWith({ name: 'master-practices' })
    })

    it('a FAILED delete falls back to the generic message (unmapped code) and never claims it is gone', async () => {
      // B8 (PROMPT №747): 'not_draft' is not a real backend code --
      // unmapped, lands on the call site's own fallback (.vue:848).
      vi.mocked(practicesApi.deletePractice).mockRejectedValue(
        new ApiResponseError(409, 'Черновик уже опубликован', 'not_draft'),
      )
      mountCached(practice({ status: 'draft' }))
      await flush()
      button('Удалить черновик')?.click()
      await flush()

      confirmDialogConfirm('Удалить')?.click()
      await flush()

      expect(toastError).toHaveBeenCalledWith('Не удалось удалить')
      expect(toastSuccess).not.toHaveBeenCalled()
      expect(push).not.toHaveBeenCalled()
    })

    it('falls back to a generic message on a non-API error', async () => {
      vi.mocked(practicesApi.deletePractice).mockRejectedValue(new TypeError('boom'))
      mountCached(practice({ status: 'draft' }))
      await flush()
      button('Удалить черновик')?.click()
      await flush()

      confirmDialogConfirm('Удалить')?.click()
      await flush()

      expect(toastError).toHaveBeenCalledWith('Не удалось удалить')
    })

    it('does NOT delete twice when confirm is hit twice in flight', async () => {
      // The confirmDialog.loading re-entry guard (:612).
      let resolve!: () => void
      vi.mocked(practicesApi.deletePractice).mockReturnValue(
        new Promise<void>((r) => {
          resolve = r
        }),
      )
      mountCached(practice({ status: 'draft' }))
      await flush()
      button('Удалить черновик')?.click()
      await flush()

      confirmDialogConfirm('Удалить')?.click()
      await nextTick()
      confirmDialogConfirm('Удалить')?.click()
      await nextTick()

      expect(practicesApi.deletePractice).toHaveBeenCalledTimes(1)

      resolve()
      await flush()
    })
  })

  describe('publishing a draft', () => {
    async function pressPublish(): Promise<void> {
      button('Опубликовать практику')?.click()
      await flush()
    }

    /** Press a button of the question Publish asks over unsaved edits. */
    async function answer(label: string): Promise<void> {
      const choice = confirmDialogConfirm(label)
      expect(choice, `the question offers «${label}»`).toBeDefined()
      choice?.click()
      await flush()
    }

    /** A draft whose title is typed over and not saved. */
    async function mountEditedDraft(): Promise<void> {
      mountCached(practice({ id: 'p7', status: 'draft' }))
      await flush()
      await editTitle()
    }

    it('with nothing unsaved, PATCHes status=scheduled and nothing else, asking nothing', async () => {
      mountCached(practice({ id: 'p7', status: 'draft' }))
      await flush()

      await pressPublish()

      expect(modalShown()).toBe(false)
      expect(practicesApi.updatePractice).toHaveBeenCalledWith('p7', { status: 'scheduled' })
      expect(toastSuccess).toHaveBeenCalledWith('Практика опубликована!')
      expect(myPracticesChanged).toHaveBeenCalled()
      expect(push).toHaveBeenCalledWith({ name: 'master-practices' })
    })

    it('FE-527: an unsaved edit is neither sent nor dropped until the master answers', async () => {
      // Publish must not smuggle the form into the PATCH (an edit nobody
      // confirmed), and must not publish the stored record over it either.
      await mountEditedDraft()

      await pressPublish()

      expect(practicesApi.updatePractice).not.toHaveBeenCalled()
      expect(push).not.toHaveBeenCalled()
      expect(document.body.textContent).toContain('Есть несохранённые изменения')

      await answer('Отмена')

      expect(modalShown()).toBe(false)
      expect(practicesApi.updatePractice).not.toHaveBeenCalled()
      expect(push).not.toHaveBeenCalled()
      expect(titleField()?.value).toBe('Новое имя')
    })

    it('«Save and publish» sends the edit and the status in one PATCH, then leaves', async () => {
      await mountEditedDraft()
      await pressPublish()

      await answer('Сохранить и опубликовать')

      expect(practicesApi.updatePractice).toHaveBeenCalledTimes(1)
      expect(sentBody()).toEqual({ title: 'Новое имя', status: 'scheduled' })
      expect(toastSuccess).toHaveBeenCalledExactlyOnceWith('Практика опубликована!')
      expect(myPracticesChanged).toHaveBeenCalled()
      expect(push).toHaveBeenCalledWith({ name: 'master-practices' })
    })

    it('a refused save publishes nothing, and the next plain Save does not publish either', async () => {
      // One request carries both: there is no status-only call to follow a
      // refusal, and Publish's wish does not stick to the Save button.
      vi.mocked(practicesApi.updatePractice).mockRejectedValueOnce(
        new ApiResponseError(422, 'refused', 'unmapped_code'),
      )
      await mountEditedDraft()
      await pressPublish()

      await answer('Сохранить и опубликовать')

      expect(practicesApi.updatePractice).toHaveBeenCalledTimes(1)
      expect(toastError).toHaveBeenCalledWith('Не удалось опубликовать')
      expect(toastSuccess).not.toHaveBeenCalled()
      expect(push).not.toHaveBeenCalled()
      expect(titleField()?.value).toBe('Новое имя')

      button('Сохранить')?.click()
      await flush()

      expect(vi.mocked(practicesApi.updatePractice).mock.calls[1]?.[1]).toEqual({
        title: 'Новое имя',
      })
      expect(push).not.toHaveBeenCalled()
    })

    it('an edit that does not validate is not published: the field says why', async () => {
      mountCached(practice({ status: 'draft' }))
      await flush()
      await editTitle('')
      await pressPublish()

      await answer('Сохранить и опубликовать')

      expect(modalShown()).toBe(false)
      expect(openErrors()).toContain(t('masterScreens.createPractice.validation.enterTitle'))
      expect(practicesApi.updatePractice).not.toHaveBeenCalled()
      expect(push).not.toHaveBeenCalled()
    })

    it('a changed audience alone is an unsaved edit too', async () => {
      mountCached(practice({ status: 'draft', audience_kind: 'public' }))
      await flush()
      button('Все мои ученики')?.click()
      await flush()

      await pressPublish()
      expect(practicesApi.updatePractice).not.toHaveBeenCalled()

      await answer('Сохранить и опубликовать')

      expect(sentBody()).toEqual({ audience_kind: 'students', group_ids: [], status: 'scheduled' })
    })

    it('a FAILED publish falls back to the generic message (unmapped code) and stays put', async () => {
      // B8 (PROMPT №747): 'past_date' is not a real backend code -- unmapped,
      // lands on the call site's own fallback (.vue:798).
      vi.mocked(practicesApi.updatePractice).mockRejectedValue(
        new ApiResponseError(422, 'Дата практики в прошлом', 'past_date'),
      )
      mountCached(practice({ status: 'draft' }))
      await flush()

      button('Опубликовать практику')?.click()
      await flush()

      expect(toastError).toHaveBeenCalledWith('Не удалось опубликовать')
      expect(toastSuccess).not.toHaveBeenCalled()
      expect(push).not.toHaveBeenCalled()
    })
  })

  describe('validation gates (nothing reaches the API)', () => {
    it('refuses an empty title', async () => {
      mountCached(practice())
      await flush()
      typeInto(titleField(), '')
      await flush()

      button('Сохранить')?.click()
      await flush()

      expect(practicesApi.updatePractice).not.toHaveBeenCalled()
      expect(text()).toContain('Введите название')
    })

    it('refuses a whitespace-only title', async () => {
      // `form.title.trim()` (:491). «   » is not a name students can find.
      mountCached(practice())
      await flush()
      typeInto(titleField(), '   ')
      await flush()

      button('Сохранить')?.click()
      await flush()

      expect(practicesApi.updatePractice).not.toHaveBeenCalled()
      expect(text()).toContain('Введите название')
    })

    it('after a refused Save a fixed field loses its own error at once (FE-157)', async () => {
      // The shared validation (usePracticeForm) brings create's rule here: a
      // field the master fixed clears its error without another Save.
      mountCached(practice())
      await flush()
      typeInto(titleField(), '')
      await flush()
      button('Сохранить')?.click()
      await flush()
      expect(host?.querySelector('.v-input--error')).not.toBeNull()

      typeInto(titleField(), 'Новое имя')
      await flush()

      expect(host?.querySelector('.v-input--error')).toBeNull()
      expect(practicesApi.updatePractice).not.toHaveBeenCalled()
    })

    // T-35: "refuses a non-https link of a call" lived here. It guarded the manual
    // link field, which no longer exists -- there is nothing left on this
    // form for a master to type a link into, so the https validator went with
    // it. Not lost coverage: the value it protected cannot be entered.

    it('refuses a zero or negative seat count', async () => {
      // :499-505. A practice capped at 0 is one nobody can book.
      mountCached(practice())
      await flush()
      typeInto(field('[data-testid="practice-places"]'), '0')
      await flush()

      button('Сохранить')?.click()
      await flush()

      expect(practicesApi.updatePractice).not.toHaveBeenCalled()
      expect(text()).toContain('Введите положительное число или оставьте пустым')
    })

    it('an EMPTY seat count is allowed -- empty means uncapped, not invalid', async () => {
      // The `if (form.max_participants_raw)` guard (:499) skips the check
      // entirely when blank, and save sends null (:545).
      mountCached(practice())
      await flush()
      typeInto(field('[data-testid="practice-places"]'), '')
      await flush()

      button('Сохранить')?.click()
      await flush()

      expect(practicesApi.updatePractice).toHaveBeenCalledTimes(1)
      expect(sentBody().max_participants).toBeNull()
    })
  })

  // FE-436: the server checks only the values an edit sends, so the screen
  // does the same: a practice made under other bounds stays editable.
  describe('the bounds the instance sets', () => {
    beforeEach(() => {
      applyAppSettings({
        ...APP_SETTINGS_START,
        practice_max_duration_minutes: 60,
        practice_max_participants_limit: 20,
      })
    })

    it('saves a title of a practice that is outside them', async () => {
      mountCached(practice({ duration_minutes: 90, max_participants: 30 }))
      await flush()
      expect(offered('Длительность')).toContain('90 минут')
      await editTitle()

      button('Сохранить')?.click()
      await flush()

      expect(sentBody()).toEqual({ title: 'Новое имя' })
    })

    it('refuses a changed number of participants above the limit', async () => {
      mountCached(practice())
      await flush()
      typeInto(field('[data-testid="practice-places"]'), '21')
      await flush()

      button('Сохранить')?.click()
      await flush()

      expect(practicesApi.updatePractice).not.toHaveBeenCalled()
      expect(openErrors()).toContain('Не больше 20 участников')
    })
  })

  describe('saving: the PATCH body', () => {
    it('an edit of the title alone leaves price, schedule and audience out of the body', async () => {
      // MONEY. A PATCH built from the
      // whole form used to write the price it had loaded back on every Save --
      // a stale price over a concurrent change, for students already paid up.
      // Now only what the master touched travels.
      mountCached(practice({ price_cents: 2599, is_free: false }))
      await flush()
      await editTitle()

      button('Сохранить')?.click()
      await flush()

      expect(sentBody()).toEqual({ title: 'Новое имя' })
    })

    // FE-556: the form dims while a save is in flight only; a locked practice is never dimmed.
    it('dims the form for the moment of a save', async () => {
      mountCached(practice())
      await flush()
      await editTitle()
      let answer: (saved: PracticeResponse) => void = () => {}
      vi.mocked(practicesApi.updatePractice).mockReturnValueOnce(
        new Promise((resolve) => {
          answer = resolve
        }),
      )
      const dimmed = (): boolean | undefined =>
        host
          ?.querySelector('.edit-practice__fieldset')
          ?.classList.contains('edit-practice__fieldset--saving')

      expect(dimmed()).toBe(false)
      button('Сохранить')?.click()
      await flush()
      expect(dimmed()).toBe(true)

      answer(practice({ title: 'Новое имя' }))
      await flush()
      expect(dimmed()).toBe(false)
    })

    it('a second Save diffs against what the first one saved, not against the load', async () => {
      mountCached(practice({ title: 'Йога утром' }))
      await flush()
      await editTitle('Новое имя')
      button('Сохранить')?.click()
      await flush()

      // Back to the loaded title: the server holds the first save's title
      // now, so this IS a change and must reach the server.
      await editTitle('Йога утром')
      button('Сохранить')?.click()
      await flush()

      const calls = vi.mocked(practicesApi.updatePractice).mock.calls
      expect(calls).toHaveLength(2)
      expect(calls[1]?.[1]).toEqual({ title: 'Йога утром' })
    })

    it('after a save, an edit of another field does not resend the saved one', async () => {
      mountCached(practice({ contraindications: null }))
      await flush()
      await editTitle('Новое имя')
      button('Сохранить')?.click()
      await flush()

      typeInto(field('textarea[placeholder*="Беременность"]'), 'Беременность')
      await flush()
      button('Сохранить')?.click()
      await flush()

      const calls = vi.mocked(practicesApi.updatePractice).mock.calls
      expect(calls).toHaveLength(2)
      expect(calls[1]?.[1]).toEqual({ contraindications: 'Беременность' })
    })

    it('an untouched Save sends no request at all and still reports saved', async () => {
      // Round-trip safety: populate -> save of an unchanged form must be a
      // no-op, not a rewrite of the schedule/price/audience from form strings.
      mountCached(practice())
      await flush()

      button('Сохранить')?.click()
      await flush()

      expect(practicesApi.updatePractice).not.toHaveBeenCalled()
      expect(toastSuccess).toHaveBeenCalledWith('Сохранено')
    })

    it('trims the title and nulls out an emptied optional field', async () => {
      // `|| null` (:538-546) -- an empty string is not "no contraindications",
      // and the backend distinguishes them.
      //
      // T-35: this used to empty the field of a manual link and assert it came
      // back null. That field is gone from the form with its column, so the
      // same rule is pinned on contraindications instead -- the behaviour
      // under test was never about the link, it was about empty-string vs null.
      mountCached(practice({ contraindications: 'Беременность' }))
      await flush()
      typeInto(titleField(), '  Новое имя  ')
      await flush()

      typeInto(field('textarea[placeholder*="Беременность"]'), '')
      await flush()

      button('Сохранить')?.click()
      await flush()

      expect(sentBody().title).toBe('Новое имя')
      expect(sentBody().contraindications).toBeNull()
    })

    it("sends a changed duration as a NUMBER, not the select's string", async () => {
      // form.duration_minutes is a string from VSelect; shipping "50" to a
      // backend expecting an int is a 422. 50 is the Goodo consultation
      // (FE-399): choose() throws if not offered.
      mountCached(practice({ duration_minutes: 90 }))
      await flush()
      choose(selectByLabel('Длительность'), '50')
      await flush()

      button('Сохранить')?.click()
      await flush()

      expect(sentBody()).toEqual({ duration_minutes: 50 })
    })

    it('on success: reports it and invalidates the list cache', async () => {
      mountCached(practice())
      await flush()
      await editTitle()

      button('Сохранить')?.click()
      await flush()

      expect(toastSuccess).toHaveBeenCalledWith('Сохранено')
      expect(myPracticesChanged).toHaveBeenCalled()
      // Save is not a "leave the screen" action -- unlike publish/cancel/delete.
      expect(push).not.toHaveBeenCalled()
    })

    it('a FAILED save falls back to the generic message (unmapped code) and does NOT claim it saved', async () => {
      // B8 (PROMPT №747): 'has_bookings' is not a real backend code --
      // unmapped, lands on the shared save catch's own fallback (.vue:779,
      // the same catch direction_not_confirmed/style_not_confirmed fall
      // through from).
      vi.mocked(practicesApi.updatePractice).mockRejectedValue(
        new ApiResponseError(422, 'Нельзя перенести практику с бронированиями', 'has_bookings'),
      )
      mountCached(practice())
      await flush()
      await editTitle()

      button('Сохранить')?.click()
      await flush()

      expect(toastError).toHaveBeenCalledWith('Ошибка сохранения')
      expect(toastSuccess).not.toHaveBeenCalled()
    })

    it('falls back to a generic message on a non-API error', async () => {
      vi.mocked(practicesApi.updatePractice).mockRejectedValue(new TypeError('boom'))
      mountCached(practice())
      await flush()
      await editTitle()

      button('Сохранить')?.click()
      await flush()

      expect(toastError).toHaveBeenCalledWith('Ошибка сохранения')
    })

    it('A4 V3: translates direction_not_confirmed into Russian, not the raw backend detail', async () => {
      // Mirrors CreatePracticeView's submit() catch (PROMPT №556, OWNER-2).
      // Before this fix, EVERY rejection on this screen -- including this
      // code -- fell through to the raw e.detail branch, showing the master
      // the backend's raw English, API-shaped message.
      vi.mocked(practicesApi.updatePractice).mockRejectedValue(
        new ApiResponseError(
          400,
          "direction 'yoga' is not among your confirmed methods",
          'direction_not_confirmed',
        ),
      )
      mountCached(practice())
      await flush()
      await editTitle()

      button('Сохранить')?.click()
      await flush()

      expect(toastError).toHaveBeenCalledWith('Это направление ещё не подтверждено в вашем профиле')
      expect(toastError).not.toHaveBeenCalledWith(
        expect.stringContaining('is not among your confirmed methods'),
      )
    })

    it('A4 V3: translates style_not_confirmed into Russian, not the raw backend detail', async () => {
      vi.mocked(practicesApi.updatePractice).mockRejectedValue(
        new ApiResponseError(
          400,
          "style 'kundalini' is not among your confirmed methods",
          'style_not_confirmed',
        ),
      )
      mountCached(practice())
      await flush()
      await editTitle()

      button('Сохранить')?.click()
      await flush()

      expect(toastError).toHaveBeenCalledWith(
        'Этот вид практики ещё не подтверждён в вашем профиле',
      )
    })

    it('does NOT save twice when the button is hit twice in flight', async () => {
      // The `saving` re-entry guard (:515).
      let resolve!: (v: PracticeResponse) => void
      vi.mocked(practicesApi.updatePractice).mockReturnValue(
        new Promise((r) => {
          resolve = r
        }),
      )
      mountCached(practice())
      await flush()
      await editTitle()

      button('Сохранить')?.click()
      await nextTick()
      button('Сохранить')?.click()
      await nextTick()

      expect(practicesApi.updatePractice).toHaveBeenCalledTimes(1)

      resolve(practice())
      await flush()
    })
  })

  describe('free or paid, and the price (FE-420)', () => {
    const LOCKED = 'Цену нельзя изменить, пока есть записи'

    function option(label: string): HTMLButtonElement | undefined {
      return Array.from(
        host?.querySelectorAll<HTMLButtonElement>('button[role="radio"]') ?? [],
      ).find((b) => b.textContent?.trim() === label)
    }
    const priceField = (): HTMLInputElement | null => field('[data-testid="practice-price"]')

    /** A practice nobody has booked: its price may change. */
    const unbooked = (overrides: Partial<PracticeResponse> = {}): PracticeResponse =>
      practice({ current_participants: 0, ...overrides })
    const unbookedFree = (): PracticeResponse => unbooked({ is_free: true, price_cents: 0 })

    async function save(): Promise<void> {
      button('Сохранить')?.click()
      await flush()
    }

    it('shows the stored price and sends a changed one in minor units', async () => {
      mountCached(unbooked())
      await flush()
      expect(option('Платно')?.getAttribute('aria-checked')).toBe('true')
      expect(priceField()?.value).toBe('25.99')

      typeInto(priceField(), '31,5')
      await flush()
      await save()

      expect(sentBody()).toEqual({ is_free: false, price_cents: 3150 })
    })

    it("a free practice made paid starts with the admin's default", async () => {
      vi.mocked(mastersApi.getDefaultPracticePrice).mockResolvedValue({
        currency: 'eur',
        amount_cents: 11_100,
      })
      mountCached(unbookedFree())
      await flush()
      expect(priceField()).toBeNull()

      option('Платно')?.click()
      await flush()
      expect(priceField()?.value).toBe('111')
      await save()

      expect(sentBody()).toEqual({ is_free: false, price_cents: 11_100 })
    })

    it('a paid practice made free sends price 0', async () => {
      mountCached(unbooked())
      await flush()

      option('Бесплатно')?.click()
      await flush()
      await save()

      expect(sentBody()).toEqual({ is_free: true, price_cents: 0 })
    })

    it('there and back again is no change: no request', async () => {
      vi.mocked(mastersApi.getDefaultPracticePrice).mockResolvedValue({
        currency: 'eur',
        amount_cents: 11_100,
      })
      mountCached(unbookedFree())
      await flush()

      option('Платно')?.click()
      await flush()
      option('Бесплатно')?.click()
      await flush()
      await save()

      expect(practicesApi.updatePractice).not.toHaveBeenCalled()
    })

    it('a paid practice with an emptied price is not saved', async () => {
      mountCached(unbooked())
      await flush()

      typeInto(priceField(), '')
      await flush()
      await save()

      expect(practicesApi.updatePractice).not.toHaveBeenCalled()
      expect(openErrors()).toContain('Укажите цену не меньше 1,00\u00a0€')
    })

    it('a price stored below 1.00 does not block a save that leaves it alone', async () => {
      mountCached(unbooked({ price_cents: 50 }))
      await flush()

      await editTitle('Новое имя')
      await save()

      expect(sentBody()).toEqual({ title: 'Новое имя' })
    })

    it('with somebody booked, both controls are off and the screen says why', async () => {
      mountCached(practice())
      await flush()

      expect(priceField()?.disabled).toBe(true)
      expect(option('Бесплатно')?.disabled).toBe(true)
      expect(option('Платно')?.disabled).toBe(true)
      expect(text()).toContain(LOCKED)

      await editTitle()
      await save()
      expect(sentBody()).toEqual({ title: 'Новое имя' })
    })

    it('a booking the server copy reports takes back a price typed over the placeholder', async () => {
      let answer: (p: PracticeResponse) => void = () => {}
      masterState.practices = [unbooked()]
      vi.mocked(practicesApi.getPractice).mockReturnValue(
        new Promise((resolve) => {
          answer = resolve
        }),
      )
      mount()
      await flush()
      typeInto(priceField(), '77')
      await editTitle()

      answer(practice({ current_participants: 2 }))
      await flush()

      expect(priceField()?.value).toBe('25.99')
      expect(priceField()?.disabled).toBe(true)
      expect(titleField()?.value).toBe('Новое имя')
    })

    it('a booking made meanwhile: says so, puts the price back, keeps the other edits', async () => {
      mountCached(unbooked())
      await flush()
      typeInto(priceField(), '77')
      await editTitle()
      vi.mocked(practicesApi.updatePractice).mockRejectedValueOnce(
        new ApiResponseError(400, 'Cannot change price with active bookings', 'active_bookings'),
      )
      vi.mocked(practicesApi.getPractice).mockResolvedValue(practice({ current_participants: 1 }))

      await save()

      expect(toastError).toHaveBeenCalledWith(LOCKED)
      expect(priceField()?.value).toBe('25.99')
      expect(priceField()?.disabled).toBe(true)

      await save()
      expect(vi.mocked(practicesApi.updatePractice).mock.calls[1]?.[1]).toEqual({
        title: 'Новое имя',
      })
    })

    it('another refusal of a price change keeps what was typed and reads as any 400', async () => {
      mountCached(unbooked())
      await flush()
      typeInto(priceField(), '77')
      await flush()
      vi.mocked(practicesApi.updatePractice).mockRejectedValueOnce(
        new ApiResponseError(400, 'Something else', 'bad_request'),
      )
      vi.mocked(practicesApi.getPractice).mockResolvedValue(unbooked())

      await save()

      expect(toastError).toHaveBeenCalledWith('Некорректный запрос')
      expect(priceField()?.value).toBe('77')
    })

    it('a locked screen of a finished practice does not talk about the price', async () => {
      mountCached(practice({ status: 'completed' }))
      await flush()

      expect(text()).not.toContain(LOCKED)
    })

    it('a refused edit that carried no price is not blamed on the bookings', async () => {
      mountCached(practice())
      await flush()
      await editTitle()
      vi.mocked(practicesApi.updatePractice).mockRejectedValueOnce(
        new ApiResponseError(400, 'Something else', 'bad_request'),
      )

      await save()

      expect(toastError).toHaveBeenCalledWith('Некорректный запрос')
      expect(practicesApi.getPractice).toHaveBeenCalledTimes(1)
    })

    it('a failure other than a refusal is not read as a booking', async () => {
      mountCached(unbooked())
      await flush()
      typeInto(priceField(), '77')
      await flush()
      vi.mocked(practicesApi.updatePractice).mockRejectedValueOnce(
        new ApiResponseError(500, 'boom', 'internal_error'),
      )
      vi.mocked(practicesApi.getPractice).mockResolvedValue(practice({ current_participants: 1 }))

      await save()

      expect(toastError).not.toHaveBeenCalledWith(LOCKED)
      expect(priceField()?.value).toBe('77')
      expect(practicesApi.getPractice).toHaveBeenCalledTimes(1)
    })

    // Until BE-404 the refusal came with the generic `bad_request`, whose
    // catalog phrase (errors.bad_request) the toast showed. Its own code
    // `active_bookings` has no phrase in the catalog (a new text is the
    // owner's word), so the toast falls back to the save's own failure text
    // (masterScreens.editPractice.toast.saveFailed).
    it('when the record cannot be read again, the refusal reads as a failed save', async () => {
      mountCached(unbooked())
      await flush()
      typeInto(priceField(), '77')
      await flush()
      vi.mocked(practicesApi.updatePractice).mockRejectedValueOnce(
        new ApiResponseError(400, 'Cannot change price with active bookings', 'active_bookings'),
      )
      vi.mocked(practicesApi.getPractice).mockRejectedValue(new TypeError('offline'))

      await save()

      expect(toastError).toHaveBeenCalledWith('Ошибка сохранения')
      expect(priceField()?.value).toBe('77')
    })

    it('without the option `payments` a free practice cannot be made paid', async () => {
      applyInstanceConfig({ options: { payments: 'false' } })
      mountCached(unbookedFree())
      await flush()

      expect(option('Бесплатно')).toBeDefined()
      expect(option('Платно')).toBeUndefined()
      expect(mastersApi.getDefaultPracticePrice).not.toHaveBeenCalled()
    })

    it('without the option a practice stored paid keeps its price, and may become free', async () => {
      // The backend refuses only BECOMING paid (409 payments_unavailable).
      applyInstanceConfig({ options: { payments: 'false' } })
      mountCached(unbooked())
      await flush()

      expect(priceField()?.value).toBe('25.99')
      option('Бесплатно')?.click()
      await flush()
      expect(option('Платно')).toBeDefined()
      await save()

      expect(sentBody()).toEqual({ is_free: true, price_cents: 0 })
    })
  })

  describe('rescheduling through the real date sheet', () => {
    it("a picked day reaches the PATCH as an instant in the practice's zone", async () => {
      // The form half of Pattern C, driven through the real teleported
      // DatePickerSheet rather than by poking `form.date` -- poking it would
      // assert our own fixture and leave the sheet -> form -> save wiring untested.
      mountCached(practice())
      await flush()

      await pickDay(25)

      expect(host?.querySelector('.practice-schedule-picker__trigger')?.textContent?.trim()).toBe(
        '25 июля 2026',
      )

      button('Сохранить')?.click()
      await flush()

      // 13:00 Moscow on the 25th, not 00:00 and not the runner's zone.
      expect(sentBody().scheduled_at).toBe('2026-07-25T10:00:00.000Z')
    })

    it('refuses to reschedule into the past (W-8)', async () => {
      // :min="todayDate" (:273) -> DatePickerSheet disables earlier cells
      // (DatePickerSheet.vue:203). Frozen at 2026-07-20: the 19th is yesterday.
      mountCached(practice())
      await flush()

      host?.querySelector<HTMLElement>('.practice-schedule-picker__trigger')?.click()
      await flush()

      const cells = Array.from(document.body.querySelectorAll<HTMLButtonElement>('.dps__day'))
      const dayCell = (n: number) =>
        cells.find(
          (b) => !b.classList.contains('dps__day--dim') && b.textContent?.trim() === String(n),
        )

      expect(dayCell(19)?.disabled).toBe(true)
      // Today itself stays selectable -- `ymd < min` is strict.
      expect(dayCell(20)?.disabled).toBe(false)
      expect(dayCell(21)?.disabled).toBe(false)
    })

    it('a start moved into the past today is refused with the future-date error (FE-157)', async () => {
      // The sheet allows today, so the day alone cannot stop it: frozen at
      // 12:00Z = 15:00 Moscow, the practice's 13:00 on the 20th is two hours
      // gone. The backend refuses a past scheduled_at with a 422
      // (UpdatePracticeRequest.scheduled_at_must_be_future); the shared
      // validation now explains it on the field, as create always did.
      mountCached(practice())
      await flush()

      await pickDay(20)
      button('Сохранить')?.click()
      await flush()

      expect(practicesApi.updatePractice).not.toHaveBeenCalled()
      expect(text()).toContain('Дата должна быть в будущем')
      expect(host?.querySelector('.practice-schedule-picker__trigger--error')).not.toBeNull()
    })

    it('a practice that has already started stays editable while its start is untouched (FE-157)', async () => {
      // update_practice refuses only a deleted practice, and the past-start
      // check runs only when scheduled_at is in the PATCH -- so the future
      // check must not block a title fix on a running practice.
      mountCached(practice({ status: 'live', scheduled_at: '2026-07-20T11:30:00Z' }))
      await flush()

      await editTitle()
      button('Сохранить')?.click()
      await flush()

      expect(sentBody()).toEqual({ title: 'Новое имя' })
      expect(text()).not.toContain('Дата должна быть в будущем')
    })
  })

  describe('FE-385: a late cancellation or move of a booked practice', () => {
    const MOVE = 'masterScreens.lateChange.move'
    const WORD = { agreed_with_client: true, reason: 'Заболел' }
    // 22:00Z = 01:00 on the 21st in Moscow, 10 hours from NOW.
    const near = (overrides: Partial<PracticeResponse> = {}): PracticeResponse =>
      practice({ scheduled_at: '2026-07-20T22:00:00Z', current_participants: 1, ...overrides })

    async function saveOnDay(day: number): Promise<void> {
      await flush()
      await pickDay(day)
      button('Сохранить')?.click()
      await flush()
    }

    it('10 hours before: the cancellation waits for the word and carries it', async () => {
      askForReason()
      mountCached(near())
      await flush()
      button('Отменить практику')?.click()
      await flush()

      expect(cancelModalConfirm()?.disabled).toBe(true)
      await answerLate('Заболел')
      cancelModalConfirm()?.click()
      await flush()

      expect(practicesApi.cancelPractice).toHaveBeenCalledExactlyOnceWith('p1', 'this', WORD)
    })

    it('a cancellation the server refuses keeps the modal and asks there', async () => {
      vi.mocked(practicesApi.cancelPractice).mockRejectedValueOnce(needsReason())
      mountCached(near({ current_participants: 0 }))
      await flush()
      button('Отменить практику')?.click()
      await flush()
      cancelModalConfirm()?.click()
      await flush()

      expect(toastError).not.toHaveBeenCalled()
      expect(push).not.toHaveBeenCalled()
      expect(cancelModalConfirm()?.disabled).toBe(true)
      expect(lateReasonField()).not.toBeNull()
    })

    it('a refusal that comes after the modal was closed opens it again', async () => {
      let refuse!: (e: ApiResponseError) => void
      vi.mocked(practicesApi.cancelPractice).mockReturnValueOnce(
        new Promise((_, reject) => {
          refuse = reject
        }),
      )
      mountCached(near({ current_participants: 0 }))
      await flush()
      button('Отменить практику')?.click()
      await flush()
      cancelModalConfirm()?.click()
      await flush()
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
      await flush()
      expect(modalShown()).toBe(false)

      refuse(needsReason())
      await flush()

      expect(modalShown()).toBe(true)
      expect(lateReasonField()).not.toBeNull()
    })

    it('10 hours before: a move is saved only with the word', async () => {
      askForReason()
      mountCached(near())
      await saveOnDay(25)

      expect(practicesApi.updatePractice).not.toHaveBeenCalled()
      expect(moveButton(MOVE)?.disabled).toBe(true)

      await answerLate('Заболел')
      moveButton(MOVE)?.click()
      await flush()

      expect(practicesApi.updatePractice).toHaveBeenCalledTimes(1)
      expect(sentBody()).toEqual({ scheduled_at: '2026-07-24T22:00:00.000Z', late_change: WORD })
      expect(toastSuccess).toHaveBeenCalledWith('Сохранено')
      expect(modalShown()).toBe(false)
    })

    it('a far start moved closer than the deadline is a late move too', async () => {
      askForReason()
      // 13:00 Moscow on the 22nd -> on the 21st: 22 hours from NOW.
      mountCached(practice())
      await saveOnDay(21)

      expect(practicesApi.updatePractice).not.toHaveBeenCalled()
      expect(moveButton(MOVE)).toBeDefined()
    })

    it('leaving the question saves nothing and keeps the new date in the form', async () => {
      askForReason()
      mountCached(near())
      await saveOnDay(25)
      expect(modalShown()).toBe(true)
      moveButton('Отмена')?.click()
      await flush()

      expect(modalShown()).toBe(false)
      expect(practicesApi.updatePractice).not.toHaveBeenCalled()
      expect(host?.querySelector('.practice-schedule-picker__trigger')?.textContent).toContain(
        '25 июля 2026',
      )
    })

    it('an edit that moves nothing is saved without a question', async () => {
      askForReason()
      mountCached(near())
      await flush()
      await editTitle()
      button('Сохранить')?.click()
      await flush()

      expect(sentBody()).toEqual({ title: 'Новое имя' })
    })

    it('where the rule is off a late move is saved as before', async () => {
      mountCached(near())
      await saveOnDay(25)

      expect(sentBody()).toEqual({ scheduled_at: '2026-07-24T22:00:00.000Z' })
    })

    it('a move the server refuses opens the question, and the answer saves it', async () => {
      vi.mocked(practicesApi.updatePractice).mockRejectedValueOnce(needsReason())
      mountCached(near({ current_participants: 0 }))
      await saveOnDay(25)

      expect(toastError).not.toHaveBeenCalled()
      await answerLate('Заболел')
      moveButton(MOVE)?.click()
      await flush()

      expect(practicesApi.updatePractice).toHaveBeenLastCalledWith('p1', {
        scheduled_at: '2026-07-24T22:00:00.000Z',
        late_change: WORD,
      })
    })

    it('comes after the warning about the audience, not instead of it', async () => {
      askForReason()
      vi.mocked(practicesApi.previewAudienceChange).mockResolvedValue({ stranded_count: 1 })
      mountCached(near())
      await flush()
      button('Все мои ученики')?.click()
      await saveOnDay(25)
      expect(moveButton(MOVE)).toBeUndefined()

      confirmDialogConfirm('Сохранить всё равно')?.click()
      await flush()
      expect(practicesApi.updatePractice).not.toHaveBeenCalled()
      expect(moveButton(MOVE)).toBeDefined()
    })
  })

  describe('navigation', () => {
    it('back POPS to the detail screen when there is history (the back-loop fix)', async () => {
      // :327-331. Pushing a fresh detail entry instead of popping grew the stack
      // and ping-ponged edit<->detail (operator 2026-06-24). NB: onBack reads
      // window.history.state at CLICK time, not during setup, so
      // seeding it after mount is fine here.
      mountCached(practice({ id: 'p7' }))
      await flush()
      window.history.replaceState({ back: '/master/practices/p7' }, '')

      host?.querySelector<HTMLElement>('.v-back')?.click()
      await flush()

      expect(back).toHaveBeenCalledTimes(1)
      expect(push).not.toHaveBeenCalled()
    })

    it('back on a COLD deep-link pushes the detail route instead of dead-ending', async () => {
      // No history to pop (a fresh Mini App open on this URL): router.back()
      // would leave the master staring at nothing.
      mountCached(practice({ id: 'p7' }))
      await flush()

      host?.querySelector<HTMLElement>('.v-back')?.click()
      await flush()

      expect(push).toHaveBeenCalledWith({
        name: 'master-practice-detail',
        params: { id: 'p7' },
      })
      expect(back).not.toHaveBeenCalled()
    })
  })

  describe('«Для кого практика» (P5 port, PROMPT №606)', () => {
    it('an untouched audience is NOT sent (a child occurrence would be refused it)', async () => {
      mountCached(practice({ audience_kind: 'public' }))
      await flush()
      await editTitle()

      button('Сохранить')?.click()
      await flush()

      expect(sentBody()).not.toHaveProperty('audience_kind')
      expect(sentBody()).not.toHaveProperty('group_ids')
    })

    it('pre-selects the chips of a groups-audience practice by resolving names -> ids', async () => {
      // audience_group_names is what PracticeResponse actually carries (see
      // populateForm's resolveAudienceGroupIds) -- no id list exists on the
      // response, so this is the one path that proves the name->id
      // resolution itself, not just that the radio renders.
      vi.mocked(groupsApi.getGroups).mockResolvedValue({
        items: [
          { id: 'g1', kind: 'custom', name: 'VIP', members_count: 3, description: null },
          { id: 'g2', kind: 'custom', name: 'Утро', members_count: 1, description: null },
        ],
      })
      mountCached(practice({ audience_kind: 'groups', audience_group_names: ['Утро'] }))
      await flush()

      const chip = Array.from(host?.querySelectorAll<HTMLElement>('.v-chip') ?? []).find((c) =>
        c.textContent?.includes('Утро'),
      )
      expect(chip?.classList.contains('v-chip--active')).toBe(true)
      const otherChip = Array.from(host?.querySelectorAll<HTMLElement>('.v-chip') ?? []).find((c) =>
        c.textContent?.includes('VIP'),
      )
      expect(otherChip?.classList.contains('v-chip--active')).toBe(false)

      // Adding a second group changes the audience: the PAIR is sent whole.
      Array.from(host?.querySelectorAll<HTMLElement>('.v-chip') ?? [])
        .find((c) => c.textContent?.includes('VIP'))
        ?.click()
      await flush()
      button('Сохранить')?.click()
      await flush()

      expect(sentBody().audience_kind).toBe('groups')
      expect([...(sentBody().group_ids ?? [])].sort()).toEqual(['g1', 'g2'])
    })

    it('a failed groups request is a toast and an error with «Повторить» in the groups area, not «no groups»; Retry brings the groups and re-resolves the saved selection (FE-256)', async () => {
      vi.mocked(groupsApi.getGroups).mockRejectedValueOnce(new Error('boom'))
      mountCached(practice({ audience_kind: 'groups', audience_group_names: ['Утро'] }))
      await flush()

      expect(toastError).toHaveBeenCalledWith('Не удалось загрузить группы')
      expect(text()).toContain('Ошибка загрузки')
      expect(text()).not.toContain('Пока нет ни одной группы')

      vi.mocked(groupsApi.getGroups).mockResolvedValue({
        items: [
          { id: 'g1', kind: 'custom', name: 'VIP', members_count: 3, description: null },
          { id: 'g2', kind: 'custom', name: 'Утро', members_count: 1, description: null },
        ],
      })
      button('Повторить')?.click()
      await flush()

      expect(text()).not.toContain('Ошибка загрузки')
      const chip = (name: string): HTMLElement | undefined =>
        Array.from(host?.querySelectorAll<HTMLElement>('.v-chip') ?? []).find((c) =>
          c.textContent?.includes(name),
        )
      // The saved group is pre-selected once the retry lands: the ids are resolved
      // again, not left empty from the failed first read.
      expect(chip('Утро')?.classList.contains('v-chip--active')).toBe(true)
      expect(chip('VIP')?.classList.contains('v-chip--active')).toBe(false)
    })

    it('an EMPTY groups answer for a groups practice is «no groups», not an error (FE-256)', async () => {
      mountCached(practice({ audience_kind: 'groups', audience_group_names: ['Утро'] }))
      await flush()

      expect(text()).toContain('Пока нет ни одной группы')
      expect(text()).not.toContain('Ошибка загрузки')
    })

    it('a failed groups read does not block saving an unrelated edit of a groups practice; the PATCH carries no audience (FE-256)', async () => {
      vi.mocked(groupsApi.getGroups).mockRejectedValue(new Error('boom'))
      mountCached(practice({ audience_kind: 'groups', audience_group_names: ['Утро'] }))
      await flush()

      await editTitle('Новое имя')
      button('Сохранить')?.click()
      await flush()

      expect(text()).not.toContain('Выберите хотя бы одну группу')
      expect(practicesApi.previewAudienceChange).not.toHaveBeenCalled()
      expect(practicesApi.updatePractice).toHaveBeenCalledTimes(1)
      expect(sentBody()).toEqual({ title: 'Новое имя' })
    })

    it('a failed groups read still refuses a switch TO «Конкретные группы»: nothing can be picked (FE-256)', async () => {
      vi.mocked(groupsApi.getGroups).mockRejectedValue(new Error('boom'))
      mountCached(practice({ audience_kind: 'public' }))
      await flush()

      button('Конкретные группы')?.click()
      await flush()
      button('Сохранить')?.click()
      await flush()

      expect(practicesApi.updatePractice).not.toHaveBeenCalled()
      expect(text()).toContain('Выберите хотя бы одну группу')
    })

    it('the group multi-select renders ONLY for «Конкретные группы»', async () => {
      vi.mocked(groupsApi.getGroups).mockResolvedValue({
        items: [{ id: 'g1', kind: 'custom', name: 'VIP', members_count: 3, description: null }],
      })
      mountCached(practice({ audience_kind: 'public' }))
      await flush()

      expect(text()).not.toContain('VIP')

      button('Конкретные группы')?.click()
      await flush()
      expect(text()).toContain('VIP')

      button('Публичная')?.click()
      await flush()
      expect(text()).not.toContain('VIP')
    })

    it('switching to «Конкретные группы» and picking a chip sends its id in group_ids', async () => {
      vi.mocked(groupsApi.getGroups).mockResolvedValue({
        items: [{ id: 'g1', kind: 'custom', name: 'VIP', members_count: 3, description: null }],
      })
      mountCached(practice({ audience_kind: 'public' }))
      await flush()

      button('Конкретные группы')?.click()
      await flush()
      const chip = Array.from(host?.querySelectorAll<HTMLElement>('.v-chip') ?? []).find((c) =>
        c.textContent?.includes('VIP'),
      )
      chip?.click()
      await flush()
      button('Сохранить')?.click()
      await flush()

      expect(sentBody().audience_kind).toBe('groups')
      expect(sentBody().group_ids).toEqual(['g1'])
    })

    it('«Конкретные группы» with nothing picked blocks Save with a field error', async () => {
      vi.mocked(groupsApi.getGroups).mockResolvedValue({
        items: [{ id: 'g1', kind: 'custom', name: 'VIP', members_count: 3, description: null }],
      })
      mountCached(practice({ audience_kind: 'public' }))
      await flush()

      button('Конкретные группы')?.click()
      await flush()
      button('Сохранить')?.click()
      await flush()

      expect(practicesApi.updatePractice).not.toHaveBeenCalled()
      expect(text()).toContain('Выберите хотя бы одну группу')
    })
  })

  describe('audience-narrowing warning (owner Q15, PROMPT №613)', () => {
    it('editing an UNRELATED field never calls previewAudienceChange (audience unchanged)', async () => {
      mountCached(practice({ audience_kind: 'public' }))
      await flush()

      typeInto(host?.querySelector<HTMLInputElement>('input') ?? null, 'Новое название')
      button('Сохранить')?.click()
      await flush()

      expect(practicesApi.previewAudienceChange).not.toHaveBeenCalled()
      expect(practicesApi.updatePractice).toHaveBeenCalledTimes(1)
    })

    it('FE-192: names the students kind as Create does, «Все мои ученики»', async () => {
      mountCached(practice({ audience_kind: 'public' }))
      await flush()

      expect(button('Все мои ученики')).toBeTruthy()
      expect(button('Все ученики')).toBeUndefined()
    })

    it('a stranded count of ZERO saves silently, no dialog', async () => {
      vi.mocked(practicesApi.previewAudienceChange).mockResolvedValue({ stranded_count: 0 })
      mountCached(practice({ audience_kind: 'public' }))
      await flush()

      button('Все мои ученики')?.click()
      await flush()
      button('Сохранить')?.click()
      await flush()

      expect(practicesApi.previewAudienceChange).toHaveBeenCalledWith('p1', {
        audience_kind: 'students',
        group_ids: [],
      })
      expect(document.body.querySelector('.v-confirm__actions')).toBeNull()
      expect(practicesApi.updatePractice).toHaveBeenCalledTimes(1)
    })

    it('a FAILED audience check says so and saves nothing; the form stays editable and a second Save asks again (FE-259)', async () => {
      vi.mocked(practicesApi.previewAudienceChange).mockRejectedValueOnce(new Error('boom'))
      mountCached(practice({ audience_kind: 'public' }))
      await flush()

      button('Все мои ученики')?.click()
      await flush()
      button('Сохранить')?.click()
      await flush()

      expect(toastError).toHaveBeenCalledWith('Не удалось проверить аудиторию')
      expect(practicesApi.updatePractice).not.toHaveBeenCalled()
      expect(document.body.querySelector('.v-confirm__actions')).toBeNull()

      button('Сохранить')?.click()
      await flush()

      expect(practicesApi.previewAudienceChange).toHaveBeenCalledTimes(2)
      expect(practicesApi.updatePractice).toHaveBeenCalledTimes(1)
    })

    it('a stranded count above zero warns with the owner-picked wording (plural, N=3) and does NOT save yet', async () => {
      vi.mocked(practicesApi.previewAudienceChange).mockResolvedValue({ stranded_count: 3 })
      mountCached(practice({ audience_kind: 'public' }))
      await flush()

      button('Все мои ученики')?.click()
      await flush()
      button('Сохранить')?.click()
      await flush()

      expect(practicesApi.updatePractice).not.toHaveBeenCalled()
      expect(document.body.querySelector('.v-confirm__text')?.textContent).toBe(
        '3 записавшихся не попадут на эту практику — они не входят в выбранную аудиторию. ' +
          'Их запись останется, но войти они не смогут. Сохранить?',
      )
    })

    it('a stranded count of exactly 1 uses the SINGULAR noun + agreeing verbs/pronouns (PROMPT №614)', async () => {
      vi.mocked(practicesApi.previewAudienceChange).mockResolvedValue({ stranded_count: 1 })
      mountCached(practice({ audience_kind: 'public' }))
      await flush()

      button('Все мои ученики')?.click()
      await flush()
      button('Сохранить')?.click()
      await flush()

      expect(document.body.querySelector('.v-confirm__text')?.textContent).toBe(
        '1 записавшийся не попадёт на эту практику — он не входит в выбранную аудиторию. ' +
          'Его запись останется, но войти он не сможет. Сохранить?',
      )
    })

    it('confirming the warning proceeds to the actual save', async () => {
      vi.mocked(practicesApi.previewAudienceChange).mockResolvedValue({ stranded_count: 2 })
      mountCached(practice({ audience_kind: 'public' }))
      await flush()

      button('Все мои ученики')?.click()
      await flush()
      button('Сохранить')?.click()
      await flush()

      confirmDialogConfirm('Сохранить всё равно')?.click()
      await flush()

      expect(practicesApi.updatePractice).toHaveBeenCalledTimes(1)
      expect(sentBody().audience_kind).toBe('students')
    })

    it('cancelling the warning does NOT save', async () => {
      vi.mocked(practicesApi.previewAudienceChange).mockResolvedValue({ stranded_count: 2 })
      mountCached(practice({ audience_kind: 'public' }))
      await flush()

      button('Все мои ученики')?.click()
      await flush()
      button('Сохранить')?.click()
      await flush()

      confirmDialogConfirm('Отмена')?.click()
      await flush()

      expect(practicesApi.updatePractice).not.toHaveBeenCalled()
    })
  })

  // NOT COVERED, deliberately -- one limit of this file's seams, stated rather
  // than faked:
  //
  // W-3's anyLoading guard is only PARTLY reachable. The header claims
  // `anyLoading = saving || transitioning || cancelling || deleting`
  // (EditPracticeView.vue:32,356-358), but `deleting` is dead state: it is
  // declared (:341), read by anyLoading (:357) and bound to the delete button's
  // :loading (:226), yet NOTHING ever sets it -- remove() raises
  // confirmDialog.loading instead (:613). So during an in-flight delete
  // anyLoading is false and Save/Publish are still :disabled="false".
  //
  // That is NOT reported as a live bug, because it is not reachable: while the
  // delete runs, VConfirmDialog's overlay is `position: fixed; inset: 0` over the
  // whole viewport (VModal.vue:108-117), so no master can reach the buttons
  // behind it. The delete button's own spinner comes from the dialog's confirm
  // button, which IS wired to confirmDialog.loading. The defect is that the code
  // no longer matches its own documented invariant -- dead state, not a hole.
  //
  // A test for it would have to poke `deleting` directly, which is the form-half
  // mocking Pattern C exists to forbid (velo-idiom Step 3). The guard's three
  // LIVE flags are each proven by the re-entry tests above.
})

// -- Schools audience (i18n:practice.audience.schools; FE-24 / GT P5; BE-74, FE-92) ---
//
// The rulings here evolved. Before BE-74 this block asserted that Edit
// resolves a school practice's chips from NAMES (PracticeResponse carried no
// ids) and saves the ids. BE-74 made the practice belong to exactly ONE
// school, fixed at creation (practice_school_immutable), and put its id on
// the wire. While no public practice of a school existed in this UI (owner
// Q2), its audience was therefore shown as read-only text. FE-92 then put
// the school pair into the CREATE UI (curator-on-behalf), and the PATCH and
// the audience-preview have always accepted exactly that pair
// (check_school_audience's SCHOOL_PRACTICE_AUDIENCES) -- so the KIND of a
// school practice is now EDITABLE here too. What stays fixed: the SCHOOL.
// The picker receives the practice's own school with schoolLocked (no chips),
// the school is shown as text, and the PATCH never carries a school -- a
// second school can never be added, by name or otherwise.

describe('EditPracticeView -- «Школы» audience (FE-24 / GT P5; BE-74, FE-92)', () => {
  const school = (id: string, name: string, curatorId: string) => ({
    id,
    name,
    description: null,
    curator: { user_id: curatorId, display_name: 'Куратор', avatar_url: null },
    masters_count: 1,
    students_count: 0,
    relation: 'master' as const,
  })

  it('a school practice offers the pair of radios, preselected to the saved kind; the school itself is not shown', async () => {
    mountCached(
      practice({
        audience_kind: 'schools',
        school_id: 'sc1',
        school_name: 'Тихая школа',
      }),
    )
    await flush()

    expect(button('Публичная')).toBeTruthy()
    expect(button('Школы')?.getAttribute('aria-checked')).toBe('true')
    // Owner 2026-10-05: no read-only school line in the block at all -- the
    // name renders nowhere, the chips stay suppressed.
    expect(text()).not.toContain('Тихая школа')
    expect(host?.querySelectorAll('.v-chip').length).toBe(0)

    // Kind unchanged -> no stranded-bookers preview (owner Q15 runs on change).
    button('Сохранить')?.click()
    await flush()

    expect(practicesApi.previewAudienceChange).not.toHaveBeenCalled()
    // Untouched: nothing to send. A title edit alone must not drag the
    // audience (or the school) into the body.
    expect(practicesApi.updatePractice).not.toHaveBeenCalled()
    await editTitle()
    button('Сохранить')?.click()
    await flush()
    expect(sentBody()).toEqual({ title: 'Новое имя' })
  })

  it('switching a school practice to «Публичная» previews the change and PATCHes public', async () => {
    mountCached(
      practice({
        audience_kind: 'schools',
        school_id: 'sc1',
        school_name: 'Тихая школа',
      }),
    )
    await flush()

    button('Публичная')?.click()
    await flush()
    button('Сохранить')?.click()
    await flush()

    expect(practicesApi.previewAudienceChange).toHaveBeenCalledTimes(1)
    expect(vi.mocked(practicesApi.previewAudienceChange).mock.calls[0]?.[1]).toEqual({
      audience_kind: 'public',
      group_ids: [],
    })
    expect(sentBody().audience_kind).toBe('public')
    expect(sentBody()).not.toHaveProperty('school_id')
  })

  it('a PUBLIC practice of a school preselects «Публичная» and stays public when saved untouched', async () => {
    mountCached(
      practice({
        audience_kind: 'public',
        school_id: 'sc1',
        school_name: 'Тихая школа',
      }),
    )
    await flush()

    expect(button('Публичная')?.getAttribute('aria-checked')).toBe('true')
    expect(text()).not.toContain('Тихая школа')

    button('Сохранить')?.click()
    await flush()

    expect(practicesApi.previewAudienceChange).not.toHaveBeenCalled()
    expect(practicesApi.updatePractice).not.toHaveBeenCalled()
  })

  it('same-named schools of the master cannot widen a school practice: Edit never asks for schools', async () => {
    vi.mocked(cgApi.getMySchools).mockResolvedValue({
      items: [school('sc_a', 'Дубль', 'u1'), school('sc_b', 'Дубль', 'u2')],
    })
    mountCached(
      practice({
        audience_kind: 'schools',
        school_id: 'sc_a',
        school_name: 'Дубль',
      }),
    )
    await flush()

    expect(cgApi.getMySchools).not.toHaveBeenCalled()
    expect(host?.querySelectorAll('.v-chip').length).toBe(0)

    await editTitle()
    button('Сохранить')?.click()
    await flush()

    const call = vi.mocked(practicesApi.updatePractice).mock.calls[0]
    expect(call?.[1]).not.toHaveProperty('audience_kind')
    expect(call?.[1]).not.toHaveProperty('school_id')
  })

  it('a practice without a school is not offered «Школы», even to a master who has schools', async () => {
    vi.mocked(cgApi.getMySchools).mockResolvedValue({
      items: [school('sc1', 'Тихая школа', 'u1')],
    })
    mountCached(practice({ audience_kind: 'public' }))
    await flush()

    expect(button('Публичная')).toBeTruthy()
    expect(button('Школы')).toBeUndefined()
  })
})

// FE-396 (BE-318): the service kind of a stored practice.
describe('EditPracticeView: a personal practice (FE-444)', () => {
  const personal = (overrides: Partial<PracticeResponse> = {}): PracticeResponse =>
    practice({
      master_id: 'm1',
      practice_type: 'one_on_one',
      audience_kind: 'addressee',
      addressee_user_id: 'u1',
      addressee_name: 'Анна Пример',
      max_participants: 1,
      current_participants: 0,
      ...overrides,
    })

  async function open(p: PracticeResponse): Promise<void> {
    vi.mocked(practicesApi.getPractice).mockResolvedValue(p)
    vi.mocked(practicesApi.updatePractice).mockResolvedValue(p)
    vi.mocked(mastersApi.getStudents)
      .mockReset()
      .mockResolvedValue({
        items: [
          { id: 'u1', name: 'Анна Пример' },
          { id: 'u2', name: 'Борис Образец' },
        ],
        total: 2,
        limit: 100,
        offset: 0,
      } as never)
    mount()
    await flush()
    await flush()
  }

  it('shows the student picker in place of the audience and the places', async () => {
    await open(personal())

    expect(text()).toContain('Борис Образец')
    expect(host?.querySelector('.pap')).toBeNull()
    expect(text()).not.toContain(t('masterScreens.editPractice.fields.maxParticipants'))
  })

  it('a change of the student is the only thing sent, with no audience preview', async () => {
    await open(personal())
    button('Борис Образец')?.click()
    await flush()

    button(t('ui.save'))?.click()
    await flush()

    expect(sentBody()).toEqual({ addressee_user_id: 'u2' })
    expect(practicesApi.previewAudienceChange).not.toHaveBeenCalled()
  })

  it('a personal practice stored without a student still saves its other fields', async () => {
    await open(personal({ addressee_user_id: null, addressee_name: null }))
    await editTitle()

    button(t('ui.save'))?.click()
    await flush()

    expect(sentBody()).toEqual({ title: 'Новое имя' })
  })

  it.each([
    ['the student is booked', { current_participants: 1 }],
    ['the practice is live', { status: 'live' as const }],
    ['the start of a scheduled practice has passed', { scheduled_at: '2020-01-01T10:00:00Z' }],
  ])('the student cannot be changed once %s, and the screen says why', async (_, over) => {
    await open(personal(over))

    expect(host?.querySelector('[data-testid="addressee-locked-name"]')?.textContent).toContain(
      'Анна Пример',
    )
    expect(text()).toContain(t('masterScreens.personal.locked'))
    expect(mastersApi.getStudents).not.toHaveBeenCalled()
  })

  it('the picker reads the students once the fresh record unlocks it', async () => {
    let answer: (p: PracticeResponse) => void = () => undefined
    masterState.practices = [personal({ current_participants: 1 })]
    routeParams.id = 'p1'
    vi.mocked(practicesApi.getPractice).mockReturnValue(
      new Promise<PracticeResponse>((resolve) => {
        answer = resolve
      }),
    )
    vi.mocked(mastersApi.getStudents)
      .mockReset()
      .mockResolvedValue({
        items: [{ id: 'u2', name: 'Борис Образец' }],
        total: 1,
        limit: 100,
        offset: 0,
      } as never)
    mount()
    await flush()
    expect(mastersApi.getStudents).not.toHaveBeenCalled()

    answer(personal())
    await flush()
    await flush()

    expect(text()).toContain('Борис Образец')
  })

  it('another manager (a curator) sees the name and is not offered their own students', async () => {
    await open(personal({ master_id: 'someone_else' }))

    expect(host?.querySelector('[data-testid="addressee-locked-name"]')?.textContent).toContain(
      'Анна Пример',
    )
    expect(text()).not.toContain('Борис Образец')
    expect(text()).not.toContain(t('masterScreens.personal.locked'))
  })

  it('a booking that landed meanwhile reads as the server refusal in words', async () => {
    await open(personal())
    vi.mocked(practicesApi.updatePractice).mockRejectedValue(
      new ApiResponseError(409, 'raw', 'addressee_locked'),
    )
    button('Борис Образец')?.click()
    await flush()

    button(t('ui.save'))?.click()
    await flush()

    expect(toastError).toHaveBeenCalledWith(t('errors.addressee_locked'))
  })
})

describe('EditPracticeView: service kind', () => {
  const field = (): HTMLSelectElement | undefined => selectByLabel('Вид услуги')
  const WEBINAR = serviceKind('webinar', 'Вебинар')
  const CONSULTATION = serviceKind('consultation', 'Консультация', 2)

  it('an instance without kinds shows no field, whatever the practice holds', async () => {
    mountCached(practice({ service_kind: 'old' }))
    await flush()

    expect(field()).toBeUndefined()
  })

  it('shows the stored kind picked among the active ones; saving another field does not send it', async () => {
    kindsState.kinds = [WEBINAR, CONSULTATION]
    mountCached(practice({ service_kind: 'webinar' }))
    await flush()

    expect(offered('Вид услуги')).toEqual(['Вебинар', 'Консультация'])
    expect(field()?.value).toBe('webinar')
    await editTitle()
    button('Сохранить')?.click()
    await flush()

    expect(sentBody()).toEqual({ title: 'Новое имя' })
  })

  it('a changed kind is the only thing sent when it is the only change', async () => {
    kindsState.kinds = [WEBINAR, CONSULTATION]
    mountCached(practice({ service_kind: 'webinar' }))
    await flush()

    choose(field(), 'consultation')
    await flush()
    button('Сохранить')?.click()
    await flush()

    expect(sentBody()).toEqual({ service_kind: 'consultation' })
  })

  it('picking a one-to-one kind leaves the stored places alone (FE-457)', async () => {
    kindsState.kinds = [{ ...WEBINAR, billed_per_event: true }, CONSULTATION]
    mountCached(practice({ service_kind: 'webinar', max_participants: null }))
    await flush()

    choose(field(), 'consultation')
    await flush()
    button('Сохранить')?.click()
    await flush()

    expect(sentBody()).toEqual({ service_kind: 'consultation' })
  })

  it('a practice stored without a kind stays editable: nothing is required, nothing is sent', async () => {
    kindsState.kinds = [WEBINAR]
    mountCached(practice({ service_kind: null }))
    await flush()

    expect(field()?.value).toBe('')
    await editTitle()
    button('Сохранить')?.click()
    await flush()

    expect(openErrors()).toEqual([])
    expect(sentBody()).toEqual({ title: 'Новое имя' })
  })

  it('the stored kind that has been switched off stays on offer, marked, with a note; saving leaves it alone', async () => {
    kindsState.kinds = [WEBINAR]
    mountCached(practice({ service_kind: 'old' }))
    await flush()

    expect(offered('Вид услуги')).toEqual(['Вебинар', 'Отключённый вид'])
    expect(field()?.value).toBe('old')
    expect(text()).toContain('Этот вид услуги отключён в справочнике')
    await editTitle()
    button('Сохранить')?.click()
    await flush()

    expect(sentBody()).toEqual({ title: 'Новое имя' })
  })

  it("the backend's refusal of the kind reads at the field, not as a toast; the kinds are asked again", async () => {
    kindsState.kinds = [WEBINAR, CONSULTATION]
    vi.mocked(practicesApi.updatePractice).mockRejectedValue(
      new ApiResponseError(400, 'not active', 'service_kind_not_active'),
    )
    mountCached(practice({ service_kind: 'webinar' }))
    await flush()

    choose(field(), 'consultation')
    await flush()
    button('Сохранить')?.click()
    await flush()

    expect(openErrors()).toContain('Этот вид услуги больше недоступен. Выберите другой.')
    expect(toastError).not.toHaveBeenCalled()
    expect(reloadKinds).toHaveBeenCalledTimes(1)
  })

  it('the kinds could not be read: an error with Retry, and the rest of the practice still saves', async () => {
    kindsState.kinds = null
    kindsState.failed = true
    mountCached(practice({ service_kind: 'webinar' }))
    await flush()

    expect(field()).toBeUndefined()
    await editTitle()
    button('Сохранить')?.click()
    await flush()
    expect(sentBody()).toEqual({ title: 'Новое имя' })

    button('Повторить')?.click()
    await flush()
    expect(reloadKinds).toHaveBeenCalledTimes(1)
  })
})

describe('EditPracticeView: leaving with unsaved edits (FE-535)', () => {
  const EDIT = '/master/practices/p1'
  const DETAIL = '/master/practices/p1/detail'
  const LIST = '/master/practices'
  const Blank = { render: () => null }
  let router: Router

  beforeEach(() => {
    live.router = true
  })

  afterEach(() => {
    live.router = false
  })

  /** A history step and the router's answer to it take a few macrotasks. */
  async function settle(): Promise<void> {
    for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0))
    await flush()
  }

  /** The edit screen of `p`, opened from the practice screen, as in the app. */
  async function openEdit(p: PracticeResponse = practice(), cached = true): Promise<void> {
    masterState.practices = cached ? [p] : []
    // The `{}` state the file's hooks leave would read as the router's own, without positions.
    window.history.replaceState(null, '')
    router = createRouter({
      history: createWebHistory(),
      routes: [
        { path: LIST, name: 'master-practices', component: Blank },
        { path: DETAIL, name: 'master-practice-detail', component: Blank },
        {
          path: '/master/practices/:id',
          name: 'master-practice-edit',
          component: EditPracticeView,
        },
      ],
    })
    await router.push(DETAIL)
    await router.push(EDIT)
    host = document.createElement('div')
    document.body.appendChild(host)
    app = createApp({ render: () => h(RouterView) })
      .use(router)
      .use(createTestI18n())
    app.mount(host)
    await settle()
  }

  /** An edit screen whose title is typed over and not saved. */
  async function openEdited(p: PracticeResponse = practice()): Promise<void> {
    vi.mocked(practicesApi.getPractice).mockResolvedValue(p)
    await openEdit(p)
    await editTitle()
  }

  const headerBack = (): void => {
    host?.querySelector<HTMLElement>(`[aria-label="${t('ui.back')}"]`)?.click()
  }
  const browserBack = (): void => window.history.back()
  const menuTab = (): void => void router.push(LIST)

  /** Where the person is: the screen shown and the address bar, which must agree. */
  function where(): string {
    const screen = router.currentRoute.value.path
    expect(window.location.pathname).toBe(screen)
    return screen
  }

  function asked(): boolean {
    const shown = document.body.querySelector('.v-modal__overlay:not(.v-modal-leave-active)')
    return shown?.textContent?.includes(t('shared.discardChanges.title')) ?? false
  }

  async function answer(label: 'keepEditing' | 'confirm'): Promise<void> {
    const choice = confirmDialogConfirm(t(`shared.discardChanges.${label}`))
    expect(choice, `the question offers «${label}»`).toBeDefined()
    choice?.click()
    await settle()
  }

  // The last column: the side of the history the left screen ends up on. A «Back» replayed
  // as a push would put it behind, and the next Back would return to the form.
  it.each([
    ['Back in the header', headerBack, DETAIL, 'forward'],
    ["the browser's back", browserBack, DETAIL, 'forward'],
    ['a menu tab', menuTab, LIST, 'back'],
  ] as const)(
    '%s asks first: «keep editing» stays, «discard» goes',
    async (_name, leave, target, side) => {
      await openEdited()

      leave()
      await settle()

      expect(asked()).toBe(true)
      expect(where()).toBe(EDIT)

      await answer('keepEditing')

      expect(asked()).toBe(false)
      expect(where()).toBe(EDIT)
      expect(titleField()?.value).toBe('Новое имя')

      leave()
      await settle()
      await answer('confirm')

      expect(where()).toBe(target)
      expect(window.history.state[side]).toBe(EDIT)
      expect(practicesApi.updatePractice).not.toHaveBeenCalled()
    },
  )

  it("a second browser back over the question does not move the person's history", async () => {
    await openEdited()

    browserBack()
    await settle()
    const question = document.body.querySelector('.v-modal__overlay')
    browserBack()
    await settle()
    // The question stays the one on show, not a new copy of it.
    expect(document.body.querySelector('.v-modal__overlay')).toBe(question)
    await answer('keepEditing')

    expect(where()).toBe(EDIT)

    headerBack()
    await settle()
    await answer('confirm')

    expect(where()).toBe(DETAIL)
  })

  it('with nothing typed, leaving asks nothing', async () => {
    await openEdit()

    headerBack()
    await settle()

    expect(asked()).toBe(false)
    expect(where()).toBe(DETAIL)
  })

  it('deleting the draft over unsaved edits asks nothing', async () => {
    await openEdited(practice({ status: 'draft' }))

    button('Удалить черновик')?.click()
    await flush()
    confirmDialogConfirm('Удалить')?.click()
    await settle()

    expect(asked()).toBe(false)
    expect(where()).toBe(LIST)
  })

  it('cancelling the practice over unsaved edits asks nothing', async () => {
    await openEdited()

    button('Отменить практику')?.click()
    await flush()
    cancelModalConfirm()?.click()
    await settle()

    expect(asked()).toBe(false)
    expect(where()).toBe(LIST)
  })

  it('after a save, leaving asks nothing', async () => {
    await openEdited()
    vi.mocked(practicesApi.updatePractice).mockResolvedValue(practice({ title: 'Новое имя' }))
    button('Сохранить')?.click()
    await settle()

    headerBack()
    await settle()

    expect(asked()).toBe(false)
    expect(where()).toBe(DETAIL)
  })

  it('while the save is on its way, leaving asks nothing: the request goes on', async () => {
    vi.mocked(practicesApi.updatePractice).mockReturnValue(new Promise(() => {}))
    await openEdited()
    button('Сохранить')?.click()
    await flush()

    headerBack()
    await settle()

    expect(asked()).toBe(false)
    expect(where()).toBe(DETAIL)
  })

  it('a save still checking the audience has sent nothing yet: leaving asks', async () => {
    vi.mocked(practicesApi.previewAudienceChange).mockReturnValue(new Promise(() => {}))
    await openEdit()
    button('Все мои ученики')?.click()
    await flush()
    button('Сохранить')?.click()
    await flush()

    headerBack()
    await settle()

    expect(asked()).toBe(true)
    expect(where()).toBe(EDIT)
  })

  it('a form dropped by a failed load has nothing to ask about', async () => {
    let fail: (e: Error) => void = () => {}
    vi.mocked(practicesApi.getPractice).mockReturnValue(
      new Promise((_resolve, reject) => {
        fail = reject
      }),
    )
    await openEdit()
    await editTitle()
    fail(new Error('offline'))
    await settle()
    expect(titleField()).toBeNull()

    headerBack()
    await settle()

    expect(asked()).toBe(false)
    expect(where()).toBe(DETAIL)
  })

  /** An edit screen with the audience changed: a save asks the server about it first. */
  async function openWithPendingCheck(p: PracticeResponse) {
    let pass: (v: { stranded_count: number }) => void = () => {}
    let fail: (e: Error) => void = () => {}
    vi.mocked(practicesApi.previewAudienceChange).mockReturnValue(
      new Promise((resolve, reject) => {
        pass = resolve
        fail = reject
      }),
    )
    vi.mocked(practicesApi.getPractice).mockResolvedValue(p)
    await openEdit(p)
    button('Все мои ученики')?.click()
    await flush()
    return { pass, fail }
  }

  async function pressSave(): Promise<void> {
    button('Сохранить')?.click()
    await flush()
  }

  async function pressPublish(): Promise<void> {
    button('Опубликовать')?.click()
    await flush()
    confirmDialogConfirm('Сохранить и опубликовать')?.click()
    await flush()
  }

  it.each([
    ['Save', 'scheduled', pressSave],
    ['Publish', 'draft', pressPublish],
  ] as const)(
    '«discard» while %s still checks the audience stops it',
    async (_name, status, press) => {
      const check = await openWithPendingCheck(practice({ status }))
      await press()

      headerBack()
      await settle()
      await answer('confirm')
      check.pass({ stranded_count: 0 })
      await settle()

      expect(practicesApi.updatePractice).not.toHaveBeenCalled()
      expect(toastSuccess).not.toHaveBeenCalled()
      expect(where()).toBe(DETAIL)
    },
  )

  it.each([
    ['keepEditing', 1],
    ['confirm', 0],
  ] as const)(
    'a check answering over the open question writes nothing before «%s»',
    async (choice, writes) => {
      vi.mocked(practicesApi.updatePractice).mockResolvedValue(practice())
      const check = await openWithPendingCheck(practice())
      await pressSave()
      headerBack()
      await settle()

      check.pass({ stranded_count: 0 })
      await settle()
      expect(practicesApi.updatePractice).not.toHaveBeenCalled()

      await answer(choice)
      expect(practicesApi.updatePractice).toHaveBeenCalledTimes(writes)
    },
  )

  it('a check that fails after «discard» says nothing', async () => {
    const check = await openWithPendingCheck(practice())
    await pressSave()
    headerBack()
    await settle()
    await answer('confirm')

    check.fail(new Error('offline'))
    await settle()

    expect(toastError).not.toHaveBeenCalled()
  })

  it('after a refused save the edits are still there: leaving asks', async () => {
    vi.mocked(practicesApi.updatePractice).mockRejectedValue(new Error('offline'))
    await openEdited()
    await pressSave()
    await settle()

    headerBack()
    await settle()

    expect(asked()).toBe(true)
  })

  it('a refusal that lands after the screen is left is still said', async () => {
    let refuse: (e: Error) => void = () => {}
    vi.mocked(practicesApi.updatePractice).mockReturnValue(
      new Promise((_resolve, reject) => {
        refuse = reject
      }),
    )
    await openEdited()
    await pressSave()
    headerBack()
    await settle()

    // A catalog refusal: on the screen it reads at its field, with no toast.
    const detail = "direction 'meditation' is not an active direction of the catalog"
    refuse(new ApiResponseError(400, detail, 'bad_request'))
    await settle()

    expect(toastError).toHaveBeenCalledTimes(1)
  })

  it('the question covers a dialog that is already open', async () => {
    const draft = practice({ status: 'draft' })
    vi.mocked(practicesApi.getPractice).mockResolvedValue(draft)
    // Not cached: the screen's own dialogs mount after its first frame.
    await openEdit(draft, false)
    await editTitle()
    button('Удалить черновик')?.click()
    await flush()

    browserBack()
    await settle()

    const overlays = [...document.body.querySelectorAll('.v-modal__overlay')]
    expect(overlays).toHaveLength(2)
    expect(overlays.at(-1)?.textContent).toContain(t('shared.discardChanges.title'))
  })

  it('an action that would leave waits for the answer', async () => {
    await openEdited()
    const proceed = vi.fn()

    expect(heldByLeaveGate(proceed)).toBe(true)
    await flush()
    await answer('keepEditing')
    expect(proceed).not.toHaveBeenCalled()

    heldByLeaveGate(proceed)
    await flush()
    await answer('confirm')

    expect(proceed).toHaveBeenCalledTimes(1)
    expect(heldByLeaveGate(proceed)).toBe(false)
  })
})

describe('EditPracticeView: field limits (FE-550)', () => {
  // The words are the brand packages'; a stand-in that shows the two numbers.
  beforeAll(() =>
    i18n.global.mergeLocaleMessage('ru', { common: { fieldTooLong: '{have}/{max}' } }),
  )

  const places = (): HTMLInputElement | null => field('[data-testid="practice-places"]')
  /** The three long texts in screen order: description, contraindications, what to bring. */
  const area = (index: 0 | 1 | 2): HTMLTextAreaElement => {
    const el = host?.querySelectorAll('textarea')[index]
    if (!el) throw new Error(`textarea ${index} is not rendered`)
    return el
  }
  function write(index: 0 | 1 | 2, length: number): void {
    area(index).value = 'a'.repeat(length)
    area(index).dispatchEvent(new Event('input'))
  }

  async function save(): Promise<void> {
    button('Сохранить')?.click()
    await flush()
  }

  it('stops the title at 200 characters at the field', async () => {
    mountCached(practice())
    await flush()

    expect(titleField()?.maxLength).toBe(200)
  })

  it('takes only a whole count into the places, on a keypad of digits', async () => {
    mountCached(practice({ max_participants: 12 }))
    await flush()
    expect(places()?.getAttribute('inputmode')).toBe('numeric')

    for (const refused of ['12a', '1.5', '1e3', '-12']) {
      typeInto(places(), refused)
      await flush()
      expect(places()?.value).toBe('12')
    }
  })

  it('saves another edit over a stored text longer than the limit, and keeps the text', async () => {
    mountCached(practice({ description: 'a'.repeat(6000) }))
    await flush()

    await editTitle()
    await save()

    expect(sentBody()).not.toHaveProperty('description')
    expect(area(0).value).toHaveLength(6000)
  })

  it('refuses a stored long text once it was typed over, at its field', async () => {
    mountCached(practice({ description: 'a'.repeat(6000) }))
    await flush()

    write(0, 6001)
    await flush()
    await save()

    expect(practicesApi.updatePractice).not.toHaveBeenCalled()
    expect(openErrors()).toContain('6001/5000')
  })

  it('says at the other two long texts how far over the limit they are', async () => {
    mountCached(practice())
    await flush()
    write(1, 5002)
    write(2, 5003)
    await flush()
    await save()

    expect(practicesApi.updatePractice).not.toHaveBeenCalled()
    expect(openErrors()).toEqual(['5002/5000', '5003/5000'])
  })
})
