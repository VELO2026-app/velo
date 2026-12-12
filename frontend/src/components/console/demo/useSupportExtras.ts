// =============================================================================
// VELO Frontend -- what a demo build adds to support (FE-271)
// =============================================================================
//
// The answer times have no API yet (api/supportExtras.ts, BE-260); only a demo
// build shows them. The build literal guards the branch. The tab totals and
// the person's panel are the API's now (FE-391) and live with the screen.
// =============================================================================

import { defineAsyncComponent } from 'vue'

/** The answer times and the days of a month, or null in a build without them. */
export function supportMonthPanel() {
  if (__FINANCE_DEMO__) {
    return defineAsyncComponent(() => import('@/components/console/demo/SupportMonthExtras.vue'))
  }
  return null
}
