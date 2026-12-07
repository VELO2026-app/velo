// =============================================================================
// VELO Frontend -- the web console's modules (FE-262)
// =============================================================================
//
// The console is the instance admin, a web app at CONSOLE_BASE (/admin). A module
// is one menu item and the unit of access: a module the instance does not
// have (an instance option is off) is not in the menu at all -- Finance
// is the payments option's admin surface (promo codes, payouts) unless the
// build has the finance reports (consoleModuleOption), Schools the
// schools option's. The permissions of the admin's role join the same filter
// (consoleModuleVisible, FE-270). The backend has no roles yet, so only a demo
// build has levels to filter by (api/adminAccess.ts); elsewhere the admin
// role sees every module.
//
// Another instance (a skin) changes only the look through tokens; a
// different set of items comes from instance options, never from the skin
// name.
//
// Plain data on purpose: the router reads it, so it must not pull the menu
// icons into the app chunk (they live in nav.ts, loaded with the shell).
// =============================================================================

import type { OptionName } from '@/platform/instance'
import { consoleFinanceReports } from '@/utils/console/options'

/** A console module key: the menu item and the access unit. */
export type ConsoleModuleKey =
  | 'dashboard'
  | 'masters'
  | 'users'
  | 'schools'
  | 'practices'
  | 'catalog'
  | 'moderation'
  | 'support'
  | 'finance'
  | 'analytics'
  | 'mail'
  | 'settings'

/** A menu group: a run of modules under one caption. */
export type ConsoleGroupKey =
  'overview' | 'people' | 'content' | 'requests' | 'money' | 'growth' | 'system'

/**
 * A live counter a menu item can show: the admin stats query, or the payout
 * queue (`pendingPayouts`, a demo build only -- ConsoleSidebar.vue).
 */
export type ConsoleBadgeSource = 'pendingVerifications' | 'pendingModeration' | 'pendingPayouts'

/** One console module as the menu and the router see it. */
export interface ConsoleModule {
  /** Module key; the route name is `console-<key>`. */
  readonly key: ConsoleModuleKey
  /** Menu group the item sits in. */
  readonly group: ConsoleGroupKey
  /** Instance option the module needs; off -- the module is not there. */
  readonly option?: OptionName
  /** Live counter shown next to the item. */
  readonly badge?: ConsoleBadgeSource
}

/** How much of a module an admin role may use, from nothing to everything
 *  (BE-252; api/adminAccess.ts carries the proposed contract). */
export type AccessLevel = 'none' | 'view' | 'manage'

/** A role's level in every module. */
export type ModuleAccess = Record<ConsoleModuleKey, AccessLevel>

/** Where the console lives (FE-272: the admin zone; /console until then). */
export const CONSOLE_BASE = '/admin'

/** Every console module, in menu order. */
export const CONSOLE_MODULES: readonly ConsoleModule[] = [
  { key: 'dashboard', group: 'overview' },
  { key: 'masters', group: 'people', badge: 'pendingVerifications' },
  { key: 'users', group: 'people' },
  { key: 'schools', group: 'people', option: 'schools' },
  { key: 'practices', group: 'content' },
  { key: 'catalog', group: 'content' },
  { key: 'moderation', group: 'requests', badge: 'pendingModeration' },
  { key: 'support', group: 'requests' },
  { key: 'finance', group: 'money', option: 'payments', badge: 'pendingPayouts' },
  { key: 'analytics', group: 'growth' },
  { key: 'mail', group: 'growth' },
  { key: 'settings', group: 'system' },
]

/**
 * The instance option a module needs in this build. Finance is the payments
 * option's until the build also has the finance reports: they work without
 * payments, so the module stays.
 */
export function consoleModuleOption(module: ConsoleModule): OptionName | undefined {
  if (module.key === 'finance' && consoleFinanceReports() !== null) return undefined
  return module.option
}

/**
 * Whether the admin's role may open a module: any level but `none`.
 *
 * @param access - the role's levels; null where no permissions exist (then
 *   every module is allowed)
 * @param key - the module
 */
export function consoleAllows(access: ModuleAccess | null, key: ConsoleModuleKey): boolean {
  return access === null || access[key] !== 'none'
}

/**
 * Whether the admin's role may act in a module, not only look at it. With
 * levels at hand only `manage` acts: a module they do not name and a level
 * the console does not know do not. With no levels at all (null) it may.
 *
 * @param access - the role's levels; null where no permissions exist
 * @param key - the module
 */
export function consoleManages(access: ModuleAccess | null, key: ConsoleModuleKey): boolean {
  return access === null || access[key] === 'manage'
}

/**
 * Whether a module is in the menu: the instance has its option and the role
 * may open it.
 *
 * @param module - the module
 * @param optionEnabled - whether an instance option is on
 * @param access - the role's levels, or null (consoleAllows)
 */
export function consoleModuleVisible(
  module: ConsoleModule,
  optionEnabled: (option: OptionName) => boolean,
  access: ModuleAccess | null,
): boolean {
  const option = consoleModuleOption(module)
  if (option !== undefined && !optionEnabled(option)) return false
  return consoleAllows(access, module.key)
}

/** A console route name: a module's screen or a screen inside a module. */
export type ConsoleRouteName =
  | `console-${ConsoleModuleKey}`
  | 'console-masters-detail'
  | 'console-practices-detail'
  | 'console-schools-detail'
  | 'console-no-access'

/** The route name of a module's main screen. */
export function consoleRouteName<K extends ConsoleModuleKey>(key: K): `console-${K}` {
  return `console-${key}`
}

/** Whether a group shows its caption (i18n:console.groups.<key>); the
 *  overview group (the dashboard alone) has none. */
export function groupHasCaption(key: ConsoleGroupKey): boolean {
  return key !== 'overview'
}

/**
 * The module a console route belongs to: `console-<module>` or a nested
 * screen named `console-<module>-<screen>` (a master's card, a practice).
 */
export function consoleModuleOf(routeName: unknown): ConsoleModuleKey | null {
  if (typeof routeName !== 'string' || !routeName.startsWith('console-')) return null
  const rest = routeName.slice('console-'.length)
  const found = CONSOLE_MODULES.find((m) => rest === m.key || rest.startsWith(`${m.key}-`))
  return found?.key ?? null
}

/**
 * The levels as they arrived, made safe to act on: a module the answer leaves
 * out, and a level other than `view` or `manage`, read as `none`. So an answer
 * this build does not understand opens nothing and shows no money.
 *
 * @param received - the levels of the answer, or nothing at all
 */
export function knownLevels(
  received: Partial<Record<ConsoleModuleKey, unknown>> | null | undefined,
): ModuleAccess {
  return Object.fromEntries(
    CONSOLE_MODULES.map(({ key }) => {
      const level = received?.[key]
      return [key, level === 'view' || level === 'manage' ? level : 'none']
    }),
  ) as ModuleAccess
}
