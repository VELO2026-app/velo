// =============================================================================
// VELO Frontend -- TimePickerSheet Unit Tests
// =============================================================================
//
// FE-460: what the finger left on screen is what the sheet keeps.
//   1. save takes the hour and minute on screen even before the scroll has
//      settled;
//   2. a swipe inside the picker beside a wheel does not drag the sheet away.
//
// happy-dom has no layout and fires no scroll events for a programmatic
// scrollTo: a scroll is a hand-set scrollTop plus its event, and a swipe is
// hand-built touch events. The sheet teleports to body.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createApp, type App } from 'vue'
import TimePickerSheet from './TimePickerSheet.vue'

let app: App | null = null
let host: HTMLElement | null = null
const emitted: string[] = []
const closed = vi.fn()

function mount(modelValue: string): void {
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp(TimePickerSheet, {
    open: true,
    modelValue,
    'onUpdate:modelValue': (v: string) => emitted.push(v),
    onClose: closed,
  }).use(createTestI18n())
  app.mount(host)
}

function element(selector: string): HTMLElement {
  const el = document.body.querySelector<HTMLElement>(selector)
  if (!el) throw new Error(`no ${selector}`)
  return el
}

/** Put row `index` of the hour (0) or minute (1) wheel in the centre, the way a finger's scroll does. */
function scrollWheel(column: 0 | 1, index: number): void {
  const wheel = document.body.querySelectorAll<HTMLElement>('.v-wheel')[column]
  if (!wheel) throw new Error(`no wheel ${column}`)
  wheel.scrollTop = index * 38
  wheel.dispatchEvent(new Event('scroll'))
}

/** A swipe down that starts on `el`, long enough to close a sheet it drags. */
function swipeDown(el: Element): void {
  const at = (type: string, y: number, t: number): void => {
    const ev = new Event(type, { bubbles: true, cancelable: true })
    Object.defineProperty(ev, 'timeStamp', { value: t })
    Object.assign(ev, { touches: type === 'touchend' ? [] : [{ clientX: 0, clientY: y }] })
    el.dispatchEvent(ev)
  }
  at('touchstart', 100, 0)
  at('touchmove', 110, 16)
  at('touchmove', 300, 32)
  at('touchend', 300, 48)
}

beforeEach(() => {
  emitted.length = 0
  closed.mockReset()
})
afterEach(() => {
  app?.unmount()
  host?.remove()
  app = null
  host = null
})

describe('TimePickerSheet (FE-460: what the finger left on screen)', () => {
  it('save right after a scroll takes the hour and minute on screen', () => {
    mount('10:00')

    scrollWheel(0, 18)
    scrollWheel(1, 9)
    element('.v-sheet__save').click()

    expect(emitted).toEqual(['18:45'])
  })

  it('a swipe down beside the wheels leaves the sheet open', () => {
    mount('10:00')

    swipeDown(element('.tps'))

    expect(closed).not.toHaveBeenCalled()
  })
})
