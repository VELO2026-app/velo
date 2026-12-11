// =============================================================================
// VELO Frontend -- the bottom of the staff side menus (FE-411)
// =============================================================================
//
// On a computer the master's menu and the admin console's end the same way
// (components/layout/SideMenu.vue): the switch to the other of the two roles,
// when the account has it, and sign-out. Neither offers a user mode.
// =============================================================================

import { computed, ref, type ComputedRef, type Ref } from 'vue'
import { useRouter } from 'vue-router'
import { IconLogout, IconUserMode } from '@/components/icons'
import type { SideMenuAction } from '@/components/layout/sideMenu'
import { useRoleSwitch } from '@/composables/useRoleSwitch'
import { t } from '@/locales'
import { useAuthStore } from '@/stores/auth'

/**
 * Sign-out behind its question: the staff menus and the console's stub of a
 * small window. Call it in a component's setup.
 *
 * @returns whether the question is open, whether sign-out is on its way, and
 *   the sign-out itself
 */
export function useSignOut(): {
  asked: Ref<boolean>
  leaving: Ref<boolean>
  signOut: () => Promise<void>
} {
  const auth = useAuthStore()
  const router = useRouter()
  const asked = ref(false)
  const leaving = ref(false)

  async function signOut(): Promise<void> {
    if (leaving.value) return
    leaving.value = true
    try {
      await auth.logout()
      await router.replace({ path: '/' })
    } finally {
      leaving.value = false
      asked.value = false
    }
  }

  return { asked, leaving, signOut }
}

/**
 * The footer actions of a staff menu. Call it in a component's setup.
 *
 * @param other - the role the menu switches to
 * @param label - the text of that switch (read per render: it may be translated)
 * @returns the actions, their handler, and the state of the sign-out question
 */
export function useStaffMenu(
  other: 'master' | 'admin',
  label: () => string,
): {
  actions: ComputedRef<SideMenuAction[]>
  onAction: (key: string) => void
  asked: Ref<boolean>
  leaving: Ref<boolean>
  signOut: () => Promise<void>
} {
  const auth = useAuthStore()
  const { switchTo } = useRoleSwitch()
  const { asked, leaving, signOut } = useSignOut()

  const actions = computed<SideMenuAction[]>(() => [
    ...(auth.allowedRoles.includes(other)
      ? [{ key: 'switch-role', label: label(), icon: IconUserMode }]
      : []),
    { key: 'sign-out', label: t('auth.web.signOut'), icon: IconLogout },
  ])

  function onAction(key: string): void {
    if (key === 'switch-role') void switchTo(other)
    if (key === 'sign-out') asked.value = true
  }

  return { actions, onAction, asked, leaving, signOut }
}
