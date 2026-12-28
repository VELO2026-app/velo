// =============================================================================
// VELO Frontend -- TruncatedPill (FE-521): the button and the card of a
// one-line tag
// =============================================================================
//
// happy-dom lays nothing out, so the widths are modelled here: a text is 10px a
// letter, the pill adds 20px around it, the button 44px beside it, and the pill
// gets at most `available`. The real widths are checked in a browser
// (e2e/long-word-overflow.spec.ts).
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createApp, h, nextTick, reactive, type App } from 'vue'
import TruncatedPill from '@/components/shared/TruncatedPill.vue'

const LETTER = 10
const CHROME = 20
const BUTTON = 44

let available = 200
/** Extra width the layout reports on the text, as integer rounding does. */
let rounding = 0

const textWidth = (text: Element): number => (text.textContent ?? '').length * LETTER

/** The element the test stands on; a missing one fails here, not on a null. */
function need<T extends Element>(found: T | null | undefined, what: string): T {
  if (!found) throw new Error(`no ${what}`)
  return found
}

const textOf = (el: Element): Element =>
  need(el.querySelector('.truncated-pill__text'), 'text of the pill')

function clientWidthOf(el: Element): number {
  if (el.classList.contains('truncated-pill__text')) {
    return Math.min(textWidth(el), available - CHROME)
  }
  if (el.classList.contains('truncated-pill')) {
    const text = textOf(el)
    const button = el.querySelector('.truncated-pill__reveal') ? BUTTON : 0
    return Math.min(textWidth(text) + CHROME + button, available)
  }
  return 0
}

class FakeResizeObserver {
  static all: FakeResizeObserver[] = []
  private targets: Element[] = []
  constructor(private readonly callback: ResizeObserverCallback) {
    FakeResizeObserver.all.push(this)
  }
  observe(el: Element): void {
    this.targets.push(el)
    this.fire()
  }
  unobserve(el: Element): void {
    this.targets = this.targets.filter((t) => t !== el)
  }
  disconnect(): void {
    this.targets = []
  }
  fire(): void {
    for (const el of this.targets) {
      const entry = { target: el, contentRect: { width: clientWidthOf(el), height: 0 } }
      this.callback([entry as unknown as ResizeObserverEntry], this as unknown as ResizeObserver)
    }
  }
}

/** The window changed: the layout is measured again. */
async function resizeTo(width: number): Promise<void> {
  available = width
  FakeResizeObserver.all.forEach((o) => o.fire())
  await flush()
}

async function ticks(): Promise<void> {
  for (let i = 0; i < 5; i++) await nextTick()
}

/** Renders, lets the frame that measures run, renders again. */
async function flush(): Promise<void> {
  await ticks()
  await new Promise((done) => requestAnimationFrame(done))
  await ticks()
}

/** Holds the frames back, so a test says when they run. */
function holdFrames() {
  const queued: FrameRequestCallback[] = []
  const cancel = vi.fn()
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => queued.push(callback))
  vi.stubGlobal('cancelAnimationFrame', cancel)
  return { queued, cancel }
}

let app: App | null = null
let host: HTMLElement | null = null
const select = vi.fn()
const rowClick = vi.fn()
const props = reactive({ label: '', selectable: false, active: false })

/** Puts the pill on screen; no frame has run yet. */
function render(label: string, extra: { selectable?: boolean; active?: boolean } = {}): void {
  Object.assign(props, { label, selectable: false, active: false }, extra)
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp({
    render: () =>
      h('div', { onClick: rowClick }, [h(TruncatedPill, { ...props, onSelect: select })]),
  }).use(createTestI18n())
  app.mount(host)
}

async function mount(label: string, extra: { selectable?: boolean; active?: boolean } = {}) {
  render(label, extra)
  await flush()
}

const reveal = (): HTMLButtonElement | null =>
  host?.querySelector<HTMLButtonElement>('.truncated-pill__reveal') ?? null
const card = (): HTMLElement | null => document.body.querySelector('.v-modal__overlay')
const closeButton = (): HTMLButtonElement =>
  need(card()?.querySelector<HTMLButtonElement>('.v-btn'), 'close button of the card')
const button = (): HTMLButtonElement => need(reveal(), 'button of the pill')

const SHORT = 'VIP'
const LONG = 'Постоянные клиенты из соседнего города'

beforeEach(() => {
  available = 200
  rounding = 0
  FakeResizeObserver.all = []
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (
    this: HTMLElement,
  ) {
    return clientWidthOf(this)
  })
  vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.classList.contains('truncated-pill__text') ? textWidth(this) + rounding : 0
  })
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (
    this: HTMLElement,
  ) {
    if (!this.classList.contains('truncated-pill__pill')) return 0
    return clientWidthOf(textOf(this)) + CHROME
  })
  select.mockReset()
  rowClick.mockReset()
})

afterEach(() => {
  app?.unmount()
  host?.remove()
  app = null
  host = null
  document.body.querySelectorAll('.v-modal__overlay, .v-modal__scrim').forEach((el) => el.remove())
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('TruncatedPill', () => {
  it('a text that fits is a plain pill: no button, no ellipsis', async () => {
    await mount(SHORT)

    expect(host?.querySelector('.v-tag')?.textContent?.trim()).toBe(SHORT)
    expect(reveal()).toBeNull()
    expect(host?.querySelector('.truncated-pill--clipped')).toBeNull()
  })

  it('an overflow within the rounding of layout widths is not a clipped text', async () => {
    rounding = 1
    await mount(SHORT)

    expect(reveal()).toBeNull()
  })

  // 200px for the pill, 20px of it padding: 180px are left for the letters.
  it.each([
    { letters: 18, fits: true },
    { letters: 19, fits: false },
  ])("counts the pill's own padding: $letters letters fit is $fits", async ({ letters, fits }) => {
    await mount('a'.repeat(letters))

    expect(reveal() === null).toBe(fits)
  })

  it('a clipped text gets the ellipsis and a button named with the whole text', async () => {
    await mount(LONG)

    expect(host?.querySelector('.truncated-pill--clipped')).not.toBeNull()
    expect(reveal()?.getAttribute('aria-label')).toBe(`Развернуть: ${LONG}`)
    expect(reveal()?.getAttribute('aria-haspopup')).toBe('dialog')
    expect(card()).toBeNull()
  })

  it('the button opens a card with the whole text and does not click the row under it', async () => {
    await mount(LONG)

    button().click()
    await flush()

    expect(card()?.textContent).toContain(LONG)
    expect(card()?.querySelector('[role="dialog"]')?.getAttribute('aria-label')).toBe(LONG)
    expect(rowClick).not.toHaveBeenCalled()
  })

  it('«Закрыть» closes the card and focus returns to the button', async () => {
    await mount(LONG)
    button().focus()
    button().click()
    await flush()
    expect(closeButton().textContent?.trim()).toBe('Закрыть')
    closeButton().focus()

    closeButton().click()
    await flush()

    expect(document.activeElement).toBe(reveal())
  })

  it('Escape closes the card and focus returns to the button', async () => {
    await mount(LONG)
    button().focus()
    button().click()
    await flush()
    closeButton().focus()

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await flush()

    expect(document.activeElement).toBe(reveal())
  })

  it('the button follows the width it has, and stays while its card is open', async () => {
    await mount(LONG)

    await resizeTo(1000)
    expect(reveal()).toBeNull()

    await resizeTo(200)
    button().click()
    await flush()
    await resizeTo(1000)
    expect(reveal()).not.toBeNull()

    closeButton().click()
    await flush()
    expect(reveal()).toBeNull()
  })

  it('a new text is measured again', async () => {
    await mount(SHORT)

    props.label = LONG
    await flush()

    expect(reveal()).not.toBeNull()
  })

  // A button that came a frame late would move the rows under it.
  it('a clipped text has its button before the first frame', async () => {
    holdFrames()

    render(LONG)
    await ticks()

    expect(reveal()).not.toBeNull()
  })

  it('measures in the next frame, once, not inside the size observer delivery', async () => {
    await mount(LONG)
    const frames = holdFrames()

    available = 1000
    FakeResizeObserver.all.forEach((o) => o.fire())
    await ticks()
    props.label = `${LONG}!`
    await ticks()
    expect(reveal()).not.toBeNull()
    expect(frames.queued).toHaveLength(1)

    frames.queued.forEach((run) => run(0))
    await ticks()
    expect(reveal()).toBeNull()
  })

  it('a pill removed before its frame takes the frame with it', async () => {
    await mount(SHORT)
    const frames = holdFrames()
    props.label = LONG
    await ticks()

    app?.unmount()
    app = null

    expect(frames.cancel).toHaveBeenCalledWith(1)
  })

  it('a tap that leaves focus on the panel around still returns it to the button', async () => {
    await mount(LONG)
    const panel = need(host, 'host')
    panel.tabIndex = -1
    panel.focus()

    button().click()
    await flush()
    closeButton().click()
    await flush()

    expect(document.activeElement).toBe(reveal())
  })

  it('a selectable pill is a chip: a tap picks it, the button does not', async () => {
    await mount(LONG, { selectable: true, active: true })
    const chip = need(host?.querySelector<HTMLButtonElement>('.v-chip'), 'chip')
    expect(chip.getAttribute('data-velo-active')).toBe('true')

    button().click()
    await flush()
    expect(select).not.toHaveBeenCalled()

    closeButton().click()
    await flush()
    chip.click()
    expect(select).toHaveBeenCalledTimes(1)
  })
})
