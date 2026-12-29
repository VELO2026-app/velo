// =============================================================================
// VELO Frontend -- MasterApplyView Screen Tests (probekit-screen-test)
// =============================================================================
//
// 628 lines. THE MASTER APPLICATION -- the other end of the console's master card
// (MasterReviewCard; №482/№483/№486): what this screen submits is exactly what an admin later
// reviews. PATTERN = a THREE-STEP WIZARD over local reactive state (`step`,
// `form`, `methods`, `experienceLabel`, `checkedLanguages`, `documents`) +
// ONE mutating seam (applyMaster, @/api/masters). Real Pinia and Colada: the
// master profile (getMyMasterProfile mocked, only called on the
// verified/self-provision path) and
// useAuthStore (user.id, read for the localStorage key -- see below). No
// watch, no store-driven list -- confirmed by reading every import and the
// whole script end to end.
//
// CHILD WITH ITS OWN SEAM, SAME EditProfileView TRAP:
// MethodTaxonomyPicker reads the catalog itself (getActiveTaxonomy through
// composables/queries/taxonomy): the chips are the server's rows and nothing
// else (FE-374), so the mock answers a small catalog. Driven via REAL chip
// clicks below (direction, then style), never by poking `methods.value`
// directly.
//
// CORRECTION TO THE "localStorage side effects" FRAMING -- READ, NOT ASSUMED:
// only ONE of the two keys is actually localStorage. `MASTER_APPLIED_KEY`
// (.vue:410) is written via `sessionStorage.setItem`, and its OWN doc
// comment (constants.ts:44-49) says so explicitly ("sessionStorage marker
// set on a successful master-application submit"). `masterRejectionSeenKey`
// (.vue:420) IS `localStorage.removeItem`. Both storages cleared in
// beforeEach/afterEach so no test can leak into the next (the №482 isolation
// lesson, applied to Web Storage instead of a shared fixture object).
//
// THE WRITE-ORDER FINDING-CLASS CHECK -- MEASURED, CLEAN NEGATIVE: both
// storage writes (.vue:410, .vue:420) sit STRICTLY AFTER `await
// applyMaster(...)` resolves, inside the try block's SUCCESS branches only --
// never touched in `catch`. A failed submit therefore does NOT write
// MASTER_APPLIED_KEY and does NOT touch the rejection-seen key -- asserted
// directly below (seed a stale rejection-seen key, force a rejection, assert
// BOTH storages are exactly as they were before the click). This is the
// "UI lies about saved state" class fixed twice earlier this session
// (elsewhere) -- here it was already correct.
//
// TWO ENTIRELY DIFFERENT SUCCESS OUTCOMES, gated on `res.status`:
//   'verified' (self-provision -- an admin who switched into master mode):
//     a forced profile refetch (loadMasterProfile), toast i18n:masterScreens.masterApply.toast.profileCreated,
//     push master-dashboard. NEITHER storage key is touched on this path at all.
//   anything else (normal application, stays role='user'): sessionStorage
//     MASTER_APPLIED_KEY='1', localStorage rejection-seen key removed (only
//     `if (authStore.user?.id)`), toast
//     i18n:masterScreens.masterApply.toast.applicationSent, push
//     master-pending.
// Both covered below as genuinely different branches, not variations of one.
//
// THE submitting GUARD -- MEASURED, NOT ASSUMED (unlike the last three
// screens in this zone, where "guarded by X" turned out wrong twice): `submit`
// (.vue:370-371) DOES have `if (submitting.value) return` as its literal
// FIRST line, ahead of even the docsConsent validation -- confirmed by
// reading, with the screen's OWN comment (.vue:359-360, "FP-04: double-submit
// guard must come before validation -- parallel clicks both pass the consent
// check before the guard fires") explicitly naming this exact class of bug.
// Because the guard is a plain synchronous ref check inside the handler
// (not a template `:disabled` binding), it blocks a SAME-TICK double click
// correctly -- proven below, not assumed: the async function body runs
// synchronously up to its first `await`, so click #1 sets `submitting.value
// = true` before click #2's synchronous handler call even starts. CLEAN
// NEGATIVE -- the one screen this batch that got it right from the start.
// The guard is also SHARED across submit (i18n:common.submitSend) and skip
// (i18n:common.skip) (both call
// the same `submit()`), asserted below with a cross-button same-tick click.
//
// onBack (.vue:315-321) PRESERVES DATA -- READ, NOT ASSUMED: it only ever
// decrements `step.value` (or calls `router.back()` at step 1) -- it never
// resets `form`, `methods`, `experienceLabel`, or any other field. Asserted
// directly: fill step 1, advance, go back, confirm the field still shows
// what was typed.
//
// VALIDATION ORDER (both steps re-validate and reset their OWN error fields
// at the top of each call, so re-clicking after a partial fix shows the NEXT
// failing rule, not a stale one): step 1 checks display_name BEFORE the consent;
// step 2 checks methods BEFORE experience_years BEFORE bio BEFORE languages
// (nothing is checked in advance, FE-414). Each asserted as its own rule, and
// the "both invalid" case asserted to show only the FIRST rule's error (early
// return).
//
// THE LEGAL DOCUMENTS (FE-196): the block's own states are LegalConsentBlock.test.ts's.
// Here: the server's record stands between step 1 and step 2, nothing is
// recorded without a tick and a press, and the application waits for the version in force.
//
// skipDocuments: the ONLY difference from a normal submit is whether
// `form.docsConsent` is enforced -- the request names no document either way
// (they are uploaded apart, components/shared/EducationDocuments.vue), so its
// shape is IDENTICAL. The button is there only while none is uploaded and none
// is required.
//
// Cyrillic fixtures/expected strings below were typed via the Write tool,
// never a shell heredoc.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { describe, it, expect, vi, beforeEach, afterEach, onTestFinished } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import { setActivePinia, createPinia, type Pinia } from 'pinia'
import MasterApplyView from '@/views/master/MasterApplyView.vue'
import * as mastersApi from '@/api/masters'
import * as taxonomyApi from '@/api/taxonomy'
import * as topicsApi from '@/api/topics'
import * as settingsApi from '@/api/settings'
import * as legalApi from '@/api/legal'
import * as legalFiles from '@/platform/legal'
import { APP_SETTINGS_START } from '@/utils/appSettings'
import { TEST_CATALOG } from '@/utils/taxonomy.test.fixture'
import { ApiResponseError } from '@/api/client'
import { PiniaColada } from '@pinia/colada'
import { coladaOptions, QUERY_STALE_MS } from '@/composables/queries/setup'
import { cachedMasterProfile, loadMasterProfile } from '@/composables/queries/master'
import { useAuthStore } from '@/stores/auth'
import { MASTER_APPLIED_KEY, masterRejectionSeenKey } from '@/utils/constants'
import type {
  MasterApplyResponse,
  MasterDocumentResponse,
  MasterProfileResponse,
  UserResponse,
} from '@/api/types'

vi.mock('@/api/masters')
vi.mock('@/api/taxonomy')
vi.mock('@/api/topics')
vi.mock('@/api/settings')
vi.mock('@/api/legal')
vi.mock('@/platform/legal', async (original) => ({
  ...(await original<typeof legalFiles>()),
  getLegalDocuments: vi.fn(),
}))

const back = vi.fn()
const replace = vi.fn()
const push = vi.fn()
vi.mock('vue-router', () => ({
  useRouter: () => ({ back, push, replace }),
}))

const toastError = vi.fn()
const toastSuccess = vi.fn()
const toastInfo = vi.fn()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: toastError, success: toastSuccess, info: toastInfo }),
}))

// -----------------------------------------------------------------------------
// Fixtures
// -----------------------------------------------------------------------------

function applyResponse(overrides: Partial<MasterApplyResponse> = {}): MasterApplyResponse {
  return {
    user_id: 'user_1',
    status: 'pending',
    created_at: '2026-07-01T00:00:00Z',
    ...overrides,
  }
}

function user(overrides: Partial<UserResponse> = {}): UserResponse {
  return {
    id: 'user_1',
    telegram_id: 1,
    role: 'user',
    first_name: 'Анна',
    last_name: 'Иванова',
    avatar_url: null,
    timezone: 'Europe/Moscow',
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

// -----------------------------------------------------------------------------
// Mount
// -----------------------------------------------------------------------------

let app: App | null = null
let host: HTMLElement | null = null
let pinia: Pinia

function mount(): HTMLElement {
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp(MasterApplyView).use(createTestI18n())
  app.use(pinia).use(PiniaColada, coladaOptions)
  app.mount(host)
  return host
}

async function flush(): Promise<void> {
  for (let i = 0; i < 20; i++) await nextTick()
}

function setValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  el.value = value
  el.dispatchEvent(new Event('input'))
}

function inputWrapByLabel(label: string): HTMLElement {
  const wrap = Array.from(host?.querySelectorAll<HTMLElement>('.v-input') ?? []).find(
    (w) => w.querySelector('.v-input__float-label')?.textContent?.trim() === label,
  )
  if (!wrap) throw new Error(`no input labelled «${label}»`)
  return wrap
}
function inputByLabel(label: string): HTMLInputElement {
  const el = inputWrapByLabel(label).querySelector<HTMLInputElement>('.v-input__field')
  if (!el) throw new Error(`no <input> under «${label}»`)
  return el
}
function inputErrorText(label: string): string {
  // Only an OPEN row counts: a collapsed VFieldError keeps its last text for
  // the collapse animation.
  const row = inputWrapByLabel(label).querySelector('.v-input__error')
  return row?.classList.contains('v-field-error--open') ? (row.textContent?.trim() ?? '') : ''
}

function bioField(): HTMLTextAreaElement {
  const el = host?.querySelector<HTMLTextAreaElement>('.v-textarea__field')
  if (!el) throw new Error('bio textarea not rendered')
  return el
}
function bioErrorText(): string {
  const row = host?.querySelector('.v-textarea__error')
  return row?.classList.contains('v-field-error--open') ? (row.textContent?.trim() ?? '') : ''
}

function selectField(): HTMLSelectElement {
  const el = host?.querySelector<HTMLSelectElement>('select.v-select__field')
  if (!el) throw new Error('experience select not rendered')
  return el
}
function chooseExperience(value: string): void {
  const el = selectField()
  el.value = value
  el.dispatchEvent(new Event('change'))
}
function selectErrorText(): string {
  const row = host?.querySelector('.v-select__error')
  return row?.classList.contains('v-field-error--open') ? (row.textContent?.trim() ?? '') : ''
}

function checkboxByLabel(labelSubstr: string): HTMLButtonElement {
  const btn = Array.from(host?.querySelectorAll<HTMLButtonElement>('.v-checkbox') ?? []).find((c) =>
    c.querySelector('.v-checkbox__label')?.textContent?.includes(labelSubstr),
  )
  if (!btn) throw new Error(`no checkbox with label containing «${labelSubstr}»`)
  return btn
}

/** The words of the consent are the brand's: without a package its key shows. */
function consentBox(): HTMLButtonElement {
  return checkboxByLabel('step3.docsConsent')
}

function acceptBox(): HTMLButtonElement {
  return checkboxByLabel('legal.consent.accept')
}

function legalDocument(
  version = '1.0',
  set: legalFiles.LegalSet = 'master',
): legalFiles.LegalDocument {
  const title = { ru: 'Соглашение', uk: 'Угода', en: 'Agreement' }
  return { id: `${set}-agreement`, set, version, effective_from: '2026-12-22', title }
}

/** The backend: it keeps what was accepted and answers with all of it. */
let recorded: legalApi.LegalConsentsResponse['consents'] = []
function record({ language, documents }: legalApi.LegalConsentsRequest) {
  recorded = [
    ...documents.map((doc) => ({ ...doc, language, accepted_at: '2026-12-23T00:00:00Z' })),
    ...recorded,
  ]
  return Promise.resolve({ consents: recorded })
}

/** A rollout brings another version while the form is open; the return to the app reads it. */
async function releaseVersion(version: string): Promise<void> {
  vi.mocked(legalFiles.getLegalDocuments).mockResolvedValue([legalDocument(version)])
  const read = vi.mocked(legalFiles.getLegalDocuments).mock.calls.length
  const later = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + QUERY_STALE_MS + 1)
  onTestFinished(() => later.mockRestore())
  document.dispatchEvent(new Event('visibilitychange'))
  await flush()
  expect(vi.mocked(legalFiles.getLegalDocuments).mock.calls.length).toBe(read + 1)
}

/** An answer of the server that waits for its `resolve`. */
function pending<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function chipByText(t: string): HTMLElement | undefined {
  return Array.from(host?.querySelectorAll<HTMLElement>('.v-chip') ?? []).find(
    (c) => c.textContent?.trim() === t,
  )
}

function fieldErrorText(substr: string): string | undefined {
  // The VFieldError rows keep their last text while collapsed (the collapse
  // animation needs it), so match the message against OPEN rows only.
  return Array.from(host?.querySelectorAll<HTMLElement>('.v-field-error--open') ?? [])
    .map((e) => e.textContent?.trim())
    .find((t) => t?.includes(substr))
}

function buttonByText(t: string): HTMLButtonElement | undefined {
  return Array.from(host?.querySelectorAll<HTMLButtonElement>('.v-btn') ?? []).find(
    (b) => b.textContent?.trim() === t,
  )
}
function nextBtn(): HTMLButtonElement {
  const b = buttonByText('Далее')
  if (!b) throw new Error('«Далее» did not render')
  return b
}
function submitBtn(): HTMLButtonElement {
  const b = buttonByText('Отправить')
  if (!b) throw new Error('«Отправить» did not render')
  return b
}
function skipBtn(): HTMLButtonElement {
  const b = buttonByText('Пропустить')
  if (!b) throw new Error('«Пропустить» did not render')
  return b
}
function headerBackBtn(): HTMLButtonElement {
  const b = host?.querySelector<HTMLButtonElement>('.v-back')
  if (!b) throw new Error('header back button did not render')
  return b
}
function uploadButtonByText(t: string): HTMLButtonElement | undefined {
  return Array.from(host?.querySelectorAll<HTMLButtonElement>('.apply-view__upload') ?? []).find(
    (b) => b.querySelector('.apply-view__upload-text')?.textContent?.trim() === t,
  )
}
function stepTitle(): string {
  return host?.querySelector('.apply-view__step-title')?.textContent?.trim() ?? ''
}

/** Drives step 1 through the real DOM (name + the documents) and advances. */
async function fillStep1(name = 'Анна Иванова'): Promise<void> {
  setValue(inputByLabel('Имя Фамилия'), name)
  await flush()
  acceptBox().click()
  await flush()
  nextBtn().click()
  await flush()
}

/** Fills step 2 except the languages: a method chip pair, experience, bio. */
async function fillStep2ExceptLanguages(experience = '2'): Promise<void> {
  chipByText('Медитация')?.click()
  await flush()
  chipByText('Медитация молчания')?.click()
  await flush()
  chooseExperience(experience) // '2' = i18n:masterScreens.masterApply.experience.1_3
  await flush()
  setValue(bioField(), 'Практикую 5 лет, веду группы для начинающих.')
  await flush()
}

/** Drives step 2 through the real DOM (all fields, one language) and advances. */
async function fillStep2(experience = '2'): Promise<void> {
  await fillStep2ExceptLanguages(experience)
  // A box is named in the interface language, the payload holds the stored value.
  checkboxByLabel('Украинский').click()
  await flush()
  nextBtn().click()
  await flush()
}

// -----------------------------------------------------------------------------

beforeEach(() => {
  pinia = createPinia()
  setActivePinia(pinia)

  vi.mocked(mastersApi.applyMaster).mockReset().mockResolvedValue(applyResponse())
  vi.mocked(taxonomyApi.getActiveTaxonomy).mockReset().mockResolvedValue(TEST_CATALOG)
  vi.mocked(settingsApi.getAppSettings).mockReset().mockResolvedValue(APP_SETTINGS_START)
  vi.mocked(mastersApi.getMyDocuments).mockReset().mockResolvedValue({ documents: [] })
  vi.mocked(topicsApi.getTopics).mockReset().mockResolvedValue({ topics: [] })
  recorded = []
  vi.mocked(legalFiles.getLegalDocuments)
    .mockReset()
    .mockResolvedValue([legalDocument('1.0', 'user'), legalDocument()])
  vi.mocked(legalApi.getLegalConsents)
    .mockReset()
    .mockImplementation(() => Promise.resolve({ consents: recorded }))
  vi.mocked(legalApi.acceptLegalDocuments).mockReset().mockImplementation(record)

  useAuthStore().user = user()
  vi.mocked(mastersApi.getMyMasterProfile)
    .mockReset()
    .mockResolvedValue({} as MasterProfileResponse)

  sessionStorage.clear()
  localStorage.clear()

  back.mockReset()
  push.mockReset()
  toastError.mockReset()
  toastSuccess.mockReset()
  toastInfo.mockReset()
})

afterEach(() => {
  app?.unmount()
  host?.remove()
  app = null
  host = null
  sessionStorage.clear()
  localStorage.clear()
  vi.clearAllMocks()
})

/** The payload of the first applyMaster call; no call fails the test here. */
function firstApplication(): Parameters<typeof mastersApi.applyMaster>[0] {
  const call = vi.mocked(mastersApi.applyMaster).mock.calls[0]
  if (!call) throw new Error('applyMaster was not called')
  return call[0]
}

describe('MasterApplyView', () => {
  // ===========================================================================
  describe('step 1 validation (goToStep2, .vue:324-336)', () => {
    it('empty display_name blocks advance, shows its own error', async () => {
      mount()
      await flush()

      nextBtn().click()
      await flush()

      expect(inputErrorText('Имя Фамилия')).toBe('Пожалуйста, введите имя и фамилию')
      expect(stepTitle()).toBe('Шаг 1: Профиль *')
    })

    it('whitespace-only display_name is ALSO rejected (trim check)', async () => {
      mount()
      await flush()

      setValue(inputByLabel('Имя Фамилия'), '   ')
      await flush()
      nextBtn().click()
      await flush()

      expect(inputErrorText('Имя Фамилия')).toBe('Пожалуйста, введите имя и фамилию')
    })

    it('display_name filled but the documents NOT accepted: blocks with their error', async () => {
      mount()
      await flush()

      setValue(inputByLabel('Имя Фамилия'), 'Анна Иванова')
      await flush()
      nextBtn().click()
      await flush()

      expect(fieldErrorText('legal.required')).toBeDefined()
      expect(stepTitle()).toBe('Шаг 1: Профиль *')
    })

    it('VALIDATION ORDER: both invalid at once shows ONLY the display_name error (early return)', async () => {
      mount()
      await flush()

      nextBtn().click() // empty name AND no consent
      await flush()

      expect(inputErrorText('Имя Фамилия')).toBe('Пожалуйста, введите имя и фамилию')
      expect(fieldErrorText('legal.required')).toBeUndefined()
    })

    it('re-clicking after fixing the name surfaces the NEXT rule (the documents), not a stale name error', async () => {
      mount()
      await flush()

      nextBtn().click()
      await flush()
      expect(inputErrorText('Имя Фамилия')).toBe('Пожалуйста, введите имя и фамилию')

      setValue(inputByLabel('Имя Фамилия'), 'Анна Иванова')
      await flush()
      nextBtn().click()
      await flush()

      expect(inputErrorText('Имя Фамилия')).toBe('') // cleared
      expect(fieldErrorText('legal.required')).toBeDefined()
    })

    it('valid step 1 advances to step 2', async () => {
      mount()
      await flush()

      await fillStep1()

      expect(stepTitle()).toBe('Шаг 2: Опыт *')
    })
  })

  // ===========================================================================
  describe('the legal documents of the master (FE-196)', () => {
    async function ticked(): Promise<void> {
      mount()
      await flush()
      setValue(inputByLabel('Имя Фамилия'), 'Анна Иванова')
      acceptBox().click()
      await flush()
    }

    it("records the master's set in the versions shown, on the button and not on the tick", async () => {
      await ticked()
      expect(legalApi.acceptLegalDocuments).not.toHaveBeenCalled()

      nextBtn().click()
      await flush()

      expect(vi.mocked(legalApi.acceptLegalDocuments).mock.calls).toEqual([
        [{ language: 'ru', documents: [{ document: 'master-agreement', version: '1.0' }] }],
      ])
      expect(stepTitle()).toBe('Шаг 2: Опыт *')
    })

    it('an invalid field stops the step before anything is recorded', async () => {
      await ticked()
      setValue(inputByLabel('Имя Фамилия'), '')
      await flush()

      nextBtn().click()
      await flush()

      expect(legalApi.acceptLegalDocuments).not.toHaveBeenCalled()
    })

    it('waits for the answer on step 1; a second press sends nothing more', async () => {
      const answer = pending<legalApi.LegalConsentsResponse>()
      vi.mocked(legalApi.acceptLegalDocuments).mockImplementation(() => answer.promise)
      await ticked()

      const next = nextBtn()
      next.click()
      next.click()
      await flush()

      expect(legalApi.acceptLegalDocuments).toHaveBeenCalledTimes(1)
      expect(stepTitle()).toBe('Шаг 1: Профиль *')
    })

    it('a failed record keeps the step, the fields and the tick; a retry goes on', async () => {
      vi.mocked(legalApi.acceptLegalDocuments).mockRejectedValueOnce(new Error('offline'))
      await ticked()
      nextBtn().click()
      await flush()

      expect(fieldErrorText('legal.consent.saveFailed')).toBeDefined()
      expect(stepTitle()).toBe('Шаг 1: Профиль *')
      expect(inputByLabel('Имя Фамилия').value).toBe('Анна Иванова')
      expect(acceptBox().getAttribute('aria-checked')).toBe('true')

      buttonByText('Повторить')?.click()
      await flush()
      expect(stepTitle()).toBe('Шаг 2: Опыт *')
    })

    it('a tick taken back takes the failure with it', async () => {
      vi.mocked(legalApi.acceptLegalDocuments).mockRejectedValueOnce(new Error('offline'))
      await ticked()
      nextBtn().click()
      await flush()

      acceptBox().click()
      await flush()

      expect(fieldErrorText('legal.consent.saveFailed')).toBeUndefined()
      expect(buttonByText('Повторить')).toBeUndefined()
    })

    it.each([
      ['there are none for the master', () => Promise.resolve([legalDocument('1.0', 'user')])],
      ['the list cannot be read', () => Promise.reject(new Error('offline'))],
      ['the list is on its way', () => new Promise<never>(() => {})],
    ])('no way on while %s', async (_what, answer) => {
      vi.mocked(legalFiles.getLegalDocuments).mockImplementation(answer)
      mount()
      await flush()
      setValue(inputByLabel('Имя Фамилия'), 'Анна Иванова')
      await flush()

      expect(nextBtn().disabled).toBe(true)
    })

    it('an older version accepted before: the button waits for the new consent', async () => {
      await record({
        language: 'ru',
        documents: [{ document: 'master-agreement', version: '0.9' }],
      })
      mount()
      await flush()
      expect(nextBtn().disabled).toBe(true)

      acceptBox().click()
      await flush()
      expect(nextBtn().disabled).toBe(false)
    })

    it('coming back to step 1 keeps the consent and records nothing twice', async () => {
      await ticked()
      nextBtn().click()
      await flush()
      headerBackBtn().click()
      await flush()
      expect(acceptBox().getAttribute('aria-checked')).toBe('true')

      nextBtn().click()
      await flush()

      expect(stepTitle()).toBe('Шаг 2: Опыт *')
      expect(legalApi.acceptLegalDocuments).toHaveBeenCalledTimes(1)
    })

    it('a version that comes while the old one is being recorded keeps step 1', async () => {
      const answer = pending<undefined>()
      vi.mocked(legalApi.acceptLegalDocuments).mockImplementation(async (body) => {
        await answer.promise
        return record(body)
      })
      await ticked()
      nextBtn().click()
      await releaseVersion('2.0')
      answer.resolve(undefined)
      await flush()

      expect(stepTitle()).toBe('Шаг 1: Профиль *')
      expect(acceptBox().getAttribute('aria-checked')).toBe('false')
    })

    it('a name cleared while the consent is being recorded keeps step 1', async () => {
      const answer = pending<undefined>()
      vi.mocked(legalApi.acceptLegalDocuments).mockImplementation(async (body) => {
        await answer.promise
        return record(body)
      })
      await ticked()
      nextBtn().click()
      await flush()
      setValue(inputByLabel('Имя Фамилия'), ' ')
      answer.resolve(undefined)
      await flush()

      expect(stepTitle()).toBe('Шаг 1: Профиль *')
      expect(inputErrorText('Имя Фамилия')).not.toBe('')

      setValue(inputByLabel('Имя Фамилия'), 'Анна')
      nextBtn().click()
      await flush()
      expect(stepTitle()).toBe('Шаг 2: Опыт *')
      expect(legalApi.acceptLegalDocuments).toHaveBeenCalledTimes(1)
    })

    it.each([
      ['submit', () => submitBtn()],
      ['skip', () => skipBtn()],
    ])('%s finds a new version by itself, with no return to the app', async (_what, button) => {
      mount()
      await flush()
      await fillStep1()
      await fillStep2()
      consentBox().click()
      await flush()
      vi.mocked(legalFiles.getLegalDocuments).mockResolvedValue([legalDocument('2.0')])

      button().click()
      await flush()

      expect(mastersApi.applyMaster).not.toHaveBeenCalled()
      expect(stepTitle()).toBe('Шаг 1: Профиль *')
      expect(acceptBox().getAttribute('aria-checked')).toBe('false')
      expect(host?.textContent).toContain('legal.consent.updated')
    })

    it('documents that cannot be read at the submit send nothing; the next press does', async () => {
      mount()
      await flush()
      await fillStep1()
      await fillStep2()
      consentBox().click()
      await flush()
      vi.mocked(legalFiles.getLegalDocuments).mockRejectedValueOnce(new Error('offline'))

      submitBtn().click()
      await flush()
      expect(mastersApi.applyMaster).not.toHaveBeenCalled()
      expect(toastError).toHaveBeenCalledTimes(1)
      expect(stepTitle()).toBe('Шаг 3: Документы *')

      submitBtn().click()
      await flush()
      expect(mastersApi.applyMaster).toHaveBeenCalledTimes(1)
    })

    it('sends what was checked at the press, not an edit made while the documents are read', async () => {
      mount()
      await flush()
      await fillStep1()
      await fillStep2()
      consentBox().click()
      await flush()
      const list = pending<legalFiles.LegalDocument[]>()
      vi.mocked(legalFiles.getLegalDocuments).mockImplementationOnce(() => list.promise)

      submitBtn().click()
      await flush()
      headerBackBtn().click()
      await flush()
      setValue(bioField(), '')
      list.resolve([legalDocument()])
      await flush()

      expect(vi.mocked(mastersApi.applyMaster).mock.calls[0]?.[0].experience.bio).toBe(
        'Практикую 5 лет, веду группы для начинающих.',
      )
    })

    it.each([
      ['submit', () => submitBtn()],
      ['skip', () => skipBtn()],
    ])('a version that comes after step 1 stops %s and leads back to it', async (_what, button) => {
      mount()
      await flush()
      await fillStep1()
      await fillStep2()
      consentBox().click()
      await releaseVersion('2.0')

      button().click()
      await flush()

      expect(mastersApi.applyMaster).not.toHaveBeenCalled()
      expect(stepTitle()).toBe('Шаг 1: Профиль *')
      expect(acceptBox().getAttribute('aria-checked')).toBe('false')
      expect(host?.textContent).toContain('legal.consent.updated')
    })
  })

  // ===========================================================================
  describe('step 2 validation (goToStep3, .vue:339-356)', () => {
    it('no methods selected: blocks with its own error', async () => {
      mount()
      await flush()
      await fillStep1()

      nextBtn().click()
      await flush()

      expect(fieldErrorText('Выберите хотя бы одно направление')).toBeDefined()
      expect(stepTitle()).toBe('Шаг 2: Опыт *')
    })

    it('methods chosen but no experience: blocks with the experience error', async () => {
      mount()
      await flush()
      await fillStep1()

      chipByText('Медитация')?.click()
      await flush()
      chipByText('Медитация молчания')?.click()
      await flush()
      nextBtn().click()
      await flush()

      expect(selectErrorText()).toBe('Выберите опыт преподавания')
    })

    it('methods + experience but empty bio: blocks with the bio error (trim check too)', async () => {
      mount()
      await flush()
      await fillStep1()

      chipByText('Медитация')?.click()
      await flush()
      chipByText('Медитация молчания')?.click()
      await flush()
      chooseExperience('2')
      await flush()
      setValue(bioField(), '   ')
      await flush()
      nextBtn().click()
      await flush()

      expect(bioErrorText()).toBe('Пожалуйста, расскажите о себе')
    })

    it('nothing is checked in advance: every language starts off', async () => {
      mount()
      await flush()
      await fillStep1()

      const boxes = Array.from(host?.querySelectorAll('.apply-view__langs .v-checkbox') ?? [])
      expect(boxes.map((b) => b.getAttribute('aria-checked'))).toEqual(['false', 'false', 'false'])
    })

    it('everything but a language: blocks with the language error', async () => {
      mount()
      await flush()
      await fillStep1()
      await fillStep2ExceptLanguages()

      nextBtn().click()
      await flush()

      expect(fieldErrorText('Выберите хотя бы один язык')).toBeDefined()
      expect(stepTitle()).toBe('Шаг 2: Опыт *')
    })

    it('checking a language closes the language error at once', async () => {
      mount()
      await flush()
      await fillStep1()
      await fillStep2ExceptLanguages()
      nextBtn().click()
      await flush()

      checkboxByLabel('Украинский').click()
      await flush()

      expect(fieldErrorText('Выберите хотя бы один язык')).toBeUndefined()
    })

    it('valid step 2 advances to step 3', async () => {
      mount()
      await flush()
      await fillStep1()
      await fillStep2()

      expect(stepTitle()).toBe('Шаг 3: Документы *')
    })
  })

  // ===========================================================================
  describe('onBack (.vue:315-321) -- preserves data (measured, not assumed)', () => {
    it('going back from step 2 to step 1 keeps the already-entered name', async () => {
      mount()
      await flush()
      await fillStep1('Борис Кузнецов')
      expect(stepTitle()).toBe('Шаг 2: Опыт *')

      headerBackBtn().click()
      await flush()

      expect(stepTitle()).toBe('Шаг 1: Профиль *')
      expect(inputByLabel('Имя Фамилия').value).toBe('Борис Кузнецов')
    })

    it.each([
      ['nothing behind it, leads home (FE-467)', null, 'home'],
      ['a screen behind it, goes there', { back: '/x' }, 'back'],
    ] as const)('at step 1, back does not decrement: %s', async (_what, state, goes) => {
      window.history.replaceState(state, '')
      onTestFinished(() => window.history.replaceState(null, ''))
      replace.mockClear()
      mount()
      await flush()

      headerBackBtn().click()
      await flush()

      expect(replace.mock.calls).toEqual(goes === 'home' ? [[{ name: 'user-dashboard' }]] : [])
      expect(back).toHaveBeenCalledTimes(goes === 'back' ? 1 : 0)
      expect(stepTitle()).toBe('Шаг 1: Профиль *')
    })

    it('going back from step 3 to step 2 keeps the already-selected method chip active', async () => {
      mount()
      await flush()
      await fillStep1()
      await fillStep2()
      expect(stepTitle()).toBe('Шаг 3: Документы *')

      headerBackBtn().click()
      await flush()

      expect(stepTitle()).toBe('Шаг 2: Опыт *')
      expect(chipByText('Медитация')?.getAttribute('aria-pressed')).not.toBe('false')
      expect(bioField().value).toBe('Практикую 5 лет, веду группы для начинающих.') // bio also preserved
    })
  })

  // ===========================================================================
  // PROMPT №565 (T23-2): .apply-view__content (.vue:40) is ONE persistent
  // scrolling container reused across all 3 steps -- the v-if/v-else-if chain
  // only swaps its CHILDREN. A watch(step, ...) (.vue:249-256) resets its
  // scrollTop to 0 on every transition. happy-dom has no real layout/overflow
  // engine -- .scrollTop here is a plain writable numeric property, not a
  // simulation of an actual scrollable viewport, so this proves the WATCHER
  // fires on every direction, not that a real browser visually scrolls to
  // the top (that half is unverifiable by this harness -- see the report).
  describe('scroll reset on step transition (PROMPT №565, T23-2)', () => {
    function contentEl(): HTMLElement {
      const el = host?.querySelector<HTMLElement>('.apply-view__content')
      if (!el) throw new Error('.apply-view__content did not render')
      return el
    }

    it('1 -> 2 (goToStep2): scrollTop resets to 0', async () => {
      mount()
      await flush()
      contentEl().scrollTop = 240

      await fillStep1()

      expect(stepTitle()).toBe('Шаг 2: Опыт *')
      expect(contentEl().scrollTop).toBe(0)
    })

    it('2 -> 3 (goToStep3, the reported case): scrollTop resets to 0', async () => {
      mount()
      await flush()
      await fillStep1()
      contentEl().scrollTop = 180

      await fillStep2()

      expect(stepTitle()).toBe('Шаг 3: Документы *')
      expect(contentEl().scrollTop).toBe(0)
    })

    it('2 -> 1 (onBack): scrollTop resets to 0', async () => {
      mount()
      await flush()
      await fillStep1()
      contentEl().scrollTop = 150

      headerBackBtn().click()
      await flush()

      expect(stepTitle()).toBe('Шаг 1: Профиль *')
      expect(contentEl().scrollTop).toBe(0)
    })

    it('3 -> 2 (onBack): scrollTop resets to 0', async () => {
      mount()
      await flush()
      await fillStep1()
      await fillStep2()
      contentEl().scrollTop = 300

      headerBackBtn().click()
      await flush()

      expect(stepTitle()).toBe('Шаг 2: Опыт *')
      expect(contentEl().scrollTop).toBe(0)
    })
  })

  // ===========================================================================
  describe('submit payload shape (.vue:381-395)', () => {
    it('assembles the exact payload: methods, only the picked language, mapped experience_years, trimmed bio, and no word of the documents', async () => {
      mount()
      await flush()
      await fillStep1('Анна Иванова')
      await fillStep2()

      consentBox().click()
      await flush()
      submitBtn().click()
      await flush()

      expect(mastersApi.applyMaster).toHaveBeenCalledWith({
        profile: { display_name: 'Анна Иванова', email: null, phone: null },
        experience: {
          methods: ['Медитация — Медитация молчания'],
          languages: ['Українська'],
          experience_years: 2,
          bio: 'Практикую 5 лет, веду группы для начинающих.',
        },
      })
    })

    it('email/phone are trimmed and sent when filled', async () => {
      mount()
      await flush()
      setValue(inputByLabel('Имя Фамилия'), 'Анна Иванова')
      await flush()
      setValue(inputByLabel('E-mail'), '  anna@example.com  ')
      await flush()
      setValue(inputByLabel('Телефон'), '  +79991234567  ')
      await flush()
      acceptBox().click()
      await flush()
      nextBtn().click()
      await flush()
      await fillStep2()
      consentBox().click()
      await flush()
      submitBtn().click()
      await flush()

      const call = firstApplication()
      expect(call.profile.email).toBe('anna@example.com')
      expect(call.profile.phone).toBe('+79991234567')
    })

    it('sends the checked languages in list order, not tap order', async () => {
      mount()
      await flush()
      await fillStep1()
      await fillStep2ExceptLanguages()
      checkboxByLabel('Украинский').click()
      await flush()
      checkboxByLabel('Русский').click()
      await flush()
      nextBtn().click()
      await flush()
      skipBtn().click()
      await flush()

      expect(firstApplication().experience.languages).toEqual(['Русский', 'Українська'])
    })

    it('a language unchecked again is not sent', async () => {
      mount()
      await flush()
      await fillStep1()
      await fillStep2ExceptLanguages()
      checkboxByLabel('Русский').click()
      await flush()
      checkboxByLabel('Украинский').click()
      await flush()
      checkboxByLabel('Русский').click() // the wrong tap taken back
      await flush()
      nextBtn().click()
      await flush()
      skipBtn().click()
      await flush()

      expect(firstApplication().experience.languages).toEqual(['Українська'])
    })

    it('a different EXPERIENCE_OPTIONS pick maps to its own integer, proving the mapping is read per-option, not hardcoded', async () => {
      mount()
      await flush()
      await fillStep1()
      await fillStep2('7') // i18n:masterScreens.masterApply.experience.5_10
      skipBtn().click()
      await flush()

      expect(firstApplication().experience.experience_years).toBe(7)
    })
  })

  // ===========================================================================
  describe('skipDocuments (.vue:370,374, «Пропустить») -- payload identical, only the consent gate differs', () => {
    it('normal submit WITHOUT docsConsent checked: blocked, no api call', async () => {
      mount()
      await flush()
      await fillStep1()
      await fillStep2()

      submitBtn().click()
      await flush()

      expect(fieldErrorText('Необходимо дать согласие')).toBeDefined()
      expect(mastersApi.applyMaster).not.toHaveBeenCalled()
    })

    it('«Пропустить» bypasses the docsConsent gate entirely -- same payload shape as a normal submit', async () => {
      mount()
      await flush()
      await fillStep1()
      await fillStep2()

      skipBtn().click() // docsConsent still false
      await flush()

      expect(mastersApi.applyMaster).toHaveBeenCalledTimes(1)
      expect(Object.keys(firstApplication()).sort()).toEqual(['experience', 'profile'])
    })
  })

  // ===========================================================================
  describe('submit success -- TWO different outcomes by res.status (see banner)', () => {
    it('normal application (status="pending"): sessionStorage MASTER_APPLIED_KEY set, stale rejection-seen key removed, toast + push to master-pending', async () => {
      localStorage.setItem(masterRejectionSeenKey('user_1'), '1')
      vi.mocked(mastersApi.applyMaster).mockResolvedValue(applyResponse({ status: 'pending' }))
      mount()
      await flush()
      await fillStep1()
      await fillStep2()
      skipBtn().click()
      await flush()

      expect(sessionStorage.getItem(MASTER_APPLIED_KEY)).toBe('1')
      expect(localStorage.getItem(masterRejectionSeenKey('user_1'))).toBeNull()
      expect(toastSuccess).toHaveBeenCalledWith('Заявка отправлена!')
      expect(push).toHaveBeenCalledWith({ name: 'master-pending' })
      expect(mastersApi.getMyMasterProfile).not.toHaveBeenCalled()
    })

    it('self-provision (status="verified"): the profile refetched, toast + push to master-dashboard, NEITHER storage key touched', async () => {
      localStorage.setItem(masterRejectionSeenKey('user_1'), '1') // pre-existing, must survive
      vi.mocked(mastersApi.applyMaster).mockResolvedValue(applyResponse({ status: 'verified' }))
      mount()
      await flush()
      await fillStep1()
      await fillStep2()
      skipBtn().click()
      await flush()
      // The forced profile refetch goes through the Colada cache: a few more
      // microtasks than a bare call.
      await new Promise((resolve) => setTimeout(resolve, 0))

      expect(mastersApi.getMyMasterProfile).toHaveBeenCalledTimes(1)
      expect(toastSuccess).toHaveBeenCalledWith('Профиль создан')
      expect(push).toHaveBeenCalledWith({ name: 'master-dashboard' })
      expect(sessionStorage.getItem(MASTER_APPLIED_KEY)).toBeNull()
      expect(localStorage.getItem(masterRejectionSeenKey('user_1'))).toBe('1') // untouched
    })

    it('self-provision over a profile already held this session still asks the server again', async () => {
      // The profile is held for the whole session (queries/master.ts): a
      // lazy load would keep the old verdict and the guard would bounce the
      // fresh master off the dashboard.
      vi.mocked(mastersApi.applyMaster).mockResolvedValue(applyResponse({ status: 'verified' }))
      mount()
      await flush()
      vi.mocked(mastersApi.getMyMasterProfile).mockResolvedValueOnce({
        status: 'rejected',
      } as MasterProfileResponse)
      await loadMasterProfile()
      vi.mocked(mastersApi.getMyMasterProfile).mockClear()

      await fillStep1()
      await fillStep2()
      skipBtn().click()
      await flush()
      await new Promise((resolve) => setTimeout(resolve, 0))

      expect(mastersApi.getMyMasterProfile).toHaveBeenCalledTimes(1)
      expect(cachedMasterProfile().profile).toEqual({})
    })

    it('authStore.user = null: the normal-path storage write for MASTER_APPLIED_KEY still happens; the localStorage removal is safely skipped (no crash)', async () => {
      useAuthStore().user = null
      vi.mocked(mastersApi.applyMaster).mockResolvedValue(applyResponse({ status: 'pending' }))
      mount()
      await flush()
      await fillStep1()
      await fillStep2()
      skipBtn().click()
      await flush()

      expect(sessionStorage.getItem(MASTER_APPLIED_KEY)).toBe('1')
      expect(push).toHaveBeenCalledWith({ name: 'master-pending' })
    })
  })

  // ===========================================================================
  describe('submit failure -- the write-order finding-class check (see banner)', () => {
    it('failure (generic Error): fallback toast, NEITHER storage write happens, no navigation -- the user is NOT left believing they applied', async () => {
      localStorage.setItem(masterRejectionSeenKey('user_1'), '1')
      vi.mocked(mastersApi.applyMaster).mockRejectedValue(new Error('ECONNRESET'))
      mount()
      await flush()
      await fillStep1()
      await fillStep2()
      skipBtn().click()
      await flush()

      expect(toastError).toHaveBeenCalledWith('Не удалось отправить заявку')
      expect(sessionStorage.getItem(MASTER_APPLIED_KEY)).toBeNull()
      expect(localStorage.getItem(masterRejectionSeenKey('user_1'))).toBe('1') // untouched, not removed
      expect(push).not.toHaveBeenCalled()
      expect(stepTitle()).toBe('Шаг 3: Документы *') // still here, not navigated away
    })

    it('failure (ApiResponseError): toasts the generic fallback (unmapped code)', async () => {
      // B8 (PROMPT №747): 'already_applied' is not a real backend code --
      // unmapped, lands on the call site's own fallback (.vue:438).
      vi.mocked(mastersApi.applyMaster).mockRejectedValue(
        new ApiResponseError(409, 'Заявка уже подана', 'already_applied'),
      )
      mount()
      await flush()
      await fillStep1()
      await fillStep2()
      skipBtn().click()
      await flush()

      expect(toastError).toHaveBeenCalledWith('Не удалось отправить заявку')
    })
  })

  // ===========================================================================
  describe('the submitting guard (.vue:371) -- handler-level, confirmed present (see banner)', () => {
    it('a same-tick double click on «Отправить» reaches applyMaster ONCE', async () => {
      let resolveApply!: (v: MasterApplyResponse) => void
      vi.mocked(mastersApi.applyMaster).mockImplementation(
        () =>
          new Promise((resolve) => {
            resolveApply = resolve
          }),
      )
      mount()
      await flush()
      await fillStep1()
      await fillStep2()
      consentBox().click()
      await flush()

      const btn = submitBtn()
      btn.click()
      btn.click() // no await -- synchronous guard, not a DOM :disabled race
      await flush()

      expect(mastersApi.applyMaster).toHaveBeenCalledTimes(1)
      resolveApply(applyResponse())
      await flush()
    })

    it('CROSS-BUTTON: clicking «Отправить» then «Пропустить» in the same tick still reaches applyMaster ONCE -- the guard is shared', async () => {
      let resolveApply!: (v: MasterApplyResponse) => void
      vi.mocked(mastersApi.applyMaster).mockImplementation(
        () =>
          new Promise((resolve) => {
            resolveApply = resolve
          }),
      )
      mount()
      await flush()
      await fillStep1()
      await fillStep2()
      consentBox().click()
      await flush()

      submitBtn().click()
      skipBtn().click() // no await -- same tick, different button, SAME submit()
      await flush()

      expect(mastersApi.applyMaster).toHaveBeenCalledTimes(1)
      resolveApply(applyResponse())
      await flush()
    })

    it('the submit button is disabled while the application is in flight', async () => {
      let resolveApply!: (v: MasterApplyResponse) => void
      vi.mocked(mastersApi.applyMaster).mockImplementation(
        () =>
          new Promise((resolve) => {
            resolveApply = resolve
          }),
      )
      mount()
      await flush()
      await fillStep1()
      await fillStep2()
      consentBox().click()
      await flush()

      submitBtn().click()
      await flush() // let :loading="submitting" paint
      expect(submitBtn().disabled).toBe(true)
      resolveApply(applyResponse())
      await flush()
    })
  })

  // ===========================================================================
  describe('onUpload -- an honest stub of the profile photo alone', () => {
    it('clicking the photo zone toasts the stub, no api call', async () => {
      mount()
      await flush()
      await fillStep1()
      await fillStep2()

      uploadButtonByText('Загрузить фото')?.click()
      await flush()

      expect(toastInfo).toHaveBeenCalledWith('Загрузка файлов пока недоступна')
      expect(mastersApi.applyMaster).not.toHaveBeenCalled()
    })
  })

  // ===========================================================================
  describe('the education documents (BE-137, BE-338)', () => {
    const DOCUMENT: MasterDocumentResponse = {
      id: 'd1',
      title: 'Диплом',
      institution: 'КНУ',
      year: 2015,
      content_type: 'application/pdf',
      size_bytes: 10,
      status: 'draft',
      created_at: '2026-12-22T10:00:00Z',
    }
    const REQUIRED = 'document.required'

    async function toStep3(): Promise<void> {
      mount()
      await flush()
      await fillStep1()
      await fillStep2()
    }

    it('asks for no identity document', async () => {
      await toStep3()
      expect(host?.textContent).not.toMatch(/паспорт|удостоверени|passport/i)
      // The pair: the step and its zone are there.
      expect(host?.querySelector('.edu-docs')).not.toBeNull()
    })

    it('one uploaded: no way round the consent to process it', async () => {
      vi.mocked(mastersApi.getMyDocuments).mockResolvedValue({ documents: [DOCUMENT] })
      await toStep3()

      expect(host?.textContent).toContain('Диплом, КНУ, 2015')
      expect(buttonByText('Пропустить')).toBeUndefined()
      submitBtn().click()
      await flush()
      expect(mastersApi.applyMaster).not.toHaveBeenCalled()

      consentBox().click()
      await flush()
      submitBtn().click()
      await flush()
      expect(mastersApi.applyMaster).toHaveBeenCalledTimes(1)
    })

    it('required and none uploaded: says so, sends nothing, offers no skip', async () => {
      vi.mocked(settingsApi.getAppSettings).mockResolvedValue({
        ...APP_SETTINGS_START,
        education_document_required: true,
      })
      await toStep3()

      expect(buttonByText('Пропустить')).toBeUndefined()
      consentBox().click()
      await flush()
      submitBtn().click()
      await flush()
      expect(fieldErrorText(REQUIRED)).toBeDefined()
      expect(mastersApi.applyMaster).not.toHaveBeenCalled()
    })

    it('required and the list did not load: the server is asked', async () => {
      vi.mocked(settingsApi.getAppSettings).mockResolvedValue({
        ...APP_SETTINGS_START,
        education_document_required: true,
      })
      vi.mocked(mastersApi.getMyDocuments).mockRejectedValue(new Error('offline'))
      await toStep3()

      consentBox().click()
      await flush()
      submitBtn().click()
      await flush()
      expect(mastersApi.applyMaster).toHaveBeenCalledTimes(1)
    })

    it('the setting turned on meanwhile: the refusal is said at the documents, skip goes', async () => {
      vi.mocked(mastersApi.applyMaster).mockRejectedValue(
        new ApiResponseError(422, 'required', 'education_document_required'),
      )
      await toStep3()

      skipBtn().click()
      await flush()
      expect(fieldErrorText(REQUIRED)).toBeDefined()
      expect(stepTitle()).toBe('Шаг 3: Документы *')
      expect(buttonByText('Пропустить')).toBeUndefined()
      expect(toastError).not.toHaveBeenCalled()
      expect(push).not.toHaveBeenCalled()
    })
  })
})

// FE-411: an admin who switched to the master role without a master profile
// lands on this form; the screen before it refuses that role.
describe('MasterApplyView: back from step 1 at a computer (FE-411)', () => {
  beforeEach(() => {
    pinia = createPinia()
    setActivePinia(pinia)
    back.mockReset()
    push.mockReset()
  })

  afterEach(() => {
    app?.unmount()
    host?.remove()
    app = null
    host = null
    vi.unstubAllGlobals()
  })

  it.each([
    { who: 'an admin', built: true, allowed: ['user', 'master', 'admin'], toConsole: true },
    { who: 'an applicant', built: true, allowed: ['user'], toConsole: false },
    {
      who: 'an admin, no switch',
      built: false,
      allowed: ['user', 'master', 'admin'],
      toConsole: false,
    },
  ])('$who: console = $toConsole', async ({ built, allowed, toConsole }) => {
    window.history.replaceState({ back: '/x' }, '')
    onTestFinished(() => window.history.replaceState(null, ''))
    vi.stubGlobal('__MASTER_WEB__', built)
    const auth = useAuthStore()
    auth.user = user({
      role: 'master',
      role_switch: { allowed_roles: allowed },
    } as Partial<UserResponse>)
    const switchRole = vi.spyOn(auth, 'switchRole').mockResolvedValue({} as UserResponse)
    mount()
    await flush()

    document.querySelector<HTMLElement>('.v-header button')?.click()
    await flush()

    expect(switchRole.mock.calls).toEqual(toConsole ? [['admin']] : [])
    expect(back).toHaveBeenCalledTimes(toConsole ? 0 : 1)
    expect(push.mock.calls).toEqual(toConsole ? [[{ name: 'console-dashboard' }]] : [])
  })
})

describe('MasterApplyView: gender (BE-393)', () => {
  const asked = { ...APP_SETTINGS_START, master_gender_enabled: true }

  function genderRadio(label: string): HTMLButtonElement | undefined {
    return Array.from(host?.querySelectorAll<HTMLButtonElement>('[role="radio"]') ?? []).find(
      (r) => r.textContent?.trim() === label,
    )
  }

  async function skipToSend(): Promise<void> {
    await fillStep2()
    skipBtn().click()
    await flush()
  }

  it('an instance that does not ask shows no field and sends no gender', async () => {
    mount()
    await flush()
    expect(host?.querySelector('[role="radiogroup"]')).toBeNull()

    await fillStep1()
    await skipToSend()

    expect(firstApplication().profile).not.toHaveProperty('gender')
  })

  it('an instance that asks holds step 1 until one is picked, then sends it', async () => {
    vi.mocked(settingsApi.getAppSettings).mockResolvedValue(asked)
    mount()
    await flush()

    await fillStep1()
    expect(stepTitle()).toBe('Шаг 1: Профиль *')
    expect(fieldErrorText('Выберите пол')).toBeDefined()

    genderRadio('Мужчина')?.click()
    await flush()
    expect(fieldErrorText('Выберите пол')).toBeUndefined()

    nextBtn().click()
    await flush()
    await skipToSend()

    expect(firstApplication().profile.gender).toBe('male')
  })

  it('a gender_required refusal brings step 1 back with the field, settings unread', async () => {
    vi.mocked(settingsApi.getAppSettings).mockRejectedValue(new Error('offline'))
    vi.mocked(mastersApi.applyMaster).mockRejectedValueOnce(
      new ApiResponseError(422, 'Gender is required', 'gender_required'),
    )
    mount()
    await flush()
    await fillStep1()
    await skipToSend()

    expect(stepTitle()).toBe('Шаг 1: Профиль *')
    expect(fieldErrorText('Выберите пол')).toBeDefined()
    expect(toastError).not.toHaveBeenCalled()

    genderRadio('Женщина')?.click()
    await flush()
    nextBtn().click()
    await flush()
    nextBtn().click() // step 2 keeps what it held
    await flush()
    skipBtn().click()
    await flush()

    expect(vi.mocked(mastersApi.applyMaster).mock.calls[1]?.[0].profile.gender).toBe('female')
    expect(push).toHaveBeenCalledWith({ name: 'master-pending' })
  })
})

describe('MasterApplyView: topics (BE-314)', () => {
  const asked = { ...APP_SETTINGS_START, master_topics_enabled: true }
  const ANXIETY = { id: 'anxiety', label: 'Тревога' }
  const BURNOUT = { id: 'burnout', label: 'Выгорание' }
  const TOPICS = [ANXIETY, BURNOUT]

  function text(): string {
    return host?.textContent ?? ''
  }

  async function openStep2(): Promise<void> {
    mount()
    await flush()
    await fillStep1()
  }

  async function skipToSend(): Promise<void> {
    await fillStep2()
    skipBtn().click()
    await flush()
  }

  async function pick(label: string): Promise<void> {
    checkboxByLabel(label).click()
    await flush()
  }

  function topicBoxes(): string[] {
    return Array.from(host?.querySelectorAll('.apply-view__topics .v-checkbox__label') ?? []).map(
      (l) => l.textContent?.trim() ?? '',
    )
  }

  beforeEach(() => {
    vi.mocked(settingsApi.getAppSettings).mockResolvedValue(asked)
    vi.mocked(topicsApi.getTopics).mockResolvedValue({ topics: TOPICS })
  })

  it('an instance that does not ask shows no field, reads no list and sends no topics', async () => {
    vi.mocked(settingsApi.getAppSettings).mockResolvedValue(APP_SETTINGS_START)
    await openStep2()
    expect(topicBoxes()).toEqual([])

    await skipToSend()

    expect(topicsApi.getTopics).not.toHaveBeenCalled()
    expect(firstApplication().experience).not.toHaveProperty('topic_ids')
  })

  it('an instance that asks holds step 2 until one is picked, then sends them in the list order', async () => {
    await openStep2()
    expect(topicBoxes()).toEqual(['Тревога', 'Выгорание'])

    await fillStep2()
    expect(stepTitle()).toBe('Шаг 2: Опыт *')
    expect(fieldErrorText('Выберите хотя бы одну тему')).toBeDefined()

    await pick('Выгорание')
    expect(fieldErrorText('Выберите хотя бы одну тему')).toBeUndefined()
    await pick('Тревога')
    nextBtn().click()
    await flush()
    skipBtn().click()
    await flush()

    expect(firstApplication().experience.topic_ids).toEqual(['anxiety', 'burnout'])
  })

  it('an instance that asks with an empty list draws no field and does not hold the step', async () => {
    vi.mocked(topicsApi.getTopics).mockResolvedValue({ topics: [] })
    await openStep2()

    expect(text()).not.toContain('Темы запросов')
    await fillStep2()
    expect(stepTitle()).toBe('Шаг 3: Документы *')
  })

  it('a failed list holds the step and offers a retry', async () => {
    vi.mocked(topicsApi.getTopics).mockRejectedValueOnce(new Error('offline'))
    await openStep2()

    await fillStep2()
    expect(stepTitle()).toBe('Шаг 2: Опыт *')
    expect(fieldErrorText('Выберите хотя бы одну тему')).toBeDefined()

    buttonByText('Повторить')?.click()
    await flush()
    expect(topicBoxes()).toEqual(['Тревога', 'Выгорание'])
  })

  it('a topics_required refusal brings step 2 back with the field, settings unread', async () => {
    vi.mocked(settingsApi.getAppSettings).mockRejectedValue(new Error('offline'))
    vi.mocked(mastersApi.applyMaster).mockRejectedValueOnce(
      new ApiResponseError(422, 'At least one topic is required', 'topics_required'),
    )
    await openStep2()
    await skipToSend()

    expect(stepTitle()).toBe('Шаг 2: Опыт *')
    expect(fieldErrorText('Выберите хотя бы одну тему')).toBeDefined()
    expect(toastError).not.toHaveBeenCalled()

    await pick('Тревога')
    nextBtn().click()
    await flush()
    skipBtn().click()
    await flush()

    expect(vi.mocked(mastersApi.applyMaster).mock.calls[1]?.[0].experience.topic_ids).toEqual([
      'anxiety',
    ])
    expect(push).toHaveBeenCalledWith({ name: 'master-pending' })
  })

  it('a refusal where the list is empty says so instead of looping silently', async () => {
    vi.mocked(topicsApi.getTopics).mockResolvedValue({ topics: [] })
    vi.mocked(mastersApi.applyMaster).mockRejectedValueOnce(
      new ApiResponseError(422, 'At least one topic is required', 'topics_required'),
    )
    await openStep2()
    await skipToSend()

    expect(stepTitle()).toBe('Шаг 2: Опыт *')
    expect(text()).toContain('Темы ещё не добавлены. Напишите в поддержку.')
  })

  it('a hidden topic is read away from the list and is not sent again', async () => {
    vi.mocked(mastersApi.applyMaster).mockRejectedValueOnce(
      new ApiResponseError(422, 'Only shown topics can be chosen', 'topic_unavailable'),
    )
    await openStep2()
    await pick('Тревога')
    await pick('Выгорание')
    await fillStep2()
    // The admin hides the anxiety topic while the applicant is on step 3.
    vi.mocked(topicsApi.getTopics).mockResolvedValue({ topics: [BURNOUT] })
    skipBtn().click()
    await flush()

    expect(stepTitle()).toBe('Шаг 2: Опыт *')
    expect(topicBoxes()).toEqual(['Выгорание'])
    expect(fieldErrorText('Список тем изменился')).toBeDefined()

    nextBtn().click()
    await flush()
    skipBtn().click()
    await flush()
    expect(vi.mocked(mastersApi.applyMaster).mock.calls[1]?.[0].experience.topic_ids).toEqual([
      'burnout',
    ])
  })
})

describe('MasterApplyView: what the profile fields take (FE-550)', () => {
  const email = (): HTMLInputElement => inputByLabel('E-mail')
  const phone = (): HTMLInputElement => inputByLabel('Телефон')

  it('holds each field to its limit', async () => {
    mount()
    await flush()

    expect(inputByLabel('Имя Фамилия').maxLength).toBe(100)
    expect(inputByLabel('Имя Фамилия').autocomplete).toBe('name')
    expect(email().maxLength).toBe(254)
    // No native maxlength on the phone: it would cut a paste before the cleaner.
    expect(phone().hasAttribute('maxlength')).toBe(false)

    await fillStep1()
    expect(bioField().maxLength).toBe(2000)
  })

  it('cleans a pasted phone and keeps it within 30 characters', async () => {
    mount()
    await flush()

    setValue(phone(), '+380 (67) 123-45-67 моб.')
    await flush()
    expect(phone().value).toBe('+380671234567')

    setValue(phone(), '1'.repeat(40))
    await flush()
    expect(phone().value).toBe('1'.repeat(30))
  })

  it('judges the address when the field is left, not while it is typed', async () => {
    mount()
    await flush()

    setValue(email(), 'anna')
    await flush()
    expect(inputErrorText('E-mail')).toBe('')

    email().dispatchEvent(new FocusEvent('blur'))
    await flush()
    expect(inputErrorText('E-mail')).toBe('Это не похоже на адрес почты.')
  })

  it('does not go on with an address that is not one; an empty one is allowed', async () => {
    mount()
    await flush()
    setValue(inputByLabel('Имя Фамилия'), 'Анна Иванова')
    setValue(email(), 'anna@nowhere')
    await flush()
    acceptBox().click()
    await flush()

    nextBtn().click()
    await flush()
    expect(stepTitle()).toBe('Шаг 1: Профиль *')
    expect(inputErrorText('E-mail')).toBe('Это не похоже на адрес почты.')
    expect(document.activeElement).toBe(email())

    setValue(email(), '')
    await flush()
    nextBtn().click()
    await flush()
    expect(stepTitle()).not.toBe('Шаг 1: Профиль *')
  })
})
