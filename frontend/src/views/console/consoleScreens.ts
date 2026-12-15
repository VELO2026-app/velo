// ======================================================================// VELO Frontend -- the screens of the web console, by route name (FE-262)
// ======================================================================//
// routes/console.ts is in the start-up chunk; a lazy import there per
// screen would put a preload list per screen in that chunk, and the bundle
// budget would grow with every module. That file imports only this module,
// once and lazily; the per-screen imports live here, in a lazy chunk. A
// record's component resolves through loadConsoleScreen, so the router
// still waits for the screen itself before it switches (the view
// transition, the first-screen splash and the chunk-error path stay as for
// any lazy route). A new screen: its record in routes/console.ts and its
// loader below.
// ======================================================================
import type { Component } from 'vue'
import type { ConsoleRouteName } from '@/utils/console/modules'

type Loader = () => Promise<{ default: Component }>

const placeholder: Loader = () => import('@/views/console/ConsolePlaceholderView.vue')

/** The screens that have replaced the placeholder. */
const SCREENS: Partial<Record<ConsoleRouteName, Loader>> = {
  'console-dashboard': () => import('@/views/console/ConsoleDashboardView.vue'),
  'console-analytics': () => import('@/views/console/ConsoleAnalyticsView.vue'),
  'console-masters': () => import('@/views/console/people/ConsoleMastersView.vue'),
  'console-masters-detail': () => import('@/views/console/people/ConsoleMasterDetailView.vue'),
  'console-masters-new-practice': () =>
    import('@/views/console/people/ConsoleMasterPracticeNewView.vue'),
  'console-users': () => import('@/views/console/people/ConsoleUsersView.vue'),
  // Schools and companies in one table, and the card of either: the type and
  // the price are real, the rest of a company shows in a demo build only
  // (utils/console/companyCapabilities.ts).
  'console-schools': () => import('@/views/console/people/ConsoleCompaniesView.vue'),
  'console-schools-detail': () => import('@/views/console/people/ConsoleCompanyDetailView.vue'),
  'console-practices': () => import('@/views/console/ConsolePracticesView.vue'),
  'console-practices-detail': () => import('@/views/console/ConsolePracticeDetailView.vue'),
  'console-catalog': () => import('@/views/console/ConsoleCatalogView.vue'),
  'console-moderation': () => import('@/views/console/ConsoleModerationView.vue'),
  'console-support': () => import('@/views/console/ConsoleSupportView.vue'),
  'console-finance': () => import('@/views/console/ConsoleFinanceView.vue'),
  'console-notifications': () => import('@/views/console/ConsoleNotificationsView.vue'),
  // The instance's values (FE-436); a demo build has the whole module below.
  'console-settings': () => import('@/views/console/ConsoleInstanceSettingsView.vue'),
}

/**
 * The screen module of a console route, or the placeholder for a module
 * that has not moved yet.
 *
 * @param name - the route name
 */
export function loadConsoleScreen(name: ConsoleRouteName): Promise<{ default: Component }> {
  // FE-270: the roles, the team, the journal and the "no access" screen live
  // on data only a demo build has; a normal build keeps the settings to the
  // instance and "no access" to the placeholder.
  if (__FINANCE_DEMO__) {
    if (name === 'console-settings') return import('@/views/console/ConsoleSettingsView.vue')
    if (name === 'console-no-access') return import('@/views/console/ConsoleNoAccessView.vue')
  }
  return (SCREENS[name] ?? placeholder)()
}
