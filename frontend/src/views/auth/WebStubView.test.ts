// =============================================================================
// VELO Frontend -- WebStubView: the way to the bot from a browser (FE-293)
// =============================================================================
// The button and the name lead to the bot of the instance; the copy button
// puts `@name` on the clipboard and says so for two seconds, or selects the
// name when the clipboard refuses; the QR code is there from 744 px only.
// FE-297: on an `/open/<value>` address the button, the name and the QR code
// lead to the bot with `?startapp=<value>`.
// FE-427: with `signIn` the sign-in screen stands beside the way to the bot.
// Which screen App.vue shows is App.test.ts; the layout is the browser's
// (e2e/web-stub.spec.ts).
// =============================================================================

import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { applyInstanceConfig } from '@/platform/instance'
import WebStubView from '@/views/auth/WebStubView.vue'
import WebStubQr from '@/views/auth/WebStubQr.vue'

const BOT = 'https://t.me/velo_app_bot'

let writeText: Mock<(text: string) => Promise<void>>
let wide = false
let wrapper: VueWrapper | null = null

/** A window as wide as the test says: matchMedia answers the 744 px query. */
function stubMatchMedia(): void {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      matches: query.includes('min-width: 744px') ? wide : false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
  })
}

async function mountStub(url = BOT, destination: string | null = null): Promise<VueWrapper> {
  applyInstanceConfig({ telegramBotUrl: url })
  // The account block under the stub (WebStubAccount, nothing for a guest)
  // reads the session and the router.
  const pinia = createPinia()
  setActivePinia(pinia)
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/', component: { render: () => null } }],
  })
  wrapper = mount(WebStubView, {
    attachTo: document.body,
    props: { destination },
    global: { plugins: [pinia, router] },
  })
  await vi.dynamicImportSettled()
  await flushPromises()
  return wrapper
}

beforeEach(() => {
  wide = false
  stubMatchMedia()
  writeText = vi.fn((_text: string) => Promise.resolve())
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    writable: true,
    value: { writeText },
  })
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  applyInstanceConfig(null)
  vi.useRealTimers()
  document.getSelection()?.removeAllRanges()
})

describe('WebStubView', () => {
  it('leads to the bot: the button and the @name are links to it', async () => {
    const w = await mountStub()

    const links = w.findAll('a')
    expect(links.map((a) => a.attributes('href'))).toEqual([BOT, BOT])
    expect(links[1]?.text()).toBe('@velo_app_bot')
    // A long name may wrap only after an underscore.
    expect(links[1]?.findAll('wbr')).toHaveLength(2)
  })

  it('a link that names no bot: the button stays, no name and no copy', async () => {
    const w = await mountStub('https://example.com/start')

    expect(w.findAll('a').map((a) => a.attributes('href'))).toEqual(['https://example.com/start'])
    expect(w.find('[data-testid="web-stub-copy"]').exists()).toBe(false)
  })

  it('copies @name, says «Скопировано» for two seconds, then goes quiet', async () => {
    vi.useFakeTimers()
    const w = await mountStub()
    const button = w.get('[data-testid="web-stub-copy"]')
    expect(button.element.tagName).toBe('BUTTON')
    expect(button.attributes('aria-label')).toBe('Скопировать имя бота')

    await button.trigger('click')
    await flushPromises()

    expect(writeText).toHaveBeenCalledWith('@velo_app_bot')
    expect(w.get('[role="status"]').text()).toBe('Скопировано')

    await vi.advanceTimersByTimeAsync(1999)
    expect(w.get('[role="status"]').text()).toBe('Скопировано')
    await vi.advanceTimersByTimeAsync(1)
    expect(w.get('[role="status"]').text()).toBe('')
  })

  it('leaving the screen right after a copy leaves no timer behind', async () => {
    vi.useFakeTimers()
    const w = await mountStub()
    await w.get('[data-testid="web-stub-copy"]').trigger('click')
    await flushPromises()
    expect(vi.getTimerCount()).toBe(1)

    w.unmount()
    wrapper = null
    expect(vi.getTimerCount()).toBe(0)
  })

  it('the clipboard refuses: the name is selected to copy by hand, and the screen says so', async () => {
    writeText.mockImplementation(() => Promise.reject(new Error('NotAllowedError')))
    const w = await mountStub()

    await w.get('[data-testid="web-stub-copy"]').trigger('click')
    await flushPromises()

    expect(document.getSelection()?.toString()).toBe('@velo_app_bot')
    expect(w.get('[role="status"]').text()).toBe('Имя выделено — скопируйте вручную')
  })

  it('no QR code on a phone: its chunk is not even loaded', async () => {
    const w = await mountStub()
    expect(w.find('[data-testid="web-stub-qr"]').exists()).toBe(false)
  })

  it('from 744 px: the QR code of the bot link, one path, with its caption', async () => {
    wide = true
    const w = await mountStub()

    const qr = w.get('[data-testid="web-stub-qr"]')
    expect(qr.findAll('path')).toHaveLength(1)
    // Version 2: 25 modules and the 4-module quiet zone on each side.
    expect(qr.get('svg').attributes('viewBox')).toBe('0 0 33 33')
    expect(qr.text()).toBe('Или наведите камеру телефона на QR-код')
  })

  it('a link too long for the encoder: no QR code, the rest stays', async () => {
    wide = true
    const w = await mountStub(`https://t.me/velo_app_bot?start=${'a'.repeat(200)}`)

    expect(w.find('[data-testid="web-stub-qr"]').exists()).toBe(false)
    expect(w.find('[data-testid="web-stub-copy"]').exists()).toBe(true)
  })

  // FE-427: a computer in a VITE_MASTER_WEB build (App.test.ts holds when).
  it('beside the sign-in: the login screen, then the way to the bot named for clients', async () => {
    wide = true
    setActivePinia(createPinia())
    applyInstanceConfig({ telegramBotUrl: BOT, options: { login_email: 'false' } })
    wrapper = mount(WebStubView, {
      attachTo: document.body,
      props: { destination: '/open/open_wallet', signIn: true },
    })
    await vi.dynamicImportSettled()
    await flushPromises()

    const login = wrapper.get('[data-testid="web-sign-in"] [data-testid="login"]')
    expect(login.get('button').text()).toBe('Войти через Telegram')
    expect(wrapper.get('h2').text()).toBe('Клиентам — приложение в Telegram')
    const link = `${BOT}?startapp=open_wallet`
    expect(wrapper.findAll('a').map((a) => a.attributes('href'))).toEqual([link, link])
    expect(wrapper.get('[data-testid="web-stub-qr"]').text()).toBe(
      'Наведите камеру телефона на QR-код',
    )
    // The stub's own invitation and brand block give way to the sign-in's.
    expect(wrapper.findAll('h1')).toHaveLength(1)
    expect(wrapper.text()).not.toContain('откройте его там')
  })

  // FE-297: the link of an e-mail's "Open" button is not lost on the stub.
  describe('an /open/<value> address', () => {
    const LINK = `${BOT}?startapp=open_wallet`

    it('the button and the @name lead to the bot with ?startapp=<value>', async () => {
      const w = await mountStub(BOT, '/open/open_wallet')

      expect(w.findAll('a').map((a) => a.attributes('href'))).toEqual([LINK, LINK])
    })

    // Whether a scanner reads the code is not this test's business: the encoder
    // has its own tests against a reference encoder, and the round trip through
    // a reference decoder was run outside the repo. This one holds that the QR
    // code is given the same link.
    it('the QR code is given the same link, not the bare bot link', async () => {
      wide = true
      const w = await mountStub(BOT, '/open/open_wallet')

      expect(w.findComponent(WebStubQr).props('url')).toBe(LINK)
    })

    // The form check in the browser (webStub.test.ts holds the table): an address
    // that is no value reaches the screen as the bare bot link.
    it('an address with no value in it: the bot link as before', async () => {
      const w = await mountStub(BOT, '/open/not.a.value')

      expect(w.findAll('a').map((a) => a.attributes('href'))).toEqual([BOT, BOT])
    })
  })
})
