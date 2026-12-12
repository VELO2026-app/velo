// =============================================================================
// VELO Frontend -- the unread dot of the computer menu (FE-429)
// =============================================================================
//
// Whether something is unread, from the one badge entry the user zone's bell reads
// (composables/queries/notifications.ts, one request: the comms feed carries `unread`).
// The query module is loaded on demand, as router/dataPrefetch.ts does: the master screens'
// chunks then gain no static dependency, and the startup JS is at its ceiling (every route's
// dependency list is in it). Asked again on a move to another screen, once the last answer is
// stale; at once when the move leaves the inbox, which is where the badge changes.
// =============================================================================

import { computed, shallowRef, watch, type ComputedRef } from 'vue'
import { useRoute } from 'vue-router'
import { useQueryCache, type UseQueryEntry } from '@pinia/colada'

/**
 * @param inboxPath - the path of the inbox screen, whose own menu item needs no dot
 * @returns true while something is unread and the open screen is not the inbox
 */
export function useMasterUnreadDot(inboxPath: string): ComputedRef<boolean> {
  const route = useRoute()
  const queryCache = useQueryCache()
  const entry = shallowRef<UseQueryEntry<number> | null>(null)
  let queries: typeof import('@/composables/queries/notifications') | null = null

  /** Ask for the badge: at once (`hard`) or unless answered within UNREAD_STALE_MS. */
  async function ask(hard: boolean): Promise<void> {
    if (queries === null) return
    // The entry may have been collected since the last time; take it again.
    entry.value = queryCache.ensure(queries.unreadBadgeQuery())
    await (hard ? queryCache.fetch(entry.value) : queries.refreshUnread(queryCache)).catch(() => {})
  }

  void import('@/composables/queries/notifications').then((module) => {
    queries = module
    return ask(false)
  })

  watch(
    () => route.path,
    (_to, from) => void ask(from === inboxPath),
  )

  return computed(() => (entry.value?.state.value.data ?? 0) > 0 && route.path !== inboxPath)
}
