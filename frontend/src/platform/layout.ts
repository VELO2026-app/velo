// =============================================================================
// VELO Frontend -- layout modes per family of screens (FE-303, contract 2.6)
// =============================================================================
// A skin cannot change markup (tz-whitelabel 3.5), yet some screens draw two
// layouts that differ in structure, not only in colour (a mode switch in a
// header, other date marks, other links between cards). Both layouts ship in
// the core; the skin's brand record picks one per FAMILY of screens:
//
//   "layouts": { "diary": "alt" }        tokens/brand.tokens.json, contract 2.6
//
// `classic` is the layout every screen had before the field existed (the core
// and the gold skin). `alt` is the alternative one, under a neutral name: no
// brand name lives in the core. An absent record, family or an unknown value
// reads as `classic`, so an older package, the neutral core and a typo all keep
// the layout they always had.
//
// How a screen reads its mode (one way, no duplicated markup unless the two
// layouts really differ in structure):
//   - a component:   const alt = useLayoutMode('diary') === 'alt'   (composables/useLayoutMode.ts)
//   - CSS only:      html[data-layout-diary='alt'] .card { ... }   (set once at start)
// Adding a family: one name in LAYOUT_FAMILIES here AND in LAYOUT_FAMILIES of
// scripts/lib/skin-package.mjs (and the type in skin-package.d.mts);
// platform/layout.test.ts pins the lists together.
// =============================================================================

import { SKIN_LAYOUTS } from 'virtual:skin-brand'
import type { LayoutFamily, LayoutMode } from '../../scripts/lib/skin-package.mjs'
import { setRootAttribute } from '@/platform/dom'

export type { LayoutFamily, LayoutMode }

/** Families of screens whose layout a skin may choose. Mirrors the build-side list. */
export const LAYOUT_FAMILIES: readonly LayoutFamily[] = ['diary', 'analytics', 'checkin']

/** The built-in layout modes. Mirrors the build-side list. */
export const LAYOUT_MODES: readonly LayoutMode[] = ['classic', 'alt']

/** The layout a family draws when the skin names none. */
const DEFAULT_LAYOUT_MODE: LayoutMode = 'classic'

/**
 * The layout mode a family of screens draws.
 *
 * @param family - The family of screens.
 * @param layouts - The skin's `layouts` record (the build's, unless a test passes its own).
 * @returns The mode the record names; `classic` for an absent family or an unknown value.
 */
export function layoutModeOf(
  family: LayoutFamily,
  layouts: Readonly<Partial<Record<string, string>>> = SKIN_LAYOUTS,
): LayoutMode {
  const mode = layouts[family]
  return LAYOUT_MODES.find((known) => known === mode) ?? DEFAULT_LAYOUT_MODE
}

/**
 * Put every family's mode on `<html>` as `data-layout-<family>="<mode>"`, so CSS
 * can branch on a layout without a class in every template. Called once, before
 * the app mounts.
 *
 * @param layouts - The skin's `layouts` record (the build's, unless a test passes its own).
 */
export function applyLayoutAttributes(
  layouts: Readonly<Partial<Record<string, string>>> = SKIN_LAYOUTS,
): void {
  for (const family of LAYOUT_FAMILIES) {
    setRootAttribute(`data-layout-${family}`, layoutModeOf(family, layouts))
  }
}
