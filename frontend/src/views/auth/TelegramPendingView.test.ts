// =============================================================================
// VELO Frontend -- TelegramPendingView (FE-283): the choice after an unknown
// Telegram
// =============================================================================
//
// "I am new", or "I have an account by email": the address, then the code from
// the letter. The real auth store, the real link form and the real code field;
// only the network, the platform's identity and the page change are stand-ins.
// Every refusal of the routes (backend pending_router.py) is a phrase, and
// telegram_set / telegram_taken leave the held Telegram good for "I am new".
// =============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import TelegramPendingView from '@/views/auth/TelegramPendingView.vue'
import { api, ApiResponseError } from '@/api/client'
import type { HeldTelegram } from '@/api/telegramPending'
import { loginDestination } from '@/composables/useAuth'
import { useAuthStore } from '@/stores/auth'

vi.mock('@/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/client')>()
  return { ...actual, api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() } }
})

const platformClose = vi.fn()
let platformName: 'telegram' | 'standalone' = 'standalone'
vi.mock('@/platform', async () => {
  const { sessionTokenStore } = await import('@/platform/session-token')
  const carriers = {
    telegram: sessionTokenStore(() => sessionStorage),
    standalone: sessionTokenStore(() => localStorage),
  }
  return {
    get platform() {
      return {
        name: platformName,
        close: platformClose,
        readSessionToken: () => carriers[platformName].read(),
        writeSessionToken: (token: string | null) => carriers[platformName].write(token),
      }
    },
  }
})

const NEW = '/api/v1/auth/telegram/pending/new'
const START = '/api/v1/auth/telegram/pending/link/start'
const COMPLETE = '/api/v1/auth/telegram/pending/link/complete'
const ADDRESS = 'anna@example.test'
const HELD: HeldTelegram = { token: 'tok_pending', firstName: 'Anna', username: 'anna' }

let replace: ReturnType<typeof vi.spyOn>
let wrapper: VueWrapper | null = null

beforeEach(() => {
  setActivePinia(createPinia())
  localStorage.clear()
  sessionStorage.clear()
  loginDestination.value = null
  platformName = 'standalone'
  platformClose.mockReset()
  vi.mocked(api.post).mockReset()
  replace = vi.spyOn(window.location, 'replace').mockImplementation(() => {})
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  vi.restoreAllMocks()
})

function mountView(held: HeldTelegram = HELD): VueWrapper {
  useAuthStore().heldTelegram = held
  wrapper = mount(TelegramPendingView, { props: { held }, attachTo: document.body })
  return wrapper
}

const calls = (path: string) => vi.mocked(api.post).mock.calls.filter((call) => call[0] === path)
const button = (w: VueWrapper, label: string) => {
  const found = w.findAll('button').find((b) => b.text() === label)
  if (!found) throw new Error(`no button "${label}"`)
  return found
}
// The screen's own line, not the empty error row a field keeps under it.
const alertLine = (w: VueWrapper) =>
  w.find('.pending__text[role="alert"], .telegram-link__text[role="alert"]')
const addressField = (w: VueWrapper) => w.find('input[type="email"][name="email"]')
const codeField = (w: VueWrapper) => w.find('input[name="one-time-code"]')

/** The text of the error row a field is described by, or ''. */
function fieldError(w: VueWrapper, field: ReturnType<VueWrapper['find']>): string {
  const id = field.attributes('aria-describedby')
  return id ? w.find(`[id="${id}"]`).text() : ''
}

const SESSION = { session_token: 'tok_session', user: { id: 'u1' }, bot_access_granted: false }

async function toAddress(w: VueWrapper): Promise<void> {
  await button(w, 'У меня есть аккаунт с почтой').trigger('click')
}

async function toCode(w: VueWrapper, attempt = 'att_1'): Promise<void> {
  vi.mocked(api.post).mockResolvedValueOnce({ attempt, expires_at: '2026-11-30T12:10:00Z' })
  await toAddress(w)
  await addressField(w).setValue(` ${ADDRESS} `)
  await w.find('form').trigger('submit')
  await flushPromises()
}

async function sendCode(w: VueWrapper, code = '123456'): Promise<void> {
  await codeField(w).setValue(code)
  await w.find('form').trigger('submit')
  await flushPromises()
}

describe('TelegramPendingView -- the choice', () => {
  it('names the Telegram and offers both ways, and a way out on the login page', () => {
    const w = mountView()

    expect(w.text()).toContain('Telegram: Anna (@anna)')
    expect(w.findAll('button').map((b) => b.text())).toEqual([
      'Я здесь впервые',
      'У меня есть аккаунт с почтой',
      'Отмена',
    ])
    expect(w.find('input').exists()).toBe(false)
  })

  it('a Telegram that sent no name and no handle is named by nothing, the choice stands', () => {
    const w = mountView({ token: 'tok_pending', firstName: null, username: null })

    expect(w.text()).not.toContain('Telegram:')
    expect(button(w, 'Я здесь впервые').exists()).toBe(true)
  })

  it('inside Telegram there is no way out to a login page', () => {
    platformName = 'telegram'
    const w = mountView()

    expect(w.findAll('button').map((b) => b.text())).toEqual([
      'Я здесь впервые',
      'У меня есть аккаунт с почтой',
    ])
  })

  it('cancel outside Telegram forgets the held Telegram: the login screen is next', async () => {
    const w = mountView()

    await button(w, 'Отмена').trigger('click')

    expect(useAuthStore().heldTelegram).toBeNull()
  })
})

describe('TelegramPendingView -- "I am new"', () => {
  it('makes the account from the held Telegram and ends on a fresh page at the destination', async () => {
    loginDestination.value = '/user/diary'
    vi.mocked(api.post).mockResolvedValue(SESSION)
    const w = mountView()

    await button(w, 'Я здесь впервые').trigger('click')
    await flushPromises()

    expect(api.post).toHaveBeenCalledWith(NEW, { pending: 'tok_pending' })
    expect(localStorage.getItem('velo_token')).toBe('tok_session')
    expect(replace).toHaveBeenCalledWith('/user/diary')
    // The page is leaving: the screen holds the choice as it is -- the buttons
    // stay out of reach (one is loading, the others disabled) until it does.
    expect(button(w, 'Я здесь впервые').attributes('disabled')).toBeDefined()
    expect(button(w, 'У меня есть аккаунт с почтой').attributes('disabled')).toBeDefined()
    expect(button(w, 'Отмена').attributes('disabled')).toBeDefined()
  })

  it('cancel is out of reach while the request is out: a person who cancelled is not signed in', async () => {
    vi.mocked(api.post).mockImplementation(() => new Promise(() => {}))
    const w = mountView()

    await button(w, 'Я здесь впервые').trigger('click')
    await button(w, 'Отмена').trigger('click')

    expect(button(w, 'Отмена').attributes('disabled')).toBeDefined()
    expect(useAuthStore().heldTelegram).not.toBeNull()
  })

  it("inside Telegram the session goes to the Mini App's own carrier", async () => {
    platformName = 'telegram'
    vi.mocked(api.post).mockResolvedValue(SESSION)
    const w = mountView()

    await button(w, 'Я здесь впервые').trigger('click')
    await flushPromises()

    expect(sessionStorage.getItem('velo_token')).toBe('tok_session')
    expect(localStorage.getItem('velo_token')).toBeNull()
    expect(replace).toHaveBeenCalledWith('/')
  })

  it('a second tap in the same tick sends nothing more', async () => {
    vi.mocked(api.post).mockImplementation(() => new Promise(() => {}))
    const w = mountView()

    // Two taps before the kit button has re-rendered as disabled.
    const iAmNew = button(w, 'Я здесь впервые').element as HTMLButtonElement
    iAmNew.click()
    iAmNew.click()
    await flushPromises()

    expect(calls(NEW)).toHaveLength(1)
  })

  it.each([
    [
      '410 login_expired',
      new ApiResponseError(410, 'x', 'login_expired'),
      'Вход устарел. Начните заново.',
    ],
    [
      '403 account_deactivated',
      new ApiResponseError(403, 'x', 'account_deactivated'),
      'Аккаунт отключён.',
    ],
  ])(
    '%s ends the choice: the held Telegram is spent, only starting again is left',
    async (_name, error, phrase) => {
      vi.mocked(api.post).mockRejectedValue(error)
      const w = mountView()

      await button(w, 'Я здесь впервые').trigger('click')
      await flushPromises()

      expect(alertLine(w).text()).toBe(phrase)
      expect(w.findAll('button').map((b) => b.text())).toEqual(['Начать заново'])
      expect(document.activeElement).toBe(button(w, 'Начать заново').element)
      expect(replace).not.toHaveBeenCalled()
    },
  )

  it.each([
    [
      '502',
      new ApiResponseError(502, 'x', 'service_unavailable'),
      'Сервис временно недоступен. Попробуйте через минуту.',
    ],
    [
      '429 with the wait',
      Object.assign(new ApiResponseError(429, 'x', 'too_many_requests'), {
        retryAfterSeconds: 300,
      }),
      'Слишком много попыток. Попробуйте через 5 мин.',
    ],
    [
      // The sign-in of the choice sends no letter: the plain phrase, not the limit of codes.
      '429 with no wait named',
      new ApiResponseError(429, 'x', 'too_many_requests'),
      'Слишком много попыток. Попробуйте позже.',
    ],
  ])(
    '%s keeps the choice and says so: the person taps again, and it works',
    async (_name, error, phrase) => {
      vi.mocked(api.post).mockRejectedValueOnce(error).mockResolvedValueOnce(SESSION)
      const w = mountView()

      await button(w, 'Я здесь впервые').trigger('click')
      await flushPromises()
      expect(alertLine(w).text()).toBe(phrase)
      expect(replace).not.toHaveBeenCalled()

      await button(w, 'Я здесь впервые').trigger('click')
      await flushPromises()
      expect(replace).toHaveBeenCalledTimes(1)
    },
  )
})

describe('TelegramPendingView -- "I have an account by email"', () => {
  it("the address goes trimmed, the code goes with the flow's handle, the session is the account's", async () => {
    loginDestination.value = '/user/diary'
    const w = mountView()

    await toCode(w)
    expect(api.post).toHaveBeenCalledWith(START, { pending: 'tok_pending', address: ADDRESS })
    // The letter went to the address, said as "if there is an account".
    expect(w.find('[role="status"]').text()).toBe(
      `Если на ${ADDRESS} есть аккаунт, мы отправили туда код. В письме указано, какой Telegram будет привязан.`,
    )
    expect(document.activeElement).toBe(codeField(w).element)
    // The last field before the button: the keyboard's Enter key says "go" (FE-289).
    expect(codeField(w).attributes('enterkeyhint')).toBe('go')
    expect(w.find('button[type="submit"]').attributes('disabled')).toBeDefined()

    vi.mocked(api.post).mockResolvedValueOnce(SESSION)
    await sendCode(w)

    expect(api.post).toHaveBeenLastCalledWith(COMPLETE, { attempt: 'att_1', code: '123456' })
    expect(localStorage.getItem('velo_token')).toBe('tok_session')
    expect(replace).toHaveBeenCalledWith('/user/diary')
  })

  it('back from the address returns to the choice', async () => {
    const w = mountView()
    await toAddress(w)

    await button(w, 'Назад').trigger('click')
    await flushPromises()

    expect(button(w, 'Я здесь впервые').exists()).toBe(true)
    expect(addressField(w).exists()).toBe(false)
    // Focus does not fall to the page: it is on the choice's first button.
    expect(document.activeElement).toBe(button(w, 'Я здесь впервые').element)
  })

  it('"change the address" from the code step returns to the address, as typed', async () => {
    const w = mountView()
    await toCode(w)

    await button(w, 'Изменить адрес').trigger('click')
    await flushPromises()

    expect((addressField(w).element as HTMLInputElement).value).toBe(ADDRESS)
    expect(codeField(w).exists()).toBe(false)
  })

  it('a malformed address lands under the field', async () => {
    vi.mocked(api.post).mockRejectedValue(new ApiResponseError(422, 'x', 'address_invalid'))
    const w = mountView()
    await toAddress(w)
    await addressField(w).setValue(ADDRESS)

    await w.find('form').trigger('submit')
    await flushPromises()

    expect(fieldError(w, addressField(w))).toBe('Это не похоже на адрес почты.')
  })

  it('a value that is not an address is said at the field and not sent (FE-550)', async () => {
    const w = mountView()
    await toAddress(w)
    await addressField(w).setValue('anna')

    await w.find('form').trigger('submit')
    await flushPromises()

    expect(fieldError(w, addressField(w))).toBe('Это не похоже на адрес почты.')
    expect(api.post).not.toHaveBeenCalled()
  })

  it('says it once the address is left, and a submit puts the focus back there (FE-550)', async () => {
    const w = mountView()
    await toAddress(w)
    await addressField(w).setValue('anna')

    await addressField(w).trigger('blur')
    expect(fieldError(w, addressField(w))).toBe('Это не похоже на адрес почты.')

    ;(button(w, 'Назад').element as HTMLButtonElement).focus()
    await w.find('form').trigger('submit')
    expect(document.activeElement).toBe(addressField(w).element)
  })

  it('too many starts says how long to wait, when the server names it', async () => {
    vi.mocked(api.post).mockRejectedValue(
      Object.assign(new ApiResponseError(429, 'x', 'too_many_requests'), {
        retryAfterSeconds: 1200,
      }),
    )
    const w = mountView()
    await toAddress(w)
    await addressField(w).setValue(ADDRESS)

    await w.find('form').trigger('submit')
    await flushPromises()

    expect(alertLine(w).text()).toBe('Слишком много попыток. Попробуйте через 20 мин.')
    // The person stays at the address: a retry is one tap.
    expect(addressField(w).exists()).toBe(true)
  })

  it('the start refused for the limit, no wait named: the limit of codes, the person stays', async () => {
    vi.mocked(api.post).mockRejectedValue(new ApiResponseError(429, 'x', 'too_many_requests'))
    const w = mountView()
    await toAddress(w)
    await addressField(w).setValue(ADDRESS)

    await w.find('form').trigger('submit')
    await flushPromises()

    expect(alertLine(w).text()).toBe(
      'Слишком много запросов кода. Попробуйте позже: ограничение действует до часа.',
    )
    expect(addressField(w).exists()).toBe(true)
  })

  it('a code refused with 429 is the plain "too many attempts", not the limit of codes', async () => {
    const w = mountView()
    await toCode(w)
    vi.mocked(api.post).mockRejectedValueOnce(new ApiResponseError(429, 'x', 'too_many_requests'))

    await sendCode(w)

    expect(alertLine(w).text()).toBe('Слишком много попыток. Попробуйте позже.')
  })

  it('a wrong code says how many tries are left, under the field; the right one then goes in', async () => {
    const w = mountView()
    await toCode(w)
    vi.mocked(api.post)
      .mockRejectedValueOnce(
        Object.assign(new ApiResponseError(422, 'x', 'code_wrong'), {
          extra: { attempts_left: 2 },
        }),
      )
      .mockResolvedValueOnce(SESSION)

    await sendCode(w, '111111')
    expect(fieldError(w, codeField(w))).toBe('Неверный код. Осталось попыток: 2.')
    expect(replace).not.toHaveBeenCalled()

    await sendCode(w, '123456')
    expect(replace).toHaveBeenCalledTimes(1)
  })

  it('no tries left keeps the person at the code, where "send the code again" starts a new flow', async () => {
    const w = mountView()
    await toCode(w)
    vi.mocked(api.post).mockRejectedValueOnce(new ApiResponseError(410, 'x', 'code_exhausted'))

    await sendCode(w)
    expect(alertLine(w).text()).toBe('Попытки закончились. Отправьте код ещё раз.')

    vi.mocked(api.post).mockResolvedValueOnce({
      attempt: 'att_2',
      expires_at: '2026-11-30T12:20:00Z',
    })
    await button(w, 'Отправить код ещё раз').trigger('click')
    await flushPromises()
    vi.mocked(api.post).mockResolvedValueOnce(SESSION)
    await sendCode(w)

    expect(calls(START)).toHaveLength(2)
    expect(api.post).toHaveBeenLastCalledWith(COMPLETE, { attempt: 'att_2', code: '123456' })
  })

  it('the held Telegram gone at the start of the link (410 login_expired) ends the choice: no form, only starting again', async () => {
    vi.mocked(api.post).mockRejectedValue(new ApiResponseError(410, 'x', 'login_expired'))
    const w = mountView()
    await toAddress(w)
    await addressField(w).setValue(ADDRESS)

    await w.find('form').trigger('submit')
    await flushPromises()

    expect(alertLine(w).text()).toBe('Вход устарел. Начните заново.')
    expect(w.findAll('button').map((b) => b.text())).toEqual(['Начать заново'])
    expect(w.find('input').exists()).toBe(false)
    expect(document.activeElement).toBe(button(w, 'Начать заново').element)
  })

  // The backend answers 410 login_expired on the CODE also for a flow that is
  // over while the held Telegram lives (comms refused the code, the address
  // left its account): the choice is not over, "I am new" is still there.
  it('a code whose flow is over (410 login_expired on the code): back at the choice, "I am new" still takes the held Telegram', async () => {
    const w = mountView()
    await toCode(w)
    vi.mocked(api.post)
      .mockRejectedValueOnce(new ApiResponseError(410, 'x', 'login_expired'))
      .mockResolvedValueOnce(SESSION)

    await sendCode(w)

    expect(alertLine(w).text()).toBe(
      'Подтверждение не прошло. Попробуйте почту ещё раз или нажмите «Я здесь впервые».',
    )
    expect(codeField(w).exists()).toBe(false)
    expect(document.activeElement).toBe(button(w, 'Я здесь впервые').element)
    expect(replace).not.toHaveBeenCalled()

    await button(w, 'Я здесь впервые').trigger('click')
    await flushPromises()

    expect(api.post).toHaveBeenLastCalledWith(NEW, { pending: 'tok_pending' })
    expect(replace).toHaveBeenCalledTimes(1)
  })

  it('...and when the held Telegram is gone too, "I am new" ends the choice by itself', async () => {
    const w = mountView()
    await toCode(w)
    vi.mocked(api.post)
      .mockRejectedValueOnce(new ApiResponseError(410, 'x', 'login_expired'))
      .mockRejectedValueOnce(new ApiResponseError(410, 'x', 'login_expired'))

    await sendCode(w)
    await button(w, 'Я здесь впервые').trigger('click')
    await flushPromises()

    expect(alertLine(w).text()).toBe('Вход устарел. Начните заново.')
    expect(w.findAll('button').map((b) => b.text())).toEqual(['Начать заново'])
  })

  it.each([
    [
      '409 telegram_set',
      'telegram_set',
      'У аккаунта с этой почтой уже привязан другой Telegram, поэтому этот добавить нельзя. Если вы здесь впервые, нажмите «Я здесь впервые».',
    ],
    [
      '409 telegram_taken',
      'telegram_taken',
      'У этого Telegram уже есть аккаунт. Нажмите «Я здесь впервые», чтобы войти в него.',
    ],
  ])(
    '%s: back at the choice with the phrase, and "I am new" takes the same held Telegram',
    async (_name, code, phrase) => {
      const w = mountView()
      await toCode(w)
      vi.mocked(api.post)
        .mockRejectedValueOnce(new ApiResponseError(409, 'x', code))
        .mockResolvedValueOnce(SESSION)

      await sendCode(w)
      expect(alertLine(w).text()).toBe(phrase)
      expect(codeField(w).exists()).toBe(false)
      expect(document.activeElement).toBe(button(w, 'Я здесь впервые').element)
      expect(replace).not.toHaveBeenCalled()

      await button(w, 'Я здесь впервые').trigger('click')
      await flushPromises()

      expect(api.post).toHaveBeenLastCalledWith(NEW, { pending: 'tok_pending' })
      expect(replace).toHaveBeenCalledTimes(1)
    },
  )

  it('the account of the address switched off meanwhile (403): back at the choice, said so', async () => {
    const w = mountView()
    await toCode(w)
    vi.mocked(api.post).mockRejectedValueOnce(new ApiResponseError(403, 'x', 'account_deactivated'))

    await sendCode(w)

    expect(alertLine(w).text()).toBe('Аккаунт отключён.')
    expect(button(w, 'Я здесь впервые').exists()).toBe(true)
  })

  it('a second submit of the address while the start is out sends nothing more', async () => {
    vi.mocked(api.post).mockImplementation(() => new Promise(() => {}))
    const w = mountView()
    await toAddress(w)
    await addressField(w).setValue(ADDRESS)

    const form = w.find('form').element
    form.dispatchEvent(new Event('submit', { cancelable: true }))
    form.dispatchEvent(new Event('submit', { cancelable: true }))
    await flushPromises()

    expect(calls(START)).toHaveLength(1)
  })

  it('a second submit of the code while it is out sends nothing more', async () => {
    const w = mountView()
    await toCode(w)
    vi.mocked(api.post).mockImplementation(() => new Promise(() => {}))
    await codeField(w).setValue('123456')

    const form = w.find('form').element
    form.dispatchEvent(new Event('submit', { cancelable: true }))
    form.dispatchEvent(new Event('submit', { cancelable: true }))
    await flushPromises()

    expect(calls(COMPLETE)).toHaveLength(1)
  })
})

describe('TelegramPendingView -- starting again after the end', () => {
  async function reachEnd(w: VueWrapper): Promise<void> {
    vi.mocked(api.post).mockRejectedValue(new ApiResponseError(410, 'x', 'login_expired'))
    await button(w, 'Я здесь впервые').trigger('click')
    await flushPromises()
  }

  it('outside Telegram it forgets the held Telegram: the login screen is next', async () => {
    const w = mountView()
    await reachEnd(w)

    await button(w, 'Начать заново').trigger('click')

    expect(useAuthStore().heldTelegram).toBeNull()
    expect(platformClose).not.toHaveBeenCalled()
  })

  it('inside Telegram it closes the Mini App: the next open signs in with fresh initData', async () => {
    platformName = 'telegram'
    const w = mountView()
    await reachEnd(w)

    await button(w, 'Начать заново').trigger('click')

    expect(platformClose).toHaveBeenCalledTimes(1)
  })
})
