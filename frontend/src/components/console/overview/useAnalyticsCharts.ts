// =============================================================================
// VELO Frontend -- the charts of the analytics screen (FE-271, BE-255)
// =============================================================================
//
// What ConsoleAnalyticsView needs where the build has a source of the series
// (api/adminCharts.ts): the query with its rungs, the line of a metric's card
// and the section under the metrics, both loaded on demand. The build literal
// guards them, so a normal build never asks and carries none of it.
// =============================================================================

import { defineAsyncComponent, reactive } from 'vue'
import { useQuery } from '@pinia/colada'
import { t } from '@/locales'
import {
  adminAnalyticsChartsQuery,
  adminFigures,
  type AdminPeriodWindow,
} from '@/composables/queries/admin'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'

/**
 * The charts of one window, or null in a build that has no source of them. A
 * failed refetch over charts on screen is told by a toast.
 *
 * @param window - the window on screen
 */
export function useAnalyticsCharts(window: () => AdminPeriodWindow) {
  if (__FINANCE_DEMO__) {
    const toast = useToast()
    const figures = adminFigures(
      useQuery(() => adminAnalyticsChartsQuery(window())),
      (e) => toast.error(extractApiError(e, t('console.analytics.charts.loadFailed'))),
    )
    return {
      section: defineAsyncComponent(
        () => import('@/components/console/overview/AnalyticsCharts.vue'),
      ),
      sparkline: defineAsyncComponent(() => import('@/components/console/overview/Sparkline.vue')),
      state: reactive(figures),
    }
  }
  return null
}
