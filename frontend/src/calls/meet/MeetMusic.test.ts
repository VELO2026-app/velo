// The host's music in a meet call (FE-547, FE-560): what the panel offers in
// each state, what its controls do, what the card under the header says. The
// words live in the brand packages, so the scenarios hold on to their keys.
// What the music itself does is composables/useMeetMusic.test.ts's business,
// where the panel lies is CallScreen.test.ts's.

import { createApp, h, nextTick, reactive, ref, type App } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestI18n } from '@/locales/testing'
import type { MeetMusic as Music } from '@/composables/useMeetMusic'
import MeetMusic from '@/calls/meet/MeetMusic.vue'
import MeetMusicButton from '@/calls/meet/MeetMusicButton.vue'
import MeetMusicStrip from '@/calls/meet/MeetMusicStrip.vue'

const device = vi.hoisted(() => ({ canShare: false, computer: false }))
vi.mock('@/platform/meet-music', () => ({ canShareTabSound: () => device.canShare }))
vi.mock('@/composables/useMediaQuery', async () => {
  const { ref } = await import('vue')
  return { useMediaQuery: () => ref(device.computer) }
})

const WORDS = 'user.screens.meetCall.music'
const file = () => ({
  kind: 'file',
  name: 'Rain.mp3',
  file: new File(['x'], 'Rain.mp3'),
})
const TAB = { kind: 'tab', stream: {} as MediaStream } as const

const newMusic = () => ({
  source: ref<unknown>(null),
  seconds: ref<number | null>(null),
  stopped: ref(false),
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
  listen: vi.fn(),
  dismiss: vi.fn(),
})
let music: ReturnType<typeof newMusic>
let app: App | null = null
const screen = reactive({ heard: true, mic: true, open: false })
const onClose = vi.fn()
const onToggle = vi.fn()

/** The music is in the call and the others get it. */
function playing(source: unknown = file()): void {
  music.source.value = source
  music.on.value = true
  music.playing.value = true
}

async function settle(): Promise<void> {
  for (let i = 0; i < 6; i++) await nextTick()
}
const byId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)
/** One that must be there. */
function el<T extends HTMLElement = HTMLElement>(id: string): T {
  const found = byId(id)
  if (!found) throw new Error(`no ${id}`)
  return found as T
}
const press = async (id: string) => {
  byId(id)?.click()
  await settle()
}
const panel = () => el('meet-music-panel')
const view = () => panel().dataset.view
/** How high the level's bars stand. */
const barHeights = () =>
  Array.from(el('meet-music-bars').querySelectorAll('i'), (bar) => bar.style.height)
const FULL = ['10px', '16px', '13px', '8px']
const FLAT = ['3px', '3px', '3px', '3px']

async function mount(node: () => ReturnType<typeof h>): Promise<void> {
  app = createApp({ render: node }).use(createTestI18n())
  app.mount(document.body.appendChild(document.createElement('div')))
  await settle()
}
const mountPanel = () =>
  mount(() =>
    h(MeetMusic, {
      id: 'music',
      music: music as unknown as Music,
      heard: screen.heard,
      onClose,
    }),
  )
const mountStrip = () =>
  mount(() =>
    h(MeetMusicStrip, {
      music: music as unknown as Music,
      heard: screen.heard,
      mic: screen.mic,
      open: screen.open,
    }),
  )

beforeEach(() => {
  vi.clearAllMocks()
  music = newMusic()
  Object.assign(device, { canShare: false, computer: false })
  Object.assign(screen, { heard: true, mic: true, open: false })
})
afterEach(() => {
  app?.unmount()
  app = null
  document.body.innerHTML = ''
})

describe('the panel, nothing picked', () => {
  it('offers a file, and on a phone nothing else', async () => {
    await mountPanel()
    expect(view()).toBe('choose')
    expect(byId('meet-music-file')?.textContent).toContain(`${WORDS}.filePhone`)
    expect(byId('meet-music-tab')).toBeNull()
  })

  it('takes the focus', async () => {
    await mountPanel()
    expect(document.activeElement).toBe(panel())
  })

  it('a file chosen in the dialog is picked, the same one a second time too', async () => {
    await mountPanel()
    const input = panel().querySelector<HTMLInputElement>('input[type="file"]')
    if (!input) throw new Error('no file input')
    const picked = new File(['x'], 'Rain.mp3')
    const open = vi.spyOn(input, 'click')
    await press('meet-music-file')
    expect(open).toHaveBeenCalledTimes(1)
    Object.defineProperty(input, 'files', { value: [picked], configurable: true })
    input.dispatchEvent(new Event('change'))
    expect(music.pickFile).toHaveBeenCalledExactlyOnceWith(picked)
    expect(input.value).toBe('')
  })

  it('on a computer the tab is told about, and asked for after the words', async () => {
    device.computer = true
    device.canShare = true
    await mountPanel()
    expect(byId('meet-music-file')?.textContent).toContain(`${WORDS}.fileComputer`)
    await press('meet-music-tab')
    expect(view()).toBe('tip')
    expect(panel().textContent).toContain(`${WORDS}.tip.windowText`)
    expect(music.pickTab).not.toHaveBeenCalled()
    await press('meet-music-pick-tab')
    expect(music.pickTab).toHaveBeenCalledTimes(1)
  })

  it('a computer that cannot share a tab says so, and offers a file', async () => {
    device.computer = true
    await mountPanel()
    await press('meet-music-tab')
    expect(view()).toBe('unsupported')
    expect(byId('meet-music-trouble')?.textContent).toContain(`${WORDS}.unsupportedText`)
    expect(byId('meet-music-file')).not.toBeNull()
    expect(byId('meet-music-tab-again')).toBeNull()
    expect(music.pickTab).not.toHaveBeenCalled()
  })
})

describe('the panel, a source picked', () => {
  it('shows the file with its length, and only starts or changes it', async () => {
    music.source.value = file()
    await mountPanel()
    const source = () => el('meet-music-source').textContent
    expect(source()).toContain('Rain.mp3')
    expect(source()).toContain(`${WORDS}.fileTitle`)
    music.seconds.value = 720
    await settle()
    expect(source()).toContain(`${WORDS}.fileLength`)
    expect(panel().textContent).toContain(`${WORDS}.notYet`)
    expect(byId('meet-music-volume')).toBeNull()
    expect(byId('meet-music-repeat')).toBeNull()
    await press('meet-music-start')
    expect(music.start).toHaveBeenCalledTimes(1)
  })

  it('another source is chosen over it; a picked one shows itself again', async () => {
    music.source.value = file()
    await mountPanel()
    await press('meet-music-change')
    expect(view()).toBe('choose')
    music.source.value = file()
    await settle()
    expect(view()).toBe('picked')
  })
})

describe('the panel, the music on', () => {
  const status = () => el('meet-music-status').textContent

  it('a file that plays is paused, a paused one goes on', async () => {
    playing()
    await mountPanel()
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

  it('says whether the others get it', async () => {
    playing()
    await mountPanel()
    expect(status()).toContain(`${WORDS}.sending`)
    music.volume.value = 0
    await settle()
    expect(status()).toContain(`${WORDS}.mutedStatus`)
    music.playing.value = false
    await settle()
    expect(status()).toContain(`${WORDS}.pausedStatus`)
    screen.heard = false
    await settle()
    expect(status()).toContain(`${WORDS}.notHeard`)
  })

  it.each([
    ['on a pause', () => (music.playing.value = false)],
    ['turned down to zero', () => (music.volume.value = 0)],
    ['in a broken call', () => (screen.heard = false)],
  ])('%s the status is not green and the bars lie flat', async (_, mute) => {
    playing()
    music.level.value = 1
    music.volume.value = 1
    await mountPanel()
    const green = () => el('meet-music-status').classList.contains('meet-music__status--live')
    expect(green()).toBe(true)
    expect(barHeights()).toEqual(FULL)
    mute()
    await settle()
    expect(green()).toBe(false)
    expect(barHeights()).toEqual(FLAT)
  })

  it('the volume is shown in percent and set by the slider', async () => {
    playing()
    music.volume.value = 0.35
    await mountPanel()
    const slider = byId('meet-music-volume') as HTMLInputElement
    expect(slider.value).toBe('35')
    expect(panel().textContent).toContain('35' + String.fromCharCode(160) + '%')
    slider.value = '60'
    slider.dispatchEvent(new Event('input'))
    expect(music.setVolume).toHaveBeenCalledExactlyOnceWith(0.6)
  })

  it('the repeat of a file is switched', async () => {
    playing()
    await mountPanel()
    await press('meet-music-repeat')
    expect(music.setRepeat).toHaveBeenCalledTimes(1)
    expect(music.setRepeat.mock.calls[0]?.[0]).toBe(true)
  })

  it('a tab is paused in the tab, and has no repeat', async () => {
    playing(TAB)
    await mountPanel()
    expect(byId('meet-music-pause')).toBeNull()
    expect(byId('meet-music-repeat')).toBeNull()
    expect(panel().textContent).toContain(`${WORDS}.tabControls`)
  })

  it('it is stopped from the panel', async () => {
    playing()
    await mountPanel()
    await press('meet-music-stop')
    expect(music.stop).toHaveBeenCalledTimes(1)
  })

  it('a silent tab: told of, listened to again, or given up for a file', async () => {
    playing(TAB)
    await mountPanel()
    expect(byId('meet-music-check')).toBeNull()
    music.silent.value = true
    await settle()
    expect(view()).toBe('silent')
    expect(byId('meet-music-trouble')?.textContent).toContain(`${WORDS}.silentTitle`)
    expect(byId('meet-music-file')).not.toBeNull()
    await press('meet-music-check')
    expect(music.listen).toHaveBeenCalledTimes(1)
  })
})

describe('the panel, a problem', () => {
  it('takes the place of the rest, with the ways on', async () => {
    device.canShare = true
    music.problem.value = 'denied'
    await mountPanel()
    expect(view()).toBe('trouble')
    expect(byId('meet-music-trouble')?.textContent).toContain(`${WORDS}.problemTitle.denied`)
    expect(byId('meet-music-trouble')?.textContent).toContain(`${WORDS}.problem.denied`)
    await press('meet-music-tab-again')
    expect(music.pickTab).toHaveBeenCalledTimes(1)
    expect(byId('meet-music-file')).not.toBeNull()
  })

  it('a broken file leaves no tab to ask for, a phone has none at all', async () => {
    device.canShare = true
    music.problem.value = 'unreadable'
    await mountPanel()
    expect(byId('meet-music-tab-again')).toBeNull()
    device.canShare = false
    app?.unmount()
    music.problem.value = 'ended'
    await mountPanel()
    expect(byId('meet-music-tab-again')).toBeNull()
  })

  it('a failure with nothing to say of its own stands above the source', async () => {
    music.source.value = file()
    music.problem.value = 'failed'
    await mountPanel()
    expect(view()).toBe('picked')
    expect(byId('meet-music-trouble')?.textContent).toContain(`${WORDS}.problem.failed`)
    expect(byId('meet-music-start')).not.toBeNull()
  })

  it('the focus stays with the panel when the pressed button is gone', async () => {
    music.source.value = file()
    await mountPanel()
    el('meet-music-start').focus()
    music.on.value = true
    music.playing.value = true
    await settle()
    expect(document.activeElement).toBe(panel())
  })
})

describe('the panel, closing', () => {
  it('by its cross and by Escape', async () => {
    await mountPanel()
    await press('meet-music-close')
    expect(onClose).toHaveBeenCalledTimes(1)
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await settle()
    expect(onClose).toHaveBeenCalledTimes(2)
  })
})

describe('the strip', () => {
  const says = () => el('meet-music-strip').querySelector('[role="status"]')?.textContent

  it('is there with no music, and says who is heard', async () => {
    await mountStrip()
    expect(says()).toBe(`${WORDS}.strip.off${WORDS}.hears.voice`)
    expect(byId('meet-music-strip-stop')).toBeNull()
    expect(el('meet-music-strip').classList).toContain('meet-strip--quiet')
    screen.mic = false
    await settle()
    expect(says()).toBe(`${WORDS}.strip.off${WORDS}.hears.none`)
  })

  it('says what the music does and what the others hear', async () => {
    playing()
    await mountStrip()
    expect(says()).toBe(`${WORDS}.strip.live${WORDS}.hears.both`)
    screen.mic = false
    await settle()
    expect(says()).toBe(`${WORDS}.strip.live${WORDS}.forAll`)
    screen.mic = true
    music.volume.value = 0
    await settle()
    expect(says()).toBe(`${WORDS}.strip.muted${WORDS}.hears.voice`)
    music.volume.value = 0.5
    music.playing.value = false
    await settle()
    expect(says()).toBe(`${WORDS}.paused${WORDS}.hears.voice`)
    music.playing.value = true
    music.silent.value = true
    await settle()
    expect(says()).toBe(`${WORDS}.strip.noSound${WORDS}.hears.voice`)
    screen.heard = false
    await settle()
    expect(says()).toBe(`${WORDS}.notHeard`)
  })

  it('on its way into the call it is not said to be heard yet', async () => {
    music.source.value = file()
    music.playing.value = true
    await mountStrip()
    expect(byId('meet-music-bars')).toBeNull()
    expect(says()).toBe(`${WORDS}.strip.off${WORDS}.hears.voice`)
  })

  it('the music is stopped in one press', async () => {
    playing()
    await mountStrip()
    await press('meet-music-strip-stop')
    expect(music.stop).toHaveBeenCalledTimes(1)
    expect(el('meet-music-strip').classList).not.toContain('meet-strip--quiet')
  })

  it('after the music: stopped, or the source gone', async () => {
    music.stopped.value = true
    await mountStrip()
    expect(says()).toBe(`${WORDS}.strip.stopped${WORDS}.hears.voice`)
    music.problem.value = 'ended'
    await settle()
    expect(says()).toBe(`${WORDS}.strip.lost${WORDS}.hears.voice`)
    expect(el('meet-music-strip').classList).not.toContain('meet-strip--quiet')
  })

  it('a broken call: nobody is said to be heard, with no music too', async () => {
    screen.heard = false
    await mountStrip()
    expect(says()).toBe(`${WORDS}.strip.off`)
    screen.mic = false
    music.stopped.value = true
    await settle()
    expect(says()).toBe(`${WORDS}.strip.stopped`)
  })

  it.each([
    ['failed', 'problem.failed'],
    ['unreadable', 'problemTitle.unreadable'],
  ])('music that broke with %s names it, the panel open or not', async (problem, words) => {
    music.stopped.value = true
    music.problem.value = problem
    await mountStrip()
    expect(says()).toBe(`${WORDS}.${words}${WORDS}.hears.voice`)
    screen.open = true
    await settle()
    expect(says()).toBe(`${WORDS}.${words}${WORDS}.hears.voice`)
  })

  it.each(['failed', 'unreadable', 'denied', 'noSound'])(
    'a start refused with %s: told by the open panel, by the card once it is closed',
    async (problem) => {
      music.problem.value = problem
      screen.open = true
      await mountStrip()
      expect(says()).toBe(`${WORDS}.strip.off${WORDS}.hears.voice`)
      screen.open = false
      await settle()
      const words = problem === 'failed' ? 'problem.failed' : `problemTitle.${problem}`
      expect(says()).toBe(`${WORDS}.${words}${WORDS}.hears.voice`)
    },
  )

  it('a tab gone before its music is told under the open panel too', async () => {
    music.problem.value = 'ended'
    screen.open = true
    await mountStrip()
    expect(says()).toBe(`${WORDS}.strip.lost${WORDS}.hears.voice`)
  })

  it('on, it does not tell of another source that was refused', async () => {
    playing()
    music.problem.value = 'denied'
    await mountStrip()
    expect(says()).toBe(`${WORDS}.strip.live${WORDS}.hears.both`)
  })

  it('the bars stand only while the music goes out, as high as it is loud', async () => {
    playing()
    music.level.value = 1
    music.volume.value = 1
    await mountStrip()
    expect(barHeights()).toEqual(FULL)
    // A quarter of the source's level at half the slider: a quarter of the way up.
    music.level.value = 0.25
    music.volume.value = 0.5
    await settle()
    expect(barHeights()).toEqual(['5px', '8px', '7px', '4px'])
    music.playing.value = false
    await settle()
    expect(byId('meet-music-bars')).toBeNull()
  })
})

describe('the button', () => {
  const mountButton = (open: boolean) =>
    mount(() => h(MeetMusicButton, { open, panel: 'music', on: false, onToggle }))

  it('names the panel it has opened', async () => {
    await mountButton(true)
    const button = el('meet-music')
    expect(button.getAttribute('aria-expanded')).toBe('true')
    expect(button.getAttribute('aria-controls')).toBe('music')
    expect(button.textContent?.trim()).toBe(`${WORDS}.title`)
  })

  it('points nowhere while there is no panel', async () => {
    await mountButton(false)
    const button = el('meet-music')
    expect(button.getAttribute('aria-expanded')).toBe('false')
    expect(button.hasAttribute('aria-controls')).toBe(false)
    button.click()
    expect(onToggle).toHaveBeenCalledTimes(1)
  })
})
