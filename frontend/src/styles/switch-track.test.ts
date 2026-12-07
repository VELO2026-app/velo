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

const variablesCss = readFileSync(
  resolve(process.cwd(), 'src/styles/variables.css'),
  'utf8',
).replace(/\/\*[\s\S]*?\*\//g, '')

const switchSfc = readFileSync(
  resolve(process.cwd(), '../packages/velo-ui/src/components/VSwitch/VSwitch.vue'),
  'utf8',
)

/** The colour a var() chain ends at, a skin's own declarations taking precedence. */
function colour(value: string, skin: Record<string, string>): string {
  const name = /^var\((--[\w-]+)\)$/.exec(value)?.[1]
  if (!name) return value
  const next = skin[name] ?? new RegExp(`${name}:\\s*([^;]+);`).exec(variablesCss)?.[1]
  if (!next) throw new Error(`${name} is not a registry token`)
  return colour(next.trim(), skin)
}

/** WCAG relative luminance of a #rrggbb colour. */
function luminance(hex: string): number {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) throw new Error(`unsupported colour: ${hex}`)
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((at) => {
    const s = parseInt(hex.slice(at, at + 2), 16) / 255
    return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4)
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

const track = (selector: string, skin: Record<string, string>): string =>
  colour(declarationsOf(switchSfc, selector)['background'] ?? '', skin)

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
