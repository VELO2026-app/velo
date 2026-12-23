// The countdown of the host's timer (FE-517): the time comes from the wall
// clock, so a tab that slept is late with the end, not wrong.

import { effectScope, type EffectScope } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useCountdown, type Countdown } from '@/composables/useCountdown'

const done = vi.fn()
let scope: EffectScope
let countdown: Countdown

const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms)
/** The clock went on while no timer of the page ran. */
const sleep = (ms: number) => vi.setSystemTime(Date.now() + ms)
const wake = () => document.dispatchEvent(new Event('visibilitychange'))

beforeEach(() => {
  vi.useFakeTimers()
  done.mockClear()
  scope = effectScope()
  scope.run(() => {
    countdown = useCountdown(done)
  })
})
afterEach(() => {
  scope.stop()
  vi.useRealTimers()
})

describe('useCountdown', () => {
  it('counts down to zero and tells it once', async () => {
    countdown.start(3000)
    await wait(2000)
    expect(countdown.leftMs.value).toBe(1000)
    expect(done).not.toHaveBeenCalled()
    await wait(5000)
    expect(countdown.state.value).toBe('done')
    expect(done).toHaveBeenCalledTimes(1)
  })

  it('a pause holds what is left, resume goes on from it', async () => {
    countdown.start(10_000)
    await wait(3500)
    countdown.pause()
    await wait(60_000)
    expect(countdown.leftMs.value).toBe(6500)
    expect(countdown.state.value).toBe('paused')
    countdown.resume()
    await wait(6499)
    expect(done).not.toHaveBeenCalled()
    await wait(1)
    expect(done).toHaveBeenCalledTimes(1)
  })

  it('stopped: back to idle, and nothing rings later', async () => {
    countdown.start(3000)
    countdown.stop()
    await wait(10_000)
    expect(countdown.state.value).toBe('idle')
    expect(done).not.toHaveBeenCalled()
  })

  it('the page comes back after the end: told at once', () => {
    countdown.start(60_000)
    sleep(90_000)
    wake()
    expect(countdown.state.value).toBe('done')
    expect(done).toHaveBeenCalledTimes(1)
  })

  it('a pause after an end that passed asleep is the end, not a pause', () => {
    countdown.start(60_000)
    sleep(90_000)
    countdown.pause()
    expect(countdown.state.value).toBe('done')
    expect(done).toHaveBeenCalledTimes(1)
  })

  it('pause and resume do nothing where there is nothing to hold', async () => {
    countdown.pause()
    countdown.resume()
    expect(countdown.state.value).toBe('idle')
    countdown.start(1000)
    countdown.resume()
    await wait(1000)
    countdown.pause()
    countdown.resume()
    await wait(1000)
    expect(countdown.state.value).toBe('done')
    expect(done).toHaveBeenCalledTimes(1)
  })

  it('waking a paused countdown does not run it', () => {
    countdown.start(60_000)
    countdown.pause()
    sleep(90_000)
    wake()
    expect(countdown.state.value).toBe('paused')
    expect(countdown.leftMs.value).toBe(60_000)
  })

  it('its owner gone, it never rings', async () => {
    countdown.start(3000)
    scope.stop()
    await wait(10_000)
    sleep(10_000)
    wake()
    expect(done).not.toHaveBeenCalled()
  })
})
