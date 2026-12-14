// =============================================================================
// VELO Frontend -- a package purchase that has no answer yet (FE-437)
// =============================================================================
//
// The Idempotency-Key of a purchase must outlive the page: the answer can be
// lost, the person walks away and comes back, and the next press has to be the
// SAME purchase, or the balance is charged twice (BE-307 answers a known key
// with the package it bought, before any other check).
//
// Kept in the tab (sessionStorage, platform/session-memo), one slot per
// account: { practiceId: { sessions, key } }. Another account's slot is dropped
// on the first read, every slot on sign-out. Not on a dropped session (401):
// the same person signs in again and still has to retry, not rebuy. Closing
// the app forgets it, as it forgets everything in the tab.
// =============================================================================

import { onSessionEnd } from '@/platform/session'
import { readSessionJson, removeSessionKeys, writeSessionString } from '@/platform/session-memo'

/** A purchase sent and not answered: its number of sessions and its key. */
export interface PendingPurchase {
  sessions: number
  key: string
}

const PREFIX = 'velo:package-attempt:'

onSessionEnd((reason) => {
  if (reason === 'logout') removeSessionKeys(PREFIX)
})

/** The account's slot, well-formed entries only; other accounts' slots go. */
function readSlot(userId: string): Record<string, PendingPurchase> {
  const slot = PREFIX + userId
  removeSessionKeys(PREFIX, slot)
  const raw = readSessionJson(slot)
  if (typeof raw !== 'object' || raw === null) return {}
  return Object.fromEntries(
    Object.entries(raw).filter((entry): entry is [string, PendingPurchase] => {
      const value: unknown = entry[1]
      return (
        typeof value === 'object' &&
        value !== null &&
        'sessions' in value &&
        typeof value.sessions === 'number' &&
        'key' in value &&
        typeof value.key === 'string'
      )
    }),
  )
}

/** The purchase from this practice that waits for an answer, or null. */
export function readPending(userId: string, practiceId: string): PendingPurchase | null {
  return readSlot(userId)[practiceId] ?? null
}

/** Remember the purchase before it is sent; null forgets it (it was answered). */
export function writePending(
  userId: string,
  practiceId: string,
  pending: PendingPurchase | null,
): void {
  const all = readSlot(userId)
  if (pending) all[practiceId] = pending
  else delete all[practiceId]
  writeSessionString(PREFIX + userId, JSON.stringify(all))
}
