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

/** The choice being sent (`asked`: a change sent without one); null while there is none. */
export type MeetingPlatformSending = MeetingPlatformScope | 'asked' | null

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

/**
 * Whether the state after a change is what the admin chose.
 *
 * @remarks
 * An answer 200 does not say it: when the start was already `platform` (another
 * admin's switch, or an earlier try whose answer was lost) the server changes
 * nothing, whatever the scope. A move that began queues every scheduled
 * meeting of the other platform in the same transaction, so fewer queued than
 * scheduled means none was started for this choice.
 *
 * @param state - the state the server answered
 * @param platform - the platform chosen
 * @param scope - the choice about the scheduled meetings; none when it was not asked
 */
export function choiceApplied(
  state: MeetingPlatformState,
  platform: MeetingPlatform,
  scope: MeetingPlatformScope | undefined,
): boolean {
  if (state.start !== platform) return false
  return scope === 'new_and_scheduled'
    ? state.transferring >= scheduledElsewhere(state, platform)
    : state.transferring === 0
}
