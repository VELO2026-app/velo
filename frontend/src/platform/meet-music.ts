// =============================================================================
// VELO Frontend -- background music of a meet call (FE-547)
// =============================================================================
//
// The host plays a file of theirs, or the sound of another browser tab, to
// everybody in the call.
//
// ONE SOUND PER PERSON. The conference takes a single audio track from each
// person (the library refuses a second one), so the music cannot travel beside
// the voice. It is mixed with it here, on the host's device, and the mix goes
// into the call in the microphone's place. Nothing of the server is involved,
// and whoever comes in the middle hears what everybody hears.
//
// The microphone's own mute stays where it was: a muted microphone gives the
// mix silence, and the music goes on. The browser's noise suppression works on
// the microphone before the mix, so it never touches the music.
//
// THE MIX CARRIES THE VOICE TOO. When the browser stops the page's sound (a
// phone call, another app) and does not give it back, `onLost` says so, and
// the owner puts the bare microphone back into the call.
// =============================================================================

import { isDocumentHidden, offDocumentEvent, onDocumentEvent } from './dom'
import { host } from './host'
import { platform } from './index'
import { loadMeetLibrary } from './meet-lib'
import type { MeetLocalTrack } from './meet-media'

/** What the host picked. Nobody hears it until a mixer plays it. */
export type MeetMusicSource =
  { kind: 'file'; name: string; file: File } | { kind: 'tab'; stream: MediaStream }

/**
 * Why there is no music. 'denied': the tab was not given. 'noSound': something
 * without a tab's sound was given. 'unreadable': the browser cannot play the
 * file. 'ended': the tab stopped being shared. 'failed': anything else.
 */
export type MeetMusicProblem = 'denied' | 'noSound' | 'unreadable' | 'ended' | 'failed'

/** The music did not start. */
export class MeetMusicError extends Error {
  constructor(readonly problem: MeetMusicProblem) {
    super(`meet music: ${problem}`)
    this.name = 'MeetMusicError'
  }
}

/** The options of Chromium the DOM types do not know. */
interface TabCaptureOptions extends DisplayMediaStreamOptions {
  audio: MediaTrackConstraints & { suppressLocalAudioPlayback: boolean }
  selfBrowserSurface: 'exclude'
  systemAudio: 'exclude'
  monitorTypeSurfaces: 'exclude'
  surfaceSwitching: 'exclude'
}

/**
 * Whether the sound of another tab can be had here: Chromium on a computer,
 * outside Telegram. Safari and Firefox share a picture without its sound, a
 * phone shares nothing.
 */
export function canShareTabSound(): boolean {
  const navigator = host.navigator as Navigator & { userAgentData?: { mobile: boolean } }
  return (
    platform.name === 'standalone' &&
    navigator.userAgentData?.mobile === false &&
    typeof (navigator.mediaDevices as Partial<MediaDevices> | undefined)?.getDisplayMedia ===
      'function'
  )
}

/** How long a file plays, in seconds; null: the browser cannot tell. Only its
 *  header is read, nothing is played. */
export function fileSeconds(file: File): Promise<number | null> {
  return new Promise((resolve) => {
    const probe = new host.Audio()
    const url = URL.createObjectURL(file)
    const done = (seconds: number | null): void => {
      probe.onloadedmetadata = null
      probe.onerror = null
      probe.removeAttribute('src')
      URL.revokeObjectURL(url)
      resolve(seconds)
    }
    probe.preload = 'metadata'
    probe.onloadedmetadata = () => done(Number.isFinite(probe.duration) ? probe.duration : null)
    probe.onerror = () => done(null)
    probe.src = url
  })
}

/** Let go of a tab: the browser takes its "sharing" bar away. */
export function releaseTab(stream: MediaStream): void {
  for (const track of stream.getTracks()) track.stop()
}

/**
 * Ask the browser for the sound of another tab. Call from a press. Its picture
 * comes along and is dropped at once: nothing of the screen gets into the call.
 *
 * @throws MeetMusicError - 'denied' or 'noSound'.
 */
export async function openTabSound(): Promise<MediaStream> {
  let stream: MediaStream
  try {
    const options: TabCaptureOptions = {
      video: { displaySurface: 'browser' },
      // The browser's treatment of speech spoils music; the host goes on hearing the tab itself.
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        suppressLocalAudioPlayback: false,
      },
      // This very tab plays the call: shared, it would come back as an echo.
      selfBrowserSurface: 'exclude',
      systemAudio: 'exclude',
      monitorTypeSurfaces: 'exclude',
      surfaceSwitching: 'exclude',
    }
    stream = await host.navigator.mediaDevices.getDisplayMedia(options)
  } catch {
    throw new MeetMusicError('denied')
  }
  const picture = stream.getVideoTracks()
  // A window or a screen may bring the sound of the whole computer, the call included.
  const isTab = picture.every((track) => track.getSettings().displaySurface === 'browser')
  if (!isTab || stream.getAudioTracks().length === 0) {
    releaseTab(stream)
    throw new MeetMusicError('noSound')
  }
  for (const track of picture) track.stop()
  return stream
}

/** What a mixer tells its owner. */
export interface MeetMixerEvents {
  /** The file plays or stands, whoever stopped it (the system may). */
  playing: (on: boolean) => void
  /** The file is over. */
  finished: () => void
  /** The music cannot go on; the voice needs its bare microphone back. */
  lost: (problem: MeetMusicProblem) => void
}

/** The voice and the music as one track of the call. */
export interface MeetMixer {
  readonly track: MeetLocalTrack
  /** The microphone to mix in; null while there is none. */
  setVoice: (mic: MeetLocalTrack | null) => void
  /** How loud the music is, 0..1; the voice is not touched. */
  setVolume: (volume: number) => void
  setRepeat: (on: boolean) => void
  /** Only a file: a tab is played and paused in the tab. */
  play: () => void
  pause: () => void
  /** The output the host listens through. */
  route: (speakerId: string) => void
  /** How loud the source sounds right now, 0..1, whatever the volume. */
  level: () => number
  close: () => void
}

/** The browser stopped the page's sound; after this long it is not coming back by itself. */
const WAKE_LIMIT_MS = 3000

/**
 * Start the source and mix the microphone into it. Call from a press: without
 * one the browser gives no sound. The mix is not in the call yet.
 *
 * @throws MeetMusicError - 'unreadable' or 'failed'; everything is closed again.
 */
export async function openMeetMixer(
  source: MeetMusicSource,
  start: { voice: MeetLocalTrack | null; volume: number; repeat: boolean; speakerId: string },
  events: MeetMixerEvents,
): Promise<MeetMixer> {
  if (!host.AudioContext) throw new MeetMusicError('failed')
  const context = new host.AudioContext()
  const out = context.createMediaStreamDestination()
  const music = context.createGain()
  const meter = context.createAnalyser()
  meter.fftSize = 1024
  const samples = new Float32Array(meter.fftSize)
  music.connect(out)

  let closed = false
  let voice: MediaStreamAudioSourceNode | null = null
  let track: MeetLocalTrack | null = null
  let element: HTMLAudioElement | null = null
  let url: string | null = null
  let wakeTimer: ReturnType<typeof setTimeout> | null = null
  const tabTrack = source.kind === 'tab' ? source.stream.getAudioTracks()[0] : undefined

  function settleWake(): void {
    if (wakeTimer !== null) clearTimeout(wakeTimer)
    wakeTimer = null
  }

  /** The browser stopped the sound of the page: ask for it back, and give up in a while. */
  function wake(): void {
    if (closed || context.state === 'running') {
      settleWake()
      return
    }
    void context.resume().catch(() => undefined)
    // Behind another app nothing can be done; coming back starts the count.
    if (isDocumentHidden()) settleWake()
    else {
      wakeTimer ??= setTimeout(() => {
        wakeTimer = null
        if (!closed && context.state !== 'running') events.lost('failed')
      }, WAKE_LIMIT_MS)
    }
  }

  const onTabEnd = (): void => events.lost('ended')

  function close(): void {
    if (closed) return
    closed = true
    settleWake()
    offDocumentEvent('visibilitychange', wake)
    context.removeEventListener('statechange', wake)
    tabTrack?.removeEventListener('ended', onTabEnd)
    if (element) {
      element.pause()
      element.removeAttribute('src')
      element.load()
    }
    if (url) URL.revokeObjectURL(url)
    void track?.dispose().catch(() => undefined)
    void context.close().catch(() => undefined)
  }

  function setVoice(mic: MeetLocalTrack | null): void {
    voice?.disconnect()
    voice = null
    if (!mic || closed) return
    voice = context.createMediaStreamSource(mic.getOriginalStream())
    voice.connect(out)
  }

  function setVolume(volume: number): void {
    // Loudness is heard as a curve: half of the slider sounds like half.
    music.gain.value = volume * volume
  }

  function route(speakerId: string): void {
    // Chromium only; elsewhere the system's output is used.
    const sink: AudioContext & { setSinkId?: (id: string) => Promise<void> } = context
    void sink.setSinkId?.(speakerId === 'default' ? '' : speakerId).catch(() => undefined)
  }

  try {
    setVolume(start.volume)
    if (source.kind === 'file') {
      const player = new host.Audio()
      element = player
      url = URL.createObjectURL(source.file)
      player.src = url
      player.loop = start.repeat
      const input = context.createMediaElementSource(player)
      input.connect(meter)
      input.connect(music)
      // The host hears what the others hear; a tab is heard from the tab.
      music.connect(context.destination)
      route(start.speakerId)
      await player.play().catch((e: unknown) => {
        const unreadable = e instanceof Error && e.name === 'NotSupportedError'
        throw new MeetMusicError(unreadable ? 'unreadable' : 'failed')
      })
      player.addEventListener('play', () => !closed && events.playing(true))
      player.addEventListener('pause', () => {
        // The end of the file is a pause too, told by `ended`.
        if (!closed && !player.ended) events.playing(false)
      })
      player.addEventListener('ended', () => !closed && events.finished())
      player.addEventListener('error', () => !closed && events.lost('unreadable'))
    } else {
      if (tabTrack?.readyState !== 'live') throw new MeetMusicError('ended')
      tabTrack.addEventListener('ended', onTabEnd)
      const input = context.createMediaStreamSource(source.stream)
      input.connect(meter)
      input.connect(music)
    }
    setVoice(start.voice)
    const lib = await loadMeetLibrary()
    const [made] = lib.createLocalTracksFromMediaStreams([
      { stream: out.stream, mediaType: 'audio' },
    ])
    if (!made) throw new MeetMusicError('failed')
    track = made
    context.addEventListener('statechange', wake)
    onDocumentEvent('visibilitychange', wake)
    wake()
  } catch (e) {
    close()
    throw e instanceof MeetMusicError ? e : new MeetMusicError('failed')
  }

  return {
    track,
    setVoice,
    setVolume,
    setRepeat: (on) => {
      if (element) element.loop = on
    },
    play: () => void element?.play().catch(() => undefined),
    pause: () => element?.pause(),
    route,
    level: () => {
      if (closed) return 0
      meter.getFloatTimeDomainData(samples)
      return Math.min(
        1,
        samples.reduce((most, one) => Math.max(most, Math.abs(one)), 0),
      )
    },
    close,
  }
}
