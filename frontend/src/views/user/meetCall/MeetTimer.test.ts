// The host's timer in a meet call (FE-517): set, run, and tell the end by sound
// and by a flash. The words live in the brand packages, so the scenarios hold on
// to test ids. The countdown itself is composables/useCountdown.test.ts's.

import { createApp, h, nextTick, ref, type App } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestI18n } from '@/locales/testing'
import MeetTimer from '@/views/user/meetCall/MeetTimer.vue'

/** What the browser was asked to play. */
const sound = {
  notes: 0,
  outputs: [] as string[],
  resumed: 0,
  closed: 0,
}

class FakeAudioContext {
  currentTime = 0
  destination = {}
  resume(): Promise<void> {
    sound.resumed++
    return Promise.resolve()
  }
  close(): Promise<void> {
    sound.closed++
    return Promise.resolve()
  }
  setSinkId(id: string): Promise<void> {
    sound.outputs.push(id)
    return Promise.resolve()
  }
  createOscillator() {
    return {
      frequency: { value: 0 },
      connect: <T>(next: T) => next,
      start: () => sound.notes++,
      stop: () => undefined,
    }
  }
  createGain() {
    const ramp = () => undefined
    return {
      gain: { setValueAtTime: ramp, exponentialRampToValueAtTime: ramp },
      connect: <T>(next: T) => next,
    }
  }
}

let app: App | null = null
const speaker = ref('default')

async function settle(): Promise<void> {
  for (let i = 0; i < 6; i++) await nextTick()
}

async function mount(speakerId = 'default'): Promise<void> {
  speaker.value = speakerId
  app = createApp({ render: () => h(MeetTimer, { speakerId: speaker.value }) }).use(
    createTestI18n(),
  )
  app.mount(document.body.appendChild(document.createElement('div')))
  await settle()
}

const byId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const state = () => byId('meet-timer')?.getAttribute('data-state')
const shown = () => byId('meet-timer')?.textContent?.trim()
const press = async (id: string) => {
  byId(id)?.click()
  await settle()
}
const wait = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms)
  await settle()
}

/** The person looks away from the page, or back at it. */
const look = async (away: boolean) => {
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(away)
  document.dispatchEvent(new Event('visibilitychange'))
  await settle()
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('AudioContext', FakeAudioContext)
  Object.assign(sound, { notes: 0, outputs: [], resumed: 0, closed: 0 })
})
afterEach(() => {
  app?.unmount()
  app = null
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('MeetTimer', () => {
  it('set, run to the end: a chime and a flash, which go away by themselves', async () => {
    await mount()
    await press('meet-timer')
    await press('meet-timer-less')
    await press('meet-timer-start')
    expect(shown()).toBe('4:00')
    // The sheet leaves with a transition: give it its frames.
    await wait(100)
    expect(byId('meet-timer-sheet')).toBeNull()
    // The press that started it is what lets the page make sound later.
    expect(sound.resumed).toBeGreaterThan(0)
    expect(sound.outputs).toEqual([''])

    await wait(4 * 60_000 - 1000)
    expect(byId('meet-timer-done')).toBeNull()
    // The sheet is open again at the end: it must not cover the flash.
    await press('meet-timer')
    expect(byId('meet-timer-sheet')).not.toBeNull()
    await wait(1000)
    expect(state()).toBe('done')
    expect(byId('meet-timer-done')).not.toBeNull()
    expect(byId('meet-timer-sheet')).toBeNull()
    expect(sound.notes).toBe(3)

    await wait(5000)
    expect(byId('meet-timer-done')).toBeNull()
    expect(state()).toBe('idle')
  })

  it('pause holds it, reset puts it away without a sound', async () => {
    await mount()
    await press('meet-timer')
    await press('meet-timer-start')
    await wait(10_000)
    await press('meet-timer')
    await press('meet-timer-pause')
    await wait(60_000)
    expect(state()).toBe('paused')
    expect(shown()).toBe('4:50')

    await press('meet-timer-resume')
    await wait(1000)
    expect(shown()).toBe('4:49')

    await press('meet-timer-reset')
    await wait(10 * 60_000)
    expect(state()).toBe('idle')
    expect(sound.notes).toBe(0)
  })

  it('a press during the flash ends it and offers a new one', async () => {
    await mount()
    await press('meet-timer')
    await press('meet-timer-start')
    await wait(5 * 60_000)
    expect(state()).toBe('done')
    await press('meet-timer')
    expect(byId('meet-timer-done')).toBeNull()
    expect(byId('meet-timer-start')).not.toBeNull()

    // The old end does not put away the timer started right after it.
    await press('meet-timer-start')
    await wait(6000)
    expect(state()).toBe('running')
  })

  it('the chosen output plays the chime, and is let go with the timer', async () => {
    await mount('headphones')
    await press('meet-timer')
    await press('meet-timer-start')
    expect(sound.outputs).toEqual(['headphones'])
    app?.unmount()
    app = null
    expect(sound.closed).toBe(1)
    await wait(10 * 60_000)
    expect(sound.notes).toBe(0)
  })

  it('another output chosen while it runs: the chime goes there', async () => {
    await mount()
    speaker.value = 'headphones'
    await settle()
    // Nothing to move before the first start.
    expect(sound.outputs).toEqual([])
    await press('meet-timer')
    await press('meet-timer-start')
    speaker.value = 'speakers'
    await settle()
    expect(sound.outputs).toEqual(['headphones', 'speakers'])
  })

  it('the end on a hidden page waits for the person to come back', async () => {
    await mount()
    await press('meet-timer')
    await press('meet-timer-start')
    await look(true)
    await wait(5 * 60_000 + 60_000)
    expect(state()).toBe('done')
    expect(sound.notes).toBe(3)
    expect(byId('meet-timer-done')).toBeNull()

    await look(false)
    await wait(4900)
    expect(byId('meet-timer-done')).not.toBeNull()
    await wait(100)
    expect(byId('meet-timer-done')).toBeNull()
    expect(state()).toBe('idle')
  })

  it('looking away during the flash: it is told again from the start', async () => {
    await mount()
    await press('meet-timer')
    await press('meet-timer-start')
    await wait(5 * 60_000 + 3000)
    await look(true)
    await wait(60_000)
    expect(state()).toBe('done')
    await look(false)
    await wait(4900)
    expect(byId('meet-timer-done')).not.toBeNull()
  })

  it('leaving during the flash leaves no timer behind', async () => {
    await mount()
    await press('meet-timer')
    await press('meet-timer-start')
    await wait(5 * 60_000)
    app?.unmount()
    app = null
    await look(false)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a browser without Web Audio still flashes', async () => {
    vi.stubGlobal('AudioContext', undefined)
    await mount()
    await press('meet-timer')
    await press('meet-timer-start')
    await wait(5 * 60_000)
    expect(byId('meet-timer-done')).not.toBeNull()
  })

  it('takes no less than a minute and no more than ninety', async () => {
    await mount()
    await press('meet-timer')
    for (let i = 0; i < 10; i++) await press('meet-timer-less')
    await press('meet-timer-start')
    expect(shown()).toBe('1:00')
    await press('meet-timer')
    await press('meet-timer-reset')
    for (let i = 0; i < 100; i++) await press('meet-timer-more')
    await press('meet-timer-start')
    expect(shown()).toBe('90:00')
  })
})
