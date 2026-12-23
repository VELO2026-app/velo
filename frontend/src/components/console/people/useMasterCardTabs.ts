// =============================================================================
// VELO Frontend -- the tabs of a master's card (FE-369)
// =============================================================================
//
// Every build has the overview and the practices of the master, counted by the
// server (BE-254). A demo build adds the tabs without an API yet -- finance,
// rights (a card of the overview elsewhere) and history (BE-253) -- and its own
// figures on top of the overview, all on invented data (api/adminMasterExtras.ts).
// The tab rides the URL (`?tab=`); one the build or the role does not have is
// the overview. Finance is a tab only for an admin who may see money, practices
// only for a role that may open the Practices module: with the levels of a demo
// role unknown there is no such tab and no request for its rows.
// =============================================================================

import { computed, defineAsyncComponent } from 'vue'
import { useQuery } from '@pinia/colada'
import type { AdminMasterDetail } from '@/api/admin'
import { NO_PRACTICE_FILTERS, type PracticeFilters } from '@/api/adminListFilters'
import type { SegmentOption } from '@/components/ui'
import { countedLabel } from '@/components/console/finance/financeFormat'
import { useConsoleAccess } from '@/composables/console/useConsoleAccess'
import { useUrlChoice } from '@/composables/console/useUrlChoice'
import { consolePracticesCountsQuery } from '@/composables/queries/admin'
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

/** The filters that leave the practices of one master: the list and its count take the same. */
export function practicesOfMaster(masterId: string): PracticeFilters {
  return { ...NO_PRACTICE_FILTERS, master: masterId }
}

/** What a demo build alone puts on the card, or null. */
function useDemoParts(master: () => AdminMasterDetail | null) {
  // The literal guards each import: a normal build drops the demo chunks.
  if (__FINANCE_DEMO__) {
    const { maySeeMoney } = useConsoleAccess()
    return {
      money: computed(() => master() !== null && maySeeMoney()),
      tiles: defineAsyncComponent(
        () => import('@/components/console/people/MasterFigureTiles.vue'),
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

/**
 * The tabs of a card and the demo's parts. Call it in the screen's setup.
 *
 * @param masterId - the master of the card
 * @param master - the master on screen, null while loading
 */
export function useMasterCardTabs(masterId: string, master: () => AdminMasterDetail | null) {
  const choice = useUrlChoice('tab', CARD_TABS)
  const { access } = useConsoleAccess()
  const demo = useDemoParts(master)

  const mayPractices = computed(
    () => demo === null || (access.value !== null && consoleAllows(access.value, 'practices')),
  )
  const tabs = computed(() =>
    CARD_TABS.filter((tab) => {
      if (tab === 'overview') return true
      if (tab === 'practices') return mayPractices.value
      return demo !== null && (tab !== 'finance' || demo.money.value)
    }),
  )
  // The count of the label; without an answer the label goes without it.
  const counts = useQuery(() => ({
    ...consolePracticesCountsQuery(practicesOfMaster(masterId)),
    enabled: mayPractices.value,
  }))

  return {
    /** The demo's own parts; null in a normal build. */
    demo,
    /** The tab on screen. */
    tab: computed<MasterCardTab>(() =>
      tabs.value.includes(choice.value.value) ? choice.value.value : 'overview',
    ),
    options: computed<SegmentOption[]>(() =>
      tabs.value.map((value) => {
        const label = t(`console.masters.cardTabs.${value}`)
        return {
          value,
          label: value === 'practices' ? countedLabel(label, counts.data.value?.all ?? 0) : label,
        }
      }),
    ),
    setTab: choice.set,
  }
}
