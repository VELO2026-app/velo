// =============================================================================
// VELO Frontend -- platform/meet-music.ts: the mix and the tab (FE-547)
// =============================================================================
//
// Web Audio is a double that remembers what is connected to what. Proven here:
// who hears what (the graph), what of a shared tab is kept, and that the page
// losing its sound is told. That real sound passes is the browser scenario's
// business (e2e/meet-music.spec.ts).
// =============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeLibrary, FakeEmitter, FakeTrack } from '@/platform/meet-lib.testing'

const fake = fakeLibrary()
vi.mock('@/platform/meet-lib', () => ({ loadMeetLibrary: async () => fake.library }))
const env = vi.hoisted(() => ({ platform: { name: 'standalone' }, hidden: false }))
vi.mock('@/platform/index', () => ({ platform: env.platform }))
const page = new FakeEmitter()
vi.mock('@/platform/dom', () => ({
  isDocumentHidden: () => env.hidden,
  onDocumentEvent: (event: string, handler: () => void) => page.on(event, handler),
  offDocumentEvent: (event: string, handler: () => void) =>
    page.removeEventListener(event, handler),
}))

/** A node that knows where its sound goes. */
class Node_ {
  to = new Set<unknown>()
  gain = { value: 1 }
  fftSize = 0
  constructor(readonly from: unknown = null) {}
  connect = (next: unknown) => {
    this.to.add(next)
    return next
  }
  disconnect = () => this.to.clear()
  getFloatTimeDomainData = (samples: Float32Array) => samples.fill(-0.4)
}
class Context extends FakeEmitter {
  state = 'running'
  destination = new Node_()
  out = Object.assign(new Node_(), { stream: 'mixed' })
  volume = new Node_()
  inputs: Node_[] = []
  resume = vi.fn(() => Promise.resolve())
  close = vi.fn(() => Promise.resolve())
  setSinkId = vi.fn(() => Promise.resolve())
  createMediaStreamDestination = () => this.out
  createGain = () => this.volume
  createAnalyser = () => new Node_()
  input = (from: unknown) => {
    const node = new Node_(from)
    this.inputs.push(node)
    return node
  }
  createMediaElementSource = this.input
  createMediaStreamSource = this.input
}
class Player extends FakeEmitter {
  src = ''
  loop = false
  ended = false
  play = vi.fn(() => playing())
  pause = vi.fn()
  load = vi.fn()
  removeAttribute = vi.fn()
  preload = ''
  duration = 0
  onloadedmetadata: (() => void) | null = null
  onerror: (() => void) | null = null
}
let playing: () => Promise<void>
let context: Context
let player: Player
const getDisplayMedia = vi.fn()
const navigator_ = {
  userAgentData: { mobile: false } as { mobile: boolean } | undefined,
  mediaDevices: { getDisplayMedia } as Record<string, unknown>,
}
vi.mock('@/platform/host', () => ({
  host: {
    get navigator() {
      return navigator_
    },
    AudioContext: function () {
      return (context = new Context())
    },
    Audio: function () {
      return (player = new Player())
    },
  },
}))

const { canShareTabSound, fileSeconds, openMeetMixer, openTabSound } =
  await import('@/platform/meet-music')

const events = { playing: vi.fn(), finished: vi.fn(), lost: vi.fn() }
const mic = new FakeTrack('audio', null, 'mic-1')
const START = { voice: mic as never, volume: 0.5, repeat: false, speakerId: 'out-2' }
const file = { kind: 'file', name: 'Rain', file: new File(['x'], 'Rain.mp3') } as const

/** One track of a shared surface. */
class Shared extends FakeEmitter {
  readyState = 'live'
  stop = vi.fn(() => void (this.readyState = 'ended'))
  constructor(readonly surface: string) {
    super()
  }
  getSettings = () => ({ displaySurface: this.surface })
}
function shared(surface: string, withSound = true) {
  const video = new Shared(surface)
  const audio = new Shared(surface)
  const sound = withSound ? [audio] : []
  return {
    video,
    audio,
    stream: {
      getTracks: () => [video, ...sound],
      getVideoTracks: () => [video],
      getAudioTracks: () => sound,
    } as unknown as MediaStream,
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  page.handlers.clear()
  playing = () => Promise.resolve()
  env.hidden = false
  env.platform.name = 'standalone'
  navigator_.userAgentData = { mobile: false }
  getDisplayMedia.mockReset()
  Object.values(events).forEach((spy) => spy.mockReset())
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:1')
  vi.spyOn(URL, 'revokeObjectURL').mockReturnValue(undefined)
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('how long a file is', () => {
  const song = new File(['x'], 'Rain.mp3')

  it('read from its header alone, and the file is let go of', async () => {
    const revoke = vi.spyOn(URL, 'revokeObjectURL')
    const length = fileSeconds(song)
    expect(player.preload).toBe('metadata')
    player.duration = 720
    player.onloadedmetadata?.()
    await expect(length).resolves.toBe(720)
    expect(revoke).toHaveBeenCalledTimes(1)
    expect(player.removeAttribute).toHaveBeenCalledWith('src')
    expect(player.play).not.toHaveBeenCalled()
    revoke.mockRestore()
  })

  it('unknown for a stream without an end and for a file that cannot be read', async () => {
    const endless = fileSeconds(song)
    player.duration = Infinity
    player.onloadedmetadata?.()
    await expect(endless).resolves.toBeNull()

    const broken = fileSeconds(song)
    player.onerror?.()
    await expect(broken).resolves.toBeNull()
  })
})

describe('where the sound of a tab can be had', () => {
  it('Chromium on a computer', () => expect(canShareTabSound()).toBe(true))
  it('not in Telegram', () => {
    env.platform.name = 'telegram'
    expect(canShareTabSound()).toBe(false)
  })
  it.each([[undefined], [{ mobile: true }]])('not where the browser says %o', (data) => {
    navigator_.userAgentData = data
    expect(canShareTabSound()).toBe(false)
  })
})

describe('a shared tab', () => {
  it('its picture is dropped, its sound is kept; the call itself is not on offer', async () => {
    const { stream, video, audio } = shared('browser')
    getDisplayMedia.mockResolvedValue(stream)
    expect(await openTabSound()).toBe(stream)
    expect(video.stop).toHaveBeenCalled()
    expect(audio.stop).not.toHaveBeenCalled()
    expect(getDisplayMedia.mock.calls[0]?.[0]).toMatchObject({
      selfBrowserSurface: 'exclude',
      systemAudio: 'exclude',
    })
  })

  it.each([
    ['a whole screen, though it has a sound', shared('monitor')],
    ['a tab without its sound', shared('browser', false)],
  ])('%s: refused, and nothing stays shared', async (_, { stream, video }) => {
    getDisplayMedia.mockResolvedValue(stream)
    await expect(openTabSound()).rejects.toMatchObject({ problem: 'noSound' })
    expect(video.stop).toHaveBeenCalled()
  })

  it('the person closed the question of the browser', async () => {
    getDisplayMedia.mockRejectedValue(new Error('NotAllowedError'))
    await expect(openTabSound()).rejects.toMatchObject({ problem: 'denied' })
  })
})

describe('the mix', () => {
  it('a file: to the call and to the host, by the volume; the voice to the call alone', async () => {
    const mixer = await openMeetMixer(file, START, events)
    const [music, voice] = context.inputs
    expect(music?.to).toContain(context.volume)
    expect([...context.volume.to]).toEqual([context.out, context.destination])
    expect(voice?.from).toBe(mic)
    expect([...(voice?.to ?? [])]).toEqual([context.out])
    expect(context.setSinkId).toHaveBeenCalledWith('out-2')
    expect(context.volume.gain.value).toBe(0.25)
    expect(mixer.level()).toBeCloseTo(0.4)
    expect(fake.library.createLocalTracksFromMediaStreams).toHaveBeenCalledWith([
      { stream: 'mixed', mediaType: 'audio' },
    ])
  })

  it('a tab: to the call only, the host hears the tab itself', async () => {
    const { stream } = shared('browser')
    await openMeetMixer({ kind: 'tab', stream }, START, events)
    expect([...context.volume.to]).toEqual([context.out])
  })

  it('another microphone takes the place of the old one', async () => {
    const mixer = await openMeetMixer(file, START, events)
    const old = context.inputs[1]
    const next = new FakeTrack('audio', null, 'mic-2')
    mixer.setVoice(next as never)
    expect(old?.to.size).toBe(0)
    expect(context.inputs[2]?.from).toBe(next)
    mixer.setVoice(null)
    expect(context.inputs[2]?.to.size).toBe(0)
  })

  it.each([
    ['NotSupportedError', 'unreadable'],
    ['NotAllowedError', 'failed'],
  ])('the file does not start (%s): %s, and the sound is closed', async (name, problem) => {
    playing = () => Promise.reject(Object.assign(new Error('x'), { name }))
    await expect(openMeetMixer(file, START, events)).rejects.toMatchObject({ problem })
    expect(context.close).toHaveBeenCalled()
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:1')
  })

  it('a tab closed before the press', async () => {
    const { stream, audio } = shared('browser')
    audio.stop()
    await expect(openMeetMixer({ kind: 'tab', stream }, START, events)).rejects.toMatchObject({
      problem: 'ended',
    })
  })

  it('a tab closed in the middle is told; after a close it is not', async () => {
    const { stream, audio } = shared('browser')
    const mixer = await openMeetMixer({ kind: 'tab', stream }, START, events)
    audio.emit('ended')
    expect(events.lost).toHaveBeenCalledExactlyOnceWith('ended')
    mixer.close()
    audio.emit('ended')
    expect(events.lost).toHaveBeenCalledTimes(1)
  })

  it('the file breaks in the middle: told, and after a close it is not', async () => {
    const mixer = await openMeetMixer(file, START, events)
    player.emit('error')
    expect(events.lost).toHaveBeenCalledExactlyOnceWith('unreadable')
    mixer.close()
    player.emit('error')
    expect(events.lost).toHaveBeenCalledTimes(1)
  })

  it('the file is paused, goes on and repeats in the player', async () => {
    const mixer = await openMeetMixer(file, { ...START, repeat: true }, events)
    expect(player.loop).toBe(true)
    mixer.setRepeat(false)
    expect(player.loop).toBe(false)
    mixer.pause()
    expect(player.pause).toHaveBeenCalledTimes(1)
    player.play.mockClear()
    mixer.play()
    expect(player.play).toHaveBeenCalledTimes(1)
    player.emit('play')
    expect(events.playing).toHaveBeenLastCalledWith(true)
  })

  it('the default speaker is the empty name for the browser', async () => {
    const mixer = await openMeetMixer(file, START, events)
    mixer.route('default')
    expect(context.setSinkId).toHaveBeenLastCalledWith('')
  })

  it('closed: the track, the player and the file are let go of', async () => {
    const mixer = await openMeetMixer(file, START, events)
    mixer.close()
    expect(mixer.track.dispose).toHaveBeenCalledTimes(1)
    expect(player.pause).toHaveBeenCalled()
    expect(player.removeAttribute).toHaveBeenCalledWith('src')
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:1')
    expect(context.close).toHaveBeenCalledTimes(1)
    expect(mixer.level()).toBe(0)
  })

  it('the end of the file is not a pause; a pause of the system is', async () => {
    await openMeetMixer(file, START, events)
    player.emit('pause')
    expect(events.playing).toHaveBeenLastCalledWith(false)
    events.playing.mockReset()
    player.ended = true
    player.emit('pause')
    player.emit('ended')
    expect(events.playing).not.toHaveBeenCalled()
    expect(events.finished).toHaveBeenCalledTimes(1)
  })
})

describe('the browser takes the sound of the page away', () => {
  const interrupt = (state: string) => {
    context.state = state
    context.emit('statechange')
  }

  it('asked back; not given in three seconds: the voice needs its own way', async () => {
    await openMeetMixer(file, START, events)
    interrupt('suspended')
    expect(context.resume).toHaveBeenCalled()
    vi.advanceTimersByTime(2900)
    expect(events.lost).not.toHaveBeenCalled()
    vi.advanceTimersByTime(200)
    expect(events.lost).toHaveBeenCalledExactlyOnceWith('failed')
  })

  it('given back in time: nothing is lost', async () => {
    await openMeetMixer(file, START, events)
    interrupt('suspended')
    interrupt('running')
    vi.advanceTimersByTime(10_000)
    expect(events.lost).not.toHaveBeenCalled()
  })

  it('taken twice: each time has its own three seconds', async () => {
    await openMeetMixer(file, START, events)
    interrupt('suspended')
    interrupt('running')
    vi.advanceTimersByTime(2_500)
    interrupt('suspended')
    vi.advanceTimersByTime(1_000)
    expect(events.lost).not.toHaveBeenCalled()
  })

  it('behind another app the count waits for the way back', async () => {
    await openMeetMixer(file, START, events)
    env.hidden = true
    interrupt('interrupted')
    vi.advanceTimersByTime(60_000)
    expect(events.lost).not.toHaveBeenCalled()
    env.hidden = false
    page.emit('visibilitychange')
    vi.advanceTimersByTime(3_100)
    expect(events.lost).toHaveBeenCalledTimes(1)
  })

  it('closed meanwhile: nothing is said, nobody listens', async () => {
    const mixer = await openMeetMixer(file, START, events)
    interrupt('suspended')
    mixer.close()
    vi.advanceTimersByTime(10_000)
    expect(events.lost).not.toHaveBeenCalled()
    expect(page.listeners('visibilitychange')).toBe(0)
  })
})
