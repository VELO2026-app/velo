// =============================================================================
// VELO Frontend -- colour math for the CSS contract tests
// =============================================================================
// happy-dom does not compute styles, so a test that pins a contrast rule follows
// a token to its colour by itself and applies the WCAG 2.x formulas. Test-only:
// imported by *.test.ts, never by the app.
// =============================================================================

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

/** sRGB channels, 0-255. */
export type Rgb = [number, number, number]

// Read from disk off the project root vitest runs from: vite's ?raw glob hands
// CSS back empty under the css:false pipeline. Comments go first, so a value
// cited in prose cannot satisfy a check.
const variablesCss = readFileSync(
  resolve(process.cwd(), 'src/styles/variables.css'),
  'utf8',
).replace(/\/\*[\s\S]*?\*\//g, '')

/** The declared value of a registry token ("" when there is no such token).
 *  @internal */
export function tokenValue(name: string): string {
  return new RegExp(`${name}:\\s*([^;]+);`).exec(variablesCss)?.[1]?.trim() ?? ''
}

/** What a colour is resolved against. */
export interface ColorContext {
  /** A skin's own declarations, taking precedence over the registry. */
  skin?: Record<string, string>
  /** The surface a translucent colour lies on; white by default. */
  over?: Rgb
}

/** A colour and how much of it covers what is under it. */
interface Paint {
  rgb: Rgb
  alpha: number
}

const MIX = /^color-mix\(\s*in srgb,\s*(.+?)\s+(\d+)%,\s*(.+?)\s*\)$/

function paint(value: string, skin: Record<string, string>): Paint {
  const v = value.trim()
  if (v === 'transparent') return { rgb: [0, 0, 0], alpha: 0 }
  const alias = /^var\((--[\w-]+)\)$/.exec(v)?.[1]
  if (alias) {
    const next = skin[alias] ?? tokenValue(alias)
    if (!next) throw new Error(`${alias} is not a registry token`)
    return paint(next, skin)
  }
  const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(v)
  if (hex) {
    const [, r = '', g = '', b = ''] = hex
    return { rgb: [parseInt(r, 16), parseInt(g, 16), parseInt(b, 16)], alpha: 1 }
  }
  const rgba = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?\s*\)$/.exec(v)
  if (rgba) {
    const [, r, g, b, a = '1'] = rgba
    return { rgb: [Number(r), Number(g), Number(b)], alpha: Number(a) }
  }
  const mix = MIX.exec(v)
  if (mix) {
    const [, first = '', share = '', second = ''] = mix
    const a = paint(first, skin)
    const b = paint(second, skin)
    // CSS mixes premultiplied channels: `transparent` thins a colour, it does not darken it.
    const p = Number(share) / 100
    const alpha = a.alpha * p + b.alpha * (1 - p)
    const channel = (i: 0 | 1 | 2): number =>
      alpha === 0 ? 0 : (a.rgb[i] * a.alpha * p + b.rgb[i] * b.alpha * (1 - p)) / alpha
    return { rgb: [channel(0), channel(1), channel(2)], alpha }
  }
  throw new Error(`unsupported colour: ${v}`)
}

/**
 * The colour a CSS value paints: a literal, a `var()` chain through the
 * registry, or a two-colour `color-mix()`.
 *
 * @internal
 */
export function colorOf(
  value: string,
  { skin = {}, over = [255, 255, 255] }: ColorContext = {},
): Rgb {
  const { rgb, alpha } = paint(value, skin)
  const channel = (i: 0 | 1 | 2): number => rgb[i] * alpha + over[i] * (1 - alpha)
  return [channel(0), channel(1), channel(2)]
}

/** WCAG relative luminance.
 *  @internal */
export function luminance([r, g, b]: Rgb): number {
  const lin = (c: number): number => {
    const s = c / 255
    return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4)
  }
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
}

/** WCAG contrast ratio of two colours, 1 to 21.
 *  @internal */
export function contrast(a: Rgb, b: Rgb): number {
  const hi = Math.max(luminance(a), luminance(b))
  const lo = Math.min(luminance(a), luminance(b))
  return (hi + 0.05) / (lo + 0.05)
}
