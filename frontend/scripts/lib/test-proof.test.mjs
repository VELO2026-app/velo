// FE-442 -- the logic of scripts/test-proof.mjs. The git side runs on a real
// throwaway repository; installing and running the tests are stand-ins.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fixtureEnv, run } from './test-git-fixtures.mjs'
import {
  classifyFailure,
  exitCode,
  isSpecFile,
  isTestFile,
  isTestSupport,
  judgeFile,
  missingImports,
  parseHunks,
  prove,
  testCases,
  touches,
} from './test-proof.mjs'

const FILE = 'frontend/src/a.test.ts'
const SOURCE = `import { it } from 'vitest'
import { fresh } from '@/a'
const helper = () => fresh
it('one', () => {
  expect(1).toBe(1)
})
it.each([1, 2])('row %s', (n) => {
  expect(n).toBe(n)
})
it('through a helper', () => helper())
`

const passed = (name, line) => ({ name, line, status: 'passed', messages: [] })
const failed = (name, line, message = 'AssertionError: expected 1 to be 2\n    at x') => ({
  name,
  line,
  status: 'failed',
  messages: [message],
})
const suite = (...cases) => ({ failed: false, message: '', cases })

const judge = (options) =>
  judgeFile({
    file: FILE,
    source: SOURCE,
    hunks: [{ start: 1, count: 20 }],
    missing: new Map(),
    original: undefined,
    ...options,
  }).map(({ name, verdict }) => [name, verdict])

describe('which files take part', () => {
  it('takes vitest files of the app and the packages only', () => {
    expect(isTestFile('frontend/src/a.test.ts')).toBe(true)
    expect(isTestFile('frontend/scripts/lib/a.test.mjs')).toBe(true)
    expect(isTestFile('packages/velo-ui/src/a.test.ts')).toBe(true)
    expect(isTestFile('.github/scripts/a.test.mjs')).toBe(false)
    expect(isTestFile('frontend/src/a.ts')).toBe(false)
    expect(isSpecFile('frontend/e2e/a.spec.ts')).toBe(true)
  })

  it.each([
    'frontend/src/platform/testing.ts',
    'frontend/src/composables/useX.testing.ts',
    'frontend/src/views/carousel.test.fixture.ts',
    'frontend/src/test-setup.node.ts',
    'frontend/src/__snapshots__/a.test.ts.snap',
    'frontend/scripts/lib/test-git-fixtures.mjs',
    'frontend/vitest.config.ts',
  ])('takes the test helper %s onto the base', (path) => {
    expect(isTestSupport(path)).toBe(true)
  })

  it('leaves the code under test on the base', () => {
    expect(isTestSupport('frontend/src/platform/instance.ts')).toBe(false)
    expect(isTestSupport('frontend/scripts/lib/test-proof.mjs')).toBe(false)
  })
})

describe('changed lines', () => {
  it('reads added lines and removals out of a diff', () => {
    const hunks = parseHunks('@@ -1 +1 @@\n x\n@@ -5,2 +4,0 @@\n@@ -9,0 +8,3 @@ fn\n')

    expect(hunks).toEqual([
      { start: 1, count: 1 },
      { start: 4, count: 0 },
      { start: 8, count: 3 },
    ])
  })

  it('counts a removal inside a case, not one right after it', () => {
    expect(touches([{ start: 4, count: 0 }], [3, 6])).toBe(true)
    expect(touches([{ start: 6, count: 0 }], [3, 6])).toBe(false)
    expect(touches([{ start: 6, count: 1 }], [3, 6])).toBe(true)
    expect(touches([{ start: 7, count: 1 }], [3, 6])).toBe(false)
  })
})

describe('test cases of a file', () => {
  it('gives each `it` its lines and what it reads, helpers followed through', () => {
    const cases = testCases(FILE, SOURCE)

    expect(cases.map((c) => c.lines)).toEqual([
      [4, 6],
      [7, 9],
      [10, 10],
    ])
    expect(cases.map((c) => c.names.has('fresh'))).toEqual([false, false, true])
  })

  it('does not count a type as something read', () => {
    const [typed] = testCases(FILE, "it('typed', () => ({ a: 1 }) as fresh)")

    expect(typed.names.has('fresh')).toBe(false)
  })
})

describe('imports the base does not have', () => {
  const base = {
    'frontend/src/a.ts': "export * from './b'\nexport const kept = 1\nexport type T = string\n",
    'frontend/src/b.ts': 'export function starred() {}\n',
  }
  const read = (path) => base[path] ?? null
  const missing = (source) => [...missingImports(FILE, source, read).keys()]

  it('names a new export and a new file, and accepts what is there', () => {
    const source = `import { kept, starred, fresh as renamed } from '@/a'
import other from './new-module'
import { it } from 'vitest'
`
    expect(missing(source)).toEqual(['renamed', 'other'])
  })

  it('ignores types, which are gone at run time', () => {
    expect(missing("import type { Gone } from '@/a'\nimport { type Lost } from './b'\n")).toEqual(
      [],
    )
  })
})

describe('why a test failed on the base', () => {
  it.each([
    ['AssertionError: expected 1 to be 2', 'assertion'],
    ['Error: Snapshot `a 1` mismatched', 'assertion'],
    ['AssertionError: expected [Function] to not throw an error but TypeError: x.y', 'assertion'],
    ["AssertionError: promise rejected 'Error: Cannot find module x' instead of", 'missing'],
    ['Error: Failed to resolve import "./x" from "y". Does the file exist?', 'missing'],
    ['TypeError: __vite_ssr_import_1__.nope is not a function', 'missing'],
    ['[vitest] No "save" export is defined on the "@/api" mock.', 'missing'],
    ['TypeError: to.params.rest.join is not a function', 'error'],
    ["TypeError: Cannot read properties of undefined (reading 'value')", 'error'],
  ])('%s -> %s', (message, kind) => {
    expect(classifyFailure(`${message}\n    at file.ts:1:1`)).toBe(kind)
  })
})

describe('the verdict on a file', () => {
  it('needs a failed assertion on the base and a green head', () => {
    const head = suite(passed('one', 4), passed('through a helper', 10))

    expect(judge({ head, base: suite(failed('one', 4), passed('through a helper', 10)) })).toEqual([
      ['one', 'proven'],
      ['through a helper', 'passes-on-base'],
    ])
    expect(judge({ head: suite(failed('one', 4)), base: suite(failed('one', 4)) })).toEqual([
      ['one', 'head-fails'],
    ])
  })

  it('does not take a failure over a new export for a proof', () => {
    const missing = new Map([['fresh', "the export 'fresh' of '@/a'"]])
    const head = suite(passed('one', 4), passed('through a helper', 10))
    const base = suite(failed('one', 4), failed('through a helper', 10))

    expect(judge({ head, base, missing })).toEqual([
      ['one', 'proven'],
      ['through a helper', 'unproven'],
    ])
  })

  it('does not take a file that fails to load for a proof', () => {
    const base = { failed: true, message: 'Failed to resolve import "./x"', cases: [] }

    expect(judge({ head: suite(passed('one', 4)), base })).toEqual([['one', 'unproven']])
  })

  it('counts an `it.each` as one test: one failing row proves it', () => {
    const head = suite(passed('row 1', 7), passed('row 2', 7))

    expect(judge({ head, base: suite(passed('row 1', 7), failed('row 2', 7)) })).toEqual([
      ['row 2', 'proven'],
    ])
    expect(judge({ head, base: suite(passed('row 1', 7), passed('row 2', 7)) })).toEqual([
      ['row 1', 'passes-on-base'],
    ])
  })

  it('leaves an untouched case alone unless it fails without the fix', () => {
    const head = suite(passed('one', 4), passed('through a helper', 10))
    const base = suite(passed('one', 4), failed('through a helper', 10))

    expect(judge({ head, base, original: head, hunks: [] })).toEqual([
      ['through a helper', 'also-proven'],
    ])
  })

  it('calls a file that is red or not run on the head what it is', () => {
    const head = { failed: true, message: 'SyntaxError: bad', cases: [] }

    expect(judge({ head })).toEqual([['(whole file)', 'head-fails']])
    expect(judge({ head: undefined })).toEqual([['(whole file)', 'unproven']])
  })

  it('does not judge a skipped case', () => {
    const head = suite({ name: 'one', line: 4, status: 'skipped', messages: [] })

    expect(judge({ head, base: head })).toEqual([])
  })

  it('keeps apart two runs of one name, as an `it` in a loop gives', () => {
    const head = suite(passed('one', 4), passed('one', 4))
    const base = suite(failed('one', 4), passed('one', 4))

    expect(judge({ head, base })).toEqual([['one', 'proven']])
  })

  it('judges only the cases named', () => {
    const head = suite(passed('one', 4), passed('through a helper', 10))

    expect(judge({ head, base: head, names: ['helper'] })).toEqual([
      ['through a helper', 'passes-on-base'],
    ])
  })
})

describe('exit code', () => {
  const report = (...verdicts) => ({
    findings: verdicts.map((verdict) => ({ verdict })),
    specs: [],
  })

  it.each([
    [report('proven'), 0],
    [report('proven', 'passes-on-base'), 1],
    [report('proven', 'head-fails'), 1],
    [report('proven', 'unproven'), 2],
    [report(), 1],
    [{ findings: [], specs: ['frontend/e2e/a.spec.ts'] }, 2],
  ])('%o -> %i', (input, code) => {
    expect(exitCode(input)).toBe(code)
  })
})

describe('the two runs', () => {
  let dir

  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  const write = (repo, files) => {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(repo, path)), { recursive: true })
      writeFileSync(join(repo, path), text)
    }
    run(repo, 'add', '-A')
    run(repo, 'commit', '--quiet', '--no-gpg-sign', '-m', 'commit')
    return run(repo, 'rev-parse', 'HEAD')
  }

  /** A fix: the code, its test and a test helper change together. */
  function fixRepo() {
    dir = mkdtempSync(join(tmpdir(), 'test-proof-test-'))
    const repo = join(dir, 'repo')
    spawnSync('git', ['init', '--quiet', repo], { env: fixtureEnv })
    const base = write(repo, {
      'frontend/src/a.ts': 'bug',
      'frontend/src/testing.ts': 'old helper',
      'frontend/src/a.test.ts': "it('old', () => {})\n",
    })
    const head = write(repo, {
      'frontend/src/a.ts': 'fixed',
      'frontend/src/testing.ts': 'new helper',
      'frontend/src/a.test.ts': "it('old', () => {})\nit('new', () => {})\n",
    })
    const scratch = join(dir, 'scratch')
    mkdirSync(scratch)
    return { repo, base, head, scratch }
  }

  /** Stands in for vitest: `new` passes where the code is fixed. */
  const runner = (seen) => (tree, member, files) => {
    const text = (path) => readFileSync(join(tree, path), 'utf8')
    seen.push([text('frontend/src/a.ts'), text('frontend/src/testing.ts')])
    return new Map(
      files.map((file) => {
        const names = [...text(file).matchAll(/it\('(\w+)'/g)].map((m) => m[1])
        const result = (name, i) =>
          name === 'new' && text('frontend/src/a.ts') === 'bug'
            ? failed(name, i + 1)
            : passed(name, i + 1)
        return [file, suite(...names.map(result))]
      }),
    )
  }

  it('runs the head tests on the base code and leaves the working tree alone', async () => {
    const repo = fixRepo()
    writeFileSync(join(repo.repo, 'frontend/src/a.ts'), 'uncommitted')
    const seen = []

    const report = await prove({ ...repo, install: () => {}, runTests: runner(seen) })

    expect(report.findings.map((f) => [f.name, f.verdict])).toEqual([['new', 'proven']])
    expect(seen).toEqual([
      ['bug', 'old helper'],
      ['bug', 'new helper'],
      ['fixed', 'new helper'],
    ])
    expect(readFileSync(join(repo.repo, 'frontend/src/a.ts'), 'utf8')).toBe('uncommitted')
    expect(run(repo.repo, 'worktree', 'list').split('\n')).toHaveLength(1)
    expect(existsSync(join(repo.scratch, 'tree'))).toBe(false)
  })

  it('works from a git hook, which exports GIT_DIR', async () => {
    const repo = fixRepo()
    vi.stubEnv('GIT_DIR', join(dir, 'nowhere'))

    const report = await prove({ ...repo, install: () => {}, runTests: runner([]) })
    vi.unstubAllEnvs()

    expect(report.findings).toHaveLength(1)
  })

  it('takes a renamed test as the same test and drops a deleted helper', async () => {
    const repo = fixRepo()
    const before = write(repo.repo, { 'frontend/src/gone.testing.ts': 'x' })
    run(repo.repo, 'mv', 'frontend/src/a.test.ts', 'frontend/src/b.test.ts')
    run(repo.repo, 'rm', '--quiet', 'frontend/src/gone.testing.ts')
    const head = write(repo.repo, {})
    const present = []
    const stand = runner([])
    const runTests = (tree, member, files) => {
      present.push([files[0], existsSync(join(tree, 'frontend/src/gone.testing.ts'))])
      return stand(tree, member, files)
    }

    const report = await prove({ ...repo, base: before, head, install: () => {}, runTests })

    expect(report.findings).toEqual([])
    expect(present).toEqual([
      ['frontend/src/a.test.ts', true],
      ['frontend/src/b.test.ts', false],
      ['frontend/src/b.test.ts', false],
    ])
  })

  it('installs nothing when no test takes part', async () => {
    const repo = fixRepo()
    const install = vi.fn()

    const report = await prove({ ...repo, only: ['other'], install, runTests: runner([]) })

    expect(report.findings).toEqual([])
    expect(install).not.toHaveBeenCalled()
  })

  it('removes the worktree when a run throws', async () => {
    const repo = fixRepo()
    const runTests = () => {
      throw new Error('vitest wrote no report')
    }

    await expect(prove({ ...repo, install: () => {}, runTests })).rejects.toThrow('no report')
    expect(run(repo.repo, 'worktree', 'list').split('\n')).toHaveLength(1)
  })

  it('reports a check that could not run with its own exit code', () => {
    const repo = fixRepo()
    const script = fileURLToPath(new URL('../test-proof.mjs', import.meta.url))

    const result = spawnSync('node', [script, '--base', 'no-such-ref'], {
      cwd: repo.repo,
      env: fixtureEnv,
      encoding: 'utf8',
    })

    expect(result.status).toBe(3)
    expect(result.stderr).toContain('test-proof:')
  })
})
