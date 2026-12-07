// =============================================================================
// VELO Frontend -- invented cancelled bookings (FE-271, BE-257)
// =============================================================================
//
// DEMO ONLY. Reached from api/practiceCancellations.ts behind the
// __FINANCE_DEMO__ literal, so a normal build does not carry this file. The
// people are invented and every practice shows the same ones; only the times
// follow the practice's own start. Delete this file when the API ships.
// =============================================================================

import { getAdminPracticeDetail } from '@/api/admin'
import type { CancelledBooking } from '@/api/practiceCancellations'

const HOUR = 3_600_000

/** Name and how many hours before the start (or before now) it was cancelled. */
const PEOPLE: readonly (readonly [string, number])[] = [
  ['Dariia Melnyk', 5],
  ['Taras Hnatiuk', 53],
]

/**
 * The invented cancellations of a practice, the latest first.
 *
 * @param practiceId - the practice; nobody cancels in the future, nor after
 *   the start
 */
export async function demoCancelledBookings(practiceId: string): Promise<CancelledBooking[]> {
  const { scheduled_at } = await getAdminPracticeDetail(practiceId)
  const latest = Math.min(Date.now(), Date.parse(scheduled_at))
  return PEOPLE.map(([name, hours], i) => ({
    booking_id: `demo-booking-cancelled-${i + 1}`,
    user_id: `demo-user-cancelled-${i + 1}`,
    name,
    avatar_url: null,
    status: 'cancelled',
    cancelled_at: new Date(latest - hours * HOUR).toISOString(),
  }))
}
