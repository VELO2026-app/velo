// =============================================================================
// VELO Frontend -- Reload the account after a change of its ways in (FE-281)
// =============================================================================
//
// The doors of the signed-in account answer with the account (or nothing);
// the screen reads it from the auth store, so each change ends with a reload
// of GET /users/me. The change itself is already made on the server when the
// reload fails: the screen says so, and the next role-freshness read
// (composables/useRoleFreshness.ts) brings the data in.
// =============================================================================

import { t } from '@/locales'
import { useAuthStore } from '@/stores/auth'
import { useToast } from '@/composables/useToast'

/**
 * A reload of the signed-in account for the security screen's blocks. Call in
 * setup.
 *
 * @returns `refresh()`: resolves once the store holds the account as the
 *   server has it, or -- the reload got no answer -- after a toast that says
 *   the change is made and the screen follows later.
 */
export function useAccountRefresh(): { refresh: () => Promise<void> } {
  const authStore = useAuthStore()
  const toast = useToast()

  async function refresh(): Promise<void> {
    const reached = await authStore.fetchMe()
    if (!reached) toast.info(t('user.screens.security.refreshFailed'))
  }

  return { refresh }
}
