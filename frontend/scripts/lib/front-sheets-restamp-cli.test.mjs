// =============================================================================
// FE-336 -- `front-sheets.mjs --restamp` and the reasons of `--stale` against a real git
// repository (two PR merge commits) and a stub `gh` that answers `pr view` from files.
// =============================================================================
import { test, beforeAll, beforeEach, afterAll } from 'vitest'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { fixtureEnv, run } from './test-git-fixtures.mjs'

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'front-sheets.mjs')
const GOODO = 'Goodo · Приложение'
const HEADER = 'frontend/src/components/layout/VHeader.vue'
const UK = 'frontend/src/locales/uk/master.json'

const FILES = {
  [HEADER]: '<template><header>0</header></template>',
  'frontend/src/views/user/HomeView.vue':
    "<script setup>\nimport VHeader from '@/components/layout/VHeader.vue'\nconst title = t('master.title')\n</script>",
  'frontend/src/locales/uk/master.json': '{"master":{"title":"x"}}',
  'frontend/src/views/user/InboxView.vue':
    "<script setup>\nimport VHeader from '@/components/layout/VHeader.vue'\n</script>",
  'frontend/src/views/user/PracticeView.vue':
    "<script setup>\nimport VHeader from '@/components/layout/VHeader.vue'\n</script>",
  'frontend/e2e/visual/screens.ts':
    "export const SCREENS = [\n  { name: 'user-home', role: S },\n  { name: 'practice-detail', role: S, state: 'booking-window' },\n]\n",
}

let dir
let first
let merge7
let merge8
let squash
let side
let optsHead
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
const ghMode = (mode) => writeFileSync(join(dir, 'gh-stub', 'mode'), mode)
const inventoryOf = (name, ...sheets) => {
  const file = join(dir, `${name}.json`)
  writeFileSync(file, JSON.stringify({ sheets }))
  return file
}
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
  /** A branch off the captured commit with one PR merge (`Merge pull request #n`) that edits files. */
  const mergeOnto = (branch, n, edits, base = first) => {
    run(repo, 'checkout', '--quiet', '-b', branch, base)
    run(repo, 'checkout', '--quiet', '-b', `${branch}-pr`, base)
    for (const [path, text] of Object.entries(edits)) writeFileSync(join(repo, path), text)
    run(repo, 'commit', '--quiet', '--no-gpg-sign', '-am', `change ${n}`)
    run(repo, 'checkout', '--quiet', branch)
    run(
      repo,
      'merge',
      '--quiet',
      '--no-ff',
      '--no-gpg-sign',
      '-m',
      `Merge pull request #${n} from o/x`,
      `${branch}-pr`,
    )
    return run(repo, 'rev-parse', 'HEAD')
  }
  /** A commit on its own parent, as a squash merge leaves it. */
  const commitOnto = (branch, from, subject, edits) => {
    run(repo, 'checkout', '--quiet', '-b', branch, from)
    for (const [path, text] of Object.entries(edits)) writeFileSync(join(repo, path), text)
    run(repo, 'commit', '--quiet', '--no-gpg-sign', '-am', subject)
    return run(repo, 'rev-parse', 'HEAD')
  }
  const header = (text) => ({ [HEADER]: `<template><header>${text}</header></template>` })
  mergeOnto('uk', 11, { [UK]: '{"master":{"title":"y"}}' })
  optsHead = mergeOnto('opts', 12, header("<i>{{ isOptionEnabled('payments') }}</i>"))
  mergeOnto('optsoff', 13, header('off'), optsHead)
  // the llm option read through a constant of utils/constants.ts, no call of isOptionEnabled (FE-338)
  mergeOnto('wrap', 14, header('<i v-if="COMPOSER_VOICE_INPUT">mic</i>'))
  mergeOnto('wraparea', 15, header('<i v-if="TEXTAREA_VOICE_INPUT">mic</i>'))
  squash = commitOnto('squash', first, 'Header text (#9)', header('9'))
  commitOnto('direct', squash, 'tweak header', header('direct'))
  side = commitOnto('side', first, 'unrelated', { [UK]: '{"master":{"title":"side"}}' })
  run(repo, 'checkout', '--quiet', 'main')
  mkdirSync(join(dir, 'gh-stub'))
  mkdirSync(join(dir, 'bin'))
  // `gh pr view N`: the stubbed answer, or what gh says for a PR that is not there; a `mode` file
  // makes it fail as gh does when it is signed out or cannot reach GitHub
  writeFileSync(
    join(dir, 'bin', 'gh'),
    [
      '#!/bin/sh',
      '[ "$1" = pr ] && [ "$2" = view ] || exit 2',
      'case "$(cat "$GH_STUB_DIR/mode" 2>/dev/null)" in',
      '  auth) echo "To get started with GitHub CLI, please run:  gh auth login" >&2; exit 4;;',
      '  net) echo "error connecting to api.github.com" >&2; exit 1;;',
      'esac',
      'f="$GH_STUB_DIR/pr-$3.json"',
      '[ -f "$f" ] && cat "$f" && exit 0',
      'echo "GraphQL: Could not resolve to a PullRequest with the number of $3. (repository.pullRequest)" >&2',
      'exit 1',
      '',
    ].join('\n'),
  )
  chmodSync(join(dir, 'bin', 'gh'), 0o755)
  // a PATH with git and node and no gh, for the machine that has not installed it
  mkdirSync(join(dir, 'bin-nogh'))
  symlinkSync(
    execFileSync('which', ['git'], { encoding: 'utf8' }).trim(),
    join(dir, 'bin-nogh', 'git'),
  )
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
beforeEach(() => ghMode(''))

const node = (...args) =>
  execFileSync('node', [CLI, '--repo', join(dir, 'repo'), ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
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

// --- what a stale sheet shows beyond the shot en screens, and the history it is read from ------
const homeInventory = () => inventoryOf('home', sheet('sheet:user-home', '1:1', 'HomeView.vue'))
const restampAt = (ref, inv, ...args) =>
  JSON.parse(node('--restamp', '--inventory', inv, '--ref', ref, '--json', ...args))
const staleAt = (ref, inv) => JSON.parse(node('--stale', inv, '--ref', ref, '--json')).stale

test('--restamp: a squash subject (#N) names the PR, a direct commit next to it has none', () => {
  stub(9)
  const squashed = restampAt('squash', homeInventory())
  assert.equal(squashed.stamp[0].commit, squash)
  assert.deepEqual(squashed.stamp[0].prs, [9])
  const withDirect = restampAt('direct', homeInventory())
  assert.equal(withDirect.stamp.length, 0)
  assert.match(withDirect.resnap[0].notes.join('\n'), /no PR \(a direct commit has no verdict\)/)
})

test('--restamp and --stale: a captured commit that is not an ancestor of the ref is a resnap, not a walk of the whole branch', () => {
  stub(7)
  stub(8)
  const inv = inventoryOf('side', {
    ...sheet('sheet:user-home', '1:1', 'HomeView.vue'),
    commit: side,
  })
  const r = restampAt('main', inv)
  assert.equal(r.stamp.length, 0)
  assert.match(r.resnap[0].notes[0], /is not an ancestor of/)
  const stale = staleAt('main', inv)
  assert.equal(stale[0].why.kind, 'unproven')
  assert.match(stale[0].why.notes[0], /is not an ancestor of main/)
})

test('--restamp and --stale: a uk catalog change reaches the Goodo sheet, Visual shoots en: a resnap', () => {
  stub(11)
  const r = restampAt('uk', homeInventory())
  assert.equal(r.stamp.length, 0)
  assert.equal(r.resnap[0].kind, 'unproven')
  assert.match(r.resnap[0].notes.join('\n'), /locales\/uk\/master\.json changes uk texts/)
  assert.equal(staleAt('uk', homeInventory())[0].why.kind, 'unproven')
})

test('--restamp and --stale: a file that reads instance options is a resnap, Visual shoots every option on', () => {
  stub(12)
  const r = restampAt('opts', homeInventory())
  assert.equal(r.stamp.length, 0)
  assert.equal(r.resnap[0].kind, 'unproven')
  assert.match(r.resnap[0].notes.join('\n'), /VHeader\.vue reads instance options/)
  assert.equal(staleAt('opts', homeInventory())[0].why.kind, 'unproven')
})

test('--restamp: a change that stops reading instance options counts too, the option-off branch is gone', () => {
  stub(13)
  const inv = inventoryOf('optsoff', {
    ...sheet('sheet:user-home', '1:1', 'HomeView.vue'),
    commit: optsHead,
  })
  const r = restampAt('optsoff', inv)
  assert.equal(r.stamp.length, 0)
  assert.match(r.resnap[0].notes.join('\n'), /VHeader\.vue reads instance options/)
})

test('--restamp and --stale: a file that reads the llm option through COMPOSER_VOICE_INPUT is a resnap', () => {
  stub(14)
  const r = restampAt('wrap', homeInventory())
  assert.equal(r.stamp.length, 0)
  assert.equal(r.resnap[0].kind, 'unproven')
  assert.match(r.resnap[0].notes.join('\n'), /VHeader\.vue reads instance options/)
  assert.equal(staleAt('wrap', homeInventory())[0].why.kind, 'unproven')
})

test('--restamp and --stale: a file that reads the llm option through TEXTAREA_VOICE_INPUT is a resnap', () => {
  stub(15)
  const r = restampAt('wraparea', homeInventory())
  assert.equal(r.stamp.length, 0)
  assert.match(r.resnap[0].notes.join('\n'), /VHeader\.vue reads instance options/)
  assert.equal(staleAt('wraparea', homeInventory())[0].why.kind, 'unproven')
})

test('--restamp: a state sheet is stamped when a row of screens.ts shoots its state, and stays for a resnap when no row does', () => {
  stub(7)
  stub(8)
  const inv = inventoryOf(
    'states',
    sheet('sheet:practice-detail:Запис (вікно)', '1:3', 'PracticeView.vue'),
    sheet('sheet:practice-detail:Інший стан', '1:4', 'PracticeView.vue'),
  )
  const r = restamp('--inventory', inv)
  assert.deepEqual(
    r.stamp.map((s) => s.id),
    ['1:3'],
  )
  assert.match(r.stamp[0].evidence, /screen practice-detail\)$/)
  assert.deepEqual(
    r.resnap.map((s) => s.id),
    ['1:4'],
  )
  assert.match(r.resnap[0].notes.join('\n'), /default state of practice-detail, not "Інший стан"/)
})

// --- gh that cannot answer is a failure, not "no verdict" --------------------------------------
const failure = (fn) => {
  try {
    fn()
  } catch (e) {
    return String(/** @type {{ stderr?: unknown }} */ (e).stderr)
  }
  return assert.fail('the command should have stopped')
}
const nodeNoGh = (...args) =>
  execFileSync(process.execPath, [CLI, '--repo', join(dir, 'repo'), ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...fixtureEnv, PATH: join(dir, 'bin-nogh') },
  })

test('--restamp: a gh that is not signed in stops the run and says how to sign in', () => {
  stub(7)
  stub(8)
  ghMode('auth')
  assert.match(
    failure(() => restamp()),
    /gh is not signed in: run `gh auth login`/,
  )
})

test('--restamp: a gh that cannot reach GitHub stops the run with its own message', () => {
  stub(7)
  stub(8)
  ghMode('net')
  assert.match(
    failure(() => restamp()),
    /gh pr view \d+ failed: error connecting to api\.github\.com/,
  )
})

test('--restamp: a machine without gh stops the run; --stale --no-why still works on git alone', () => {
  assert.match(
    failure(() => nodeNoGh('--restamp', '--inventory', inventoryFile, '--ref', 'main', '--json')),
    /gh is not installed/,
  )
  const offline = JSON.parse(
    nodeNoGh('--stale', inventoryFile, '--ref', 'main', '--json', '--no-why'),
  )
  assert.equal(offline.stale.length, 2)
})
