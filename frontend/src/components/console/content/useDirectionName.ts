// =============================================================================
// VELO Frontend -- the console's name of a practice direction (FE-374)
// =============================================================================
//
// A practice carries the direction VALUE only. The console reads the full
// catalog (`GET /admin/taxonomy`), so a practice of a switched-off direction
// still shows that direction's name.
// =============================================================================

import { computed } from 'vue'
import { useQuery } from '@pinia/colada'
import { adminTaxonomyQuery } from '@/composables/queries/admin'
import { directionLabel } from '@/utils/methodTaxonomy'
import { directionDisplayLabel } from '@/utils/practiceOptions'

/**
 * Name a practice's direction, switched-off directions included. Call from a
 * component's setup; the returned function is reactive.
 *
 * @returns A namer that falls back to directionLabel() while the catalog is
 * unknown or does not hold the value.
 */
export function useDirectionName(): (value: string) => string {
  const query = useQuery(adminTaxonomyQuery)
  const labels = computed(() => new Map((query.data.value ?? []).map((d) => [d.value, d.label])))
  return (value) => {
    const label = labels.value.get(value)
    return label === undefined ? directionLabel(value) : directionDisplayLabel(value, label)
  }
}
