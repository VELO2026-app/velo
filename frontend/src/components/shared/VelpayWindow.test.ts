// =============================================================================
// VELO Frontend -- VelpayWindow tests (FE-379, FE-524; velpay contract 3.3a, 3.5)
// =============================================================================
//
// The window believes a signal only when BOTH the origin and the source
// match, closes on `velpay.close`, and opens an agent's address by the
// platform only for a listed host. Seams: the platform's openLink; the iframe
// has no real window in happy-dom, so its `contentWindow` is a stand-in the
// test also uses as `event.source`.
//
// The size bounds of contract 3.3a are read from the styles: happy-dom lays
// nothing out. The boxes themselves are measured in a browser,
// e2e/velpay-window-size.spec.ts.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick, reactive, type App } from 'vue'
import VelpayWindow from '@/components/shared/VelpayWindow.vue'
import { declarationsOf } from '@/styles/declarationsOf.test.fixture'

const openLink = vi.fn()
vi.mock('@/platform', () => ({ platform: { openLink: (url: string) => openLink(url) } }))

const releaseKeyboardLayout = vi.fn()
const holdKeyboardLayout = vi.fn(() => releaseKeyboardLayout)
vi.mock('@/composables/useViewportGeometry', () => ({
  holdKeyboardLayout: () => holdKeyboardLayout(),
}))

// The height of Telegram's controls in fullscreen.
vi.mock('@/composables/useSafeArea', async () => {
  const { ref } = await import('vue')
  return { useSafeArea: () => ({ contentSafeTopCss: ref('70px') }) }
})

const PAGE = 'https://pay.example.com/#signed.token'
const ORIGIN = 'https://pay.example.com'

const props = reactive({
  open: true,
  url: PAGE as string | null,
  externalHosts: ['pay.agent.example'] as string[],
})
const closed = vi.fn()

let app: App | null = null
let host: HTMLElement | null = null
const pageWindow = {} as Window

function mount(): void {
  host = document.createElement('div')
  document.body.appendChild(host)
  const Root = defineComponent({
    setup: () => () =>
      h(VelpayWindow, {
        open: props.open,
        url: props.url,
        externalHosts: props.externalHosts,
        onClose: closed,
      }),
  })
  app = createApp(Root).use(createTestI18n())
  app.mount(host)
}

async function flush(): Promise<void> {
  await nextTick()
  await nextTick()
}

function frame(): HTMLIFrameElement | null {
  const el = document.body.querySelector<HTMLIFrameElement>('iframe.velpay-window__frame')
  if (el) Object.defineProperty(el, 'contentWindow', { value: pageWindow, configurable: true })
  return el
}

function signal(
  data: unknown,
  { origin = ORIGIN, source = pageWindow as MessageEventSource | null } = {},
): void {
  window.dispatchEvent(new MessageEvent('message', { data, origin, source }))
}

beforeEach(() => {
  props.open = true
  props.url = PAGE
  props.externalHosts = ['pay.agent.example']
  openLink.mockClear()
  closed.mockClear()
  holdKeyboardLayout.mockClear()
  releaseKeyboardLayout.mockClear()
})

afterEach(() => {
  app?.unmount()
  host?.remove()
  app = null
  host = null
  document.body.innerHTML = ''
})

describe('the window', () => {
  it('shows the payment page in an iframe with the token in its address', async () => {
    mount()
    await flush()

    expect(frame()?.getAttribute('src')).toBe(PAGE)
  })

  it('titles the iframe for assistive technology', async () => {
    mount()
    await flush()

    expect(frame()?.getAttribute('title')).toBe('Страница оплаты')
  })

  it('names the dialog, which shows no title of its own', async () => {
    mount()
    await flush()

    expect(document.body.querySelector('[role="dialog"]')?.getAttribute('aria-label')).toBe(
      'Оплата',
    )
    expect(document.body.querySelector('h1, h2')).toBeNull()
  })

  it('has one close button of its own, which asks the owner to close', async () => {
    mount()
    await flush()

    const buttons = document.body.querySelectorAll<HTMLButtonElement>('button')
    expect(buttons).toHaveLength(1)
    expect(buttons[0]?.getAttribute('aria-label')).toBe('Закрыть')
    buttons[0]?.click()

    expect(closed).toHaveBeenCalledTimes(1)
  })

  it("starts below the platform's controls at the top of the screen", async () => {
    mount()
    await flush()

    expect(document.body.querySelector<HTMLElement>('.velpay-window')?.style.paddingTop).toBe(
      '70px',
    )
  })

  it('shows nothing when closed', async () => {
    props.open = false
    mount()
    await flush()

    expect(frame()).toBeNull()
  })

  it('shows nothing for an address that is not https', async () => {
    props.url = 'http://pay.example.com/#t'
    mount()
    await flush()

    expect(frame()).toBeNull()
  })
})

describe('the size bounds (contract 3.3a)', () => {
  const sfc = readFileSync(resolve(process.cwd(), 'src/components/shared/VelpayWindow.vue'), 'utf8')
  const frameRule = declarationsOf(sfc, '.velpay-window__frame')

  it('keeps the frame 568px high at least, and all of a lower window', () => {
    const [, shrink, ...basis] = (frameRule['flex'] ?? '').split(' ')

    expect(shrink).toBe('0')
    expect(basis.join(' ')).toBe('min(568px, 100%)')
  })

  it('gives the row of the close button up before the frame', () => {
    const [, shrink] = (declarationsOf(sfc, '.velpay-window__bar')['flex'] ?? '').split(' ')

    expect(Number(shrink)).toBeGreaterThan(0)
  })

  it('takes the whole screen, never narrower than 320px', () => {
    const windowRule = declarationsOf(sfc, '.velpay-window')

    expect(windowRule).toMatchObject({ position: 'fixed', inset: '0' })
    expect(parseInt(windowRule['max-width'] ?? '', 10)).toBeGreaterThanOrEqual(320)
    expect(frameRule['width']).toBe('100%')
  })
})

describe('the keyboard layout (FE-465)', () => {
  it('is held while the window is shown and let go when it closes', async () => {
    mount()
    await flush()
    expect(holdKeyboardLayout).toHaveBeenCalledTimes(1)
    expect(releaseKeyboardLayout).not.toHaveBeenCalled()

    props.open = false
    await flush()
    expect(releaseKeyboardLayout).toHaveBeenCalledTimes(1)
  })

  it('is let go when the component goes away with the window open', async () => {
    mount()
    await flush()

    app?.unmount()
    app = null

    expect(releaseKeyboardLayout).toHaveBeenCalledTimes(1)
  })

  it.each([
    { name: 'closed', open: false, url: PAGE },
    { name: 'given an address it may not show', open: true, url: 'http://pay.example.com/#t' },
  ])('is not held by a window that is $name', async (row) => {
    props.open = row.open
    props.url = row.url
    mount()
    await flush()

    expect(holdKeyboardLayout).not.toHaveBeenCalled()
  })
})

describe('velpay.close', () => {
  it('asks the owner to close the window', async () => {
    mount()
    await flush()
    frame()

    signal({ type: 'velpay.close', key: 't1' })

    expect(closed).toHaveBeenCalledTimes(1)
  })

  it('is ignored from another origin', async () => {
    mount()
    await flush()
    frame()

    signal({ type: 'velpay.close', key: 't1' }, { origin: 'https://evil.example' })

    expect(closed).not.toHaveBeenCalled()
  })

  it('is ignored from a window that is not this iframe', async () => {
    mount()
    await flush()
    frame()

    signal({ type: 'velpay.close', key: 't1' }, { source: {} as Window })
    signal({ type: 'velpay.close', key: 't1' }, { source: null })

    expect(closed).not.toHaveBeenCalled()
  })

  it('is ignored when the window is not open', async () => {
    props.open = false
    mount()
    await flush()

    signal({ type: 'velpay.close', key: 't1' })

    expect(closed).not.toHaveBeenCalled()
  })

  it('is ignored after the window was closed from the outside', async () => {
    mount()
    await flush()
    frame()
    props.open = false
    await flush()

    signal({ type: 'velpay.close', key: 't1' })

    expect(closed).not.toHaveBeenCalled()
  })

  it('ignores a message that is not a signal', async () => {
    mount()
    await flush()
    frame()

    signal('velpay.close')
    signal({ type: 'something.else', key: 't1' })

    expect(closed).not.toHaveBeenCalled()
  })
})

describe('velpay.open_external', () => {
  const open = (url: string): unknown => ({ type: 'velpay.open_external', key: 't1', url })

  it('opens an address of a listed host by the platform', async () => {
    mount()
    await flush()
    frame()

    signal(open('https://pay.agent.example/checkout?id=1'))

    expect(openLink).toHaveBeenCalledWith('https://pay.agent.example/checkout?id=1')
    expect(closed).not.toHaveBeenCalled()
  })

  it('does not open a host that is not listed', async () => {
    mount()
    await flush()
    frame()

    signal(open('https://evil.example/checkout'))

    expect(openLink).not.toHaveBeenCalled()
  })

  it('does not open anything when the list is empty', async () => {
    props.externalHosts = []
    mount()
    await flush()
    frame()

    signal(open('https://pay.agent.example/checkout'))

    expect(openLink).not.toHaveBeenCalled()
  })

  it('does not open an address that is not https, even on a listed host', async () => {
    mount()
    await flush()
    frame()

    signal(open('http://pay.agent.example/checkout'))
    signal(open('javascript:alert(1)'))

    expect(openLink).not.toHaveBeenCalled()
  })

  it('does not open from another origin or another window', async () => {
    mount()
    await flush()
    frame()

    signal(open('https://pay.agent.example/x'), { origin: 'https://evil.example' })
    signal(open('https://pay.agent.example/x'), { source: {} as Window })

    expect(openLink).not.toHaveBeenCalled()
  })
})

describe('the listener', () => {
  const messageListeners = (spy: { mock: { calls: unknown[][] } }): unknown[] =>
    spy.mock.calls.filter((call) => call[0] === 'message').map((call) => call[1])

  it('is removed when the component goes away', async () => {
    const added = vi.spyOn(window, 'addEventListener')
    const removed = vi.spyOn(window, 'removeEventListener')
    mount()
    await flush()
    const listeners = messageListeners(added)
    expect(listeners).toHaveLength(1)

    app?.unmount()
    app = null

    expect(messageListeners(removed)).toContain(listeners[0])
    vi.restoreAllMocks()
  })

  it('is removed when the window is closed from the outside, and back when it opens again', async () => {
    const added = vi.spyOn(window, 'addEventListener')
    const removed = vi.spyOn(window, 'removeEventListener')
    mount()
    await flush()
    props.open = false
    await flush()
    expect(messageListeners(removed)).toHaveLength(1)

    props.open = true
    await flush()
    expect(messageListeners(added)).toHaveLength(2)
    vi.restoreAllMocks()
  })
})
