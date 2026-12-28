// =============================================================================
// VELO Frontend -- switching the account's role (self role-switch)
// =============================================================================
//
// The one way into another role, shared by the profile rows
// (components/shared/RoleSwitchSection.vue), the admin on a phone
// (components/console/phone/PhoneActions.vue, FE-415), the admin in the master
// cabinet (components/shared/AdminCabinetNotice.vue, FE-549) and, on a computer
// (FE-411), the side menus and the web stub. The server decides which roles an
// account has (authStore.allowedRoles) and enforces it.
// =============================================================================

import { ref, type Ref } from 'vue'
import { useRouter } from 'vue-router'
import { heldByLeaveGate } from '@/composables/useLeaveGate'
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
 * Switch to a role and open its home screen. Call it in a component's setup.
 *
 * @returns `switchTo`, and `switching` while a switch is on its way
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
    // The server changes the role before the screen is left: ask first (FE-535).
    if (heldByLeaveGate(() => void switchTo(target))) return
    switching.value = true
    try {
      // MA3: a role='user' account that just gained master capability (verified
      // application) never saw the approval title
      // (i18n:masterScreens.masterPending.approved.title) if it self-switches
      // from here instead of landing on /master/pending naturally. Detour
      // through it ONCE -- MasterPendingView's own enter-cabinet button
      // (i18n:masterScreens.masterPending.enterCabinet) (enterMasterMode) does
      // the real switchRole+dashboard-push and marks masterApprovedSeenKey, so
      // every later self-switch goes straight through. Admins switching INTO
      // master mode (role !== 'user') are unaffected -- that's a preview, not a
      // "freshly verified" moment.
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
      if (authStore.role !== target) await authStore.switchRole(target)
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
