// =============================================================================
// VELO Frontend -- useResendCooldown (FE-289): the wait before a new code
// =============================================================================
//
// The wait is counted down in whole seconds from the clock, stops by itself at
// zero, restarts on demand, and leaves no timer behind when its scope ends.
// =============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, type EffectScope } from 'vue'
import {
  RESEND_AFTER_SECONDS,
  useResendCooldown,
  type ResendCooldown,
} from '@/composables/useResendCooldown'

let scope: EffectScope

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-01T10:00:00Z'))
  scope = effectScope()
})

afterEach(() => {
  scope.stop()
  vi.useRealTimers()
})

/** The wait, made inside the test's scope (a component's setup, in short). */
function makeWait(seconds?: number): ResendCooldown {
  const wait = scope.run(() => useResendCooldown(seconds))
  if (!wait) throw new Error('the scope is not active')
  return wait
}

describe('useResendCooldown', () => {
  it('is not waiting until it is started', () => {
    const wait = makeWait()
    expect(wait.left.value).toBe(0)
    expect(wait.active.value).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('waits a minute by default and counts down in whole seconds', () => {
    const wait = makeWait()
    wait.start()
    expect(RESEND_AFTER_SECONDS).toBe(60)
    expect(wait.left.value).toBe(60)
    expect(wait.active.value).toBe(true)

    vi.advanceTimersByTime(1000)
    expect(wait.left.value).toBe(59)
    vi.advanceTimersByTime(58_000)
    expect(wait.left.value).toBe(1)
    expect(wait.active.value).toBe(true)
  })

  it('ends at zero and leaves no timer running', () => {
    const wait = makeWait(3)
    wait.start()
    vi.advanceTimersByTime(3000)

    expect(wait.left.value).toBe(0)
    expect(wait.active.value).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('starting again restarts the count with one timer, not two', () => {
    const wait = makeWait(10)
    wait.start()
    vi.advanceTimersByTime(7000)
    expect(wait.left.value).toBe(3)

    wait.start()
    expect(wait.left.value).toBe(10)
    expect(vi.getTimerCount()).toBe(1)
  })

  it('reads the clock, not the ticks: a throttled tab shows the right second on return', () => {
    const wait = makeWait(60)
    wait.start()

    // The tab slept for 45.5 s; one tick arrives afterwards, 1 s later: 13.5 s are
    // left, and the wait is not over before the last of them, so it shows 14.
    vi.setSystemTime(new Date('2026-12-01T10:00:45.500Z'))
    vi.advanceTimersToNextTimer()

    expect(wait.left.value).toBe(14)
  })

  it('clears its timer when its scope ends', () => {
    const wait = makeWait()
    wait.start()
    expect(vi.getTimerCount()).toBe(1)

    scope.stop()

    expect(vi.getTimerCount()).toBe(0)
  })
})
