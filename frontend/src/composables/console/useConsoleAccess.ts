// =============================================================================
// VELO Frontend -- what the admin's role may see and change (FE-270, FE-368)
// =============================================================================
//
// The menu and the dashboard read the levels here and hide the modules at
// `none`; a screen hides its actions at `view` (`manages`) and shows money
// outside Finance only to a role that has Finance (`maySeeMoney`). The build
// literal guards the query: only a demo build has levels (api/adminAccess.ts),
// so elsewhere everything is allowed, nothing is asked and the demo banner
// does not exist.
// =============================================================================

import { computed, defineAsyncComponent, type Component, type ComputedRef } from 'vue'
import { useQuery } from '@pinia/colada'
import { adminMyAccessQuery } from '@/composables/queries/admin'
import {
  consoleAllows,
  consoleManages,
  type ConsoleModuleKey,
  type ModuleAccess,
} from '@/utils/console/modules'

/** The signed-in admin's access as a screen reads it. */
export interface ConsoleAccessState {
  /** The levels by module; null while unknown or where none exist. */
  access: ComputedRef<ModuleAccess | null>
  /** The role's name; null where no roles exist. */
  roleName: ComputedRef<string | null>
  /** Whether the role may open a module (everything while the levels are unknown). */
  allows: (key: ConsoleModuleKey) => boolean
  /** Whether the role may act in a module (everything while the levels are unknown). */
  manages: (key: ConsoleModuleKey) => boolean
  /**
   * Whether a record's money may be shown outside Finance: the record says so
   * (`finance_visible`) and the role has the Finance module. Unlike `allows`,
   * levels not received yet show none: a figure shown by mistake cannot be
   * taken back.
   */
  maySeeMoney: (financeVisible: boolean | undefined) => boolean
}

/** The levels of the signed-in admin's role. */
export function useConsoleAccess(): ConsoleAccessState {
  if (__FINANCE_DEMO__) {
    const query = useQuery(adminMyAccessQuery)
    const access = computed(() => query.data.value?.access ?? null)
    return {
      access,
      roleName: computed(() => query.data.value?.role.name ?? null),
      allows: (key) => consoleAllows(access.value, key),
      manages: (key) => consoleManages(access.value, key),
      maySeeMoney: (visible) =>
        visible === true && access.value !== null && consoleAllows(access.value, 'finance'),
    }
  }
  return {
    access: computed(() => null),
    roleName: computed(() => null),
    allows: () => true,
    manages: () => true,
    maySeeMoney: (visible) => visible === true,
  }
}

/**
 * The demo's "you are looking as another role" banner for the shell, or null
 * in a build without the demo.
 */
export function demoRoleBanner(): Component | null {
  if (__FINANCE_DEMO__) {
    return defineAsyncComponent(() => import('@/components/console/settings/DemoRoleBanner.vue'))
  }
  return null
}
