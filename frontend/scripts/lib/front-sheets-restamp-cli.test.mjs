// =============================================================================
// FE-336 -- `front-sheets.mjs --restamp` and the reasons of `--stale` against a real git
// repository (two PR merge commits) and a stub `gh` that answers `pr view` from files.
// =============================================================================
import { test, beforeAll, afterAll } from 'vitest'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { fixtureEnv, run } from './test-git-fixtures.mjs'

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'front-sheets.mjs')
const GOODO = 'Goodo · Приложение'
const HEADER = 'frontend/src/components/layout/VHeader.vue'

const FILES = {
  [HEADER]: '<template><header>0</header></template>',
  'frontend/src/views/user/HomeView.vue':
    "<script setup>\nimport VHeader from '@/components/layout/VHeader.vue'\n</script>",
  'frontend/src/views/user/InboxView.vue':
    "<script setup>\nimport VHeader from '@/components/layout/VHeader.vue'\n</script>",
  'frontend/e2e/visual/screens.ts':
    "export const SCREENS = [\n  { name: 'user-home', role: S },\n]\n",
}

let dir
let first
let merge7
let merge8
let inventoryFile

const sheet = (key, id, view) => ({
  key,
  id,
  page: GOODO,
  name: key,
  sources: [`frontend/src/views/user/${view}`],
  commit: first,
  captured: '2026-12-01T10:00:00.000Z',
  seal: 'v2:5:abcd',
  intact: true,
})

/** The Visual checks of a green PR; `over` replaces fields of the `gh pr view` answer. */
function ghAnswer(number, over = {}) {
  const at = '2026-12-04T09:00:00Z'
  const ok = (name) => ({
    __typename: 'CheckRun',
    name,
    status: 'COMPLETED',
    conclusion: 'SUCCESS',
    completedAt: at,
  })
  return {
    number,
    title: `PR ${number}`,
    state: 'MERGED',
    labels: [],
    statusCheckRollup: [
      ok('visual — base vs head (velo-brand)'),
      ok('visual — base vs head (goodo-brand)'),
      ok('visual — verdict'),
    ],
    ...over,
  }
}
const stub = (number, over) =>
  writeFileSync(join(dir, 'gh-stub', `pr-${number}.json`), JSON.stringify(ghAnswer(number, over)))
const noStub = (number) => rmSync(join(dir, 'gh-stub', `pr-${number}.json`), { force: true })

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'front-sheets-restamp-'))
  const repo = join(dir, 'repo')
  execFileSync('git', ['init', '--quiet', repo], { env: fixtureEnv })
  for (const [path, text] of Object.entries(FILES)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true })
    writeFileSync(join(repo, path), text)
  }
  run(repo, 'add', '.')
  run(repo, 'commit', '--quiet', '--no-gpg-sign', '-m', 'sheets captured here')
  run(repo, 'branch', '-M', 'main')
  first = run(repo, 'rev-parse', 'HEAD')
  for (const n of [7, 8]) {
    run(repo, 'checkout', '--quiet', '-b', `pr${n}`, 'main')
    writeFileSync(join(repo, HEADER), `<template><header>${n}</header></template>`)
    run(repo, 'commit', '--quiet', '--no-gpg-sign', '-am', `change ${n}`)
    run(repo, 'checkout', '--quiet', 'main')
    run(
      repo,
      'merge',
      '--quiet',
      '--no-ff',
      '--no-gpg-sign',
      '-m',
      `Merge pull request #${n} from o/pr${n}`,
      `pr${n}`,
    )
    if (n === 7) merge7 = run(repo, 'rev-parse', 'HEAD')
  }
  merge8 = run(repo, 'rev-parse', 'HEAD')
  mkdirSync(join(dir, 'gh-stub'))
  mkdirSync(join(dir, 'bin'))
  writeFileSync(
    join(dir, 'bin', 'gh'),
    '#!/bin/sh\n[ "$1" = pr ] && [ "$2" = view ] || exit 2\nf="$GH_STUB_DIR/pr-$3.json"\n[ -f "$f" ] && cat "$f" || exit 1\n',
  )
  chmodSync(join(dir, 'bin', 'gh'), 0o755)
  inventoryFile = join(dir, 'inventory.json')
  writeFileSync(
    inventoryFile,
    JSON.stringify({
      sheets: [
        sheet('sheet:user-home', '1:1', 'HomeView.vue'),
        sheet('sheet:user-inbox', '1:2', 'InboxView.vue'),
      ],
    }),
  )
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const node = (...args) =>
  execFileSync('node', [CLI, '--repo', join(dir, 'repo'), ...args], {
    encoding: 'utf8',
    env: {
      ...fixtureEnv,
      PATH: `${join(dir, 'bin')}:${process.env.PATH}`,
      GH_STUB_DIR: join(dir, 'gh-stub'),
    },
  })
const restamp = (...args) =>
  JSON.parse(node('--restamp', '--inventory', inventoryFile, '--ref', 'main', '--json', ...args))

test('--restamp: the shot screen under two clean PRs is stamped at the ref, the unshot one stays for a resnap', () => {
  stub(7)
  stub(8)
  const out = join(dir, 'stamp.js')
  const r = restamp('--emit-js', out, '--thread', 'thr_test', '--task', 'FE-336')
  assert.deepEqual(
    r.stamp.map((s) => s.id),
    ['1:1'],
  )
  assert.equal(r.stamp[0].commit, merge8)
  assert.deepEqual(r.stamp[0].prs, [7, 8])
  assert.match(
    r.stamp[0].evidence,
    /^no pixel change, visual verdict clean: PR #7, PR #8 \(goodo-brand comparison, screen user-home\)$/,
  )
  assert.deepEqual(
    r.resnap.map((s) => [s.id, s.kind]),
    [['1:2', 'unproven']],
  )
  assert.match(r.resnap[0].notes.join('\n'), /does not shoot user-inbox/)
  const js = readFileSync(out, 'utf8')
  assert.match(js, /"task": "FE-336"/)
  assert.match(js, /"thread": "thr_test"/)
  assert.ok(js.includes(merge8))
})

test('--restamp: one PR with visual-change sends the sheet to a resnap (pixels)', () => {
  stub(7)
  stub(8, { labels: [{ name: 'visual-change' }] })
  const r = restamp()
  assert.equal(r.stamp.length, 0)
  assert.equal(r.resnap.find((s) => s.id === '1:1').kind, 'pixels')
})

test('--restamp: a PR gh cannot read has no verdict: the sheet stays for a resnap', () => {
  stub(7)
  noStub(8)
  const r = restamp()
  assert.equal(r.stamp.length, 0)
  assert.match(r.resnap.find((s) => s.id === '1:1').notes.join('\n'), /#8: verdict not found/)
})

test('--restamp --pr: only the sheets of that PR, stamped at its merge commit', () => {
  stub(7, { mergeCommit: { oid: merge7 } })
  stub(8)
  const r = JSON.parse(node('--restamp', '--pr', '7', '--inventory', inventoryFile, '--json'))
  assert.equal(r.stamp[0].commit, merge7)
  assert.deepEqual(r.stamp[0].prs, [7])
})

test('--stale: every stale sheet gets a reason; --no-why leaves it out', () => {
  stub(7)
  stub(8, { labels: [{ name: 'visual-change' }] })
  const withWhy = JSON.parse(node('--stale', inventoryFile, '--ref', 'main', '--json'))
  assert.deepEqual(
    withWhy.stale.map((s) => [s.id, s.why.kind]),
    [
      ['1:1', 'pixels'],
      ['1:2', 'pixels'],
    ],
  )
  const without = JSON.parse(node('--stale', inventoryFile, '--ref', 'main', '--json', '--no-why'))
  assert.equal(without.stale.length, 2)
  assert.equal(without.stale[0].why, undefined)
  assert.match(
    node('--stale', inventoryFile, '--ref', 'main'),
    /pixels changed on purpose \(#7, #8\)/,
  )
})
