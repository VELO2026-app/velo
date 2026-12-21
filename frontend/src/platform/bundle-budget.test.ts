// =============================================================================
// VELO Frontend -- bundle budget gate tests (FE-157 stage 2E)
// =============================================================================
// `bundle-report --budget` runs against a synthetic dist/ whose entry gzip
// size is measured here, so the budget is set relative to the real number:
// within +-2% of the budget passes, beyond it fails (FE-183: both sides, both
// metrics); over the ceiling fails. The rules themselves are pinned by
// scripts/lib/bundle-budget.test.mjs; this file is the CLI end to end.
// =============================================================================

import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { afterAll, describe, expect, it } from 'vitest'

const script = join(__dirname, '../../scripts/bundle-report.mjs')
const root = mkdtempSync(join(tmpdir(), 'velo-budget-test-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

interface Budget {
  entryGzip: number
  precacheBytes: number
  startupGzip?: number
  ceiling?: { entryGzip: number; precacheBytes: number; startupGzip?: number }
}

const CEILING = { entryGzip: 1_000_000, precacheBytes: 1_000_000, startupGzip: 1_000_000 }

// Deterministic, poorly compressible entry content.
let seed = 12345
const noise = Array.from({ length: 20000 }, () => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff
  return String.fromCharCode(33 + (seed % 90))
}).join('')
const entryGzip = gzipSync(Buffer.from(noise)).length
// FE-169: the startup JS is the entry script and the app chunk it imports.
const startupGzip =
  entryGzip + gzipSync(Buffer.from('import"./app-abc.js";import("./lazy-c.js")')).length
const precacheBytes = 1000

/** Build a minimal dist/ plus a budget file, run the gate, return exit code and output. */
function run(
  name: string,
  budget: Budget,
  withSw = true,
  swList = '{url:"pre.bin",revision:null}',
  withCeiling = true,
) {
  const dir = join(root, name)
  mkdirSync(join(dir, 'assets'), { recursive: true })
  // The entry script loads the app chunk; the chunk it imports statically is
  // startup JS too, the lazy one is not.
  writeFileSync(join(dir, 'index.html'), '<script type="module" src="/assets/index-a.js"></script>')
  writeFileSync(join(dir, 'assets/index-a.js'), 'import"./app-abc.js";import("./lazy-c.js")')
  writeFileSync(join(dir, 'assets/app-abc.js'), noise)
  writeFileSync(join(dir, 'assets/lazy-c.js'), noise.split('').reverse().join(''))
  writeFileSync(join(dir, 'pre.bin'), Buffer.alloc(precacheBytes))
  if (withSw) {
    writeFileSync(join(dir, 'sw.js'), `precacheAndRoute([${swList}],{})`)
  }
  const budgetPath = join(dir, 'budget.json')
  const full = { startupGzip, ...budget }
  writeFileSync(budgetPath, JSON.stringify(withCeiling ? { ceiling: CEILING, ...full } : full))
  const r = spawnSync('node', [script, '--dist', dir, '--budget', budgetPath], {
    encoding: 'utf8',
    env: { ...process.env, GITHUB_STEP_SUMMARY: '' },
  })
  return { status: r.status, out: r.stdout + r.stderr }
}

describe('bundle-report --budget', () => {
  it('passes when sizes equal the budget and prints the delta table', () => {
    const r = run('equal', { entryGzip, precacheBytes })
    expect(r.status).toBe(0)
    expect(r.out).toContain('| app chunk gzip |')
    expect(r.out).toContain('(±0.0%)')
  })

  it('passes when entry exceeds the budget by less than 2%', () => {
    const r = run('within', { entryGzip: Math.ceil(entryGzip / 1.015), precacheBytes })
    expect(r.status).toBe(0)
    expect(r.out).toContain('Bundle budget: ok')
  })

  it('fails when entry exceeds the budget by more than 2%', () => {
    const r = run('over-entry', { entryGzip: Math.floor(entryGzip / 1.03), precacheBytes })
    expect(r.status).toBe(1)
    expect(r.out).toContain('app chunk gzip')
    expect(r.out).toContain('FAIL')
  })

  it('fails when precache exceeds the budget by more than 2%', () => {
    const r = run('over-precache', { entryGzip, precacheBytes: Math.floor(precacheBytes / 1.03) })
    expect(r.status).toBe(1)
    expect(r.out).toContain('precache')
  })

  it('fails with the value to lower the budget to when the build is >2% below it', () => {
    const r = run('below', { entryGzip: Math.ceil(entryGzip * 1.1), precacheBytes })
    expect(r.status).toBe(1)
    expect(r.out).toContain(`lower the budget to ${Math.ceil(entryGzip * 1.01)}`)
    expect(r.out).toContain('bundle-report.mjs --modules')
  })

  it('budgets the startup JS: the entry and its static imports, not the lazy chunk', () => {
    expect(run('startup', { entryGzip, precacheBytes }).status).toBe(0)
    const r = run('startup-over', {
      entryGzip,
      precacheBytes,
      startupGzip: Math.floor(startupGzip / 1.03),
    })
    expect(r.status).toBe(1)
    expect(r.out).toContain('startup JS gzip')
  })

  it('fails over the ceiling even when the budget allows it', () => {
    const r = run('ceiling', {
      entryGzip,
      precacheBytes,
      ceiling: { entryGzip: entryGzip - 1, precacheBytes: 1_000_000, startupGzip: 1_000_000 },
    })
    expect(r.status).toBe(1)
    expect(r.out).toContain('over the ceiling')
  })

  it('fails when the budget file has no ceiling', () => {
    const r = run('no-ceiling', { entryGzip, precacheBytes }, true, undefined, false)
    expect(r.status).not.toBe(0)
    expect(r.out).toContain('no positive numeric ceiling.entryGzip')
  })

  it('counts a URL listed twice once (the PWA plugin repeats the manifest icons)', () => {
    const twice = '{url:"pre.bin",revision:null},{url:"pre.bin",revision:null}'
    const r = run('twice', { entryGzip, precacheBytes }, true, twice)
    expect(r.status).toBe(0)
  })

  it('fails when dist has no sw.js', () => {
    expect(run('no-sw', { entryGzip, precacheBytes }, false).status).toBe(1)
  })

  it('the committed budget file has numeric limits', () => {
    const b = JSON.parse(
      readFileSync(join(__dirname, '../../bundle-budget.json'), 'utf8'),
    ) as Budget
    expect(Number.isFinite(b.entryGzip)).toBe(true)
    expect(Number.isFinite(b.precacheBytes)).toBe(true)
    expect(Number.isFinite(b.startupGzip)).toBe(true)
    // FE-434: the gzip ceilings are for the measure with the chunk names
    // normalized, the FE-157 target of 150 kB as shipped less the names' cost.
    // 145_500 was right while the names were held to 4500 B; at BE-314 they
    // cost 4528 B, the limit rose to 4700 B and the ceilings fell to 145_300
    // (the target as shipped is the same 150 kB).
    expect(b.ceiling?.entryGzip).toBe(145_300)
    expect(b.ceiling?.startupGzip).toBe(145_300)
    expect(b.ceiling?.precacheBytes).toBe(1_000_000)
  })
})

// FE-434: the gzip of the startup JS must not follow the hashes in chunk names.
describe('bundle-report: chunk-name hashes are not part of the measure', () => {
  const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-'
  const LAZY_CHUNKS = 300

  /** `count` distinct 8-char base64url hashes from a seeded generator. */
  function hashes(seedStart: number, count: number): string[] {
    let state = seedStart
    const out = new Set<string>()
    while (out.size < count) {
      let hash = ''
      for (let i = 0; i < 8; i++) {
        state = (state * 1103515245 + 12345) & 0x7fffffff
        hash += ALPHABET[(state >> 8) % ALPHABET.length]
      }
      out.add(hash)
    }
    return [...out]
  }

  /**
   * A dist with one startup entry that lists LAZY_CHUNKS lazy chunk names
   * (like the route dependency list of the real app chunk): the code is the
   * same for every `hashSeed`, only the names differ.
   */
  function namedDist(name: string, hashSeed: number, chunks = LAZY_CHUNKS): string {
    const dir = join(root, name)
    mkdirSync(join(dir, 'assets'), { recursive: true })
    const names = hashes(hashSeed, chunks + 1).map((h, i) =>
      i === 0 ? `app-${h}.js` : `Lazy${i}-${h}.js`,
    )
    const [appName, ...lazyNames] = names as [string, ...string[]]
    writeFileSync(
      join(dir, 'index.html'),
      '<script type="module" src="/assets/index-a.js"></script>',
    )
    writeFileSync(join(dir, 'assets/index-a.js'), `import"./${appName}";`)
    const deps = lazyNames.map((n) => `"assets/${n}"`).join(',')
    writeFileSync(join(dir, `assets/${appName}`), `${noise};const __vite__mapDeps=[${deps}];`)
    for (const lazy of lazyNames) writeFileSync(join(dir, `assets/${lazy}`), 'export default 1')
    writeFileSync(join(dir, 'pre.bin'), Buffer.alloc(precacheBytes))
    writeFileSync(join(dir, 'sw.js'), 'precacheAndRoute([{url:"pre.bin",revision:null}],{})')
    return dir
  }

  interface Report {
    entry: { bytes: number; gzip: number; gzipBuilt: number }
    startup: { bytes: number; gzip: number; gzipBuilt: number }
  }
  const report = (dir: string): Report =>
    JSON.parse(
      spawnSync('node', [script, '--dist', dir, '--json'], { encoding: 'utf8' }).stdout,
    ) as Report

  it('two builds of the same code under different names measure the same bytes', () => {
    const a = report(namedDist('names-a', 1))
    const b = report(namedDist('names-b', 99))
    expect(b.startup.bytes).toBe(a.startup.bytes)
    expect(b.startup.gzip).toBe(a.startup.gzip)
    expect(b.entry.gzip).toBe(a.entry.gzip)
    // The fixture is sensitive: the files as shipped do pack differently.
    expect(b.startup.gzipBuilt).not.toBe(a.startup.gzipBuilt)
    // And the measure is the code without the cost of the names.
    expect(a.startup.gzip).toBeLessThan(a.startup.gzipBuilt)
  })

  it('a budget taken from one build passes the other: the gate sees no change', () => {
    const a = report(namedDist('gate-a', 7))
    const dir = namedDist('gate-b', 1234)
    const budgetPath = join(dir, 'budget.json')
    writeFileSync(
      budgetPath,
      JSON.stringify({
        ceiling: { entryGzip: a.entry.gzip, precacheBytes: 1_000_000, startupGzip: a.startup.gzip },
        entryGzip: a.entry.gzip,
        precacheBytes,
        startupGzip: a.startup.gzip,
      }),
    )
    const r = spawnSync('node', [script, '--dist', dir, '--budget', budgetPath], {
      encoding: 'utf8',
      env: { ...process.env, GITHUB_STEP_SUMMARY: '' },
    })
    // Even the ceiling at exactly the measured size holds: no name noise on top.
    expect(r.status).toBe(0)
    expect(r.stdout).toContain('Bundle budget: ok')
    expect(r.stdout).toContain('(±0.0%)')
    // The download size stays in sight, not gated.
    expect(r.stdout).toMatch(
      /As shipped \(chunk names not normalized, not gated\): app chunk [\d.]+ kB gzip/,
    )
  })

  it('fails when the names cost more than the ceiling leaves for them', () => {
    // 1500 names: the hashes cost ~15 kB of gzip, over the 4700 B limit.
    const dir = namedDist('names-cost', 3, 1500)
    const { entry, startup } = report(dir)
    const budgetPath = join(dir, 'budget.json')
    writeFileSync(
      budgetPath,
      JSON.stringify({
        ceiling: CEILING,
        entryGzip: entry.gzip,
        precacheBytes,
        startupGzip: startup.gzip,
      }),
    )
    const r = spawnSync('node', [script, '--dist', dir, '--budget', budgetPath], {
      encoding: 'utf8',
      env: { ...process.env, GITHUB_STEP_SUMMARY: '' },
    })
    expect(startup.gzipBuilt - startup.gzip).toBeGreaterThan(4700)
    expect(r.status).toBe(1)
    expect(r.stdout).toContain('Bundle budget: FAIL')
    expect(r.stdout).toMatch(/the chunk names cost \d+ B, more than the 4700 B/)
  })

  describe('--base and --save-sizes', () => {
    const dir = namedDist('base-sizes', 5)
    const { entry, startup } = report(dir)
    const budgetPath = join(dir, 'budget.json')
    writeFileSync(
      budgetPath,
      JSON.stringify({
        ceiling: CEILING,
        entryGzip: entry.gzip,
        precacheBytes,
        startupGzip: startup.gzip,
      }),
    )
    const run = (...extra: string[]) =>
      spawnSync('node', [script, '--dist', dir, '--budget', budgetPath, ...extra], {
        encoding: 'utf8',
        env: { ...process.env, GITHUB_STEP_SUMMARY: '' },
      })
    const baseFile = (name: string, extra: object) => {
      const path = join(dir, name)
      writeFileSync(
        path,
        JSON.stringify({
          entryGzip: entry.gzip - 1000,
          precacheBytes,
          startupGzip: startup.gzip - 1000,
          ...extra,
        }),
      )
      return path
    }

    it('writes the measure into the saved sizes', () => {
      const saved = join(dir, 'saved.json')
      expect(run('--save-sizes', saved).status).toBe(0)
      const sizes = JSON.parse(readFileSync(saved, 'utf8')) as Record<string, unknown>
      expect(sizes).toMatchObject({
        entryGzip: entry.gzip,
        startupGzip: startup.gzip,
        measure: 'chunk-names-constant',
      })
    })

    it('compares with a base taken with the same measure', () => {
      const r = run('--base', baseFile('base-same.json', { measure: 'chunk-names-constant' }))
      expect(r.stdout).toContain('+1.00 kB')
    })

    it('does not compare with a base taken before the measure (names as built, ~4.3 kB higher)', () => {
      const r = run('--base', baseFile('base-old.json', {}))
      expect(r.status).toBe(0)
      expect(r.stdout).not.toContain('+1.00 kB')
      expect(r.stdout).toMatch(/\| n\/a \|/)
    })
  })
})
