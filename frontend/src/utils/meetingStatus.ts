// =============================================================================
// VELO Frontend -- how a meeting's status reads in the console (FE-262, BE-422)
// =============================================================================
//
// `status` of each meeting of GET /admin/practices/{id}/attendance: a tone per
// status; the words live in the console's catalogs. A status not listed here
// is shown as it came, in the quiet tone.
// =============================================================================

/**
 * The tone of each status: made is good; not made -- a failed creation, no
 * place at any service -- is bad; still to be made, or not the practice's any
 * more, is quiet.
 */
export const MEETING_TONES = {
  active: 'success',
  pending_creation: 'muted',
  create_failed: 'error',
  no_place: 'error',
  cancelled: 'muted',
  replaced: 'muted',
  moved: 'muted',
} as const

/** A status the console has a tone and a word for. */
export type MeetingStatus = keyof typeof MEETING_TONES

/** Whether a status string is one of the known ones. */
export function isMeetingStatus(status: string): status is MeetingStatus {
  return Object.hasOwn(MEETING_TONES, status)
}
