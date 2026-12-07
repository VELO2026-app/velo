// =============================================================================
// VELO Frontend -- the booking outcomes of the practice screen (FE-358)
// =============================================================================
//
// What ConsolePracticeDetailView needs where the build has a source of booking
// outcomes (api/practiceOutcomes.ts): the query with its rungs and the panel,
// loaded on demand. The build literal guards both, so a normal build never asks
// and carries neither the panel nor the demo behind the data layer.
// =============================================================================

import { computed, defineAsyncComponent, reactive } from 'vue'
import { useQuery } from '@pinia/colada'
import { t } from '@/locales'
import { adminFigures, adminPracticeOutcomesQuery } from '@/composables/queries/admin'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'

/**
 * The outcomes of one practice, or null in a build that has no source of them.
 * A failed refetch over outcomes on screen is told by a toast.
 *
 * @param practiceId - the practice
 * @param finished - whether the practice is over: nothing is asked before
 */
export function usePracticeOutcomes(practiceId: string, finished: () => boolean) {
  if (__FINANCE_DEMO__) {
    const toast = useToast()
    const shown = computed(finished)
    const figures = adminFigures(
      useQuery(() => ({ ...adminPracticeOutcomesQuery(practiceId), enabled: shown.value })),
      (e) => toast.error(extractApiError(e, t('console.practices.detail.outcomes.loadFailed'))),
    )
    return {
      panel: defineAsyncComponent(
        () => import('@/components/console/content/PracticeOutcomesPanel.vue'),
      ),
      state: reactive({ shown, ...figures }),
    }
  }
  return null
}
