// =============================================================================
// VELO Frontend -- self role-switch action (extracted from RoleSwitchSection,
// FE-415)
// =============================================================================
//
// One action for every control that switches the account's own role: the
// profile screens (components/shared/RoleSwitchSection.vue) and the console
// device stub (components/console/ConsoleDeviceStub.vue). The switch
// rewrites the role server-side; we reset uiMode and navigate to the target
// role's dashboard so the whole shell (tabs, guards) re-resolves.
// =============================================================================

import { ref, type Ref } from 'vue'
import { useRouter } from 'vue-router'
import { useToast } from '@/composables/useToast'
import { t } from '@/locales'
import { useAuthStore } from '@/stores/auth'
import { useUiStore } from '@/stores/ui'
import { masterApprovedSeenKey } from '@/utils/constants'
import type { UserRole } from '@/api/types'

const ROLE_DASHBOARD: Record<UserRole, string> = {
  user: 'user-dashboard',
  master: 'master-dashboard',
  admin: 'console-dashboard',
}

/**
 * Switch the signed-in account to another of its roles and open that role's
 * home screen; a failure is told with a toast and the person stays put.
 *
 * @returns `switching`, true while a switch is running (a second call is
 *   ignored then), and `switchTo`, which never throws.
 */
export function useRoleSwitch(): {
  switching: Readonly<Ref<boolean>>
  switchTo: (target: UserRole) => Promise<void>
} {
  const router = useRouter()
  const authStore = useAuthStore()
  const uiStore = useUiStore()
  const toast = useToast()
  const switching = ref(false)

  async function switchTo(target: UserRole): Promise<void> {
    if (switching.value) return
    switching.value = true
    try {
      // MA3: a role='user' account that just gained master capability (verified
      // application) never saw the approval title
      // (i18n:masterScreens.masterPending.approved.title) if it self-switches
      // from here instead of landing on /master/pending naturally. Detour
      // through it ONCE -- MasterPendingView's own enter-cabinet button
      // (i18n:masterScreens.masterPending.enterCabinet) (enterMasterMode) does
      // the real switchRole+dashboard-push and marks masterApprovedSeenKey, so
      // every later self-switch (here or elsewhere) goes straight through as
      // before. Admins switching INTO master mode (role !== 'user') are
      // unaffected -- that's a preview, not a "freshly verified" moment.
      const userId = authStore.user?.id
      if (
        target === 'master' &&
        authStore.role === 'user' &&
        userId &&
        localStorage.getItem(masterApprovedSeenKey(userId)) !== '1'
      ) {
        await router.push({ name: 'master-pending' })
        return
      }
      await authStore.switchRole(target)
      // Drop any user-mode preview so the native shell of the new role shows.
      uiStore.setUiMode('default')
      await router.push({ name: ROLE_DASHBOARD[target] })
    } catch {
      toast.error(t('roleSwitch.failed'))
    } finally {
      switching.value = false
    }
  }

  return { switching, switchTo }
}
