// =============================================================================
// VELO Frontend -- what a demo build adds to support (FE-271)
// =============================================================================
//
// The person's panel and the answer times have no API (api/supportExtras.ts).
// The "held by me" filter and the tickets per day do (BE-259, BE-260 in
// part); they wait for the rest of the screen, so a normal build does not
// change yet. The build literal guards every branch.
// =============================================================================

import { defineAsyncComponent } from 'vue'
import { useRoute } from 'vue-router'
import { useQuery } from '@pinia/colada'
import type { SupportTicketStatus } from '@/api/support'
import {
  CLOSED_STATUSES,
  filterFromQuery,
  ticketQueryOf,
} from '@/components/console/requests/ticketFilters'
import { adminTicketsCountQuery } from '@/composables/queries/admin'
import { useAuthStore } from '@/stores/auth'

/** Whether the "mine" tab is asked of the server (`claimed_by_me`) in this build. */
export function mineByServer(): boolean {
  return __FINANCE_DEMO__
}

/** The support tabs that list tickets. */
type TicketTab = 'open' | 'mine' | 'closed'

/**
 * A ticket tab's label with its count, `Name · 3` (`100+` past one page). The
 * count is of what the tab lists under the filters in the URL; the closed tab
 * counts all its statuses. A normal build, and a count not read yet or failed,
 * give the label alone.
 */
export function useSupportTabLabel(): (tab: TicketTab, label: string) => string {
  if (__FINANCE_DEMO__) {
    const route = useRoute()
    const authStore = useAuthStore()
    const list = (status: SupportTicketStatus) =>
      ticketQueryOf(status, filterFromQuery(route.query), authStore.user?.timezone)
    const counts = {
      open: useQuery(() => adminTicketsCountQuery([list('open')])),
      mine: useQuery(() => adminTicketsCountQuery([{ ...list('open'), claimedByMe: true }])),
      closed: useQuery(() => adminTicketsCountQuery(CLOSED_STATUSES.map(list))),
    }
    return (tab, label) => {
      const read = counts[tab].data.value
      return read ? `${label} · ${read.count}${read.more ? '+' : ''}` : label
    }
  }
  return (_tab, label) => label
}

/** The panel about the person who wrote, or null in a build without one. */
export function ticketPersonPanel() {
  if (__FINANCE_DEMO__) {
    return defineAsyncComponent(() => import('@/components/console/demo/TicketUserContext.vue'))
  }
  return null
}

/** The answer times and the days of a month, or null in a build without them. */
export function supportMonthPanel() {
  if (__FINANCE_DEMO__) {
    return defineAsyncComponent(() => import('@/components/console/demo/SupportMonthExtras.vue'))
  }
  return null
}
