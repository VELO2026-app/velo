// =============================================================================
// VELO Frontend -- the admin's catalog for a master's practice form (FE-451)
// =============================================================================
//
// The direction / style pickers of a form an admin fills for a master read the
// whole catalog, the switched-off rows cut: the caller's own (GET /taxonomy)
// holds no private direction of the master. Shared by the create form
// (PracticeForMasterForm) and the edit form (PracticeAdminEditForm, FE-492).
// =============================================================================

import { computed } from 'vue'
import { useQuery } from '@pinia/colada'
import type { TaxonomyListResponse } from '@/api/taxonomy'
import { adminTaxonomyQuery } from '@/composables/queries/admin'
import { screenQueryState } from '@/composables/queries/screenState'
import type { TaxonomyCatalog } from '@/composables/queries/taxonomy'

/** The catalog a form about another master's practice offers. */
export function useAdminTaxonomyCatalog(): TaxonomyCatalog {
  const query = useQuery(adminTaxonomyQuery)
  const state = screenQueryState(query)
  const catalog = computed<TaxonomyListResponse | null>(() => {
    const rows = query.data.value
    if (!rows) return null
    return {
      directions: rows
        .filter((d) => d.is_active)
        .map((d) => ({ ...d, styles: (d.styles ?? []).filter((s) => s.is_active) })),
    }
  })
  return {
    catalog,
    loading: state.loading,
    failed: state.failed,
    reload: () => query.refetch(),
  }
}
