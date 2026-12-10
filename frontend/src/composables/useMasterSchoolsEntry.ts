// =============================================================================
// VELO Frontend -- whether the master zone offers «Schools»
// =============================================================================
//
// One condition for the tab bar (MasterShell) and the computer menu
// (MasterWebSidebar). tz-curator.md §1.2 (owner 2026-09-22): the SAME contract
// as the user zone -- membership in at least one school (any relation) --
// widened for the master zone by the admin-issued founding right: a
// can_create_schools holder with zero schools keeps their entrance (the empty
// hub's create CTA (i18n:masterScreens.masterSchools.create) is their only
// path to a first school). Fail-closed: absent until a probe settles. The
// hub's queries load on mount and retry a failed probe on the next one
// (composables/queries/schools.ts, useSchoolsHub).
// =============================================================================

import { computed, type ComputedRef } from 'vue'
import { useSchoolsHub } from '@/composables/queries/schools'
import { isOptionEnabled } from '@/platform/instance'

/**
 * Whether the «Schools» entry shows for this master.
 *
 * @returns false while the instance option (FE-151) is off or the probes have
 *   not answered
 */
export function useMasterSchoolsEntry(): ComputedRef<boolean> {
  const hub = useSchoolsHub()
  return computed(() => isOptionEnabled('schools') && (hub.hasSchools.value || hub.canCreate.value))
}
