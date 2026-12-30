// What of the host's music reaches the others: one answer for the panel and for
// the card under the header (FE-560), so that the two never tell different things.

import type { MeetMusic } from '@/composables/useMeetMusic'

/**
 * `live`, or why the others get nothing of a source that is on. The checks go in
 * the order of telling: a broken call outweighs a silent tab, a pause, a zero.
 *
 * `heard` is false while the call itself is broken: the music plays on the
 * host's device, and nobody receives it.
 */
export function musicSound(
  music: MeetMusic,
  heard: boolean,
): 'unheard' | 'silent' | 'paused' | 'muted' | 'live' {
  if (!heard) return 'unheard'
  if (music.silent.value) return 'silent'
  if (!music.playing.value) return 'paused'
  return music.volume.value === 0 ? 'muted' : 'live'
}

/** How loud what goes to the others is, 0..1: the source as loud as the host made it. */
export function musicLoudness(music: MeetMusic): number {
  return Math.sqrt(music.level.value) * music.volume.value
}
