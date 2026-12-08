// =============================================================================
// VELO Frontend -- search and filters of the practices list (FE-271)
// =============================================================================
//
// What the practices screen needs where the build has a source of searched lists
// (api/adminListSearch.ts): the filter bar, the format badges and the calendar
// (FE-370), loaded on demand, and the query of one page under the filters of the
// URL. It answers null in a normal build; the
// build literal guards it, so such a build carries neither the bar nor the demo
// behind the data layer. One file per screen: each folds into its screen's own
// chunk.
// =============================================================================

import { computed, defineAsyncComponent } from 'vue'
import { useRoute } from 'vue-router'
import { useQuery } from '@pinia/colada'
import type { AdminPracticeScope } from '@/api/admin'
import { anyFilterSet, practiceFiltersOf } from '@/components/console/demo/listFilters'
import { adminPracticesSearchQuery, consolePracticesCountQuery } from '@/composables/queries/admin'

/**
 * The practices search, or null in a build without one. It also counts every
 * scope, so each tab can show its total.
 */
export function usePracticeSearch() {
  if (__FINANCE_DEMO__) {
    const route = useRoute()
    const filters = computed(() => practiceFiltersOf(route.query))
    const counts = {
      upcoming: useQuery(() => consolePracticesCountQuery('upcoming')),
      past: useQuery(() => consolePracticesCountQuery('past')),
      all: useQuery(() => consolePracticesCountQuery('all')),
    }
    return {
      bar: defineAsyncComponent(() => import('@/components/console/demo/PracticeFilterBar.vue')),
      badges: defineAsyncComponent(
        () => import('@/components/console/content/PracticeVenueBadges.vue'),
      ),
      calendar: defineAsyncComponent(
        () => import('@/components/console/content/PracticesCalendar.vue'),
      ),
      filtered: computed(() => anyFilterSet(filters.value)),
      page: (scope: AdminPracticeScope, page: number) =>
        adminPracticesSearchQuery({ scope, page, filters: filters.value }),
      /** The total of a scope, filters aside; undefined until it is read. */
      count: (scope: AdminPracticeScope) => counts[scope].data.value,
    }
  }
  return null
}
