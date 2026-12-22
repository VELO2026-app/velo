// =============================================================================
// VELO Frontend -- the platforms of the meetings, as the admin sees them (FE-448)
// =============================================================================
//
// The server's rule in two pure functions (backend practices/meeting_platform.py):
// one list, "meet, then Zoom", read from the instance's start on, without the
// platforms whose option is off.
// =============================================================================

import type { MeetingPlatformChange, MeetingPlatformState } from '@/api/types'

/** One platform of the meetings; `meet` is the service on Jitsi. */
export type MeetingPlatform = MeetingPlatformState['start']

/** Whether the scheduled meetings go with a change of the platform. */
export type MeetingPlatformScope = NonNullable<MeetingPlatformChange['scope']>

/** The list, in the server's order. */
export const MEETING_PLATFORMS: readonly MeetingPlatform[] = ['meet', 'zoom']

/**
 * The platform a new meeting is made on.
 *
 * @param start - where the instance's list starts
 * @param on - the platforms whose option is on
 * @returns null when none is left from the start on: no meeting is made
 */
export function platformInUse(
  start: MeetingPlatform,
  on: readonly MeetingPlatform[],
): MeetingPlatform | null {
  const list = MEETING_PLATFORMS.slice(MEETING_PLATFORMS.indexOf(start))
  return list.find((platform) => on.includes(platform)) ?? null
}

/** How many scheduled meetings are not on `platform`: the ones a change to it could move. */
export function scheduledElsewhere(state: MeetingPlatformState, platform: MeetingPlatform): number {
  return MEETING_PLATFORMS.filter((other) => other !== platform).reduce(
    (sum, other) => sum + state.scheduled[other],
    0,
  )
}
