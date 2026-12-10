// =============================================================================
// VELO Frontend -- who gets the app on a computer (FE-411)
// =============================================================================
//
// Owner 11.12: in a build with the master's computer workplace the app in a
// computer browser is for masters. Anyone else signed in gets the web stub
// (views/auth/WebStubView.vue) instead of the app in a phone column. Not
// affected: a phone, Telegram, a build without VITE_MASTER_WEB.
//
// A computer here is a browser with a mouse or with a window large enough:
// narrowing the window does not open the app.
//
// Open to anyone signed in, so that no way to the role and no link dies here:
// the master invitation and application, the school and group invitations, and
// the web console (its own guard decides who is in).
//
// While login_email is on nothing is stubbed: an account made by e-mail has no
// other way into the app from a browser (owner 1.12, views/auth/webStub.ts).
// =============================================================================

import { computed, ref, type Ref } from 'vue'
import { useRoute } from 'vue-router'
import { useMediaQuery } from '@/composables/useMediaQuery'
import { platform } from '@/platform'
import { isOptionEnabled } from '@/platform/instance'
import { useAuthStore } from '@/stores/auth'
import { CONSOLE_WIDE_QUERY } from '@/utils/console/access'
import { isMouseBrowser } from '@/utils/masterWeb'

/** Route names that are one action each, not the app. */
const OPEN_TO_ALL: ReadonlySet<unknown> = new Set([
  'master-invite',
  'master-apply',
  'master-pending',
  'school-join',
  'school-master-offer',
  'group-join',
])

/**
 * Whether the account has the master role: it is in it now, its master profile
 * is verified, or it is an admin who switched to the user role (offered the
 * master role, and needs the app to switch back).
 */
function hasMasterRole(auth: ReturnType<typeof useAuthStore>): boolean {
  if (auth.role === 'master') return true
  if (auth.masterApplication?.status === 'verified') return true
  return auth.role === 'user' && auth.allowedRoles.includes('master')
}

/**
 * Whether the signed-in visitor gets the web stub on the current screen.
 * Call it in a component's setup.
 *
 * @returns a ref that stays false in a build without VITE_MASTER_WEB
 */
export function useMastersOnlyStub(): Readonly<Ref<boolean>> {
  if (!__MASTER_WEB__) return ref(false)

  const route = useRoute()
  const auth = useAuthStore()
  const large = useMediaQuery(CONSOLE_WIDE_QUERY)

  return computed(() => {
    if (platform.name === 'telegram') return false
    if (!large.value && !isMouseBrowser()) return false
    if (isOptionEnabled('login_email')) return false
    // No name: the first navigation is not resolved yet.
    if (route.meta.web === true || route.name === undefined) return false
    if (OPEN_TO_ALL.has(route.name)) return false
    return !hasMasterRole(auth)
  })
}
