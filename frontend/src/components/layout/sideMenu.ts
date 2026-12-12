// =============================================================================
// VELO Frontend -- what a SideMenu shows (FE-411)
// =============================================================================
//
// Here, not in SideMenu.vue: types exported from an SFC are invisible to the
// type-aware lint (router/tabs.ts, TabItem).
// =============================================================================

import type { Component } from 'vue'
import type { RouteLocationRaw } from 'vue-router'

/** One section of the menu. */
export interface SideMenuItem {
  key: string
  label: string
  icon: Component
  to: RouteLocationRaw
  active: boolean
  /** A live counter beside the label; absent or 0 shows none. */
  count?: number | undefined
  /**
   * A dot with no number (something unread, FE-429): this is its accessible
   * text. Absent shows none. The folded rail puts it on the icon, like a counter.
   */
  dot?: string | undefined
}

/** A run of sections, with a caption or without one. */
export interface SideMenuGroup {
  key: string
  caption: string | null
  items: readonly SideMenuItem[]
}

/** A button under the sections (a change of mode, another cabinet). */
export interface SideMenuAction {
  /** Also the tail of the button's test id. */
  key: string
  label: string
  icon: Component
}

/** The account card at the bottom. */
export interface SideMenuMe {
  name: string
  caption: string
  avatar?: string | undefined
  /** With an address the card is a link (the account's own screen). */
  to?: RouteLocationRaw | undefined
  /** The linked screen is the current one. */
  active?: boolean | undefined
  /**
   * What the link opens, where the caption does not say it (the card shows a
   * role, not a screen): the card's tooltip and part of its accessible name.
   */
  opens?: string | undefined
}
