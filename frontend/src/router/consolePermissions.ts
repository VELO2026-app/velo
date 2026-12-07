// =============================================================================
// VELO Frontend -- a console screen of a module the role may not open (FE-270)
// =============================================================================
//
// The menu hides such a module; this is the door behind a typed or saved
// link: it opens the "no access" screen instead of the module's. Loaded and
// run by the access guard in a demo build only (router/guards.ts), where the
// levels exist (api/adminAccess.ts). The screens' data is not protected by
// this -- the server decides that (BE-252).
// =============================================================================

import type { RouteLocationNormalized, RouteLocationRaw } from 'vue-router'
import { loadMyAdminAccess } from '@/composables/queries/admin'
import { isOptionEnabled } from '@/platform/instance'
import {
  CONSOLE_MODULES,
  consoleAllows,
  consoleModuleOf,
  consoleModuleVisible,
  consoleRouteName,
} from '@/utils/console/modules'

/**
 * Let a console screen open only when the role may open its module.
 *
 * The dashboard is also the console's home (a bare /admin, the role switch and
 * the home redirects all lead there), so those take a role without it to the
 * first module it may open. "No access" is for the dashboard's own address
 * opened as the page.
 *
 * @param to - the navigation's target
 * @param from - where it starts; no matched record means the page just loaded
 * @returns true, the first open module, or the "no access" screen naming the
 *   module. Unknown levels (the request failed) let the navigation on: a
 *   network error is not a verdict, and the module's own requests answer for
 *   themselves.
 */
export async function consolePermissionGuard(
  to: Pick<RouteLocationNormalized, 'name' | 'redirectedFrom'>,
  from: Pick<RouteLocationNormalized, 'matched'>,
): Promise<true | RouteLocationRaw> {
  const module = consoleModuleOf(to.name)
  if (module === null) return true
  const mine = await loadMyAdminAccess()
  if (mine === undefined || consoleAllows(mine.access, module)) return true
  const ownAddress = from.matched.length === 0 && to.redirectedFrom === undefined
  if (module === 'dashboard' && !ownAddress) {
    const first = CONSOLE_MODULES.find((m) => consoleModuleVisible(m, isOptionEnabled, mine.access))
    if (first) return { name: consoleRouteName(first.key), replace: true }
  }
  return { name: 'console-no-access', query: { module }, replace: true }
}
