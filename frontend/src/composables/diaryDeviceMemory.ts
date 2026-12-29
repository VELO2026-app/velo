// =============================================================================
// VELO Frontend -- the diary's device memory belongs to one account (FE-473)
// =============================================================================
//
// The diary keeps two things in localStorage: the unsent draft per entry type
// (DiaryComposer -> Composer) and the recent searches (DiarySearchBar). Both
// are personal text, so:
//   - every key carries the id of the account that wrote it
//     (`velo:diary:<user id>:...`), and no key exists while nobody is signed
//     in -- another account on the same device reads only its own keys;
//   - a sign-out removes the keys of the account that signed out, and no
//     other: the tabs share localStorage, and another account may have signed
//     in since this tab did (FE-552). A dropped session (401, refused restore)
//     keeps them: the same person signs in again and finds the draft, and
//     another account cannot read them;
//   - keys of older builds carry no owner (`velo:diary:draft:note`, ...). They
//     are removed whenever an account is set and on sign-out (an old tab still
//     open after a deploy may write them again), never shown to anyone.
//
// stores/auth.ts drives it: `setDiaryOwner` on every user change,
// `forgetDiaryMemory` on sign-out. The owner is reactive, so a mounted
// composer or search bar follows an account switch.
// =============================================================================

import { shallowRef } from 'vue'

const PREFIX = 'velo:diary:'

/** Keys of builds before FE-473: they have no owner, nobody may read them. */
const UNOWNED_KEYS = [
  'velo:diary:draft:note',
  'velo:diary:draft:dream',
  'velo:diary:recent-searches',
] as const

const owner = shallowRef<string | null>(null)

function dropUnownedKeys(): void {
  try {
    for (const key of UNOWNED_KEYS) localStorage.removeItem(key)
  } catch {
    // Storage unavailable: nothing was stored either.
  }
}

/**
 * Set the account the diary's device memory belongs to.
 *
 * @remarks Called by stores/auth.ts with the signed-in user's id, and with
 * null when the session ends. Setting an account also removes the keys
 * older builds stored without an owner.
 *
 * @param id - The signed-in user's id, or null.
 */
export function setDiaryOwner(id: string | null): void {
  if (id !== null) dropUnownedKeys()
  owner.value = id
}

/**
 * The localStorage key of the current account's diary draft.
 *
 * @returns Null while nobody is signed in: the composer then keeps no draft.
 */
export function diaryDraftKey(entryType: 'note' | 'dream'): string | null {
  return owner.value === null ? null : `${PREFIX}${owner.value}:draft:${entryType}`
}

/**
 * The localStorage key of the current account's recent diary searches.
 *
 * @returns Null while nobody is signed in: the search bar then keeps none.
 */
export function diaryRecentsKey(): string | null {
  return owner.value === null ? null : `${PREFIX}${owner.value}:recent-searches`
}

/**
 * Remove the diary keys of the account that signed out, and the owner-less
 * keys of older builds. Other accounts' keys stay.
 *
 * @param userId - The account that signed out; null when this page knew none.
 */
export function forgetDiaryMemory(userId: string | null): void {
  dropUnownedKeys()
  if (userId === null) return
  const own = `${PREFIX}${userId}:`
  try {
    const doomed: string[] = []
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (key !== null && key.startsWith(own)) doomed.push(key)
    }
    for (const key of doomed) localStorage.removeItem(key)
  } catch {
    // Storage unavailable: nothing to remove.
  }
}
