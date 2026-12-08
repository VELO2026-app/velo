// =============================================================================
// VELO Frontend -- the direction / style catalog on Pinia Colada (FE-374)
// =============================================================================
//
// `GET /api/v1/taxonomy` is the ONLY list of directions and styles the app
// has. Every screen that offers or names them reads this one entry, and every
// answer is fed to utils/methodTaxonomy (the label maps the stored method
// strings are parsed with).
//
// staleTime 0: an admin switches rows on and off while a master's app stays
// open, so every mount and every return to the app asks again; the cached copy
// stays on screen meanwhile.
// =============================================================================

import { computed, type ComputedRef } from 'vue'
import { defineQueryOptions, useQuery } from '@pinia/colada'
import { getActiveTaxonomy, type TaxonomyListResponse } from '@/api/taxonomy'
import { keys } from '@/composables/queries/keys'
import { screenQueryState } from '@/composables/queries/screenState'
import { applyTaxonomyCatalog } from '@/utils/methodTaxonomy'

/** Query options of the active catalog; the answer also primes utils/methodTaxonomy. */
export const activeTaxonomyQuery = defineQueryOptions({
  key: keys.taxonomy.active(),
  query: async (): Promise<TaxonomyListResponse> => {
    const catalog = await getActiveTaxonomy()
    applyTaxonomyCatalog(catalog)
    return catalog
  },
  staleTime: 0,
})

/** What a screen needs from the catalog. */
export interface TaxonomyCatalog {
  /** Null until the first answer lands: "unknown", never "empty". */
  catalog: ComputedRef<TaxonomyListResponse | null>
  /** No catalog yet and a request is in flight. */
  loading: ComputedRef<boolean>
  /** No catalog, the last request failed and none is running. */
  failed: ComputedRef<boolean>
  /** Ask again (the retry of a failed load, or after a refusal that names a stale row). */
  reload: () => Promise<unknown>
}

/** The active direction / style catalog, shared by every screen. */
export function useTaxonomyCatalog(): TaxonomyCatalog {
  const query = useQuery(activeTaxonomyQuery)
  const { loading, failed } = screenQueryState(query)
  return {
    catalog: computed(() => query.data.value ?? null),
    loading,
    failed,
    reload: () => query.refetch(),
  }
}
