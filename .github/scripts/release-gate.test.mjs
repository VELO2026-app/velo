#!/usr/bin/env node
// =============================================================================
// VELO CI -- the gate of a release answers as release-gate.mjs says (BE-239)
//
// Run by the scope job of ci.yml and by release.yml before the gate itself.
// Locally: node --test .github/scripts/release-gate.test.mjs
// =============================================================================
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  GITHUB_ACTIONS_APP,
  ROOT,
  Refusal,
  checkProblems,
  classify,
  lastTag,
  latestRun,
  mergedPull,
  parseLog,
  planTag,
  productVersion,
  readWorkflow,
  releaseNotes,
  requiredAt,
  runProblem,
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
