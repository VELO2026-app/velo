// =============================================================================
// VELO Frontend -- SecurityEmailBlock (FE-281): add, change and remove the email
// =============================================================================
//
// The block runs the backend's code flow (BE-270): the address -> a code in a
// letter -> the address is the account's. The real auth store and the real
// api/users wrappers; only the client (the network) is a stand-in, so the
// requests asserted are the ones the backend would get. The refusals are the
// codes account_router.py names: each reaches the person as a phrase.
// =============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import SecurityEmailBlock from './SecurityEmailBlock.vue'
import { accountUser } from './security.test.fixture'
import { useAuthStore } from '@/stores/auth'
import { api, ApiResponseError } from '@/api/client'

vi.mock('@/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/client')>()
  return {
    ...actual,
    api: {
      get: vi.fn(),
      post: vi.fn(),
      put: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
      request: vi.fn(),
    },
  }
})

vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ info: vi.fn(), error: vi.fn(), success: vi.fn() }),
}))

const START = '/api/v1/users/me/email/start'
const COMPLETE = '/api/v1/users/me/email/complete'
const EMAIL = '/api/v1/users/me/email'
const ME = '/api/v1/users/me'
const ADDRESS = 'anna@example.test'
const NEW_ADDRESS = 'anna@new.example.test'

let wrapper: VueWrapper | null = null

beforeEach(() => {
  setActivePinia(createPinia())
  vi.mocked(api.get).mockReset()
  vi.mocked(api.post).mockReset()
  vi.mocked(api.request).mockReset()
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

/** Mount the block for an account (a session token is held, so a reload asks the server). */
function mountBlock(user = accountUser()): VueWrapper {
  const auth = useAuthStore()
  auth.token = 'token'
  auth.user = user
  wrapper = mount(SecurityEmailBlock, { attachTo: document.body })
  return wrapper
}

function refusal(status: number, code: string, extra: Record<string, unknown> = {}) {
  const error = new ApiResponseError(status, 'detail', code)
  error.extra = extra
  return error
}

const started = { attempt: 'att_1', expires_at: '2026-11-30T12:10:00Z' }

const buttons = (w: VueWrapper) => w.findAll('button')
function buttonNamed(w: VueWrapper, text: string) {
  const found = buttons(w).find((b) => b.text() === text)
  if (!found)
    throw new Error(
      `no button "${text}" among: ${buttons(w)
        .map((b) => b.text())
        .join(', ')}`,
    )
  return found
}
/** The first button of the block: the one that opens the form. */
function firstButton(w: VueWrapper) {
  const [first] = buttons(w)
  if (!first) throw new Error('no button')
  return first
}
const addressField = (w: VueWrapper) => w.find('input[type="email"]')
const alertLine = (w: VueWrapper) => w.get('.security-email__text[role="alert"]')
const statusLine = (w: VueWrapper) => w.get('.security-email__text[role="status"]')
const codeField = (w: VueWrapper) => w.find('input[name="one-time-code"]')
const calls = (path: string) => vi.mocked(api.post).mock.calls.filter((call) => call[0] === path)

/** The text of the error row a field is described by, or ''. */
function fieldError(w: VueWrapper, field: ReturnType<VueWrapper['find']>): string {
  const id = field.attributes('aria-describedby')
  return id ? w.find(`[id="${id}"]`).text() : ''
}

/** Open the address step and send the address; ends on the code step. */
async function reachCode(w: VueWrapper, address = ADDRESS): Promise<void> {
  vi.mocked(api.post).mockResolvedValueOnce(started)
  await firstButton(w).trigger('click')
  await addressField(w).setValue(` ${address} `)
  await w.find('form').trigger('submit')
  await flushPromises()
}

describe('SecurityEmailBlock -- no address yet', () => {
  it('says there is no email and offers to add one, and nothing to remove', () => {
    const w = mountBlock()
    expect(w.text()).toContain('Почта не добавлена')
    expect(buttons(w).map((b) => b.text())).toEqual(['Добавить почту'])
    expect(w.find('[data-testid="security-email-value"]').exists()).toBe(false)
  })

  it('adds the address: the address, the code, then the account holds it', async () => {
    const w = mountBlock()
    await reachCode(w)

    // The trimmed address went to the backend; the code step names it.
    expect(calls(START)).toEqual([[START, { address: ADDRESS }]])
    expect(statusLine(w).text()).toBe('Проверьте почту: письмо ушло на anna@example.test.')
    expect(document.activeElement).toBe(codeField(w).element)
    // The last field before the button: the keyboard's Enter key says "go" (FE-289).
    expect(codeField(w).attributes('enterkeyhint')).toBe('go')

    vi.mocked(api.post).mockResolvedValueOnce(accountUser({ email: ADDRESS }))
    await codeField(w).setValue('123456')
    await w.find('form').trigger('submit')
    await flushPromises()

    expect(calls(COMPLETE)).toEqual([[COMPLETE, { attempt: 'att_1', code: '123456' }]])
    // The answer of the door is the account as it now is: no second read.
    expect(api.get).not.toHaveBeenCalled()
    expect(w.get('[data-testid="security-email-value"]').text()).toBe(ADDRESS)
    expect(statusLine(w).text()).toBe('Почта добавлена и подтверждена.')
    expect(buttons(w).map((b) => b.text())).toEqual(['Изменить почту', 'Удалить почту'])
  })

  it('the confirm button waits for six digits', async () => {
    const w = mountBlock()
    await reachCode(w)
    const submit = w.get('button[type="submit"]')
    expect(submit.attributes('disabled')).toBeDefined()
    await codeField(w).setValue('12345')
    expect(submit.attributes('disabled')).toBeDefined()
    await codeField(w).setValue('123456')
    expect(submit.attributes('disabled')).toBeUndefined()
  })

  it('a second submit while the start is out sends nothing more', async () => {
    vi.mocked(api.post).mockImplementation(() => new Promise(() => {}))
    const w = mountBlock()
    await firstButton(w).trigger('click')
    await addressField(w).setValue(ADDRESS)
    await w.find('form').trigger('submit')
    await w.find('form').trigger('submit')
    await flushPromises()
    expect(calls(START)).toHaveLength(1)
  })

  it('cancel leaves the form without a request and forgets the address', async () => {
    const w = mountBlock()
    await firstButton(w).trigger('click')
    await addressField(w).setValue(ADDRESS)
    await buttonNamed(w, 'Отмена').trigger('click')

    expect(api.post).not.toHaveBeenCalled()
    expect(buttons(w).map((b) => b.text())).toEqual(['Добавить почту'])
    await firstButton(w).trigger('click')
    expect((addressField(w).element as HTMLInputElement).value).toBe('')
  })
})

describe('SecurityEmailBlock -- the refusals of the start', () => {
  it('an address the backend does not take is said under the field', async () => {
    const w = mountBlock()
    vi.mocked(api.post).mockRejectedValueOnce(refusal(422, 'address_invalid'))
    await firstButton(w).trigger('click')
    await addressField(w).setValue(ADDRESS)
    await w.find('form').trigger('submit')
    await flushPromises()

    expect(fieldError(w, addressField(w))).toBe('Это не похоже на адрес почты.')
    expect(codeField(w).exists()).toBe(false)
  })

  it('a value that is not an address is said at the field and not sent (FE-550)', async () => {
    const w = mountBlock()
    await firstButton(w).trigger('click')
    await addressField(w).setValue('nope')
    await w.find('form').trigger('submit')
    await flushPromises()

    expect(fieldError(w, addressField(w))).toBe('Это не похоже на адрес почты.')
    expect(api.post).not.toHaveBeenCalled()
  })

  it('says it once the address is left, and a submit puts the focus back there (FE-550)', async () => {
    const w = mountBlock()
    await firstButton(w).trigger('click')
    await addressField(w).setValue('nope')

    await addressField(w).trigger('blur')
    expect(fieldError(w, addressField(w))).toBe('Это не похоже на адрес почты.')

    ;(w.find('button[type="submit"]').element as HTMLButtonElement).focus()
    await w.find('form').trigger('submit')
    expect(document.activeElement).toBe(addressField(w).element)
  })

  it('too many starts is said with the wait the server named', async () => {
    const w = mountBlock()
    const limited = refusal(429, 'too_many_requests')
    limited.retryAfterSeconds = 120
    vi.mocked(api.post).mockRejectedValueOnce(limited)
    await firstButton(w).trigger('click')
    await addressField(w).setValue(ADDRESS)
    await w.find('form').trigger('submit')
    await flushPromises()

    expect(alertLine(w).text()).toBe('Слишком много попыток. Попробуйте через 2 мин.')
  })

  it('a letter service that cannot, and no answer at all, are worded apart', async () => {
    const w = mountBlock()
    vi.mocked(api.post).mockRejectedValueOnce(refusal(502, 'service_unavailable'))
    await firstButton(w).trigger('click')
    await addressField(w).setValue(ADDRESS)
    await w.find('form').trigger('submit')
    await flushPromises()
    const unavailable = alertLine(w).text()

    vi.mocked(api.post).mockRejectedValueOnce(new (await import('@/api/client')).ApiNetworkError())
    await w.find('form').trigger('submit')
    await flushPromises()
    expect(alertLine(w).text()).not.toBe(unavailable)
  })
})

describe('SecurityEmailBlock -- the refusals of the code', () => {
  it('a wrong code says so under the field with the tries left, and keeps the step', async () => {
    const w = mountBlock()
    await reachCode(w)
    vi.mocked(api.post).mockRejectedValueOnce(refusal(422, 'code_wrong', { attempts_left: 2 }))
    await codeField(w).setValue('000000')
    await w.find('form').trigger('submit')
    await flushPromises()

    expect(fieldError(w, codeField(w))).toBe('Неверный код. Осталось попыток: 2.')
    expect(codeField(w).exists()).toBe(true)
  })

  it('an expired code says to send it again, and sending it starts a new flow for the same address', async () => {
    const w = mountBlock()
    await reachCode(w)
    vi.mocked(api.post).mockRejectedValueOnce(refusal(410, 'login_expired'))
    await codeField(w).setValue('123456')
    await w.find('form').trigger('submit')
    await flushPromises()
    expect(alertLine(w).text()).toBe('Код устарел. Отправьте код ещё раз.')

    vi.mocked(api.post).mockResolvedValueOnce({ ...started, attempt: 'att_2' })
    await buttonNamed(w, 'Отправить код ещё раз').trigger('click')
    await flushPromises()

    expect(calls(START)).toEqual([
      [START, { address: ADDRESS }],
      [START, { address: ADDRESS }],
    ])
    expect(w.findAll('.security-email__text[role="status"]').map((p) => p.text())).toContain(
      'Отправили новый код.',
    )
    // The new code goes with the new flow's handle, not the dead one's.
    vi.mocked(api.post).mockResolvedValueOnce(accountUser({ email: ADDRESS }))
    await codeField(w).setValue('654321')
    await w.find('form').trigger('submit')
    await flushPromises()
    // The refused try went with the dead flow; the new code goes with the new one.
    expect(calls(COMPLETE)).toEqual([
      [COMPLETE, { attempt: 'att_1', code: '123456' }],
      [COMPLETE, { attempt: 'att_2', code: '654321' }],
    ])
  })

  it.each([
    ['an expired code', refusal(410, 'login_expired')],
    ['used-up tries', refusal(410, 'code_exhausted')],
  ])(
    '%s: confirm waits for the code to be sent again, which brings it back',
    async (_label, error) => {
      const w = mountBlock()
      await reachCode(w)
      vi.mocked(api.post).mockRejectedValueOnce(error)
      await codeField(w).setValue('123456')
      await w.find('form').trigger('submit')
      await flushPromises()
      expect(w.get('button[type="submit"]').attributes('disabled')).toBeDefined()

      vi.mocked(api.post).mockResolvedValueOnce({ ...started, attempt: 'att_2' })
      await buttonNamed(w, 'Отправить код ещё раз').trigger('click')
      await flushPromises()
      await codeField(w).setValue('654321')
      expect(w.get('button[type="submit"]').attributes('disabled')).toBeUndefined()
    },
  )

  it('a wrong code does not end the flow: confirm stays for the next try', async () => {
    const w = mountBlock()
    await reachCode(w)
    vi.mocked(api.post).mockRejectedValueOnce(refusal(422, 'code_wrong', { attempts_left: 2 }))
    await codeField(w).setValue('000000')
    await w.find('form').trigger('submit')
    await flushPromises()
    await codeField(w).setValue('111111')
    expect(w.get('button[type="submit"]').attributes('disabled')).toBeUndefined()
  })

  it('used-up tries are worded as what they are', async () => {
    const w = mountBlock()
    await reachCode(w)
    vi.mocked(api.post).mockRejectedValueOnce(refusal(410, 'code_exhausted'))
    await codeField(w).setValue('111111')
    await w.find('form').trigger('submit')
    await flushPromises()
    expect(alertLine(w).text()).toBe('Попытки закончились. Отправьте код ещё раз.')
  })

  it('a limit on the code is worded as a limit, and does not end the flow', async () => {
    const w = mountBlock()
    await reachCode(w)
    vi.mocked(api.post).mockRejectedValueOnce(refusal(429, 'too_many_requests'))
    await codeField(w).setValue('222222')
    await w.find('form').trigger('submit')
    await flushPromises()
    expect(alertLine(w).text()).toBe('Слишком много попыток. Попробуйте позже.')
    expect(w.get('button[type="submit"]').attributes('disabled')).toBeUndefined()
  })

  it('an address another account took meanwhile sends the person back to the address', async () => {
    const w = mountBlock()
    await reachCode(w)
    vi.mocked(api.post).mockRejectedValueOnce(refusal(409, 'email_taken'))
    await codeField(w).setValue('123456')
    await w.find('form').trigger('submit')
    await flushPromises()

    expect(codeField(w).exists()).toBe(false)
    expect((addressField(w).element as HTMLInputElement).value).toBe(ADDRESS)
    expect(alertLine(w).text()).toBe('Этот адрес уже привязан к другому аккаунту. Укажите другой.')
  })

  it('"change the address" returns to the address, as typed, without a request', async () => {
    const w = mountBlock()
    await reachCode(w)
    vi.mocked(api.post).mockClear()
    await buttonNamed(w, 'Изменить адрес').trigger('click')
    await flushPromises()

    expect((addressField(w).element as HTMLInputElement).value).toBe(ADDRESS)
    expect(api.post).not.toHaveBeenCalled()
  })
})

describe('SecurityEmailBlock -- change the address', () => {
  const withEmail = () => accountUser({ email: ADDRESS, has_password: true })

  it('shows the address and a change button, and the same two steps change it', async () => {
    const w = mountBlock(withEmail())
    expect(w.get('[data-testid="security-email-value"]').text()).toBe(ADDRESS)

    await reachCode(w, NEW_ADDRESS)
    expect(calls(START)).toEqual([[START, { address: NEW_ADDRESS }]])

    vi.mocked(api.post).mockResolvedValueOnce(
      accountUser({ email: NEW_ADDRESS, has_password: true }),
    )
    await codeField(w).setValue('123456')
    await w.find('form').trigger('submit')
    await flushPromises()

    expect(w.get('[data-testid="security-email-value"]').text()).toBe(NEW_ADDRESS)
    expect(statusLine(w).text()).toBe('Почта изменена.')
  })

  it('the address field is labelled for the new address', async () => {
    const w = mountBlock(withEmail())
    await firstButton(w).trigger('click')
    expect(w.get('label').text()).toBe('Новая почта')
  })

  it('the old address stays while the new one is unconfirmed', async () => {
    const w = mountBlock(withEmail())
    await reachCode(w, NEW_ADDRESS)
    await buttonNamed(w, 'Отмена').trigger('click')
    expect(w.get('[data-testid="security-email-value"]').text()).toBe(ADDRESS)
  })
})

describe('SecurityEmailBlock -- remove the address', () => {
  /** Press a button of the open confirm dialog (it is teleported to the body). */
  function pressDialog(text: string): void {
    const found = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('.v-confirm__actions button'),
    ).find((b) => b.textContent?.trim() === text)
    if (!found) throw new Error(`no dialog button "${text}"`)
    found.click()
  }

  it('is offered while Telegram stays, and says the password goes with it', async () => {
    const w = mountBlock(accountUser({ email: ADDRESS, has_password: true }))
    await buttonNamed(w, 'Удалить почту').trigger('click')
    await flushPromises()
    expect(document.body.textContent).toContain(
      'Почта anna@example.test и пароль будут удалены. Войти можно будет только через Telegram.',
    )
  })

  it('without a password the dialog does not mention one', async () => {
    const w = mountBlock(accountUser({ email: ADDRESS }))
    await buttonNamed(w, 'Удалить почту').trigger('click')
    await flushPromises()
    expect(document.body.textContent).toContain('Почта anna@example.test будет удалена.')
    expect(document.body.textContent).not.toContain('и пароль')
  })

  it('removes it on confirm and reloads the account', async () => {
    const w = mountBlock(accountUser({ email: ADDRESS, has_password: true }))
    vi.mocked(api.request).mockResolvedValueOnce(accountUser())
    await buttonNamed(w, 'Удалить почту').trigger('click')
    await flushPromises()
    pressDialog('Удалить почту')
    await flushPromises()

    expect(api.request).toHaveBeenCalledWith('DELETE', EMAIL)
    expect(api.get).not.toHaveBeenCalled()
    expect(w.text()).toContain('Почта не добавлена')
    expect(statusLine(w).text()).toBe('Почта удалена.')
    // The block is usable again, not left waiting for the answer it already got.
    expect(buttonNamed(w, 'Добавить почту').attributes('disabled')).toBeUndefined()
  })

  it('cancel in the dialog sends nothing', async () => {
    const w = mountBlock(accountUser({ email: ADDRESS }))
    await buttonNamed(w, 'Удалить почту').trigger('click')
    await flushPromises()
    pressDialog('Отмена')
    await flushPromises()
    expect(api.request).not.toHaveBeenCalled()
  })

  it('has no button when the address is the only way in, and says why', () => {
    const w = mountBlock(accountUser({ email: ADDRESS, has_password: true, telegram_id: null }))
    expect(buttons(w).map((b) => b.text())).toEqual(['Изменить почту'])
    expect(w.text()).toContain(
      'Почта — ваш единственный способ входа, поэтому удалить её нельзя. Сначала привяжите Telegram.',
    )
  })

  it('a company student is told why the address stays and how to leave (BE-316)', async () => {
    const w = mountBlock(accountUser({ email: ADDRESS }))
    vi.mocked(api.request).mockRejectedValueOnce(refusal(409, 'company_requires_email'))
    await buttonNamed(w, 'Удалить почту').trigger('click')
    await flushPromises()
    pressDialog('Удалить почту')
    await flushPromises()

    expect(alertLine(w).text()).toBe(
      'Эту почту нельзя удалить: пока вы участник, она обязательна. Можно заменить её на другую. Чтобы удалить, откройте в разделе «Школы» ту, где вы состоите, и нажмите вверху «Покинуть школу».',
    )
    // Nothing about the account changed: no reload, the address and both
    // buttons stay, so changing it is one tap away.
    expect(api.get).not.toHaveBeenCalled()
    expect(w.get('[data-testid="security-email-value"]').text()).toBe(ADDRESS)
    expect(buttonNamed(w, 'Изменить почту').attributes('disabled')).toBeUndefined()
    expect(buttonNamed(w, 'Удалить почту').attributes('disabled')).toBeUndefined()
  })

  it('a race the screen could not see (Telegram went) is refused, said, and the account reloaded', async () => {
    const w = mountBlock(accountUser({ email: ADDRESS, has_password: true }))
    vi.mocked(api.request).mockRejectedValueOnce(refusal(409, 'last_sign_in_method'))
    vi.mocked(api.get).mockResolvedValueOnce(
      accountUser({ email: ADDRESS, has_password: true, telegram_id: null }),
    )
    await buttonNamed(w, 'Удалить почту').trigger('click')
    await flushPromises()
    pressDialog('Удалить почту')
    await flushPromises()

    expect(alertLine(w).text()).toBe('Это единственный способ входа, его нельзя удалить.')
    expect(api.get).toHaveBeenCalledWith(ME)
    expect(buttons(w).map((b) => b.text())).toEqual(['Изменить почту'])
    expect(buttonNamed(w, 'Изменить почту').attributes('disabled')).toBeUndefined()
  })
})
