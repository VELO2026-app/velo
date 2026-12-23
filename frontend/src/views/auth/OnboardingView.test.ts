// =============================================================================
// VELO Frontend -- OnboardingView Screen Tests
// =============================================================================
//
// WHY THIS FILE EXISTS: a 5-step welcome flow (FE-101 grew the carousel by
// the birth-date (i18n:auth.onboarding.birth.title) and goals
// (i18n:auth.onboarding.goals.title) form steps) whose
// LAST step is also the finish step (the goals, or the documents), with two re-entry guards (`advancing`,
// `goalsArmed`) and a real persistence call (authStore.updateProfile) that
// must carry the DEVICE timezone plus whatever FE-101 answers were
// collected. There is no manual timezone step: the zone is auto-detected
// via Intl, IANA-validated, with a UTC fallback, and stays editable later
// in TimezoneSettingsView.
//
// PATTERN: real Pinia + real authStore. The API seam is @/api/users
// (updateMe), mocked one level down through the REAL auth store action (same
// idiom as MasterProfileView's logout test: mock the API boundary, keep the
// store real). `done` is a root-level emit with no router involved (App.vue
// owns what happens after) -- captured via `onDone` passed as a root prop to
// createApp(OnboardingView, { onDone }).use(createTestI18n()), which Vue treats identically to a
// parent's `@done` listener (emit() reads `vnode.props.onDone`).
//
// The device timezone is proven through the SUBMITTED PAYLOAD -- the only
// observable surface left now that the picker is gone. `Intl.DateTimeFormat`
// is spied only for its ZERO-ARG call (the OS-detected-zone read);
// isValidIana's validity checks (called WITH args) fall through to the real
// implementation so validity is asserted for real, not re-implemented in the
// mock.
//
// THE RACE THE GUARD DESCRIBES, PROVEN, NOT JUST READ: onPrimaryAction's
// non-final branch is fully synchronous UNLESS the step it's entering is the
// goals one, in which case it awaits enterGoalsStep(), which itself awaits a
// bare `Promise.resolve()` between `step.value = GOALS_STEP` and
// `goalsArmed.value = true`. Two clicks with NO await between them (SC-17
// idiom) land IN that window: click 1 flips the step synchronously then
// yields at the microtask; click 2 (still the same synchronous script) now
// is on the goals step but reads goalsArmed===false and returns a no-op.
// Proven by asserting the outcome is "landed on the last step, nothing
// submitted" -- not by reading the refs (they are not exposed).
//
// FE-101 specifics proven here: the dots count ALL five steps on every
// screen (the reloaded progress indicator), the back arrow works on the two
// form steps and keeps the collected answers in memory, the date step does
// not let go without a date (FE-449: no Skip either), and the finish PATCH
// carries birth_date always.
//
// BE-390 (ruling 77): the last step asks for the request -- the instance's
// shown topics (GET /topics, mocked at @/api/topics getTopics, read through
// the front's shownTopicsQuery on Pinia Colada as in the app) and the own-variant text. Until BE-390 the finish
// PATCH carried the sewn goals only when picked (goals / goals_custom); it
// now carries request_topic_ids and request_text ALWAYS, empty ones too,
// so a reset account's second onboarding replaces its old request -- the
// payloads below say so. The goals are no key of the PATCH any more.
//
// FE-195: after the goals come the legal documents, unless the person has
// accepted them already. The suites of the older steps mount such a person, so
// the goals step is their last one; the documents have a suite of their own.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import { setActivePinia, createPinia, type Pinia } from 'pinia'
import OnboardingView from '@/views/auth/OnboardingView.vue'
import { dotsSlider, pressOnDots, swipe } from '@/views/carousel.test.fixture'
import { useAuthStore } from '@/stores/auth'
import * as usersApi from '@/api/users'
import * as topicsApi from '@/api/topics'
import * as legalApi from '@/api/legal'
import * as legalFiles from '@/platform/legal'
import { PiniaColada } from '@pinia/colada'
import { coladaOptions } from '@/composables/queries/setup'
import { ApiResponseError } from '@/api/client'
import type { UserResponse } from '@/api/types'

vi.mock('@/api/users')
vi.mock('@/api/topics')
vi.mock('@/api/legal')
vi.mock('@/platform/legal', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/platform/legal')>()),
  getLegalDocuments: vi.fn(),
}))

function legalDocument(
  id: string,
  version = '1.0',
  set: legalFiles.LegalSet = 'user',
): legalFiles.LegalDocument {
  return {
    id,
    set,
    version,
    effective_from: '2026-12-01',
    title: { ru: id, uk: id, en: id },
  }
}

function consents(...versions: [document: string, version: string][]) {
  return {
    consents: versions.map(([document, version]) => ({
      document,
      version,
      language: 'ru',
      accepted_at: '2026-12-01T00:00:00Z',
    })),
  }
}

// The instance's shown topics, in the admin's order (ids are opaque strings).
const SLEEP = { id: '00000000-0000-4000-8000-000000000001', label: 'Сон' }
const ANXIETY = { id: '00000000-0000-4000-8000-000000000002', label: 'Тревога' }

const toastError = vi.fn()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: toastError, success: vi.fn(), info: vi.fn() }),
}))

function user(overrides: Partial<UserResponse> & Record<string, unknown> = {}): UserResponse {
  return {
    id: 'u1',
    telegram_id: 1,
    role: 'user',
    first_name: 'Настя',
    last_name: null,
    avatar_url: null,
    timezone: null,
    language: 'ru',
    is_active: true,
    balance_cents: 0,
    created_at: '2026-01-01T00:00:00Z',
    last_login_at: null,
    onboarding_completed: false,
    master_onboarding_completed: false,
    phone: null,
    bio: null,
    email: null,
    birth_date: null,
    request_topic_ids: [],
    request_text: null,
    role_switch: null,
    ...overrides,
  } as UserResponse
}

/** Spies the ZERO-ARG `Intl.DateTimeFormat()` call only (the OS-zone read in
 *  detectDeviceTimezone) -- calls WITH args (isValidIana's validity checks,
 *  BirthDateSheet's month labels) fall through to the real constructor, so
 *  validity is proven for real. A `function` (not an arrow) so consumers
 *  that construct (`new Intl.DateTimeFormat(...)`) keep working under the
 *  spy -- returning an object from a constructable mock overrides `this`. */
function mockDetectedTimezone(zone: string): void {
  const RealDTF = Intl.DateTimeFormat
  vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(function (this: unknown, ...args: unknown[]) {
    if (args.length === 0) {
      return { resolvedOptions: () => ({ timeZone: zone }) } as unknown as Intl.DateTimeFormat
    }
    return new RealDTF(...(args as ConstructorParameters<typeof Intl.DateTimeFormat>))
  } as unknown as typeof Intl.DateTimeFormat)
}

let app: App | null = null
let host: HTMLElement | null = null
let pinia: Pinia

function mount(onDone: () => void = () => {}): HTMLElement {
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp(OnboardingView, { onDone }).use(createTestI18n())
  app.use(pinia)
  app.use(PiniaColada, coladaOptions)
  app.mount(host)
  return host
}

async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) await nextTick()
}

function text(): string {
  return host?.textContent ?? ''
}

function primaryButton(): HTMLButtonElement {
  const b = host?.querySelector<HTMLButtonElement>('.onboarding__button')
  if (!b) throw new Error('.onboarding__button did not render')
  return b
}

/** Any button that would leave the flow early (FE-449: there is none). */
function skipButton(): HTMLButtonElement | null {
  return (
    Array.from(host?.querySelectorAll('button') ?? []).find(
      (b) => b.textContent?.trim() === 'Пропустить',
    ) ?? null
  )
}

function backButton(): HTMLButtonElement | null {
  return host?.querySelector<HTMLButtonElement>('.onboarding__back') ?? null
}

function dots(): HTMLElement[] {
  return Array.from(host?.querySelectorAll('.v-pagination-dots__dot') ?? [])
}

function activeDotIndex(): number {
  return dots().findIndex((d) => d.classList.contains('v-pagination-dots__dot--active'))
}

/** Advances to the date step: three Arrow-right presses on the dots (slides 0, 1, 2, then the step). */
async function gotoDateStep(): Promise<void> {
  for (let i = 0; i < 3; i++) await pressOnDots(host, 'ArrowRight')
}

/** Advances to the last (finish) step: the date step, a date, then one Next
 *  (i18n:auth.onboarding.next) click. */
async function gotoFinalStep(): Promise<void> {
  await gotoDateStep()
  await pickDefaultBirthDate()
  primaryButton().click()
  await flush()
}

/** Opens the date sheet and saves its default position (January 1, 2000). */
async function pickDefaultBirthDate(): Promise<void> {
  const field = host?.querySelector<HTMLButtonElement>('.ob-date__field')
  if (!field) throw new Error('.ob-date__field did not render')
  field.click()
  await flush()
  // BirthDateSheet is an async component (keeps luxon out of the startup
  // chunk): wait until its lazy chunk has resolved and the sheet is mounted.
  await vi.waitFor(() => {
    if (!document.body.querySelector('.v-sheet__save')) throw new Error('sheet not mounted yet')
  })
  await flush()
  const save = document.body.querySelector<HTMLButtonElement>('.v-sheet__save')
  if (!save) throw new Error('the birth-date sheet did not open')
  save.click()
  await flush()
}

/** Toggles a checkbox of the request step by its visible label. */
async function toggleGoal(label: string): Promise<void> {
  const box = Array.from(host?.querySelectorAll('.ob-goals__option') ?? []).find(
    (el) => el.textContent?.trim() === label,
  )
  if (!(box instanceof HTMLButtonElement)) throw new Error(`goal "${label}" did not render`)
  box.click()
  await flush()
}

beforeEach(() => {
  pinia = createPinia()
  setActivePinia(pinia)

  const authStore = useAuthStore()
  authStore.user = user()

  vi.mocked(usersApi.updateMe)
    .mockReset()
    .mockImplementation(async (body) =>
      user({
        ...(body.timezone != null ? { timezone: body.timezone } : {}),
        ...(body.onboarding_completed != null
          ? { onboarding_completed: body.onboarding_completed }
          : {}),
      }),
    )
  vi.mocked(topicsApi.getTopics)
    .mockReset()
    .mockResolvedValue({ topics: [SLEEP, ANXIETY] })
  vi.mocked(legalFiles.getLegalDocuments)
    .mockReset()
    .mockResolvedValue([
      legalDocument('terms'),
      legalDocument('privacy'),
      legalDocument('master-agreement', '1.0', 'master'),
    ])
  vi.mocked(legalApi.getLegalConsents)
    .mockReset()
    .mockResolvedValue(consents(['terms', '1.0'], ['privacy', '1.0']))
  vi.mocked(legalApi.acceptLegalDocuments).mockReset()
  toastError.mockReset()
})

afterEach(() => {
  app?.unmount()
  host?.remove()
  app = null
  host = null
  vi.restoreAllMocks() // undoes any Intl.DateTimeFormat spy, not just clears calls
  // Sweep leftover teleported bottom sheets: a panel mid-LEAVE transition
  // outlives app.unmount() (removal waits for a transitionend happy-dom
  // never fires), and a later test's querySelector('.v-sheet__save') would
  // click the dead panel instead of its own. Remove what unmount left.
  document.body.querySelectorAll('.v-sheet__panel').forEach((el) => el.remove())
})

describe('OnboardingView', () => {
  describe('the intro carousel (steps 0-2)', () => {
    it('starts on slide 0: no Next button (FE-300), the dots as a slider, dot 0 active of FIVE, no Skip', async () => {
      mount()
      await flush()

      expect(text()).toContain('Найдите свою практику')
      expect(host?.querySelector('.onboarding__button')).toBeNull()
      expect(dotsSlider(host).getAttribute('aria-valuenow')).toBe('1')
      // The dots reach as far as the date step; the fifth only shows progress.
      expect(dotsSlider(host).getAttribute('aria-valuemax')).toBe('4')
      expect(activeDotIndex()).toBe(0)
      // FE-101: the reloaded indicator counts every step of the flow.
      expect(dots()).toHaveLength(5)
      expect(skipButton()).toBeNull()
      expect(backButton()).toBeNull() // the intro slides have no back arrow
    })

    it('the arrow keys on the dots turn one slide per press, back and forth', async () => {
      mount()
      await flush()

      await pressOnDots(host, 'ArrowRight')
      expect(text()).toContain('Ведите дневник')
      expect(activeDotIndex()).toBe(1)

      await pressOnDots(host, 'ArrowRight')
      expect(text()).toContain('Карта себя')
      expect(activeDotIndex()).toBe(2)

      await pressOnDots(host, 'ArrowLeft')
      expect(text()).toContain('Ведите дневник')
      expect(activeDotIndex()).toBe(1)
    })

    it('a swipe to the left turns the slide on, a swipe to the right turns it back; a short drag does nothing', async () => {
      mount()
      await flush()
      const body = (): Element | null => host?.querySelector('.onboarding__body') ?? null

      await swipe(body(), 300, 150)
      expect(text()).toContain('Ведите дневник')

      await swipe(body(), 150, 170) // 20px: a tap, not a swipe
      expect(text()).toContain('Ведите дневник')

      await swipe(body(), 100, 260)
      expect(text()).toContain('Найдите свою практику')
    })

    it('a swipe to the right on slide 0 stays on slide 0', async () => {
      mount()
      await flush()

      await swipe(host?.querySelector('.onboarding__body') ?? null, 100, 260)

      expect(text()).toContain('Найдите свою практику')
      expect(activeDotIndex()).toBe(0)
    })

    it('from slide 2 a swipe (or the next dot) reaches the date step -- the button and the back arrow appear', async () => {
      mount()
      await flush()
      await pressOnDots(host, 'ArrowRight')
      await pressOnDots(host, 'ArrowRight')
      expect(text()).toContain('Карта себя') // sanity: really on slide 2

      await swipe(host?.querySelector('.onboarding__body') ?? null, 300, 150)

      expect(text()).toContain('Дата рождения')
      expect(primaryButton().textContent?.trim()).toBe('Далее')
      expect(skipButton()).toBeNull()
      expect(backButton()).not.toBeNull()
      // The form steps are not a carousel: the dots are decoration again.
      expect(host?.querySelector('[role="slider"]')).toBeNull()
    })

    it('the dots reach the date step, which takes the focus the dots can no longer hold', async () => {
      mount()
      await flush()
      dotsSlider(host).focus()

      await pressOnDots(host, 'End')

      expect(text()).toContain('Дата рождения')
      expect(document.activeElement).toBe(host?.querySelector('.onboarding__body'))
    })

    it('a drag that leaves the slide is not a swipe', async () => {
      mount()
      await flush()

      await swipe(host?.querySelector('.onboarding__body') ?? null, 300, 150, { leaves: true })

      expect(text()).toContain('Найдите свою практику')
    })

    it('a drag the browser takes back is not a swipe', async () => {
      mount()
      await flush()

      await swipe(host?.querySelector('.onboarding__body') ?? null, 300, 150, { cancels: true })

      expect(text()).toContain('Найдите свою практику')
    })

    it('on a form step a swipe does nothing: the date wheel owns the gesture', async () => {
      mount()
      await flush()
      await gotoDateStep()

      await swipe(host?.querySelector('.onboarding__body') ?? null, 300, 150)
      await swipe(host?.querySelector('.onboarding__body') ?? null, 100, 260)

      expect(text()).toContain('Дата рождения')
      expect(activeDotIndex()).toBe(3)
    })

    it('a same-tick second click that races the transition onto the last step is swallowed by goalsArmed, not treated as Готово', async () => {
      mount()
      await flush()

      await gotoDateStep()
      expect(text()).toContain('Дата рождения') // sanity: really on step 3
      await pickDefaultBirthDate()

      primaryButton().click()
      primaryButton().click() // no await between -- lands inside the race window
      await flush()

      // Landed on the last step exactly once -- not bounced past it, and
      // finish() was never reached (no persistence attempt).
      expect(text()).toContain('К чему бы вы хотели прийти?')
      expect(activeDotIndex()).toBe(4)
      expect(usersApi.updateMe).not.toHaveBeenCalled()
    })
  })
})

describe('OnboardingView -- FE-101 form steps', () => {
  describe('the date step (3)', () => {
    it('opens the wheel sheet from the field, saves the default date, and shows it formatted', async () => {
      mount()
      await flush()

      await gotoDateStep()
      await pickDefaultBirthDate()

      // ICU ru spelling of the untouched default the sheet saves.
      expect(text()).toContain('1 января 2000 г.')
    })

    it('«Далее» waits for a date: without one the step stays, with one it goes on', async () => {
      mount()
      await flush()
      await gotoDateStep()

      expect(primaryButton().disabled).toBe(true)
      primaryButton().click()
      await flush()
      expect(activeDotIndex()).toBe(3)
      expect(skipButton()).toBeNull()

      await pickDefaultBirthDate()
      expect(primaryButton().disabled).toBe(false)
      primaryButton().click()
      await flush()
      expect(activeDotIndex()).toBe(4)
      expect(usersApi.updateMe).not.toHaveBeenCalled()
    })

    it('the back arrow from the goals step keeps the chosen date in memory', async () => {
      mount()
      await flush()

      await gotoDateStep()
      await pickDefaultBirthDate()
      primaryButton().click()
      await flush()
      expect(text()).toContain('К чему бы вы хотели прийти?')

      backButton()?.click()
      await flush()

      expect(text()).toContain('Дата рождения')
      // The answer survived the round trip -- nothing was persisted.
      expect(text()).toContain('1 января 2000 г.')
      expect(usersApi.updateMe).not.toHaveBeenCalled()
    })
  })

  describe('the request step (4, finish; BE-390)', () => {
    it('lists the shown topics in their order, then «Свой вариант»; the input only behind it', async () => {
      mount()
      await flush()

      await gotoFinalStep()

      expect(text()).toContain('К чему бы вы хотели прийти?')
      const labels = Array.from(host?.querySelectorAll('.ob-goals__option') ?? []).map((el) =>
        el.textContent?.trim(),
      )
      expect(labels).toEqual(['Сон', 'Тревога', 'Свой вариант'])
      expect(skipButton()).toBeNull() // hidden on the final step
      expect(backButton()).not.toBeNull()
      expect(host?.querySelector('.ob-goals__custom')).toBeNull()

      await toggleGoal('Свой вариант')
      expect(host?.querySelector('.ob-goals__custom')).not.toBeNull()
    })

    it('an empty list leaves «Свой вариант» alone, and it still opens its input', async () => {
      vi.mocked(topicsApi.getTopics).mockResolvedValue({ topics: [] })
      mount()
      await flush()

      await gotoFinalStep()

      const labels = Array.from(host?.querySelectorAll('.ob-goals__option') ?? []).map((el) =>
        el.textContent?.trim(),
      )
      expect(labels).toEqual(['Свой вариант'])
      await toggleGoal('Свой вариант')
      expect(host?.querySelector('.ob-goals__custom')).not.toBeNull()
    })

    it('a failed read of the list leaves «Свой вариант» alone too: the flow still finishes', async () => {
      vi.mocked(topicsApi.getTopics).mockRejectedValue(new Error('offline'))
      mockDetectedTimezone('Europe/London')
      const onDone = vi.fn()
      mount(onDone)
      await flush()

      await gotoFinalStep()
      const labels = Array.from(host?.querySelectorAll('.ob-goals__option') ?? []).map((el) =>
        el.textContent?.trim(),
      )
      expect(labels).toEqual(['Свой вариант'])
      primaryButton().click()
      await flush()

      expect(onDone).toHaveBeenCalledTimes(1)
    })

    it("«Готово» persists the date, the topics in the list's order and the trimmed text in ONE PATCH", async () => {
      mockDetectedTimezone('Europe/London')
      const onDone = vi.fn()
      mount(onDone)
      await flush()

      await gotoDateStep()
      await pickDefaultBirthDate()
      primaryButton().click()
      await flush()

      await toggleGoal('Тревога')
      await toggleGoal('Сон')
      await toggleGoal('Свой вариант')
      const custom = host?.querySelector<HTMLInputElement>('.ob-goals__custom input')
      if (!custom) throw new Error('the custom input did not render')
      custom.value = '  Готовиться к ретриту  '
      custom.dispatchEvent(new Event('input'))
      await flush()

      expect(primaryButton().textContent?.trim()).toBe('Готово')
      primaryButton().click()
      await flush()

      expect(usersApi.updateMe).toHaveBeenCalledTimes(1)
      const sent = vi.mocked(usersApi.updateMe).mock.calls[0]?.[0]
      expect(sent).toEqual({
        timezone: 'Europe/London',
        onboarding_completed: true,
        birth_date: '2000-01-01',
        request_topic_ids: [SLEEP.id, ANXIETY.id],
        request_text: 'Готовиться к ретриту',
      })
      // The sewn goals are no key of the PATCH (BE-390, M12).
      expect(sent).not.toHaveProperty('goals')
      expect(sent).not.toHaveProperty('goals_custom')
      expect(onDone).toHaveBeenCalledTimes(1)
    })

    it('unchecking «Свой вариант» sends "" -- the typed text does not travel', async () => {
      mockDetectedTimezone('Europe/London')
      mount()
      await flush()

      await gotoFinalStep()
      await toggleGoal('Сон')
      await toggleGoal('Свой вариант')
      const custom = host?.querySelector<HTMLInputElement>('.ob-goals__custom input')
      if (!custom) throw new Error('the custom input did not render')
      custom.value = 'осталось висеть'
      custom.dispatchEvent(new Event('input'))
      await flush()
      await toggleGoal('Свой вариант') // off again -- the text must not travel

      primaryButton().click()
      await flush()

      expect(usersApi.updateMe).toHaveBeenCalledWith({
        timezone: 'Europe/London',
        onboarding_completed: true,
        birth_date: '2000-01-01',
        request_topic_ids: [SLEEP.id],
        request_text: '',
      })
    })

    it('a topic hidden meanwhile: 422 topic_unavailable asks the list again and drops the pick', async () => {
      mockDetectedTimezone('Europe/London')
      vi.mocked(usersApi.updateMe).mockRejectedValueOnce(
        new ApiResponseError(422, 'Only shown topics can be chosen', 'topic_unavailable'),
      )
      const onDone = vi.fn()
      mount(onDone)
      await flush()

      await gotoFinalStep()
      await toggleGoal('Сон')
      await toggleGoal('Тревога')
      // The admin hides the second topic before Done is tapped.
      vi.mocked(topicsApi.getTopics).mockResolvedValue({ topics: [SLEEP] })
      primaryButton().click()
      await vi.waitFor(() => expect(toastError).toHaveBeenCalled())
      await flush()

      expect(toastError).toHaveBeenCalledWith('Не удалось сохранить. Попробуйте ещё раз.')
      expect(onDone).not.toHaveBeenCalled()
      await vi.waitFor(() => expect(text()).not.toContain('Тревога'))

      primaryButton().click()
      await flush()
      expect(vi.mocked(usersApi.updateMe).mock.calls[1]?.[0]).toMatchObject({
        request_topic_ids: [SLEEP.id],
      })
      expect(onDone).toHaveBeenCalledTimes(1)
    })
  })
})

describe('OnboardingView', () => {
  describe('the device timezone payload', () => {
    it('«Готово» persists the OS-detected zone, the flag and the date, then emits done', async () => {
      mockDetectedTimezone('Europe/London')
      const onDone = vi.fn()
      mount(onDone)
      await flush()

      await gotoFinalStep()
      primaryButton().click()
      await flush()

      expect(usersApi.updateMe).toHaveBeenCalledWith({
        timezone: 'Europe/London',
        onboarding_completed: true,
        birth_date: '2000-01-01',
        request_topic_ids: [],
        request_text: '',
      })
      expect(onDone).toHaveBeenCalledTimes(1)
    })

    it('an unusable OS zone falls back to UTC in the payload', async () => {
      // An empty string is the honest "nothing usable" fixture;
      // isValidIana('') is false via its own `if (!zone)` guard.
      mockDetectedTimezone('')
      const onDone = vi.fn()
      mount(onDone)
      await flush()

      await gotoFinalStep()
      primaryButton().click()
      await flush()

      expect(usersApi.updateMe).toHaveBeenCalledWith({
        timezone: 'UTC',
        onboarding_completed: true,
        birth_date: '2000-01-01',
        request_topic_ids: [],
        request_text: '',
      })
      expect(onDone).toHaveBeenCalledTimes(1)
    })
  })

  describe('failure and double-submit', () => {
    it('a failed save toasts the generic fallback (unmapped code) and does NOT emit done', async () => {
      // B8 (PROMPT №747): 'server_error' is not a real backend code --
      // unmapped, lands on the call site's own fallback.
      vi.mocked(usersApi.updateMe).mockRejectedValue(
        new ApiResponseError(500, 'Сервис недоступен', 'server_error'),
      )
      const onDone = vi.fn()
      mount(onDone)
      await flush()

      await gotoFinalStep()
      primaryButton().click()
      await vi.waitFor(() => expect(toastError).toHaveBeenCalled())
      await flush()

      expect(toastError).toHaveBeenCalledWith('Не удалось сохранить. Попробуйте ещё раз.')
      expect(onDone).not.toHaveBeenCalled()
      // Stays on the screen so the user can retry (Done, i18n:auth.onboarding.done).
      expect(text()).toContain('К чему бы вы хотели прийти?')
      expect(primaryButton().disabled).toBe(false)
    })

    it('does not finish twice on a same-tick double tap of «Готово» (the `submitting` guard)', async () => {
      let resolve!: (v: UserResponse) => void
      vi.mocked(usersApi.updateMe).mockReturnValue(
        new Promise<UserResponse>((r) => {
          resolve = r
        }),
      )
      const onDone = vi.fn()
      mount(onDone)
      await flush()

      await gotoFinalStep()
      const btn = primaryButton()
      btn.click()
      btn.click() // no await between -- :disabled has not re-rendered yet
      await flush()

      expect(usersApi.updateMe).toHaveBeenCalledTimes(1)

      resolve(user({ timezone: 'Europe/London', onboarding_completed: true }))
      await flush()
      expect(onDone).toHaveBeenCalledTimes(1)
    })
  })
})

describe('OnboardingView -- the legal documents (FE-195)', () => {
  const step = (): Element | null => host?.querySelector('[data-testid="legal-step"]') ?? null
  const checkbox = (): HTMLButtonElement | null =>
    step()?.querySelector<HTMLButtonElement>('[role="checkbox"]') ?? null
  function goOn(): HTMLButtonElement {
    const b = step()?.querySelector<HTMLButtonElement>('.legal-step__action')
    if (!b) throw new Error('the documents step did not render')
    return b
  }

  /** From the start to the documents, through the goals' button. */
  async function gotoDocuments(): Promise<void> {
    await flush()
    await gotoFinalStep()
    expect(primaryButton().textContent?.trim()).toBe('Далее')
    primaryButton().click()
    await vi.waitFor(() => expect(step()).not.toBeNull())
    await flush()
  }

  beforeEach(() => {
    vi.mocked(legalApi.getLegalConsents).mockResolvedValue(consents())
    vi.mocked(legalApi.acceptLegalDocuments).mockResolvedValue(
      consents(['terms', '1.0'], ['privacy', '1.0']),
    )
  })

  it('nobody finishes without them: the button is shut until the checkbox, and nothing is sent', async () => {
    const onDone = vi.fn()
    mount(onDone)
    await gotoDocuments()

    // The user's set alone.
    expect(step()?.querySelectorAll('.legal-consent__row--open')).toHaveLength(2)
    expect(checkbox()?.getAttribute('aria-checked')).toBe('false')
    expect(goOn().disabled).toBe(true)
    goOn().click()
    await flush()

    expect(legalApi.acceptLegalDocuments).not.toHaveBeenCalled()
    expect(usersApi.updateMe).not.toHaveBeenCalled()
    expect(onDone).not.toHaveBeenCalled()
  })

  it('a tick alone sends nothing; the button records the versions shown, then finishes', async () => {
    const onDone = vi.fn()
    mount(onDone)
    await gotoDocuments()
    checkbox()?.click()
    await flush()
    expect(legalApi.acceptLegalDocuments).not.toHaveBeenCalled()

    const button = goOn()
    button.click()
    button.click() // before the re-render: only the guard can stop it
    await vi.waitFor(() => expect(onDone).toHaveBeenCalled())

    expect(vi.mocked(legalApi.acceptLegalDocuments).mock.calls).toEqual([
      [
        {
          language: 'ru',
          documents: [
            { document: 'terms', version: '1.0' },
            { document: 'privacy', version: '1.0' },
          ],
        },
      ],
    ])
    expect(usersApi.updateMe).toHaveBeenCalledTimes(1)
    expect(onDone).toHaveBeenCalledTimes(1)
  })

  it('a consent that was not recorded does not finish: the tick stays, the next press sends it again', async () => {
    vi.mocked(legalApi.acceptLegalDocuments).mockRejectedValueOnce(new Error('offline'))
    const onDone = vi.fn()
    mount(onDone)
    await gotoDocuments()
    checkbox()?.click()
    await flush()
    goOn().click()
    await vi.waitFor(() => expect(step()?.querySelector('.legal-step__error')).not.toBeNull())

    expect(usersApi.updateMe).not.toHaveBeenCalled()
    expect(checkbox()?.getAttribute('aria-checked')).toBe('true')
    expect(goOn().textContent?.trim()).toBe('Повторить')

    // Away and back: the failure was of that press.
    step()?.querySelector<HTMLButtonElement>('.legal-step__bar button')?.click()
    await flush()
    primaryButton().click()
    await vi.waitFor(() => expect(step()).not.toBeNull())
    await flush()
    expect(step()?.querySelector('.legal-step__error')).toBeNull()

    goOn().click()
    await vi.waitFor(() => expect(onDone).toHaveBeenCalledTimes(1))
  })

  it('a finish that failed after the consent keeps the person on the step, with a way to retry', async () => {
    vi.mocked(usersApi.updateMe).mockRejectedValueOnce(new Error('offline'))
    const onDone = vi.fn()
    mount(onDone)
    await gotoDocuments()
    checkbox()?.click()
    await flush()
    goOn().click()
    await vi.waitFor(() => expect(toastError).toHaveBeenCalled())
    await flush()

    expect(step()).not.toBeNull()
    expect(onDone).not.toHaveBeenCalled()
    goOn().click()
    await vi.waitFor(() => expect(onDone).toHaveBeenCalledTimes(1))
  })

  it('the way back is shut from the press on: the consent is on its way', async () => {
    vi.mocked(legalApi.acceptLegalDocuments).mockReturnValue(new Promise(() => {}))
    mount()
    await gotoDocuments()
    checkbox()?.click()
    await flush()
    goOn().click()
    step()?.querySelector<HTMLButtonElement>('.legal-step__bar button')?.click()
    await flush()
    expect(step()).not.toBeNull()
  })

  it('back leads to the goals with the answers kept; the tick is there on the return', async () => {
    mount()
    await gotoDocuments()
    checkbox()?.click()
    await flush()
    step()?.querySelector<HTMLButtonElement>('.legal-step__bar button')?.click()
    await flush()
    expect(text()).toContain('К чему бы вы хотели прийти?')

    primaryButton().click()
    await vi.waitFor(() => expect(checkbox()?.getAttribute('aria-checked')).toBe('true'))
    expect(usersApi.updateMe).not.toHaveBeenCalled()
  })

  it('an older version accepted before is not enough', async () => {
    vi.mocked(legalApi.getLegalConsents).mockResolvedValue(
      consents(['terms', '0.9'], ['privacy', '1.0']),
    )
    mount()
    await gotoDocuments()
    expect(step()?.querySelector('.legal-consent__renewed')).not.toBeNull()
  })

  it.each([
    ['no documents', () => vi.mocked(legalFiles.getLegalDocuments).mockResolvedValue([])],
    [
      'an index that cannot be read',
      () => vi.mocked(legalFiles.getLegalDocuments).mockRejectedValue(new Error('offline')),
    ],
  ])('%s: the flow does not finish past the step', async (_name, arrange) => {
    arrange()
    mount()
    await gotoDocuments()

    expect(step()?.querySelector('[data-testid="screen-error"]')).not.toBeNull()
    expect(checkbox()).toBeNull()
    expect(goOn().disabled).toBe(true)
  })

  it('consents that cannot be read: the documents are asked about', async () => {
    vi.mocked(legalApi.getLegalConsents).mockRejectedValue(new Error('offline'))
    mount()
    await gotoDocuments()
    expect(checkbox()?.getAttribute('aria-checked')).toBe('false')
  })
})

// =============================================================================
// NOT COVERED, deliberately
// =============================================================================
// - The Intl fallback chain beyond the two payload cases above (e.g. a
//   throwing resolvedOptions): detectDeviceTimezone's try/catch collapses to
//   the same empty-string path already covered.
// - App.vue's gate that decides WHEN this screen mounts (onboarding_completed
//   === false): that is App.vue's own branching, out of this screen's surface.
// - TimezoneSettingsView: the post-onboarding manual timezone editor keeps its
//   own test file; onboarding no longer competes with it.
// - Driving the birth-date WHEELS by scroll (choosing a non-default date
//   through gestures): happy-dom fires no scroll events, the same limitation
//   every wheel consumer documents (see BirthDateSheet.test.ts).
// =============================================================================
