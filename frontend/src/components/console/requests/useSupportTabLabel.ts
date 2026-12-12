// =============================================================================
// VELO Frontend -- the support tabs' labels with their totals (FE-391)
// =============================================================================
//
// `Name · 3` on the open, mine and closed tabs: the `counts` of
// `GET /support/tickets`, which the server counts exactly under the filters in
// the URL (category, rating, period) and no other -- not the page, not the
// tab's own status. The closed tab counts all its statuses together, spam
// included. A total not read yet, or failed, leaves the label alone.
// =============================================================================

import { useRoute } from 'vue-router'
import { useQuery } from '@pinia/colada'
import { filterFromQuery, filterQueryOf } from '@/components/console/requests/ticketFilters'
import { adminSupportTabCountsQuery } from '@/composables/queries/admin'
import { useAuthStore } from '@/stores/auth'

/** The support tabs that list tickets. */
export type TicketTab = 'open' | 'mine' | 'closed'

/** Label a ticket tab with its total under the filters of the URL (call it in a component's setup). */
export function useSupportTabLabel(): (tab: TicketTab, label: string) => string {
  const route = useRoute()
  const authStore = useAuthStore()
  const totals = useQuery(() =>
    adminSupportTabCountsQuery(
      filterQueryOf(filterFromQuery(route.query), authStore.user?.timezone),
    ),
  )
  return (tab, label) => {
    const read = totals.data.value
    return read ? `${label} · ${read[tab]}` : label
  }
}
