// =============================================================================
// VELO Frontend -- the cancelled bookings of the practice screen (FE-271)
// =============================================================================
//
// What ConsolePracticeDetailView needs where the build has a source of the
// cancelled bookings (api/practiceCancellations.ts, BE-257): the query with its
// rungs and the card, loaded on demand. The build literal guards both, so a
// normal build never asks and carries neither the card nor the demo behind the
// data layer.
// =============================================================================

import { defineAsyncComponent, reactive } from 'vue'
import { useQuery } from '@pinia/colada'
import { t } from '@/locales'
import { adminFigures, adminPracticeCancellationsQuery } from '@/composables/queries/admin'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'

/**
 * The cancelled bookings of one practice, or null in a build that has no
 * source of them. A failed refetch over rows on screen is told by a toast.
 *
 * @param practiceId - the practice
 * @param shown - whether the card is on screen: nothing is asked before
 */
export function usePracticeCancellations(practiceId: string, shown: () => boolean) {
  if (__FINANCE_DEMO__) {
    const toast = useToast()
    const figures = adminFigures(
      useQuery(() => ({ ...adminPracticeCancellationsQuery(practiceId), enabled: shown() })),
      (e) => toast.error(extractApiError(e, t('console.practices.detail.cancelled.loadFailed'))),
    )
    return {
      panel: defineAsyncComponent(
        () => import('@/components/console/content/CancelledBookings.vue'),
      ),
      state: reactive(figures),
    }
  }
  return null
}
