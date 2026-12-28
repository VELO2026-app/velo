// =============================================================================
// VELO Frontend -- the skin's default direction icon, drawn from its trees
// (FE-381)
// =============================================================================
//
// A skin package may carry the icon of a direction that has no artwork of its
// own (assets/direction/, contract 2.12). The build parses each file into a
// tree of the closed SVG vocabulary (scripts/lib/skin-package.mjs) and serves
// the trees as virtual:skin-direction. This module turns them into a component
// with the `size` prop of the core artwork (components/icons/
// IconDirectionDefault.vue), so every place that reads DIRECTION_ICON_FALLBACK
// draws either without knowing which.
//
// Inline, not <img>, for the reason of skinMoodIcon.ts: the lines are
// `currentColor` and take the color of the text around them. The engine refuses
// an `id` in these files, so two icons on a screen have nothing to share and
// the mood icons' per-instance suffixes are not needed here. Not sharing that
// renderer also keeps it out of the startup chunk and its chunk names (FE-434).
// =============================================================================

import { defineComponent, h, type Component, type VNode } from 'vue'
import type { MoodSvgNode, SkinDirectionIcon } from '../../scripts/lib/skin-package.mjs'

/** Below this size (px) the package's small drawing is used: the 12 px method
 *  chips, where the detail of the full one runs together (DSGN-58). Every other
 *  place of a direction icon is 24 px or larger. */
const SMALL_BELOW = 24

/** Draws one node of a tree; `extra` = the props of the root (its size). */
function draw(node: MoodSvgNode, extra: Record<string, unknown> = {}): VNode {
  return h(
    node.tag,
    { ...node.attrs, ...extra },
    (node.children ?? []).map((child) => draw(child)),
  )
}

/**
 * The component of the skin's default direction icon.
 *
 * @param icon - The package's trees: `default`, and `small` or null.
 */
export function createSkinDirectionIcon(icon: SkinDirectionIcon): Component {
  return defineComponent({
    name: 'SkinDirectionIcon',
    props: { size: { type: [Number, String], default: 24 } },
    setup(props) {
      return () => {
        const tree =
          icon.small !== null && Number(props.size) < SMALL_BELOW ? icon.small : icon.default
        return draw(tree, { width: props.size, height: props.size })
      }
    },
  })
}
