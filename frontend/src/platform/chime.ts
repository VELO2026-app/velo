// =============================================================================
// VELO Frontend -- chime (FE-517)
// =============================================================================
//
// A short signal made by the browser itself, with no sound file. A browser lets
// a page make sound only after a press, so `arm` is called from the press that
// starts the wait and `ring` later. Best effort: where there is no Web Audio,
// or the device is silenced, nothing is heard -- the caller also shows the end.
// =============================================================================

import { host } from './host'

/** A signal that can be played once a press has allowed it. */
export interface Chime {
  /** Call from a press. `speakerId`: the output the person chose, if any. */
  arm(speakerId: string): void
  /** Another output, chosen after `arm`; before it there is nothing to move. */
  route(speakerId: string): void
  ring(): void
  close(): void
}

/** Three notes, this far apart, seconds. */
const NOTES = 3
const APART = 0.6
const LENGTH = 0.4

/** A chime of its own: nothing is opened until `arm`. */
export function createChime(): Chime {
  let context: AudioContext | null = null

  function wake(): void {
    void context?.resume().catch(() => undefined)
  }

  function route(speakerId: string): void {
    // Chromium only; elsewhere the system's output is used.
    const sink: (AudioContext & { setSinkId?: (id: string) => Promise<void> }) | null = context
    void sink?.setSinkId?.(speakerId === 'default' ? '' : speakerId).catch(() => undefined)
  }

  return {
    arm(speakerId) {
      if (!host.AudioContext) return
      context ??= new host.AudioContext()
      wake()
      route(speakerId)
    },
    route,
    ring() {
      if (!context) return
      wake()
      for (let i = 0; i < NOTES; i++) {
        const at = context.currentTime + i * APART
        const tone = context.createOscillator()
        const level = context.createGain()
        tone.frequency.value = 880
        // Faded in and out: a tone cut at full level clicks.
        level.gain.setValueAtTime(0.0001, at)
        level.gain.exponentialRampToValueAtTime(0.5, at + 0.02)
        level.gain.exponentialRampToValueAtTime(0.0001, at + LENGTH)
        tone.connect(level).connect(context.destination)
        tone.start(at)
        tone.stop(at + LENGTH)
      }
    },
    close() {
      void context?.close().catch(() => undefined)
      context = null
    },
  }
}
