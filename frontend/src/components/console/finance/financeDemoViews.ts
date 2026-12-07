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
import type { AdminMasterDetail } from '@/api/admin'
import type { MasterMoneyAccess } from '@/api/financePrices'
import { useConsoleAccess } from '@/composables/console/useConsoleAccess'

/** The "prices and rates" tab, or null in a build without it. */
export function financePricesPanel(): Component | null {
  if (__FINANCE_DEMO__) {
    return defineAsyncComponent(() => import('@/components/console/finance/PricesPanel.vue'))
  }
  return null
}

/**
 * Whether a master's card shows their money: the card's `finance_visible` and
 * a role that has Finance (FE-368). A card without the field is shown by a
 * demo build only, where the figures are invented; when the API ships the
 * field, a card without it shows none. Call it in a screen's setup.
 *
 * @returns the answer for one master, reactive on the role's levels
 */
export function useMasterMoney(): (master: AdminMasterDetail & MasterMoneyAccess) => boolean {
  if (__FINANCE_DEMO__) {
    const { seesMoney } = useConsoleAccess()
    return (master) => seesMoney.value && (master.finance_visible ?? true)
  }
  return () => false
}

/** The rate card of a master, or null in a build without it. */
export function masterRateCard(): Component | null {
  if (__FINANCE_DEMO__) {
    return defineAsyncComponent(() => import('@/components/console/finance/MasterRateCard.vue'))
  }
  return null
}
