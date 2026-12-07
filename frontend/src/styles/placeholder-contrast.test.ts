// =============================================================================
// VELO Frontend -- placeholder token contract (FE-79 + PROMPT №679)
// =============================================================================
// FE-79 asked for the new-event screen
// (i18n:user.screens.externalActivityCreate.title) placeholders "noticeably
// fainter" than typed text -- a user had taken the long thoughts hint
// (i18n:user.screens.externalActivityCreate.thoughts.label) for her own input.
// №679 (owner option B) had moved them the other way for WCAG: the DS token
// --velo-text-placeholder is 90% alpha of the text hue, the minimum clean
// value clearing 4.5:1.
//
// The FE-79 resolution (screen-scoped): the GLOBAL token keeps №679's rule,
// while .ea (the one screen) re-points it at --velo-text-placeholder-faint,
// a lighter value at the same contrast level.
//
// FE-230: the core's colors are neutral grays; the golden VELO values (and
// their saturation gap, HSL S 29% vs 17%) live in the velo-brand skin
// package. This suite pins the rules on the core's own values and the
// screen's CSS wiring, token-law.test.ts's raw-source discipline:
//
//   1. №679 holds: the global placeholder clears 4.5:1 composited on
//      --velo-bg-card-solid;
//   2. the faint value clears 4.5:1 AND sits under the typed text in
//      contrast and lightness;
//   3. every hint on the new-event screen rides the SAME token, and
//      that token resolves to the faint sibling inside .ea only.
// =============================================================================

import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { colorOf, contrast, tokenValue, type Rgb } from './color.test.fixture'

const raw = import.meta.glob<string>(['/src/views/user/ExternalActivityCreateView.vue'], {
  query: '?raw',
  import: 'default',
  eager: true,
})

const createView = raw['/src/views/user/ExternalActivityCreateView.vue'] ?? ''
// FE-153: VTextarea is a kit resident now -- read off disk like the token
// canon (the package sits outside the app root the glob is anchored to).
const vTextarea = readFileSync(
  resolve(process.cwd(), '../packages/velo-ui/src/components/VTextarea/VTextarea.vue'),
  'utf8',
)

// -- CSS reading helpers --------------------------------------------------------

/** Drop /*…*\/ CSS comments so a hex cited in prose cannot satisfy a check. */
function stripCssComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '')
}

/** Body of a CSS rule ("" when the selector does not exist). */
function cssRule(src: string, selector: string): string {
  const match = stripCssComments(src).match(
    new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`),
  )
  return match?.[1] ?? ''
}

/** HSL lightness in percent. */
function lightness([r, g, b]: Rgb): number {
  return ((Math.max(r, g, b) + Math.min(r, g, b)) / 2 / 255) * 100
}

// -- The tokens this contract balances -------------------------------------------

const card = colorOf(tokenValue('--velo-bg-card-solid'))
// Alpha composites over the field surface -- how №679 measured the tokens.
const onCard = (name: string): Rgb => colorOf(tokenValue(name), { over: card })
const placeholderGlobal = onCard('--velo-text-placeholder')
const placeholderFaint = onCard('--velo-text-placeholder-faint')
const textMuted = onCard('--velo-text-muted')

describe('placeholder token contract (FE-79 / PROMPT №679)', () => {
  it('the harness reads the canon: every token and rule this suite pins exists', () => {
    // A gate that cannot fire is decoration (token-law's rule): fail loudly
    // on a rename/misspelling instead of silently testing nothing.
    expect(tokenValue('--velo-text-placeholder-faint')).not.toBe('')
    expect(contrast([0, 0, 0], [255, 255, 255])).toBeCloseTo(21, 2)
    expect(createView).toContain('ea__picker--empty')
    expect(vTextarea).toContain('v-textarea__field')
  })

  it('№679 holds: the global placeholder clears 4.5:1 where muted text does not', () => {
    expect(contrast(placeholderGlobal, card)).toBeGreaterThanOrEqual(4.5)
    expect(contrast(textMuted, card)).toBeLessThan(4.5)
  })

  it('FE-79 rail: the faint value clears 4.5:1 AND stays paler than the global placeholder', () => {
    expect(contrast(placeholderFaint, card)).toBeGreaterThanOrEqual(4.5)
    // Fainter than the hint it replaces on the new-event screen -- in
    // contrast and in lightness -- and so fainter than the typed text too.
    expect(contrast(placeholderFaint, card)).toBeLessThan(contrast(placeholderGlobal, card))
    expect(lightness(placeholderFaint)).toBeGreaterThan(lightness(placeholderGlobal))
  })

  it('FE-79 wiring: the faint tint is SCOPED to «Новое событие», one token for every hint', () => {
    // The screen root re-points the DS token at the faint sibling -- every
    // placeholder inside .ea flips together, nothing outside .ea changes.
    expect(cssRule(createView, '.ea')).toMatch(
      /--velo-text-placeholder:\s*var\(--velo-text-placeholder-faint\)/,
    )
    // The date/time pickers (i18n:user.screens.externalActivityCreate.fields.date,
    // i18n:user.screens.externalActivityCreate.fields.time): an empty picker IS
    // this screen's placeholder -- the former --velo-text-muted ride was the
    // 2.15:1 outlier №679 banned.
    expect(cssRule(createView, '.ea__picker--empty')).toMatch(
      /color:\s*var\(--velo-text-placeholder\)/,
    )
    // The custom-variant input's own placeholder (i18n:practice.customVariant).
    expect(cssRule(createView, '.ea__custom-input::placeholder')).toMatch(
      /color:\s*var\(--velo-text-placeholder\)/,
    )
    // The thoughts field (i18n:user.screens.externalActivityCreate.thoughts.label):
    // VTextarea stays on the DS token UNTOUCHED -- it inherits the
    // faint value through .ea's scope, no :deep color override needed.
    expect(cssRule(vTextarea, '.v-textarea__field::placeholder')).toMatch(
      /color:\s*var\(--velo-text-placeholder\)/,
    )
  })
})
