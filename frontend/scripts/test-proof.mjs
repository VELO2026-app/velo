// FE-442 -- the tests of a fix must fail without the fix.
//
//   pnpm test:proof [--base <ref>] [--head <ref>] [-t <part of a case name>]...
//                   [<part of a test path>]...
//
// (from frontend/; the defaults are origin/deploy-machine and HEAD, so run
// `git fetch` first and commit the change: uncommitted edits are not checked).
//
// Takes the vitest files of frontend/ and packages/* that differ from the
// merge-base and runs them twice in a temporary worktree: on the merge-base
// code with the new tests and test helpers, then on the head. Every new or
// changed test has to fail on an assertion in the first run and pass in the
// second. A test is one `it`: for `it.each` one failing row is enough. The
// caller's working tree is not touched; the worktree is removed.
//
// A fix often adds control cases that pass without it on purpose. They are
// reported too; `-t` narrows the check to the regression cases by name.
//
// Exit code: 0 proven; 1 a test passes without the fix, fails on the head, or
// there is no test at all; 2 nothing is wrong but something is not proven (a
// missing file, export or method, a throw instead of an assertion, Playwright
// specs); 3 the check itself could not run.
//
// Not seen: a new field of a value the base already returns, or a new element
// on a screen, reads as a failed assertion. Read the printed message of every
// OK test.
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import process from 'node:process'
import { parseArgs } from 'node:util'
import { cleanEnv, exitCode, prove } from './lib/test-proof.mjs'

const GROUPS = [
  ['passes-on-base', 'DOES NOT CATCH THE BUG -- passes without the fix'],
  ['head-fails', 'RED ON THE HEAD'],
  ['unproven', 'NOT A PROOF -- not a failed assertion on the base'],
  ['proven', 'OK -- fails without the fix, passes with it'],
  ['also-proven', 'ALSO CATCHES IT -- untouched cases that fail without the fix'],
]

const VERDICTS = [
  'every checked test fails without the fix',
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
  const { output } = await command('pnpm', args, join(tree, member), cleanEnv())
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

  console.log(`test-proof: ${report.head.slice(0, 8)} against ${report.mergeBase.slice(0, 8)}`)
  for (const [verdict, title] of GROUPS) {
    const found = report.findings.filter((f) => f.verdict === verdict)
    if (!found.length) continue
    console.log(`\n${title} (${found.length})`)
    for (const f of found) {
      const count = f.count ? `  [${f.count}]` : ''
      console.log(`  ${f.file}${f.line ? `:${f.line}` : ''}  ${f.name}${count}`)
      if (f.detail) console.log(`      ${f.detail.split('\n')[0].slice(0, 200)}`)
    }
  }
  if (report.specs.length) {
    console.log('\nNOT RUN -- Playwright specs, check them by hand')
    for (const spec of report.specs) console.log(`  ${spec}`)
  }
  if (values.name.length) console.log(`\nOnly the cases named by -t ${values.name.join(', ')}`)
  const code = exitCode(report)
  console.log(`\nVerdict: ${VERDICTS[code]}`)
  return code
}

try {
  process.exitCode = await main()
} catch (error) {
  console.error(`test-proof: ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 3
}
