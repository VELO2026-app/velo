// =============================================================================
// VELO Frontend -- VPaginationDots Unit Tests
// =============================================================================
//
// Dependency-free SFC mount (createApp + happy-dom container) — the repo has no
// @vue/test-utils, and plugin-vue (vitest.config) compiles the .vue for us.
// =============================================================================

import { describe, it, expect, afterEach, vi } from 'vitest'
import { createApp, type App } from 'vue'
import VPaginationDots from './VPaginationDots.vue'

let app: App | null = null
let host: HTMLElement | null = null

function mount(
  props: { total: number; active?: number; max?: number; interactive?: boolean; label?: string },
  onSelect?: (index: number) => void,
): HTMLElement {
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp(VPaginationDots, { ...props, ...(onSelect ? { onSelect } : {}) })
  app.mount(host)
  return host
}

afterEach(() => {
  app?.unmount()
  host?.remove()
  app = null
  host = null
})

const DOT = '.v-pagination-dots__dot'
const ACTIVE = 'v-pagination-dots__dot--active'

describe('VPaginationDots', () => {
  it('renders exactly `total` dots', () => {
    const el = mount({ total: 3, active: 0 })
    expect(el.querySelectorAll(DOT).length).toBe(3)
  })

  it('marks the active dot (0-based) and only that one', () => {
    const el = mount({ total: 3, active: 1 })
    const actives = [...el.querySelectorAll(DOT)].map((d) => d.classList.contains(ACTIVE))
    expect(actives).toEqual([false, true, false])
  })

  it('defaults active to the first dot', () => {
    const el = mount({ total: 2 })
    const actives = [...el.querySelectorAll(DOT)].map((d) => d.classList.contains(ACTIVE))
    expect(actives).toEqual([true, false])
  })
})

describe('VPaginationDots interactive (FE-300)', () => {
  const slider = (el: HTMLElement): HTMLElement => {
    const node = el.querySelector<HTMLElement>('[role="slider"]')
    if (!node) throw new Error('no slider')
    return node
  }
  const press = (el: HTMLElement, key: string): KeyboardEvent => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
    slider(el).dispatchEvent(event)
    return event
  }
  /** happy-dom has no layout: give each dot a box, 20px apart, and tap at `clientX`. */
  const tap = (el: HTMLElement, clientX: number): void => {
    el.querySelectorAll(DOT).forEach((dot, index) => {
      dot.getBoundingClientRect = () =>
        ({ left: index * 20, width: 10, top: 0, height: 10, right: index * 20 + 10 }) as DOMRect
    })
    el.firstElementChild?.dispatchEvent(new MouseEvent('click', { clientX, bubbles: true }))
  }

  it('off by default: decoration, hidden from assistive technology, no slider', () => {
    const el = mount({ total: 3 })
    expect(el.querySelector('[role="slider"]')).toBeNull()
    expect(el.firstElementChild?.getAttribute('aria-hidden')).toBe('true')
  })

  it('on: one slider named by `label`, reporting the position', () => {
    const el = mount({ total: 3, active: 1, interactive: true, label: 'Slides' })
    const node = slider(el)
    expect(node.getAttribute('aria-label')).toBe('Slides')
    expect(node.getAttribute('aria-valuemin')).toBe('1')
    expect(node.getAttribute('aria-valuemax')).toBe('3')
    expect(node.getAttribute('aria-valuenow')).toBe('2')
    expect(node.getAttribute('aria-hidden')).toBeNull()
    expect(node.tabIndex).toBe(0)
  })

  it('the ARIA slider keys emit select; the ends clamp and never re-select the active dot', () => {
    const onSelect = vi.fn()
    const el = mount({ total: 3, active: 1, interactive: true, label: 'Slides' }, onSelect)

    const keys = ['ArrowRight', 'ArrowUp', 'ArrowLeft', 'ArrowDown', 'End', 'Home']
    const pressed = keys.map((key) => press(el, key))
    expect(onSelect.mock.calls.map((c) => c[0])).toEqual([2, 2, 0, 0, 2, 0])
    // A key of the slider is its own: the page does not also scroll on it.
    expect(pressed.filter((event) => !event.defaultPrevented)).toEqual([])

    onSelect.mockClear()
    const first = mount({ total: 3, active: 0, interactive: true, label: 'Slides' }, onSelect)
    expect(press(first, 'ArrowLeft').defaultPrevented).toBe(true)
    expect(onSelect).not.toHaveBeenCalled()
  })

  it('a key already handled, or typed through an input method, is left alone', () => {
    const onSelect = vi.fn()
    const el = mount({ total: 3, active: 1, interactive: true, label: 'Slides' }, onSelect)
    const init = { key: 'ArrowRight', bubbles: true, cancelable: true }

    const handled = new KeyboardEvent('keydown', init)
    handled.preventDefault()
    slider(el).dispatchEvent(handled)
    const composing = new KeyboardEvent('keydown', init)
    Object.defineProperty(composing, 'isComposing', { value: true })
    slider(el).dispatchEvent(composing)

    expect(onSelect).not.toHaveBeenCalled()
  })

  it('decoration picks nothing on a tap or a key', () => {
    const onSelect = vi.fn()
    const el = mount({ total: 3, active: 0 }, onSelect)

    tap(el, 43)
    el.firstElementChild?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }),
    )

    expect(onSelect).not.toHaveBeenCalled()
  })

  it('`max` stops the control short of the last dot: End and the slider end there, a later dot picks nothing', () => {
    const onSelect = vi.fn()
    const el = mount({ total: 4, active: 0, max: 2, interactive: true, label: 'Slides' }, onSelect)
    expect(slider(el).getAttribute('aria-valuemax')).toBe('3')

    tap(el, 63) // the fourth dot
    expect(onSelect).not.toHaveBeenCalled()

    press(el, 'End')
    expect(onSelect).toHaveBeenCalledWith(2)
  })

  it('a key outside the set is left to the browser', () => {
    const onSelect = vi.fn()
    const el = mount({ total: 3, active: 0, interactive: true, label: 'Slides' }, onSelect)
    const event = new KeyboardEvent('keydown', { key: 'a', bubbles: true, cancelable: true })
    slider(el).dispatchEvent(event)

    expect(onSelect).not.toHaveBeenCalled()
    expect(event.defaultPrevented).toBe(false)
  })

  it('a tap picks the dot whose centre is nearest', () => {
    const onSelect = vi.fn()
    const el = mount({ total: 3, active: 0, interactive: true, label: 'Slides' }, onSelect)

    tap(el, 43)

    expect(onSelect).toHaveBeenCalledWith(2)
  })
})
