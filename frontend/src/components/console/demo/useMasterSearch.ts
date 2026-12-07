// =============================================================================
// VELO Frontend -- search and filters of the masters list (FE-271)
// =============================================================================
//
// What the masters screen needs where the build has a source of searched lists
// (api/adminListSearch.ts): the filter bar, loaded on demand, and the query of
// one page under the filters of the URL. It answers null in a normal build; the
// build literal guards it, so such a build carries neither the bar nor the demo
// behind the data layer. One file per screen: each folds into its screen's own
// chunk.
// =============================================================================

import { computed, defineAsyncComponent } from 'vue'
import { useRoute } from 'vue-router'
import { anyFilterSet, masterFiltersOf } from '@/components/console/demo/listFilters'
import { consoleMastersSearchQuery, type ConsoleMastersTab } from '@/composables/queries/admin'

/** The masters search, or null in a build without one. */
export function useMasterSearch() {
  if (__FINANCE_DEMO__) {
    const route = useRoute()
    const filters = computed(() => masterFiltersOf(route.query))
    return {
      bar: defineAsyncComponent(() => import('@/components/console/demo/MasterFilterBar.vue')),
      filtered: computed(() => anyFilterSet(filters.value)),
      page: (tab: ConsoleMastersTab, page: number) =>
        consoleMastersSearchQuery({ tab, page, filters: filters.value }),
    }
  }
  return null
}
