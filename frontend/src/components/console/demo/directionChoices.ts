// =============================================================================
// VELO Frontend -- the directions a list filter offers (FE-271)
// =============================================================================

import { computed, shallowRef, type ComputedRef } from 'vue'
import type { TaxonomyListResponse } from '@/api/generated'
import { directionLabel, ensureTaxonomyCatalog } from '@/utils/methodTaxonomy'

/** The active directions of the instance's catalog as select options. */
export function directionChoices(): ComputedRef<{ value: string; label: string }[]> {
  const catalog = shallowRef<TaxonomyListResponse | null>(null)
  // A failed read leaves "any direction" alone: the helper answers null.
  void ensureTaxonomyCatalog().then((loaded) => {
    catalog.value = loaded
  })
  return computed(() =>
    (catalog.value?.directions ?? []).map((d) => ({
      value: d.value,
      label: directionLabel(d.value),
    })),
  )
}
