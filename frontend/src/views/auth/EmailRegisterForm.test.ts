// =============================================================================
// VELO Frontend -- EmailRegisterForm (FE-282): the sign-up by email
// =============================================================================
//
// Three steps in one place: the details (the password rules on screen before
// the submit), the legal documents (FE-195), then the code from the letter,
// then a fresh page at the address the person came from. The real auth store;
// only the network, the brand's files and the page change are stand-ins.
// =============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { PiniaColada, useQueryCache } from '@pinia/colada'
import EmailRegisterForm from '@/views/auth/EmailRegisterForm.vue'
import { VInput } from '@/components/ui'
import { loginDestination } from '@/composables/useAuth'
import { api, ApiResponseError, ApiTimeoutError, getAuthToken } from '@/api/client'
import { CONSENT_TIMEOUT_MS } from '@/stores/auth'
import { keys } from '@/composables/queries/keys'
import { coladaOptions } from '@/composables/queries/setup'
import * as legalFiles from '@/platform/legal'

vi.mock('@/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/client')>()
  return { ...actual, api: { ...actual.api, get: vi.fn(), post: vi.fn(), request: vi.fn() } }
})

vi.mock('@/platform/legal', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/platform/legal')>()),
  getLegalDocuments: vi.fn(),
}))

vi.mock('@/utils/deviceTimezone', () => ({ detectDeviceTimezone: () => 'Europe/Berlin' }))

const START = '/api/v1/auth/email/register/start'
const COMPLETE = '/api/v1/auth/email/register/complete'
const CONSENTS = '/api/v1/users/me/legal-consents'
const PASSWORD = 'long enough secret'
const TERMS: legalFiles.LegalDocument = {
  id: 'terms',
  set: 'user',
  version: '1.0',
  effective_from: '2026-12-01',
  title: { ru: 'Terms', uk: 'Terms', en: 'Terms' },
}
const RESEND_WAIT_MS = 60_000

let replace: ReturnType<typeof vi.spyOn>
let wrapper: VueWrapper | null = null
let pinia: Pinia

beforeEach(() => {
  pinia = createPinia()
  setActivePinia(pinia)
  vi.mocked(legalFiles.getLegalDocuments).mockReset().mockResolvedValue([TERMS])
  loginDestination.value = null
  localStorage.clear()
  vi.mocked(api.post).mockReset()
  vi.mocked(api.request).mockReset().mockResolvedValue({ consents: [] })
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
  wrapper = mount(EmailRegisterForm, {
    attachTo: document.body,
    global: { plugins: [pinia, [PiniaColada, coladaOptions]] },
  })
  return wrapper
}

const nameField = (w: VueWrapper) => w.find('input[autocomplete="given-name"]')
const addressField = (w: VueWrapper) => w.find('input[type="email"]')
const passwordField = (w: VueWrapper) => w.find('input[type="password"]')
const codeField = (w: VueWrapper) => w.find('input[name="one-time-code"]')
const submitButton = (w: VueWrapper) => w.find('button[type="submit"]')
const alertLine = (w: VueWrapper) => w.find('.email-form-note[role="alert"]')
const startCalls = () => vi.mocked(api.post).mock.calls.filter((call) => call[0] === START)
const completeCalls = () => vi.mocked(api.post).mock.calls.filter((call) => call[0] === COMPLETE)
const resendButton = (w: VueWrapper) => w.get('.email-code-actions__action:first-child')
const editButton = (w: VueWrapper) => w.get('.email-code-actions__action:last-child')

/** The text of the error row a field is described by, or ''. */
function fieldError(w: VueWrapper, field: ReturnType<VueWrapper['find']>): string {
  const id = field.attributes('aria-describedby')
  return id ? w.find(`[id="${id}"]`).text() : ''
}

async function fillDetails(w: VueWrapper, password = PASSWORD): Promise<void> {
  await nameField(w).setValue(' Anna ')
  await addressField(w).setValue(' anna@example.test ')
  await passwordField(w).setValue(password)
}

const documentsStep = (w: VueWrapper) => w.find('[data-testid="legal-step"]')
const consentBox = (w: VueWrapper) => w.get('[role="checkbox"]')
const stepError = (w: VueWrapper) => w.find('.legal-step__error[role="alert"]')
const goOn = (w: VueWrapper) => w.get('.legal-step__action')
const consentCalls = () => vi.mocked(api.request).mock.calls.filter((call) => call[1] === CONSENTS)

/** The details are sent on to the documents, which are accepted; nothing has gone yet. */
async function acceptDocuments(w: VueWrapper): Promise<void> {
  await w.find('form').trigger('submit')
  await flushPromises()
  if (consentBox(w).attributes('aria-checked') === 'false') await consentBox(w).trigger('click')
}

/** The details, the documents, and the button that starts the flow. */
async function start(w: VueWrapper): Promise<void> {
  await acceptDocuments(w)
  await goOn(w).trigger('click')
  await flushPromises()
}

/** The wait before a new code is over: the resend button opens. */
async function waitOutResend(): Promise<void> {
  vi.advanceTimersByTime(RESEND_WAIT_MS)
  await flushPromises()
}

async function reachCode(w: VueWrapper, attempt = 'att_1'): Promise<void> {
  vi.mocked(api.post).mockResolvedValueOnce({ attempt, expires_at: '2026-11-30T12:10:00Z' })
  await fillDetails(w)
  await start(w)
}

describe('EmailRegisterForm -- the details', () => {
  it('shows the password rule before anything is sent, tied to the field', () => {
    const w = mountForm()
    const password = passwordField(w)
    expect(password.attributes('autocomplete')).toBe('new-password')
    expect(fieldError(w, password)).toBe('От 10 до 256 знаков. Слишком простой пароль не подойдёт.')
    expect(document.activeElement).toBe(nameField(w).element)
  })

  it('a value that is not an address keeps the person on the details (FE-550)', async () => {
    const w = mountForm()
    await nameField(w).setValue('Анна')
    await addressField(w).setValue('anna@example')
    await passwordField(w).setValue(PASSWORD)

    await w.find('form').trigger('submit')
    await flushPromises()

    // First: the details are still on screen (the documents step has no address field).
    expect(w.find('input[type="email"]').exists()).toBe(true)
    expect(fieldError(w, addressField(w))).toBe('Это не похоже на адрес почты.')
    expect(api.post).not.toHaveBeenCalled()
  })

  it('says it once the address is left, and a submit puts the focus back there (FE-550)', async () => {
    const w = mountForm()
    await fillDetails(w)
    await addressField(w).setValue('anna')

    await addressField(w).trigger('blur')
    expect(fieldError(w, addressField(w))).toBe('Это не похоже на адрес почты.')

    ;(nameField(w).element as HTMLInputElement).focus()
    await w.find('form').trigger('submit')
    expect(document.activeElement).toBe(addressField(w).element)
  })

  it('the address field takes the 254 characters the backend takes, the name 100', () => {
    const w = mountForm()
    expect(addressField(w).attributes('maxlength')).toBe('254')
    expect(nameField(w).attributes('maxlength')).toBe('100')
  })

  it('the button waits for a name, an address and a password within the rule', async () => {
    const w = mountForm()
    expect(submitButton(w).attributes('disabled')).toBeDefined()
    await fillDetails(w, 'a'.repeat(9))
    expect(submitButton(w).attributes('disabled')).toBeDefined()
    // Nine emoji are nine characters for the backend, though .length says 18.
    await passwordField(w).setValue('🔑'.repeat(9))
    expect(submitButton(w).attributes('disabled')).toBeDefined()
    await passwordField(w).setValue('🔑'.repeat(10))
    expect(submitButton(w).attributes('disabled')).toBeUndefined()
  })

  it('a password over 256 characters is said under the field and not sent', async () => {
    const w = mountForm()
    await fillDetails(w, 'a'.repeat(257))

    expect(fieldError(w, passwordField(w))).toBe('Пароль длиннее 256 знаков.')
    await w.find('form').trigger('submit')
    await flushPromises()
    expect(documentsStep(w).exists()).toBe(false)
    expect(api.post).not.toHaveBeenCalled()
  })

  it('sends the trimmed details with the language and the zone of this browser', async () => {
    const w = mountForm()
    await reachCode(w)

    expect(api.post).toHaveBeenCalledWith(START, {
      address: 'anna@example.test',
      password: PASSWORD,
      first_name: 'Anna',
      language: 'ru',
      timezone: 'Europe/Berlin',
    })
    expect(w.find('[role="status"]').text()).toBe(
      'Проверьте почту: письмо ушло на anna@example.test.',
    )
    expect(document.activeElement).toBe(codeField(w).element)
  })

  // A type=email input drops the spaces of what is typed, so a typed address is
  // trimmed before the form sees it: the form's own trim is tested with the value
  // handed in as the field's model, as a paste the browser did not clean would.
  it('the address is trimmed by the form itself, in the request and in what the code step says', async () => {
    vi.mocked(api.post).mockResolvedValueOnce({ attempt: 'att_1', expires_at: 'x' })
    const w = mountForm()
    await fillDetails(w)
    await w.findAllComponents(VInput)[1]?.setValue('  anna@example.test  ')

    await start(w)

    expect(startCalls().map((call) => (call[1] as { address: string }).address)).toEqual([
      'anna@example.test',
    ])
    expect(w.find('[role="status"]').text()).toBe(
      'Проверьте почту: письмо ушло на anna@example.test.',
    )
  })

  it('a second submit while the start is out sends nothing more', async () => {
    vi.mocked(api.post).mockImplementation(() => new Promise(() => {}))
    const w = mountForm()
    await fillDetails(w)

    await acceptDocuments(w)
    // Two clicks before the button re-renders: only the guard can stop the second.
    const button = goOn(w).element as HTMLButtonElement
    button.click()
    button.click()
    await flushPromises()

    expect(startCalls()).toHaveLength(1)
    // The ignored click is no refusal: the person stays on the step.
    expect(documentsStep(w).exists()).toBe(true)
  })

  it('a zone the server does not know: the start goes again without one', async () => {
    vi.mocked(api.post)
      .mockRejectedValueOnce(new ApiResponseError(422, 'x', 'timezone_invalid'))
      .mockResolvedValueOnce({ attempt: 'att_1', expires_at: '2026-11-30T12:10:00Z' })
    const w = mountForm()
    await fillDetails(w)

    await start(w)

    expect(startCalls().map((call) => (call[1] as { timezone: unknown }).timezone)).toEqual([
      'Europe/Berlin',
      null,
    ])
    expect(codeField(w).exists()).toBe(true)
  })

  it.each([
    ['password_too_common', 'Это слишком частый пароль. Придумайте другой.'],
    ['password_too_short', 'Пароль короче 10 знаков.'],
  ])('%s lands under the password field', async (code, phrase) => {
    vi.mocked(api.post).mockRejectedValue(new ApiResponseError(422, 'x', code))
    const w = mountForm()
    await fillDetails(w)

    await start(w)

    expect(fieldError(w, passwordField(w))).toBe(phrase)
    expect(alertLine(w).exists()).toBe(false)
  })

  it('a malformed address lands under the address field', async () => {
    vi.mocked(api.post).mockRejectedValue(new ApiResponseError(422, 'x', 'address_invalid'))
    const w = mountForm()
    await fillDetails(w)

    await start(w)

    expect(fieldError(w, addressField(w))).toBe('Это не похоже на адрес почты.')
    expect(alertLine(w).exists()).toBe(false)
  })

  it('a refusal that is gone after a good start: the code step opens clean', async () => {
    vi.mocked(api.post)
      .mockRejectedValueOnce(new ApiResponseError(502, 'x', 'service_unavailable'))
      .mockResolvedValueOnce({ attempt: 'att_1', expires_at: '2026-11-30T12:10:00Z' })
    const w = mountForm()
    await fillDetails(w)
    await start(w)
    expect(stepError(w).exists()).toBe(true)

    await goOn(w).trigger('click')
    await flushPromises()

    expect(codeField(w).exists()).toBe(true)
    expect(alertLine(w).exists()).toBe(false)
  })

  it('too many starts: says how long to wait when the server names it', async () => {
    vi.mocked(api.post).mockRejectedValue(
      Object.assign(new ApiResponseError(429, 'x', 'too_many_requests'), {
        retryAfterSeconds: 1800,
      }),
    )
    const w = mountForm()
    await fillDetails(w)

    await start(w)

    expect(stepError(w).text()).toBe('Слишком много попыток. Попробуйте через 30 мин.')
    expect(goOn(w).attributes('disabled')).toBeUndefined()
  })
})

// FE-195. The core has no words for the step (they are the brand's), so the
// texts of its own read here are the keys.
describe('EmailRegisterForm -- the legal documents', () => {
  it('stand between the details and the letter: nothing is sent before they are accepted', async () => {
    const w = mountForm()
    await fillDetails(w)
    await w.find('form').trigger('submit')
    await flushPromises()

    expect(documentsStep(w).text()).toContain('Terms')
    expect(goOn(w).attributes('disabled')).toBeDefined()
    await goOn(w).trigger('click')
    // Nobody to ask about yet: the consents are not read before the account.
    expect(api.get).not.toHaveBeenCalled()
    expect(api.post).not.toHaveBeenCalled()
  })

  it('an empty set holds the sign-up: there is nothing to tick, and the button is shut', async () => {
    vi.mocked(legalFiles.getLegalDocuments).mockResolvedValue([])
    const w = mountForm()
    await fillDetails(w)
    await w.find('form').trigger('submit')
    await flushPromises()

    expect(w.find('[role="checkbox"]').exists()).toBe(false)
    expect(goOn(w).attributes('disabled')).toBeDefined()
  })

  it('back returns to the filled details, and the documents stay accepted', async () => {
    const w = mountForm()
    await fillDetails(w)
    await acceptDocuments(w)

    await w.get('.legal-step__bar button').trigger('click')
    await flushPromises()
    expect((addressField(w).element as HTMLInputElement).value).toBe('anna@example.test')
    expect((passwordField(w).element as HTMLInputElement).value).toBe(PASSWORD)
    expect(document.activeElement).toBe(nameField(w).element)

    await w.find('form').trigger('submit')
    await flushPromises()
    expect(consentBox(w).attributes('aria-checked')).toBe('true')
    expect(api.post).not.toHaveBeenCalled()
  })

  // Minutes over the letter: the cache has let the list go, and the step opens
  // on a cold one. No list on screen, no button.
  it('opened again without the list: the button waits for it, the tick is there after', async () => {
    const w = mountForm()
    await reachCode(w)
    const cache = useQueryCache(pinia)
    for (const entry of cache.getEntries({ key: keys.legal.index() })) cache.remove(entry)
    let answer!: (documents: legalFiles.LegalDocument[]) => void
    vi.mocked(legalFiles.getLegalDocuments).mockReturnValue(
      new Promise((resolve) => (answer = resolve)),
    )

    await editButton(w).trigger('click')
    await flushPromises()
    await w.find('form').trigger('submit')
    await flushPromises()
    expect(w.find('[role="checkbox"]').exists()).toBe(false)
    expect(goOn(w).attributes('disabled')).toBeDefined()
    await goOn(w).trigger('click')
    expect(startCalls()).toHaveLength(1)

    answer([TERMS])
    await flushPromises()
    expect(consentBox(w).attributes('aria-checked')).toBe('true')
    expect(goOn(w).attributes('disabled')).toBeUndefined()
  })

  it('says when it takes the whole screen and when it gives it back', async () => {
    const w = mountForm()
    await reachCode(w)
    expect(w.emitted('documents')).toEqual([[true], [false]])
  })

  it('the consent goes after the code, on the new session, before the page leaves', async () => {
    const w = mountForm()
    await reachCode(w)
    expect(consentCalls()).toHaveLength(0)
    let token: string | null = null
    vi.mocked(api.post).mockResolvedValueOnce({ session_token: 'tok_new', user: {} })
    vi.mocked(api.request).mockImplementationOnce(async () => {
      token = getAuthToken()
      expect(replace).not.toHaveBeenCalled()
      return { consents: [] }
    })

    await codeField(w).setValue('123456')
    await w.find('form').trigger('submit')
    await flushPromises()

    // A short wait of its own: the session is not kept until this one ends.
    expect(consentCalls()).toEqual([
      [
        'POST',
        CONSENTS,
        {
          timeoutMs: CONSENT_TIMEOUT_MS,
          body: { language: 'ru', documents: [{ document: 'terms', version: '1.0' }] },
        },
      ],
    ])
    expect(token).toBe('tok_new')
    expect(getAuthToken()).toBeNull()
    expect(replace).toHaveBeenCalledTimes(1)
  })

  it('a consent that was not recorded does not hold the new account at the spent code', async () => {
    const w = mountForm()
    await reachCode(w)
    vi.mocked(api.post).mockResolvedValueOnce({ session_token: 'tok_new', user: {} })
    vi.mocked(api.request).mockRejectedValueOnce(new ApiTimeoutError(CONSENT_TIMEOUT_MS))

    await codeField(w).setValue('123456')
    await w.find('form').trigger('submit')
    await flushPromises()

    expect(replace).toHaveBeenCalledWith('/')
    expect(localStorage.getItem('velo_token')).toBe('tok_new')
    expect(getAuthToken()).toBeNull()
  })

  it('a wrong code records nothing', async () => {
    const w = mountForm()
    await reachCode(w)
    vi.mocked(api.post).mockRejectedValueOnce(new ApiResponseError(422, 'x', 'code_wrong'))

    await codeField(w).setValue('000000')
    await w.find('form').trigger('submit')
    await flushPromises()

    expect(consentCalls()).toHaveLength(0)
  })
})

describe('EmailRegisterForm -- the code', () => {
  it('the code field takes six digits and asks the browser not to fill it', async () => {
    const w = mountForm()
    await reachCode(w)
    const field = codeField(w)
    expect(field.attributes('autocomplete')).toBe('off')
    expect(field.attributes('inputmode')).toBe('numeric')
    // The last field of the sign-up: the keyboard's Enter key says "go" (FE-289).
    expect(field.attributes('enterkeyhint')).toBe('go')

    await field.setValue('12a-34 5678')
    expect((field.element as HTMLInputElement).value).toBe('123456')
    expect(submitButton(w).attributes('disabled')).toBeUndefined()
  })

  it('the code makes the account and lands where the person came from', async () => {
    loginDestination.value = '/open/abc'
    const w = mountForm()
    await reachCode(w)
    vi.mocked(api.post).mockResolvedValueOnce({ session_token: 'tok_new', user: {} })

    await codeField(w).setValue('123456')
    await w.find('form').trigger('submit')
    await flushPromises()

    expect(api.post).toHaveBeenCalledWith(COMPLETE, { attempt: 'att_1', code: '123456' })
    expect(replace).toHaveBeenCalledWith('/open/abc')
    expect(localStorage.getItem('velo_token')).toBe('tok_new')
    expect(JSON.stringify({ ...localStorage })).not.toContain(PASSWORD)
  })

  it('a wrong code says how many tries are left, under the field', async () => {
    const w = mountForm()
    await reachCode(w)
    vi.mocked(api.post).mockRejectedValueOnce(
      Object.assign(new ApiResponseError(422, 'x', 'code_wrong'), {
        extra: { attempts_left: 2 },
      }),
    )

    await codeField(w).setValue('000000')
    await w.find('form').trigger('submit')
    await flushPromises()

    expect(fieldError(w, codeField(w))).toBe('Неверный код. Осталось попыток: 2.')
    expect(alertLine(w).exists()).toBe(false)
    expect(replace).not.toHaveBeenCalled()
  })

  it('the confirm waits for six digits: a stray submit sends nothing', async () => {
    const w = mountForm()
    await reachCode(w)
    await codeField(w).setValue('12345')

    // A submit that skips the shut button (Enter in the field, a script).
    await w.find('form').trigger('submit')
    await flushPromises()

    expect(completeCalls()).toHaveLength(0)
  })

  it.each([
    ['login_expired', 410, 'Код устарел. Отправьте код ещё раз.'],
    ['code_exhausted', 410, 'Попытки закончились. Отправьте код ещё раз.'],
    [
      'email_taken',
      409,
      'На этот адрес уже есть аккаунт. Нажмите «Войти по почте». Если пароля нет или он забыт, там же есть «Забыли пароль?».',
    ],
  ])('%s is a phrase', async (code, status, phrase) => {
    const w = mountForm()
    await reachCode(w)
    vi.mocked(api.post).mockRejectedValueOnce(new ApiResponseError(status, 'x', code))

    await codeField(w).setValue('123456')
    await w.find('form').trigger('submit')
    await flushPromises()

    expect(alertLine(w).text()).toBe(phrase)
    // Said in the form's line, not under the code field.
    expect(fieldError(w, codeField(w))).toBe('')
  })

  it('a new code starts a new flow, and the next code goes to it', async () => {
    const w = mountForm()
    await reachCode(w, 'att_1')
    vi.mocked(api.post).mockResolvedValueOnce({
      attempt: 'att_2',
      expires_at: '2026-11-30T12:20:00Z',
    })

    await waitOutResend()
    // The person pressed the button: the focus is on it, and the code is next.
    ;(resendButton(w).element as HTMLButtonElement).focus()
    await resendButton(w).trigger('click')
    await flushPromises()

    expect(startCalls()).toHaveLength(2)
    expect(w.find('.email-form-note[role="status"]:not(:first-child)').text()).toBe(
      'Отправили новый код.',
    )
    expect(document.activeElement).toBe(codeField(w).element)

    vi.mocked(api.post).mockResolvedValueOnce({ session_token: 'tok_new', user: {} })
    await codeField(w).setValue('654321')
    await w.find('form').trigger('submit')
    await flushPromises()
    expect(api.post).toHaveBeenCalledWith(COMPLETE, { attempt: 'att_2', code: '654321' })
  })

  it('«Изменить данные» goes back with the details kept and the name field focused', async () => {
    const w = mountForm()
    await reachCode(w)

    await editButton(w).trigger('click')
    await flushPromises()

    expect((addressField(w).element as HTMLInputElement).value).toBe('anna@example.test')
    expect((nameField(w).element as HTMLInputElement).value).toBe(' Anna ')
    expect((passwordField(w).element as HTMLInputElement).value).toBe(PASSWORD)
    expect(document.activeElement).toBe(nameField(w).element)
  })

  it('after «Изменить данные» the last refusal is gone and a new start asks for a new code', async () => {
    const w = mountForm()
    await reachCode(w)
    vi.mocked(api.post).mockRejectedValueOnce(new ApiResponseError(410, 'x', 'login_expired'))
    await codeField(w).setValue('123456')
    await w.find('form').trigger('submit')
    await flushPromises()
    expect(alertLine(w).exists()).toBe(true)

    await editButton(w).trigger('click')
    await flushPromises()
    expect(alertLine(w).exists()).toBe(false)

    vi.mocked(api.post).mockResolvedValueOnce({
      attempt: 'att_2',
      expires_at: '2026-11-30T12:20:00Z',
    })
    await start(w)
    expect((codeField(w).element as HTMLInputElement).value).toBe('')
    expect(submitButton(w).attributes('disabled')).toBeDefined()
  })

  it('while a code is out, the actions are shut and a second submit sends nothing', async () => {
    const w = mountForm()
    await reachCode(w)
    vi.mocked(api.post).mockImplementation(() => new Promise(() => {}))
    await codeField(w).setValue('123456')

    // Two submits before the form re-renders: only the guard can stop the second.
    const form = w.find('form').element
    form.dispatchEvent(new Event('submit', { cancelable: true }))
    form.dispatchEvent(new Event('submit', { cancelable: true }))
    await flushPromises()

    expect(completeCalls()).toHaveLength(1)
    expect(resendButton(w).attributes('disabled')).toBeDefined()
    expect(editButton(w).attributes('disabled')).toBeDefined()
  })

  it('a second «Отправить код ещё раз» while the first is out sends nothing more', async () => {
    const w = mountForm()
    await reachCode(w)
    await waitOutResend()
    vi.mocked(api.post).mockImplementation(() => new Promise(() => {}))

    // Two clicks before the button re-renders disabled: the guard stops the second.
    const resend = resendButton(w).element as HTMLButtonElement
    resend.click()
    resend.click()
    await flushPromises()

    expect(startCalls()).toHaveLength(2) // the first start, then one resend
    expect(resendButton(w).attributes('disabled')).toBeDefined()
  })
})

// FE-289: the backend lets an address start four codes an hour and names no
// wait the browser can read, so the button for a new code counts a short wait
// down, and the refusal says how long the limit can last.
describe('EmailRegisterForm -- the wait before a new code', () => {
  const LIMIT_PHRASE =
    'Слишком много запросов кода. Попробуйте позже: ограничение действует до часа.'

  it('the button waits a minute after a code is sent, and counts the seconds down', async () => {
    const w = mountForm()
    await reachCode(w)

    expect(resendButton(w).attributes('disabled')).toBeDefined()
    expect(resendButton(w).text()).toBe('Отправить код ещё раз через 60 с')

    vi.advanceTimersByTime(1000)
    await flushPromises()
    expect(resendButton(w).text()).toBe('Отправить код ещё раз через 59 с')

    vi.advanceTimersByTime(58_000)
    await flushPromises()
    expect(resendButton(w).text()).toBe('Отправить код ещё раз через 1 с')
    expect(resendButton(w).attributes('disabled')).toBeDefined()

    vi.advanceTimersByTime(1000)
    await flushPromises()
    expect(resendButton(w).text()).toBe('Отправить код ещё раз')
    expect(resendButton(w).attributes('disabled')).toBeUndefined()
  })

  it('a new code sent starts the wait again', async () => {
    const w = mountForm()
    await reachCode(w)
    await waitOutResend()
    vi.mocked(api.post).mockResolvedValueOnce({
      attempt: 'att_2',
      expires_at: '2026-11-30T12:20:00Z',
    })

    await resendButton(w).trigger('click')
    await flushPromises()

    expect(resendButton(w).attributes('disabled')).toBeDefined()
    expect(resendButton(w).text()).toBe('Отправить код ещё раз через 60 с')
  })

  it('a new code refused for the limit says how long it can last, and the wait starts again', async () => {
    const w = mountForm()
    await reachCode(w)
    await waitOutResend()
    vi.mocked(api.post).mockRejectedValueOnce(new ApiResponseError(429, 'x', 'too_many_requests'))

    await resendButton(w).trigger('click')
    await flushPromises()

    expect(alertLine(w).text()).toBe(LIMIT_PHRASE)
    expect(w.text()).not.toContain('Отправили новый код.')
    expect(resendButton(w).attributes('disabled')).toBeDefined()
    expect(resendButton(w).text()).toBe('Отправить код ещё раз через 60 с')
    // The code step stays: the person can still type the code of the last letter.
    expect(codeField(w).exists()).toBe(true)
  })

  it('the first start refused for the limit says the same, and the details stay', async () => {
    vi.mocked(api.post).mockRejectedValueOnce(new ApiResponseError(429, 'x', 'too_many_requests'))
    const w = mountForm()
    await fillDetails(w)

    await start(w)

    expect(stepError(w).text()).toBe(LIMIT_PHRASE)
    // No letter went: the code step does not open, the details are still there.
    expect(codeField(w).exists()).toBe(false)
    await w.get('.legal-step__bar button').trigger('click')
    await flushPromises()
    expect((addressField(w).element as HTMLInputElement).value).toBe('anna@example.test')
  })

  it('a code refused with 429 is the plain "too many attempts", not the limit of codes', async () => {
    const w = mountForm()
    await reachCode(w)
    vi.mocked(api.post).mockRejectedValueOnce(new ApiResponseError(429, 'x', 'too_many_requests'))

    await codeField(w).setValue('123456')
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
