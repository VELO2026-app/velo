// =============================================================================
// VELO Frontend -- the skin tokens of the text roles (FE-298, FE-376)
// =============================================================================
// The ten `.velo-type-*` classes of global.css (the Goodo text roles, Figma
// "Typography", DSGN-32, values of DSGN-48). Locked here is what must NOT change
// the golden skin and the core, and that each place reads the token a skin sets:
//
//   1. the skin tokens keep the core's look (fw-label and fw-body 400, lh-tight
//      1.3, lh-control unset, the dashboard label 14, the badge padding 4 px);
//   2. the classes and the consumers read the tokens: the heading rule (h1..h6),
//      the roles, VButton, VBadge and the action buttons of the dashboards.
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
const vButton = readFileSync(
  resolve(process.cwd(), '../packages/velo-ui/src/components/VButton/VButton.vue'),
  'utf8',
)
const userDashboard = readFileSync(
  resolve(process.cwd(), 'src/views/user/UserDashboardView.vue'),
  'utf8',
)
const masterDashboard = readFileSync(
  resolve(process.cwd(), 'src/views/master/MasterDashboardView.vue'),
  'utf8',
)

describe('the skin tokens of the text roles keep the core look (FE-298)', () => {
  it('--velo-fw-label is regular in the core: a badge does not gain weight on the golden skin', () => {
    expect(variablesCss).toMatch(/--velo-fw-label:\s*400;/)
  })

  it('--velo-lh-tight is the heading line height the core always had (1.3)', () => {
    expect(variablesCss).toMatch(/--velo-lh-tight:\s*1\.3;/)
  })

  it('--velo-fw-body is regular in the core: body and caption text of the golden skin stays 400', () => {
    expect(variablesCss).toMatch(/--velo-fw-body:\s*400;/)
  })

  it('--velo-lh-control is unset in the core, so buttons and badges keep their own line height', () => {
    expect(variablesCss).toMatch(/--velo-lh-control:\s*initial;/)
  })

  it('the dashboard action label is the 14 step in the core', () => {
    expect(variablesCss).toMatch(/--velo-dashboard-action-fs:\s*var\(--velo-fs-14\);/)
  })

  it('the badge padding is the 4 px step in the core, as the kit always drew it', () => {
    expect(variablesCss).toMatch(/--velo-badge-padding-y:\s*var\(--space-1\);/)
    expect(variablesCss).toMatch(/--space-1:\s*4px;/)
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

  it('VBadge takes its top and bottom padding from the skin token', () => {
    expect(declarationsOf(vBadge, '.v-badge').padding).toBe(
      'var(--velo-badge-padding-y) var(--velo-gap-11)',
    )
  })

  it('card title and button take their own steps, 17 and 15 (DSGN-48)', () => {
    expect(declarationsOf(globalCss, '.velo-type-card-title')['font-size']).toBe(
      'var(--velo-fs-17)',
    )
    expect(declarationsOf(globalCss, '.velo-type-button')['font-size']).toBe('var(--velo-fs-15)')
  })

  it('body and caption take their weight from --velo-fw-body', () => {
    for (const role of ['.velo-type-body', '.velo-type-caption'])
      expect(declarationsOf(globalCss, role)['font-weight']).toBe('var(--velo-fw-body)')
  })

  it("VButton falls back to the browser's normal, VBadge to its parent's line height", () => {
    // The two fallbacks differ on purpose: a <button> draws `normal` on its own, a badge inherits.
    expect(declarationsOf(vButton, '.v-btn')['line-height']).toBe('var(--velo-lh-control, normal)')
    expect(declarationsOf(vBadge, '.v-badge')['line-height']).toBe('var(--velo-lh-control)')
  })

  it('the two action columns stay halves: a long 20 px label does not widen its own', () => {
    // Measured at 320 px on the golden skin: with `1fr 1fr` the uk Retry + Check-ins row was 300 px wide
    // in a 272 px rail, because a grid column cannot get narrower than a nowrap label.
    for (const [sfc, selector] of [
      [userDashboard, '.dashboard__practice-actions'],
      [masterDashboard, '.master-dashboard__practice-actions'],
    ] as const)
      expect(declarationsOf(sfc, selector)['grid-template-columns']).toBe(
        'repeat(2, minmax(0, 1fr))',
      )
  })

  it('the action buttons of both dashboards take the skin label size', () => {
    for (const [sfc, selector] of [
      [userDashboard, '.dashboard__practice-actions :deep(.v-btn)'],
      [masterDashboard, '.master-dashboard__practice-actions :deep(.v-btn)'],
    ] as const)
      expect(declarationsOf(sfc, selector)['font-size']).toBe('var(--velo-dashboard-action-fs)')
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
