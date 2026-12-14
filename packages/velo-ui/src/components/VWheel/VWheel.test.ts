// =============================================================================
// VWheel Unit Tests
// =============================================================================
//
// Dependency-free SFC mount (createApp + happy-dom container) — the repo has
// no @vue/test-utils, and plugin-vue (vitest.config) compiles the .vue for
// us. Kit-compatible from day one: relative import, no application aliases —
// the file travels with the component into @velo/ui unchanged.
//
// Render contract and `flush()`. Snap and momentum need a real layout; the one
// thing driven here is a scroll event on a stubbed scrollTop. scrollTo is
// stubbed so the mount-time recentre is a no-op.
// =============================================================================

import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { createApp, type App } from 'vue'
import VWheel from './VWheel.vue'

let app: App | null = null
let host: HTMLElement | null = null

const OPTIONS = [
  { value: '10', label: '10' },
  { value: '11', label: '11' },
  { value: '12', label: '12' },
]

function mount(props: { modelValue: string }): HTMLElement {
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp(VWheel, { options: OPTIONS, ...props })
  app.mount(host)
  return host
}

beforeEach(() => {
  vi.spyOn(Element.prototype, 'scrollTo').mockImplementation(() => {})
})

afterEach(() => {
  app?.unmount()
  host?.remove()
  app = null
  host = null
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('VWheel', () => {
  it('renders one snap item per option, in order, with labels', () => {
    const el = mount({ modelValue: '11' })
    const items = [...el.querySelectorAll('.v-wheel__item')]
    expect(items.map((i) => i.textContent?.trim())).toEqual(['10', '11', '12'])
  })

  it('pads top and bottom so the first/last item can reach the centre', () => {
    const el = mount({ modelValue: '10' })
    expect(el.querySelectorAll('.v-wheel__pad').length).toBe(2)
  })

  // FE-449: a save button pressed right after a fling came before the settle.
  it('flush reports a scroll that has not settled, once', () => {
    vi.useFakeTimers()
    const reported = vi.fn()
    host = document.createElement('div')
    document.body.appendChild(host)
    app = createApp(VWheel, { options: OPTIONS, modelValue: '10', 'onUpdate:modelValue': reported })
    const wheel = app.mount(host) as unknown as { flush: () => void }
    const scroller = host.querySelector<HTMLElement>('.v-wheel')
    if (!scroller) throw new Error('the wheel did not render')
    scroller.scrollTop = 2 * 38
    scroller.dispatchEvent(new Event('scroll'))

    wheel.flush()
    expect(reported.mock.calls).toEqual([['12']])

    vi.runAllTimers()
    expect(reported).toHaveBeenCalledTimes(1)
  })

  it('flush says nothing without a scroll: a value outside the options stays', () => {
    const reported = vi.fn()
    host = document.createElement('div')
    document.body.appendChild(host)
    app = createApp(VWheel, { options: OPTIONS, modelValue: '99', 'onUpdate:modelValue': reported })

    ;(app.mount(host) as unknown as { flush: () => void }).flush()

    expect(reported).not.toHaveBeenCalled()
  })
})
