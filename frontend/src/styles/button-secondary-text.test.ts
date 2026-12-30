// =============================================================================
// VELO Frontend -- the label of the light button (FE-558, DSGN-66)
// =============================================================================
// The light button is a translucent fill under the primary text; on gold that
// pair reads 4.16:1 on white, under the 4.5:1 of WCAG AA. Its label has a token
// of its own, so a skin darkens it without touching the rest of the text or the
// Telegram header colour. The default is the primary text: a skin that sets
// nothing looks as before. Two rules draw the button (VButton's secondary and
// the quiet cancel of VBottomSheet, "Later" under the support rating), and no
// state of either may put another colour on the label.
// =============================================================================

import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { declarationsOf } from './declarationsOf.test.fixture'
import { tokenValue } from './color.test.fixture'

const kit = (name: string): string =>
  readFileSync(
    resolve(process.cwd(), `../packages/velo-ui/src/components/${name}/${name}.vue`),
    'utf8',
  )

describe("the light button's label (FE-558)", () => {
  it('is the primary text unless a skin says otherwise', () => {
    expect(tokenValue('--velo-button-secondary-text')).toBe('var(--velo-text-primary)')
  })

  it.each([
    ['VButton', '.v-btn--secondary'],
    ['VBottomSheet', '.v-sheet__cancel--secondary'],
  ])('%s %s reads the token', (component, selector) => {
    expect(declarationsOf(kit(component), selector)['color']).toBe(
      'var(--velo-button-secondary-text)',
    )
  })

  it.each([
    // VButton's hover sits inside its `@media (hover: hover)` block, hence the indent.
    ['VButton', '  .v-btn--secondary:hover:not(:disabled)'],
    ['VBottomSheet', '.v-sheet__cancel--secondary:hover'],
  ])('%s %s keeps it', (component, selector) => {
    expect(declarationsOf(kit(component), selector)['color']).toBeUndefined()
  })
})
