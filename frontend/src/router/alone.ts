// =============================================================================
// VELO Frontend -- user screens that open alone at a computer (FE-425)
// =============================================================================
//
// Owner 11.12: at a computer a master or an admin has no user zone. Owner 12.12:
// a link must still open its screen. So the user screens a link leads to, and
// the steps of their own actions, open ALONE: without the zone's tab bar, and
// with no way into the rest of the zone -- any other /user address still leads
// to the home of the role. Their "back" is in each screen (`goBack`).
//
// Imported only dynamically (router/guards.ts, userZoneGuard): not at startup.
// A static import anywhere would split the chunk and cost startup bytes.
// =============================================================================

import type { RouteLocationNormalized } from 'vue-router'
import { useAuthStore } from '@/stores/auth'

/** Route names of the user screens that open alone. */
const ALONE: ReadonlySet<unknown> = new Set([
  // Where a startapp value, and so an /open/<value> link, lands in the user
  // zone (router/deepLinks.ts).
  'practice-detail',
  'practice-live',
  'user-feedback',
  'waitlist-confirm',
  'user-topup',
  'user-school',
  'user-support',
  'user-chat',
  // The steps those screens' own actions lead to.
  'user-booking-confirmed',
  'user-checkin',
  'user-reflection',
])

/**
 * What a `/user` address gets at a computer: a master or an admin gets the
 * screen alone (`meta.alone`, for the shell and the screen's "back") or the home
 * of the role; anyone else gets the screen as it is.
 *
 * @remarks FE-428: the one address that leads elsewhere than home is an admin's
 * own notification settings (where the "unsubscribe" link of a mailing letter
 * lands): the console has a screen of the same settings, so it opens there.
 *
 * @param to - the navigation's target
 * @returns true to let it through, or where to go instead
 */
export default function userZoneAtComputer(to: RouteLocationNormalized): true | { path: string } {
  const role = useAuthStore().role
  if (role !== 'master' && role !== 'admin') return true
  if (role === 'admin' && to.name === 'user-notifications') return { path: '/admin/notifications' }
  if (!ALONE.has(to.name)) return { path: `/${role}/dashboard` }
  to.meta.alone = true
  return true
}
