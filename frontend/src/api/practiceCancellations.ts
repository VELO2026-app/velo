// =============================================================================
// VELO Frontend -- the cancelled bookings of a practice (FE-271, BE-257)
// =============================================================================
//
// PROPOSED CONTRACT, NOT AN EXISTING API. `GET /admin/practices/{id}` and its
// Zoom attendance answer with live bookings only. The types below are the
// frontend's proposal and are not part of generated.ts. When the backend ships
// it, both answers carry a `cancelled` list of these, the function goes and the
// screen reads the list from the answers it already has.
//
// Until then only a demo build answers (VITE_FINANCE_DEMO=true at build time):
// invented people from a lazy module that a normal build does not contain.
// =============================================================================

/** One cancelled booking of a practice. */
export interface CancelledBooking {
  booking_id: string
  user_id: string
  name: string
  avatar_url: string | null
  /** The booking's status, as the roster words it. */
  status: string
  /** When it was cancelled, ISO 8601. */
  cancelled_at: string
}

const NO_SOURCE = 'practice cancellations: this build has no data source'

/**
 * The cancelled bookings of a practice, the latest cancellation first.
 *
 * @param practiceId - the practice
 * @returns the bookings; a normal build has no source and rejects (its screen
 *   never asks)
 */
export async function getCancelledBookings(practiceId: string): Promise<CancelledBooking[]> {
  // The literal guards the import: a normal build drops the demo chunk.
  if (__FINANCE_DEMO__) {
    const { demoCancelledBookings } =
      await import('@/components/console/content/practiceCancellationsDemo')
    return demoCancelledBookings(practiceId)
  }
  throw new Error(NO_SOURCE)
}
