// =============================================================================
// VELO Frontend -- inbox view memory (FE-481)
// =============================================================================
//
// The bell feed (UserInboxView) is not a dock tab, so it is rebuilt on every
// visit. This remembers the type tab and the last SUCCESSFUL answer, so "Back"
// from an opened notification lands on the same tab with the rows at once
// (the layout restores the scroll offset itself, MobileLayout.vue). Only a
// "Back" reads it; a fresh visit starts on «All» and asks the server.
// Account-scoped (platform/session.ts): $reset bumps a generation, and a write
// that carries an older one -- an answer still in flight, a screen leaving
// after a 401 -- lands nowhere (same shape as stores/diary.ts).
// =============================================================================

import { defineStore } from 'pinia'
import { ref } from 'vue'
import type { NotificationItem } from '@/api/notifications'

/** The type tab of the bell feed. */
export type InboxFilter = 'all' | 'messages' | 'events' | 'other'

/** The last successful answer of GET /notifications and when it landed (ms since epoch). */
export interface InboxSnapshot {
  items: NotificationItem[]
  unread: number
  at: number
}

/** Bell-feed memory between visits: the type tab and the last successful answer. */
export const useInboxViewStore = defineStore('inboxView', () => {
  const filter = ref<InboxFilter>('all')
  const snapshot = ref<InboxSnapshot | null>(null)
  // Bumped by $reset (the account boundary); not state, so $reset never
  // rewinds it.
  let generation = 0

  /** The account generation a screen captures when it opens; pass it back to remember(). */
  function currentGeneration(): number {
    return generation
  }

  /** Keep a successful answer; a write from before the last reset is dropped. */
  function remember(
    items: NotificationItem[],
    unread: number,
    at: number,
    fromGeneration: number,
  ): void {
    if (fromGeneration !== generation) return
    snapshot.value = { items: items.map((i) => ({ ...i })), unread, at }
  }

  /** Account scope: a new account starts on «All» with no answer, and answers of the old one land nowhere. */
  function $reset(): void {
    generation += 1
    filter.value = 'all'
    snapshot.value = null
  }

  return { filter, snapshot, currentGeneration, remember, $reset }
})
