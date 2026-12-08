// =============================================================================
// VELO Frontend -- the weekly series of the dashboard (FE-271, BE-255)
// =============================================================================
//
// What ConsoleDashboardView needs where the build has a source of the series
// (api/adminCharts.ts): which of them the admin's role may see, the query with
// its rungs and the section, loaded on demand. The build literal guards them,
// so a normal build never asks and carries none of it.
// =============================================================================

import { computed, defineAsyncComponent, reactive } from 'vue'
import { useQuery } from '@pinia/colada'
import { t } from '@/locales'
import type { WeekActivity } from '@/api/adminCharts'
import { useConsoleAccess } from '@/composables/console/useConsoleAccess'
import { adminDashboardChartsQuery, adminFigures } from '@/composables/queries/admin'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'
import type { ConsoleModuleKey } from '@/utils/console/modules'
import { consoleHasPayments } from '@/utils/console/options'

/** The activity lines, each with the module whose figure it is. */
const SERIES: readonly (readonly [Exclude<keyof WeekActivity, 'week_start'>, ConsoleModuleKey])[] =
  [
    ['sessions', 'practices'],
    ['participants', 'users'],
    ['masters', 'masters'],
  ]

/**
 * The weekly series, or null in a build that has no source of them. A failed
 * refetch over charts on screen is told by a toast.
 */
export function useDashboardCharts() {
  if (__FINANCE_DEMO__) {
    const toast = useToast()
    const { allows, maySeeMoney } = useConsoleAccess()
    const payments = consoleHasPayments()
    const series = computed(() => SERIES.filter(([, key]) => allows(key)).map(([line]) => line))
    // Money waits for the role's levels (maySeeMoney); the lines do not.
    const shown = computed(() => series.value.length > 0 || (payments && maySeeMoney(true)))
    const figures = adminFigures(
      useQuery(() => ({ ...adminDashboardChartsQuery(), enabled: shown.value })),
      (e) => toast.error(extractApiError(e, t('console.dashboard.weeks.loadFailed'))),
    )
    const money = computed(
      () => payments && maySeeMoney(figures.data.value?.finance_visible ?? true),
    )
    return {
      section: defineAsyncComponent(
        () => import('@/components/console/overview/DashboardCharts.vue'),
      ),
      state: reactive({ shown, series, money, ...figures }),
    }
  }
  return null
}
