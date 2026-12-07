// =============================================================================
// VELO Frontend -- the two tracks of VSwitch (FE-348)
// =============================================================================
// The knob moves, but the track colour is what tells "off" from "on" at a glance.
// A skin may draw its borders in its primary colour; an off track read from
// --velo-border then paints exactly like the on track. It reads its own token
// instead, the paler palette step the Figma kit draws. happy-dom does not compute
// SFC styles, so the rules and the registry are read as text.
// =============================================================================

import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { declarationsOf } from './declarationsOf.test.fixture'
import { colorOf, luminance, type Rgb } from './color.test.fixture'

const switchSfc = readFileSync(
  resolve(process.cwd(), '../packages/velo-ui/src/components/VSwitch/VSwitch.vue'),
  'utf8',
)

const track = (selector: string, skin: Record<string, string>): Rgb =>
  colorOf(declarationsOf(switchSfc, selector)['background'] ?? '', { skin })

describe('VSwitch tracks (FE-348)', () => {
  it.each([
    ['the core palette', {}],
    ['a skin with borders in its primary colour', { '--velo-border': 'var(--velo-primary)' }],
  ])('%s: the off track is paler than the on track', (_name, skin) => {
    expect(luminance(track('.v-switch', skin))).toBeGreaterThan(
      luminance(track('.v-switch--on', skin)),
    )
  })
})
