// =============================================================================
// VELO Frontend -- the directions a list filter offers (FE-271)
// =============================================================================

import { computed, type ComputedRef } from 'vue'
import { useTaxonomyCatalog } from '@/composables/queries/taxonomy'
import { catalogDirectionOptions, type DirectionOption } from '@/utils/practiceOptions'

/**
 * The active directions of the instance's catalog as select options. Call from
 * a component's setup; a failed read leaves "any direction" alone.
 */
export function directionChoices(): ComputedRef<DirectionOption[]> {
  const { catalog } = useTaxonomyCatalog()
  return computed(() => catalogDirectionOptions(catalog.value))
}
