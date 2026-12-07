// =============================================================================
// VELO Frontend -- what a demo build adds to the masters list (FE-369)
// =============================================================================
//
// The tab of the invite links, and the sessions and rate of every row. Both
// exist only where the build has a source for them (api/adminMasterExtras.ts);
// a normal build gets null and the screen stays as it is. One file per screen:
// each folds into its screen's own chunk.
// =============================================================================

import { computed, defineAsyncComponent, type Component } from 'vue'
import { useQuery } from '@pinia/colada'
import { DateTime } from 'luxon'
import type { AdminMasterListItem } from '@/api/admin'
import { formatReportMoney } from '@/components/console/finance/reportFormat'
import { DASH, countText, monthName } from '@/components/console/people/peopleTable'
import { useConsoleAccess } from '@/composables/console/useConsoleAccess'
import {
  adminMasterRatesQuery,
  adminMasterSessionsQuery,
  onFailedRequest,
} from '@/composables/queries/admin'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'
import { t } from '@/locales'

/** The tab of the invite links, or null in a build without it. */
export function masterInvitesPanel(): Component | null {
  if (__FINANCE_DEMO__) {
    return defineAsyncComponent(() => import('@/components/console/people/MasterInvitesPanel.vue'))
  }
  return null
}

/**
 * The sessions of the month and the rate of the masters on screen, or null in a
 * build without them. Call it in the screen's setup.
 *
 * @param masters - the rows on screen
 */
export function useMasterFigures(masters: () => readonly AdminMasterListItem[]) {
  if (__FINANCE_DEMO__) {
    const toast = useToast()
    const { maySeeMoney } = useConsoleAccess()
    const refs = computed(() => masters().map(({ id, master_status }) => ({ id, master_status })))
    const sessions = useQuery(() => adminMasterSessionsQuery(refs.value))
    // An admin without Finance asks for no money.
    const rates = useQuery(() =>
      adminMasterRatesQuery({ masters: refs.value, enabled: maySeeMoney(true) }),
    )
    const tell = (e: unknown) => toast.error(extractApiError(e, t('common.loadError')))
    onFailedRequest(sessions, tell)
    onFailedRequest(rates, tell)
    return {
      /** Whether money is shown at all: the answer and the role. No answer yet,
       *  or a failed one, shows none. */
      money: computed(() => maySeeMoney(rates.data.value?.finance_visible)),
      /** The header of the sessions column, naming the month. */
      sessionsLabel: computed(() =>
        t('console.masters.figures.sessions', {
          month: monthName(sessions.data.value?.month ?? DateTime.utc().toFormat('yyyy-MM')),
        }),
      ),
      sessionsText: (id: string): string => countText(sessions.data.value?.items[id]?.current),
      rateText: (id: string): string => {
        const answer = rates.data.value
        const cents = answer?.items[id]
        return answer && typeof cents === 'number'
          ? formatReportMoney(cents, answer.currency)
          : DASH
      },
    }
  }
  return null
}
