// =============================================================================
// VELO Frontend -- the text roles of the Goodo design (FE-298)
// =============================================================================
// The ten roles of the Figma "Typography" frame (DSGN-32) live in global.css as
// `.velo-type-*` classes. This suite pins three things, so a rollback of any of
// them is red:
//
//   1. every role maps to the token triple the owner decided on (30.11 and 2.12):
//      size on the ramp (17 -> 18, 15 -> 14), the SemiBold weight through
//      --velo-fw-heading, badge and label through --velo-fw-label, body and
//      caption regular (400), the line height through --velo-lh-tight;
//   2. the two skin tokens keep the core's look (fw-label 400, lh-tight 1.3):
//      the golden skin and the core do not change when a role is applied;
//   3. the three consumers read the tokens: the heading rule (h1..h6), VBadge.
//
// CSS is read from disk off the frontend root (happy-dom does not compute SFC
// styles; placeholder-contrast.test.ts reads its canon the same way).
// =============================================================================

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const globalCss = readFileSync(resolve(process.cwd(), 'src/styles/global.css'), 'utf8')
const variablesCss = readFileSync(resolve(process.cwd(), 'src/styles/variables.css'), 'utf8')
const vBadge = readFileSync(
  resolve(process.cwd(), '../packages/velo-ui/src/components/VBadge/VBadge.vue'),
  'utf8',
)

/** The declarations of one rule `selector { ... }` of a stylesheet, as a map. */
function declarationsOf(css: string, selector: string): Record<string, string> {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`).exec(css)
  expect(match, `${selector} is not a rule of the stylesheet`).not.toBeNull()
  const out: Record<string, string> = {}
  // Comments go first: one may hold a colon or a semicolon of its own.
  const body = (match?.[1] ?? '').replace(/\/\*[\s\S]*?\*\//g, '')
  for (const line of body.split(';')) {
    const at = line.indexOf(':')
    if (at < 0) continue
    const name = line.slice(0, at).trim()
    if (name) out[name] = line.slice(at + 1).trim()
  }
  return out
}

const HEADING = 'var(--velo-fw-heading)'
const LABEL = 'var(--velo-fw-label)'
const TIGHT = 'var(--velo-lh-tight)'

/** The role table: role, size step, weight. The Figma size and weight are in the
 *  comment of each row; the rounding is the owner's (30.11 and 2.12). */
const ROLES: Array<[string, string, string]> = [
  ['title', 'var(--velo-fs-28)', HEADING], // Bold 28
  ['heading', 'var(--velo-fs-18)', HEADING], // Bold 18
  ['card-title', 'var(--velo-fs-18)', HEADING], // Bold 17 -> the 18 step
  ['button-submit', 'var(--velo-fs-16)', HEADING], // Bold 16
  ['button', 'var(--velo-fs-14)', HEADING], // Bold 15 -> the 14 step
  ['action-small', 'var(--velo-fs-14)', HEADING], // Bold 14
  ['badge', 'var(--velo-fs-14)', LABEL], // Bold 14
  ['label', 'var(--velo-fs-12)', LABEL], // Bold 12
  ['body', 'var(--velo-fs-14)', '400'], // Medium 14 -> no 500 weight, regular
  ['caption', 'var(--velo-fs-12)', '400'], // Medium 12 -> no 500 weight, regular
]

describe('the text roles (FE-298)', () => {
  it.each(ROLES)(
    '.velo-type-%s sets size %s, weight %s and the tight line height',
    (role, size, weight) => {
      expect(declarationsOf(globalCss, `.velo-type-${role}`)).toEqual({
        'font-size': size,
        'font-weight': weight,
        'line-height': TIGHT,
      })
    },
  )

  it('has exactly ten role classes, so a new role comes with a row in this table', () => {
    const roles = [...globalCss.matchAll(/(?:^|\n)\.velo-type-([a-z-]+)\s*\{/g)].map((m) => m[1])
    expect(roles.sort()).toEqual(ROLES.map(([role]) => role).sort())
  })
})

describe('the skin tokens of the roles keep the core look (FE-298)', () => {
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
    expect(heading['line-height']).toBe(TIGHT)
    expect(heading['font-weight']).toBe(HEADING)
  })

  it('VBadge takes its weight from --velo-fw-label', () => {
    expect(declarationsOf(vBadge, '.v-badge')['font-weight']).toBe(LABEL)
  })
})
