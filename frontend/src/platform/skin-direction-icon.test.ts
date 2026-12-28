// =============================================================================
// VELO Frontend -- the skin's direction icon: engine rules (contract 2.12, FE-381)
// =============================================================================
// A package may carry the default direction icon in assets/direction/. The
// files are read into trees of the same closed SVG vocabulary as the mood set
// (pinned in skin-mood-icons.test.ts). Pinned here: the icon is optional, its
// small drawing does not ship alone, and a file that is broken, painted in a
// hex or too large is a refusal naming the file.
// =============================================================================

import { afterEach, describe, expect, it } from 'vitest'

import { loadSkinPackage, readGoldenTokens } from '../../scripts/lib/skin-package.mjs'
import {
  cleanupSkinFixtures,
  DIRECTION_MARKS,
  directionIconFiles,
  directionSvg,
  writeSkinPackage,
} from './skin.test.fixture'

afterEach(cleanupSkinFixtures)

const GOLDEN = readGoldenTokens(process.cwd())

const load = (extra: Record<string, string>, minor = '2.12') =>
  loadSkinPackage(
    writeSkinPackage({ manifest: `schema: 1\ncontract: "${minor}"\n`, extra }),
    GOLDEN,
  )

describe('the direction icon of a package (contract 2.12)', () => {
  it('both files read into their own trees', () => {
    const pkg = load(directionIconFiles())
    expect(pkg.problems).toEqual([])
    expect(pkg.directionIcon?.default.children?.[0]?.attrs?.d).toBe(DIRECTION_MARKS.default)
    expect(pkg.directionIcon?.small?.children?.[0]?.attrs?.d).toBe(DIRECTION_MARKS.small)
  })

  it('the default drawing alone is a whole set: it draws at every size', () => {
    const pkg = load({ 'assets/direction/default.svg': directionSvg(DIRECTION_MARKS.default) })
    expect(pkg.problems).toEqual([])
    expect(pkg.directionIcon?.small).toBeNull()
  })

  it('a package without the files reads null, on an older minor too', () => {
    for (const minor of ['2.11', '2.12']) {
      const pkg = load({}, minor)
      expect(pkg.problems).toEqual([])
      expect(pkg.directionIcon).toBeNull()
    }
  })

  it('a 2.11 package may not carry it -- a 2.11 reader would refuse the files', () => {
    expect(load(directionIconFiles(), '2.11').problems).toContain(
      'assets/direction/: the direction icon needs contract "2.12" or later, got "2.11"',
    )
  })

  it('a manifest without a contract is refused for that, not crashed on reading its minor', () => {
    const pkg = loadSkinPackage(
      writeSkinPackage({ manifest: 'schema: 1\n', extra: directionIconFiles() }),
      GOLDEN,
    )
    expect(pkg.problems.join('\n')).toContain('contract must be a quoted point "X.Y"')
  })

  it('the small drawing does not ship alone', () => {
    const pkg = load({ 'assets/direction/default-small.svg': directionSvg(DIRECTION_MARKS.small) })
    expect(pkg.problems).toContain(
      'assets/direction/default.svg: missing -- default-small redraws it and does not ship alone',
    )
    expect(pkg.directionIcon).toBeNull()
  })

  it('a file outside the two names is not a file of the skin format', () => {
    const extra = { ...directionIconFiles(), 'assets/direction/yoga.svg': directionSvg('M0 0h1') }
    expect(load(extra).problems).toContain(
      'assets/direction/yoga.svg: not a file of the skin format (primer-package.yaml, tokens/*.tokens.json, assets/...)',
    )
  })

  it('a line painted in a hex is refused, naming the file: lines take the color around them', () => {
    const hex = directionSvg(DIRECTION_MARKS.small).replace('currentColor', '#120054')
    const extra = { ...directionIconFiles(), 'assets/direction/default-small.svg': hex }
    expect(load(extra).problems.join('\n')).toContain(
      'assets/direction/default-small.svg: <path stroke="#120054">: lines take the ink',
    )
  })

  it('a gradient is refused: the icon is one color, drawn with no per-instance ids', () => {
    const gradient = directionSvg(DIRECTION_MARKS.default).replace(
      '<path',
      '<defs><linearGradient id="g"><stop stop-color="#120054"/></linearGradient></defs>\n<path',
    )
    const extra = { ...directionIconFiles(), 'assets/direction/default.svg': gradient }
    expect(load(extra).problems).toContain(
      'assets/direction/default.svg: has an id -- the icon is one color, with no gradient or clip path',
    )
  })

  it('a file over 16 KiB is refused: the trees travel with the startup JS', () => {
    const huge = `${directionSvg(DIRECTION_MARKS.default)}${' '.repeat(16 * 1024)}`
    const extra = { ...directionIconFiles(), 'assets/direction/default.svg': huge }
    expect(load(extra).problems).toContain('assets/direction/default.svg: larger than 16384 bytes')
  })
})
