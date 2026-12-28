// =============================================================================
// VELO Frontend -- a master role of the account's own
// =============================================================================
//
// Who offers an admin the master mode: the admin on a phone
// (components/console/phone/PhoneActions.vue) and in the master cabinet
// (components/shared/AdminCabinetNotice.vue).
// =============================================================================

import { computed, type Ref } from 'vue'
import { useAuthStore } from '@/stores/auth'

/**
 * Whether the account has a verified master profile, the backend's own test of
 * the capability. Not `allowedRoles`: for an admin it lists the master role
 * with or without a profile (derive_allowed_roles, backend users/schemas.py).
 *
 * @returns false also while the session has not read it: a sign-in answers
 * without master_application, GET /users/me brings it
 */
export function useHasMasterRole(): Readonly<Ref<boolean>> {
  const authStore = useAuthStore()
  return computed(() => authStore.masterApplication?.status === 'verified')
}
