// =============================================================================
// VELO Frontend -- EmailResetForm (FE-282): the password reset by email
// =============================================================================
//
// The address, then the code with the new password, then "sign in": no
// session comes of a reset. The real auth store; only the network is a
// stand-in.
// =============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import EmailResetForm from '@/views/auth/EmailResetForm.vue'
import { VInput } from '@/components/ui'
import { api, ApiResponseError } from '@/api/client'

vi.mock('@/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/client')>()
  return { ...actual, api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() } }
})

const START = '/api/v1/auth/email/reset/start'
const COMPLETE = '/api/v1/auth/email/reset/complete'
const ADDRESS = 'anna@example.test'
const PASSWORD = 'a new long secret'
const RESEND_WAIT_MS = 60_000

let replace: ReturnType<typeof vi.spyOn>
let wrapper: VueWrapper | null = null

beforeEach(() => {
  setActivePinia(createPinia())
  localStorage.clear()
  vi.mocked(api.post).mockReset()
  replace = vi.spyOn(window.location, 'replace').mockImplementation(() => {})
  // The wait before a new code runs on the clock; flushPromises keeps its own timer.
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function mountForm(): VueWrapper {
  wrapper = mount(EmailResetForm, { attachTo: document.body })
  return wrapper
}

const addressField = (w: VueWrapper) => w.find('input[type="email"][name="email"]')
const codeField = (w: VueWrapper) => w.find('input[name="one-time-code"]')
const passwordField = (w: VueWrapper) => w.find('input[type="password"]')
const submitButton = (w: VueWrapper) => w.find('button[type="submit"]')
const alertLine = (w: VueWrapper) => w.find('.email-form-note[role="alert"]')
const resendButton = (w: VueWrapper) => w.get('.email-code-actions__action:first-child')
const editButton = (w: VueWrapper) => w.get('.email-code-actions__action:last-child')
const calls = (path: string) => vi.mocked(api.post).mock.calls.filter((call) => call[0] === path)

/** The text of the error row a field is described by, or ''. */
function fieldError(w: VueWrapper, field: ReturnType<VueWrapper['find']>): string {
  const id = field.attributes('aria-describedby')
  return id ? w.find(`[id="${id}"]`).text() : ''
}

/** The wait before a new code is over: the resend button opens. */
async function waitOutResend(): Promise<void> {
  vi.advanceTimersByTime(RESEND_WAIT_MS)
  await flushPromises()
}

async function reachCode(w: VueWrapper, attempt = 'att_1'): Promise<void> {
  vi.mocked(api.post).mockResolvedValueOnce({ attempt, expires_at: '2026-11-30T12:10:00Z' })
  await addressField(w).setValue(` ${ADDRESS} `)
  await w.find('form').trigger('submit')
  await flushPromises()
}

async function fillCode(w: VueWrapper, code = '123456', password = PASSWORD): Promise<void> {
  await codeField(w).setValue(code)
  await passwordField(w).setValue(password)
}

describe('EmailResetForm -- the address', () => {
  it('asks for the address, focused, as the account name a password manager knows', () => {
    const w = mountForm()
    expect(addressField(w).attributes('autocomplete')).toBe('username')
    expect(document.activeElement).toBe(addressField(w).element)
    expect(submitButton(w).attributes('disabled')).toBeDefined()
  })

  it('sends the trimmed address and says the code went there -- if there is an account', async () => {
    const w = mountForm()
    await reachCode(w)

    expect(api.post).toHaveBeenCalledWith(START, { address: ADDRESS })
    expect(w.find('[role="status"]').text()).toBe(
      `Если на ${ADDRESS} есть аккаунт, мы отправили туда код.`,
    )
    // The password manager files the new password under this address.
    const username = w.find('input[autocomplete="username"]')
    expect((username.element as HTMLInputElement).value).toBe(ADDRESS)
    expect(username.attributes('hidden')).toBeDefined()
    expect(document.activeElement).toBe(codeField(w).element)
  })

  it('the address field takes the 254 characters the backend takes, no more', () => {
    const w = mountForm()
    expect(addressField(w).attributes('maxlength')).toBe('254')
  })

  it('a value that is not an address is said at the field and not sent (FE-550)', async () => {
    const w = mountForm()
    await addressField(w).setValue('anna@example')
    // Quiet while it is being typed.
    expect(fieldError(w, addressField(w))).toBe('')

    await w.find('form').trigger('submit')
    await flushPromises()

    expect(fieldError(w, addressField(w))).toBe('Это не похоже на адрес почты.')
    expect(api.post).not.toHaveBeenCalled()
  })

  it('a submit of a value that is not an address puts the focus back on the field (FE-550)', async () => {
    const w = mountForm()
    await addressField(w).setValue('anna')
    ;(submitButton(w).element as HTMLButtonElement).focus()

    await w.find('form').trigger('submit')

    expect(document.activeElement).toBe(addressField(w).element)
  })

  it('a refused start is not left beside the format error of the next try (FE-550)', async () => {
    const w = mountForm()
    vi.mocked(api.post).mockRejectedValueOnce(new ApiResponseError(503, 'x', 'service_unavailable'))
    await addressField(w).setValue(ADDRESS)
    await w.find('form').trigger('submit')
    await flushPromises()
    expect(alertLine(w).exists()).toBe(true)

    await addressField(w).setValue('anna')
    await w.find('form').trigger('submit')
    await flushPromises()

    expect(alertLine(w).exists()).toBe(false)
    expect(fieldError(w, addressField(w))).toBe('Это не похоже на адрес почты.')
    expect(calls(START)).toHaveLength(1)
  })

  it('the address error shows once the field is left and goes when the value is fixed', async () => {
    const w = mountForm()
    await addressField(w).setValue('anna')
    await addressField(w).trigger('blur')
    expect(fieldError(w, addressField(w))).toBe('Это не похоже на адрес почты.')

    await addressField(w).setValue(ADDRESS)
    expect(fieldError(w, addressField(w))).toBe('')

    // A new slip is quiet until the field is left again.
    await addressField(w).setValue('anna')
    expect(fieldError(w, addressField(w))).toBe('')
  })

  it('a pasted code keeps its six digits: the field has no native cap (FE-550)', async () => {
    const w = mountForm()
    await reachCode(w)

    expect(codeField(w).attributes('maxlength')).toBeUndefined()
    await codeField(w).setValue('123 456')
    expect((codeField(w).element as HTMLInputElement).value).toBe('123456')
  })

  it('an empty address is not sent: the button is shut, and a stray submit does nothing', async () => {
    const w = mountForm()
    await addressField(w).setValue('   ')
    expect(submitButton(w).attributes('disabled')).toBeDefined()

    // A submit that skips the shut button (Enter in the field, a script).
    await w.find('form').trigger('submit')
    await flushPromises()

    expect(api.post).not.toHaveBeenCalled()
  })

  // A type=email input drops the spaces of what is typed: the form's own trim is
  // tested with the value handed in as the field's model.
  it('the address is trimmed by the form itself, in the request and in what the code step says', async () => {
    vi.mocked(api.post).mockResolvedValueOnce({ attempt: 'att_1', expires_at: 'x' })
    const w = mountForm()
    await w.findAllComponents(VInput)[0]?.setValue(`  ${ADDRESS}  `)

    await w.find('form').trigger('submit')
    await flushPromises()

    expect(api.post).toHaveBeenCalledWith(START, { address: ADDRESS })
    expect(w.find('[role="status"]').text()).toBe(
      `Если на ${ADDRESS} есть аккаунт, мы отправили туда код.`,
    )
  })

  it('a malformed address lands under the field', async () => {
    vi.mocked(api.post).mockRejectedValue(new ApiResponseError(422, 'x', 'address_invalid'))
    const w = mountForm()
    await addressField(w).setValue('anna')

    await w.find('form').trigger('submit')
    await flushPromises()

    expect(fieldError(w, addressField(w))).toBe('Это не похоже на адрес почты.')
    expect(alertLine(w).exists()).toBe(false)
  })

  it('too many starts: says how long to wait when the server names it', async () => {
    vi.mocked(api.post).mockRejectedValue(
      Object.assign(new ApiResponseError(429, 'x', 'too_many_requests'), {
        retryAfterSeconds: 300,
      }),
    )
    const w = mountForm()
    await addressField(w).setValue(ADDRESS)

    await w.find('form').trigger('submit')
    await flushPromises()

    expect(alertLine(w).text()).toBe('Слишком много попыток. Попробуйте через 5 мин.')
  })

  it('a second submit while the start is out sends nothing more', async () => {
    vi.mocked(api.post).mockImplementation(() => new Promise(() => {}))
    const w = mountForm()
    await addressField(w).setValue(ADDRESS)

    const form = w.find('form').element
    form.dispatchEvent(new Event('submit', { cancelable: true }))
    form.dispatchEvent(new Event('submit', { cancelable: true }))
    await flushPromises()

    expect(calls(START)).toHaveLength(1)
  })
})

describe('EmailResetForm -- the code and the new password', () => {
  it('the new password shows its rule, and the button waits for six digits and the rule', async () => {
    const w = mountForm()
    await reachCode(w)
    expect(passwordField(w).attributes('autocomplete')).toBe('new-password')
    expect(fieldError(w, passwordField(w))).toBe(
      'От 10 до 256 знаков. Слишком простой пароль не подойдёт.',
    )
    // The new password follows the code: the keyboard's Enter key says "next" (FE-289).
    expect(codeField(w).attributes('enterkeyhint')).toBe('next')

    await fillCode(w, '12345', PASSWORD)
    expect(submitButton(w).attributes('disabled')).toBeDefined()
    await fillCode(w, '123456', '🔑'.repeat(9))
    expect(submitButton(w).attributes('disabled')).toBeDefined()
    await fillCode(w, '123456', '🔑'.repeat(10))
    expect(submitButton(w).attributes('disabled')).toBeUndefined()
  })

  it('saves the password, keeps no session, and offers to sign in with the address', async () => {
    const w = mountForm()
    await reachCode(w)
    vi.mocked(api.post).mockResolvedValueOnce(undefined)
    await fillCode(w)

    await w.find('form').trigger('submit')
    await flushPromises()

    expect(api.post).toHaveBeenLastCalledWith(COMPLETE, {
      attempt: 'att_1',
      code: '123456',
      password: PASSWORD,
    })
    expect(w.find('[data-testid="email-reset-done"] [role="status"]').text()).toBe(
      'Пароль изменён. Войдите с новым паролем — на других устройствах тоже.',
    )
    expect(w.find('input').exists()).toBe(false)
    expect(localStorage.getItem('velo_token')).toBeNull()
    expect(replace).not.toHaveBeenCalled()

    const signIn = w.get('[data-testid="email-reset-done"] button')
    expect(document.activeElement).toBe(signIn.element)
    await signIn.trigger('click')
    expect(w.emitted('signIn')).toEqual([[ADDRESS]])
  })

  it('the save waits for six digits and the rule: a stray submit sends nothing', async () => {
    const w = mountForm()
    await reachCode(w)

    // A submit that skips the shut button (Enter in a field, a script).
    await fillCode(w, '12345', PASSWORD)
    await w.find('form').trigger('submit')
    await fillCode(w, '123456', 'short')
    await w.find('form').trigger('submit')
    await flushPromises()

    expect(calls(COMPLETE)).toHaveLength(0)
  })

  it('a refused password lands under it, and the code is not spent', async () => {
    const w = mountForm()
    await reachCode(w)
    vi.mocked(api.post).mockRejectedValueOnce(new ApiResponseError(422, 'x', 'password_too_common'))
    await fillCode(w)

    await w.find('form').trigger('submit')
    await flushPromises()

    expect(fieldError(w, passwordField(w))).toBe('Это слишком частый пароль. Придумайте другой.')
    expect((codeField(w).element as HTMLInputElement).value).toBe('123456')
  })

  it('a wrong code says how many tries are left, under the code', async () => {
    const w = mountForm()
    await reachCode(w)
    vi.mocked(api.post).mockRejectedValueOnce(
      Object.assign(new ApiResponseError(422, 'x', 'code_wrong'), { extra: { attempts_left: 1 } }),
    )
    await fillCode(w, '000000')

    await w.find('form').trigger('submit')
    await flushPromises()

    expect(fieldError(w, codeField(w))).toBe('Неверный код. Осталось попыток: 1.')
    expect(alertLine(w).exists()).toBe(false)
  })

  it.each([
    ['login_expired', 'Код устарел. Отправьте код ещё раз.'],
    ['code_exhausted', 'Попытки закончились. Отправьте код ещё раз.'],
  ])('410 %s is a phrase', async (code, phrase) => {
    const w = mountForm()
    await reachCode(w)
    vi.mocked(api.post).mockRejectedValueOnce(new ApiResponseError(410, 'x', code))
    await fillCode(w)

    await w.find('form').trigger('submit')
    await flushPromises()

    expect(alertLine(w).text()).toBe(phrase)
    // Said in the form's line, not under the code field.
    expect(fieldError(w, codeField(w))).toBe('')
  })

  it('a second submit while the first is out sends nothing more; the actions are shut', async () => {
    const w = mountForm()
    await reachCode(w)
    vi.mocked(api.post).mockImplementation(() => new Promise(() => {}))
    await fillCode(w)

    const form = w.find('form').element
    form.dispatchEvent(new Event('submit', { cancelable: true }))
    form.dispatchEvent(new Event('submit', { cancelable: true }))
    await flushPromises()

    expect(calls(COMPLETE)).toHaveLength(1)
    expect(resendButton(w).attributes('disabled')).toBeDefined()
    expect(editButton(w).attributes('disabled')).toBeDefined()
  })

  it('a new code starts a new flow, the next save goes to it, and the old code is cleared', async () => {
    const w = mountForm()
    await reachCode(w, 'att_1')
    await codeField(w).setValue('111111')
    vi.mocked(api.post).mockResolvedValueOnce({ attempt: 'att_2', expires_at: 'x' })

    await waitOutResend()
    // The person pressed the button: the focus is on it, and the code is next.
    ;(resendButton(w).element as HTMLButtonElement).focus()
    await resendButton(w).trigger('click')
    await flushPromises()

    expect((codeField(w).element as HTMLInputElement).value).toBe('')
    expect(w.find('.email-form-note[role="status"]:not(:first-child)').text()).toBe(
      'Отправили новый код.',
    )
    expect(document.activeElement).toBe(codeField(w).element)
    vi.mocked(api.post).mockResolvedValueOnce(undefined)
    await fillCode(w, '222222')
    await w.find('form').trigger('submit')
    await flushPromises()
    expect(api.post).toHaveBeenLastCalledWith(COMPLETE, {
      attempt: 'att_2',
      code: '222222',
      password: PASSWORD,
    })
  })

  it('a second «Отправить код ещё раз» while the first is out sends nothing more', async () => {
    const w = mountForm()
    await reachCode(w)
    await waitOutResend()
    vi.mocked(api.post).mockImplementation(() => new Promise(() => {}))

    const resend = resendButton(w).element as HTMLButtonElement
    resend.click()
    resend.click()
    await flushPromises()

    expect(calls(START)).toHaveLength(2) // the first start, then one resend
  })

  it('«Изменить адрес» goes back with the address kept, focused, the refusal gone', async () => {
    const w = mountForm()
    await reachCode(w)
    vi.mocked(api.post).mockRejectedValueOnce(new ApiResponseError(410, 'x', 'login_expired'))
    await fillCode(w)
    await w.find('form').trigger('submit')
    await flushPromises()

    await editButton(w).trigger('click')
    await flushPromises()

    expect((addressField(w).element as HTMLInputElement).value).toBe(ADDRESS)
    expect(document.activeElement).toBe(addressField(w).element)
    expect(alertLine(w).exists()).toBe(false)
  })
})

// FE-289: the same wait and the same refusal as the sign-up's code step.
describe('EmailResetForm -- the wait before a new code', () => {
  const LIMIT_PHRASE =
    'Слишком много запросов кода. Попробуйте позже: ограничение действует до часа.'

  it('the button waits a minute after a code is sent, and counts the seconds down', async () => {
    const w = mountForm()
    await reachCode(w)

    expect(resendButton(w).attributes('disabled')).toBeDefined()
    expect(resendButton(w).text()).toBe('Отправить код ещё раз через 60 с')

    vi.advanceTimersByTime(59_000)
    await flushPromises()
    expect(resendButton(w).text()).toBe('Отправить код ещё раз через 1 с')

    vi.advanceTimersByTime(1000)
    await flushPromises()
    expect(resendButton(w).text()).toBe('Отправить код ещё раз')
    expect(resendButton(w).attributes('disabled')).toBeUndefined()
  })

  it('a new code sent starts the wait again', async () => {
    const w = mountForm()
    await reachCode(w)
    await waitOutResend()
    vi.mocked(api.post).mockResolvedValueOnce({ attempt: 'att_2', expires_at: 'x' })

    await resendButton(w).trigger('click')
    await flushPromises()

    expect(resendButton(w).attributes('disabled')).toBeDefined()
    expect(resendButton(w).text()).toBe('Отправить код ещё раз через 60 с')
  })

  it('a new code refused for the limit says how long it can last, not "a new code is sent"', async () => {
    const w = mountForm()
    await reachCode(w)
    await waitOutResend()
    vi.mocked(api.post).mockRejectedValueOnce(new ApiResponseError(429, 'x', 'too_many_requests'))

    await resendButton(w).trigger('click')
    await flushPromises()

    expect(alertLine(w).text()).toBe(LIMIT_PHRASE)
    expect(w.text()).not.toContain('Отправили новый код.')
    expect(resendButton(w).text()).toBe('Отправить код ещё раз через 60 с')
    expect(codeField(w).exists()).toBe(true)
  })

  it('the first start refused for the limit, no wait named: the limit of codes, the address stays', async () => {
    vi.mocked(api.post).mockRejectedValueOnce(new ApiResponseError(429, 'x', 'too_many_requests'))
    const w = mountForm()
    await addressField(w).setValue(ADDRESS)

    await w.find('form').trigger('submit')
    await flushPromises()

    expect(alertLine(w).text()).toBe(LIMIT_PHRASE)
    expect(codeField(w).exists()).toBe(false)
  })

  it('a save refused with 429 is the plain "too many attempts", not the limit of codes', async () => {
    const w = mountForm()
    await reachCode(w)
    vi.mocked(api.post).mockRejectedValueOnce(new ApiResponseError(429, 'x', 'too_many_requests'))
    await fillCode(w)

    await w.find('form').trigger('submit')
    await flushPromises()

    expect(alertLine(w).text()).toBe('Слишком много попыток. Попробуйте позже.')
  })

  it('a new code refused for another reason leaves the button open at once', async () => {
    const w = mountForm()
    await reachCode(w)
    await waitOutResend()
    vi.mocked(api.post).mockRejectedValueOnce(new ApiResponseError(502, 'x', 'service_unavailable'))

    await resendButton(w).trigger('click')
    await flushPromises()

    expect(alertLine(w).text()).toBe('Сервис временно недоступен. Попробуйте через минуту.')
    expect(resendButton(w).attributes('disabled')).toBeUndefined()
  })
})
