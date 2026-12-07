// =============================================================================
// VELO Frontend -- the price panels a demo build adds (FE-356)
// =============================================================================
//
// The price tab of Finance and the rate card of a master exist only where the
// build has a source for them (api/financePrices.ts). The build literal guards
// each import, so a normal build carries neither. A function, not a constant:
// it is read when a screen sets up.
// =============================================================================

import { defineAsyncComponent, type Component } from 'vue'

/** The "prices and rates" tab, or null in a build without it. */
export function financePricesPanel(): Component | null {
  if (__FINANCE_DEMO__) {
    return defineAsyncComponent(() => import('@/components/console/finance/PricesPanel.vue'))
  }
  return null
}

/** The rate card of a master, or null in a build without it. */
export function masterRateCard(): Component | null {
  if (__FINANCE_DEMO__) {
    return defineAsyncComponent(() => import('@/components/console/finance/MasterRateCard.vue'))
  }
  return null
}
