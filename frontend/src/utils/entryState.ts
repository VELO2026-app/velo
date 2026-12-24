// =============================================================================
// VELO Frontend -- the way into the call, as a list row shows it (BE-422)
// =============================================================================
//
// The server says one word about every meeting (`entry_state`), whatever
// service holds it: on a booking -- of this person's own way in, on a
// practice -- of its meeting. This file adds the one thing the word does not
// know (below) and lets nobody in: the practice screen asks for the entry
// itself (GET /practices/{id}/entry).
//
//   ready       -- can be entered;
//   pending     -- being made: the meeting, or this person's place in it;
//   failed      -- was not made; its master can ask again;
//   no_place    -- no service had a place for it; its master alone is told;
//   unavailable -- made, and there is no way in; waiting changes nothing;
//   none        -- the practice has no call.
// =============================================================================

import type { BookingWithPracticeResponse, PracticeResponse } from '@/api/types'

/** The word of a booking. */
export type BookingEntryState = BookingWithPracticeResponse['entry_state']
/** The word of a practice, as its own master gets it. */
export type EntryState = NonNullable<PracticeResponse['entry_state']>

/** The practice went on to another service (its master moved it). */
export function meetingMoved(p: { meeting_fallback?: boolean | undefined }): boolean {
  return p.meeting_fallback === true
}

/**
 * The state of the viewer's own booking. The dashboard card and the practice
 * screen read it here, so they cannot disagree about one booking.
 *
 * A moved practice is open even before the new service knows the person
 * (FE-505): the session is under way, this row is not asked about again by
 * itself, and the practice screen is, every few seconds.
 */
export function bookingEntryState(b: BookingWithPracticeResponse): BookingEntryState {
  return b.entry_state === 'pending' && meetingMoved(b.practice) ? 'ready' : b.entry_state
}
