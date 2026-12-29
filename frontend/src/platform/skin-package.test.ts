// =============================================================================
// VELO Frontend -- skin package engine + gen-1 converter tests (FE-131)
// =============================================================================
// scripts/lib/skin-package.mjs reads the deploy machine's package format
// (primer-package.yaml + DTCG tokens + assets) and converts it to the CSS the
// build ships; scripts/skin-to-dtcg.mjs migrates a generation-1 skin into it.
// Pinned here: the manifest rules of contract 3 (a quoted point, schema 1),
// the "data only" file rule, DTCG value forms, and the conversion round trip
// -- a gen-1 tokens.css and the CSS of its converted package declare the SAME
// overrides, so the migration changes no pixel.
// =============================================================================

import { afterEach, describe, expect, it } from 'vitest'
import { chmodSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import {
  SKIN_CONTRACT,
  goldenTokenMap,
  loadSkinPackage,
  parseManifest,
  readGoldenTokens,
  skinCss,
} from '../../scripts/lib/skin-package.mjs'
// @ts-expect-error -- *.mjs modules carry no type information
import { parseFlatTokens, writePackage } from '../../scripts/skin-to-dtcg.mjs'
import {
  cleanupSkinFixtures,
  FIXTURE_BRAND,
  png,
  tempDir,
  writeSkinPackage,
} from './skin.test.fixture'

afterEach(cleanupSkinFixtures)

const FRONTEND = process.cwd()
const GOLDEN = readGoldenTokens(FRONTEND)
const problemsOf = (dir: string): string => loadSkinPackage(dir, GOLDEN).problems.join('\n')

describe('primer-package.yaml (contract 3 rule 10)', () => {
  it('a BOM and CRLF line ends are not content (a Windows editor)', () => {
    expect(parseManifest('\uFEFFschema: 1\r\ncontract: "1.0"\r\n').fields).toEqual({
      schema: '1',
      contract: '"1.0"',
    })
  })

  it('reads the block form, comments included', () => {
    expect(parseManifest('# a skin\nschema: 1\ncontract: "1.0" # point\n').fields).toEqual({
      schema: '1',
      contract: '"1.0"',
    })
  })

  it('the contract is a quoted point of major 1', () => {
    expect(problemsOf(writeSkinPackage({ manifest: 'schema: 1\ncontract: 1.0\n' }))).toContain(
      'contract must be a quoted point',
    )
    expect(problemsOf(writeSkinPackage({ manifest: 'schema: 1\ncontract: ">=1,<2"\n' }))).toContain(
      'contract must be a quoted point',
    )
    // FE-150: a generation-1 package (contract 1.x) is refused by the Gen-2 product.
    expect(problemsOf(writeSkinPackage({ manifest: 'schema: 1\ncontract: "1.0"\n' }))).toContain(
      'this product reads contract 2.x',
    )
    expect(problemsOf(writeSkinPackage({ manifest: 'schema: 1\ncontract: "3.0"\n' }))).toContain(
      'this product reads contract 2.x',
    )
    expect(problemsOf(writeSkinPackage({ manifest: 'schema: 2\ncontract: "2.0"\n' }))).toContain(
      'schema must be 1',
    )
  })
})

describe('the package is data (no code, nothing else)', () => {
  it('an unknown file, an executable and a symlink are refused', () => {
    const dir = writeSkinPackage({ extra: { 'build.sh': 'echo', 'assets/Logo.SVG': '<svg/>' } })
    chmodSync(join(dir, 'build.sh'), 0o755)
    symlinkSync('/etc/hosts', join(dir, 'assets', 'link.svg'))
    const problems = problemsOf(dir)
    expect(problems).toContain('build.sh: not a file of the skin format')
    expect(problems).toContain('build.sh: executable')
    expect(problems).toContain('assets/Logo.SVG: not a file of the skin format')
    expect(problems).toContain('assets/link.svg: a symlink')
  })

  it('OS litter (.DS_Store) is read past, not refused', () => {
    const dir = writeSkinPackage({ extra: { '.DS_Store': 'x', 'assets/.DS_Store': 'x' } })
    expect(problemsOf(dir)).toBe('')
  })

  it.each([
    ['<svg><script>alert(1)</script></svg>', 'has a script'],
    ['<svg onload="alert(1)"/>', 'has an event handler'],
    ['<svg><a href="https://evil.example">x</a></svg>', 'has a link out of the file'],
    ['<svg style="fill:url(https://evil.example/x)"/>', 'has a url() out of the file'],
    ['<svg><foreignObject/></svg>', 'has foreignObject'],
    ['<!DOCTYPE svg [<!ENTITY x "y">]><svg/>', 'not an SVG image'],
    ['<html></html>', 'not an SVG image'],
    // review bypasses: a prefix, an entity, CSS in <style>, animation, src=
    [
      '<svg xmlns:x="http://www.w3.org/2000/svg"><x:script>alert(1)</x:script></svg>',
      'has a namespace-prefixed element',
    ],
    [
      '<svg><h:iframe xmlns:h="http://www.w3.org/1999/xhtml" src="https://evil"/></svg>',
      'has a namespace-prefixed element',
    ],
    [
      '<svg><a><animate attributeName="href" values="javascr&#105;pt:alert(1)"/></a></svg>',
      'has a numeric character reference',
    ],
    ['<svg><a><set attributeName="href" to="#x"/></a></svg>', 'has an animation element'],
    ['<svg><style>rect{fill:u\\72l(https://evil/x)}</style></svg>', 'has a <style> element'],
    ['<svg><rect style="fill:image-set(x 1x)"/></svg>', 'has a style attribute'],
    ['<svg><image src="https://evil/x.png"/></svg>', 'has a src attribute'],
    // review of PR #47: a CSS escape in a presentation attribute, and XSLT
    ['<svg><rect fill="u\\72 l(https://evil/x)"/></svg>', 'has a backslash (CSS escape)'],
    [
      '<?xml-stylesheet type="text/xsl" href="#t"?><svg><t xmlns="http://www.w3.org/1999/XSL/Transform" id="t"/></svg>',
      'has a processing instruction',
    ],
    ['<svg><t xmlns="http://www.w3.org/1999/XSL/Transform"/></svg>', 'has an XSLT namespace'],
  ])('an unsafe SVG is refused: %s', (svg, reason) => {
    const dir = writeSkinPackage({ extra: { 'assets/logo-white.svg': svg } })
    expect(problemsOf(dir)).toContain(`assets/logo-white.svg: ${reason}`)
  })

  it('the XML declaration is fine (the golden SVGs carry one)', () => {
    const svg = '<?xml version="1.0" encoding="UTF-8"?><svg/>'
    expect(problemsOf(writeSkinPackage({ extra: { 'assets/logo-white.svg': svg } }))).toBe('')
  })

  it.each([
    ['assets/fonts/rubik-400.woff2', '<html>not a font</html>', 'not a WOFF2 font'],
    ['assets/bg/photo.jpg', '<html>', 'not a JPEG image'],
    ['assets/bg/photo.webp', 'RIFF0000WAVE', 'not a WebP image'],
  ])('a file is what its extension says: %s', (file, content, reason) => {
    expect(problemsOf(writeSkinPackage({ extra: { [file]: content } }))).toContain(
      `${file}: ${reason}`,
    )
  })

  it('a local fragment link in an SVG is fine', () => {
    const svg =
      '<svg><defs><linearGradient id="g"/></defs><rect fill="url(#g)"/><use href="#g"/></svg>'
    expect(problemsOf(writeSkinPackage({ extra: { 'assets/logo-white.svg': svg } }))).toBe('')
  })

  it.each([
    ['a right-to-left override', 'Goo\u202edo'],
    ['an isolate', 'Goo\u2066do'],
    ['a line separator', 'Goo\u2028do'],
  ])('%s in the display name is refused (a spoofed tab / PWA name)', (_, name) => {
    const dir = writeSkinPackage({
      brand: {
        displayName: name,
        shortName: 'X',
        themeColor: '#1b2a41',
        backgroundColor: '#ffffff',
      },
    })
    expect(problemsOf(dir)).toContain('displayName: no < > & " or control characters')
  })

  it('markup in the display name is refused (it lands in index.html)', () => {
    const dir = writeSkinPackage({
      brand: {
        displayName: '</title><script>alert(1)</script>',
        shortName: 'X',
        themeColor: '#1b2a41',
        backgroundColor: '#ffffff',
      },
    })
    expect(problemsOf(dir)).toContain('displayName: no < > & " or control characters')
  })

  it('optional asset dirs and a README pass', () => {
    const dir = writeSkinPackage({
      bg: true,
      extra: { 'README.md': '# skin', 'assets/onboarding/master-space.svg': '<svg/>' },
    })
    expect(problemsOf(dir)).toBe('')
  })

  it('a missing mandatory asset is named', () => {
    const dir = writeSkinPackage()
    writeFileSync(join(dir, 'assets', 'icon-192.png'), png(192, 192))
    expect(problemsOf(dir)).toBe('')
    const bare = tempDir('velo-skin-bare-')
    writeFileSync(join(bare, 'primer-package.yaml'), 'schema: 1\ncontract: "2.0"\n')
    expect(problemsOf(bare)).toContain('assets/favicon.svg: missing')
    expect(problemsOf(bare)).toContain('no brand record')
  })

  it('the logo set ships whole, or not at all from contract 2.1 (FE-230)', () => {
    const LOGO = [
      'mandala-white.png',
      'mandala-blue.png',
      'velo-word-filled.svg',
      'velo-word-blue.svg',
      'logo-white.svg',
    ]
    const without = (manifest: string): string => {
      const dir = writeSkinPackage({ manifest })
      for (const name of LOGO) rmSync(join(dir, 'assets', name))
      return dir
    }
    expect(problemsOf(without('schema: 1\ncontract: "2.1"\n'))).toBe('')
    expect(problemsOf(without('schema: 1\ncontract: "2.0"\n'))).toContain(
      'no logo set -- leaving it out needs contract "2.1" or later, got "2.0"',
    )
    const half = writeSkinPackage()
    rmSync(join(half, 'assets', 'velo-word-blue.svg'))
    expect(problemsOf(half)).toContain('assets/velo-word-blue.svg: missing -- the logo set')
  })
})

describe('supportEmail (contract 2.2, FE-251)', () => {
  const MANIFEST_22 = 'schema: 1\ncontract: "2.2"\n'
  const load = (supportEmail: unknown, manifest = MANIFEST_22) =>
    loadSkinPackage(
      writeSkinPackage({ manifest, brand: { ...FIXTURE_BRAND, supportEmail } }),
      GOLDEN,
    )

  it('a 2.2 brand record carries the address; without it the address is null', () => {
    const pkg = load(' help@fixture.example ')
    expect(pkg.problems).toEqual([])
    expect(pkg.brand?.supportEmail).toBe('help@fixture.example')
    expect(loadSkinPackage(writeSkinPackage(), GOLDEN).brand?.supportEmail).toBeNull()
  })

  it('a 2.1 package may not carry it -- a 2.1 reader refuses the field', () => {
    expect(load('help@fixture.example', 'schema: 1\ncontract: "2.1"\n').problems).toContain(
      'primer-package.yaml: supportEmail needs contract "2.2" or later, got "2.1"',
    )
  })

  it.each([
    ['no domain dot', 'help@fixture'],
    ['a mailto query', 'help?cc=x@fixture.example'],
    ['a percent escape', 'he%6Cp@fixture.example'],
    ['markup', '<help@fixture.example>'],
    ['a space', 'help @fixture.example'],
    ['not a string', 42],
  ])('a malformed address is refused: %s', (_, value) => {
    expect(load(value).problems.join('\n')).toContain(
      '$extensions["velo-skin"].supportEmail: an address like support@example.com',
    )
  })
})

describe("the brand record's supportMark (contract 2.2, FE-261)", () => {
  const withMark = (supportMark: unknown, contract: string): string =>
    problemsOf(
      writeSkinPackage({
        manifest: `schema: 1\ncontract: "${contract}"\n`,
        brand: { ...FIXTURE_BRAND, supportMark },
      }),
    )

  it('"icon" and "logo" are accepted from contract 2.2 on', () => {
    expect(withMark('icon', '2.2')).toBe('')
    expect(withMark('logo', '2.2')).toBe('')
  })

  it('a 2.0 or 2.1 reader refuses the field as unknown, so the package must say 2.2', () => {
    expect(withMark('icon', '2.1')).toContain(
      'supportMark needs contract "2.2" or later, got "2.1"',
    )
    expect(withMark('icon', '2.0')).toContain(
      'supportMark needs contract "2.2" or later, got "2.0"',
    )
  })

  it('any other value is refused', () => {
    expect(withMark('mandala', '2.2')).toContain('supportMark: "logo" or "icon"')
  })

  it('absent is null and fine on every minor -- a 2.0 or 2.1 package without it passes', () => {
    for (const minor of ['2.0', '2.1', '2.2']) {
      const dir = writeSkinPackage({ manifest: `schema: 1\ncontract: "${minor}"\n` })
      const pkg = loadSkinPackage(dir, GOLDEN)
      expect(pkg.problems).toEqual([])
      expect(pkg.brand?.supportMark).toBeNull()
    }
  })
})

describe("the brand record's layouts (contract 2.6, FE-303)", () => {
  const withLayouts = (layouts: unknown, contract = '2.6'): string =>
    problemsOf(
      writeSkinPackage({
        manifest: `schema: 1\ncontract: "${contract}"\n`,
        brand: { ...FIXTURE_BRAND, layouts },
      }),
    )

  it('a family may take either built-in mode from contract 2.6 on', () => {
    expect(withLayouts({ diary: 'alt' })).toBe('')
    expect(withLayouts({ diary: 'classic' })).toBe('')
    expect(withLayouts({})).toBe('')
  })

  it('a 2.5 or older reader refuses the field as unknown, so the package must say 2.6', () => {
    expect(withLayouts({ diary: 'alt' }, '2.5')).toContain(
      'layouts needs contract "2.6" or later, got "2.5"',
    )
    expect(withLayouts({ diary: 'alt' }, '2.2')).toContain(
      'layouts needs contract "2.6" or later, got "2.2"',
    )
  })

  it('an unknown family or mode is refused with the known ones named', () => {
    expect(withLayouts({ sessions: 'alt' })).toContain(
      '$extensions["velo-skin"].layouts.sessions: unknown screen family (known: diary, analytics, checkin)',
    )
    expect(withLayouts({ diary: 'modern' })).toContain(
      '$extensions["velo-skin"].layouts.diary: "classic" or "alt"',
    )
  })

  it('a value that is no object is refused', () => {
    for (const value of ['alt', ['diary'], 7])
      expect(withLayouts(value)).toContain(
        '$extensions["velo-skin"].layouts: must be an object { <screen family>: <layout mode> }',
      )
  })

  it('only the valid entries come back; absent is null and fine on every minor', () => {
    const dir = writeSkinPackage({
      manifest: 'schema: 1\ncontract: "2.6"\n',
      brand: { ...FIXTURE_BRAND, layouts: { diary: 'alt', sessions: 'alt' } },
    })
    expect(loadSkinPackage(dir, GOLDEN).brand?.layouts).toEqual({ diary: 'alt' })
    for (const minor of ['2.0', '2.5', '2.6']) {
      const old = loadSkinPackage(
        writeSkinPackage({ manifest: `schema: 1\ncontract: "${minor}"\n` }),
        GOLDEN,
      )
      expect(old.problems).toEqual([])
      expect(old.brand?.layouts).toBeNull()
    }
  })
})

/** The problems of a package that declares `contract` and sets `tokens`: the contract-minor
 *  suites below (weights 2.4, then the 2.5 tokens) share it. */
const problemsWithTokens = (contract: string, tokens: Record<string, unknown>): string =>
  problemsOf(
    writeSkinPackage({
      manifest: `schema: 1\ncontract: "${contract}"\n`,
      tokens,
      brand: {
        displayName: 'X',
        shortName: 'X',
        themeColor: '#334d6e',
        backgroundColor: '#ffffff',
      },
    }),
  )

describe('weight tokens (contract 2.4, FE-278)', () => {
  const withWeights = (contract: string): string =>
    problemsWithTokens(contract, {
      velo: { fw: { medium: { $value: 500 }, bold: { $value: 700 } } },
    })

  it('a 2.4 package sets velo.fw.medium and velo.fw.bold', () => {
    expect(withWeights('2.4')).toBe('')
  })

  it('a 2.3 package may not: a 2.3 reader refuses the tokens as unknown, so the package must say 2.4', () => {
    expect(withWeights('2.3')).toContain(
      'tokens: velo.fw.medium needs contract "2.4" or later, got "2.3"',
    )
  })
})

describe('badge weight, text line height and item gap (contract 2.5, FE-298, FE-299)', () => {
  const withTokens = (contract: string): string =>
    problemsWithTokens(contract, {
      velo: {
        fw: { label: { $value: 600 } },
        lh: { tight: { $value: 1.111 } },
        gap: { '10': { $value: '10px' } },
      },
    })

  it('a 2.5 package sets velo.fw.label, velo.lh.tight and velo.gap.10', () => {
    expect(withTokens('2.5')).toBe('')
  })

  it('a 2.4 package may not: a 2.4 reader refuses all three as unknown, so the package must say 2.5', () => {
    expect(withTokens('2.4').split('\n')).toEqual([
      'tokens: velo.fw.label needs contract "2.5" or later, got "2.4"',
      'tokens: velo.lh.tight needs contract "2.5" or later, got "2.4"',
      'tokens: velo.gap.10 needs contract "2.5" or later, got "2.4"',
    ])
  })

  it('a 2.3 package gets one refusal per token, with the newest minor: velo.fw.label matches velo.fw. (2.4) and velo.fw.label (2.5)', () => {
    expect(withTokens('2.3').split('\n')).toEqual([
      'tokens: velo.fw.label needs contract "2.5" or later, got "2.3"',
      'tokens: velo.lh.tight needs contract "2.5" or later, got "2.3"',
      'tokens: velo.gap.10 needs contract "2.5" or later, got "2.3"',
    ])
  })

  it('a 2.4 package keeps the older gap tokens: the velo.gap.10 rule matches that path only', () => {
    // velo-brand v0.4.1 declares contract 2.4 and sets velo.gap.2, 3, 6, 11, 15 and 21.
    const gaps = Object.fromEntries(
      ['2', '3', '6', '11', '15', '21'].map((step) => [step, { $value: `${step}px` }]),
    )
    expect(problemsWithTokens('2.4', { velo: { gap: gaps } })).toBe('')
  })
})

describe('the surface under the keyboard (contract 2.7, FE-346)', () => {
  const withKeyboardColor = (contract: string): string =>
    problemsWithTokens(contract, {
      velo: { tg: { bg: { $value: '#8EE2C6', keyboard: { $value: '#BFCFE7' } } } },
    })

  it('a 2.7 package sets velo.tg.bg.keyboard next to velo.tg.bg', () => {
    expect(withKeyboardColor('2.7')).toBe('')
  })

  it('a 2.6 package may not: a 2.6 reader refuses the token as unknown; velo.tg.bg stays free', () => {
    expect(withKeyboardColor('2.6')).toBe(
      'tokens: velo.tg.bg.keyboard needs contract "2.7" or later, got "2.6"',
    )
  })
})

describe('text role tokens and the badge padding (contract 2.8, FE-376)', () => {
  const withTokens = (contract: string): string =>
    problemsWithTokens(contract, {
      velo: {
        fw: { body: { $value: 500 } },
        lh: { control: { $value: 1.111 } },
        fs: { '15': { $value: '15px' }, '17': { $value: '17px' } },
        dashboard: { action: { fs: { $value: '{velo.fs.15}' } } },
        badge: { padding: { y: { $value: '5.7px' } } },
      },
    })

  it('a 2.8 package sets the six tokens, the dashboard label as a reference to a step', () => {
    expect(withTokens('2.8')).toBe('')
  })

  it('a 2.7 package may not: a 2.7 reader refuses all six as unknown, so the package must say 2.8', () => {
    const refused = [
      'velo.badge.padding.y',
      'velo.dashboard.action.fs',
      'velo.fs.15',
      'velo.fs.17',
      'velo.fw.body',
      'velo.lh.control',
    ]
    expect(withTokens('2.7').split('\n').sort()).toEqual(
      refused.map((path) => `tokens: ${path} needs contract "2.8" or later, got "2.7"`),
    )
  })

  it('a 2.4 package keeps the older size steps: the new rules match their own paths only', () => {
    // velo-brand v0.4.1 declares contract 2.4 and sets velo.fs.8 ... velo.fs.48.
    const steps = Object.fromEntries(
      ['8', '10', '12', '14', '16', '18', '20', '48'].map((s) => [s, { $value: `${s}px` }]),
    )
    expect(problemsWithTokens('2.4', { velo: { fs: steps } })).toBe('')
  })
})

describe('secondary text on the light-blue tint (contract 2.9, FE-244)', () => {
  const withTintText = (contract: string): string =>
    problemsWithTokens(contract, {
      velo: {
        text: {
          secondary: { $value: 'rgba(76, 101, 137, 0.88)' },
          on: { tint: { secondary: { $value: '#506686' } } },
        },
      },
    })

  it('a 2.9 package sets velo.text.on.tint.secondary next to velo.text.secondary', () => {
    expect(withTintText('2.9')).toBe('')
  })

  it('a 2.8 package may not: a 2.8 reader refuses the token as unknown; velo.text.secondary stays free', () => {
    expect(withTintText('2.8')).toBe(
      'tokens: velo.text.on.tint.secondary needs contract "2.9" or later, got "2.8"',
    )
  })
})

describe('the menu border and danger color (contract 2.10, FE-494, FE-495)', () => {
  const menu = { border: { $value: '#aabedc' }, danger: { $value: '#cf243d' } }

  it('a 2.10 package sets both, and the tokens of older minors: 2.10 is above 2.9, not 2.1', () => {
    expect(problemsWithTokens('2.10', { velo: { menu, fw: { body: { $value: 500 } } } })).toBe('')
  })

  it('a 2.9 package may not: a 2.9 reader refuses both as unknown, so the package must say 2.10', () => {
    expect(problemsWithTokens('2.9', { velo: { menu } }).split('\n').sort()).toEqual([
      'tokens: velo.menu.border needs contract "2.10" or later, got "2.9"',
      'tokens: velo.menu.danger needs contract "2.10" or later, got "2.9"',
    ])
  })
})

describe('the seven colors of DSGN-19 (contract 2.11, FE-496 to FE-502)', () => {
  const seven = {
    secondary: { text: { '70': { $value: 'rgba(76, 101, 137, 0.7)' } } },
    feedback: { danger: { text: { $value: '#ad3444' } } },
    diary: {
      input: { bg: { $value: 'rgba(98, 122, 156, 0.15)' } },
      entry: { scale: { $value: '1.15' } },
    },
    checkin: { done: { bg: { $value: 'rgba(118, 221, 230, 0.3)' }, text: { $value: '#2f9ea8' } } },
    practice: { checkins: { bg: { $value: 'rgba(255, 255, 255, 0.01)' } } },
    friend: { badge: { bg: { $value: '#feecdb' } } },
  }

  it('a 2.11 package sets all seven, next to the tokens of older minors', () => {
    expect(
      problemsWithTokens('2.11', { velo: { ...seven, menu: { border: { $value: '#aabedc' } } } }),
    ).toBe('')
  })

  it('a 2.10 package may not: a 2.10 reader refuses the seven as unknown; the older diary scale stays', () => {
    expect(problemsWithTokens('2.10', { velo: seven }).split('\n').sort()).toEqual([
      'tokens: velo.checkin.done.bg needs contract "2.11" or later, got "2.10"',
      'tokens: velo.checkin.done.text needs contract "2.11" or later, got "2.10"',
      'tokens: velo.diary.input.bg needs contract "2.11" or later, got "2.10"',
      'tokens: velo.feedback.danger.text needs contract "2.11" or later, got "2.10"',
      'tokens: velo.friend.badge.bg needs contract "2.11" or later, got "2.10"',
      'tokens: velo.practice.checkins.bg needs contract "2.11" or later, got "2.10"',
      'tokens: velo.secondary.text.70 needs contract "2.11" or later, got "2.10"',
    ])
  })
})

describe("the light button's label (contract 2.13, FE-558)", () => {
  const button = { secondary: { text: { $value: '#334d6e' } } }

  it('a 2.13 package sets it', () => {
    expect(problemsWithTokens('2.13', { velo: { button } })).toBe('')
  })

  it('a 2.12 package may not: a 2.12 reader refuses the token as unknown', () => {
    expect(problemsWithTokens('2.12', { velo: { button } })).toBe(
      'tokens: velo.button.secondary.text needs contract "2.13" or later, got "2.12"',
    )
  })
})

describe('the weight of headings and buttons (FE-278)', () => {
  const headingWeightOf = (weights: Record<string, unknown>): number | null =>
    loadSkinPackage(
      writeSkinPackage({
        manifest: `schema: 1\ncontract: "${SKIN_CONTRACT}"\n`,
        tokens: { velo: { fw: weights } },
        brand: {
          displayName: 'X',
          shortName: 'X',
          themeColor: '#334d6e',
          backgroundColor: '#ffffff',
        },
      }),
      GOLDEN,
    ).headingWeight

  it('follows the token chain: the core default, the medium override, then its own override', () => {
    expect(headingWeightOf({})).toBe(600)
    expect(headingWeightOf({ medium: { $value: 500 } })).toBe(500)
    expect(headingWeightOf({ bold: { $value: 700 }, heading: { $value: '{velo.fw.bold}' } })).toBe(
      700,
    )
  })

  it('a value that is no number gives null', () => {
    expect(headingWeightOf({ heading: { $value: 'bolder' } })).toBeNull()
  })
})

describe('DTCG values -> CSS', () => {
  it('verbatim CSS, references, numbers and family lists', () => {
    const dir = writeSkinPackage({
      tokens: {
        velo: {
          tg: { header: { $value: '#1b2a41' } },
          primary: { $value: 'rgba(44, 74, 110, 0.9)', dark: { $value: '{velo.tg.header}' } },
        },
        bare: { 'font-body': { $value: ['Rubik', 'sans-serif'] } },
      },
    })
    const pkg = loadSkinPackage(dir, GOLDEN)
    expect(pkg.problems).toEqual([])
    // golden cascade order: primary, primary-dark come before tg-header
    expect(pkg.decls.map(([name]) => name).slice(0, 2)).toEqual([
      '--velo-primary',
      '--velo-primary-dark',
    ])
    const css = skinCss(pkg)
    expect(css).toContain('  --velo-primary: rgba(44, 74, 110, 0.9);')
    expect(css).toContain('  --velo-primary-dark: var(--velo-tg-header);')
    expect(css).toContain('  --font-body: Rubik, sans-serif;')
  })

  it('a value that would break out of its declaration is refused', () => {
    const dir = writeSkinPackage({
      tokens: { velo: { primary: { $value: 'red; } body { display: none' } } },
    })
    expect(problemsOf(dir)).toContain('no quotes, backslashes')
  })

  it.each([
    ['image-set("https://evil.example/t.png" 1x)', 'no quotes'],
    ['image-set(x 1x)', 'the function image-set() is not allowed'],
    ['url(https://evil.example/t.png)', 'only letters, digits'],
    ['url(evil.example/t.png)', 'the function url() is not allowed'],
    ['u\\72l(https://evil.example/t.png)', 'no quotes, backslashes'],
    ['red /*', 'no CSS comments'],
    ['rgba(0, 0, 0', 'unbalanced parentheses'],
  ])('a request or a breakout in a value is refused: %s', (value, reason) => {
    const dir = writeSkinPackage({ tokens: { velo: { primary: { $value: value } } } })
    expect(problemsOf(dir)).toContain(reason)
  })

  it('every golden value is a valid skin value (the alphabet does not cut real skins)', () => {
    const doc: Record<string, unknown> = {}
    for (const [path, token] of goldenTokenMap(GOLDEN)) {
      if (!path.startsWith('velo.') && path !== 'bare.font-body') continue
      let node = doc
      for (const key of path.split('.')) node = (node[key] ??= {}) as Record<string, unknown>
      node.$value = token.value
    }
    const dir = writeSkinPackage({
      manifest: `schema: 1\ncontract: "${SKIN_CONTRACT}"\n`,
      tokens: doc,
      brand: {
        displayName: 'X',
        shortName: 'X',
        themeColor: '#334d6e',
        backgroundColor: '#ffffff',
      },
    })
    expect(problemsOf(dir)).toBe('')
  })

  it.each(['initial', 'inherit', 'unset', 'revert'])(
    'the CSS-wide keyword %s is not a font family',
    (keyword) => {
      const dir = writeSkinPackage({
        tokens: {
          velo: { tg: { header: { $value: '#1b2a41' } } },
          bare: { 'font-body': { $value: [keyword] } },
        },
      })
      expect(problemsOf(dir)).toContain('is a CSS-wide keyword')
    },
  )

  it.each([
    ['a newline', ['Rubik', 'x\n} body { background: red } :root { --z: 1']],
    ['a backslash', ['a\\', '} body { background: red } :root { --z: y']],
    ['a quote', ["x', serif; } body {"]],
  ])('a font family list cannot inject CSS (%s)', (_, list) => {
    const dir = writeSkinPackage({
      tokens: {
        velo: { tg: { header: { $value: '#1b2a41' } } },
        bare: { 'font-body': { $value: list } },
      },
    })
    expect(problemsOf(dir)).toContain('is not a plain family name')
  })

  it('the CSS string form of a family list is parsed and checked name by name', () => {
    const dir = writeSkinPackage({
      tokens: {
        velo: { tg: { header: { $value: '#1b2a41' } } },
        bare: { 'font-body': { $value: `'Rubik', "Noto Sans", sans-serif` } },
      },
    })
    const pkg = loadSkinPackage(dir, GOLDEN)
    expect(pkg.problems).toEqual([])
    expect(skinCss(pkg)).toContain("  --font-body: Rubik, 'Noto Sans', sans-serif;")
  })

  it.each([
    ['a self-reference', { velo: { primary: { $value: '{velo.primary}' } } }],
    [
      'a cycle through two tokens',
      {
        velo: {
          primary: { $value: '{velo.text.primary}' },
          text: { primary: { $value: 'var(--velo-primary)' } },
        },
      },
    ],
    // golden --velo-glass-border is var(--velo-white): close the loop
    [
      'a cycle through a golden var() chain',
      { velo: { white: { $value: '{velo.glass.border}' } } },
    ],
  ])('%s is refused (the color would silently vanish)', (_, tokens) => {
    expect(problemsOf(writeSkinPackage({ tokens }))).toContain('a reference cycle')
  })

  it('a dangling reference and a duplicate path are named', () => {
    const dir = writeSkinPackage({
      tokens: { velo: { primary: { $value: '#000', dark: { $value: '{velo.nope}' } } } },
      extra: {
        'tokens/more.tokens.json': JSON.stringify({ velo: { primary: { $value: '#111' } } }),
      },
    })
    const problems = problemsOf(dir)
    expect(problems).toContain('reference {velo.nope} names no token')
    expect(problems).toContain('velo.primary: declared twice')
  })
})

/** 'Marmelad' and Marmelad name the same family: compare without the quotes
 *  a one-word name does not need. */
const unquote = (decl: string): string => decl.replace(/'([A-Za-z-]+)'/g, '$1')

describe('skin-to-dtcg: generation 1 -> package, no pixel changes', () => {
  /** A gen-1 skin carrying the shapes the old reference skins used. */
  function gen1(fontUrl?: string): string {
    const dir = tempDir('velo-gen1-')
    writeFileSync(
      join(dir, 'brand.json'),
      JSON.stringify({
        displayName: 'Contrast',
        shortName: 'Contrast',
        themeColor: '#14213d',
        backgroundColor: '#ffffff',
        ...(fontUrl ? { fontUrl } : {}),
      }),
    )
    writeFileSync(
      join(dir, 'tokens.css'),
      [
        '/* a high-contrast reference skin */',
        '--velo-tg-header: #14213d;',
        '--velo-primary: #fca311;',
        '--velo-primary-dark: #e5940f;',
        '--velo-text-primary: #000000;',
        '--velo-nav-active-bg: rgba(252, 163, 17, 0.25);',
        '--velo-glass-border: rgba(255, 255, 255, 0.55);',
        "--font-body: 'Marmelad', 'Noto Sans', sans-serif;",
      ].join('\n'),
    )
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"/>'
    for (const name of ['velo-word-filled', 'velo-word-blue', 'logo-white', 'favicon'])
      writeFileSync(join(dir, `${name}.svg`), svg)
    for (const [name, size] of [
      ['mandala-white', 64],
      ['mandala-blue', 64],
      ['icon-192', 192],
      ['icon-512', 512],
      ['icon-maskable-512', 512],
    ] as const)
      writeFileSync(join(dir, `${name}.png`), png(size, size, 6))
    writeFileSync(join(dir, 'apple-touch-icon-180.png'), png(180, 180, 2))
    mkdirSync(join(dir, 'bg'))
    writeFileSync(join(dir, 'bg', 'background.png'), png(1080, 1920))
    return dir
  }

  it('the converted package declares exactly the gen-1 overrides', () => {
    const from = gen1()
    const out = join(tempDir('velo-dtcg-'), 'pkg')
    const pkg = writePackage(from, out, FRONTEND)
    const before = (parseFlatTokens(readFileSync(join(from, 'tokens.css'), 'utf8')) as string[][])
      .map(([n, v]) => unquote(`${n}: ${v}`))
      .sort()
    const after = pkg.decls.map(([n, v]: [string, string]) => unquote(`${n}: ${v}`)).sort()
    expect(after).toEqual(before)
    // paths come from tokens.json, not string surgery
    const doc = JSON.parse(readFileSync(join(out, 'tokens', 'skin.tokens.json'), 'utf8'))
    expect(doc.velo.primary.dark.$value).toBe('#e5940f')
    expect(doc.velo.nav.active.bg.$value).toBe('rgba(252, 163, 17, 0.25)')
    expect(doc.bare['font-body'].$value).toBe("'Marmelad', 'Noto Sans', sans-serif")
    // the brand record moved into the package's data carrier
    const brand = JSON.parse(readFileSync(join(out, 'tokens', 'brand.tokens.json'), 'utf8'))
    expect(brand.$extensions['velo-skin'].displayName).toBe('Contrast')
    expect(readFileSync(join(out, 'primer-package.yaml'), 'utf8')).toContain('contract: "2.13"')
    expect(pkg.files).toContain('assets/bg/background.png')
  })

  it('a gen-1 fontUrl stops the conversion: self-host the font', () => {
    const from = gen1('https://fonts.googleapis.com/css2?family=Rubik')
    const out = join(tempDir('velo-dtcg-'), 'pkg')
    expect(() => writePackage(from, out, FRONTEND)).toThrow(/no external request/)
  })

  it('an unknown gen-1 token stops the conversion, named', () => {
    const from = gen1()
    writeFileSync(join(from, 'tokens.css'), '--velo-primari: #000;\n--space-1: 2px;\n')
    const out = join(tempDir('velo-dtcg-'), 'pkg')
    expect(() => writePackage(from, out, FRONTEND)).toThrow(
      /--velo-primari: not a token[\s\S]*--space-1: a frozen bare/,
    )
  })
})
