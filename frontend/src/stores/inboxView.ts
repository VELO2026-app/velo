// =============================================================================
// VELO Frontend -- inbox view memory (FE-481)
// =============================================================================
//
// The bell feed (UserInboxView) is not a dock tab, so it is rebuilt on every
// visit. This remembers what the person left behind -- the type tab, the last
// answer and the scroll offset -- so "Back" from an opened notification lands
// on the same tab and place, with no full preloader while the answer is fresh.
// Account-scoped (platform/session.ts): the next account starts empty.
// =============================================================================

import { defineStore } from 'pinia'
import { ref } from 'vue'
import type { NotificationItem } from '@/api/notifications'

/** The type tab of the bell feed. */
export type InboxFilter = 'all' | 'messages' | 'events' | 'other'

/** The last answer of GET /notifications and when it landed (ms since epoch). */
export interface InboxSnapshot {
  items: NotificationItem[]
  unread: number
  at: number
}

/** Bell-feed memory between visits: tab, last answer, scroll offset. */
export const useInboxViewStore = defineStore('inboxView', () => {
  const filter = ref<InboxFilter>('all')
  const snapshot = ref<InboxSnapshot | null>(null)
  const scrollTop = ref(0)

  function remember(items: NotificationItem[], unread: number, at: number): void {
    snapshot.value = { items: items.map((i) => ({ ...i })), unread, at }
  }

  /** Account scope: a new account starts on «All», at the top, with no answer. */
  function $reset(): void {
    filter.value = 'all'
    snapshot.value = null
    scrollTop.value = 0
  }

  return { filter, snapshot, scrollTop, remember, $reset }
})
