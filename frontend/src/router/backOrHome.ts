import type { Router } from 'vue-router'
import { historyHasBack } from '@/platform/history'

/**
 * "Back" of a screen the app can open on (router/deepLinks.ts): the previous
 * screen, or the zone's home when there is none.
 *
 * @remarks FE-467: a notification button launches the app straight on its
 * screen, so the history is empty and a bare router.back() does nothing. Any
 * screen a startapp value lands on leaves through here. `user-dashboard` also
 * serves a master or an admin: zoneHomeGuard takes them on to their own home.
 */
export function backOrHome(router: Router, home: 'user-dashboard' | 'master-dashboard'): void {
  if (historyHasBack()) router.back()
  else void router.replace({ name: home })
}
