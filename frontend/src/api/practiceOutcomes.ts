// =============================================================================
// VELO Frontend -- the outcomes of a finished practice's bookings (FE-358)
// =============================================================================
//
// PROPOSED CONTRACT, NOT AN EXISTING API. `GET /admin/practices/{id}` answers
// with live bookings only: no cancelled ones, no outcome, no billing flag. The
// types below are the frontend's proposal and are not part of generated.ts.
// When the backend ships it, the practice answer carries these fields, the two
// functions become HTTP requests and the screen stays as it is.
//
// Until then only a demo build answers (VITE_FINANCE_DEMO=true at build time):
// invented participants from a lazy module that a normal build does not
// contain. The outcome, the billing flag and the counts arrive ready; a screen
// shows them and decides none of them.
// =============================================================================

/** What became of one booking, in the order the screen offers them. */
export const BOOKING_OUTCOMES = ['attended', 'late_cancel', 'no_show', 'cancelled_in_time'] as const

/** What became of one booking of a finished practice. */
export type BookingOutcome = (typeof BOOKING_OUTCOMES)[number]

/** An administrator's correction of an outcome, as recorded. */
export interface OutcomeOverride {
  /** Who corrected it. */
  by_name: string
  /** When, ISO 8601. */
  at: string
  /** Why, as the administrator wrote it. */
  reason: string
}

/** One booking of a finished practice, cancelled ones included. */
export interface PracticeOutcomeEntry {
  booking_id: string
  user_id: string
  name: string
  username: string | null
  avatar_url: string | null
  /** A company's employee or a private client. */
  segment: 'b2b' | 'b2c'
  /** The company of a b2b booking. */
  company_name: string | null
  outcome: BookingOutcome
  /** Whether the session is charged for. */
  billable: boolean
  /** How long before the start the booking was cancelled; null -- it was not. */
  cancel_notice_minutes: number | null
  /** The last manual correction; null -- the outcome is the automatic one. */
  override: OutcomeOverride | null
}

/** How many bookings ended each way, and how many are charged for. */
export type PracticeOutcomeCounts = Record<BookingOutcome | 'billable', number>

/** The bookings of one finished practice with what became of each. */
export interface PracticeOutcomes {
  roster: PracticeOutcomeEntry[]
  outcome_counts: PracticeOutcomeCounts
  /** A cancellation closer to the start than this is a late one. */
  late_cancel_threshold_hours: number
}

/** A manual correction: the new outcome and the reason for it. */
export interface OutcomeCorrection {
  outcome: BookingOutcome
  reason: string
}

const NO_SOURCE = 'practice outcomes: this build has no data source'

/**
 * The outcomes of a finished practice.
 *
 * @param practiceId - the practice
 * @returns the outcomes; a normal build has no source and rejects (its screen
 *   never asks)
 */
export async function getPracticeOutcomes(practiceId: string): Promise<PracticeOutcomes> {
  // The literal guards the import: a normal build drops the demo chunk.
  if (__FINANCE_DEMO__) {
    const { demoPracticeOutcomes } =
      await import('@/components/console/content/practiceOutcomesDemo')
    return demoPracticeOutcomes(practiceId)
  }
  throw new Error(NO_SOURCE)
}

/**
 * Correct the outcome of one booking.
 *
 * @param practiceId - the practice
 * @param bookingId - the booking to correct
 * @param correction - the new outcome and the reason
 * @returns the booking as it is now; a normal build rejects
 */
export async function setPracticeOutcome(
  practiceId: string,
  bookingId: string,
  correction: OutcomeCorrection,
): Promise<PracticeOutcomeEntry> {
  if (__FINANCE_DEMO__) {
    const { demoCorrectOutcome } = await import('@/components/console/content/practiceOutcomesDemo')
    return demoCorrectOutcome(practiceId, bookingId, correction)
  }
  throw new Error(NO_SOURCE)
}
