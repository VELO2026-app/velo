// =============================================================================
// VELO Frontend -- search and filters of the users list (FE-271)
// =============================================================================
//
// What the users screen needs where the build has a source of searched lists
// (api/adminListSearch.ts): the filter bar, loaded on demand, and the query of
// one page under the filters of the URL. It answers null in a normal build; the
// build literal guards it, so such a build carries neither the bar nor the demo
// behind the data layer. One file per screen: each folds into its screen's own
// chunk.
// =============================================================================

import { computed, defineAsyncComponent } from 'vue'
import { useRoute } from 'vue-router'
import { anyFilterSet, userFiltersOf } from '@/components/console/demo/listFilters'
import {
  consoleUsersSearchQuery,
  type ConsoleUsersActivity,
  type ConsoleUsersTab,
} from '@/composables/queries/admin'

/** The users search, or null in a build without one. */
export function useUserSearch() {
  if (__FINANCE_DEMO__) {
    const route = useRoute()
    const filters = computed(() => userFiltersOf(route.query))
    return {
      bar: defineAsyncComponent(() => import('@/components/console/demo/UserFilterBar.vue')),
      filtered: computed(() => anyFilterSet(filters.value)),
      page: (tab: ConsoleUsersTab, activity: ConsoleUsersActivity, page: number) =>
        consoleUsersSearchQuery({ tab, activity, page, filters: filters.value }),
    }
  }
  return null
}
