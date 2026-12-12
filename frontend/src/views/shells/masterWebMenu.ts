// =============================================================================
// VELO Frontend -- the screens the computer workplace menu opens (FE-429)
// =============================================================================
//
// Kept out of utils/masterWeb.ts on purpose: that module is in the startup chunk and
// this list is only read by the workplace shell, which is a lazy chunk.
// =============================================================================

/**
 * The screens the workplace menu (MasterWebSidebar) opens, by exact path. At a
 * computer the menu is the way in and out of these, so their header has no
 * "back" (it brings a phone back to the profile or the dashboard, where the
 * screen was opened from). Keep in step with the sections of that menu.
 */
const MASTER_WEB_MENU_PATHS: ReadonlySet<string> = new Set([
  '/master/dashboard',
  '/master/practices',
  '/master/groups',
  '/master/students',
  '/master/messages',
  '/master/analytics',
  '/master/schools',
  '/master/notifications',
  '/master/finance',
  '/master/promocodes',
  '/master/support',
])

/**
 * Whether `path` is the root screen of a section of the workplace menu.
 *
 * @param path - a route path, without the query
 * @returns true for `/master/groups`, false for `/master/groups/new`
 */
export function isMasterWebMenuPath(path: string): boolean {
  return MASTER_WEB_MENU_PATHS.has(path)
}
