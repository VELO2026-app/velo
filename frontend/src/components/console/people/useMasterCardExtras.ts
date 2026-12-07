// =============================================================================
// VELO Frontend -- what a demo build adds to a master's card (FE-369)
// =============================================================================
//
// The card's tabs (overview, practices, finance, rights, history) and the
// figures on top of the overview. They exist only where the build has a source
// for them (api/adminMasterExtras.ts); a normal build gets null and the card
// stays one page. The tab rides the URL (`?tab=`). Finance is a tab only for an
// admin who may see the master's money, practices only for a role that may open
// the Practices module: with the levels unknown there is no such tab and no
// request for its rows.
// =============================================================================

import { computed, defineAsyncComponent } from 'vue'
import type { AdminMasterDetail } from '@/api/admin'
import type { SegmentOption } from '@/components/ui'
import { countedLabel } from '@/components/console/finance/financeFormat'
import { useConsoleAccess } from '@/composables/console/useConsoleAccess'
import { useUrlChoice } from '@/composables/console/useUrlChoice'
import { t } from '@/locales'
import { consoleAllows } from '@/utils/console/modules'

/** One tab of a master's card. */
export type MasterCardTab = 'overview' | 'practices' | 'finance' | 'rights' | 'history'

const CARD_TABS: readonly [MasterCardTab, ...MasterCardTab[]] = [
  'overview',
  'practices',
  'finance',
  'rights',
  'history',
]

/**
 * The tabs of a card and their parts, or null in a build without them. Call it
 * in the screen's setup.
 *
 * @param master - the master on screen, null while loading
 * @param showsMoney - whether this admin may see a master's money
 */
export function useMasterCardExtras(
  master: () => AdminMasterDetail | null,
  showsMoney: (master: AdminMasterDetail) => boolean,
) {
  if (__FINANCE_DEMO__) {
    const choice = useUrlChoice('tab', CARD_TABS)
    const money = computed(() => {
      const m = master()
      return m !== null && showsMoney(m)
    })
    const { access } = useConsoleAccess()
    const practices = computed(
      () => access.value !== null && consoleAllows(access.value, 'practices'),
    )
    const tabs = computed(() =>
      CARD_TABS.filter((tab) => {
        if (tab === 'finance') return money.value
        return tab !== 'practices' || practices.value
      }),
    )
    return {
      money,
      tab: computed<MasterCardTab>(() =>
        tabs.value.includes(choice.value.value) ? choice.value.value : 'overview',
      ),
      options: computed<SegmentOption[]>(() =>
        tabs.value.map((value) => {
          const label = t(`console.masters.cardTabs.${value}`)
          return {
            value,
            label:
              value === 'practices' ? countedLabel(label, master()?.practices_count ?? 0) : label,
          }
        }),
      ),
      setTab: choice.set,
      tiles: defineAsyncComponent(
        () => import('@/components/console/people/MasterFigureTiles.vue'),
      ),
      practices: defineAsyncComponent(
        () => import('@/components/console/people/MasterPracticesTab.vue'),
      ),
      finance: defineAsyncComponent(
        () => import('@/components/console/people/MasterFinanceTab.vue'),
      ),
      history: defineAsyncComponent(
        () => import('@/components/console/people/MasterHistoryTab.vue'),
      ),
    }
  }
  return null
}
