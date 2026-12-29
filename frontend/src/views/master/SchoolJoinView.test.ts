// =============================================================================
// VELO Frontend -- SchoolJoinView Screen Tests (schools FE-18 / GT P3)
// =============================================================================
//
// Same idiom as GroupJoinView.test.ts (createApp/mount, real ApiResponseError
// for status-based branching, mocked vue-router + useToast), extended for the
// two-step preview->join contract this screen adds: the preview DESCRIBES a
// refusal instead of raising it, join re-validates everything, and the
// student-upgrade nuance (can_join=true + relation="student") must keep the
// Join button alive.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import { flushPromises } from '@vue/test-utils'
import SchoolJoinView from '@/views/master/SchoolJoinView.vue'
import * as cgApi from '@/api/schools'
import * as usersApi from '@/api/users'
import { applyInstanceConfig } from '@/platform/instance'
import { ApiResponseError } from '@/api/client'
import type { SchoolInvitePreviewResponse } from '@/api/types'

vi.mock('@/api/schools')
vi.mock('@/api/users')

const push = vi.fn()
const replace = vi.fn()
const routeParams: { token: string } = { token: 'a'.repeat(43) }
vi.mock('vue-router', () => ({
  useRoute: () => ({ params: routeParams }),
  useRouter: () => ({ push, replace }),
}))

const toastSuccess = vi.fn()
const toastError = vi.fn()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ success: toastSuccess, error: toastError, info: vi.fn() }),
}))

// The school page route depends on the viewer's role -- the store mock is
// mutable per test via mockRole.
let mockRole: 'user' | 'master' | 'admin' = 'user'
// FE-83: the join branches on the account's onboarding flag -- the default
// true keeps the original direct-navigation tests untouched.
let mockOnboarded = true
// FE-384: the email step confirms the address through the store's action.
const confirmEmail = vi.hoisted(() => vi.fn())
vi.mock('@/stores/auth', () => ({
  useAuthStore: () => ({
    role: mockRole,
    user: { onboarding_completed: mockOnboarded },
    confirmEmail,
  }),
}))

// FE-88: a successful join must refresh the dock's schools tab probe
// (i18n:tabs.schools; the account may have just gained its first school) --
// since FE-166 step 5 by invalidating INVALIDATES.joinSchool. Mocked: this
// app mounts without pinia; what the row refreshes is invalidation.test's.
// The invalidate-then-re-read order inside membershipChanged is
// schoolsHub.test's; here, that the screen awaits it BEFORE navigating.
const hubRefresh = vi.hoisted(() => vi.fn())
vi.mock('@/composables/queries/schools', () => ({ membershipChanged: hubRefresh }))
vi.mock('@pinia/colada', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@pinia/colada')>()),
  useQueryCache: () => ({}),
}))

// OnboardingView is a heavy carousel with its own test file; the join flow
// only cares that it emits `done`. The stub rides inside a
// Teleport to body, so overlay assertions must look at document.body, not
// this file's host element.
vi.mock('@/views/auth/OnboardingView.vue', () => ({
  default: {
    name: 'OnboardingViewStub',
    emits: ['done'],
    template:
      '<button type="button" class="onboarding-stub" @click="$emit(\'done\')">done</button>',
  },
}))

let app: App | null = null
let host: HTMLElement | null = null

function mount(): HTMLElement {
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp(SchoolJoinView).use(createTestI18n())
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

function buttonWith(label: string): HTMLElement | undefined {
  return Array.from(host?.querySelectorAll<HTMLElement>('button') ?? []).find((b) =>
    b.textContent?.trim().includes(label),
  )
}

/** The onboarding overlay is Teleported to body -- outside the view's host. */
function stubButton(): HTMLElement | undefined {
  return Array.from(document.body.querySelectorAll<HTMLElement>('button')).find((b) =>
    b.classList.contains('onboarding-stub'),
  )
}

/** A green preview: a school, viewer not yet a member. */
function previewResponse(
  overrides: Partial<SchoolInvitePreviewResponse> = {},
): SchoolInvitePreviewResponse {
  return {
    school: {
      id: 'g1',
      name: 'Тихая школа',
      description: 'Практики тишины',
      curator_name: 'Мария Иванова',
      masters_count: 3,
      students_count: 12,
    },
    can_join: true,
    reason: null,
    relation: null,
    ...overrides,
  }
}

beforeEach(() => {
  routeParams.token = 'a'.repeat(43)
  mockRole = 'user'
  mockOnboarded = true
  vi.mocked(cgApi.getSchoolInvitePreview).mockReset()
  vi.mocked(cgApi.joinSchool).mockReset()
  push.mockReset()
  replace.mockReset()
  toastSuccess.mockReset()
  toastError.mockReset()
  hubRefresh.mockReset().mockResolvedValue(undefined)
  vi.mocked(usersApi.startEmail).mockReset()
  confirmEmail.mockReset()
})

afterEach(() => {
  app?.unmount()
  host?.remove()
  app = null
  host = null
  applyInstanceConfig(null)
  vi.clearAllMocks()
})

describe('SchoolJoinView -- preview states', () => {
  it('shows the loading state while the preview is in flight', async () => {
    vi.mocked(cgApi.getSchoolInvitePreview).mockReturnValue(new Promise(() => {}))
    mount()
    await flush()

    expect(text()).toContain('Проверяем приглашение…')
  })

  it('renders the invite card for a green preview: name, counts, description, heading', async () => {
    vi.mocked(cgApi.getSchoolInvitePreview).mockResolvedValue(previewResponse())
    mount()
    await flush()

    expect(text()).toContain('Тихая школа')
    expect(text()).toContain('Куратор: Мария Иванова')
    expect(text()).toContain('Практики тишины')
    expect(text()).toContain('12 учеников')
    expect(text()).toContain('3 мастера')
    expect(text()).toContain('Вас пригласили в школу!')
    expect(buttonWith('Вступить')).toBeTruthy()
    expect(buttonWith('Отказаться')).toBeTruthy()
  })

  it('omits a blank description and spells honest zeroes (honest empties)', async () => {
    vi.mocked(cgApi.getSchoolInvitePreview).mockResolvedValue(
      previewResponse({
        school: {
          id: 'g1',
          name: 'Тихая школа',
          description: null,
          curator_name: 'Мария Иванова',
          masters_count: 0,
          students_count: 0,
        },
      }),
    )
    mount()
    await flush()

    expect(text()).toContain('0 учеников')
    expect(text()).toContain('0 мастеров')
    expect(text()).toContain('Вас пригласили в школу!')
    expect(buttonWith('Вступить')).toBeTruthy()
  })

  it('a member opening the link is told nothing would happen', async () => {
    // NEW TEST, NOT A REWRITE OF THE ONE THAT STOOD HERE. Until GT-27 a
    // school had a second, master-flavoured invite link that promoted an
    // existing student to master of the school on join; the removed test
    // pinned that nuance -- a student opening it got can_join=true and a
    // hint, because joining still did something. The path was cancelled by
    // owner ruling: masters are appointed by the curator and the
    // appointment takes effect on the appointee's confirmation. The old
    // scenario cannot be built any more, so it was deleted rather than
    // reformulated; this asserts the new truth about the same screen.
    vi.mocked(cgApi.getSchoolInvitePreview).mockResolvedValue(
      previewResponse({ can_join: false, reason: 'already_member', relation: 'student' }),
    )
    mount()
    await flush()

    expect(text()).toContain('Вы уже в школе')
    expect(buttonWith('Вступить')).toBeFalsy()
  })

  it('on 404: the one honest answer for unknown/revoked/frozen/deleted links', async () => {
    vi.mocked(cgApi.getSchoolInvitePreview).mockRejectedValue(
      new ApiResponseError(404, 'invite_not_found', 'not found'),
    )
    mount()
    await flush()

    expect(text()).toContain('Приглашение недействительно')
    expect(text()).not.toContain('Вступить')
  })

  // GT-27: master_required left this table. It was the master link refusing
  // an unverified account; there is no master link, and the code now comes
  // from the appointment path, which is a different screen.
  // BE-79 (2): blocked_in_school joins with its own description. FE-97: the
  // refusal is the design-system screen (VEmptyState + the lock face), not
  // bare text.
  it('blocked_in_school renders its own copy and no Join button', async () => {
    vi.mocked(cgApi.getSchoolInvitePreview).mockResolvedValue(
      previewResponse({ can_join: false, reason: 'blocked_in_school' }),
    )
    mount()
    await flush()

    expect(text()).toContain('Вступление недоступно')
    expect(text()).toContain('Вы заблокированы в этой школе.')
    expect(buttonWith('Вступить')).toBeFalsy()
    const plate = document.body.querySelector('.v-empty')
    expect(plate).not.toBeNull()
    expect(plate?.querySelector('svg')).not.toBeNull()
    expect(buttonWith('На главную')).toBeTruthy()
  })

  it.each([['blocked_by_curator', 'Вступление недоступно']] as const)(
    'described refusal %s renders its own copy and no Join button',
    async (reason, title) => {
      vi.mocked(cgApi.getSchoolInvitePreview).mockResolvedValue(
        previewResponse({ can_join: false, reason }),
      )
      mount()
      await flush()

      expect(text()).toContain(title)
      expect(buttonWith('Вступить')).toBeFalsy()
    },
  )

  it.each([
    ['own_school', 'Это ваша школа'],
    ['already_member', 'Вы уже в школе'],
  ] as const)(
    'described refusal %s offers «Открыть» into the school page',
    async (reason, title) => {
      vi.mocked(cgApi.getSchoolInvitePreview).mockResolvedValue(
        previewResponse({ can_join: false, reason, relation: 'master' }),
      )
      mount()
      await flush()

      expect(text()).toContain(title)
      const open = buttonWith('Открыть')
      expect(open).toBeTruthy()
      open?.click()
      await flush()
      expect(replace).toHaveBeenCalledWith({ name: 'user-school', params: { id: 'g1' } })
    },
  )

  it('transient preview error offers a retry, not a dead-link verdict (W11)', async () => {
    vi.mocked(cgApi.getSchoolInvitePreview).mockRejectedValueOnce(new Error('network blip'))
    mount()
    await flush()

    expect(text()).toContain('Не удалось проверить приглашение')
    expect(text()).not.toContain('Приглашение недействительно')

    vi.mocked(cgApi.getSchoolInvitePreview).mockResolvedValueOnce(previewResponse())
    buttonWith('Повторить')?.click()
    await flush()

    expect(text()).toContain('Тихая школа')
  })
})

describe('SchoolJoinView -- the join gate', () => {
  it('on success: joins with the route token, toasts, and lands on the school page in the USER zone', async () => {
    vi.mocked(cgApi.getSchoolInvitePreview).mockResolvedValue(previewResponse())
    vi.mocked(cgApi.joinSchool).mockResolvedValue({
      school_id: 'g1',
      relation: 'student',
      already_member: false,
    })
    mount()
    await flush()

    buttonWith('Вступить')?.click()
    await flush()

    expect(cgApi.joinSchool).toHaveBeenCalledWith('a'.repeat(43))
    expect(toastSuccess).toHaveBeenCalledWith('Вы вступили в школу «Тихая школа»')
    // FE-88: the join may have created the account's FIRST school -- the
    // dock's tab probe must be refreshed before landing in the shell.
    expect(hubRefresh).toHaveBeenCalledWith(expect.anything(), 'joinSchool')
    expect(replace).toHaveBeenCalledWith({ name: 'user-school', params: { id: 'g1' } })
  })

  it('FE-88: the navigation waits for the hub re-read (the shell must show the tab at once)', async () => {
    vi.mocked(cgApi.getSchoolInvitePreview).mockResolvedValue(previewResponse())
    vi.mocked(cgApi.joinSchool).mockResolvedValue({
      school_id: 'g1',
      relation: 'student',
      already_member: false,
    })
    let reread!: () => void
    hubRefresh.mockReturnValue(
      new Promise<void>((resolve) => {
        reread = resolve
      }),
    )
    mount()
    await flush()

    buttonWith('Вступить')?.click()
    await flush()
    expect(hubRefresh).toHaveBeenCalledTimes(1)
    expect(replace).not.toHaveBeenCalled()

    reread()
    await flush()
    expect(replace).toHaveBeenCalledWith({ name: 'user-school', params: { id: 'g1' } })
  })

  it('a MASTER lands on the master zone school page after joining', async () => {
    mockRole = 'master'
    vi.mocked(cgApi.getSchoolInvitePreview).mockResolvedValue(previewResponse())
    vi.mocked(cgApi.joinSchool).mockResolvedValue({
      school_id: 'g1',
      relation: 'master',
      already_member: false,
    })
    mount()
    await flush()

    buttonWith('Вступить')?.click()
    await flush()

    expect(replace).toHaveBeenCalledWith({ name: 'master-school', params: { id: 'g1' } })
  })

  it('join 404 after a green preview: the link died in between -- switch to the invalid-link state', async () => {
    vi.mocked(cgApi.getSchoolInvitePreview).mockResolvedValue(previewResponse())
    vi.mocked(cgApi.joinSchool).mockRejectedValue(
      new ApiResponseError(404, 'invite_not_found', 'not found'),
    )
    mount()
    await flush()

    buttonWith('Вступить')?.click()
    await flush()

    expect(text()).toContain('Приглашение недействительно')
    expect(toastSuccess).not.toHaveBeenCalled()
    expect(hubRefresh).not.toHaveBeenCalled()
  })

  it('join 403/409 after a green preview: re-read the preview and render ITS described reason', async () => {
    vi.mocked(cgApi.getSchoolInvitePreview)
      .mockResolvedValueOnce(previewResponse())
      .mockResolvedValueOnce(previewResponse({ can_join: false, reason: 'own_school' }))
    vi.mocked(cgApi.joinSchool).mockRejectedValue(
      new ApiResponseError(409, 'own_school', 'conflict'),
    )
    mount()
    await flush()

    buttonWith('Вступить')?.click()
    await flush()

    expect(text()).toContain('Это ваша школа')
    expect(buttonWith('Открыть')).toBeTruthy()
  })

  it('a transient join failure toasts and stays on the card (the gate can be retried)', async () => {
    vi.mocked(cgApi.getSchoolInvitePreview).mockResolvedValue(previewResponse())
    vi.mocked(cgApi.joinSchool).mockRejectedValueOnce(new Error('timeout'))
    mount()
    await flush()

    buttonWith('Вступить')?.click()
    await flush()

    expect(toastError).toHaveBeenCalled()
    expect(text()).toContain('Тихая школа')
  })

  it('«Отказаться» is a pure navigation -- no server state, the link keeps working', async () => {
    vi.mocked(cgApi.getSchoolInvitePreview).mockResolvedValue(previewResponse())
    mount()
    await flush()

    buttonWith('Отказаться')?.click()
    await flush()

    expect(cgApi.joinSchool).not.toHaveBeenCalled()
    expect(replace).toHaveBeenCalledWith({ name: 'root' })
    expect(hubRefresh).not.toHaveBeenCalled()
  })

  it('FE-83: a NEW user stays for the post-join onboarding -- no navigation, the carousel overlays the invitation', async () => {
    mockOnboarded = false
    vi.mocked(cgApi.getSchoolInvitePreview).mockResolvedValue(previewResponse())
    vi.mocked(cgApi.joinSchool).mockResolvedValue({
      school_id: 'g1',
      relation: 'student',
      already_member: false,
    })
    mount()
    await flush()

    buttonWith('Вступить')?.click()
    await flush()

    expect(toastSuccess).toHaveBeenCalledWith('Вы вступили в школу «Тихая школа»')
    // FE-88 still applies: the dock's schools tab probe (i18n:tabs.schools)
    // refreshes even though
    // the navigation into the shell is deferred behind the carousel.
    expect(hubRefresh).toHaveBeenCalledWith(expect.anything(), 'joinSchool')
    expect(replace).not.toHaveBeenCalled()
    // The overlay (and its stub carousel) is Teleported to body.
    expect(document.body.querySelector('.cg-join__onboarding')).toBeTruthy()
    expect(document.body.querySelector('.onboarding-stub')).toBeTruthy()
  })

  it('FE-84: finishing (or skipping) the post-join onboarding lands in the joined school', async () => {
    mockOnboarded = false
    vi.mocked(cgApi.getSchoolInvitePreview).mockResolvedValue(previewResponse())
    vi.mocked(cgApi.joinSchool).mockResolvedValue({
      school_id: 'g1',
      relation: 'student',
      already_member: false,
    })
    mount()
    await flush()

    buttonWith('Вступить')?.click()
    await flush()
    stubButton()?.click() // the stub emits done (finish OR skip)
    await flush()

    expect(replace).toHaveBeenCalledTimes(1)
    expect(replace).toHaveBeenCalledWith({ name: 'user-school', params: { id: 'g1' } })
    expect(document.body.querySelector('.cg-join__onboarding')).toBeNull()
  })
})

// FE-384: a company (a closed school) admits a new person only with a
// confirmed address on the account (BE-316). The preview says
// reason=email_required, and the screen leads through the two email doors and
// then joins.
describe('SchoolJoinView -- the email step of a company', () => {
  const needsEmail = () => previewResponse({ can_join: false, reason: 'email_required' })

  const joined = { school_id: 'g1', relation: 'student', already_member: false } as const

  function input(selector: string): HTMLInputElement | null {
    return host?.querySelector<HTMLInputElement>(selector) ?? null
  }

  async function type(selector: string, value: string): Promise<void> {
    const el = input(selector)
    if (!el) throw new Error(`no field ${selector}`)
    el.value = value
    el.dispatchEvent(new Event('input'))
    await flush()
  }

  async function submit(testId: 'join-email-address' | 'join-email-code'): Promise<void> {
    host
      ?.querySelector(`[data-testid="${testId}"]`)
      ?.dispatchEvent(new Event('submit', { cancelable: true }))
    await flushPromises()
  }

  function alertText(): string {
    return host?.querySelector('.email-form-note[role="alert"]')?.textContent?.trim() ?? ''
  }

  function refusal(status: number, code: string, extra: Record<string, unknown> = {}) {
    const error = new ApiResponseError(status, 'detail', code)
    error.extra = extra
    return error
  }

  async function reachCode(address = 'anna@example.test'): Promise<void> {
    vi.mocked(usersApi.startEmail).mockResolvedValueOnce({
      attempt: 'att_1',
      expires_at: '2026-12-14T12:10:00Z',
    })
    await type('input[type="email"]', ` ${address} `)
    await submit('join-email-address')
  }

  /** The step is a chunk of its own: let its import land. */
  async function stepLoaded(): Promise<void> {
    await vi.dynamicImportSettled()
    await flushPromises()
  }

  async function mountStep(): Promise<void> {
    vi.mocked(cgApi.getSchoolInvitePreview).mockResolvedValue(needsEmail())
    mount()
    await stepLoaded()
  }

  it('keeps the invitation and puts the step where the join button was', async () => {
    await mountStep()

    expect(text()).toContain('Вас пригласили в школу!')
    expect(text()).toContain('Тихая школа')
    expect(text()).toContain('Подтвердите почту')
    expect(text()).toContain('Чтобы вступить, нужна подтверждённая почта.')
    expect(input('input[type="email"]')).not.toBeNull()
    expect(buttonWith('Получить код')).toBeTruthy()
    expect(buttonWith('Вступить')).toBeFalsy()
    expect(buttonWith('Отказаться')).toBeTruthy()
    // Not a refusal: no plate, no lock, no way "home".
    expect(document.body.querySelector('.v-empty')).toBeNull()
  })

  it('an open school has no step', async () => {
    vi.mocked(cgApi.getSchoolInvitePreview).mockResolvedValue(previewResponse())
    mount()
    await flush()

    expect(host?.querySelector('[data-testid="join-email"]')).toBeNull()
    expect(host?.querySelector('.cg-join__content--step')).toBeNull()
  })

  it('address, code, then joins at once with the same token', async () => {
    await mountStep()
    await reachCode()

    expect(usersApi.startEmail).toHaveBeenCalledWith({ address: 'anna@example.test' })
    expect(text()).toContain('письмо ушло на anna@example.test')
    expect(cgApi.joinSchool).not.toHaveBeenCalled()

    confirmEmail.mockResolvedValueOnce({})
    vi.mocked(cgApi.joinSchool).mockResolvedValue(joined)
    await type('input[name="one-time-code"]', '123456')
    await submit('join-email-code')

    expect(confirmEmail).toHaveBeenCalledWith({ attempt: 'att_1', code: '123456' })
    expect(cgApi.joinSchool).toHaveBeenCalledWith('a'.repeat(43))
    expect(toastSuccess).toHaveBeenCalledWith('Вы вступили в школу «Тихая школа»')
    expect(replace).toHaveBeenCalledWith({ name: 'user-school', params: { id: 'g1' } })
    // The preview was not read again: the join is the gate.
    expect(cgApi.getSchoolInvitePreview).toHaveBeenCalledTimes(1)
  })

  it('a wrong code says the tries left and does not join', async () => {
    await mountStep()
    await reachCode()
    confirmEmail.mockRejectedValueOnce(refusal(422, 'code_wrong', { attempts_left: 4 }))

    await type('input[name="one-time-code"]', '000000')
    await submit('join-email-code')

    expect(text()).toContain('Неверный код. Осталось попыток: 4.')
    expect(input('input[name="one-time-code"]')).not.toBeNull()
    expect(cgApi.joinSchool).not.toHaveBeenCalled()
  })

  // The keyboard's submit does not ask the disabled button.
  it('a submit of an empty address or a short code sends nothing', async () => {
    await mountStep()
    await submit('join-email-address')
    expect(usersApi.startEmail).not.toHaveBeenCalled()

    await reachCode()
    await type('input[name="one-time-code"]', '12345')
    await submit('join-email-code')
    expect(confirmEmail).not.toHaveBeenCalled()
  })

  it('a second submit while the code is checked sends nothing more', async () => {
    await mountStep()
    await reachCode()
    confirmEmail.mockReturnValueOnce(new Promise<void>(() => {}))

    await type('input[name="one-time-code"]', '123456')
    await submit('join-email-code')
    await submit('join-email-code')

    expect(confirmEmail).toHaveBeenCalledTimes(1)
  })

  it('a refused "send again" makes the person wait before the next one', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    try {
      await mountStep()
      await reachCode()
      vi.advanceTimersByTime(61_000)
      await flushPromises()
      vi.mocked(usersApi.startEmail).mockRejectedValueOnce(refusal(429, 'too_many_requests'))

      buttonWith('Отправить код ещё раз')?.click()
      await flushPromises()

      expect(alertText()).toBe('Слишком много попыток. Попробуйте позже.')
      expect(buttonWith('Отправить код ещё раз через')).toBeTruthy()
    } finally {
      vi.useRealTimers()
    }
  })

  it.each([
    ['login_expired', 'Код устарел. Отправьте код ещё раз.'],
    ['code_exhausted', 'Попытки закончились. Отправьте код ещё раз.'],
  ])('%s ends the flow: confirm waits for a new code', async (code, phrase) => {
    await mountStep()
    await reachCode()
    confirmEmail.mockRejectedValueOnce(refusal(410, code))

    await type('input[name="one-time-code"]', '123456')
    await submit('join-email-code')

    expect(alertText()).toBe(phrase)
    expect((buttonWith('Подтвердить и вступить') as HTMLButtonElement).disabled).toBe(true)
    expect(cgApi.joinSchool).not.toHaveBeenCalled()
  })

  it('an address of another account sends the person back to the address, saying so', async () => {
    await mountStep()
    await reachCode('taken@example.test')
    confirmEmail.mockRejectedValueOnce(refusal(409, 'email_taken'))

    await type('input[name="one-time-code"]', '123456')
    await submit('join-email-code')

    expect(input('input[type="email"]')?.value).toBe('taken@example.test')
    expect(input('input[type="email"]')?.disabled).toBe(false)
    expect(alertText()).toBe('Этот адрес уже привязан к другому аккаунту. Укажите другой.')
    // Not the sign-up's words: the person is signed in already.
    expect(text()).not.toContain('Войти по почте')
    expect(cgApi.joinSchool).not.toHaveBeenCalled()
  })

  it('a string that is no address is said at the field and no letter is asked for (FE-550)', async () => {
    await mountStep()

    await type('input[type="email"]', 'anna@example')
    await submit('join-email-address')

    expect(text()).toContain('Это не похоже на адрес почты.')
    expect(usersApi.startEmail).not.toHaveBeenCalled()
  })

  it('says it once the address is left, and a submit puts the focus back there (FE-550)', async () => {
    await mountStep()
    await type('input[type="email"]', 'anna')

    input('input[type="email"]')?.dispatchEvent(new Event('blur'))
    await flush()
    expect(text()).toContain('Это не похоже на адрес почты.')

    buttonWith('Получить код')?.focus()
    await submit('join-email-address')
    expect(document.activeElement).toBe(input('input[type="email"]'))
  })

  it('a refused start is not left beside the format error of the next try (FE-550)', async () => {
    await mountStep()
    vi.mocked(usersApi.startEmail).mockRejectedValueOnce(refusal(429, 'too_many_requests'))
    await type('input[type="email"]', 'anna@example.test')
    await submit('join-email-address')
    expect(alertText()).toBe('Слишком много попыток. Попробуйте позже.')

    await type('input[type="email"]', 'anna')
    await submit('join-email-address')

    expect(alertText()).toBe('')
    expect(text()).toContain('Это не похоже на адрес почты.')
    expect(usersApi.startEmail).toHaveBeenCalledTimes(1)
  })

  it.each([
    [422, 'address_invalid', 'Это не похоже на адрес почты.'],
    [429, 'too_many_requests', 'Слишком много попыток. Попробуйте позже.'],
    [404, 'not_found', 'Эта возможность сейчас выключена.'],
    // The account is gone under a live session: not a switched-off door.
    [404, 'user_not_found', 'Сервис временно недоступен. Попробуйте через минуту.'],
  ])('a start refused %i %s is worded and stays on the address', async (status, code, phrase) => {
    await mountStep()
    vi.mocked(usersApi.startEmail).mockRejectedValueOnce(refusal(status, code))

    await type('input[type="email"]', 'anna@example.test')
    await submit('join-email-address')

    expect(text()).toContain(phrase)
    expect(input('input[type="email"]')).not.toBeNull()
    expect(input('input[name="one-time-code"]')).toBeNull()
  })

  it('"change the address" goes back, as typed, without a request', async () => {
    await mountStep()
    await reachCode()

    buttonWith('Изменить адрес')?.click()
    await flushPromises()

    expect(input('input[type="email"]')?.value).toBe('anna@example.test')
    expect(usersApi.startEmail).toHaveBeenCalledTimes(1)
  })

  it('a join that fails after the code leaves the join button: the address is confirmed', async () => {
    await mountStep()
    await reachCode()
    confirmEmail.mockResolvedValueOnce({})
    vi.mocked(cgApi.joinSchool).mockRejectedValueOnce(new Error('timeout'))

    await type('input[name="one-time-code"]', '123456')
    await submit('join-email-code')

    expect(toastError).toHaveBeenCalled()
    expect(host?.querySelector('[data-testid="join-email"]')).toBeNull()
    expect(buttonWith('Вступить')).toBeTruthy()

    vi.mocked(cgApi.joinSchool).mockResolvedValueOnce(joined)
    buttonWith('Вступить')?.click()
    await flushPromises()
    expect(replace).toHaveBeenCalledWith({ name: 'user-school', params: { id: 'g1' } })
  })

  it('leaving while the code is checked does not join behind the back', async () => {
    await mountStep()
    await reachCode()
    let confirm!: () => void
    confirmEmail.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        confirm = resolve
      }),
    )
    await type('input[name="one-time-code"]', '123456')
    await submit('join-email-code')

    buttonWith('Отказаться')?.click()
    expect(replace).toHaveBeenCalledWith({ name: 'root' })
    // The router is a stub here: unmounting is what its navigation does.
    app?.unmount()
    app = null
    confirm()
    await flushPromises()

    expect(cgApi.joinSchool).not.toHaveBeenCalled()
  })

  it('a join refused email_required after a green preview reads the preview and shows the step', async () => {
    vi.mocked(cgApi.getSchoolInvitePreview)
      .mockResolvedValueOnce(previewResponse())
      .mockResolvedValueOnce(needsEmail())
    vi.mocked(cgApi.joinSchool).mockRejectedValue(refusal(409, 'email_required'))
    mount()
    await flush()

    buttonWith('Вступить')?.click()
    await flushPromises()
    await stepLoaded()

    expect(text()).toContain('Подтвердите почту')
    expect(input('input[type="email"]')).not.toBeNull()
    expect(toastError).not.toHaveBeenCalled()
  })

  it('a first session meets the onboarding after the join, as before', async () => {
    mockOnboarded = false
    await mountStep()
    await reachCode()
    confirmEmail.mockResolvedValueOnce({})
    vi.mocked(cgApi.joinSchool).mockResolvedValue(joined)

    await type('input[name="one-time-code"]', '123456')
    await submit('join-email-code')

    expect(replace).not.toHaveBeenCalled()
    expect(document.body.querySelector('.onboarding-stub')).toBeTruthy()
  })

  it('with login_email off the doors are shut: what is missing and whom to ask, no form', async () => {
    applyInstanceConfig({ options: { login_email: 'false', schools: 'true' } })
    await mountStep()

    expect(text()).toContain('Нужна подтверждённая почта')
    expect(text()).toContain('Добавить почту здесь нельзя. Напишите в поддержку.')
    expect(input('input[type="email"]')).toBeNull()
    expect(buttonWith('Вступить')).toBeFalsy()
    expect(buttonWith('На главную')).toBeTruthy()
  })
})
