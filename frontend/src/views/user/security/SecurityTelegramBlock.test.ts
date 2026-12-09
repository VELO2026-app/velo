// =============================================================================
// VELO Frontend -- SecurityTelegramBlock (FE-281): link and unlink Telegram
// =============================================================================
//
// Linking is the browser's: the button starts Telegram's sign-in for THIS
// account and leaves for Telegram (the real auth store and api/users; the
// client and the page change are stand-ins). The return is finished before
// the app starts (composables/useAuth.ts, tested with initAuth); this block
// shows its outcome once. Unlinking needs an address AND a password -- the
// backend refuses the last way in -- and warns what it costs.
// =============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import SecurityTelegramBlock from './SecurityTelegramBlock.vue'
import { accountUser } from './security.test.fixture'
import { useAuthStore } from '@/stores/auth'
import { telegramLinkResult, type TelegramLinkResult } from '@/composables/useAuth'
import { LOGIN_MARK_KEY } from '@/platform/browser-login'
import { api, ApiNetworkError, ApiResponseError } from '@/api/client'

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

let platformName: 'telegram' | 'standalone' = 'standalone'
vi.mock('@/platform', () => ({
  get platform() {
    return { name: platformName, readSessionToken: () => null, writeSessionToken: () => {} }
  },
}))

vi.mock('vue-router', () => ({
  useRoute: () => ({ fullPath: '/user/profile/security' }),
}))

vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ info: vi.fn(), error: vi.fn(), success: vi.fn() }),
}))

const START = '/api/v1/users/me/telegram/start'
const TELEGRAM = '/api/v1/users/me/telegram'
const ME = '/api/v1/users/me'
const ADDRESS = 'anna@example.test'

let wrapper: VueWrapper | null = null
let assign: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  setActivePinia(createPinia())
  platformName = 'standalone'
  telegramLinkResult.value = null
  localStorage.clear()
  vi.mocked(api.get).mockReset()
  vi.mocked(api.post).mockReset()
  vi.mocked(api.request).mockReset()
  assign = vi.spyOn(window.location, 'assign').mockImplementation(() => {})
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

/** Mount the block for an account with a session token (so a reload asks the server). */
function mountBlock(user = accountUser({ telegram_id: null, email: ADDRESS, has_password: true })) {
  const auth = useAuthStore()
  auth.token = 'token'
  auth.user = user
  wrapper = mount(SecurityTelegramBlock, { attachTo: document.body })
  return wrapper
}

function refusal(status: number, code: string) {
  return new ApiResponseError(status, 'detail', code)
}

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
const alertLine = (w: VueWrapper) => w.get('.security-telegram__text[role="alert"]')
const statusLine = (w: VueWrapper) => w.get('.security-telegram__text[role="status"]')

/** Press a button of the open confirm dialog (it is teleported to the body). */
function pressDialog(text: string): void {
  const found = Array.from(
    document.body.querySelectorAll<HTMLButtonElement>('.v-confirm__actions button'),
  ).find((b) => b.textContent?.trim() === text)
  if (!found) throw new Error(`no dialog button "${text}"`)
  found.click()
}

describe('SecurityTelegramBlock -- not linked', () => {
  it('in a browser: says Telegram is not linked and offers to link it', () => {
    const w = mountBlock()
    expect(w.text()).toContain('Telegram не привязан')
    expect(buttons(w).map((b) => b.text())).toEqual(['Привязать Telegram'])
  })

  it('starts the link for this account, remembers it as a LINK and leaves for Telegram', async () => {
    const w = mountBlock()
    vi.mocked(api.post).mockResolvedValueOnce({
      url: 'https://telegram-login.test/auth?x=3',
      state: 'S5',
    })
    await buttonNamed(w, 'Привязать Telegram').trigger('click')
    await flushPromises()

    const [path, body] = vi.mocked(api.post).mock.calls[0] as [string, { mark: string }]
    expect(path).toBe(START)
    expect(body.mark).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(JSON.parse(localStorage.getItem(LOGIN_MARK_KEY) ?? 'null')).toEqual({
      state: 'S5',
      mark: body.mark,
      destination: '/user/profile/security',
      kind: 'link',
    })
    expect(assign).toHaveBeenCalledWith('https://telegram-login.test/auth?x=3')
    // The page is leaving: the button holds until then.
    expect(buttons(w).map((b) => b.text())).toEqual(['Открываем Telegram…'])
  })

  it('a second press while the start is out sends nothing more', async () => {
    const w = mountBlock()
    vi.mocked(api.post).mockImplementation(() => new Promise(() => {}))
    await buttonNamed(w, 'Привязать Telegram').trigger('click')
    await flushPromises()
    await w.find('button').trigger('click')
    expect(api.post).toHaveBeenCalledTimes(1)
  })

  it('inside Telegram there is no link button: a Mini App account has its Telegram', () => {
    platformName = 'telegram'
    const w = mountBlock()
    expect(buttons(w)).toHaveLength(0)
  })

  it('inside Telegram, after an unlink, it says where to link Telegram again', () => {
    platformName = 'telegram'
    const w = mountBlock()
    expect(w.text()).toContain(
      'Привязать Telegram можно в браузере: откройте приложение в браузере и войдите по почте и паролю.',
    )
  })

  it('in a browser that line is not shown: the button is', () => {
    const w = mountBlock()
    expect(w.text()).not.toContain('Привязать Telegram можно в браузере')
  })

  it('Back from Telegram restores the page from the cache: the link button is pressable again', async () => {
    const w = mountBlock()
    vi.mocked(api.post).mockResolvedValueOnce({
      url: 'https://telegram-login.test/auth?x=3',
      state: 'S5',
    })
    await buttonNamed(w, 'Привязать Telegram').trigger('click')
    await flushPromises()
    expect(buttons(w).map((b) => b.text())).toEqual(['Открываем Telegram…'])

    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: false }))
    await flushPromises()
    expect(buttons(w).map((b) => b.text())).toEqual(['Открываем Telegram…'])

    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
    await flushPromises()
    expect(buttons(w).map((b) => b.text())).toEqual(['Привязать Telegram'])
  })

  it.each([
    [refusal(429, 'too_many_requests'), 'Слишком много попыток. Попробуйте позже.'],
    [refusal(503, 'service_unavailable'), 'Сервис временно недоступен. Попробуйте через минуту.'],
  ])('a refused start is said, and the button is back', async (error, phrase) => {
    const w = mountBlock()
    vi.mocked(api.post).mockRejectedValueOnce(error)
    await buttonNamed(w, 'Привязать Telegram').trigger('click')
    await flushPromises()

    expect(alertLine(w).text()).toBe(phrase)
    expect(buttons(w).map((b) => b.text())).toEqual(['Привязать Telegram'])
    expect(localStorage.getItem(LOGIN_MARK_KEY)).toBeNull()
    expect(assign).not.toHaveBeenCalled()
  })

  it('no answer at all is said as no connection', async () => {
    const w = mountBlock()
    vi.mocked(api.post).mockRejectedValueOnce(new ApiNetworkError())
    await buttonNamed(w, 'Привязать Telegram').trigger('click')
    await flushPromises()
    expect(alertLine(w).text()).toBe('Нет связи с сервером. Проверьте интернет и попробуйте снова.')
  })

  it('an account that got a Telegram elsewhere is told so and reloaded', async () => {
    const w = mountBlock()
    vi.mocked(api.post).mockRejectedValueOnce(refusal(409, 'telegram_set'))
    vi.mocked(api.get).mockResolvedValueOnce(
      accountUser({ telegram_id: 4242, email: ADDRESS, has_password: true }),
    )
    await buttonNamed(w, 'Привязать Telegram').trigger('click')
    await flushPromises()

    expect(alertLine(w).text()).toBe('К аккаунту уже привязан Telegram.')
    expect(api.get).toHaveBeenCalledWith(ME)
    expect(w.text()).toContain('Telegram привязан к аккаунту.')
  })
})

describe("SecurityTelegramBlock -- how a link ended (the return of Telegram's page)", () => {
  it('linked: a status, and the block shows the account as it now is', () => {
    telegramLinkResult.value = 'linked'
    const w = mountBlock(accountUser({ telegram_id: 4242, email: ADDRESS, has_password: true }))
    expect(statusLine(w).text()).toBe('Telegram привязан.')
    expect(w.text()).toContain('Telegram привязан к аккаунту.')
  })

  it.each<[Exclude<TelegramLinkResult, 'linked'>, string]>([
    ['cancelled', 'Привязка отменена.'],
    ['foreign', 'Привязка начата в другом окне. Начните её заново — здесь.'],
    ['expired', 'Ссылка привязки устарела. Начните заново.'],
    ['telegram_failed', 'Telegram не подтвердил привязку. Попробуйте ещё раз.'],
    ['taken', 'Этот Telegram уже привязан к другому аккаунту. Привязать его к этому нельзя.'],
    ['already_linked', 'К аккаунту уже привязан Telegram.'],
    ['deactivated', 'Аккаунт отключён.'],
    // One limit, one phrase: the same words as a refused start.
    ['rate_limited', 'Слишком много попыток. Попробуйте позже.'],
    ['closed', 'Эта возможность сейчас выключена.'],
    ['unavailable', 'Сервис временно недоступен. Попробуйте через минуту.'],
    ['network', 'Нет связи с сервером. Проверьте интернет и попробуйте снова.'],
  ])('%s is a phrase, and the link can be tried again', (result, phrase) => {
    telegramLinkResult.value = result
    const w = mountBlock()
    expect(alertLine(w).text()).toBe(phrase)
    expect(buttons(w).map((b) => b.text())).toEqual(['Привязать Telegram'])
  })

  it('is shown once: the next open of the screen has nothing to say', () => {
    telegramLinkResult.value = 'taken'
    mountBlock()
    wrapper?.unmount()
    const w = mountBlock()
    expect(w.find('[role="alert"]').exists()).toBe(false)
  })
})

describe('SecurityTelegramBlock -- unlink', () => {
  const linkedFully = () => accountUser({ telegram_id: 4242, email: ADDRESS, has_password: true })

  it('is offered with an address and a password, and warns what it costs', async () => {
    const w = mountBlock(linkedFully())
    expect(w.text()).toContain('Telegram привязан к аккаунту.')
    await buttonNamed(w, 'Отвязать Telegram').trigger('click')
    await flushPromises()
    expect(document.body.textContent).toContain(
      'Вход через Telegram, в том числе из Mini App, больше не откроет этот аккаунт. Входить придётся по почте и паролю.',
    )
  })

  it('unlinks on confirm and shows the account the server answered with', async () => {
    const w = mountBlock(linkedFully())
    vi.mocked(api.request).mockResolvedValueOnce(
      accountUser({ telegram_id: null, email: ADDRESS, has_password: true }),
    )
    await buttonNamed(w, 'Отвязать Telegram').trigger('click')
    await flushPromises()
    pressDialog('Отвязать Telegram')
    await flushPromises()

    expect(api.request).toHaveBeenCalledWith('DELETE', TELEGRAM)
    expect(statusLine(w).text()).toBe('Telegram отвязан.')
    expect(buttons(w).map((b) => b.text())).toEqual(['Привязать Telegram'])
  })

  it('cancel in the dialog sends nothing', async () => {
    const w = mountBlock(linkedFully())
    await buttonNamed(w, 'Отвязать Telegram').trigger('click')
    await flushPromises()
    pressDialog('Отмена')
    await flushPromises()
    expect(api.request).not.toHaveBeenCalled()
  })

  it.each([
    ['no address', accountUser({ telegram_id: 4242 })],
    ['an address but no password', accountUser({ telegram_id: 4242, email: ADDRESS })],
  ])('has no button with %s, and says why', (_label, user) => {
    const w = mountBlock(user)
    expect(buttons(w)).toHaveLength(0)
    expect(w.text()).toContain(
      'Отвязать Telegram можно, когда есть почта и пароль: иначе войти будет нечем.',
    )
  })

  it('a race the screen could not see (the password went) is refused, said, and the account reloaded', async () => {
    const w = mountBlock(linkedFully())
    vi.mocked(api.request).mockRejectedValueOnce(refusal(409, 'last_sign_in_method'))
    vi.mocked(api.get).mockResolvedValueOnce(accountUser({ telegram_id: 4242, email: ADDRESS }))
    await buttonNamed(w, 'Отвязать Telegram').trigger('click')
    await flushPromises()
    pressDialog('Отвязать Telegram')
    await flushPromises()

    expect(alertLine(w).text()).toBe('Это единственный способ входа, его нельзя удалить.')
    expect(api.get).toHaveBeenCalledWith(ME)
    expect(buttons(w)).toHaveLength(0)
  })

  it('a Telegram already gone elsewhere is told so', async () => {
    const w = mountBlock(linkedFully())
    vi.mocked(api.request).mockRejectedValueOnce(refusal(404, 'no_telegram'))
    vi.mocked(api.get).mockResolvedValueOnce(
      accountUser({ telegram_id: null, email: ADDRESS, has_password: true }),
    )
    await buttonNamed(w, 'Отвязать Telegram').trigger('click')
    await flushPromises()
    pressDialog('Отвязать Telegram')
    await flushPromises()

    expect(alertLine(w).text()).toBe('К аккаунту уже не привязан Telegram.')
    expect(buttons(w).map((b) => b.text())).toEqual(['Привязать Telegram'])
  })
})
