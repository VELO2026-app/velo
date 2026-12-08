// =============================================================================
// VELO Frontend -- price, format and reviews on the practice screen (FE-370)
// =============================================================================
//
// What ConsolePracticeDetailView needs where the build has a source of these
// (api/adminPracticeExtras.ts): the queries with their rungs, and the badges
// and the reviews panel loaded on demand. The build literal guards both, so a
// normal build never asks and carries neither.
// =============================================================================

import { computed, defineAsyncComponent, reactive, ref, watch } from 'vue'
import { useQuery } from '@pinia/colada'
import { t } from '@/locales'
import { useConsoleAccess } from '@/composables/console/useConsoleAccess'
import {
  ADMIN_REVIEWS_PAGE_SIZE,
  adminFigures,
  adminPracticeExtrasQuery,
  adminPracticeReviewsQuery,
} from '@/composables/queries/admin'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'
import { formatMoney } from '@/utils/format'

/**
 * The extras of one practice, or null in a build that has no source of them.
 * A failed refetch over what is on screen is told by a toast.
 *
 * @param practiceId - the practice
 * @param finished - whether the practice is over: no reviews are asked before
 */
export function usePracticeExtras(practiceId: string, finished: () => boolean) {
  if (__FINANCE_DEMO__) {
    const toast = useToast()
    const { maySeeMoney } = useConsoleAccess()

    const facts = adminFigures(
      useQuery(() => adminPracticeExtrasQuery(practiceId)),
      (e) => toast.error(extractApiError(e, t('console.practices.detail.loadFailed'))),
    )
    // The price as it may be shown: null until the facts and the role say so.
    const price = computed(() => {
      const known = facts.data.value
      return known && maySeeMoney(known.finance_visible)
        ? formatMoney(known.price_cents, known.currency)
        : null
    })

    const shown = computed(finished)
    const page = ref(1)
    const reviews = adminFigures(
      useQuery(() => ({
        ...adminPracticeReviewsQuery({ practiceId, page: page.value }),
        enabled: shown.value,
      })),
      (e) => toast.error(extractApiError(e, t('console.practices.detail.reviews.loadFailed'))),
    )
    // The tab's count stays while another page is being read; a page past the
    // end (reviews that went away) goes to the last one.
    const total = ref<number>()
    watch(
      reviews.data,
      (answer) => {
        if (!answer) return
        total.value = answer.total
        const last = Math.max(1, Math.ceil(answer.total / ADMIN_REVIEWS_PAGE_SIZE))
        if (page.value > last) page.value = last
      },
      { immediate: true },
    )

    return {
      badges: defineAsyncComponent(
        () => import('@/components/console/content/PracticeVenueBadges.vue'),
      ),
      reviewsPanel: defineAsyncComponent(
        () => import('@/components/console/content/PracticeReviewsPanel.vue'),
      ),
      pageSize: ADMIN_REVIEWS_PAGE_SIZE,
      facts: reactive({ data: facts.data, price }),
      reviews: reactive({ shown, page, total, ...reviews }),
    }
  }
  return null
}
