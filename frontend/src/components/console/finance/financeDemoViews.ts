// =============================================================================
// VELO Frontend -- the finance panels a demo build adds (FE-392)
// =============================================================================
//
// The held payments tab of Finance exists only where the build has a source
// for it (api/velpayHeldFacts.ts). The build literal guards the import, so a
// normal build carries none. A function, not a constant: it is read when a
// screen sets up. The prices and the rate of a master are real since FE-356
// and are imported where they are shown.
// =============================================================================

import { defineAsyncComponent, type Component } from 'vue'

/** The "held payments" tab (FE-392), or null in a build without it. */
export function financeHeldPanel(): Component | null {
  if (__FINANCE_DEMO__) {
    return defineAsyncComponent(() => import('@/components/console/finance/HeldFactsPanel.vue'))
  }
  return null
}
