// =============================================================================
// VELO Frontend -- what the masters list adds to its rows (FE-369)
// =============================================================================
//
// The sessions and the rate of every row, and in a demo build the tab of the
// invite links. A normal build reads the API (BE-246, BE-249): the paid sessions
// of the current month from the month's accruals, and the rate holding today,
// the master's own or the default. A demo build answers both from invented
// figures (api/adminMasterExtras.ts) and alone has the invite links. One file
// per screen: each folds into its screen's own chunk.
// =============================================================================

import { computed, defineAsyncComponent, type Component } from 'vue'
import { useQuery } from '@pinia/colada'
import { DateTime } from 'luxon'
import type { AdminMasterListItem } from '@/api/admin'
import { formatReportMoney } from '@/components/console/finance/reportFormat'
import { DASH, countText, monthName } from '@/components/console/people/peopleTable'
import { useConsoleAccess } from '@/composables/console/useConsoleAccess'
import {
  adminFinanceAccrualsQuery,
  adminMasterRatesQuery,
  adminMasterRatesTodayQuery,
  adminMasterSessionsQuery,
  onFailedRequest,
} from '@/composables/queries/admin'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'
import { useViewerTimezone } from '@/composables/useViewerTimezone'
import { t } from '@/locales'

/** The row a figure is about: who, and whether they were ever admitted. */
type MasterRow = Pick<AdminMasterListItem, 'id' | 'master_status'>

/** A master who was admitted: has a profile, a rate and sessions to count. */
function hasWorked(master: MasterRow): boolean {
  return master.master_status === 'verified' || master.master_status === 'suspended'
}

/** The tab of the invite links, or null in a build without it. */
export function masterInvitesPanel(): Component | null {
  if (__FINANCE_DEMO__) {
    return defineAsyncComponent(() => import('@/components/console/people/MasterInvitesPanel.vue'))
  }
  return null
}

/**
 * The sessions of the month and the rate of the masters on screen. Call it in
 * the screen's setup.
 *
 * @param masters - the rows on screen
 */
export function useMasterFigures(masters: () => readonly AdminMasterListItem[]) {
  const toast = useToast()
  const { maySeeMoney } = useConsoleAccess()
  const tell = (e: unknown) => toast.error(extractApiError(e, t('common.loadError')))
  if (__FINANCE_DEMO__) {
    const refs = computed(() => masters().map(({ id, master_status }) => ({ id, master_status })))
    const sessions = useQuery(() => adminMasterSessionsQuery(refs.value))
    // An admin without Finance asks for no money.
    const rates = useQuery(() =>
      adminMasterRatesQuery({ masters: refs.value, enabled: maySeeMoney() }),
    )
    onFailedRequest(sessions, tell)
    onFailedRequest(rates, tell)
    return {
      /** The figures are invented, and the screen says so. */
      demo: true,
      /** Whether money is shown at all: the answer and the role. No answer yet,
       *  or a failed one, shows none. */
      money: computed(() => rates.data.value !== undefined && maySeeMoney()),
      /** The header of the sessions column, naming the month. */
      sessionsLabel: computed(() =>
        t('console.masters.figures.sessions', {
          month: monthName(sessions.data.value?.month ?? DateTime.utc().toFormat('yyyy-MM')),
        }),
      ),
      sessionsText: (master: MasterRow): string =>
        countText(sessions.data.value?.items[master.id]?.current),
      rateText: (master: MasterRow): string => {
        const answer = rates.data.value
        const cents = answer?.items[master.id]
        return answer && typeof cents === 'number'
          ? formatReportMoney(cents, answer.currency)
          : DASH
      },
      /** Whether the rate shown is the default one: the demo does not tell. */
      rateIsDefault: (_master: MasterRow): boolean => false,
    }
  }
  // The current month in the viewer's time zone, as on the finance screens.
  const timeZone = useViewerTimezone()
  const month = computed(() => DateTime.now().setZone(timeZone.value).toFormat('yyyy-MM'))
  const accruals = useQuery(() => adminFinanceAccrualsQuery(month.value))
  // Only an admitted master has a rate: the others are not asked for.
  const working = computed(() =>
    masters()
      .filter(hasWorked)
      .map((m) => m.id),
  )
  const rates = useQuery(() => ({
    ...adminMasterRatesTodayQuery(working.value),
    enabled: working.value.length > 0 && maySeeMoney(),
  }))
  onFailedRequest(accruals, tell)
  onFailedRequest(rates, tell)
  /** The rate holding today for a row: their own, else the default; null -- none or not known yet. */
  const rateOf = (master: MasterRow) => {
    const answer = rates.data.value
    if (!answer || !hasWorked(master)) return null
    const own = answer.own[master.id]
    // A master not asked yet (a page just turned) has no entry: nothing is known.
    if (own === undefined) return null
    return { period: own ?? answer.defaultRate, isDefault: own === null, currency: answer.currency }
  }
  return {
    demo: false,
    /** Every admin sees the money (owner ruling 09.12): the column is always there. */
    money: computed(() => maySeeMoney()),
    sessionsLabel: computed(() =>
      t('console.masters.figures.sessions', { month: monthName(month.value) }),
    ),
    /**
     * The paid sessions of the month. A master the accruals do not list had
     * none (BE-249); one never admitted has a dash.
     */
    sessionsText: (master: MasterRow): string => {
      const answer = accruals.data.value
      if (!answer || !hasWorked(master)) return DASH
      const row = answer.items.find((item) => item.master_id === master.id)
      return String(row?.payable_sessions ?? 0)
    },
    rateText: (master: MasterRow): string => {
      const rate = rateOf(master)
      return rate?.period ? formatReportMoney(rate.period.amount_cents, rate.currency) : DASH
    },
    /** Whether the rate shown is the default one: the master has none of their own. */
    rateIsDefault: (master: MasterRow): boolean => {
      const rate = rateOf(master)
      return rate !== null && rate.isDefault && rate.period !== null
    },
  }
}
