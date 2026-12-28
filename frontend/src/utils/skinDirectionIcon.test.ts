// =============================================================================
// skinDirectionIcon -- the skin's default direction icon (FE-381)
// =============================================================================
// Pinned here: which drawing a size takes (the small one for the 12 px chips
// only), and that the icon stays one color with the text around it.
// =============================================================================

import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'

import { parseMoodSvg, type MoodSvgNode } from '../../scripts/lib/skin-package.mjs'
import { DIRECTION_MARKS, directionSvg } from '@/platform/skin.test.fixture'
import { createSkinDirectionIcon } from '@/utils/skinDirectionIcon'

/** The tree of a fixture drawing (the engine's own reading of the file). */
function tree(d: string): MoodSvgNode {
  const parsed = parseMoodSvg(directionSvg(d))
  if (!('tree' in parsed)) throw new Error(parsed.error)
  return parsed.tree
}

const both = createSkinDirectionIcon({
  default: tree(DIRECTION_MARKS.default),
  small: tree(DIRECTION_MARKS.small),
})

const drawnAt = (icon: typeof both, size?: number | string) =>
  mount(icon, size === undefined ? {} : { props: { size } }).find('svg')

describe('createSkinDirectionIcon', () => {
  it.each([12, 23, '12'])('takes the small drawing at %s px', (size) => {
    expect(drawnAt(both, size).find('path').attributes('d')).toBe(DIRECTION_MARKS.small)
  })

  it.each([24, 46, undefined])('takes the full drawing at %s px', (size) => {
    expect(drawnAt(both, size).find('path').attributes('d')).toBe(DIRECTION_MARKS.default)
  })

  it('without a small drawing the full one draws the chips too', () => {
    const only = createSkinDirectionIcon({ default: tree(DIRECTION_MARKS.default), small: null })
    expect(drawnAt(only, 12).find('path').attributes('d')).toBe(DIRECTION_MARKS.default)
  })

  it('is sized by the place and keeps currentColor, with no color of its own', () => {
    const svg = drawnAt(both, 46)
    expect(svg.attributes('width')).toBe('46')
    expect(svg.attributes('height')).toBe('46')
    expect(svg.attributes('viewBox')).toBe('0 0 12 12')
    expect(svg.find('path').attributes('stroke')).toBe('currentColor')
    expect(svg.attributes('style')).toBeUndefined()
  })
})
