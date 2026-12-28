// The host's timer in a meet call (FE-517): set, run, and tell the end by sound
// and by a line for the call screen (FE-548). The words live in the brand
// packages, so the scenarios hold on to test ids and key paths. The countdown
// itself is composables/useCountdown.test.ts's.

import { createApp, h, nextTick, ref, type App } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestI18n } from '@/locales/testing'
import MeetTimer from '@/calls/meet/MeetTimer.vue'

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
const covered = ref(false)
/** What the call screen was told about the line, in order. */
let told: boolean[] = []

async function settle(): Promise<void> {
  for (let i = 0; i < 6; i++) await nextTick()
}

async function mount(speakerId = 'default'): Promise<void> {
  speaker.value = speakerId
  covered.value = false
  told = []
  app = createApp({
    render: () =>
      h(MeetTimer, {
        speakerId: speaker.value,
        covered: covered.value,
        onTelling: (on: boolean) => told.push(on),
      }),
  }).use(createTestI18n())
  app.mount(document.body.appendChild(document.createElement('div')))
  await settle()
}

const byId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const state = () => byId('meet-timer')?.getAttribute('data-state')
const shown = () => byId('meet-timer')?.textContent?.trim()
/** The line is up: what the call screen was told last. */
const up = () => told.at(-1) === true
/** What a screen reader is told: by a live region an open dialog leaves alone. */
const said = () => document.querySelector('body > [role="status"]')?.textContent?.trim()
const DONE = 'user.screens.meetCall.timer.done'
const press = async (id: string) => {
  byId(id)?.click()
  await settle()
}
const wait = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms)
  await settle()
}

/** A dialog of the call opens over the screen, or goes. */
const cover = async (on: boolean) => {
  covered.value = on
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
  it('set, run to the end: a chime and the line for five seconds, the counter stays', async () => {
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
    expect(up()).toBe(false)
    expect(said()).toBe('')
    // The sheet is open again at the end: it must not lie over the line.
    await press('meet-timer')
    expect(byId('meet-timer-sheet')).not.toBeNull()
    await wait(1000)
    expect(state()).toBe('done')
    expect(up()).toBe(true)
    expect(said()).toBe(DONE)
    expect(byId('meet-timer-sheet')).toBeNull()
    expect(sound.notes).toBe(3)

    // The end came 100 ms before the window above closed.
    await wait(4800)
    expect(up()).toBe(true)
    await wait(100)
    expect(up()).toBe(false)
    expect(said()).toBe('')
    expect(state()).toBe('done')
    expect(shown()).toBe('0:00')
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

  it('0:00 stays through a look into the sheet, until a reset', async () => {
    await mount()
    await press('meet-timer')
    await press('meet-timer-start')
    await wait(5 * 60_000 + 5000)
    await press('meet-timer')
    expect(state()).toBe('done')
    expect(byId('meet-timer-start')).not.toBeNull()

    await press('meet-timer-reset')
    expect(state()).toBe('idle')
    expect(shown()).toBe('')
    // Nothing to reset any more.
    expect(byId('meet-timer-reset')).toBeNull()
  })

  it('a new start during the line takes it down, and the old end stays away', async () => {
    await mount()
    await press('meet-timer')
    await press('meet-timer-start')
    await wait(5 * 60_000 + 2000)
    await press('meet-timer')
    await press('meet-timer-start')
    expect(state()).toBe('running')
    expect(up()).toBe(false)
    expect(said()).toBe('')

    await look(true)
    await look(false)
    expect(up()).toBe(false)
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
    expect(up()).toBe(false)
    expect(said()).toBe('')

    await look(false)
    expect(said()).toBe(DONE)
    await wait(4900)
    expect(up()).toBe(true)
    await wait(100)
    expect(up()).toBe(false)

    // Told once: the next return says nothing.
    await look(true)
    await look(false)
    expect(told).toEqual([true, false])
  })

  it('looking away from the line: it stays up, is not said again, and gets its time', async () => {
    await mount()
    await press('meet-timer')
    await press('meet-timer-start')
    await wait(5 * 60_000 + 3000)
    await look(true)
    await wait(60_000)
    expect(up()).toBe(true)
    await look(false)
    await wait(4900)
    expect(up()).toBe(true)
    await wait(100)
    expect(told).toEqual([true, false])
  })

  it('under a dialog the words are said at once, and the line waits for it to go', async () => {
    await mount()
    await press('meet-timer')
    await press('meet-timer-start')
    await cover(true)
    await wait(5 * 60_000 + 60_000)
    expect(said()).toBe(DONE)
    expect(up()).toBe(false)

    await cover(false)
    await wait(4900)
    expect(up()).toBe(true)
    await wait(100)
    expect(said()).toBe('')

    // Told once: the next dialog brings nothing back.
    await cover(true)
    await cover(false)
    expect(told).toEqual([true, false])
  })

  it('a dialog over the line: it stays up, and gets its time afterwards', async () => {
    await mount()
    await press('meet-timer')
    await press('meet-timer-start')
    await wait(5 * 60_000 + 3000)
    await cover(true)
    await wait(60_000)
    expect(up()).toBe(true)
    await cover(false)
    await wait(4900)
    expect(up()).toBe(true)
    await wait(100)
    expect(told).toEqual([true, false])
  })

  it('leaving under the line takes it down and leaves no timer behind', async () => {
    await mount()
    await press('meet-timer')
    await press('meet-timer-start')
    await wait(5 * 60_000)
    app?.unmount()
    app = null
    expect(told).toEqual([true, false])
    await look(false)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a browser without Web Audio still tells the end', async () => {
    vi.stubGlobal('AudioContext', undefined)
    await mount()
    await press('meet-timer')
    await press('meet-timer-start')
    await wait(5 * 60_000)
    expect(up()).toBe(true)
    expect(said()).toBe(DONE)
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
