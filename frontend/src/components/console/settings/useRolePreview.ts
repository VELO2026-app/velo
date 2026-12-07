// =============================================================================
// VELO Frontend -- look at the console as another role (FE-270, demo only)
// =============================================================================
//
// The roles matrix and the demo banner switch the role through here: the
// viewer's levels are read again before the promise settles, so the menu and
// the guard already answer for the new role. A failure is one toast.
// =============================================================================

import { t } from '@/locales'
import { previewAdminRole } from '@/api/adminAccess'
import { useAdminMutation } from '@/composables/queries/admin'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'

/** Switch the role the console is looked at as. */
export function useRolePreview() {
  const toast = useToast()
  const mutation = useAdminMutation('previewRole', (roleId: string | null) =>
    previewAdminRole(roleId),
  )

  /**
   * @param roleId - the role to look as, or null for the owner
   * @returns whether the role changed
   */
  async function viewAs(roleId: string | null): Promise<boolean> {
    try {
      await mutation.mutateAsync(roleId)
      return true
    } catch (e) {
      toast.error(extractApiError(e, t('console.settings.demo.switchFailed')))
      return false
    }
  }

  return { viewAs, busy: mutation.isLoading }
}
