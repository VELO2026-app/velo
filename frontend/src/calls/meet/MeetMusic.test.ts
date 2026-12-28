// The host's music in a meet call (FE-547): what the buttons of the sheet do,
// and what the strip says. The words live in the brand packages, so the
// scenarios hold on to their keys. What the music itself does is
// composables/useMeetMusic.test.ts's business.

import { createApp, h, nextTick, reactive, ref, type App } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestI18n } from '@/locales/testing'
import type { MeetMusic as Music } from '@/composables/useMeetMusic'
import MeetMusic from '@/calls/meet/MeetMusic.vue'
import MeetMusicStrip from '@/calls/meet/MeetMusicStrip.vue'

let canShare = true
vi.mock('@/platform/meet-music', () => ({ canShareTabSound: () => canShare }))

const WORDS = 'user.screens.meetCall.music'
const FILE = { kind: 'file', name: 'Rain', file: new File(['x'], 'Rain.mp3') } as const
const TAB = { kind: 'tab', stream: {} as MediaStream } as const

const newMusic = () => ({
  source: ref<unknown>(null),
  on: ref(false),
  busy: ref(false),
  playing: ref(false),
  silent: ref(false),
  problem: ref<string | null>(null),
  level: ref(0),
  volume: ref(0.5),
  repeat: ref(false),
  pickFile: vi.fn(),
  pickTab: vi.fn(),
  start: vi.fn(),
  stop: vi.fn(),
  pause: vi.fn(),
  resume: vi.fn(),
  setVolume: vi.fn(),
  setRepeat: vi.fn(),
  dismiss: vi.fn(),
})
let music: ReturnType<typeof newMusic>
let app: App | null = null
const screen = reactive({ open: false, heard: true })

async function settle(): Promise<void> {
  for (let i = 0; i < 6; i++) await nextTick()
}
const byId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const press = async (id: string) => {
  byId(id)?.click()
  await settle()
}

async function mount(): Promise<void> {
  const shown = music as unknown as Music
  app = createApp({
    render: () => [
      h(MeetMusic, {
        music: shown,
        open: screen.open,
        'onUpdate:open': (open: boolean) => (screen.open = open),
      }),
      h(MeetMusicStrip, { music: shown, heard: screen.heard }),
    ],
  }).use(createTestI18n())
  app.mount(document.body.appendChild(document.createElement('div')))
  await settle()
}

beforeEach(() => {
  music = newMusic()
  canShare = true
  Object.assign(screen, { open: false, heard: true })
})
afterEach(() => {
  app?.unmount()
  app = null
  document.body.innerHTML = ''
})

describe('the sheet', () => {
  it('a file that plays is paused, a paused one goes on', async () => {
    music.source.value = FILE
    music.on.value = true
    music.playing.value = true
    await mount()
    await press('meet-music')
    await press('meet-music-pause')
    expect(music.pause).toHaveBeenCalledTimes(1)
    expect(music.resume).not.toHaveBeenCalled()

    music.playing.value = false
    await settle()
    expect(byId('meet-music-pause')?.textContent).toContain(`${WORDS}.resume`)
    await press('meet-music-pause')
    expect(music.resume).toHaveBeenCalledTimes(1)
    expect(music.pause).toHaveBeenCalledTimes(1)
  })

  it('a tab is paused in the tab, and has no repeat', async () => {
    music.source.value = TAB
    music.on.value = true
    await mount()
    await press('meet-music')
    expect(byId('meet-music-pause')).toBeNull()
    expect(byId('meet-music-repeat')).toBeNull()
    expect(byId('meet-music-sheet')?.textContent).toContain(`${WORDS}.tabControls`)
  })

  it('the repeat of a file is switched', async () => {
    music.source.value = FILE
    await mount()
    await press('meet-music')
    await press('meet-music-repeat')
    expect(music.setRepeat).toHaveBeenCalledTimes(1)
    expect(music.setRepeat.mock.calls[0]?.[0]).toBe(true)
  })

  it('the sound of a tab is asked for', async () => {
    await mount()
    await press('meet-music')
    await press('meet-music-tab')
    expect(music.pickTab).toHaveBeenCalledTimes(1)
  })

  it('a tab is not offered where the browser cannot give its sound', async () => {
    canShare = false
    await mount()
    await press('meet-music')
    expect(byId('meet-music-file')).not.toBeNull()
    expect(byId('meet-music-tab')).toBeNull()
  })

  it('another source is offered over a silent tab, not over one that sounds', async () => {
    music.source.value = TAB
    music.on.value = true
    await mount()
    await press('meet-music')
    expect(byId('meet-music-file')).toBeNull()
    music.silent.value = true
    await settle()
    expect(byId('meet-music-file')).not.toBeNull()
    expect(byId('meet-music-trouble')?.textContent).toContain(`${WORDS}.silent`)
  })

  it('closed, it has been read: the problem is dismissed', async () => {
    music.problem.value = 'ended'
    await mount()
    await press('meet-music')
    expect(byId('meet-music-trouble')?.textContent).toContain(`${WORDS}.problem.ended`)
    expect(music.dismiss).not.toHaveBeenCalled()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await settle()
    expect(screen.open).toBe(false)
    expect(music.dismiss).toHaveBeenCalledTimes(1)
  })
})

describe('the strip', () => {
  const says = () => byId('meet-music-strip')?.querySelector('[role="status"]')?.textContent

  it('says what the others hear', async () => {
    music.on.value = true
    music.playing.value = true
    await mount()
    expect(says()).toBe(`${WORDS}.forAll`)
    music.playing.value = false
    await settle()
    expect(says()).toBe(`${WORDS}.paused`)
    music.playing.value = true
    music.silent.value = true
    await settle()
    expect(says()).toBe(`${WORDS}.silent`)
    screen.heard = false
    await settle()
    expect(says()).toBe(`${WORDS}.notHeard`)
  })

  it('on, it does not tell of another source that was refused', async () => {
    music.on.value = true
    music.playing.value = true
    music.problem.value = 'denied'
    await mount()
    expect(says()).toBe(`${WORDS}.forAll`)
  })

  it('stopped by itself while the call is broken: tells why, not that it is not heard', async () => {
    music.problem.value = 'ended'
    screen.heard = false
    await mount()
    expect(says()).toBe(`${WORDS}.problem.ended`)
  })
})
