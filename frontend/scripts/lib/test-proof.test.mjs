// FE-442 -- the logic of scripts/test-proof.mjs. The git side runs on a real
// throwaway repository; installing and running the tests are stand-ins.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fixtureEnv, run, useQuietGitConfig } from './test-git-fixtures.mjs'
import {
  classifyFailure,
  cleanEnv,
  exitCode,
  headline,
  isSpecFile,
  isTestFile,
  isTestSupport,
  judgeFile,
  missingImports,
  parseHunks,
  prove,
  readThis,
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

  const reads = (source) => testCases(FILE, source).map((c) => c.names.has('NEW'))

  it.each([
    ['a `describe` body', "describe('d', () => { const limit = NEW; it('a', () => limit) })"],
    ['a `describe` body, unnamed by the case', "describe('d', () => { setup(NEW); it('a', f) })"],
    ['a hook of the block', "describe('d', () => { beforeEach(() => set(NEW)); it('a', f) })"],
    ['a hook of the file', "beforeEach(() => set(NEW))\nit('a', f)"],
    ['a hook through a helper', "const reset = () => NEW\nafterEach(reset)\nit('a', f)"],
    ['the rows of a `describe.each`', "describe.each(NEW)('d', () => { it('a', f) })"],
    ['the rows of a loop', "for (const row of NEW) { it('a', f) }"],
    ['a helper of the block', "describe('d', () => { const get = () => NEW; it('a', get) })"],
  ])('counts what is read by %s', (_, source) => {
    expect(reads(source)).toEqual([true])
  })

  it('does not give a case what only its neighbour reads', () => {
    const source = `const top = NEW
describe('a', () => {
  const get = () => NEW
  function declared() { return NEW }
  beforeEach(() => other())
  it('uses it', () => get())
  it('does not', () => 1)
})
describe('b', () => { beforeEach(() => set(NEW)); it('in b', f) })
it('after', () => 1)
`
    expect(reads(source)).toEqual([true, false, true, false])
  })

  /** What is said of an old case that passes on both, when line 1 changed. */
  const onLine1 = (source) => {
    const [first] = testCases(FILE, source)
    const head = suite(passed('t', first.lines[0]))
    return judge({ source, head, base: head, original: head, hunks: [{ start: 1, count: 1 }] })
  }

  it.each([
    ['the rows of an `it.each`', "const ROWS = [1]\nit.each(ROWS)('r', f)"],
    ['what the rows are built of', "const A = 1\nconst ROWS = [A]\nit.each(ROWS)('r', f)"],
    [
      'the rows of a `describe.each`',
      "const R = [1]\ndescribe.each(R)('d', () => {\n  it('a', f)\n})",
    ],
    ['rows written above the case', "describe.each([1])('d', () => {\n  it('a', f)\n})"],
    ['the rows of a loop', "const R = [1]\nfor (const row of R) {\n  it('a', f)\n}"],
  ])('takes a case for changed with %s', (_, source) => {
    expect(onLine1(source)).toEqual([['t', 'passes-on-base']])
  })

  it.each([
    ['a mock its body reads', "const mocks = {}\nit('a', () => mocks)"],
    ['a hook', "beforeEach(() => set(1))\nit('a', f)"],
  ])('does not take a case for changed with %s', (_, source) => {
    expect(onLine1(source)).toEqual([])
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

  /** What a test that imports `wanted` from a carried helper misses. */
  const through = (helper, wanted = '{ make }', more = {}) => {
    const files = { ...base, ...more, 'frontend/src/a.testing.ts': helper }
    const source = `import ${wanted} from './a.testing'\n`
    return [...missingImports(FILE, source, (path) => files[path] ?? null).keys()]
  }
  const NEW = "import { NEW } from './a'\n"

  it.each([
    ['an export that reads it', `${NEW}export const make = () => NEW`],
    ['a helper of the helper', `${NEW}const get = () => NEW\nexport function make() { get() }`],
    ['a renamed export', `${NEW}const get = () => NEW\nexport { get as make }`],
    ['a re-export of it', "export { NEW as make } from './a'"],
  ])('follows a test helper into %s', (_, helper) => {
    expect(through(helper)).toEqual(['make'])
  })

  it.each([
    ["export * from './b.testing'", "import { NEW } from './a'\nexport const make = () => NEW"],
    [
      "export { make } from './b.testing'",
      "import { NEW } from './a'\nexport const make = () => NEW",
    ],
  ])('follows `%s` into the next helper', (helper, next) => {
    expect(through(helper, '{ make }', { 'frontend/src/b.testing.ts': next })).toEqual(['make'])
  })

  it('takes a default and a whole namespace of a helper', () => {
    expect(through(`${NEW}export default function () { return NEW }`, 'make')).toEqual(['make'])
    expect(through(`${NEW}export const make = () => NEW`, '* as all')).toEqual(['all'])
  })

  it('gives all of the file what a helper reads as soon as it is imported', () => {
    const helper = `${NEW}beforeEach(() => set(NEW))\nexport const make = () => 1`

    expect(through(helper)).toEqual(['*'])
  })

  it('leaves alone an export of the helper that reads nothing new', () => {
    const helper = `${NEW}import { kept } from './a'
export const make = () => kept
export const other = () => NEW`

    expect(through(helper)).toEqual([])
  })

  it('stops at helpers that import each other', () => {
    const next = "import { make } from './a.testing'\nexport const back = make"

    expect(
      through("import { back } from './b.testing'\nexport const make = () => back", '{ make }', {
        'frontend/src/b.testing.ts': next,
      }),
    ).toEqual([])
  })

  it('ignores types, which are gone at run time', () => {
    expect(missing("import type { Gone } from '@/a'\nimport { type Lost } from './b'\n")).toEqual(
      [],
    )
  })
})

describe('why a test failed on the base', () => {
  const OWN = '\n    at file.ts:1:1'
  const VITEST =
    '\n    at x (/r/node_modules/.pnpm/e/node_modules/@vitest/expect/dist/index.js:1:1)'
  const throws = (rest) => `AssertionError: expected [Function] to ${rest}`

  it.each([
    ['AssertionError: expected 1 to be 2', 'assertion'],
    ['Error: Snapshot `a 1` mismatched', 'assertion'],
    [throws('throw an error'), 'assertion'],
    [throws("throw error including 'bad' but got 'no currency'"), 'assertion'],
    [throws("not throw an error but 'Error: no currency' was thrown"), 'assertion'],
    [throws("not throw an error but 'TypeError: x.reset is not a funct…' was thrown"), 'error'],
    [throws("not throw an error but 'ReferenceError: nope is not defined' was thrown"), 'error'],
    [throws("throw error including 'bad' but got 'x.reset is not a function'"), 'error'],
    [throws("throw error matching /bad/ but got 'Cannot read properties of undefined'"), 'error'],
    [throws("throw error including 'bad' but got 'aVeryLongStoreName.aVeryLo…'"), 'error'],
    ['AssertionError: expected error to be instance of Refusal', 'error'],
    ['AssertionError: expected a thrown error to be Error: bad input', 'error'],
    ['AssertionError: expected TypeError: x is not a function to be an instance of Y', 'error'],
    ['AssertionError: expected error to match asymmetric matcher', 'error'],
    ['AssertionError: expected Error: the server answered with something… to be null', 'error'],
    ['AssertionError: expected Error: no currency to be null', 'assertion'],
    ['AssertionError: expected { id: 1, …(2) } to deeply equal { id: 2, …(2) }', 'assertion'],
    [throws("not throw an error but 'Error: Cannot find module x' was thrown"), 'missing'],
    ['Error: Failed to resolve import "./x" from "y". Does the file exist?', 'missing'],
    ['TypeError: __vite_ssr_import_1__.nope is not a function', 'missing'],
    ['[vitest] No "save" export is defined on the "@/api" mock.', 'missing'],
    ['TypeError: to.params.rest.join is not a function', 'error'],
    ["TypeError: Cannot read properties of undefined (reading 'value')", 'error'],
    ['Error: expected a number', 'error'],
    ['Error: STACK_TRACE_ERROR', 'error'],
  ])('%s -> %s', (message, kind) => {
    expect(classifyFailure(`${message}${OWN}`)).toBe(kind)
  })

  // What `.resolves`, `.rejects` and `expect.poll` throw: an Error from inside vitest.
  it.each([
    ['Error: expected 1 to be 2', 'assertion'],
    ['Error: promise rejected "Error: no currency" instead of resolving', 'assertion'],
    ['Error: promise resolved "1" instead of rejecting', 'assertion'],
    ["Error: expected [Function] to throw error including 'a' but got 'b'", 'assertion'],
    ['Error: promise rejected "TypeError: x.load is not a function" instead of resolving', 'error'],
    ['Error: expected TypeError: x.load is not a function to match object {}', 'error'],
    [
      "Error: expected [Function] to throw error including 'a' but got 'x is not a function'",
      'error',
    ],
    // What vitest 4 prints when it cuts the thrown thing.
    [
      `Error: promise rejected "Error: [vitest] No "old" export is define… { codeFrame: '…' }" instead of resolving`,
      'error',
    ],
    [
      'Error: promise rejected "Error: the server answered with something…" instead of resolving',
      'error',
    ],
    ['Error: promise rejected "{ status: 500, …(1) }" instead of resolving', 'error'],
    [
      `Error: promise rejected "AssertionError: expected 'the server answ… { …(4) }" instead of resolving`,
      'assertion',
    ],
    [
      `Error: expected Error: [vitest] No "old" export is define… { codeFrame: '…' } to match object { status: 404 }`,
      'error',
    ],
    [
      'Error: expected Error: the server answered with something… to not be an instance of Error',
      'error',
    ],
    [
      'Error: expected Error: no to deeply equal Error: the server answered with something…',
      'assertion',
    ],
    [
      `Error: expected [Function] to not throw an error but 'Error: [vitest] No "old" export is d…' was thrown`,
      'error',
    ],
    ['Error: expected error to match asymmetric matcher', 'error'],
    // Thrown by the code inside `expect.poll`, under vitest's own frame.
    ['Error: expected a number', 'error'],
  ])('from vitest itself: %s -> %s', (message, kind) => {
    expect(classifyFailure(`${message}${VITEST}`)).toBe(kind)
  })

  it('says a timeout is a timeout', () => {
    expect(headline('Error: STACK_TRACE_ERROR\n    at x')).toBe('Error: the test timed out')
  })

  it('marks an assertion on `undefined` to be read', () => {
    expect(readThis('AssertionError: expected undefined to be 5')).toBe(true)
    expect(readThis('AssertionError: expected 1 to be undefined')).toBe(false)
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

  it.each([
    ['an import that is not there', 'Error: Failed to resolve import "./x" from "y".'],
    ['a throw instead of an assertion', 'TypeError: list.at is not a function'],
  ])('does not take %s for a proof', (_, message) => {
    const head = suite(passed('one', 4))

    expect(judge({ head, base: suite(failed('one', 4, message)) })).toEqual([['one', 'unproven']])
  })

  /** A test file judged whole: it passes on the head, `message` fails it on the base. */
  const onBase = (source, message, helpers = {}) => {
    const files = { 'frontend/src/a.ts': 'export const store = {}', ...helpers }
    const cases = testCases(FILE, source)
    const head = suite(passed('t', cases[0].lines[0]))
    const base = suite(failed('t', cases[0].lines[0], message))
    const missing = missingImports(FILE, source, (path) => files[path] ?? null)
    return judge({ source, head, base, missing, hunks: [{ start: 1, count: 99 }] })
  }
  const UNDEFINED = 'AssertionError: expected 1 to be undefined'

  it.each([
    [
      'a `not.toThrow` over a new method',
      "it('t', () => expect(() => store.reset()).not.toThrow())",
      "AssertionError: expected [Function] to not throw an error but 'TypeError: x' was thrown",
    ],
    [
      'a new export read in a `describe` body',
      "import { NEW } from './a'\ndescribe('d', () => {\n  const limit = NEW\n  it('t', f)\n})",
      UNDEFINED,
    ],
    [
      'a new export read in a hook',
      "import { NEW } from './a'\nlet limit\nbeforeEach(() => { limit = NEW })\nit('t', f)",
      UNDEFINED,
    ],
  ])('does not take %s for a proof', (_, source, message) => {
    expect(onBase(source, message)).toEqual([['t', 'unproven']])
  })

  it('does not take a new export behind a test helper for a proof', () => {
    const helpers = {
      'frontend/src/a.testing.ts': "import { NEW } from './a'\nexport const make = () => NEW",
    }
    const source = "import { make } from './a.testing'\nit('t', () => expect(1).toBe(make()))"

    expect(onBase(source, UNDEFINED, helpers)).toEqual([['t', 'unproven']])
  })

  it('takes nothing for a proof when the whole file reads a new name', () => {
    const head = suite(passed('one', 4))
    const base = suite(failed('one', 4))
    const missing = new Map([['*', "the export 'NEW' of './a'"]])

    expect(judge({ head, base, missing })).toEqual([['one', 'unproven']])
  })

  it('distrusts a failure of a case whose lines are not known', () => {
    const head = suite(passed('made', 99))
    const base = suite(failed('made', 99))

    expect(judge({ head, base, missing: new Map([['NEW', 'x']]) })).toEqual([['made', 'unproven']])
    expect(judge({ head, base })).toEqual([['made', 'proven']])
  })

  it('calls a case that passes on the base a control, whatever it reads', () => {
    const head = suite(passed('through a helper', 10))

    expect(judge({ head, base: head, missing: new Map([['fresh', 'x']]) })).toEqual([
      ['through a helper', 'passes-on-base'],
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
  /** `'a:proven'` is a proven test of the file `a`. */
  const report = (...findings) => ({
    findings: findings.map((f) => ({ file: f.split(':')[0], verdict: f.split(':')[1] })),
    specs: [],
  })

  it.each([
    [['a:proven'], 0],
    [['a:proven', 'a:passes-on-base'], 0],
    [['a:proven', 'b:passes-on-base'], 1],
    [['a:passes-on-base'], 1],
    [['a:also-proven', 'a:passes-on-base'], 0],
    [['a:proven', 'b:head-fails'], 1],
    [['a:proven', 'a:unproven'], 2],
    [['a:unproven', 'a:passes-on-base'], 2],
    [['a:passes-on-base', 'b:unproven'], 1],
    [[], 1],
  ])('%j -> %i', (findings, code) => {
    expect(exitCode(report(...findings))).toBe(code)
  })

  it('fails a control when asked to be strict', () => {
    expect(exitCode(report('a:proven', 'a:passes-on-base'), { strict: true })).toBe(1)
    expect(exitCode(report('a:proven'), { strict: true })).toBe(0)
  })

  it('does not pass `-t` that names untouched cases only', () => {
    expect(exitCode(report('a:also-proven'), { named: true })).toBe(1)
    expect(exitCode(report('a:also-proven'))).toBe(0)
  })

  it('leaves Playwright specs unproven', () => {
    expect(exitCode({ findings: [], specs: ['frontend/e2e/a.spec.ts'] })).toBe(2)
  })
})

describe('the two runs', () => {
  let dir

  useQuietGitConfig()
  afterEach(() => {
    vi.unstubAllEnvs()
    rmSync(dir, { recursive: true, force: true })
  })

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

    expect(report.findings).toHaveLength(1)
  })

  it('keeps the config the caller chose for git', () => {
    dir = mkdtempSync(join(tmpdir(), 'test-proof-test-'))
    vi.stubEnv('GIT_DIR', '/nowhere')
    vi.stubEnv('GIT_CONFIG_GLOBAL', '/dev/null')
    vi.stubEnv('GIT_CONFIG_SYSTEM', '/dev/null')

    const env = cleanEnv()

    expect([env.GIT_DIR, env.GIT_CONFIG_GLOBAL, env.GIT_CONFIG_SYSTEM]).toEqual([
      undefined,
      '/dev/null',
      '/dev/null',
    ])
  })

  it('does not let a file written by one run reach the next', async () => {
    const repo = fixRepo()
    const seen = []
    const stand = runner([])
    const runTests = (tree, member, files) => {
      const written = join(tree, 'frontend/src/written.snap')
      seen.push(existsSync(written))
      writeFileSync(written, 'by a run')
      return stand(tree, member, files)
    }

    await prove({ ...repo, install: () => {}, runTests })

    expect(seen).toEqual([false, false, false])
  })

  it('takes a setup file that reads a new export into every test', async () => {
    const repo = fixRepo()
    const head = write(repo.repo, {
      'frontend/src/a.ts': 'export const NEW = 1 // fixed',
      'frontend/src/test-setup.ts': "import { NEW } from './a'\nbeforeEach(() => set(NEW))",
      'frontend/src/a.test.ts': "it('old', () => {})\nit('new', () => {})\nit('newer', f)\n",
    })
    const runTests = (tree, member, files) => {
      const fixed = readFileSync(join(tree, 'frontend/src/a.ts'), 'utf8').includes('fixed')
      return new Map(
        files.map((file) => [
          file,
          suite(...['old', 'newer'].map((name, i) => (fixed ? passed : failed)(name, i + 1))),
        ]),
      )
    }

    const report = await prove({ ...repo, head, install: () => {}, runTests })

    expect(report.findings.map((f) => f.verdict)).toContain('unproven')
    expect(report.findings.map((f) => f.verdict)).not.toContain('proven')
  })

  it('lists a changed test file with no new or changed test', async () => {
    const repo = fixRepo()
    run(repo.repo, 'mv', 'frontend/src/a.test.ts', 'frontend/src/b.test.ts')
    const head = write(repo.repo, {})

    const report = await prove({
      ...repo,
      base: repo.head,
      head,
      install: () => {},
      runTests: runner([]),
    })

    expect(report.idle).toEqual(['frontend/src/b.test.ts'])
  })

  it('tells how to clean up when it cannot, and keeps the error of the run', async () => {
    const repo = fixRepo()
    const warn = vi.fn()
    const runTests = (tree) => {
      run(repo.repo, 'worktree', 'lock', tree)
      throw new Error('vitest wrote no report')
    }

    await expect(prove({ ...repo, install: () => {}, runTests, warn })).rejects.toThrow('no report')
    expect(warn.mock.calls[0][0]).toMatch(/git -C .* worktree remove --force --force .*tree/)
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
