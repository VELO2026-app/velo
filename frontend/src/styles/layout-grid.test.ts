// =============================================================================
// VELO Frontend -- the grid of the Goodo design (FE-299)
// =============================================================================
// Figma frame "Goodo, spacing and working area": a working area of 336 px on a
// 402 px screen, 25 px between blocks, 15 px from a block title to its content,
// 10 px between the items of a block. The rules are classes in global.css over
// the gap tokens; this suite pins the classes and the three token values, so a
// rollback of any of them is red. The 336 px is a browser fact on the Goodo build:
// e2e/visual/work-area.spec.ts measures it.
// =============================================================================

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { declarationsOf } from './declarationsOf.test.fixture'

const globalCss = readFileSync(resolve(process.cwd(), 'src/styles/global.css'), 'utf8')
const variablesCss = readFileSync(resolve(process.cwd(), 'src/styles/variables.css'), 'utf8')

/** The px value of a token declared as `--name: <n>px;` in the core. */
function px(name: string): number {
  const match = new RegExp(`${name}:\\s*(\\d+)px;`).exec(variablesCss)
  if (!match) throw new Error(`${name} is not a px token of variables.css`)
  return Number(match[1])
}

describe('the gap tokens of the grid (FE-299)', () => {
  it('are 25, 15 and 10 px in the core: blocks, title to content, items', () => {
    expect([px('--velo-gap-25'), px('--velo-gap-15'), px('--velo-gap-10')]).toEqual([25, 15, 10])
  })
})

describe('the grid classes (FE-299)', () => {
  it('.velo-stack stacks blocks 25 px apart', () => {
    expect(declarationsOf(globalCss, '.velo-stack')).toEqual({
      display: 'flex',
      'flex-direction': 'column',
      gap: 'var(--velo-gap-25)',
    })
  })

  it('.velo-block puts 15 px between the title and the content', () => {
    expect(declarationsOf(globalCss, '.velo-block')).toEqual({
      display: 'flex',
      'flex-direction': 'column',
      gap: 'var(--velo-gap-15)',
    })
  })

  it('.velo-items keeps items 10 px apart in both directions and wraps the row', () => {
    expect(declarationsOf(globalCss, '.velo-items')).toEqual({
      display: 'flex',
      'flex-wrap': 'wrap',
      gap: 'var(--velo-gap-10)',
    })
  })

  it('.velo-items--fill narrows equal items instead of wrapping them', () => {
    expect(declarationsOf(globalCss, '.velo-items--fill > *')).toEqual({
      flex: '1 1 0',
      'min-width': '0',
    })
  })

  it('.velo-items--column stacks the items without wrapping', () => {
    expect(declarationsOf(globalCss, '.velo-items--column')).toEqual({
      'flex-direction': 'column',
      'flex-wrap': 'nowrap',
    })
  })
})
