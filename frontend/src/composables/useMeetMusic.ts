// =============================================================================
// VELO Frontend -- the host's background music in a meet call (FE-547)
// =============================================================================
//
// Stands between the person's devices (useMeetMedia) and the call
// (useMeetCall). Without music it passes every change of a track on as it is.
// With music the call holds one track, the mix (platform/meet-music.ts), and
// a change of the microphone goes into the mix instead of the call: turning
// the microphone off leaves the music, stopping the music leaves the voice.
//
// Picking a source sends nothing. A tab is let go of when the music stops; a
// file stays picked, to be played again.
// =============================================================================

import { computed, onScopeDispose, ref, shallowRef, type ComputedRef, type Ref } from 'vue'
import type { MeetTrackSwap } from '@/composables/useMeetMedia'
import type { MeetLocalTrack } from '@/platform/meet-media'
import {
  MeetMusicError,
  openMeetMixer,
  openTabSound,
  releaseTab,
  fileSeconds,
  type MeetMixer,
  type MeetMusicProblem,
  type MeetMusicSource,
} from '@/platform/meet-music'

/** How often the sound of the source is looked at. */
const METER_MS = 100
/** Quieter than this is no sound at all. */
const SILENCE = 0.001
/** A tab silent for this long is told of: its player is probably not playing. */
export const SILENT_AFTER_MS = 8_000
/** Loud enough to be heard, quiet enough to speak over. */
const FIRST_VOLUME = 0.5

/** The music as the screen sees it. */
export interface MeetMusic {
  source: Readonly<Ref<MeetMusicSource | null>>
  /** How long the picked file plays, in seconds; null: not a file, or not known. */
  seconds: Readonly<Ref<number | null>>
  /** The music was on and is not any more, and nothing was picked since. */
  stopped: Readonly<Ref<boolean>>
  /** In the call: the others hear it. */
  on: Readonly<Ref<boolean>>
  /** The mix stands in the microphone's place in the call: from just before it
   *  goes in until it is out again, so a little longer than `on`. */
  mixed: Readonly<Ref<boolean>>
  /** Starting or stopping, or the browser is asking for a tab. */
  busy: Readonly<Ref<boolean>>
  /** On, and not paused. */
  playing: Readonly<Ref<boolean>>
  /** On, but the tab gives no sound. */
  silent: ComputedRef<boolean>
  problem: Readonly<Ref<MeetMusicProblem | null>>
  /** How loud the source sounds, 0..1. */
  level: Readonly<Ref<number>>
  volume: Readonly<Ref<number>>
  repeat: Readonly<Ref<boolean>>
  pickFile: (file: File) => Promise<void>
  pickTab: () => Promise<void>
  start: () => Promise<void>
  /** Take the music out of the call; the voice stays. */
  stop: () => Promise<void>
  pause: () => void
  resume: () => void
  setVolume: (volume: number) => void
  setRepeat: (on: boolean) => void
  /** Give a silent tab its time again before it is told of. */
  listen: () => void
  route: (speakerId: string) => void
  /** The problem has been read. */
  dismiss: () => void
  /** A device changed: into the mix, or on to the call. */
  swap: MeetTrackSwap
  /** The tracks to enter a conference with, out of the devices' own. */
  tracks: (own: MeetLocalTrack[]) => MeetLocalTrack[]
  /** The call is over: stop everything and forget the source. */
  close: () => void
}

/**
 * Background music for one call. Closes with the calling scope.
 */
export function useMeetMusic(options: {
  /** The open microphone, muted or not; null while there is none. */
  voice: () => MeetLocalTrack | null
  /** Replace a track in the call. */
  swap: MeetTrackSwap
  speakerId: () => string
}): MeetMusic {
  const source = shallowRef<MeetMusicSource | null>(null)
  const seconds = ref<number | null>(null)
  const stopped = ref(false)
  const on = ref(false)
  const mixed = ref(false)
  const busy = ref(false)
  const playing = ref(false)
  const problem = ref<MeetMusicProblem | null>(null)
  const level = ref(0)
  const volume = ref(FIRST_VOLUME)
  const repeat = ref(false)
  const quietMs = ref(0)
  let mixer: MeetMixer | null = null
  let meter: ReturnType<typeof setInterval> | null = null
  /** The number of the start; a stop raises it too, and what an older one brings is thrown away. */
  let startNo = 0
  /** The number of the call; what was picked in an older one is let go of. */
  let callNo = 0

  /** One change of a track at a time: the conference loses count of two at once. */
  let last: Promise<unknown> = Promise.resolve()
  function inTurn(old: MeetLocalTrack | null, next: MeetLocalTrack | null): Promise<void> {
    const mine = last.then(() => options.swap(old, next))
    last = mine.catch(() => undefined)
    return mine
  }

  function look(): void {
    level.value = mixer?.level() ?? 0
    quietMs.value = level.value < SILENCE ? quietMs.value + METER_MS : 0
  }

  function forgetSource(): void {
    if (source.value?.kind === 'tab') {
      const { stream } = source.value
      for (const track of stream.getAudioTracks()) track.removeEventListener('ended', onTabEnd)
      releaseTab(stream)
    }
    source.value = null
    seconds.value = null
  }

  /** Everything of the music but its place in the call. */
  function silence(): MeetMixer | null {
    startNo += 1
    const old = mixer
    mixer = null
    if (meter !== null) clearInterval(meter)
    meter = null
    on.value = false
    playing.value = false
    level.value = 0
    quietMs.value = 0
    // Shared on, a tab would keep the browser's "sharing" bar over nothing.
    if (source.value?.kind === 'tab') forgetSource()
    return old
  }

  /** Give the microphone its place in the call back. The problem, if any, stays told. */
  async function takeOut(): Promise<void> {
    if (on.value) stopped.value = true
    const old = silence()
    if (!old) return
    try {
      await inTurn(old.track, options.voice())
    } catch {
      // The conference is gone or refuses: the next entry takes the microphone.
    }
    old.close()
    // Unless the next one is on its way in already.
    if (!mixer) mixed.value = false
  }

  /** The end the host wants or the file has: an older problem has nothing to say about it. */
  function stop(): Promise<void> {
    problem.value = null
    return takeOut()
  }

  function lose(why: MeetMusicProblem): void {
    problem.value = why
    void takeOut()
  }

  /** The tab was closed or taken back before its music was on; later the mixer tells. */
  function onTabEnd(): void {
    if (mixer || source.value?.kind !== 'tab') return
    forgetSource()
    problem.value = 'ended'
  }

  async function pick(open: () => Promise<MeetMusicSource> | MeetMusicSource): Promise<void> {
    if (busy.value) return
    const mine = callNo
    busy.value = true
    problem.value = null
    try {
      const picked = await open()
      // What was on is replaced, a tab let go of; the new one waits for its own press.
      await takeOut()
      // The call may have closed under the browser's question or the replacement.
      if (mine !== callNo) {
        if (picked.kind === 'tab') releaseTab(picked.stream)
        return
      }
      source.value = picked
      stopped.value = false
      seconds.value = null
      if (picked.kind === 'file') {
        // Asked aside: a file the browser cannot read is told of by the start.
        void fileSeconds(picked.file).then((length) => {
          if (source.value === picked) seconds.value = length
        })
      } else {
        for (const track of picked.stream.getAudioTracks()) {
          track.addEventListener('ended', onTabEnd)
        }
      }
    } catch (e) {
      if (mine === callNo) problem.value = e instanceof MeetMusicError ? e.problem : 'failed'
    } finally {
      busy.value = false
    }
  }

  async function start(): Promise<void> {
    const from = source.value
    if (busy.value || mixer || !from) return
    startNo += 1
    const mine = startNo
    busy.value = true
    problem.value = null
    stopped.value = false
    try {
      const voice = options.voice()
      const opened = await openMeetMixer(
        from,
        {
          voice,
          volume: volume.value,
          repeat: repeat.value,
          speakerId: options.speakerId(),
        },
        {
          playing: (now) => {
            if (mine === startNo) playing.value = now
          },
          finished: () => {
            if (mine === startNo) void stop()
          },
          lost: (why) => {
            if (mine === startNo) lose(why)
          },
        },
      )
      if (mine !== startNo) {
        opened.close()
        return
      }
      mixer = opened
      // The microphone, the volume or the repeat changed while the file was opening.
      const now = options.voice()
      if (now !== voice) opened.setVoice(now)
      opened.setVolume(volume.value)
      opened.setRepeat(repeat.value)
      playing.value = true
      mixed.value = true
      await inTurn(now, opened.track)
      if (mine !== startNo) return
      on.value = true
      meter = setInterval(look, METER_MS)
    } catch (e) {
      if (mine === startNo) lose(e instanceof MeetMusicError ? e.problem : 'failed')
    } finally {
      busy.value = false
    }
  }

  async function swap(old: MeetLocalTrack | null, next: MeetLocalTrack | null): Promise<void> {
    if (!mixer || (next ?? old)?.getType() !== 'audio') {
      await inTurn(old, next)
      return
    }
    try {
      mixer.setVoice(next)
    } catch {
      // This microphone does not mix: the voice matters more than the music.
      problem.value = 'failed'
      await takeOut()
    }
  }

  function close(): void {
    callNo += 1
    silence()?.close()
    mixed.value = false
    forgetSource()
    problem.value = null
    stopped.value = false
  }

  onScopeDispose(close)

  return {
    source,
    seconds,
    stopped,
    on,
    mixed,
    busy,
    playing,
    silent: computed(
      () => on.value && source.value?.kind === 'tab' && quietMs.value >= SILENT_AFTER_MS,
    ),
    problem,
    level,
    volume,
    repeat,
    pickFile: (file) => pick(() => ({ kind: 'file', name: file.name, file })),
    pickTab: () => pick(async () => ({ kind: 'tab', stream: await openTabSound() })),
    start,
    stop,
    pause: () => mixer?.pause(),
    resume: () => mixer?.play(),
    setVolume: (next) => {
      volume.value = next
      mixer?.setVolume(next)
    },
    setRepeat: (next) => {
      repeat.value = next
      mixer?.setRepeat(next)
    },
    listen: () => {
      quietMs.value = 0
    },
    route: (id) => mixer?.route(id),
    dismiss: () => {
      problem.value = null
    },
    swap,
    tracks: (own) =>
      mixer ? [mixer.track, ...own.filter((track) => track.getType() !== 'audio')] : own,
    close,
  }
}
