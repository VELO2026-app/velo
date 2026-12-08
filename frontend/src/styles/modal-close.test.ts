// =============================================================================
// VELO Frontend -- the close button of VModal under the pointer (FE-361)
// =============================================================================
// A skin may draw its borders and its text in its primary colour. A hover fill
// read from --velo-border then paints the disc in the colour of the × on it.
// happy-dom does not compute SFC styles, so the rules and the registry are read
// as text.
// =============================================================================

import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { declarationsOf } from './declarationsOf.test.fixture'
import { colorOf, contrast } from './color.test.fixture'

const modalSfc = readFileSync(
  resolve(process.cwd(), '../packages/velo-ui/src/components/VModal/VModal.vue'),
  'utf8',
)

const hover = declarationsOf(modalSfc, '.v-modal__close:hover')

const ONE_INK = {
  '--velo-primary': '#1a1a5e',
  '--velo-blue-500': 'var(--velo-primary)',
  '--velo-text-primary': 'var(--velo-primary)',
  '--velo-border': 'var(--velo-primary)',
}

describe('VModal close button on hover (FE-361)', () => {
  it.each([
    ['the core palette', {}],
    ['a skin with borders and text in its primary colour', ONE_INK],
  ])('%s: the × clears 3:1 against its disc', (_name, skin) => {
    const card = colorOf('var(--velo-bg-card-solid)', { skin })
    const disc = colorOf(hover['background'] ?? '', { skin, over: card })
    const cross = colorOf(hover['color'] ?? '', { skin, over: disc })
    expect(contrast(cross, disc)).toBeGreaterThanOrEqual(3)
  })
})
