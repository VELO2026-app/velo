// =============================================================================
// VELO Frontend -- the extras of the catalog screen (FE-271, BE-261)
// =============================================================================
//
// What ConsoleCatalogView needs where the build has a source of icons,
// descriptions and usage counts (api/adminCatalogExtras.ts): the query with its
// rungs, the answer looked up by id, and the save. The build literal guards
// them, so a normal build never asks and carries no demo behind the data layer.
// =============================================================================

import { computed, reactive } from 'vue'
import { useQuery } from '@pinia/colada'
import { t } from '@/locales'
import { saveDirectionExtras, type DirectionExtrasPatch } from '@/api/adminCatalogExtras'
import {
  adminCatalogExtrasQuery,
  adminFigures,
  useAdminMutation,
} from '@/composables/queries/admin'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'

/**
 * The extras of the catalog, or null in a build that has no source of them.
 * A failed refetch over extras on screen is told by a toast.
 */
export function useCatalogExtras() {
  if (__FINANCE_DEMO__) {
    const toast = useToast()
    const figures = adminFigures(useQuery(adminCatalogExtrasQuery), (e) =>
      toast.error(extractApiError(e, t('console.catalog.extras.loadFailed'))),
    )
    const change = useAdminMutation(
      'saveDirectionExtras',
      ({ id, patch }: { id: string; patch: DirectionExtrasPatch }) =>
        saveDirectionExtras(id, patch),
    )
    const directions = computed(
      () => new Map((figures.data.value?.directions ?? []).map((d) => [d.direction_id, d])),
    )
    const styles = computed(() => {
      const data = figures.data.value
      return data === null ? null : new Map(data.styles.map((s) => [s.style_id, s]))
    })
    const practiceCounts = computed(() => {
      const data = figures.data.value
      return data === null
        ? null
        : new Map(data.directions.map((d) => [d.direction_id, d.practices_count]))
    })
    return reactive({
      error: figures.error,
      retry: figures.retry,
      directions,
      styles,
      practiceCounts,
      save: (id: string, patch: DirectionExtrasPatch) => change.mutateAsync({ id, patch }),
    })
  }
  return null
}
