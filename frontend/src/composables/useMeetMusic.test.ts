// =============================================================================
// VELO Frontend -- useMeetMusic: the host's background music (FE-547)
// =============================================================================
//
// The mixer (platform/meet-music.ts) is a double. Proven here: which track the
// call holds at every step, that the microphone and the music never take each
// other along, and that nothing is left open behind a stop.
// =============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, type EffectScope } from 'vue'
import { FakeTrack } from '@/platform/meet-lib.testing'
import type { MeetMusic } from '@/composables/useMeetMusic'
import type { MeetMixerEvents } from '@/platform/meet-music'

class MeetMusicError extends Error {
  constructor(readonly problem: string) {
    super(problem)
  }
}
const openMeetMixer = vi.fn()
const openTabSound = vi.fn()
const releaseTab = vi.fn()
const fileSeconds = vi.fn()
vi.mock('@/platform/meet-music', () => ({
  MeetMusicError,
  fileSeconds: (file: File) => fileSeconds(file),
  openMeetMixer: (...a: unknown[]) => openMeetMixer(...a),
  openTabSound: () => openTabSound(),
  releaseTab: (stream: unknown) => releaseTab(stream),
}))

const { useMeetMusic, SILENT_AFTER_MS } = await import('@/composables/useMeetMusic')

const mix = new FakeTrack('audio', null, 'mix')
const newMixer = () => ({
  track: mix,
  setVoice: vi.fn(),
  setVolume: vi.fn(),
  setRepeat: vi.fn(),
  play: vi.fn(),
  pause: vi.fn(),
  route: vi.fn(),
  level: vi.fn(() => 0.3),
  close: vi.fn(),
})
let mixer: ReturnType<typeof newMixer>
let events: MeetMixerEvents
let mic: FakeTrack | null
/** The microphone every test starts with. */
let first: FakeTrack
/** The audio track the call holds, as its swaps left it. */
let inCall: FakeTrack | null
const swap = vi.fn()
let scope: EffectScope
let music: MeetMusic

const FILE = new File(['x'], 'Evening rain.mp3', { type: 'audio/mpeg' })
/** A tab's stream; `end()` is the tab being closed. */
function tab() {
  const audio = new FakeTrack('audio')
  return { getAudioTracks: () => [audio], end: () => audio.emit('ended') }
}
const change = (old: FakeTrack | null, next: FakeTrack | null) =>
  music.swap(old as never, next as never)
const tracks = (...own: FakeTrack[]) => music.tracks(own as never)

beforeEach(() => {
  vi.useFakeTimers()
  mic = first = new FakeTrack('audio', null, 'mic-1')
  inCall = mic
  mixer = newMixer()
  openMeetMixer.mockReset().mockImplementation(async (_source, _start, on: MeetMixerEvents) => {
    events = on
    return mixer
  })
  openTabSound.mockReset()
  releaseTab.mockReset()
  fileSeconds.mockReset().mockResolvedValue(null)
  swap.mockReset().mockImplementation(async (old: FakeTrack | null, next: FakeTrack | null) => {
    if ((next ?? old)?.getType() === 'audio') inCall = next
  })
  scope = effectScope()
  scope.run(() => {
    music = useMeetMusic({ voice: () => mic as never, swap, speakerId: () => 'out-2' })
  })
})
afterEach(() => {
  scope.stop()
  vi.useRealTimers()
})

async function playFile(): Promise<void> {
  await music.pickFile(FILE)
  await music.start()
}

describe('starting', () => {
  it('a picked file is heard by nobody until the press', async () => {
    await music.pickFile(FILE)
    expect(music.source.value).toMatchObject({ kind: 'file', name: 'Evening rain.mp3' })
    expect(openMeetMixer).not.toHaveBeenCalled()
    expect(inCall).toBe(mic)
    expect(music.on.value).toBe(false)

    await music.start()
    expect(openMeetMixer.mock.calls[0]?.[1]).toMatchObject({ voice: mic, speakerId: 'out-2' })
    expect(inCall).toBe(mix)
    expect(music.on.value).toBe(true)
  })

  it('without a microphone the music goes alone', async () => {
    mic = null
    inCall = null
    await playFile()
    expect(inCall).toBe(mix)
    await music.stop()
    expect(inCall).toBeNull()
  })

  it('a file the browser cannot play: said so, the microphone never left the call', async () => {
    openMeetMixer.mockRejectedValue(new MeetMusicError('unreadable'))
    await playFile()
    expect(music.problem.value).toBe('unreadable')
    expect(music.on.value).toBe(false)
    expect(swap).not.toHaveBeenCalled()
  })

  it('the call refuses the mix: the microphone is put back, the mix is closed', async () => {
    swap.mockRejectedValueOnce(new Error('refused'))
    await playFile()
    await vi.waitFor(() => expect(mixer.close).toHaveBeenCalled())
    expect(swap).toHaveBeenLastCalledWith(mix, mic)
    expect(music.problem.value).toBe('failed')
    expect(music.on.value).toBe(false)
  })

  it('a second press while it opens starts nothing twice', async () => {
    await music.pickFile(FILE)
    await Promise.all([music.start(), music.start()])
    expect(openMeetMixer).toHaveBeenCalledTimes(1)
  })

  it('the microphone changed while the file was opening: the new one is mixed', async () => {
    let open: (value: unknown) => void = () => undefined
    openMeetMixer.mockReturnValue(new Promise((resolve) => (open = resolve)))
    await music.pickFile(FILE)
    const starting = music.start()
    const old = mic
    mic = new FakeTrack('audio', null, 'mic-2')
    await change(old, mic)
    open(mixer)
    await starting
    expect(mixer.setVoice).toHaveBeenCalledWith(mic)
    expect(swap).toHaveBeenLastCalledWith(mic, mix)
  })

  it('the volume and the repeat changed while it was opening: both reach the mix', async () => {
    let open: (value: unknown) => void = () => undefined
    openMeetMixer.mockReturnValue(new Promise((resolve) => (open = resolve)))
    await music.pickFile(FILE)
    const starting = music.start()
    music.setVolume(0.1)
    music.setRepeat(true)
    open(mixer)
    await starting
    expect(mixer.setVolume).toHaveBeenLastCalledWith(0.1)
    expect(mixer.setRepeat).toHaveBeenLastCalledWith(true)
  })

  it('lost while the mix was taking its place in the call: not said to be on', async () => {
    let done: () => void = () => undefined
    swap.mockReturnValueOnce(new Promise<void>((resolve) => (done = resolve)))
    await music.pickFile(FILE)
    const starting = music.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(swap).toHaveBeenCalledWith(mic, mix)
    events.lost('failed')
    done()
    await starting
    expect(music.on.value).toBe(false)
    expect(music.problem.value).toBe('failed')
    await vi.waitFor(() => expect(swap).toHaveBeenLastCalledWith(mix, mic))
  })

  it('the call closed while it was opening: the late mix is closed, not sent', async () => {
    let open: (value: unknown) => void = () => undefined
    openMeetMixer.mockReturnValue(new Promise((resolve) => (open = resolve)))
    await music.pickFile(FILE)
    const starting = music.start()
    music.close()
    open(mixer)
    await starting
    expect(mixer.close).toHaveBeenCalled()
    expect(swap).not.toHaveBeenCalled()
    expect(music.on.value).toBe(false)
  })
})

describe('the microphone and the music', () => {
  it('another microphone goes into the mix; the call keeps the mix', async () => {
    await playFile()
    const next = new FakeTrack('audio', null, 'mic-2')
    await change(mic, null)
    await change(null, next)
    expect(mixer.setVoice.mock.calls).toEqual([[null], [next]])
    expect(inCall).toBe(mix)
  })

  it('a microphone that does not mix ends the music, not the voice', async () => {
    await playFile()
    mixer.setVoice.mockImplementation(() => {
      throw new Error('sample rate')
    })
    mic = new FakeTrack('audio', null, 'mic-2')
    await change(null, mic)
    expect(inCall).toBe(mic)
    expect(music.problem.value).toBe('failed')
  })

  it('the camera is none of its business', async () => {
    const camera = new FakeTrack('video')
    await playFile()
    await change(null, camera)
    expect(swap).toHaveBeenLastCalledWith(null, camera)
  })

  it('a new entry brings the mix in the place of the microphone, and only while it is on', async () => {
    const camera = new FakeTrack('video')
    expect(tracks(first, camera)).toEqual([mic, camera])
    await playFile()
    expect(tracks(first, camera)).toEqual([mix, camera])
    await music.stop()
    expect(tracks(first, camera)).toEqual([mic, camera])
  })

  it('without music a refused microphone is told to whoever asked', async () => {
    swap.mockRejectedValueOnce(new Error('refused'))
    await expect(change(null, mic)).rejects.toThrow('refused')
  })

  it('one change of a track at a time', async () => {
    let done: () => void = () => undefined
    await playFile()
    swap.mockClear()
    swap.mockReturnValueOnce(new Promise<void>((resolve) => (done = resolve)))
    const stopping = music.stop()
    const camera = change(null, new FakeTrack('video'))
    await vi.advanceTimersByTimeAsync(0)
    expect(swap).toHaveBeenCalledTimes(1)
    done()
    await Promise.all([stopping, camera])
    expect(swap).toHaveBeenCalledTimes(2)
  })
})

describe('the mix in the place of the microphone', () => {
  it('is told before it goes in and until it is out', async () => {
    const seen: Array<[string, boolean, boolean]> = []
    swap.mockImplementation(async (_old: unknown, next: FakeTrack | null) => {
      seen.push([next === mix ? 'in' : 'out', music.mixed.value, music.on.value])
    })
    await playFile()
    expect(music.mixed.value).toBe(true)
    await music.stop()
    expect(seen).toEqual([
      ['in', true, false],
      ['out', true, false],
    ])
    expect(music.mixed.value).toBe(false)
  })

  it('started again while the old one is on its way out: stays told', async () => {
    await playFile()
    let done: () => void = () => undefined
    swap.mockReturnValueOnce(new Promise<void>((resolve) => (done = resolve)))
    const stopping = music.stop()
    const starting = music.start()
    await vi.advanceTimersByTimeAsync(0)
    done()
    await Promise.all([stopping, starting])
    expect(music.on.value).toBe(true)
    expect(music.mixed.value).toBe(true)
  })

  it('goes with the call', async () => {
    await playFile()
    music.close()
    expect(music.mixed.value).toBe(false)
  })
})

describe('stopping', () => {
  it('the microphone is back before the mix is closed; the file stays picked', async () => {
    await playFile()
    await music.stop()
    expect(inCall).toBe(mic)
    expect(swap.mock.invocationCallOrder.at(-1)).toBeLessThan(
      mixer.close.mock.invocationCallOrder[0] ?? 0,
    )
    expect(music.source.value?.kind).toBe('file')
  })

  it('the file is over: the music ends, without a trouble', async () => {
    await playFile()
    events.finished()
    await vi.waitFor(() => expect(inCall).toBe(mic))
    expect(music.on.value).toBe(false)
    expect(music.problem.value).toBeNull()
  })

  it('an event of a mixer already stopped changes nothing', async () => {
    await playFile()
    const old = events
    await music.stop()
    old.lost('failed')
    old.playing(true)
    expect(music.problem.value).toBeNull()
    expect(music.playing.value).toBe(false)
  })

  it('goes with its scope', async () => {
    await playFile()
    scope.stop()
    expect(mixer.close).toHaveBeenCalled()
  })
})

describe('a tab', () => {
  it('asked for once: a second press while the browser asks opens nothing', async () => {
    let give: (value: unknown) => void = () => undefined
    openTabSound.mockReturnValue(new Promise((resolve) => (give = resolve)))
    const picking = music.pickTab()
    await music.pickTab()
    await music.pickFile(FILE)
    expect(openTabSound).toHaveBeenCalledTimes(1)
    expect(music.source.value).toBeNull()
    give(tab())
    await picking
    expect(music.source.value?.kind).toBe('tab')
  })

  it('not started yet, and a file is picked instead: the tab is let go of', async () => {
    const stream = tab()
    openTabSound.mockResolvedValue(stream)
    await music.pickTab()
    await music.pickFile(FILE)
    expect(releaseTab).toHaveBeenCalledExactlyOnceWith(stream)
    expect(music.source.value?.kind).toBe('file')
  })

  it('silent, and a file is picked instead: the tab leaves the call', async () => {
    const stream = tab()
    openTabSound.mockResolvedValue(stream)
    await music.pickTab()
    await music.start()
    await music.pickFile(FILE)
    expect(inCall).toBe(mic)
    expect(mixer.close).toHaveBeenCalled()
    expect(releaseTab).toHaveBeenCalledWith(stream)
    expect(music.on.value).toBe(false)
    expect(music.source.value?.kind).toBe('file')
  })

  it('not given: said so, and a file can be picked', async () => {
    openTabSound.mockRejectedValue(new MeetMusicError('denied'))
    await music.pickTab()
    expect(music.problem.value).toBe('denied')
    await music.pickFile(FILE)
    expect(music.problem.value).toBeNull()
    expect(music.source.value?.kind).toBe('file')
  })

  it('closed before its music was on: forgotten and told', async () => {
    const stream = tab()
    openTabSound.mockResolvedValue(stream)
    await music.pickTab()
    stream.end()
    expect(music.source.value).toBeNull()
    expect(music.problem.value).toBe('ended')
  })

  it('closed in the middle: the voice stays in the call, the trouble is told', async () => {
    openTabSound.mockResolvedValue(tab())
    await music.pickTab()
    await music.start()
    events.lost('ended')
    await vi.waitFor(() => expect(inCall).toBe(mic))
    expect(music.problem.value).toBe('ended')
  })

  it('is let go of with the stop: the browser shows nothing shared', async () => {
    const stream = tab()
    openTabSound.mockResolvedValue(stream)
    await music.pickTab()
    await music.start()
    await music.stop()
    expect(releaseTab).toHaveBeenCalledWith(stream)
    expect(music.source.value).toBeNull()
  })

  it('given after the call was over: let go of at once', async () => {
    let give: (value: unknown) => void = () => undefined
    const stream = tab()
    openTabSound.mockReturnValue(new Promise((resolve) => (give = resolve)))
    const picking = music.pickTab()
    music.close()
    give(stream)
    await picking
    expect(releaseTab).toHaveBeenCalledWith(stream)
    expect(music.source.value).toBeNull()
  })

  it('refused after the call was over: nobody is told', async () => {
    let refuse: (why: Error) => void = () => undefined
    openTabSound.mockReturnValue(new Promise((_resolve, reject) => (refuse = reject)))
    const picking = music.pickTab()
    music.close()
    refuse(new MeetMusicError('denied'))
    await picking
    expect(music.problem.value).toBeNull()
  })

  it('given, and the call closes while the old one is taken out: let go of too', async () => {
    const [old, next] = [tab(), tab()]
    openTabSound.mockResolvedValueOnce(old).mockResolvedValueOnce(next)
    await music.pickTab()
    await music.start()
    let done: () => void = () => undefined
    swap.mockReturnValueOnce(new Promise<void>((resolve) => (done = resolve)))
    const picking = music.pickTab()
    await vi.advanceTimersByTimeAsync(0)
    expect(swap).toHaveBeenLastCalledWith(mix, mic)
    music.close()
    done()
    await picking
    expect(releaseTab.mock.calls).toEqual([[old], [next]])
    expect(music.source.value).toBeNull()
  })

  it('another one refused, then stopped: the refusal is not told as the reason', async () => {
    openTabSound.mockResolvedValueOnce(tab()).mockRejectedValueOnce(new MeetMusicError('denied'))
    await music.pickTab()
    await music.start()
    await music.pickTab()
    expect(music.on.value).toBe(true)
    expect(music.problem.value).toBe('denied')
    await music.stop()
    expect(music.problem.value).toBeNull()
  })

  it('silent for long is told, and forgotten with the first sound', async () => {
    openTabSound.mockResolvedValue(tab())
    await music.pickTab()
    await music.start()
    mixer.level.mockReturnValue(0)
    vi.advanceTimersByTime(SILENT_AFTER_MS - 200)
    expect(music.silent.value).toBe(false)
    vi.advanceTimersByTime(400)
    expect(music.silent.value).toBe(true)
    mixer.level.mockReturnValue(0.2)
    vi.advanceTimersByTime(100)
    expect(music.silent.value).toBe(false)
  })

  it('a quiet passage of a file is no trouble', async () => {
    await playFile()
    mixer.level.mockReturnValue(0)
    vi.advanceTimersByTime(SILENT_AFTER_MS * 2)
    expect(music.silent.value).toBe(false)
  })
})

it('paused, played on and routed in the mix; what the player does is shown', async () => {
  await playFile()
  expect(music.playing.value).toBe(true)
  music.pause()
  expect(mixer.pause).toHaveBeenCalledTimes(1)
  events.playing(false)
  expect(music.playing.value).toBe(false)
  music.resume()
  expect(mixer.play).toHaveBeenCalledTimes(1)
  events.playing(true)
  expect(music.playing.value).toBe(true)
  music.route('out-3')
  expect(mixer.route).toHaveBeenCalledWith('out-3')
})

it('a problem that was read is gone', async () => {
  openMeetMixer.mockRejectedValue(new MeetMusicError('unreadable'))
  await playFile()
  music.dismiss()
  expect(music.problem.value).toBeNull()
})

it('the volume and the repeat hold for a music that starts later, and reach one that plays', async () => {
  music.setVolume(0.2)
  music.setRepeat(true)
  await playFile()
  expect(openMeetMixer.mock.calls[0]?.[1]).toMatchObject({ volume: 0.2, repeat: true })
  music.setVolume(0.9)
  expect(mixer.setVolume).toHaveBeenLastCalledWith(0.9)
  music.setRepeat(false)
  expect(mixer.setRepeat).toHaveBeenLastCalledWith(false)
})

describe('how long the picked file is', () => {
  it('asked at the pick, kept with the file, forgotten with the call', async () => {
    fileSeconds.mockResolvedValue(720)
    await music.pickFile(FILE)
    await vi.waitFor(() => expect(music.seconds.value).toBe(720))
    expect(fileSeconds).toHaveBeenCalledExactlyOnceWith(FILE)
    music.close()
    expect(music.seconds.value).toBeNull()
  })

  it("an older pick's answer is not put on the newer one", async () => {
    let answer: (seconds: number) => void = () => undefined
    fileSeconds.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
    await music.pickFile(FILE)
    await music.pickFile(new File(['y'], 'Sea.mp3'))
    answer(720)
    await vi.advanceTimersByTimeAsync(0)
    expect(music.seconds.value).toBeNull()
  })
})

describe('after the music', () => {
  it('stopped: said so until something is picked or started again', async () => {
    await playFile()
    expect(music.stopped.value).toBe(false)
    await music.stop()
    expect(music.stopped.value).toBe(true)
    await music.start()
    expect(music.stopped.value).toBe(false)
    await music.stop()
    await music.pickFile(FILE)
    expect(music.stopped.value).toBe(false)
  })

  it('a new source over a music that plays is not a stopped one', async () => {
    await playFile()
    await music.pickFile(FILE)
    expect(music.stopped.value).toBe(false)
  })

  it('a music that never played was not stopped', async () => {
    openMeetMixer.mockRejectedValue(new MeetMusicError('unreadable'))
    await playFile()
    await music.stop()
    expect(music.stopped.value).toBe(false)
  })

  it('goes with the call', async () => {
    await playFile()
    await music.stop()
    music.close()
    expect(music.stopped.value).toBe(false)
  })
})

it('a silent tab is given its time again', async () => {
  openTabSound.mockResolvedValue(tab())
  await music.pickTab()
  await music.start()
  mixer.level.mockReturnValue(0)
  vi.advanceTimersByTime(SILENT_AFTER_MS)
  expect(music.silent.value).toBe(true)
  music.listen()
  expect(music.silent.value).toBe(false)
  vi.advanceTimersByTime(SILENT_AFTER_MS)
  expect(music.silent.value).toBe(true)
})
