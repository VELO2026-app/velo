// =============================================================================
// VELO Frontend -- Zoom entry state of a list row (T21-1, PROMPT №541;
// A4 V2, PROMPT №572; T-35; Standalone F4)
// =============================================================================
//
// WHAT THIS USED TO BE. utils/zoomLink.ts chose between Zoom URLs (T21-1),
// then -- after T-35 removed the manual rung -- named the state of the ONE
// personal link a list row carried. Standalone F4 removed the link itself:
// nobody is sent to a Zoom URL any more. The person enters on the practice
// screen through the Meeting SDK, and a list row only needs to know WHETHER
// he can, to enable its «Zoom» button. Hence the new name: there is no link
// here to name.
//
// THE REAL DECISION LIVES ON THE SERVER: GET /practices/{id}/entry
// (meet/entry.py's resolve_entry, Zoom's resolve_zoom_entry beneath it) is
// what the practice screen asks,
// and POST .../zoom/sdk-join is what actually lets a person in. This helper
// never lets anybody in; it only keeps a list button honest.
//
// States:
//   1. ready   -- the row can be entered: a student's own registrant has an
//      entry token (BookingWithPracticeResponse.zoom_registrant_ready); for
//      the master's own practice, the meeting is ACTIVE.
//   2. unavailable -- not ready and the registrant's personal link will NOT
//      come (FE-91, BookingWithPracticeResponse.zoom_registrant_link_
//      unavailable -- backend zoom/service.py's link_unavailable_reason, the
//      same predicate the resolver answers kind:'unavailable' from): the
//      registrant exhausted its retries or Zoom answered without a link, and
//      nothing retries it. The meeting itself EXISTS (the backend only sets
//      the flag for a registrant of an ACTIVE meeting) -- so this is neither
//      'failed' («the meeting was not created») nor 'pending' («the link may
//      still come»). Waiting is pointless; the row says so.
//   3. failed  -- not ready and the meeting is PERMANENTLY failed
//      (ZoomMeetingStatus.create_failed): waiting is pointless until the
//      master retries. Kept distinct from 4 by A4 V2 -- create_failed is
//      routine (series children are created in the background), and before
//      that both rendered the same "still preparing" spinner forever.
//   4. pending -- not ready yet, meeting still pending_creation (or no
//      ZoomMeeting row at all): an honest "being prepared".
// =============================================================================

import type { BookingWithPracticeResponse } from '@/api/types'
import { t } from '@/locales'

/**
 * Whether a list row's Zoom entry is ready, still being prepared, permanently
 * failed, or known never to become ready (the personal link will not come).
 */
export type ZoomEntryStateKind = 'ready' | 'pending' | 'failed' | 'unavailable'

/** Name the Zoom entry state of one list row.
 *
 * @param ready - Whether the row can be entered (see the header for what that
 *  means per role). Anything but `true` -- false, undefined (a fixture
 *  without the field), null -- is not ready.
 *
 * @param linkUnavailable - BookingWithPracticeResponse.zoom_registrant_link_
 *  unavailable verbatim -- `true` means this registrant's personal link will
 *  never arrive, which names the row 'unavailable' (FE-91). Only `true`
 *  counts; false/undefined/null (a fixture without the field, or the master's
 *  practice rows, which carry no personal registrant) leave the outcome as it
 *  was.
 *
 * @param meetingStatus - PracticeResponse/PracticeSummary's
 *  zoom_meeting_status verbatim -- 'create_failed' is the only value that
 *  changes the outcome of a not-ready row (`-> 'failed'`). Every other
 *  value, including undefined/null, falls through to 'pending'. The server
 *  never sets the flag on a create_failed meeting (the flag's query joins on
 *  an ACTIVE meeting), so the two branches cannot both fire for one real row.
 */
export function zoomEntryState(
  ready: boolean | null | undefined,
  meetingStatus?: string | null,
  linkUnavailable?: boolean | null,
): ZoomEntryStateKind {
  if (ready === true) return 'ready'
  if (linkUnavailable === true) return 'unavailable'
  if (meetingStatus === 'create_failed') return 'failed'
  return 'pending'
}

/**
 * The practice's meeting is on meet (FE-505). Its row carries Zoom's facts
 * only, and they say nothing about it: the way in is open, and the practice
 * screen tells whatever the server answers there.
 */
export function onMeet(p: { meeting_platform?: 'zoom' | 'meet' | null }): boolean {
  return p.meeting_platform === 'meet'
}

/**
 * The practice went to Zoom in place of meet (BE-372, BE-407). The one place
 * that reads it: BE-413 will tell a move from a meeting made in Zoom at once.
 */
export function wentToZoom(p: {
  meeting_platform?: 'zoom' | 'meet' | null
  meeting_fallback?: boolean | undefined
}): boolean {
  return p.meeting_platform === 'zoom' && p.meeting_fallback === true
}

/**
 * Name the Zoom entry state of the viewer's own booking. The dashboard card
 * and the practice screen read the same three fields through it, so they
 * cannot disagree about one booking.
 *
 * No per-click round trip: the flags arrive with the booking from
 * GET /bookings/me(/upcoming). T-35: neither surface calls the resolve
 * endpoint -- every row here is a live booking of this very user, and the
 * screen «Zoom» opens asks the server itself.
 *
 * A practice moved to Zoom is open even before Zoom has registered the person
 * (FE-505): the session is under way, this row is not asked about again by
 * itself, and the practice screen is, every few seconds.
 */
export function bookingZoomEntryState(b: BookingWithPracticeResponse): ZoomEntryStateKind {
  if (onMeet(b.practice)) return 'ready'
  const state = zoomEntryState(
    b.zoom_registrant_ready,
    b.practice.zoom_meeting_status,
    b.zoom_registrant_link_unavailable,
  )
  return state === 'pending' && wentToZoom(b.practice) ? 'ready' : state
}

/** The word on the booking's way in: «Zoom» only for a practice that was always there. */
export function bookingEntryLabel(b: BookingWithPracticeResponse): string {
  return onMeet(b.practice) || wentToZoom(b.practice) ? t('user.screens.practiceLive.join') : 'Zoom'
}
