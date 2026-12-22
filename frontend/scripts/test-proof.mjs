// FE-442 -- the tests of a fix must fail without the fix.
//
//   pnpm test:proof [--strict] [--base <ref>] [--head <ref>]
//                   [-t <part of a case name>]... [<part of a test path>]...
//
// (from frontend/; the defaults are origin/deploy-machine and HEAD, so run
// `git fetch` first and commit the change: uncommitted edits are not checked).
//
// Takes the vitest files of frontend/ and packages/* that differ from the
// merge-base and runs them twice in a temporary worktree: on the merge-base
// code with the new tests and test helpers, then on the head. A new or changed
// test is OK when it fails on an assertion in the first run and passes in the
// second. A test is one `it`: for `it.each` one failing row is enough. It is
// changed when the diff touches its lines, its rows (`.each`, a loop) or what
// those rows are built of. The caller's working tree is not touched; the
// worktree is removed.
//
// A fix often adds control cases that pass without it on purpose. They are
// listed as CONTROL and fail nothing: each file with new or changed tests needs
// one OK. `--strict` asks every one of them to fail without the fix. `-t`
// narrows the check to the cases with the given text in their name.
//
// Exit code: 0 every such file has an OK test; 1 a file has only controls, a
// test is red on the head, or there is no test (with --strict: any control);
// 2 nothing is wrong but something is NOT A PROOF (a missing file, export or
// method, a throw instead of an assertion) or only Playwright specs changed;
// 3 the check itself could not run.
//
// Not seen: a new field of a value the base already returns, a new element on a
// screen, or a new name read off `import * as x` reads as a failed assertion. So
// does a snapshot of something thrown (`toThrowErrorMatching(Inline)Snapshot`),
// and an `expect.poll` whose code throws "expected ... to ...".
// Read the printed message of every OK test, above all the ones marked "read".
// A changed hook, mock or fixture alone does not make a test changed: it is
// listed only if it fails the test on the base (ALSO CATCHES IT).
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import process from 'node:process'
import { parseArgs } from 'node:util'
import { cleanEnv, exitCode, prove, readThis, uncaught } from './lib/test-proof.mjs'

const CONTROL = ['passes-on-base', 'CONTROL -- passes without the fix']
const STRICT = ['passes-on-base', 'DOES NOT CATCH THE BUG -- passes without the fix']

/** What to print, the thing to act on first. */
const groups = (strict) => [
  ['head-fails', 'RED ON THE HEAD'],
  ...(strict ? [STRICT] : []),
  ['unproven', 'NOT A PROOF -- not a failed assertion on the base'],
  ['proven', 'OK -- fails without the fix, passes with it'],
  ['also-proven', 'ALSO CATCHES IT -- untouched cases that fail without the fix'],
  ...(strict ? [] : [CONTROL]),
]

const verdicts = (strict) => [
  strict
    ? 'every checked test fails without the fix'
    : 'every file with new or changed tests has one that fails without the fix',
  'a test does not catch the bug, is red, or there is none',
  'not proven: check the cases above by hand',
]

// A signal ends the check, not the process: the cleanup still runs. The flag is
// needed because vitest answers Ctrl-C with a normal exit and a partial report.
let child
let stoppedBy
for (const signal of /** @type {const} */ (['SIGINT', 'SIGTERM', 'SIGHUP'])) {
  process.on(signal, () => {
    stoppedBy = signal
    child?.kill(signal)
  })
}

/** @returns {Promise<{ status: number | null, output: string }>} with the tail of the output */
function command(file, args, cwd, env) {
  return new Promise((resolve, reject) => {
    const stopped = () => reject(new Error(`stopped by ${stoppedBy}`))
    if (stoppedBy) return stopped()
    let output = ''
    const keep = (data) => (output = (output + data).slice(-2000))
    child = spawn(file, args, { cwd, env })
    child.stdout?.on('data', keep)
    child.stderr?.on('data', keep)
    child.on('error', reject)
    child.on('close', (status) => (stoppedBy ? stopped() : resolve({ status, output })))
  })
}

async function install(tree) {
  // No lifecycle scripts: the root `prepare` would write the shared git config.
  const args = ['install', '--frozen-lockfile', '--ignore-scripts', '--prefer-offline']
  const { status, output } = await command('pnpm', args, tree, { ...cleanEnv(), CI: 'true' })
  if (status !== 0) throw new Error(`pnpm install failed:\n${output}`)
}

async function runTests(tree, member, files) {
  const report = join(tree, '..', 'vitest.json')
  rmSync(report, { force: true })
  const args = [
    ...['exec', 'vitest', 'run', ...files.map((f) => relative(member, f))],
    ...['--reporter=json', '--includeTaskLocation', '--passWithNoTests', `--outputFile=${report}`],
  ]
  // As CI runs them: a missing snapshot fails instead of being written.
  // That CI flag lifts the local worker cap of vitest.config.ts, so the cap is set here.
  const cap = process.env.CI ? {} : { VITEST_MAX_WORKERS: '4' }
  const env = { ...cap, ...cleanEnv(), CI: 'true' }
  const { output } = await command('pnpm', args, join(tree, member), env)
  if (!existsSync(report)) throw new Error(`vitest wrote no report:\n${output}`)
  const root = realpathSync(tree)
  return new Map(
    JSON.parse(readFileSync(report, 'utf8')).testResults.map((suite) => [
      relative(root, suite.name),
      {
        failed: suite.status === 'failed',
        message: suite.message ?? '',
        cases: suite.assertionResults.map((c) => ({
          name: c.fullName,
          status: c.status,
          line: c.location?.line ?? 0,
          messages: c.failureMessages ?? [],
        })),
      },
    ]),
  )
}

async function main() {
  const { values, positionals } = parseArgs({
    options: {
      base: { type: 'string', default: 'origin/deploy-machine' },
      head: { type: 'string', default: 'HEAD' },
      name: { type: 'string', short: 't', multiple: true, default: [] },
      strict: { type: 'boolean', default: false },
    },
    allowPositionals: true,
  })
  const repo = process.cwd()
  const dirty = execFileSync('git', ['status', '--porcelain', '--', ':/frontend', ':/packages'], {
    encoding: 'utf8',
    env: cleanEnv(),
  })
  if (values.head === 'HEAD' && dirty.trim())
    console.warn('test-proof: uncommitted changes are NOT checked, only what HEAD has.\n')

  const scratch = mkdtempSync(join(tmpdir(), 'test-proof-'))
  let report
  try {
    report = await prove({
      repo,
      base: values.base,
      head: values.head,
      only: positionals,
      names: values.name,
      scratch,
      install,
      runTests,
    })
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }

  const named = values.name.length > 0
  console.log(`test-proof: ${report.head.slice(0, 8)} against ${report.mergeBase.slice(0, 8)}`)
  for (const [verdict, title] of groups(values.strict)) {
    const found = report.findings.filter((f) => f.verdict === verdict)
    if (!found.length) continue
    console.log(`\n${title} (${found.length})`)
    for (const f of found) {
      const count = f.count ? `  [${f.count}]` : ''
      console.log(`  ${f.file}${f.line ? `:${f.line}` : ''}  ${f.name}${count}`)
      const read = verdict !== 'unproven' && readThis(f.detail) ? '  <-- read it' : ''
      if (f.detail) console.log(`      ${f.detail.split('\n')[0].slice(0, 200)}${read}`)
    }
  }
  const list = (title, files) => {
    if (files.length) console.log(`\n${title}\n${files.map((file) => `  ${file}`).join('\n')}`)
  }
  list('NO TEST CATCHES THE BUG IN', uncaught(report.findings, named))
  if (!named) list('NOTHING TO CHECK -- no new or changed test', report.idle)
  list('NOT RUN -- Playwright specs, check them by hand', report.specs)
  if (named) {
    const asked = `-t ${values.name.join(', ')}`
    console.log(
      report.findings.length
        ? `\nOnly the cases named by ${asked}`
        : `\nNo new or changed test matches ${asked}`,
    )
  }
  const count = (...kinds) => report.findings.filter((f) => kinds.includes(f.verdict)).length
  console.log(
    `\ntest:proof: ${count('proven', 'also-proven')} proven, ${count('passes-on-base')} control`,
  )
  const code = exitCode(report, { strict: values.strict, named })
  console.log(`Verdict: ${verdicts(values.strict)[code]}`)
  return code
}

try {
  process.exitCode = await main()
} catch (error) {
  console.error(`test-proof: ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 3
}
