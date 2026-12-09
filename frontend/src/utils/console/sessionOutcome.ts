// =============================================================================
// VELO Frontend -- the outcome of a booking's session, as the console words it (FE-358)
// =============================================================================
//
// The backend decides every outcome (BE-245): the system when a practice ends
// or a booking is cancelled, an administrator when they correct it. This file
// holds only what the screen needs to show one and to offer the four an
// administrator may set: a tone per outcome and a guard for the string the
// roster carries. Whether a session is charged for is the backend's rule and
// is not worked out here.
// =============================================================================

import type { AdminRosterEntry, CorrectOutcomeRequest } from '@/api/types'
import type { ConsoleTone } from '@/utils/console/tone'

/** An outcome the screen has a word for, and an administrator may set. */
export type SessionOutcome = CorrectOutcomeRequest['outcome']

/** The tone of each outcome; its keys are the outcomes the screen knows. */
export const OUTCOME_TONES = {
  attended: 'success',
  late_cancel: 'warning',
  no_show: 'error',
  not_billable: 'muted',
} as const satisfies Record<SessionOutcome, ConsoleTone>

/** The outcomes in the order the correction offers them. */
export const SESSION_OUTCOMES = Object.keys(OUTCOME_TONES) as SessionOutcome[]

/**
 * Whether the screen has a word for an outcome the API sent (a newer backend
 * can send one it has not).
 *
 * @param value - the outcome as the API sent it
 */
export function isSessionOutcome(value: string): value is SessionOutcome {
  return Object.hasOwn(OUTCOME_TONES, value)
}

/**
 * Whether any booking of a roster has an outcome. A practice still ahead, or
 * one whose outcomes are not decided yet, has none: its roster shows no
 * outcome column.
 *
 * @param roster - the bookings of one practice, as the API sends them
 */
export function rosterHasOutcomes(roster: readonly AdminRosterEntry[]): boolean {
  // `!= null`: an answer that predates BE-245 has no such field at all.
  return roster.some((entry) => entry.outcome != null)
}
