// VELO Frontend -- useLayoutMode (FE-303, contract 2.6)
//
// The one way a component learns which layout its family of screens draws.
// The mode is fixed at build time (the skin's brand record), so this returns a
// plain value, not a ref. See platform/layout.ts for the field, the families
// and the CSS-only alternative (`data-layout-<family>` on <html>).
//
//   const goodo = useLayoutMode('diary') === 'goodo'

import { layoutModeOf, type LayoutFamily, type LayoutMode } from '@/platform/layout'

/**
 * The layout mode of a family of screens.
 *
 * @param family - The family of screens, e.g. `diary`.
 * @returns `goodo` when the skin's brand record names it for the family;
 *  `classic` for everything else, the neutral core and the gold skin included.
 */
export function useLayoutMode(family: LayoutFamily): LayoutMode {
  return layoutModeOf(family)
}
