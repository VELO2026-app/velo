// =============================================================================
// VELO Frontend -- an account in the admin role in the master cabinet (FE-549)
// =============================================================================
//
// The server answers every master request to role=master only, so such an
// account gets a notice in place of the cabinet
// (components/shared/AdminCabinetNotice.vue). Both master shells ask here.
// =============================================================================

import { ref, watch, type Ref } from 'vue'
import { useRoute } from 'vue-router'
import { useAuthStore } from '@/stores/auth'

/**
 * Whether the notice stands in place of the master cabinet. Call it in the
 * setup of a master shell.
 *
 * @remarks Asked when the shell opens and on every change of screen, not on
 * every change of role. The role also changes under an open screen -- a poll
 * after a switch on another device -- and taking the screen away would end a
 * live call and drop what is typed. The other way round the notice goes at
 * once: it has nothing to lose, and the cabinet must not be drawn before the
 * server has made the account a master.
 *
 * @returns true while the notice stands
 */
export function useAdminInCabinet(): Readonly<Ref<boolean>> {
  const authStore = useAuthStore()
  const route = useRoute()
  const isAdmin = (): boolean => authStore.role === 'admin'
  const standing = ref(isAdmin())
  watch(
    () => route.path,
    () => {
      standing.value = isAdmin()
    },
  )
  watch(
    () => authStore.role,
    () => {
      if (!isAdmin()) standing.value = false
    },
  )
  return standing
}
