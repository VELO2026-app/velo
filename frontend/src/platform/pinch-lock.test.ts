// =============================================================================
// VELO Frontend -- platform/pinch-lock.ts tests (FE-343)
// =============================================================================
//
// Contract: on a touch device the WebKit gesture events and every multi-touch
// touchmove are cancelled; a one-finger touchmove (scroll, sheet swipe, text
// selection) is never touched; an event the browser no longer lets us cancel
// is left alone; a device without a touch screen gets no lock (the desktop
// Safari trackpad pinch stays the user's magnifier). A real pinch needs a
// browser: e2e/pinch-lock.spec.ts runs the same events in Chromium and WebKit.
// =============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  GESTURE_EVENTS,
  hasTouchScreen,
  installHostPinchLock,
  installPinchLock,
} from '@/platform/pinch-lock'

/** A touchmove carrying `fingers` touches; happy-dom builds no real TouchList. */
function touchMove(fingers: number, cancelable = true): Event {
  const event = new Event('touchmove', { bubbles: true, cancelable })
  Object.defineProperty(event, 'touches', { value: { length: fingers } })
  return event
}

function gesture(type: string, cancelable = true): Event {
  return new Event(type, { bubbles: true, cancelable })
}

let target: EventTarget
let uninstall: () => void

beforeEach(() => {
  target = new EventTarget()
  uninstall = installPinchLock(target)
})

afterEach(() => uninstall())

describe('installPinchLock', () => {
  it.each(GESTURE_EVENTS)('cancels %s', (type) => {
    const event = gesture(type)

    target.dispatchEvent(event)

    expect(event.defaultPrevented).toBe(true)
  })

  it('cancels a touchmove of two fingers (a pinch) and of three', () => {
    const two = touchMove(2)
    const three = touchMove(3)

    target.dispatchEvent(two)
    target.dispatchEvent(three)

    expect(two.defaultPrevented).toBe(true)
    expect(three.defaultPrevented).toBe(true)
  })

  it('leaves a touchmove of one finger alone: scroll, sheet swipe and selection keep working', () => {
    const event = touchMove(1)

    target.dispatchEvent(event)

    expect(event.defaultPrevented).toBe(false)
  })

  it('leaves other events alone', () => {
    const event = new Event('touchend', { cancelable: true })

    target.dispatchEvent(event)

    expect(event.defaultPrevented).toBe(false)
  })

  it('asks for a cancelable listener: a passive one could not cancel a touchmove', () => {
    const spy = vi.spyOn(target, 'addEventListener')
    const second = installPinchLock(target)

    const touchmove = spy.mock.calls.find(([type]) => type === 'touchmove')
    expect(touchmove?.[2]).toEqual({ passive: false })
    second()
  })

  it('does not call preventDefault on an event the browser marked non-cancelable', () => {
    // Mid-scroll Chrome sends touchmove with cancelable=false; cancelling it
    // only logs an intervention warning.
    const move = touchMove(2, false)
    const pinch = gesture('gesturestart', false)
    const moveSpy = vi.spyOn(move, 'preventDefault')
    const pinchSpy = vi.spyOn(pinch, 'preventDefault')

    target.dispatchEvent(move)
    target.dispatchEvent(pinch)

    expect(moveSpy).not.toHaveBeenCalled()
    expect(pinchSpy).not.toHaveBeenCalled()
  })

  it('the returned function takes the whole lock off', () => {
    uninstall()
    const events = [...GESTURE_EVENTS.map((type) => gesture(type)), touchMove(2)]

    for (const event of events) target.dispatchEvent(event)

    expect(events.map((e) => e.defaultPrevented)).toEqual(events.map(() => false))
  })
})

describe('hasTouchScreen', () => {
  it('is true for a device that reports touch points', () => {
    expect(hasTouchScreen({ maxTouchPoints: 5 }, {})).toBe(true)
  })

  it('is true for a window with touch events even when it reports no touch points (an emulated iPhone)', () => {
    expect(hasTouchScreen({ maxTouchPoints: 0 }, { ontouchstart: null })).toBe(true)
  })

  it('is false for a device with neither: a Mac or a PC without a touch screen', () => {
    expect(hasTouchScreen({ maxTouchPoints: 0 }, {})).toBe(false)
  })
})

describe('installHostPinchLock', () => {
  const touchPoints = Object.getOwnPropertyDescriptor(Navigator.prototype, 'maxTouchPoints')

  afterEach(() => {
    if (touchPoints) Object.defineProperty(Navigator.prototype, 'maxTouchPoints', touchPoints)
  })

  function reportTouchPoints(count: number): void {
    Object.defineProperty(Navigator.prototype, 'maxTouchPoints', {
      configurable: true,
      get: () => count,
    })
  }

  it('touch device: locks the document, and takes the lock off again', () => {
    reportTouchPoints(5)
    const off = installHostPinchLock()
    const locked = gesture('gesturestart')

    document.dispatchEvent(locked)
    off()
    const free = gesture('gesturestart')
    document.dispatchEvent(free)

    expect(locked.defaultPrevented).toBe(true)
    expect(free.defaultPrevented).toBe(false)
  })

  it('no touch screen: no lock, a trackpad pinch on desktop Safari stays', () => {
    reportTouchPoints(0)
    const off = installHostPinchLock()
    const event = gesture('gesturestart')

    document.dispatchEvent(event)
    off()

    expect(event.defaultPrevented).toBe(false)
  })
})
