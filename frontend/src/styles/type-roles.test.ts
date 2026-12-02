// =============================================================================
// VELO Frontend -- the skin tokens of the text roles (FE-298)
// =============================================================================
// The ten `.velo-type-*` classes of global.css (the Goodo text roles, Figma
// "Typography", DSGN-32) have no consumer yet: the screen tasks FE-300..305 apply
// them. What is locked here is what already reaches the app and what must NOT
// change the golden skin and the core:
//
//   1. the two skin tokens keep the core's look (fw-label 400, lh-tight 1.3);
//   2. the two consumers read the tokens: the heading rule (h1..h6) and VBadge.
//
// CSS is read from disk off the frontend root (happy-dom does not compute SFC
// styles; placeholder-contrast.test.ts reads its canon the same way).
// =============================================================================

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { declarationsOf } from './declarationsOf.test.fixture'

const globalCss = readFileSync(resolve(process.cwd(), 'src/styles/global.css'), 'utf8')
const variablesCss = readFileSync(resolve(process.cwd(), 'src/styles/variables.css'), 'utf8')
const vHeader = readFileSync(resolve(process.cwd(), 'src/components/layout/VHeader.vue'), 'utf8')
const aiConnections = readFileSync(
  resolve(process.cwd(), 'src/views/user/AiConnectionsView.vue'),
  'utf8',
)
const externalActivity = readFileSync(
  resolve(process.cwd(), 'src/views/user/ExternalActivityCreateView.vue'),
  'utf8',
)
const vBadge = readFileSync(
  resolve(process.cwd(), '../packages/velo-ui/src/components/VBadge/VBadge.vue'),
  'utf8',
)

describe('the skin tokens of the text roles keep the core look (FE-298)', () => {
  it('--velo-fw-label is regular in the core: a badge does not gain weight on the golden skin', () => {
    expect(variablesCss).toMatch(/--velo-fw-label:\s*400;/)
  })

  it('--velo-lh-tight is the heading line height the core always had (1.3)', () => {
    expect(variablesCss).toMatch(/--velo-lh-tight:\s*1\.3;/)
  })
})

describe('the consumers read the tokens (FE-298)', () => {
  it('the heading rule takes its line height from --velo-lh-tight, not a literal', () => {
    const heading = declarationsOf(globalCss, 'h1,\nh2,\nh3,\nh4,\nh5,\nh6')
    expect(heading['line-height']).toBe('var(--velo-lh-tight)')
    expect(heading['font-weight']).toBe('var(--velo-fw-heading)')
  })

  it('VBadge takes its weight from --velo-fw-label', () => {
    expect(declarationsOf(vBadge, '.v-badge')['font-weight']).toBe('var(--velo-fw-label)')
  })

  it('a one-line heading clipped by overflow: hidden keeps its own 1.3: the Goodo value cuts descenders', () => {
    // Measured on Goodo (FE-298 review): at 1.111 the header title "My bookings" lost the tails of g and y.
    expect(declarationsOf(vHeader, '.v-header__title')['line-height']).toBe('1.3')
    expect(declarationsOf(externalActivity, '.ea__title')['line-height']).toBe('1.3')
  })

  it('the connected badge of the AI connections row keeps the name weight, not the badge token', () => {
    // VBadge sets --velo-fw-label now; next to the row name the golden skin used to inherit its medium
    // weight (500). The badge carries a class and a rule that gives the inherited weight back
    // (found in the FE-298 review of the 15 VBadge call sites: the only one under a weighted parent).
    expect(aiConnections).toMatch(
      /<VBadge[^>]*class="ai-conn__item-badge"[^>]*data-test="connected-badge"/,
    )
    expect(declarationsOf(aiConnections, '.ai-conn__item-name .ai-conn__item-badge')).toEqual({
      'font-weight': 'inherit',
    })
  })
})
