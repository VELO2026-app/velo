// =============================================================================
// VBackButton Unit Tests (FE-300: the 64x36 pill)
// =============================================================================
//
// The geometry is CSS and happy-dom has none, so the size checks read the
// rules of VBackButton.vue and the golden tokens (the raw-source reading the
// kit's token-contract test uses) and do the pixel arithmetic. The pixels
// themselves are the layout sweep's: `small-target` on every screen with a
// back button (docs/agents/e2e.md).
// =============================================================================

import { describe, it, expect, afterEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createApp, h, type App } from 'vue'
import VBackButton from './VBackButton.vue'

let app: App | null = null
let host: HTMLElement | null = null

function mount(onClick: () => void = () => {}): HTMLElement {
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp({
    render: () => h(VBackButton, { ariaLabel: 'Back', onClick }),
  })
  app.mount(host)
  return host
}

afterEach(() => {
  app?.unmount()
  host?.remove()
  app = null
  host = null
})

const source = readFileSync(
  resolve(process.cwd(), 'src/components/VBackButton/VBackButton.vue'),
  'utf8',
)
const variablesCss = readFileSync(
  resolve(process.cwd(), '../../frontend/src/styles/variables.css'),
  'utf8',
)

/** The style block with its comments dropped, so a value cited in prose cannot satisfy a check. */
const css = (source.match(/<style[^>]*>([\s\S]*)<\/style>/)?.[1] ?? '').replace(
  /\/\*[\s\S]*?\*\//g,
  '',
)

/** One declaration of the rule that starts with exactly `selector` (throws when absent). */
function declaration(selector: string, property: string): string {
  const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\:]/g, '\\$&')
  const rule = css.match(new RegExp(`(?:^|\\})\\s*${escape(selector)}\\s*\\{([^}]*)\\}`))
  const value = rule?.[1]?.match(new RegExp(`(?:^|[\\s;])${escape(property)}:\\s*([^;]+);`))?.[1]
  if (value === undefined) throw new Error(`no ${property} in the rule of ${selector}`)
  return value.replace(/\s+/g, ' ').trim()
}

/** px of `64px`, `var(--token)` (the golden value) or `calc(-1 * var(--token))`. */
function px(expression: string): number {
  const negated = expression.match(/^calc\(-1 \* (var\(--[\w-]+\))\)$/)
  if (negated?.[1] !== undefined) return -px(negated[1])
  const token = expression.match(/^var\((--[\w-]+)\)$/)?.[1]
  if (token !== undefined) {
    const raw = variablesCss.match(new RegExp(`(?:^|[\\s;{])${token}:\\s*([^;]+);`))?.[1]
    if (raw === undefined) throw new Error(`token ${token} is not in variables.css`)
    return px(raw.replace(/\/\*[\s\S]*?\*\//g, '').trim())
  }
  return Number.parseFloat(expression)
}

describe('VBackButton', () => {
  it('is a button that emits click and carries the given label', () => {
    const onClick = vi.fn()
    const el = mount(onClick)
    const button = el.querySelector<HTMLButtonElement>('.v-back')

    expect(button?.tagName).toBe('BUTTON')
    expect(button?.getAttribute('aria-label')).toBe('Back')
    button?.click()
    expect(onClick).toHaveBeenCalledTimes(1)
  })

  it('draws its own long back arrow, hidden from assistive technology', () => {
    const svg = mount().querySelector('.v-back svg')

    // The design's glyph: frame 26x18, a 23px shaft, a 6x12 head pointing left.
    expect(svg?.getAttribute('viewBox')).toBe('0 0 26 18')
    expect(svg?.getAttribute('aria-hidden')).toBe('true')
    expect(svg?.querySelector('path')?.getAttribute('d')).toBe('M25 9H2')
  })
})

describe('VBackButton geometry (FE-300)', () => {
  it('is the design pill: 64x36, fully rounded', () => {
    expect(px(declaration('.v-back', 'width'))).toBe(64)
    expect(px(declaration('.v-back', 'height'))).toBe(36)
    expect(declaration('.v-back', 'border-radius')).toBe('var(--radius-full)')
  })

  it('keeps the 44px band of the old round button, so a header row does not shrink', () => {
    expect(
      px(declaration('.v-back', 'height')) + 2 * px(declaration('.v-back', 'margin-block')),
    ).toBe(44)
  })

  it('grows its tap area to the 44px floor through an invisible overlay', () => {
    const [vertical, horizontal] =
      declaration('.v-back::after', 'inset').match(/calc\((?:[^()]|\([^()]*\))*\)|\S+/g) ?? []
    const height = px(declaration('.v-back', 'height')) - 2 * px(vertical ?? '0')

    expect(height).toBeGreaterThanOrEqual(44)
    expect(horizontal).toBe('0')
  })
})
