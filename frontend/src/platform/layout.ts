// =============================================================================
// VELO Frontend -- layout modes per family of screens (FE-303, contract 2.6)
// =============================================================================
// A skin cannot change markup (tz-whitelabel 3.5), yet some screens draw two
// layouts that differ in structure, not only in colour (the Goodo diary: a
// mode switch, half-moon dates, dashed links). Both layouts ship in the core;
// the skin's brand record picks one per FAMILY of screens:
//
//   "layouts": { "diary": "goodo" }      tokens/brand.tokens.json, contract 2.6
//
// `classic` is the layout every screen had before the field existed (the core
// and the gold skin). An absent record, family or an unknown value reads as
// `classic`, so an older package, the neutral core and a typo all keep the
// layout they always had.
//
// How a screen reads its mode (one way, no duplicated markup unless the two
// layouts really differ in structure):
//   - a component:   const mode = useLayoutMode('diary')   (composables/useLayoutMode.ts)
//   - CSS only:      html[data-layout-diary='goodo'] .card { ... }   (set once at start)
// Adding a family: one name in LAYOUT_FAMILIES here AND in LAYOUT_FAMILIES of
// scripts/lib/skin-package.mjs (platform/layout.test.ts pins the two lists).
// =============================================================================

import { SKIN_LAYOUTS } from 'virtual:skin-brand'
import { setRootAttribute } from '@/platform/dom'

/** Families of screens whose layout a skin may choose. Mirrors the build-side list. */
export const LAYOUT_FAMILIES = ['diary', 'checkin'] as const
/** A family of screens. */
export type LayoutFamily = (typeof LAYOUT_FAMILIES)[number]

/** The built-in layout modes. Mirrors the build-side list. */
export const LAYOUT_MODES = ['classic', 'goodo'] as const
/** A layout mode. */
export type LayoutMode = (typeof LAYOUT_MODES)[number]

/** The layout a family draws when the skin names none. */
export const DEFAULT_LAYOUT_MODE: LayoutMode = 'classic'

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

/** The attribute of a family on `<html>`: `data-layout-<family>`. */
export function layoutAttribute(family: LayoutFamily): string {
  return `data-layout-${family}`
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
    setRootAttribute(layoutAttribute(family), layoutModeOf(family, layouts))
  }
}
