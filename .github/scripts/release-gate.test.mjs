#!/usr/bin/env node
// =============================================================================
// VELO CI -- the gate of a release answers as release-gate.mjs says (BE-239)
//
// Run by the scope job of ci.yml and by release.yml before the gate itself.
// Locally: node --test .github/scripts/release-gate.test.mjs
// =============================================================================
import { execFile, execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'
import assert from 'node:assert/strict'

import {
  GITHUB_ACTIONS_APP,
  MACHINE_EMAIL,
  ROOT,
  Refusal,
  checkCommitMsg,
  checkInputs,
  checkProblems,
  isDirectPush,
  classify,
  lastTag,
  latestRun,
  mergedPull,
  parseLog,
  planTag,
  productVersion,
  readWorkflow,
  releaseNotes,
  releaseProblems,
  requiredAt,
  runProblem,
  subjectProblems,
  trunkCommits,
  workflowsAt,
} from './release-gate.mjs'

const SHA = 'a'.repeat(40)
const HEAD = 'b'.repeat(40)
const pkg = (version) =>
  JSON.stringify(version === undefined ? { name: 'velo' } : { name: 'velo', version })

// -- the version: one place ---------------------------------------------------

test('the product version is X.Y.Z, anything else refuses', () => {
  assert.equal(productVersion(pkg('1.0.0')), '1.0.0')
  assert.equal(productVersion(pkg('10.20.300')), '10.20.300')
  for (const bad of [undefined, '', '1.0', 'v1.0.0', '1.0.0-rc.1', '01.0.0', ' 1.0.0', 1]) {
    assert.throws(() => productVersion(pkg(bad)), Refusal, JSON.stringify(bad))
  }
  assert.throws(() => productVersion('{'), Refusal)
})

test('the version lives in the root package.json alone', () => {
  const read = (p) => readFileSync(join(ROOT, p), 'utf8')
  // Y is there and not empty: the root carries a release version.
  assert.match(productVersion(read('package.json')), /^\d+\.\d+\.\d+$/)
  // X is not: no copy to keep in step on every release.
  assert.equal('version' in JSON.parse(read('frontend/package.json')), false)
  const backend = /^version = "([^"]*)"$/m.exec(read('backend/pyproject.toml'))
  assert.equal(
    backend?.[1],
    '0.0.0',
    'backend/pyproject.toml: package metadata, never the product version',
  )
})

// -- the tag ------------------------------------------------------------------

test('the last release is the highest vX.Y.Z by number; other tags are not releases', () => {
  assert.equal(lastTag([]), null)
  assert.equal(lastTag(['v1.0', 'v2.0.0-rc.1', 'release', 'V3.0.0']), null)
  assert.equal(lastTag(['v1.9.0', 'v1.10.0', 'v1.2.0']), 'v1.10.0')
  assert.equal(lastTag(['v2.0.0', 'v10.0.0', 'v9.99.99']), 'v10.0.0')
})

test('the tag is v<version>: new, after the last release', () => {
  assert.deepEqual(planTag('1.0.0', []), { tag: 'v1.0.0', last: null })
  assert.deepEqual(planTag('1.0.0', ['v1.0', 'other']), { tag: 'v1.0.0', last: null })
  assert.deepEqual(planTag('1.10.0', ['v1.9.0', 'v1.0.0']), { tag: 'v1.10.0', last: 'v1.9.0' })
  assert.throws(() => planTag('1.0.0', ['v1.0.0']), /exists/)
  assert.throws(() => planTag('1.9.0', ['v1.10.0']), /not after the last release v1\.10\.0/)
  assert.throws(() => planTag('1.0.0', ['v1.0.1']), /not after/)
})

// -- which required check runs where ------------------------------------------

const workflow = (file, on, jobs = '  job:\n    name: the check\n') =>
  readWorkflow(file, `name: x\n\non:\n${on}\njobs:\n${jobs}`)

test('the required checks of this repository: three on the commit, three on the PR', () => {
  const kinds = classify(requiredAt(ROOT), workflowsAt(ROOT))
  const of = (kind) =>
    [...kinds]
      .filter(([, k]) => k === kind)
      .map(([n]) => n)
      .sort()
  assert.deepEqual(of('push'), [
    'CI — gate',
    'backend -- pytest (full suite, backend image)',
    'pridem check -- the repository as the deploy machine reads it',
  ])
  assert.deepEqual(of('pr'), ['bundle budget guard', 'commit subjects', 'visual — verdict'])
  assert.equal(kinds.size, requiredAt(ROOT).length)
})

test('a push to deploy-machine runs on the commit; anything unsure refuses', () => {
  const kind = (on) => classify(['the check'], [workflow('w.yml', on)]).get('the check')
  assert.equal(kind('  push:\n    branches: [deploy-machine]\n  pull_request:\n'), 'push')
  assert.equal(kind('  push:\n    branches: [test, "deploy-machine"]\n'), 'push')
  assert.equal(kind('  push:\n  pull_request:\n'), 'push')
  assert.equal(kind('  push:\n    branches: [test]\n  pull_request:\n'), 'pr')
  assert.equal(kind('  pull_request:\n    branches: [deploy-machine]\n'), 'pr')
  assert.equal(kind('  push:\n    branches: [deploy-machine-x]\n  pull_request:\n'), 'pr')
  for (const on of [
    '  push:\n    branches: [deploy-machine]\n    paths:\n      - backend/**\n',
    '  push:\n    paths-ignore:\n      - docs/**\n',
    '  push:\n    tags: [v*]\n',
    '  push:\n    branches:\n      - deploy-machine\n',
    '  push: { branches: [deploy-machine] }\n',
    '  workflow_dispatch:\n',
  ]) {
    assert.throws(() => kind(on), Refusal, on)
  }
  assert.throws(
    () =>
      classify(
        ['the check'],
        [readWorkflow('w.yml', 'on: [push]\njobs:\n  job:\n    name: the check\n')],
      ),
    /no `on:`/,
  )
})

test('a required check is exactly one job', () => {
  const on = '  push:\n'
  assert.throws(
    () => classify(['the check'], [workflow('w.yml', on, '  job:\n    name: other\n')]),
    /0 jobs/,
  )
  assert.throws(
    () => classify(['the check'], [workflow('a.yml', on), workflow('b.yml', on)]),
    /2 jobs/,
  )
})

// -- the reader on forms of its own (FE-364) ----------------------------------

const PUSH = '  push:\n    branches: [deploy-machine]\n'
const PR = '  pull_request:\n'
const JOB = '  job:\n    name: the check\n'
const kindOf = (on, jobs = JOB) =>
  classify(['the check'], [workflow('w.yml', on, jobs)]).get('the check')
/** [why it refuses, on, jobs?] -- each is refused with that reason. */
const refuses = (forms) => {
  for (const [why, on, jobs] of forms) {
    assert.throws(
      () => kindOf(on, jobs),
      (e) => e instanceof Refusal && why.test(e.message),
      on + (jobs ?? ''),
    )
  }
}

test('a comment in column 0 does not end a block', () => {
  assert.equal(kindOf(`${PR}# a note\n${PUSH}`), 'push')
  refuses([
    [/`paths`/, `${PUSH}# a note\n    paths:\n      - backend/**\n`],
    [/2 jobs/, PUSH, `${JOB}# a note\n  twin:\n    name: the check\n`],
  ])
})

test('a comment is not part of a name or of a branch list', () => {
  for (const [on, jobs] of [
    [PUSH, '  job: # why\n    name: the check # why\n'],
    [PUSH, `  job:\n    name: 'the check' # why\n`],
    [PUSH, '  job:\n    name: "the check" # why\n'],
    [PUSH, `${JOB}  other:\n    name: another (\${{ matrix.x }})\n`],
    [PUSH, `${JOB}    needs:\n    - a\n`],
    ['  push: # why\n'],
    ['  push:\n    branches: [deploy-machine] # the trunk\n'],
    [`  push:\n    branches: ['release #1', deploy-machine]\n`],
    [`  push:\n    branches: [deploy-machine, 'release/**']\n`],
    [`  schedule:\n  - cron: '0 0 * * *'\n${PUSH}`],
  ]) {
    assert.equal(kindOf(on, jobs), 'push', on + (jobs ?? ''))
  }
  assert.equal(kindOf(`  push:\n    "branches": [test] # deploy-machine\n${PR}`), 'pr')
  refuses([[/2 jobs/, PUSH, `${JOB}  twin:\n    name: the check # twin\n`]])
})

test('a push trigger the reader cannot tell for sure is refused, never `pr`', () => {
  // Each stands next to `pull_request:`: a misread would answer, not refuse.
  refuses([
    [/`paths`/, `${PUSH}    'paths': [backend/**]\n${PR}`],
    [/four-space/, `${PUSH}    paths : [backend/**]\n${PR}`],
    [/four-space/, `  push:\n      paths:\n        - backend/**\n${PR}`],
    [/four-space/, `  push:\n    <<: *filters\n${PR}`],
    [/`!` pattern/, `  push:\n    branches: [deploy-machine, '!deploy-machine']\n${PR}`],
    [/does not match/, `  push:\n    branches: ['deploy-*']\n${PR}`],
    [/no `on:`/, `${PR}  push :\n    branches: [deploy-machine]\n`],
    [/no `on:`/, `${PR}  <<: *events\n`],
  ])
})

test('a job the gate cannot name is refused: it could be a second required check', () => {
  const twin = (body) => [/cannot name/, PUSH, `${JOB}  twin:${body}\n`]
  refuses([
    twin('\n    name: >-\n      the check'),
    twin('\n    name: |-\n      the check'),
    twin('\n    name: "the\\x20check"'),
    twin('\n    name: &n the check'),
    twin('\n    name: the\n      check'),
    twin('\n    name:\n      the check'),
    twin('\n    name : the check'),
    twin(' { name: the check }'),
    twin('\n      name: the check'),
    [/cannot name/, PUSH, `${JOB}  twin :\n    name: the check\n`],
    [/jobs are not read/, PUSH, '    job:\n        name: the check\n'],
    [/2 jobs/, PUSH, `${JOB}  twin:\n    name: the \${{ matrix.x }}\n`],
  ])
  // In any workflow, not only the one that carries the required name.
  const other = workflow('b.yml', PUSH, '  odd:\n    name: >-\n      x\n')
  assert.throws(
    () => classify(['the check'], [workflow('a.yml', PUSH), other]),
    /b\.yml job odd: this gate cannot name it/,
  )
})

test('a job without `name:` or with `${{ }}` counts against a check, never for it', () => {
  const spelled = '  x:\n    name: lint\n'
  const nameless = '  lint:\n    runs-on: x\n'
  const template = '  t:\n    name: ${{ inputs.n }}\n'
  const ask = (...files) =>
    classify(
      ['lint'],
      files.map(([on, jobs], i) => workflow(`w${i}.yml`, on, jobs)),
    ).get('lint')
  // A spelled-out name answers; a nameless job under another key is no twin.
  assert.equal(ask([PUSH, spelled], [PUSH, '  other:\n    runs-on: x\n']), 'push')
  // A job without `name:` reports under its key: a second check of that name.
  assert.throws(() => ask([PUSH, spelled], [PUSH, nameless]), /2 jobs/)
  assert.throws(() => ask([PUSH, nameless], [PR, template]), /2 jobs/)
  // Alone, neither answers.
  for (const jobs of [nameless, template]) {
    assert.throws(() => ask([PR, jobs]), /not spelled out/, jobs)
  }
})

// -- the verdicts -------------------------------------------------------------

const run = (id, conclusion, extra = {}) => ({
  id,
  name: 'the check',
  status: 'completed',
  conclusion,
  app: { id: GITHUB_ACTIONS_APP },
  ...extra,
})

test('the newest run of GitHub Actions under the name decides', () => {
  assert.equal(latestRun([], 'the check'), null)
  assert.equal(
    latestRun([run(1, 'failure'), run(3, 'success'), run(2, 'failure')], 'the check').id,
    3,
  )
  const other = run(9, 'failure', { app: { id: 1 } })
  assert.equal(latestRun([run(1, 'success'), other], 'the check').id, 1)
  assert.equal(latestRun([run(9, 'failure', { name: 'another' })], 'the check'), null)
})

test('green is completed with an accepted conclusion; running is no answer yet', () => {
  assert.equal(runProblem(run(1, 'success'), ['success']), null)
  assert.equal(runProblem(run(1, 'skipped'), ['success', 'skipped']), null)
  assert.equal(runProblem(run(1, 'skipped'), ['success']), 'skipped')
  assert.equal(runProblem(null, ['success']), 'no run')
  for (const status of ['queued', 'in_progress', 'waiting', 'pending']) {
    assert.equal(runProblem(run(1, null, { status }), ['success']), `still ${status}`)
  }
  for (const c of ['failure', 'cancelled', 'timed_out', 'neutral', 'action_required', 'stale']) {
    assert.equal(runProblem(run(1, c), ['success', 'skipped']), c)
  }
})

const pull = (extra = {}) => ({
  number: 7,
  merged_at: '2026-11-29T00:00:00Z',
  base: { ref: 'deploy-machine' },
  merge_commit_sha: SHA,
  head: { sha: HEAD },
  ...extra,
})

test('the PR of a commit: merged into deploy-machine, with this merge commit', () => {
  assert.equal(mergedPull([pull()], SHA).number, 7)
  assert.equal(mergedPull([], SHA), null)
  assert.equal(mergedPull([pull({ merged_at: null })], SHA), null)
  assert.equal(mergedPull([pull({ base: { ref: 'test' } })], SHA), null)
  assert.equal(mergedPull([pull({ merge_commit_sha: HEAD })], SHA), null)
  assert.throws(() => mergedPull([pull(), pull({ number: 8 })], SHA), Refusal)
})

test('the checks of a commit: push ones on it, PR ones on the head of its PR', () => {
  const kinds = new Map([
    ['A', 'push'],
    ['B', 'pr'],
  ])
  const runs = (name, conclusion, id = 1) => [run(id, conclusion, { name })]
  const green = {
    kinds,
    sha: SHA,
    shaRuns: new Map([['A', runs('A', 'success')]]),
    pull: pull(),
    headRuns: new Map([['B', runs('B', 'skipped')]]),
  }
  assert.deepEqual(checkProblems(green), [])
  // A PR-only check counts on the PR head, never on the commit.
  assert.deepEqual(
    checkProblems({
      ...green,
      headRuns: new Map(),
      shaRuns: new Map([
        ['A', runs('A', 'success')],
        ['B', runs('B', 'success')],
      ]),
    }),
    [`"B" on the head of PR #7 (${HEAD}): no run`],
  )
  // A push check counts on the commit, never on the PR head.
  assert.deepEqual(
    checkProblems({
      ...green,
      shaRuns: new Map(),
      headRuns: new Map([
        ['A', runs('A', 'success')],
        ['B', runs('B', 'success')],
      ]),
    }),
    [`"A" on ${SHA}: no run`],
  )
  assert.deepEqual(checkProblems({ ...green, shaRuns: new Map([['A', runs('A', 'skipped')]]) }), [
    `"A" on ${SHA}: skipped`,
  ])
  assert.deepEqual(checkProblems({ ...green, pull: null }), [
    `"B" runs on PRs alone, and no PR into deploy-machine merged ${SHA}`,
  ])
  // A re-run that went green after a red one decides.
  assert.deepEqual(
    checkProblems({
      ...green,
      shaRuns: new Map([['A', [...runs('A', 'failure', 1), ...runs('A', 'success', 2)]]]),
    }),
    [],
  )
})

// -- the notes ----------------------------------------------------------------

test('git log records: subject and every Task trailer', () => {
  const text = `${SHA}\x1fBE-2: two\x1fBE-2\x1eBE-3\x1d\n${HEAD}\x1fMerge pull request #1\x1f\x1d\n`
  assert.deepEqual(parseLog(text), [
    { sha: SHA, subject: 'BE-2: two', tasks: ['BE-2', 'BE-3'] },
    { sha: HEAD, subject: 'Merge pull request #1', tasks: [] },
  ])
  assert.deepEqual(parseLog(''), [])
})

test('the notes: each task once, the subject of its first own commit, by key', () => {
  assert.equal(
    releaseNotes({ sha: SHA, last: null, commits: [] }),
    `First release of velo, at ${SHA}.\n`,
  )
  const commits = [
    { subject: 'BE-10: x -- fix: y', tasks: ['BE-10'] }, // newest
    { subject: 'Merge pull request #3', tasks: [] },
    { subject: 'FE-2: front', tasks: ['FE-2', 'not a key'] },
    { subject: 'BE-10: the delivery', tasks: ['BE-10'] },
    { subject: 'BE-9: both', tasks: ['BE-9', 'BE-10'] }, // oldest
  ]
  assert.equal(
    releaseNotes({ sha: SHA, last: 'v1.0.0', commits }),
    [
      '5 commits since v1.0.0.',
      '',
      '- BE-9: both',
      '- BE-10: the delivery',
      '- FE-2: front',
      '',
      '1 `Task:` trailers not of the form KEY-N are left out.',
      '',
    ].join('\n'),
  )
  assert.equal(
    releaseNotes({ sha: SHA, last: 'v1.0.0', commits: [{ subject: 'Merge', tasks: [] }] }),
    '1 commits since v1.0.0.\n\nNo `Task:` trailer in these commits.\n',
  )
})

// -- BE-285: the commit of a direct push ----------------------------------------

test('a direct push is asked the checks of the push, not the PR-only ones', () => {
  const kinds = new Map([
    ['A', 'push'],
    ['B', 'pr'],
  ])
  const runs = (name, conclusion) => [run(1, conclusion, { name })]
  const base = { kinds, sha: SHA, pull: null, headRuns: new Map(), direct: true }
  assert.deepEqual(checkProblems({ ...base, shaRuns: new Map([['A', runs('A', 'success')]]) }), [])
  // The push check still decides: red -> a refusal with its reason.
  assert.deepEqual(checkProblems({ ...base, shaRuns: new Map([['A', runs('A', 'failure')]]) }), [
    `"A" on ${SHA}: failure`,
  ])
  assert.deepEqual(checkProblems({ ...base, shaRuns: new Map() }), [`"A" on ${SHA}: no run`])
  // A merge commit no PR made is refused as before.
  assert.deepEqual(
    checkProblems({ ...base, direct: false, shaRuns: new Map([['A', runs('A', 'success')]]) }),
    [`"B" runs on PRs alone, and no PR into deploy-machine merged ${SHA}`],
  )
})

test('the subjects: the rule of commit subjects, the machine left alone', () => {
  const judge = (message) => (message.startsWith('BE-') ? null : 'no key')
  const c = (sha, email, message) => ({ sha, email, message })
  assert.deepEqual(subjectProblems([], judge), [])
  assert.deepEqual(subjectProblems([c(SHA, 'zodd@x', 'BE-1: ok')], judge), [])
  assert.deepEqual(subjectProblems([c(SHA, 'zodd@x', 'fix it')], judge), [
    `the subject of ${SHA.slice(0, 12)}: no key`,
  ])
  // The deploy machine's types commit: not judged, as commit subjects leaves
  // a bot's PR alone; anyone else with the same words is.
  assert.deepEqual(
    subjectProblems([c(SHA, `velo-types${MACHINE_EMAIL}`, 'Regenerate x')], judge),
    [],
  )
  assert.deepEqual(subjectProblems([c(SHA, 'velo-types@example.com', 'Regenerate x')], judge), [
    `the subject of ${SHA.slice(0, 12)}: no key`,
  ])
})

test('the judge is scripts/check-commit-msg.sh --ci itself', () => {
  assert.equal(checkCommitMsg('BE-285: release a direct push\n\nTask: BE-285\n'), null)
  assert.notEqual(checkCommitMsg('release a direct push\n'), null)
  assert.notEqual(checkCommitMsg('fixup! BE-285: x\n'), null) // --ci refuses fixups
})

test('the trunk: its first-parent line, no merges, no PR-side commits', () => {
  const dir = mkdtempSync(join(tmpdir(), 'release-gate-'))
  const g = (...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim()
  g('init', '-q', '-b', 'trunk')
  g('config', 'user.email', 'z@x')
  g('config', 'user.name', 'z')
  const commit = (name) => {
    writeFileSync(join(dir, name), name)
    g('add', name)
    g('commit', '-q', '-m', `BE-1: ${name}`)
    return g('rev-parse', 'HEAD')
  }
  const first = commit('a')
  g('tag', 'v1.0.0')
  const direct = commit('b')
  g('checkout', '-q', '-b', 'pr')
  const sideCommit = commit('c')
  g('checkout', '-q', 'trunk')
  g('merge', '-q', '--no-ff', '-m', 'Merge pull request #1', 'pr')
  const head = commit('d')
  const seen = trunkCommits('v1.0.0', head, dir).map((c) => c.sha)
  assert.deepEqual(seen, [head, direct]) // newest first; no merge, no PR side
  assert.ok(!seen.includes(sideCommit))
  // No last tag: the whole first-parent line, loud, never skipped.
  assert.deepEqual(
    trunkCommits(null, head, dir).map((c) => c.sha),
    [head, direct, first],
  ) // One parent: a direct push; the merge has two.
  assert.equal(isDirectPush(head, dir), true)
  assert.equal(isDirectPush(g('rev-parse', 'HEAD~1'), dir), false)
})

test('a release is refused by a check or by a subject, each with its reason', () => {
  const kinds = new Map([['A', 'push']])
  const green = new Map([['A', [run(1, 'success', { name: 'A' })]]])
  const base = { kinds, sha: SHA, shaRuns: green, pull: null, headRuns: new Map(), direct: true }
  const judge = (message) => (message.startsWith('BE-') ? null : 'no key')
  const good = { sha: SHA, email: 'z@x', message: 'BE-1: x' }
  const bad = { sha: SHA, email: 'z@x', message: 'x' }
  assert.deepEqual(releaseProblems({ ...base, commits: [good], judge }), [])
  assert.deepEqual(releaseProblems({ ...base, commits: [bad], judge }), [
    `the subject of ${SHA.slice(0, 12)}: no key`,
  ])
  assert.deepEqual(
    releaseProblems({
      ...base,
      shaRuns: new Map([['A', [run(1, 'failure', { name: 'A' })]]]),
      commits: [good],
      judge,
    }),
    [`"A" on ${SHA}: failure`],
  )
})

// -- BE-399: one gathering for the release and for velo-dev ---------------------

test('checks() and checkInputs ask the commit the same and see the same', async () => {
  // A GitHub API of our own: every required check has one run, green unless
  // `red` names it; the commit's PR is #7. What is asked is written down.
  const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim()
  const asked = []
  let red = null
  const server = createServer((request, response) => {
    asked.push(request.url)
    const url = new URL(request.url, 'http://gate.test')
    let body = { message: 'Not Found' }
    if (url.pathname.endsWith('/check-runs')) {
      const name = url.searchParams.get('check_name')
      const conclusion = name === red ? 'failure' : 'success'
      body = { total_count: 1, check_runs: [run(1, conclusion, { name })] }
    } else if (url.pathname.endsWith('/pulls')) {
      body = [pull({ merge_commit_sha: sha })]
    } else response.statusCode = 404
    response.setHeader('content-type', 'application/json')
    response.end(JSON.stringify(body))
  })
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  const env = {
    GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`,
    GITHUB_REPOSITORY: 'velo/velo',
    GH_TOKEN: 'a-test-value',
  }
  // checks() as release.yml runs it: LAST is the commit, so no subject is judged.
  const checks = () =>
    promisify(execFile)(
      process.execPath,
      [join(ROOT, '.github/scripts/release-gate.mjs'), 'checks'],
      {
        cwd: ROOT,
        env: { ...process.env, ...env, SHA: sha, LAST: sha, NO_PROXY: '127.0.0.1' },
      },
    ).then(
      ({ stdout }) => ({ code: 0, out: stdout }),
      (error) => ({ code: error.code, out: `${error.stdout}${error.stderr}` }),
    )
  // checkInputs as velo-dev-update.mjs calls it: in this process, by the same env.
  const inputs = async () => {
    const before = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]))
    Object.assign(process.env, env)
    try {
      return await checkInputs(sha)
    } finally {
      for (const [k, v] of Object.entries(before)) {
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
      }
    }
  }
  try {
    const green = await checks()
    const askedByChecks = asked.splice(0)
    const input = await inputs()
    // Y: something was asked, and it was every required check.
    assert.ok(askedByChecks.length >= 3, askedByChecks.join('\n'))
    assert.deepEqual(asked.splice(0), askedByChecks)
    assert.equal(green.code, 0, green.out)
    assert.match(green.out, /every required check is green/)
    assert.deepEqual(checkProblems(input), [])
    for (const [name] of input.kinds)
      assert.match(green.out, new RegExp(`: ${literal(name)}$`, 'm'))

    // One red check: both say the same reason.
    red = [...input.kinds].find(([, kind]) => kind === 'push')[0]
    const refused = await checks()
    const why = checkProblems(await inputs())
    assert.deepEqual(why, [`"${red}" on ${sha}: failure`])
    assert.equal(refused.code, 1, refused.out)
    assert.ok(refused.out.includes(why[0]), refused.out)
  } finally {
    server.close()
  }
})

const literal = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
