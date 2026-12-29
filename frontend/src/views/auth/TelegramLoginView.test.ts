// =============================================================================
// VELO Frontend -- TelegramLoginView (Standalone phase 3)
// =============================================================================
//
// The login screen outside Telegram: one button, and the reason the last
// attempt did not get in -- always a phrase, never an error code.
// FE-282: with the instance option login_email on (the unit suite has no
// options block: every option on), a second way in -- the email sign-in.
// =============================================================================

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { flushPromises, mount as mountComponent } from '@vue/test-utils'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { PiniaColada } from '@pinia/colada'
import TelegramLoginView from '@/views/auth/TelegramLoginView.vue'
import { loginDestination, loginNotice, type LoginNotice } from '@/composables/useAuth'
import { api, ApiResponseError } from '@/api/client'
import { LOGIN_MARK_KEY } from '@/platform/browser-login'
import { applyInstanceConfig } from '@/platform/instance'
import { coladaOptions } from '@/composables/queries/setup'

// The real auth store; only the network and the page change are stand-ins.
vi.mock('@/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/client')>()
  return { ...actual, api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() } }
})

// One document in force, for the sign-up's documents step (FE-195).
vi.mock('@/platform/legal', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/platform/legal')>()),
  getLegalDocuments: async () => [
    {
      id: 'terms',
      set: 'user',
      version: '1.0',
      effective_from: '2026-12-01',
      title: { ru: 'Terms', uk: 'Terms', en: 'Terms' },
    },
  ],
}))

let pinia: Pinia

function mount(component: typeof TelegramLoginView, options: { attachTo?: HTMLElement } = {}) {
  return mountComponent(component, {
    ...options,
    global: { plugins: [pinia, [PiniaColada, coladaOptions]] },
  })
}

const START = '/api/v1/auth/telegram/browser/start'

/** The email forms load lazily: wait for their chunk and the render. */
async function formsLoaded(): Promise<void> {
  await vi.dynamicImportSettled()
  await flushPromises()
}
const EMAIL_LOGIN = '/api/v1/auth/email/login'

const ALL_NOTICES: LoginNotice[] = [
  'cancelled',
  'foreign',
  'expired',
  'telegram_failed',
  'deactivated',
  'rate_limited',
  'unavailable',
  'network',
]

function button(w: ReturnType<typeof mount>) {
  return w.find('button.login__button')
}

beforeEach(() => {
  pinia = createPinia()
  setActivePinia(pinia)
  loginNotice.value = null
  loginDestination.value = null
  localStorage.clear()
  vi.mocked(api.post).mockReset()
  vi.spyOn(window.location, 'assign').mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
  applyInstanceConfig(null)
})

describe('TelegramLoginView', () => {
  it('offers «Войти через Telegram» and no other way in while login_email is off', () => {
    applyInstanceConfig({ options: { telegram: 'true', login_email: 'false' } })
    const w = mount(TelegramLoginView)
    expect(w.findAll('button').map((b) => b.text())).toEqual(['Войти через Telegram'])
    expect(w.find('input').exists()).toBe(false) // no e-mail, no password
    expect(w.find('[role="alert"]').exists()).toBe(false)
  })

  it('login_email on: Telegram first, the email way one tap away, the sign-up from it', async () => {
    applyInstanceConfig({ options: { telegram: 'true', login_email: 'true' } })
    const w = mount(TelegramLoginView)
    const switches = () => w.findAll('button.login__switch')
    const go = async (label: string) => {
      await switches()
        .find((b) => b.text() === label)
        ?.trigger('click')
      await formsLoaded()
    }
    expect(w.findAll('button').map((b) => b.text())).toEqual([
      'Войти через Telegram',
      'Войти по почте',
    ])
    expect(w.find('input').exists()).toBe(false)

    await go('Войти по почте')
    expect(w.find('[data-testid="email-login"]').exists()).toBe(true)
    expect(w.find('button.login__button').exists()).toBe(false)
    expect(switches().map((b) => b.text())).toEqual([
      'Забыли пароль?',
      'Регистрация',
      'Войти через Telegram',
    ])

    await go('Регистрация')
    expect(w.find('[data-testid="email-register"]').exists()).toBe(true)
    expect(switches().map((b) => b.text())).toEqual(['Войти по почте', 'Войти через Telegram'])

    await go('Войти через Telegram')
    expect(button(w).text()).toBe('Войти через Telegram')
    expect(w.find('input').exists()).toBe(false)
  })

  // FE-289: a way's form is dropped when the person goes to another way, and a
  // new start costs one of the four codes an hour the backend lets an address
  // have. The sign-up and the reset keep a started flow across a look at the
  // email sign-in (the likeliest next tap: "I have an account"); the sign-in
  // keeps nothing, its password included.
  describe('a started flow survives a look at the email sign-in (FE-289)', () => {
    const REGISTER_START = '/api/v1/auth/email/register/start'
    const RESET_START = '/api/v1/auth/email/reset/start'

    async function openWay(path: string[]): Promise<ReturnType<typeof mount>> {
      applyInstanceConfig({ options: { telegram: 'true', login_email: 'true' } })
      const w = mount(TelegramLoginView, { attachTo: document.body })
      for (const label of path) await go(w, label)
      return w
    }

    async function go(w: ReturnType<typeof mount>, label: string): Promise<void> {
      const target = w.findAll('button.login__switch').find((b) => b.text() === label)
      if (!target) throw new Error(`no switch "${label}"`)
      await target.trigger('click')
      await formsLoaded()
    }

    /** The sign-up's details are sent, its documents accepted: the letter goes. */
    async function passDocuments(w: ReturnType<typeof mount>): Promise<void> {
      await w.find('form').trigger('submit')
      await flushPromises()
      await w.get('[role="checkbox"]').trigger('click')
      await w.get('.legal-step__action').trigger('click')
      await flushPromises()
    }

    it('the sign-up documents take the whole screen: no logo, no other ways in, until back (FE-195)', async () => {
      const w = await openWay(['Войти по почте', 'Регистрация'])
      await w.find('input[autocomplete="given-name"]').setValue('Anna')
      await w.find('input[type="email"]').setValue('anna@example.test')
      await w.find('input[type="password"]').setValue('long enough secret')
      await w.find('form').trigger('submit')
      await flushPromises()

      expect(w.find('[data-testid="legal-step"]').exists()).toBe(true)
      expect(w.find('.login__logo').exists()).toBe(false)
      expect(w.find('.login__switches').exists()).toBe(false)

      await w.get('.legal-step__bar button').trigger('click')
      await flushPromises()
      expect(w.find('.login__logo').exists()).toBe(true)
      expect(w.find('.login__switches').exists()).toBe(true)
      w.unmount()
    })

    const startsOf = (path: string) =>
      vi.mocked(api.post).mock.calls.filter((call) => call[0] === path)

    it('«Войти по почте» from the sign-up code step, and back: the code step, the letter not sent again', async () => {
      vi.mocked(api.post).mockResolvedValue({ attempt: 'att_1', expires_at: 'x' })
      const w = await openWay(['Войти по почте', 'Регистрация'])
      await w.find('input[autocomplete="given-name"]').setValue('Anna')
      await w.find('input[type="email"]').setValue('anna@example.test')
      await w.find('input[type="password"]').setValue('long enough secret')
      await passDocuments(w)
      await w.find('input[name="one-time-code"]').setValue('1234')

      await go(w, 'Войти по почте')
      expect(w.find('[data-testid="email-login"]').exists()).toBe(true)
      expect(w.find('[data-testid="email-register-code"]').exists()).toBe(false)
      await go(w, 'Регистрация')

      expect(w.find('[data-testid="email-register-code"]').exists()).toBe(true)
      expect(w.find('[role="status"]').text()).toBe(
        'Проверьте почту: письмо ушло на anna@example.test.',
      )
      expect((w.find('input[name="one-time-code"]').element as HTMLInputElement).value).toBe('1234')
      // The focus is where the person left off.
      expect(document.activeElement).toBe(w.find('input[name="one-time-code"]').element)
      expect(startsOf(REGISTER_START)).toHaveLength(1)
      w.unmount()
    })

    it('a sign-up on its details step is kept too, the name focused on the way back', async () => {
      const w = await openWay(['Войти по почте', 'Регистрация'])
      await w.find('input[autocomplete="given-name"]').setValue('Anna')
      await w.find('input[type="email"]').setValue('anna@example.test')

      await go(w, 'Войти по почте')
      await go(w, 'Регистрация')

      const name = w.find('input[autocomplete="given-name"]')
      expect((name.element as HTMLInputElement).value).toBe('Anna')
      expect((w.find('input[type="email"]').element as HTMLInputElement).value).toBe(
        'anna@example.test',
      )
      expect(document.activeElement).toBe(name.element)
      w.unmount()
    })

    // Only the sign-up is kept: a reset is always a new one.
    it('a reset is not kept: its code step is gone on the way back, a new reset starts at the address', async () => {
      vi.mocked(api.post).mockResolvedValue({ attempt: 'att_r', expires_at: 'x' })
      const w = await openWay(['Войти по почте', 'Забыли пароль?'])
      await w.find('input[type="email"]').setValue('anna@example.test')
      await w.find('form').trigger('submit')
      await flushPromises()
      expect(w.find('[data-testid="email-reset-code"]').exists()).toBe(true)

      await go(w, 'Войти по почте')
      await go(w, 'Забыли пароль?')

      expect(w.find('[data-testid="email-reset-code"]').exists()).toBe(false)
      expect(w.find('[data-testid="email-reset"]').exists()).toBe(true)
      expect((w.find('input[type="email"]').element as HTMLInputElement).value).toBe('')
      expect(startsOf(RESET_START)).toHaveLength(1)
      w.unmount()
    })

    // The path the review found: a reset that ended must not come back as
    // "password changed" when the person asks to reset the password again.
    it('reset done, the sign-in did not take the new password, «Забыли пароль?» again: the address step, no password', async () => {
      vi.mocked(api.post).mockResolvedValue({ attempt: 'att_r', expires_at: 'x' })
      const w = await openWay(['Войти по почте', 'Забыли пароль?'])
      await w.find('input[type="email"]').setValue('anna@example.test')
      await w.find('form').trigger('submit')
      await flushPromises()
      await w.find('input[name="one-time-code"]').setValue('123456')
      await w.find('input[type="password"]').setValue('long enough secret')
      await w.find('form').trigger('submit')
      await flushPromises()
      expect(w.find('[data-testid="email-reset-done"]').exists()).toBe(true)

      await w.find('[data-testid="email-reset-done"] button').trigger('click')
      await formsLoaded()
      expect(w.find('[data-testid="email-login"]').exists()).toBe(true)
      await go(w, 'Забыли пароль?')

      const open = ['email-reset', 'email-reset-code', 'email-reset-done'].filter((id) =>
        w.find(`[data-testid="${id}"]`).exists(),
      )
      expect(open).toEqual(['email-reset'])
      expect(w.find('input[type="password"]').exists()).toBe(false)
      expect(w.find('input[type="email"]').exists()).toBe(true)
      w.unmount()
    })

    it('the sign-in keeps nothing: its password is gone when the person comes back', async () => {
      const w = await openWay(['Войти по почте'])
      await w.find('input[type="password"]').setValue('typed once')

      await go(w, 'Регистрация')
      await go(w, 'Войти по почте')

      expect((w.find('input[type="password"]').element as HTMLInputElement).value).toBe('')
      w.unmount()
    })

    it('going to Telegram ends the flow: the way back is the details, empty', async () => {
      vi.mocked(api.post).mockResolvedValue({ attempt: 'att_1', expires_at: 'x' })
      const w = await openWay(['Войти по почте', 'Регистрация'])
      await w.find('input[autocomplete="given-name"]').setValue('Anna')
      await w.find('input[type="email"]').setValue('anna@example.test')
      await w.find('input[type="password"]').setValue('long enough secret')
      await passDocuments(w)

      await go(w, 'Войти через Telegram')
      await go(w, 'Войти по почте')
      await go(w, 'Регистрация')

      expect(w.find('[data-testid="email-register"]').exists()).toBe(true)
      expect((w.find('input[type="email"]').element as HTMLInputElement).value).toBe('')
      expect((w.find('input[type="password"]').element as HTMLInputElement).value).toBe('')
      w.unmount()
    })
  })

  it.each(ALL_NOTICES)('notice "%s" is a human phrase, not the code', (notice) => {
    loginNotice.value = notice
    const w = mount(TelegramLoginView)
    const alert = w.find('[role="alert"]')
    expect(alert.exists()).toBe(true)
    expect(alert.text().length).toBeGreaterThan(5)
    expect(alert.text()).not.toContain(notice)
    expect(alert.text()).not.toMatch(/[a-z]+_[a-z]+/) // no snake_case code leaks
  })

  it('each notice has its own phrase', () => {
    const phrases = new Set(
      ALL_NOTICES.map((notice) => {
        loginNotice.value = notice
        return mount(TelegramLoginView).find('[role="alert"]').text()
      }),
    )
    expect(phrases.size).toBe(ALL_NOTICES.length)
  })

  it('pressing the button clears the old notice and starts; the button holds while leaving', async () => {
    loginNotice.value = 'expired'
    vi.mocked(api.post).mockImplementation(() => new Promise(() => {})) // navigating away
    const w = mount(TelegramLoginView)

    await button(w).trigger('click')
    await flushPromises()

    expect(vi.mocked(api.post).mock.calls.filter((call) => call[0] === START)).toHaveLength(1)
    expect(loginNotice.value).toBeNull()
    expect(button(w).attributes('disabled')).toBeDefined()
    expect(button(w).text()).toBe('Открываем Telegram…')
  })

  it('Back from Telegram restores the page from the browser cache: the button is pressable again', async () => {
    vi.mocked(api.post).mockImplementation(() => new Promise(() => {})) // navigating away
    const w = mount(TelegramLoginView)
    await button(w).trigger('click')
    await flushPromises()
    expect(button(w).attributes('disabled')).toBeDefined()

    // An ordinary pageshow is no return: the page is still on its way out.
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: false }))
    await flushPromises()
    expect(button(w).attributes('disabled')).toBeDefined()

    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
    await flushPromises()
    expect(button(w).attributes('disabled')).toBeUndefined()
    expect(button(w).text()).toBe('Войти через Telegram')
    w.unmount()
  })

  it('the sign-in carries the address the person was on', async () => {
    loginDestination.value = '/admin'
    vi.mocked(api.post).mockResolvedValue({ url: 'https://telegram-login.test/auth', state: 'S9' })
    const w = mount(TelegramLoginView)

    await button(w).trigger('click')
    await flushPromises()

    const kept = JSON.parse(localStorage.getItem(LOGIN_MARK_KEY) ?? 'null')
    expect(kept).toMatchObject({ state: 'S9', destination: '/admin' })
  })

  it('a refused start says why and lets the person try again', async () => {
    vi.mocked(api.post).mockRejectedValue(new ApiResponseError(503, 'x', 'service_unavailable'))
    const w = mount(TelegramLoginView)

    await button(w).trigger('click')
    await flushPromises()

    expect(w.find('[role="alert"]').text()).toBe(
      'Сервис временно недоступен. Попробуйте через минуту.',
    )
    expect(button(w).attributes('disabled')).toBeUndefined()
    expect(button(w).text()).toBe('Войти через Telegram')
  })

  describe('the email sign-in (FE-282)', () => {
    async function emailForm(): Promise<ReturnType<typeof mount>> {
      const w = mount(TelegramLoginView, { attachTo: document.body })
      await w.find('button.login__switch').trigger('click') // i18n:auth.email.choose
      await formsLoaded()
      return w
    }

    async function fill(w: ReturnType<typeof mount>, address: string, password: string) {
      await w.find('input[type="email"]').setValue(address)
      await w.find('input[type="password"]').setValue(password)
    }

    function submit(w: ReturnType<typeof mount>) {
      return w.find('form').trigger('submit')
    }

    let replace: ReturnType<typeof vi.spyOn>
    beforeEach(() => {
      replace = vi.spyOn(window.location, 'replace').mockImplementation(() => {})
    })

    it('the fields tell the browser what they hold, and the address field takes the focus', async () => {
      const w = await emailForm()
      const address = w.find('input[type="email"]')
      const password = w.find('input[type="password"]')
      expect(address.attributes('autocomplete')).toBe('username')
      expect(address.attributes('inputmode')).toBe('email')
      // The longest address the backend takes (email_login.py, ADDRESS_MAX_CHARS).
      expect(address.attributes('maxlength')).toBe('254')
      expect(password.attributes('autocomplete')).toBe('current-password')
      // The longest password a request body carries (auth/schemas.py).
      expect(password.attributes('maxlength')).toBe('1024')
      // A form that would post by itself posts, never puts the password into a query.
      expect(w.find('form').attributes('method')).toBe('post')
      expect(document.activeElement).toBe(address.element)
      w.unmount()
    })

    it('a value that is not an address is said at the field and not sent (FE-550)', async () => {
      const w = await emailForm()
      await fill(w, 'anna@example', 'long enough secret')

      await submit(w)
      await flushPromises()

      expect(w.text()).toContain('Это не похоже на адрес почты.')
      expect(api.post).not.toHaveBeenCalled()
      w.unmount()
    })

    it('says it once the address is left, and a submit puts the focus back there (FE-550)', async () => {
      const w = await emailForm()
      const address = w.find('input[type="email"]')
      await fill(w, 'anna', 'long enough secret')

      await address.trigger('blur')
      expect(w.text()).toContain('Это не похоже на адрес почты.')

      ;(w.find('input[type="password"]').element as HTMLInputElement).focus()
      await submit(w)
      expect(document.activeElement).toBe(address.element)
      w.unmount()
    })

    it('the button waits for both fields', async () => {
      const w = await emailForm()
      const signIn = () => w.find('button[type="submit"]')
      expect(signIn().attributes('disabled')).toBeDefined()
      await fill(w, 'anna@example.test', '')
      expect(signIn().attributes('disabled')).toBeDefined()
      await fill(w, 'anna@example.test', 'long enough secret')
      expect(signIn().attributes('disabled')).toBeUndefined()
      w.unmount()
    })

    it('signs in with the trimmed address and lands where the person was', async () => {
      loginDestination.value = '/user/practice/42'
      vi.mocked(api.post).mockResolvedValue({ session_token: 'tok_mail', user: {} })
      const w = await emailForm()
      await fill(w, '  anna@example.test ', 'long enough secret')

      await submit(w)
      await flushPromises()

      expect(api.post).toHaveBeenCalledWith(EMAIL_LOGIN, {
        address: 'anna@example.test',
        password: 'long enough secret',
      })
      expect(replace).toHaveBeenCalledWith('/user/practice/42')
      // The page is leaving: the button holds, nothing is said.
      expect(w.find('button[type="submit"]').attributes('disabled')).toBeDefined()
      expect(w.find('.email-login__notice').exists()).toBe(false)
      w.unmount()
    })

    it('a submit with an empty field sends nothing', async () => {
      const w = await emailForm()
      await fill(w, 'anna@example.test', '')

      await submit(w)
      await flushPromises()

      expect(api.post).not.toHaveBeenCalled()
      w.unmount()
    })

    it('a second submit while the first is out sends nothing more', async () => {
      vi.mocked(api.post).mockImplementation(() => new Promise(() => {}))
      const w = await emailForm()
      await fill(w, 'anna@example.test', 'long enough secret')

      await submit(w)
      await submit(w)
      await flushPromises()

      expect(vi.mocked(api.post).mock.calls.filter((call) => call[0] === EMAIL_LOGIN)).toHaveLength(
        1,
      )
      w.unmount()
    })

    it('a wrong address or password reads the same, and the person can try again', async () => {
      vi.mocked(api.post).mockRejectedValue(new ApiResponseError(401, 'x', 'unauthorized'))
      const w = await emailForm()
      await fill(w, 'anna@example.test', 'not the password')

      await submit(w)
      await flushPromises()

      expect(w.find('.email-login__notice').text()).toBe('Неверная почта или пароль.')
      expect(w.find('button[type="submit"]').attributes('disabled')).toBeUndefined()
      expect(replace).not.toHaveBeenCalled()
      w.unmount()
    })

    it('a malformed address is said under the address field', async () => {
      vi.mocked(api.post).mockRejectedValue(new ApiResponseError(422, 'x', 'address_invalid'))
      const w = await emailForm()
      await fill(w, 'anna', 'long enough secret')

      await submit(w)
      await flushPromises()

      const address = w.find('input[type="email"]')
      expect(address.attributes('aria-invalid')).toBe('true')
      const describedBy = address.attributes('aria-describedby') ?? ''
      expect(w.find(`[id="${describedBy}"]`).text()).toBe('Это не похоже на адрес почты.')
      expect(w.find('.email-login__notice').exists()).toBe(false)
      w.unmount()
    })

    it.each([
      [new ApiResponseError(403, 'x', 'account_deactivated'), 'Аккаунт отключён.'],
      [
        new ApiResponseError(429, 'x', 'too_many_requests'),
        'Слишком много попыток. Попробуйте позже.',
      ],
      [
        Object.assign(new ApiResponseError(429, 'x', 'too_many_requests'), {
          retryAfterSeconds: 90,
        }),
        'Слишком много попыток. Попробуйте через 2 мин.',
      ],
      // login_email off on the server: no promise of "a minute".
      [new ApiResponseError(404, 'x', 'unknown'), 'Вход по почте сейчас выключен.'],
      [
        new ApiResponseError(502, 'x', 'service_unavailable'),
        'Сервис временно недоступен. Попробуйте через минуту.',
      ],
    ])('refusal %s is a phrase', async (error, phrase) => {
      vi.mocked(api.post).mockRejectedValue(error)
      const w = await emailForm()
      await fill(w, 'anna@example.test', 'long enough secret')

      await submit(w)
      await flushPromises()

      expect(w.find('.email-login__notice').text()).toBe(phrase)
      w.unmount()
    })
  })

  describe('the password reset (FE-282)', () => {
    it('from the email sign-in, and back to it with the address filled in', async () => {
      const w = mount(TelegramLoginView, { attachTo: document.body })
      const go = async (label: string) => {
        await w
          .findAll('button.login__switch')
          .find((b) => b.text() === label)
          ?.trigger('click')
        await formsLoaded()
      }
      await go('Войти по почте')
      await go('Забыли пароль?')
      expect(w.find('[data-testid="email-reset"]').exists()).toBe(true)

      vi.mocked(api.post)
        .mockResolvedValueOnce({ attempt: 'att_1', expires_at: '2026-11-30T12:10:00Z' })
        .mockResolvedValueOnce(undefined)
      await w.find('input[type="email"]').setValue('anna@example.test')
      await w.find('form').trigger('submit')
      await flushPromises()
      await w.find('input[name="one-time-code"]').setValue('123456')
      await w.find('input[type="password"]').setValue('a new long secret')
      await w.find('form').trigger('submit')
      await flushPromises()

      await w.get('[data-testid="email-reset-done"] button').trigger('click')
      await formsLoaded()

      expect(w.find('[data-testid="email-login"]').exists()).toBe(true)
      expect((w.find('input[type="email"]').element as HTMLInputElement).value).toBe(
        'anna@example.test',
      )
      // The address is known: the password is what is left to type.
      expect(document.activeElement).toBe(w.find('input[type="password"]').element)
      w.unmount()
    })
  })
})
