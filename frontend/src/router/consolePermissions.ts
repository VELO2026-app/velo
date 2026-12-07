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
import { consoleAllows, consoleModuleOf } from '@/utils/console/modules'

/**
 * Let a console screen open only when the role may open its module.
 *
 * @param to - the navigation's target
 * @returns true, or the "no access" screen naming the module. Unknown levels
 *   (the request failed) let the navigation on: a network error is not a
 *   verdict, and the module's own requests answer for themselves.
 */
export async function consolePermissionGuard(
  to: Pick<RouteLocationNormalized, 'name'>,
): Promise<true | RouteLocationRaw> {
  const module = consoleModuleOf(to.name)
  if (module === null) return true
  const mine = await loadMyAdminAccess()
  if (mine === undefined || consoleAllows(mine.access, module)) return true
  return { name: 'console-no-access', query: { module }, replace: true }
}
