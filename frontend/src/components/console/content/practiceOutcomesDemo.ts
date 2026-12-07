// =============================================================================
// VELO Frontend -- invented bookings of the practice outcomes demo (FE-358)
// =============================================================================
//
// DEMO ONLY. Reached from api/practiceOutcomes.ts behind the __FINANCE_DEMO__
// literal, so a normal build does not carry this file. It stands in for the
// backend: it owns the billing flags and the counts, the way the real API
// will, and keeps the corrections until the page reloads. The people and the
// company are invented; every finished practice shows the same ones. Delete
// this file when the API ships.
// =============================================================================

import type {
  BookingOutcome,
  OutcomeCorrection,
  OutcomeOverride,
  PracticeOutcomeEntry,
  PracticeOutcomes,
} from '@/api/practiceOutcomes'

const COMPANY = 'Northwind'

/** Name, handle, company, outcome, minutes between a cancellation and the start. */
type Seed = readonly [string, string, string | null, BookingOutcome, number | null]

const PEOPLE: readonly Seed[] = [
  ['Kseniia Morozova', 'ksenia_m', null, 'attended', null],
  ['Pavlo Volkov', 'pvolkov', COMPANY, 'late_cancel', 190],
  ['Yuliia Tytova', 'yulia_t', null, 'attended', null],
  ['Mykyta Bilov', 'nbelov', null, 'no_show', null],
  ['Iryna Zhukova', 'irina_zh', COMPANY, 'late_cancel', 680],
  ['Roman Akulov', 'roman_a', null, 'cancelled_in_time', 3180],
  ['Liliia Karpova', 'lily_k', COMPANY, 'attended', null],
]

const BILLABLE: Record<BookingOutcome, boolean> = {
  attended: true,
  late_cancel: true,
  no_show: true,
  cancelled_in_time: false,
}

type Correction = { outcome: BookingOutcome; by: OutcomeOverride }

/** The corrections made on this page, by practice id and then by booking id. */
const corrections = new Map<string, Map<string, Correction>>()

function entries(practiceId: string): PracticeOutcomeEntry[] {
  const corrected = corrections.get(practiceId)
  return PEOPLE.map(([name, username, company, seeded, notice], i) => {
    const bookingId = `demo-booking-${i + 1}`
    const correction = corrected?.get(bookingId)
    const outcome = correction?.outcome ?? seeded
    const cancelled = outcome === 'late_cancel' || outcome === 'cancelled_in_time'
    return {
      booking_id: bookingId,
      user_id: `demo-user-${i + 1}`,
      name,
      username,
      avatar_url: null,
      segment: company === null ? 'b2c' : 'b2b',
      company_name: company,
      outcome,
      billable: BILLABLE[outcome],
      // A booking corrected to a visit is no longer shown as cancelled.
      cancel_notice_minutes: cancelled ? notice : null,
      override: correction?.by ?? null,
    }
  })
}

/**
 * The invented outcomes of a finished practice.
 *
 * @param practiceId - the practice; only the corrections differ between them
 */
export function demoPracticeOutcomes(practiceId: string): PracticeOutcomes {
  const roster = entries(practiceId)
  const count = (outcome: BookingOutcome): number =>
    roster.filter((entry) => entry.outcome === outcome).length
  return {
    roster,
    outcome_counts: {
      attended: count('attended'),
      late_cancel: count('late_cancel'),
      no_show: count('no_show'),
      cancelled_in_time: count('cancelled_in_time'),
      billable: roster.filter((entry) => entry.billable).length,
    },
    late_cancel_threshold_hours: 24,
  }
}

/**
 * Record a correction of an invented booking.
 *
 * @param practiceId - the practice
 * @param bookingId - one of the invented bookings
 * @param correction - the new outcome and the reason
 */
export function demoCorrectOutcome(
  practiceId: string,
  bookingId: string,
  correction: OutcomeCorrection,
): PracticeOutcomeEntry {
  if (!entries(practiceId).some((entry) => entry.booking_id === bookingId))
    throw new Error(`practice outcomes demo: no booking ${bookingId}`)
  const corrected = corrections.get(practiceId) ?? new Map<string, Correction>()
  corrected.set(bookingId, {
    outcome: correction.outcome,
    by: { by_name: 'Demo admin', at: new Date().toISOString(), reason: correction.reason },
  })
  corrections.set(practiceId, corrected)
  // Found above, and the list is built from the same seeds.
  return entries(practiceId).find((entry) => entry.booking_id === bookingId) as PracticeOutcomeEntry
}
