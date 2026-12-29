// =============================================================================
// VELO Frontend -- EditProfileView Screen Tests (probekit-screen-test v1.9)
// =============================================================================
//
// 663 lines, largest untested user screen, ranked by value not size: 5 stores
// worth of data, a real edit ladder, and a balance DISPLAYED in the
// delete-account modal.
//
// PATTERN C (hybrid + local FORM), and genuinely three layers this time, not
// two -- classified by reading every import, not guessing:
//   - STORE HALF: authStore.user (real useAuthStore) and the master profile
//     (real Colada query, composables/queries/master.ts, master role only).
//     Their API seams (@/api/users' updateMe, @/api/masters'
//     getMyMasterProfile) are mocked.
//   - DIRECT-CALL HALF: submitMethodChangeRequest / updateMasterLanguages
//     (.vue:218,290,336) called straight from the screen, bypassing any
//     store action -- a THIRD seam, @/api/masters again (same module as
//     getMyMasterProfile, so one vi.mock covers all three, but they are
//     driven and asserted as the three independent behaviours they are).
//   - LOCAL-FORM HALF: `form` (reactive: firstName/lastName/bio,
//     .vue:371-376), `selectedMethods`/`selectedLanguages` (refs seeded by a
//     `watch(..., {immediate:true})` off the store data, .vue:265-272,
//     307-314), and the whole delete-modal state (showDeleteModal/
//     delConsent/delConfirmText). Driven by real DOM interaction (type into
//     the input, click the chip, click the checkbox), never by reaching into
//     the refs directly -- mocking this half instead of driving it through
//     the DOM would assert the test's own fixture, not the screen (skill's
//     Pattern C warning).
//   A FOURTH module needs mocking for a reason neither the operator's recon
//   nor the light recon named: the real (unstubbed, per velo-idiom §2) child
//   MethodTaxonomyPicker reads the catalog itself (@/api/taxonomy's
//   getActiveTaxonomy through composables/queries/taxonomy). Its chips are the
//   server's rows and nothing else (FE-374), so the mock answers a small
//   catalog.
//
// A REAL FINDING, not fixed here (see the report): the file's own header
// comment (.vue:13-14,19,28) documents a Phone field with detailed
// validation rules -- and NOTHING in the template, the `form` reactive
// object, or onSave's body-building references phone at all. Grepped
// case-insensitively: every "phone" in this file is inside a comment. Either
// a real product gap (backend UserResponse/UserUpdate both carry `phone`,
// checked in api/generated.ts) or intentionally removed and never
// documented as such -- flagged, not touched (out of scope for a test task).
//
// MONEY (NBSP, velo-idiom §11): formattedBalance (.vue:459) is the ONLY
// money on this screen, shown in the delete modal when a master has a
// forfeitable balance. Asserted through norm() with the ESCAPES from the
// skill (\u00A0/\u202F/\u2009), and the fixture/expected string were typed
// directly into this file via the Write tool -- never through a shell
// heredoc, which eats the NBSP before the test ever sees it (the trap has
// already bitten four agents per the skill's own history).
//
// THE DELETE IS A STUB (operator rule, .vue:448-451,498-501): the real
// delete-forever + forfeit-balance endpoint does not exist yet.
// onConfirmDelete only toasts; it calls no API, pushes no route. Every delete
// test below asserts exactly that -- the stub toast fires and NOTHING else
// does -- so the day Zod ships the real endpoint and this screen is wired to
// it, these tests turn red as the changelog, per the operator's instruction.
//
// TELEPORTED MODAL (SC-13, the expensive one): VModal wraps its overlay in a
// Transition (VModal.vue:20-21), teleported to document.body. A closed
// overlay survives app.unmount() (Vue awaits a transitionend happy-dom never
// fires) and would poison the NEXT test's document.body.querySelector. The
// afterEach purge below is NOT the defensive-precedent copy this repo's other
// dashboard tests carry "just in case" -- this screen genuinely opens
// VModal, so it is load-bearing. Queried via document.body, never host
// (SC-07) -- host.querySelector would silently find nothing and read as
// "modal didn't open".
//
// v-if throughout (grepped this file, MethodTaxonomyPicker.vue, VModal.vue,
// VCheckbox.vue): zero v-show, so SC-14 does not apply.
//
// TRAP SURFACES CHECKED: window.location / navigator.clipboard /
// history.state / IntersectionObserver / ResizeObserver -- grepped, zero
// hits, none of those seams needed. scrollIntoView (used by
// revealConfirmField, .vue:478, and useKeyboardFieldScroll's onFieldFocus)
// is present in this repo's happy-dom as a real no-op function (probed
// directly: typeof === 'function', calling it does not throw) -- no stub
// needed, and onFieldFocus is never triggered here (no test focuses a
// field), so its window.visualViewport / setTimeout path never runs.
//
// No order dependence: every test mounts its own app + fresh Pinia.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { setLocale } from '@/locales'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import { setActivePinia, createPinia, type Pinia } from 'pinia'
import { PiniaColada, useQueryCache } from '@pinia/colada'
import { coladaOptions } from '@/composables/queries/setup'
import { keys } from '@/composables/queries/keys'
import { loadMasterProfile } from '@/composables/queries/master'
import EditProfileView from '@/views/user/EditProfileView.vue'
import * as mastersApi from '@/api/masters'
import * as usersApi from '@/api/users'
import * as taxonomyApi from '@/api/taxonomy'
import * as topicsApi from '@/api/topics'
import * as settingsApi from '@/api/settings'
import { APP_SETTINGS_START } from '@/utils/appSettings'
import { catalogOf, TEST_CATALOG } from '@/utils/taxonomy.test.fixture'
import { useAuthStore } from '@/stores/auth'
import { ApiResponseError } from '@/api/client'
import type {
  MasterDocumentResponse,
  MasterProfileResponse,
  MethodChangeRequest,
  UserResponse,
} from '@/api/types'

vi.mock('@/api/masters')
vi.mock('@/api/users')
// The catalog the methods picker reads (see banner).
vi.mock('@/api/taxonomy')
vi.mock('@/api/settings')
vi.mock('@/api/topics')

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

// -----------------------------------------------------------------------------
// Fixtures
// -----------------------------------------------------------------------------

function user(overrides: Partial<UserResponse> = {}): UserResponse {
  return {
    id: 'user_1',
    telegram_id: 1,
    role: 'user',
    first_name: 'Аня',
    last_name: 'Иванова',
    avatar_url: null,
    timezone: 'UTC',
    language: 'ru',
    is_active: true,
    balance_cents: 0,
    created_at: '2026-01-01T00:00:00Z',
    last_login_at: null,
    onboarding_completed: true,
    master_onboarding_completed: false,
    phone: null,
    bio: 'Люблю практики',
    email: 'anya@example.com',
    has_password: false,
    role_switch: null,
    birth_date: null,
    request_topic_ids: [],
    request_text: null,
    ...overrides,
  }
}

function methodChangeRequest(overrides: Partial<MethodChangeRequest> = {}): MethodChangeRequest {
  return {
    status: 'pending',
    proposed_methods: ['Медитация', 'Йога'],
    submitted_at: '2026-07-01T00:00:00Z',
    decided_at: null,
    decided_by: null,
    reject_reason: null,
    ...overrides,
  }
}

function masterProfile(overrides: Partial<MasterProfileResponse> = {}): MasterProfileResponse {
  return {
    user_id: 'user_1',
    status: 'verified',
    display_name: 'Аня',
    bio: null,
    methods: ['Медитация'],
    languages: ['Русский'],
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
    method_change_request: null,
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
  app = createApp(EditProfileView).use(createTestI18n())
  app.use(pinia).use(PiniaColada, coladaOptions)
  app.mount(host)
  return host
}

// COUNTED, not copied (velo-idiom §3). For a master, the profile query loads
// on mount (Colada) and the child MethodTaxonomyPicker reads the catalog in
// parallel. Neither is awaited by the caller. A refetch through the Colada
// cache after a submit takes a few more microtasks than a bare call, so the
// flush ends on a macrotask -- over-counting is harmless, under fails loudly.
async function flush(): Promise<void> {
  for (let i = 0; i < 10; i++) await nextTick()
  await new Promise((resolve) => setTimeout(resolve, 0))
}

function norm(s: string | null | undefined): string {
  return (s ?? '').replace(/[\u00A0\u202F\u2009]/g, ' ')
}
function text(): string {
  return norm(host?.textContent)
}

function inputByLabel(label: string): HTMLInputElement {
  const wrap = Array.from(host?.querySelectorAll<HTMLElement>('.v-input') ?? []).find(
    (w) => w.querySelector('.v-input__label')?.textContent?.trim() === label,
  )
  const el = wrap?.querySelector<HTMLInputElement>('input')
  if (!el) throw new Error(`no VInput labelled «${label}»`)
  return el
}
/** The labels of the text fields on screen. */
function labels(): (string | undefined)[] {
  return Array.from(host?.querySelectorAll('.v-input__label') ?? []).map((l) =>
    l.textContent?.trim(),
  )
}
function setValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  el.value = value
  el.dispatchEvent(new Event('input'))
}
/** The About field: a master's screen has the comment of a method request before it. */
function bioField(): HTMLTextAreaElement {
  const el = host?.querySelector<HTMLTextAreaElement>(
    '.v-textarea__field:not([data-testid="method-comment"])',
  )
  if (!el) throw new Error('bio textarea did not render')
  return el
}
function bioErrorText(): string {
  // The VFieldError row keeps its last text while collapsed (the collapse
  // animation needs it), so only an OPEN row counts as a shown error.
  const row = bioField().closest('.v-textarea')?.querySelector('.v-textarea__error')
  return row?.classList.contains('v-field-error--open') ? norm(row?.textContent).trim() : ''
}
/** Labels of every VInput on the screen, in render order. */
function inputLabels(): string[] {
  return Array.from(host?.querySelectorAll('.v-input .v-input__label') ?? []).map(
    (l) => l.textContent?.trim() ?? '',
  )
}
function buttonByText(t: string): HTMLButtonElement | undefined {
  return Array.from(host?.querySelectorAll<HTMLButtonElement>('button') ?? []).find(
    (b) => b.textContent?.trim() === t,
  )
}
function saveBtn(): HTMLButtonElement {
  const b = buttonByText('Сохранить')
  if (!b) throw new Error('Save button did not render')
  return b
}
function deleteOpenBtn(): HTMLButtonElement {
  const b = host?.querySelector<HTMLButtonElement>('.edit-profile__delete')
  if (!b) throw new Error('Delete-account button did not render')
  return b
}

// Modal is teleported to document.body (SC-07) -- never query `host` for it.
function modalOverlay(): HTMLElement | null {
  return document.body.querySelector<HTMLElement>('.v-modal__overlay')
}
// SC-13b: a closed VModal is NOT removed -- Vue parks it at
// `v-modal-leave-active` awaiting a transitionend happy-dom never fires, so
// `modalOverlay()` keeps finding it after close. `toBeNull()` on it never
// passes; this is the honest "did it close" check instead.
function modalIsOpen(): boolean {
  const el = modalOverlay()
  return !!el && !el.classList.contains('v-modal-leave-active')
}
function modalText(): string {
  return norm(modalOverlay()?.textContent)
}
function modalButtonByText(t: string): HTMLButtonElement | undefined {
  return Array.from(modalOverlay()?.querySelectorAll<HTMLButtonElement>('button') ?? []).find(
    (b) => b.textContent?.trim() === t,
  )
}
function consentCheckbox(): HTMLButtonElement | undefined {
  return modalOverlay()?.querySelector<HTMLButtonElement>('.v-checkbox') ?? undefined
}
function confirmTextInput(): HTMLInputElement | undefined {
  const wrap = modalOverlay()?.querySelector('.edit-profile__del-confirm-hint')?.parentElement
  return wrap?.querySelector<HTMLInputElement>('input') ?? undefined
}
function requireConfirmInput(): HTMLInputElement {
  const el = confirmTextInput()
  if (!el) throw new Error('confirmation-word input did not render')
  return el
}
function requireButton(label: string): HTMLButtonElement {
  const b = buttonByText(label)
  if (!b) throw new Error(`no button «${label}»`)
  return b
}

// Methods/languages chips live in different containers -- scoped so a method
// direction named the same as nothing here never collides with a language.
function methodChip(labelText: string): HTMLButtonElement | undefined {
  return Array.from(host?.querySelectorAll<HTMLButtonElement>('.mtp__chips .v-chip') ?? []).find(
    (c) => c.textContent?.trim() === labelText,
  )
}
function languageChip(labelText: string): HTMLButtonElement | undefined {
  return Array.from(
    host?.querySelectorAll<HTMLButtonElement>('.edit-profile__methods-chips .v-chip') ?? [],
  ).find((c) => c.textContent?.trim() === labelText)
}
function methodsSubmitBtn(): HTMLButtonElement | undefined {
  return buttonByText('Отправить на проверку')
}
function languagesSaveBtn(): HTMLButtonElement | undefined {
  return buttonByText('Сохранить языки')
}

// The birth date row (FE-449) and its wheel sheet, teleported to document.body.
function birthField(): HTMLButtonElement {
  const el = host?.querySelector<HTMLButtonElement>('.birth-date-field__trigger')
  if (!el) throw new Error('the birth date field did not render')
  return el
}
function birthSheet(): HTMLElement {
  const el = document.body.querySelector<HTMLElement>(
    '.v-sheet__overlay:not(.v-sheet-leave-active)',
  )
  if (!el) throw new Error('the birth date sheet is not open')
  return el
}
function sheetSaveBtn(): HTMLButtonElement {
  const el = birthSheet().querySelector<HTMLButtonElement>('.v-sheet__save')
  if (!el) throw new Error('the sheet has no save button')
  return el
}
/** Land the year wheel on `year`, as a finger would: scroll, then let the snap settle. */
function spinYearTo(year: string): void {
  const wheel = birthSheet().querySelectorAll<HTMLElement>('.v-wheel')[2]
  if (!wheel) throw new Error('the year wheel did not render')
  const items = Array.from(wheel.querySelectorAll('.v-wheel__item'))
  const index = items.findIndex((item) => item.textContent?.trim() === year)
  if (index < 0) throw new Error(`no year ${year} on the wheel`)
  vi.useFakeTimers()
  wheel.scrollTop = index * 38
  wheel.dispatchEvent(new Event('scroll'))
  vi.advanceTimersByTime(140)
  vi.useRealTimers()
}

// -----------------------------------------------------------------------------

beforeEach(() => {
  pinia = createPinia()
  setActivePinia(pinia)

  vi.mocked(usersApi.updateMe)
    .mockReset()
    .mockImplementation(async (body) => user(body as Partial<UserResponse>))
  vi.mocked(mastersApi.getMyMasterProfile).mockReset().mockResolvedValue(masterProfile())
  vi.mocked(mastersApi.submitMethodChangeRequest).mockReset().mockResolvedValue(masterProfile())
  vi.mocked(mastersApi.getMyDocuments).mockReset().mockResolvedValue({ documents: [] })
  vi.mocked(mastersApi.updateMasterLanguages).mockReset().mockResolvedValue(masterProfile())
  vi.mocked(mastersApi.updateMasterBio)
    .mockReset()
    .mockImplementation(async (bio) => masterProfile({ bio: bio.trim() || null }))
  vi.mocked(mastersApi.updateMasterDisplayName)
    .mockReset()
    .mockImplementation(async (display_name) => masterProfile({ display_name }))
  vi.mocked(mastersApi.updateMasterGender).mockReset().mockResolvedValue(masterProfile())
  vi.mocked(mastersApi.updateMasterTopics).mockReset().mockResolvedValue(masterProfile())
  vi.mocked(topicsApi.getTopics).mockReset().mockResolvedValue({ topics: [] })
  vi.mocked(settingsApi.getAppSettings).mockReset().mockResolvedValue(APP_SETTINGS_START)
  vi.mocked(taxonomyApi.getActiveTaxonomy).mockReset().mockResolvedValue(TEST_CATALOG)

  useAuthStore().user = user()

  push.mockReset()
  back.mockReset()
  toastError.mockReset()
  toastInfo.mockReset()
})

afterEach(() => {
  app?.unmount()
  host?.remove()
  app = null
  host = null

  // SC-13 -- load-bearing here, not defensive copy-paste. See banner.
  document.body
    .querySelectorAll('.v-modal__overlay, .v-sheet__overlay')
    .forEach((el) => el.remove())

  vi.clearAllMocks()
})

describe('EditProfileView', () => {
  // ===========================================================================
  describe('plain user (no master sections)', () => {
    it('does not render the methods or languages blocks', async () => {
      mount()
      await flush()

      expect(text()).not.toContain('Методы')
      expect(text()).not.toContain('Языки практик')
      expect(mastersApi.getMyMasterProfile).not.toHaveBeenCalled()
    })

    it('the delete modal has no balance section (no master profile)', async () => {
      mount()
      await flush()

      deleteOpenBtn().click()
      await flush()

      expect(modalText()).not.toContain('На вашем балансе')
      // No balance -> the confirm field is visible immediately (showConfirmField
      // = !hasBalance), not gated behind a consent checkbox.
      expect(consentCheckbox()).toBeUndefined()
      expect(confirmTextInput()).toBeDefined()
    })
  })

  // ===========================================================================
  describe('birth date: set and change (FE-449)', () => {
    it('shows the stored date in words and leaves an untouched one out of the save', async () => {
      useAuthStore().user = user({ birth_date: '1995-03-07' })
      mount()
      await flush()

      expect(norm(birthField().textContent).trim()).toBe('7 марта 1995 г.')
      // The field is the only control of the row: a date cannot be cleared (PM-44).
      expect(host?.querySelectorAll('.birth-date-field button')).toHaveLength(1)
      saveBtn().click()
      await flush()

      expect(usersApi.updateMe).not.toHaveBeenCalled()
    })

    it('sets a date: the one saved in the sheet is sent with the form', async () => {
      mount()
      await flush()
      expect(birthField().textContent?.trim()).toBe('Выбрать дату')

      birthField().click()
      await flush()
      sheetSaveBtn().click()
      await flush()
      saveBtn().click()
      await flush()

      expect(usersApi.updateMe).toHaveBeenCalledWith({ birth_date: '2000-01-01' })
    })

    it('changes a stored date', async () => {
      useAuthStore().user = user({ birth_date: '1995-03-07' })
      mount()
      await flush()

      birthField().click()
      await flush()
      spinYearTo('1990')
      await flush()
      sheetSaveBtn().click()
      await flush()
      saveBtn().click()
      await flush()

      expect(usersApi.updateMe).toHaveBeenCalledWith({ birth_date: '1990-03-07' })
    })
  })

  // ===========================================================================
  describe('profile fields: prefilled from the real user, saved as a partial diff', () => {
    it('prefills Имя/Фамилия/О себе from authStore.user', async () => {
      mount()
      await flush()

      expect(inputByLabel('Имя').value).toBe('Аня')
      expect(inputByLabel('Фамилия').value).toBe('Иванова')
      expect(bioField().value).toBe('Люблю практики')
    })

    it('no changes: toasts "Нет изменений" and calls no API', async () => {
      mount()
      await flush()

      saveBtn().click()
      await flush()

      expect(toastInfo).toHaveBeenCalledWith('Нет изменений')
      expect(usersApi.updateMe).not.toHaveBeenCalled()
      expect(push).not.toHaveBeenCalled()
      expect(back).not.toHaveBeenCalled()
    })

    it('changing ONE field sends a body with ONLY that field, and navigates back on success', async () => {
      mount()
      await flush()

      setValue(inputByLabel('Имя'), 'Мария')
      await flush()
      saveBtn().click()
      await flush()

      expect(usersApi.updateMe).toHaveBeenCalledWith({ first_name: 'Мария' })
      expect(toastInfo).toHaveBeenCalledWith('Профиль сохранён')
      expect(back).toHaveBeenCalledTimes(1)
    })

    it('changing bio to empty sends an empty string (clears it), not omitted', async () => {
      mount()
      await flush()

      setValue(bioField(), '')
      await flush()
      saveBtn().click()
      await flush()

      expect(usersApi.updateMe).toHaveBeenCalledWith({ bio: '' })
      expect(mastersApi.updateMasterBio).not.toHaveBeenCalled()
    })

    it('a blank first name is said at the field and nothing is saved (FE-550)', async () => {
      mount()
      await flush()

      setValue(inputByLabel('Имя'), '   ')
      await flush()
      // A brand text: with no package the screen shows the key's path.
      expect(text()).toContain('user.screens.editProfile.firstNameRequired')
      saveBtn().click()
      await flush()

      expect(usersApi.updateMe).not.toHaveBeenCalled()
      expect(toastError).toHaveBeenCalledWith('Проверьте правильность заполнения полей')
    })

    it('an account that has no first name yet is not held up by the empty field (FE-550)', async () => {
      useAuthStore().user = user({ first_name: null })
      mount()
      await flush()

      setValue(inputByLabel('Фамилия'), 'Петрова')
      await flush()
      expect(text()).not.toContain('user.screens.editProfile.firstNameRequired')
      saveBtn().click()
      await flush()

      expect(usersApi.updateMe).toHaveBeenCalledWith({ last_name: 'Петрова' })
    })

    it('a name takes what the backend takes: 100 characters each (FE-550)', async () => {
      mount()
      await flush()

      expect(inputByLabel('Имя').getAttribute('maxlength')).toBe('100')
      expect(inputByLabel('Фамилия').getAttribute('maxlength')).toBe('100')
    })

    it('About takes 2000 characters and a master name 100, as the backend does (FE-550)', async () => {
      useAuthStore().user = user({ role: 'master' })
      mount()
      await flush()

      expect(bioField().getAttribute('maxlength')).toBe('2000')
      expect(inputByLabel('Имя Фамилия').getAttribute('maxlength')).toBe('100')
    })

    it('a stored name longer than the limit opens whole and is not sent back (FE-550)', async () => {
      const long = 'Ж'.repeat(140)
      useAuthStore().user = user({ first_name: long })
      mount()
      await flush()

      expect(inputByLabel('Имя').value).toBe(long)
      saveBtn().click()
      await flush()
      expect(usersApi.updateMe).not.toHaveBeenCalled()
    })

    it('an emptied surname is cleared with null, not refused as an empty string', async () => {
      mount()
      await flush()

      setValue(inputByLabel('Фамилия'), '  ')
      await flush()
      saveBtn().click()
      await flush()

      expect(usersApi.updateMe).toHaveBeenCalledWith({ last_name: null })
      expect(mastersApi.updateMasterDisplayName).not.toHaveBeenCalled()
      expect(back).toHaveBeenCalledTimes(1)
    })

    it('save error: ApiResponseError shows the mapped table phrase for validation_error, does not navigate', async () => {
      // B8 (PROMPT №747): 'validation_error' IS a real code -- assigned by
      // the frontend itself for any raw Pydantic 422 (client.ts:195), added
      // to the table as part of this repair round. extractApiError now
      // returns its phrase regardless of the mocked detail text.
      vi.mocked(usersApi.updateMe).mockRejectedValue(
        new ApiResponseError(422, 'Имя слишком длинное', 'validation_error'),
      )
      mount()
      await flush()

      setValue(inputByLabel('Имя'), 'Мария')
      await flush()
      saveBtn().click()
      await flush()

      expect(toastError).toHaveBeenCalledWith('Проверьте введённые данные')
      expect(back).not.toHaveBeenCalled()
    })

    it('save error: a non-ApiResponseError toasts the fallback, not a raw exception (SC-05)', async () => {
      vi.mocked(usersApi.updateMe).mockRejectedValue(new Error('ECONNRESET'))
      mount()
      await flush()

      setValue(inputByLabel('Имя'), 'Мария')
      await flush()
      saveBtn().click()
      await flush()

      expect(toastError).toHaveBeenCalledWith('Не удалось сохранить профиль')
      expect(back).not.toHaveBeenCalled()
    })
  })

  // ===========================================================================
  describe('no E-mail field (FE-281, part 1)', () => {
    // The account address is data the backend confirms (BE-265): PATCH
    // /users/me no longer takes `email`, and the screen must not offer it.
    it('renders no E-mail input and a save never carries an email key, even for a user who has an address', async () => {
      // The default fixture user holds 'anya@example.com'.
      expect(useAuthStore().user?.email).toBe('anya@example.com')
      mount()
      await flush()

      expect(inputLabels()).toEqual(['Имя', 'Фамилия'])
      expect(host?.querySelector('input[type="email"]')).toBeNull()
      expect(text()).not.toContain('anya@example.com')

      // Other fields still save; the address is neither shown, sent, nor cleared.
      setValue(inputByLabel('Имя'), 'Мария')
      setValue(bioField(), 'Новое описание')
      await flush()
      saveBtn().click()
      await flush()

      expect(usersApi.updateMe).toHaveBeenCalledTimes(1)
      const body = vi.mocked(usersApi.updateMe).mock.calls[0]?.[0]
      expect(body).toEqual({ first_name: 'Мария', bio: 'Новое описание' })
      expect(body).not.toHaveProperty('email')
    })
  })

  // ===========================================================================
  describe('bio validation', () => {
    it('over 2000 chars blocks Save with an inline error; at the boundary it does not', async () => {
      mount()
      await flush()

      setValue(bioField(), 'a'.repeat(2001))
      await flush()
      expect(bioErrorText()).toBe('Не более 2000 символов')

      saveBtn().click()
      await flush()
      expect(toastError).toHaveBeenCalledWith('Проверьте правильность заполнения полей')
      expect(usersApi.updateMe).not.toHaveBeenCalled()

      setValue(bioField(), 'a'.repeat(2000))
      await flush()
      expect(bioErrorText()).toBe('')
    })
  })

  // ===========================================================================
  describe('change photo (stub)', () => {
    it('toasts the stub message and calls nothing', async () => {
      mount()
      await flush()

      buttonByText('Изменить фото')?.click()
      await flush()

      expect(toastInfo).toHaveBeenCalledWith('Опция временно недоступна')
    })
  })

  // ===========================================================================
  describe('master: methods block', () => {
    it('a failed profile read shows an error with Retry instead of an empty editable form, languages included (FE-242)', async () => {
      vi.mocked(mastersApi.getMyMasterProfile).mockRejectedValueOnce(new Error('500'))
      useAuthStore().user = user({ role: 'master' })
      mount()
      await flush()

      expect(host?.querySelector('[data-testid="screen-error"]')).not.toBeNull()
      expect(methodsSubmitBtn()).toBeUndefined()
      // "Save languages" would overwrite the real languages with an empty set.
      expect(languagesSaveBtn()).toBeUndefined()
      expect(host?.querySelector('.edit-profile__methods-chips')).toBeNull()
      expect(host?.querySelector('.v-textarea__field')).toBeNull()

      vi.mocked(mastersApi.getMyMasterProfile).mockResolvedValue(
        masterProfile({
          methods: ['Медитация'],
          languages: ['Русский'],
          method_change_request: null,
        }),
      )
      requireButton('Повторить').click()
      await flush()

      expect(host?.querySelector('[data-testid="screen-error"]')).toBeNull()
      expect(methodsSubmitBtn()).toBeDefined()
      expect(languagesSaveBtn()).toBeDefined()
    })

    it('pending: shows the readonly picker + badge, NO submit button, and does not treat it as editable', async () => {
      vi.mocked(mastersApi.getMyMasterProfile).mockResolvedValue(
        masterProfile({ method_change_request: methodChangeRequest() }),
      )
      useAuthStore().user = user({ role: 'master' })
      mount()
      await flush()

      expect(text()).toContain('Ожидает подтверждения')
      expect(methodsSubmitBtn()).toBeUndefined()
    })

    it('rejected: shows the reject reason and the editable picker (not readonly)', async () => {
      vi.mocked(mastersApi.getMyMasterProfile).mockResolvedValue(
        masterProfile({
          method_change_request: methodChangeRequest({
            status: 'rejected',
            reject_reason: 'Недостаточно опыта',
          }),
        }),
      )
      useAuthStore().user = user({ role: 'master' })
      mount()
      await flush()

      expect(text()).toContain('Прошлый запрос отклонён: Недостаточно опыта')
      expect(methodsSubmitBtn()).toBeDefined()
    })

    it('editable: submit is disabled until the selection actually changes, then submits the flat set and refetches', async () => {
      vi.mocked(mastersApi.getMyMasterProfile).mockResolvedValue(
        masterProfile({ methods: ['Медитация'], method_change_request: null }),
      )
      useAuthStore().user = user({ role: 'master' })
      mount()
      await flush()

      expect(methodsSubmitBtn()?.disabled).toBe(true)

      // Real DOM interaction with the REAL (unstubbed) child picker -- adds a
      // second direction from the mocked catalog (see banner).
      methodChip('Йога')?.click()
      await flush()

      expect(methodsSubmitBtn()?.disabled).toBe(false)

      methodsSubmitBtn()?.click()
      await flush()

      expect(mastersApi.submitMethodChangeRequest).toHaveBeenCalledWith(
        ['Медитация', 'Йога'],
        '',
        null,
      )
      expect(toastInfo).toHaveBeenCalledWith('Запрос на смену методов отправлен на проверку')
      // .vue:292 -- refetch so the pending badge appears on the fresh profile.
      expect(mastersApi.getMyMasterProfile).toHaveBeenCalledTimes(2)
    })

    it('the comment goes with the request and is kept when it fails (FE-515)', async () => {
      vi.mocked(mastersApi.getMyMasterProfile).mockResolvedValue(
        masterProfile({ methods: ['Медитация'], method_change_request: null }),
      )
      vi.mocked(mastersApi.submitMethodChangeRequest).mockRejectedValueOnce(
        new ApiResponseError(500, 'down'),
      )
      useAuthStore().user = user({ role: 'master' })
      mount()
      await flush()
      const comment = (): HTMLTextAreaElement | null =>
        host?.querySelector<HTMLTextAreaElement>('[data-testid="method-comment"]') ?? null
      expect(comment()?.maxLength).toBe(1000)

      const field = comment() as HTMLTextAreaElement
      field.value = 'Прошла обучение'
      field.dispatchEvent(new Event('input'))
      await flush()
      // A comment alone is not a request.
      expect(methodsSubmitBtn()?.disabled).toBe(true)

      methodChip('Йога')?.click()
      await flush()
      methodsSubmitBtn()?.click()
      await flush()
      expect(comment()?.value).toBe('Прошла обучение')

      methodsSubmitBtn()?.click()
      await flush()
      expect(mastersApi.submitMethodChangeRequest).toHaveBeenLastCalledWith(
        ['Медитация', 'Йога'],
        'Прошла обучение',
        null,
      )
      expect(comment()?.value).toBe('')
    })

    it('a catalog that changes under the screen keeps what the master has picked (FE-374)', async () => {
      vi.mocked(mastersApi.getMyMasterProfile).mockResolvedValue(
        masterProfile({ methods: ['Медитация'], method_change_request: null }),
      )
      useAuthStore().user = user({ role: 'master' })
      mount()
      await flush()
      methodChip('Йога')?.click()
      await flush()

      // The app comes back to the foreground and the catalog has a new row.
      vi.mocked(taxonomyApi.getActiveTaxonomy).mockResolvedValue(
        catalogOf(['meditation', 'Медитация'], ['yoga', 'Йога'], ['dance', 'Танец']),
      )
      document.dispatchEvent(new Event('visibilitychange'))
      await vi.waitFor(() => expect(methodChip('Танец')).toBeDefined())
      await flush()

      expect(methodChip('Йога')?.className).toContain('v-chip--active')
      expect(methodsSubmitBtn()?.disabled).toBe(false)
    })

    it('submit error: ApiResponseError falls back to the generic message (unmapped code); generic error falls back too (SC-05)', async () => {
      // B8 (PROMPT №747): 'request_pending' is not a real backend code --
      // unmapped, lands on the call site's own fallback (.vue:297).
      vi.mocked(mastersApi.getMyMasterProfile).mockResolvedValue(
        masterProfile({ methods: ['Медитация'], method_change_request: null }),
      )
      vi.mocked(mastersApi.submitMethodChangeRequest).mockRejectedValue(
        new ApiResponseError(409, 'Запрос уже отправлен', 'request_pending'),
      )
      useAuthStore().user = user({ role: 'master' })
      mount()
      await flush()

      methodChip('Йога')?.click()
      await flush()
      methodsSubmitBtn()?.click()
      await flush()

      expect(toastError).toHaveBeenCalledWith('Не удалось отправить запрос')
    })
  })

  // The words of the document are the brand package's: the texts here are keys.
  describe('master: the document of a method request (FE-518)', () => {
    const KEY = 'user.screens.editProfile.methods.document'
    const DIPLOMA: MasterDocumentResponse = {
      id: 'd1',
      title: 'Diploma',
      institution: 'KNU',
      year: 2015,
      content_type: 'application/pdf',
      size_bytes: 10,
      status: 'on_review',
      created_at: '2026-12-22T10:00:00Z',
    }
    const radio = (label: string): HTMLButtonElement | undefined =>
      Array.from(host?.querySelectorAll<HTMLButtonElement>('.method-doc .v-radio') ?? []).find(
        (el) => el.textContent?.trim() === label,
      )
    const consent = (): HTMLButtonElement | null =>
      host?.querySelector<HTMLButtonElement>('.method-doc__consent .v-checkbox') ?? null

    /** A master with a changed set and the documents open. */
    async function openDocuments(): Promise<void> {
      vi.mocked(mastersApi.getMyMasterProfile).mockResolvedValue(
        masterProfile({ methods: ['Медитация'], method_change_request: null }),
      )
      vi.mocked(mastersApi.getMyDocuments).mockResolvedValue({ documents: [DIPLOMA] })
      useAuthStore().user = user({ role: 'master' })
      mount()
      await flush()
      methodChip('Йога')?.click()
      requireButton(`${KEY}.add`).click()
      await vi.waitFor(() => expect(radio('Diploma, KNU, 2015')).toBeDefined())
    }

    it('is not sent without the consent, and goes with the request once it is given', async () => {
      await openDocuments()
      radio('Diploma, KNU, 2015')?.click()
      await flush()

      methodsSubmitBtn()?.click()
      await flush()
      expect(mastersApi.submitMethodChangeRequest).not.toHaveBeenCalled()
      expect(text()).toContain(`${KEY}.consentRequired`)

      consent()?.click()
      await flush()
      methodsSubmitBtn()?.click()
      await flush()
      expect(mastersApi.submitMethodChangeRequest).toHaveBeenCalledExactlyOnceWith(
        ['Медитация', 'Йога'],
        '',
        'd1',
      )
      // Sent: the next request starts with none, and the list is read again.
      expect(consent()).toBeNull()
      expect(mastersApi.getMyDocuments).toHaveBeenCalledTimes(2)
    })

    it('holds the request while a document is on its way', async () => {
      await openDocuments()
      radio('Diploma, KNU, 2015')?.click()
      await flush()
      consent()?.click()
      vi.mocked(mastersApi.uploadMyDocument).mockReturnValueOnce(new Promise(() => {}))
      const fields = host?.querySelectorAll<HTMLInputElement>('.edu-form .v-input__field')
      for (const [i, value] of ['Course', 'KNU', '2020'].entries())
        setValue(fields?.[i] as HTMLInputElement, value)
      await flush()
      const input = host?.querySelector<HTMLInputElement>('.edu-form input[type="file"]')
      Object.defineProperty(input, 'files', { value: [new File(['x'], 'a.pdf')] })
      input?.dispatchEvent(new Event('change'))
      // Before the button is disabled, and after.
      methodsSubmitBtn()?.click()
      await flush()
      expect(methodsSubmitBtn()?.disabled).toBe(true)
      expect(mastersApi.submitMethodChangeRequest).not.toHaveBeenCalled()
    })

    it('holds the document while the request is on its way, and gives it back when refused', async () => {
      await openDocuments()
      radio('Diploma, KNU, 2015')?.click()
      await flush()
      consent()?.click()
      await flush()
      let refuse: (e: Error) => void = () => {}
      vi.mocked(mastersApi.submitMethodChangeRequest).mockReturnValueOnce(
        new Promise((_, reject) => (refuse = reject)),
      )
      methodsSubmitBtn()?.click()
      await flush()
      expect(mastersApi.submitMethodChangeRequest).toHaveBeenCalledOnce()
      const uploadButton = host?.querySelector<HTMLButtonElement>('.edu-form__upload')
      expect(uploadButton?.disabled).toBe(true)
      radio(`${KEY}.none`)?.click()
      await flush()
      expect(consent()).not.toBeNull()

      refuse(new ApiResponseError(500, 'down'))
      await vi.waitFor(() => expect(uploadButton?.disabled).toBe(false))
      radio(`${KEY}.none`)?.click()
      await flush()
      expect(consent()).toBeNull()
    })

    it('asks for no consent when the master takes the document back', async () => {
      await openDocuments()
      radio('Diploma, KNU, 2015')?.click()
      await flush()
      radio(`${KEY}.none`)?.click()
      await flush()
      expect(consent()).toBeNull()

      methodsSubmitBtn()?.click()
      await flush()
      expect(mastersApi.submitMethodChangeRequest).toHaveBeenCalledExactlyOnceWith(
        ['Медитация', 'Йога'],
        '',
        null,
      )
    })

    it('a document an admin deleted meanwhile is let go, with its own words', async () => {
      await openDocuments()
      radio('Diploma, KNU, 2015')?.click()
      await flush()
      consent()?.click()
      vi.mocked(mastersApi.submitMethodChangeRequest).mockRejectedValueOnce(
        new ApiResponseError(404, 'Document not found', 'document_not_found'),
      )
      vi.mocked(mastersApi.getMyDocuments).mockResolvedValue({ documents: [] })
      await flush()

      methodsSubmitBtn()?.click()
      await vi.waitFor(() => expect(toastError).toHaveBeenCalledWith('education.viewer.gone'))
      await vi.waitFor(() => expect(radio('Diploma, KNU, 2015')).toBeUndefined())
      expect(consent()).toBeNull()
      expect(methodsSubmitBtn()?.disabled).toBe(false)
    })
  })

  // ===========================================================================
  describe('master: the note about changing methods (FE-407)', () => {
    // setLocale switches the real singleton the screen reads (locales/testing.ts).
    afterEach(() => setLocale('ru'))

    it('keeps a space between its parts in ru, uk and en, following a switch on the open screen', async () => {
      useAuthStore().user = user({ role: 'master' })
      mount()
      await flush()
      const note = (): string => text().replace(/\s+/g, ' ')

      expect(note()).toContain('администратора. Запрос')
      expect(note()).toContain('занимает не более')

      await setLocale('uk')
      await flush()
      expect(note()).toContain('адміністратора. Запит')
      expect(note()).toContain('триває не більше')

      await setLocale('en')
      await flush()
      expect(note()).toContain('confirmation. The request')
      expect(note()).toContain('takes no more than')
    })
  })

  // ===========================================================================
  describe('master: languages block', () => {
    it('save is disabled until changed, then sends the toggled set and refetches', async () => {
      vi.mocked(mastersApi.getMyMasterProfile).mockResolvedValue(
        masterProfile({ languages: ['Русский'] }),
      )
      useAuthStore().user = user({ role: 'master' })
      mount()
      await flush()

      expect(languagesSaveBtn()?.disabled).toBe(true)

      // A chip is named in the interface language, the save sends the stored value.
      languageChip('Английский')?.click()
      await flush()
      expect(languagesSaveBtn()?.disabled).toBe(false)

      languagesSaveBtn()?.click()
      await flush()

      expect(mastersApi.updateMasterLanguages).toHaveBeenCalledWith(['Русский', 'English'])
      expect(toastInfo).toHaveBeenCalledWith('Языки сохранены')
      expect(mastersApi.getMyMasterProfile).toHaveBeenCalledTimes(2)
    })

    it('clearing to an empty set is allowed (unlike methods) and still enables Save', async () => {
      vi.mocked(mastersApi.getMyMasterProfile).mockResolvedValue(
        masterProfile({ languages: ['Русский'] }),
      )
      useAuthStore().user = user({ role: 'master' })
      mount()
      await flush()

      languageChip('Русский')?.click()
      await flush()

      expect(languagesSaveBtn()?.disabled).toBe(false)
    })
  })

  // ===========================================================================
  describe('master: About is the master profile text (BE-391)', () => {
    /** A master whose application text differs from the person's own About. */
    function asMaster(bio: string | null = 'Веду медитации'): void {
      vi.mocked(mastersApi.getMyMasterProfile).mockResolvedValue(masterProfile({ bio }))
      useAuthStore().user = user({ role: 'master' })
    }

    it('shows the text of the master profile, not the own About of the person', async () => {
      asMaster()
      mount()
      await flush()

      expect(bioField().value).toBe('Веду медитации')
    })

    it('saves a changed text to the master profile only, cut at its edges', async () => {
      asMaster()
      mount()
      await flush()

      setValue(bioField(), '  Новый текст \n')
      await flush()
      saveBtn().click()
      await flush()

      expect(mastersApi.updateMasterBio).toHaveBeenCalledWith('Новый текст')
      expect(usersApi.updateMe).not.toHaveBeenCalled()
      expect(toastInfo).toHaveBeenCalledWith('Профиль сохранён')
      expect(back).toHaveBeenCalledTimes(1)
    })

    it('sends the name and the text to the master profile, nothing to the person (BE-127)', async () => {
      asMaster()
      mount()
      await flush()

      setValue(inputByLabel('Имя Фамилия'), 'Мария')
      setValue(bioField(), 'Новый текст')
      await flush()
      saveBtn().click()
      await flush()

      expect(mastersApi.updateMasterDisplayName).toHaveBeenCalledWith('Мария')
      expect(usersApi.updateMe).not.toHaveBeenCalled()
      expect(mastersApi.updateMasterBio).toHaveBeenCalledWith('Новый текст')
    })

    it('leaves an untouched text out of the save, even one stored with edge spaces', async () => {
      asMaster(' Веду медитации\n')
      mount()
      await flush()

      saveBtn().click()
      await flush()

      expect(toastInfo).toHaveBeenCalledWith('Нет изменений')
      expect(mastersApi.updateMasterBio).not.toHaveBeenCalled()
      expect(usersApi.updateMe).not.toHaveBeenCalled()
    })

    it('does not let a stored text be erased: an error at the field, nothing saved', async () => {
      asMaster()
      mount()
      await flush()

      setValue(inputByLabel('Имя Фамилия'), 'Мария')
      setValue(bioField(), '  \n ')
      await flush()
      expect(bioErrorText()).toBe('Пожалуйста, расскажите о себе')

      saveBtn().click()
      await flush()

      expect(toastError).toHaveBeenCalledWith('Проверьте правильность заполнения полей')
      expect(mastersApi.updateMasterBio).not.toHaveBeenCalled()
      expect(usersApi.updateMe).not.toHaveBeenCalled()
      expect(back).not.toHaveBeenCalled()
    })

    it('a master with no text saves the rest with an empty field', async () => {
      asMaster(null)
      mount()
      await flush()

      setValue(inputByLabel('Имя Фамилия'), 'Мария')
      await flush()
      expect(bioErrorText()).toBe('')

      saveBtn().click()
      await flush()

      expect(mastersApi.updateMasterDisplayName).toHaveBeenCalledWith('Мария')
      expect(usersApi.updateMe).not.toHaveBeenCalled()
      expect(mastersApi.updateMasterBio).not.toHaveBeenCalled()
      expect(back).toHaveBeenCalledTimes(1)
    })

    it('shows the saved text when the screen opens again, with no second read', async () => {
      asMaster()
      mount()
      await flush()

      setValue(bioField(), 'Новый текст')
      await flush()
      saveBtn().click()
      await flush()
      app?.unmount()
      host?.remove()
      mount()
      await flush()

      expect(bioField().value).toBe('Новый текст')
      expect(mastersApi.getMyMasterProfile).toHaveBeenCalledTimes(1)
    })

    /**
     * The profile does not refetch on focus; in the background it is re-read by
     * the router guards (FE-166), under a screen that stays mounted.
     */
    async function rereadInBackground(bio: string): Promise<void> {
      vi.mocked(mastersApi.getMyMasterProfile).mockResolvedValue(masterProfile({ bio }))
      await loadMasterProfile(useQueryCache(pinia), { force: true })
      await flush()
      expect(mastersApi.getMyMasterProfile).toHaveBeenCalledTimes(2)
    }

    it('follows a background re-read of the profile while the field is untouched', async () => {
      asMaster()
      mount()
      await flush()

      await rereadInBackground('Текст от администратора')

      expect(bioField().value).toBe('Текст от администратора')
    })

    it('a background re-read of the profile keeps typed, unsaved text', async () => {
      asMaster()
      mount()
      await flush()

      setValue(bioField(), 'Мой черновик')
      await rereadInBackground('Текст от администратора')

      expect(bioField().value).toBe('Мой черновик')
    })

    it('a failed save of the text names it, keeps it and stays on the screen', async () => {
      // A code with no phrase of its own, with a trace: the two must still read well.
      const unknown = new ApiResponseError(502, 'bad gateway', 'something_new')
      unknown.traceId = 'abc123def456'
      vi.mocked(mastersApi.updateMasterBio).mockRejectedValueOnce(unknown)
      asMaster()
      mount()
      await flush()

      setValue(bioField(), 'Новый текст')
      await flush()
      saveBtn().click()
      await flush()

      expect(toastError).toHaveBeenCalledWith(
        '«О себе» не сохранилось. Попробуйте ещё раз · код abc123',
      )
      expect(back).not.toHaveBeenCalled()
      expect(bioField().value).toBe('Новый текст')
    })

    it('when only the text fails after the name was saved, says which, and a retry sends just it', async () => {
      // A code with a phrase of its own: it must not hide which part failed.
      vi.mocked(mastersApi.updateMasterBio).mockRejectedValueOnce(
        new ApiResponseError(500, 'boom', 'internal_error'),
      )
      asMaster()
      mount()
      await flush()

      setValue(inputByLabel('Имя Фамилия'), 'Мария')
      setValue(bioField(), 'Новый текст')
      await flush()
      saveBtn().click()
      await flush()

      expect(toastError).toHaveBeenCalledWith(
        '«О себе» не сохранилось. Внутренняя ошибка сервера. Попробуйте ещё раз',
      )
      expect(toastInfo).not.toHaveBeenCalled()
      expect(back).not.toHaveBeenCalled()

      saveBtn().click()
      await flush()

      expect(mastersApi.updateMasterDisplayName).toHaveBeenCalledTimes(1)
      expect(mastersApi.updateMasterBio).toHaveBeenCalledTimes(2)
      expect(back).toHaveBeenCalledTimes(1)
    })

    it('a failed save of the name sends no text and blames the profile', async () => {
      vi.mocked(mastersApi.updateMasterDisplayName).mockRejectedValueOnce(new Error('offline'))
      asMaster()
      mount()
      await flush()

      setValue(inputByLabel('Имя Фамилия'), 'Мария')
      setValue(bioField(), 'Новый текст')
      await flush()
      saveBtn().click()
      await flush()

      expect(toastError).toHaveBeenCalledWith('Не удалось сохранить профиль')
      expect(mastersApi.updateMasterBio).not.toHaveBeenCalled()
    })

    it('while the profile is unread there is no name to edit, and nothing is sent', async () => {
      vi.mocked(mastersApi.getMyMasterProfile).mockRejectedValue(new Error('500'))
      useAuthStore().user = user({ role: 'master' })
      mount()
      await flush()

      expect(labels()).not.toContain('Имя Фамилия')
      expect(labels()).not.toContain('Имя')

      saveBtn().click()
      await flush()

      expect(toastInfo).toHaveBeenCalledWith('Нет изменений')
      expect(mastersApi.updateMasterDisplayName).not.toHaveBeenCalled()
      expect(usersApi.updateMe).not.toHaveBeenCalled()
    })
  })

  // ===========================================================================
  describe('master: one name field, the master profile name (BE-127)', () => {
    beforeEach(() => {
      vi.mocked(mastersApi.getMyMasterProfile).mockResolvedValue(
        masterProfile({ display_name: 'Анна Тихая' }),
      )
      useAuthStore().user = user({ role: 'master' })
    })

    it('stands in place of the two account fields and is prefilled from the profile', async () => {
      mount()
      await flush()

      expect(inputByLabel('Имя Фамилия').value).toBe('Анна Тихая')
      expect(labels()).not.toContain('Имя')
      expect(labels()).not.toContain('Фамилия')
    })

    it('goes to the master profile, cut at its edges, and not to the account', async () => {
      mount()
      await flush()

      setValue(inputByLabel('Имя Фамилия'), '  Анна Громкая ')
      await flush()
      saveBtn().click()
      await flush()

      expect(mastersApi.updateMasterDisplayName).toHaveBeenCalledWith('Анна Громкая')
      expect(usersApi.updateMe).not.toHaveBeenCalled()
      expect(back).toHaveBeenCalledTimes(1)
    })

    it('an emptied name is an error at the field, nothing is sent', async () => {
      mount()
      await flush()

      setValue(inputByLabel('Имя Фамилия'), '   ')
      await flush()
      expect(host?.textContent).toContain('Пожалуйста, введите имя и фамилию')
      saveBtn().click()
      await flush()

      expect(mastersApi.updateMasterDisplayName).not.toHaveBeenCalled()
      expect(back).not.toHaveBeenCalled()
    })

    it('a name the server refuses (past 100) says so at the field until it is edited', async () => {
      vi.mocked(mastersApi.updateMasterDisplayName).mockRejectedValueOnce(
        new ApiResponseError(422, 'too long', 'validation_error'),
      )
      mount()
      await flush()

      setValue(inputByLabel('Имя Фамилия'), 'а'.repeat(101))
      await flush()
      saveBtn().click()
      await flush()

      expect(host?.textContent).toContain('Проверьте введённые данные')
      expect(inputByLabel('Имя Фамилия').getAttribute('aria-invalid')).toBe('true')
      expect(toastError).not.toHaveBeenCalled()
      expect(back).not.toHaveBeenCalled()

      setValue(inputByLabel('Имя Фамилия'), 'Анна')
      await flush()
      expect(inputByLabel('Имя Фамилия').getAttribute('aria-invalid')).not.toBe('true')
    })
  })

  // ===========================================================================
  describe('master: gender block (BE-393)', () => {
    const asked = { ...APP_SETTINGS_START, master_gender_enabled: true }

    function genderRadio(label: string): HTMLButtonElement | undefined {
      return Array.from(host?.querySelectorAll<HTMLButtonElement>('[role="radio"]') ?? []).find(
        (r) => r.textContent?.trim() === label,
      )
    }

    async function open(gender: MasterProfileResponse['gender']): Promise<void> {
      vi.mocked(settingsApi.getAppSettings).mockResolvedValue(asked)
      vi.mocked(mastersApi.getMyMasterProfile).mockResolvedValue(masterProfile({ gender }))
      useAuthStore().user = user({ role: 'master' })
      mount()
      await flush()
    }

    it('is absent where the instance does not ask for it', async () => {
      vi.mocked(mastersApi.getMyMasterProfile).mockResolvedValue(
        masterProfile({ gender: 'female' }),
      )
      useAuthStore().user = user({ role: 'master' })
      mount()
      await flush()

      expect(text()).not.toContain('Женщина')
      expect(buttonByText('Сохранить пол')).toBeUndefined()
    })

    it('starts empty for a master who has none, with Save locked until a pick', async () => {
      await open(null)

      expect(host?.querySelector('[role="radio"][aria-checked="true"]')).toBeNull()
      expect(buttonByText('Сохранить пол')?.disabled).toBe(true)

      genderRadio('Мужчина')?.click()
      await flush()

      expect(buttonByText('Сохранить пол')?.disabled).toBe(false)
    })

    it('saves the changed pick and refetches', async () => {
      await open('female')
      expect(genderRadio('Женщина')?.getAttribute('aria-checked')).toBe('true')
      expect(buttonByText('Сохранить пол')?.disabled).toBe(true)

      genderRadio('Мужчина')?.click()
      await flush()
      requireButton('Сохранить пол').click()
      await flush()

      expect(mastersApi.updateMasterGender).toHaveBeenCalledWith('male')
      expect(toastInfo).toHaveBeenCalledWith('Пол сохранён')
      expect(mastersApi.getMyMasterProfile).toHaveBeenCalledTimes(2)
    })

    it('a same-tick double click saves once', async () => {
      await open('female')
      genderRadio('Мужчина')?.click()
      await flush()

      const save = requireButton('Сохранить пол')
      save.click()
      save.click()
      await flush()

      expect(mastersApi.updateMasterGender).toHaveBeenCalledTimes(1)
    })

    it('a failed save says so and keeps the pick', async () => {
      vi.mocked(mastersApi.updateMasterGender).mockRejectedValue(new Error('500'))
      await open('female')

      genderRadio('Мужчина')?.click()
      await flush()
      requireButton('Сохранить пол').click()
      await flush()

      expect(toastError).toHaveBeenCalledWith('Не удалось сохранить пол')
      expect(genderRadio('Мужчина')?.getAttribute('aria-checked')).toBe('true')
      expect(buttonByText('Сохранить пол')?.disabled).toBe(false)
    })
  })

  // ===========================================================================
  describe('master: topics block (BE-314)', () => {
    const asked = { ...APP_SETTINGS_START, master_topics_enabled: true }
    const ANXIETY = { id: 'anxiety', label: 'Тревога' }
    const BURNOUT = { id: 'burnout', label: 'Выгорание' }

    function topicChip(label: string): HTMLButtonElement | undefined {
      return Array.from(
        host?.querySelectorAll<HTMLButtonElement>('.edit-profile__topics .v-chip') ?? [],
      ).find((c) => c.textContent?.trim() === label)
    }
    const pressed = (label: string) => topicChip(label)?.getAttribute('aria-pressed')
    const saveTopics = () => buttonByText('Сохранить темы')

    async function open(topicIds: string[], listed = [ANXIETY, BURNOUT]): Promise<void> {
      vi.mocked(settingsApi.getAppSettings).mockResolvedValue(asked)
      vi.mocked(topicsApi.getTopics).mockResolvedValue({ topics: listed })
      vi.mocked(mastersApi.getMyMasterProfile).mockResolvedValue(
        masterProfile({ topic_ids: topicIds }),
      )
      useAuthStore().user = user({ role: 'master' })
      mount()
      await flush()
    }

    it('is absent where the instance does not ask for topics: the list is not read', async () => {
      vi.mocked(topicsApi.getTopics).mockResolvedValue({ topics: [ANXIETY] })
      useAuthStore().user = user({ role: 'master' })
      mount()
      await flush()

      expect(saveTopics()).toBeUndefined()
      expect(topicsApi.getTopics).not.toHaveBeenCalled()
    })

    it('is absent where the list is empty', async () => {
      vi.mocked(settingsApi.getAppSettings).mockResolvedValue(asked)
      useAuthStore().user = user({ role: 'master' })
      mount()
      await flush()

      expect(topicsApi.getTopics).toHaveBeenCalled()
      expect(saveTopics()).toBeUndefined()
      expect(text()).not.toContain('Темы')
    })

    it('a person who is not a master gets no topics block (the list read is for the request, FE-483)', async () => {
      vi.mocked(settingsApi.getAppSettings).mockResolvedValue(asked)
      vi.mocked(topicsApi.getTopics).mockResolvedValue({ topics: [ANXIETY] })
      mount()
      await flush()

      expect(saveTopics()).toBeUndefined()
      expect(topicChip('Тревога')).toBeUndefined()
    })

    it('starts from the topics held, saves the new set in the list order and reads again', async () => {
      await open(['burnout'])
      expect(pressed('Выгорание')).toBe('true')
      expect(pressed('Тревога')).toBe('false')
      expect(saveTopics()?.disabled).toBe(true)

      topicChip('Тревога')?.click()
      await flush()
      vi.mocked(mastersApi.getMyMasterProfile).mockClear()
      requireButton('Сохранить темы').click()
      await flush()

      expect(mastersApi.updateMasterTopics).toHaveBeenCalledWith(['anxiety', 'burnout'])
      expect(mastersApi.getMyMasterProfile).toHaveBeenCalledTimes(1)
      expect(toastInfo).toHaveBeenCalledWith('Темы сохранены')
    })

    it('the last topic cannot be taken off: Save locks and says why', async () => {
      await open(['anxiety'])

      topicChip('Тревога')?.click()
      await flush()

      expect(saveTopics()?.disabled).toBe(true)
      expect(text()).toContain('Выберите хотя бы одну тему')

      // Another one instead of it is a change like any other.
      topicChip('Выгорание')?.click()
      await flush()
      expect(saveTopics()?.disabled).toBe(false)
      expect(text()).not.toContain('Выберите хотя бы одну тему')
    })

    it('a same-tick double click saves once', async () => {
      await open(['anxiety'])
      topicChip('Выгорание')?.click()
      await flush()

      const save = requireButton('Сохранить темы')
      save.click()
      save.click()
      await flush()

      expect(mastersApi.updateMasterTopics).toHaveBeenCalledTimes(1)
    })

    it('a topic hidden meanwhile leaves the chips, and the master is told', async () => {
      await open(['anxiety'])
      topicChip('Выгорание')?.click()
      await flush()
      vi.mocked(mastersApi.updateMasterTopics).mockRejectedValue(
        new ApiResponseError(422, 'Only shown topics can be chosen', 'topic_unavailable'),
      )
      vi.mocked(topicsApi.getTopics).mockResolvedValue({ topics: [ANXIETY] })

      requireButton('Сохранить темы').click()
      await flush()

      expect(topicChip('Выгорание')).toBeUndefined()
      expect(toastError).toHaveBeenCalledWith('Список тем изменился. Проверьте выбор')
      expect(pressed('Тревога')).toBe('true')
    })

    it('a topic hidden while the app was away leaves the chips on return, the pick stays', async () => {
      const SLEEP = { id: 'sleep', label: 'Сон' }
      await open(['anxiety'], [ANXIETY, BURNOUT, SLEEP])
      topicChip('Сон')?.click()
      await flush()

      vi.mocked(topicsApi.getTopics).mockResolvedValue({ topics: [ANXIETY, SLEEP] })
      document.dispatchEvent(new Event('visibilitychange'))
      await vi.waitFor(() => expect(topicChip('Выгорание')).toBeUndefined())

      expect(pressed('Тревога')).toBe('true')
      expect(pressed('Сон')).toBe('true')
      expect(saveTopics()?.disabled).toBe(false)
    })

    it('a failed save says so and keeps the pick', async () => {
      vi.mocked(mastersApi.updateMasterTopics).mockRejectedValue(new Error('500'))
      await open(['anxiety'])
      topicChip('Выгорание')?.click()
      await flush()

      requireButton('Сохранить темы').click()
      await flush()

      expect(toastError).toHaveBeenCalledWith('Не удалось сохранить темы')
      expect(pressed('Выгорание')).toBe('true')
      expect(saveTopics()?.disabled).toBe(false)
    })

    it('a failed list offers a retry and no Save', async () => {
      vi.mocked(settingsApi.getAppSettings).mockResolvedValue(asked)
      vi.mocked(topicsApi.getTopics).mockRejectedValueOnce(new Error('offline'))
      useAuthStore().user = user({ role: 'master' })
      mount()
      await flush()
      expect(saveTopics()).toBeUndefined()

      vi.mocked(topicsApi.getTopics).mockResolvedValue({ topics: [ANXIETY] })
      requireButton('Повторить').click()
      await flush()

      expect(topicChip('Тревога')).toBeDefined()
    })

    it('a profile held from before is read again, so a save keeps what the admin set since', async () => {
      vi.mocked(settingsApi.getAppSettings).mockResolvedValue(asked)
      vi.mocked(topicsApi.getTopics).mockResolvedValue({ topics: [ANXIETY, BURNOUT] })
      vi.mocked(mastersApi.getMyMasterProfile).mockResolvedValue(
        masterProfile({ topic_ids: ['anxiety'] }),
      )
      useAuthStore().user = user({ role: 'master' })
      host = document.createElement('div')
      document.body.appendChild(host)
      app = createApp(EditProfileView).use(createTestI18n())
      app.use(pinia).use(PiniaColada, coladaOptions)
      // What the session read before the admin gave the master a topic.
      app.runWithContext(() =>
        useQueryCache().setQueryData(keys.masters.profile(), masterProfile({ topic_ids: [] })),
      )
      app.mount(host)
      await flush()

      expect(mastersApi.getMyMasterProfile).toHaveBeenCalledTimes(1)
      expect(pressed('Тревога')).toBe('true')
    })
  })

  // ===========================================================================
  describe('client: the request (FE-483, BE-390)', () => {
    const SLEEP = { id: 'sleep', label: 'Сон' }
    const ANXIETY = { id: 'anxiety', label: 'Тревога' }
    const HIDDEN = 'hidden-topic'

    function block(): HTMLElement | null {
      return host?.querySelector<HTMLElement>('[data-testid="edit-profile-request"]') ?? null
    }
    function box(label: string): HTMLButtonElement | undefined {
      return Array.from(block()?.querySelectorAll<HTMLButtonElement>('.v-checkbox') ?? []).find(
        (c) => c.textContent?.trim() === label,
      )
    }
    const checked = (label: string) => box(label)?.getAttribute('aria-checked')
    function ownWords(): HTMLTextAreaElement | null {
      return block()?.querySelector<HTMLTextAreaElement>('textarea') ?? null
    }

    async function open(
      stored: Partial<UserResponse> = {},
      listed = [SLEEP, ANXIETY],
    ): Promise<void> {
      vi.mocked(topicsApi.getTopics).mockResolvedValue({ topics: listed })
      useAuthStore().user = user(stored)
      mount()
      await flush()
    }

    it('shows the stored request: its topics ticked, the own words open under their pick', async () => {
      await open({ request_topic_ids: ['anxiety'], request_text: 'Плохо сплю' })

      expect(norm(block()?.textContent)).toContain('Мои цели')
      expect(checked('Сон')).toBe('false')
      expect(checked('Тревога')).toBe('true')
      expect(checked('Свой вариант')).toBe('true')
      expect(ownWords()?.value).toBe('Плохо сплю')
    })

    it('says masters see it only where the instance lets them', async () => {
      await open()
      expect(norm(block()?.textContent)).not.toContain('Их видят мастера')
      app?.unmount()
      host?.remove()

      vi.mocked(settingsApi.getAppSettings).mockResolvedValue({
        ...APP_SETTINGS_START,
        master_sees_client_request: true,
      })
      pinia = createPinia()
      setActivePinia(pinia)
      await open()
      expect(norm(block()?.textContent)).toContain('Их видят мастера, к которым вы записываетесь')
    })

    it('an empty list leaves the own-variant pick alone, closed while there are no words', async () => {
      await open({}, [])

      const boxes = block()?.querySelectorAll('.v-checkbox') ?? []
      expect(boxes).toHaveLength(1)
      expect(checked('Свой вариант')).toBe('false')
      expect(ownWords()).toBeNull()
    })

    it('saves only the topics when only they changed, in the list order', async () => {
      await open({ request_topic_ids: ['anxiety'], request_text: 'Плохо сплю' })

      box('Сон')?.click()
      await flush()
      saveBtn().click()
      await flush()

      expect(usersApi.updateMe).toHaveBeenCalledWith({ request_topic_ids: ['sleep', 'anxiety'] })
      expect(back).toHaveBeenCalled()
    })

    it('saves the own words cut at the edges, and only them', async () => {
      await open({ request_topic_ids: ['anxiety'] })

      box('Свой вариант')?.click()
      await flush()
      const words = ownWords()
      if (!words) throw new Error('the own words did not open')
      setValue(words, '  Хочу спокойнее  ')
      await flush()
      saveBtn().click()
      await flush()

      expect(usersApi.updateMe).toHaveBeenCalledWith({ request_text: 'Хочу спокойнее' })
    })

    it('taking off the own-variant pick clears the words, whatever stays typed', async () => {
      await open({ request_text: 'Плохо сплю' })

      box('Свой вариант')?.click()
      await flush()
      expect(ownWords()).toBeNull()
      saveBtn().click()
      await flush()

      expect(usersApi.updateMe).toHaveBeenCalledWith({ request_text: '' })
    })

    it('taking off every topic sends an empty list', async () => {
      await open({ request_topic_ids: ['sleep', 'anxiety'] })

      box('Сон')?.click()
      box('Тревога')?.click()
      await flush()
      saveBtn().click()
      await flush()

      expect(usersApi.updateMe).toHaveBeenCalledWith({ request_topic_ids: [] })
    })

    it('a stored topic the list no longer shows is neither drawn nor sent, nor counted as a change', async () => {
      await open({ request_topic_ids: [HIDDEN, 'sleep'] })

      expect(block()?.querySelectorAll('.v-checkbox')).toHaveLength(3)
      saveBtn().click()
      await flush()
      expect(usersApi.updateMe).not.toHaveBeenCalled()
      expect(toastInfo).toHaveBeenCalledWith('Нет изменений')

      box('Тревога')?.click()
      await flush()
      saveBtn().click()
      await flush()
      expect(usersApi.updateMe).toHaveBeenCalledWith({ request_topic_ids: ['sleep', 'anxiety'] })
    })

    it('goes with the other fields in one save', async () => {
      await open()

      setValue(inputByLabel('Имя'), 'Ника')
      box('Сон')?.click()
      await flush()
      saveBtn().click()
      await flush()

      expect(usersApi.updateMe).toHaveBeenCalledTimes(1)
      expect(usersApi.updateMe).toHaveBeenCalledWith({
        first_name: 'Ника',
        request_topic_ids: ['sleep'],
      })
    })

    it('a topic hidden meanwhile: nothing saved, the list read again drops it, the client is told', async () => {
      await open()
      box('Сон')?.click()
      await flush()
      vi.mocked(usersApi.updateMe).mockRejectedValue(
        new ApiResponseError(422, 'Only shown topics can be chosen', 'topic_unavailable'),
      )
      vi.mocked(topicsApi.getTopics).mockResolvedValue({ topics: [ANXIETY] })

      saveBtn().click()
      await flush()

      expect(toastError).toHaveBeenCalledWith('Список тем изменился. Проверьте выбор')
      expect(back).not.toHaveBeenCalled()
      expect(box('Сон')).toBeUndefined()
      expect(box('Тревога')).toBeDefined()
    })

    it('a list read again on return keeps what the client has picked and typed', async () => {
      await open()
      box('Тревога')?.click()
      box('Свой вариант')?.click()
      await flush()
      const words = ownWords()
      if (!words) throw new Error('the own words did not open')
      setValue(words, 'Своё')
      await flush()

      const WORK = { id: 'work', label: 'Работа' }
      vi.mocked(topicsApi.getTopics).mockResolvedValue({ topics: [SLEEP, ANXIETY, WORK] })
      document.dispatchEvent(new Event('visibilitychange'))
      await vi.waitFor(() => expect(box('Работа')).toBeDefined())

      expect(checked('Тревога')).toBe('true')
      expect(ownWords()?.value).toBe('Своё')
    })

    it('a failed list offers a retry, and the own words still save without touching the topics', async () => {
      vi.mocked(topicsApi.getTopics).mockRejectedValueOnce(new Error('offline'))
      useAuthStore().user = user({ request_topic_ids: ['sleep'] })
      mount()
      await flush()

      expect(requireButton('Повторить')).toBeDefined()
      box('Свой вариант')?.click()
      await flush()
      const words = ownWords()
      if (!words) throw new Error('the own words did not open')
      setValue(words, 'Своё')
      await flush()
      saveBtn().click()
      await flush()

      expect(usersApi.updateMe).toHaveBeenCalledWith({ request_text: 'Своё' })
    })

    it('a master has no request block', async () => {
      vi.mocked(topicsApi.getTopics).mockResolvedValue({ topics: [SLEEP] })
      useAuthStore().user = user({ role: 'master' })
      mount()
      await flush()

      expect(block()).toBeNull()
    })
  })

  // ===========================================================================
  describe('delete account modal -- WITH a forfeitable balance (master)', () => {
    it('shows the REAL formatted balance (NBSP-safe) and gates the confirm field behind consent', async () => {
      vi.mocked(mastersApi.getMyMasterProfile).mockResolvedValue(
        masterProfile({ available_cents: 152350 }), // -> 1 523,50 EUR
      )
      useAuthStore().user = user({ role: 'master' })
      mount()
      await flush()

      deleteOpenBtn().click()
      await flush()

      expect(modalText()).toContain('На вашем балансе')
      expect(modalText()).toContain('1 523,50')
      // Confirm field is NOT shown yet -- showConfirmField requires consent
      // when hasBalance is true.
      expect(confirmTextInput()).toBeUndefined()

      consentCheckbox()?.click()
      await flush()

      expect(confirmTextInput()).toBeDefined()
    })

    it('canDelete requires BOTH consent and the typed word -- neither alone unlocks it', async () => {
      vi.mocked(mastersApi.getMyMasterProfile).mockResolvedValue(
        masterProfile({ available_cents: 5000 }),
      )
      useAuthStore().user = user({ role: 'master' })
      mount()
      await flush()

      deleteOpenBtn().click()
      await flush()

      // Word without consent: field isn't even rendered yet, so nothing to type.
      expect(modalButtonByText('Удалить навсегда')?.disabled).toBe(true)

      consentCheckbox()?.click()
      await flush()
      // Consent alone, no word yet.
      expect(modalButtonByText('Удалить навсегда')?.disabled).toBe(true)

      setValue(requireConfirmInput(), 'удалить') // lower-case accepted (C7)
      await flush()
      expect(modalButtonByText('Удалить навсегда')?.disabled).toBe(false)
    })

    it('"Сначала вывести средства" closes the modal and routes to master-finance', async () => {
      vi.mocked(mastersApi.getMyMasterProfile).mockResolvedValue(
        masterProfile({ available_cents: 5000 }),
      )
      useAuthStore().user = user({ role: 'master' })
      mount()
      await flush()

      deleteOpenBtn().click()
      await flush()
      modalButtonByText('Сначала вывести средства')?.click()
      await flush()

      expect(push).toHaveBeenCalledWith({ name: 'master-finance' })
      expect(modalIsOpen()).toBe(false)
    })
  })

  // ===========================================================================
  describe('delete account modal -- the confirm action is a STUB (operator rule)', () => {
    it('confirming calls no API and navigates nowhere -- only the stub toast fires', async () => {
      mount()
      await flush()

      deleteOpenBtn().click()
      await flush()
      setValue(requireConfirmInput(), 'УДАЛИТЬ')
      await flush()

      const confirmBtn = modalButtonByText('Удалить навсегда')
      expect(confirmBtn?.disabled).toBe(false)
      confirmBtn?.click()
      await flush()

      expect(toastInfo).toHaveBeenCalledWith('Удаление аккаунта пока недоступно, добавим позже')
      // Pinned: no delete endpoint exists anywhere in @/api/masters or
      // @/api/users, no navigation happens. The day a real delete call is
      // wired in, this assertion is what goes red.
      expect(push).not.toHaveBeenCalled()
      expect(usersApi.updateMe).not.toHaveBeenCalled()
    })

    it('cancel resets consent and the typed word -- reopening starts clean', async () => {
      vi.mocked(mastersApi.getMyMasterProfile).mockResolvedValue(
        masterProfile({ available_cents: 5000 }),
      )
      useAuthStore().user = user({ role: 'master' })
      mount()
      await flush()

      deleteOpenBtn().click()
      await flush()
      consentCheckbox()?.click()
      await flush()
      setValue(requireConfirmInput(), 'УДАЛИТЬ')
      await flush()
      modalButtonByText('Отмена')?.click()
      await flush()

      expect(modalIsOpen()).toBe(false)

      deleteOpenBtn().click()
      await flush()

      expect(consentCheckbox()?.getAttribute('aria-checked')).toBe('false')
      expect(confirmTextInput()).toBeUndefined() // gated behind consent again
    })
  })
})
