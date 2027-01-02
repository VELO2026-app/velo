#!/usr/bin/env node
// =============================================================================
// VELO CI -- the test of ci-scope.mjs (FE-187)
//
// Runs the classifier, as the scope job does, in throwaway git repositories
// built here, and reads the outputs it writes to $GITHUB_OUTPUT. Covers the
// push input -- the range a push brought, and every case where that range
// cannot be trusted and the push gets the full gate -- and keeps the pull
// request input as it was.
//
// Run by the scope job of ci.yml before it classifies (the classifier is the
// gate's size; since FE-187 a push no longer runs the full gate behind it).
// Locally: node --test .github/scripts/ci-scope.test.mjs
// Node stdlib and git only.
// =============================================================================
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { after, test } from 'node:test'
import assert from 'node:assert/strict'

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'ci-scope.mjs')
const ROOTS = []
after(() => ROOTS.forEach((r) => rmSync(r, { recursive: true, force: true })))

// git's repository-local variables (GIT_DIR, GIT_INDEX_FILE ...) are dropped: under a git hook
// they would aim the fixture's init and commits at the caller's repository. No global or
// system config either: the author comes from the variables below.
const LOCAL_VARS = new Set(
  execFileSync('git', ['rev-parse', '--local-env-vars'], { encoding: 'utf8' }).split('\n').filter(Boolean),
)
const GIT_ENV = {
  ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !LOCAL_VARS.has(k))),
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'ci-scope test',
  GIT_AUTHOR_EMAIL: 'ci-scope@test.invalid',
  GIT_COMMITTER_NAME: 'ci-scope test',
  GIT_COMMITTER_EMAIL: 'ci-scope@test.invalid',
}

// A repository with one base commit; returns helpers bound to it.
function repo() {
  const dir = mkdtempSync(join(tmpdir(), 'ci-scope-'))
  ROOTS.push(dir)
  const git = (...args) => execFileSync('git', args, { cwd: dir, env: GIT_ENV, encoding: 'utf8' }).trim()
  git('init', '-q', '-b', 'main')
  const write = (file, text) => {
    mkdirSync(join(dir, dirname(file)), { recursive: true })
    writeFileSync(join(dir, file), text)
  }
  const commit = (files, message = 'change') => {
    for (const [file, text] of Object.entries(files)) write(file, text)
    git('add', '-A')
    git('commit', '-q', '-m', message)
    return git('rev-parse', 'HEAD')
  }
  commit({ 'backend/app/main.py': 'x = 1\n', 'frontend/src/a.ts': 'export const a = 1\n', 'docs/a.md': 'a\n' }, 'base')
  return { dir, git, commit }
}

// Runs the classifier in the repository; returns its outputs as an object
// (and what it printed, under the key `log`, for the cases that check why).
function run(dir, ...args) {
  const out = join(dir, '.ci-output')
  writeFileSync(out, '')
  const log = execFileSync('node', [SCRIPT, ...args], {
    cwd: dir,
    env: { ...GIT_ENV, GITHUB_OUTPUT: out, GITHUB_STEP_SUMMARY: '' },
    encoding: 'utf8',
  })
  const outputs = Object.fromEntries(
    readFileSync(out, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => line.split('=')),
  )
  return { outputs, log }
}
const classify = (dir, ...args) => run(dir, ...args).outputs

const FULL = { frontend: 'full', drift: 'true', docker: 'true', visual: 'true' }

test('push: the whole range a batch brought is classified, not only its last commit', () => {
  const { dir, git, commit } = repo()
  const before = git('rev-parse', 'HEAD')
  commit({ 'frontend/src/a.ts': 'export const a = 2\n' }, 'frontend first')
  const sha = commit({ 'backend/app/main.py': 'x = 2\n' }, 'backend last')
  const got = classify(dir, '--push', before, sha)
  assert.equal(got.frontend, 'full')
  assert.equal(got.drift, 'true')
})

test('push: backend only -> no frontend jobs, the drift check runs', () => {
  const { dir, git, commit } = repo()
  const before = git('rev-parse', 'HEAD')
  const sha = commit({ 'backend/app/main.py': 'x = 3\n' })
  assert.deepEqual(classify(dir, '--push', before, sha), {
    frontend: 'skip',
    drift: 'true',
    docker: 'false',
    visual: 'false',
  })
})

test('push: docs only -> nothing runs', () => {
  const { dir, git, commit } = repo()
  const before = git('rev-parse', 'HEAD')
  const sha = commit({ 'docs/a.md': 'b\n' })
  assert.deepEqual(classify(dir, '--push', before, sha), {
    frontend: 'skip',
    drift: 'false',
    docker: 'false',
    visual: 'false',
  })
})

test('push: a Figma helper script under docs/ counts as code', () => {
  const { dir, git, commit } = repo()
  const before = git('rev-parse', 'HEAD')
  const sha = commit({ 'docs/figma/velo-figma-designer/scripts/x.figma.js': 'const X = 1\n' })
  assert.equal(classify(dir, '--push', before, sha).frontend, 'full')
})

test('push: the gate itself -> everything', () => {
  const { dir, git, commit } = repo()
  const before = git('rev-parse', 'HEAD')
  const sha = commit({ '.github/workflows/ci.yml': 'name: CI\n' })
  const got = classify(dir, '--push', before, sha)
  assert.equal(got.frontend, 'full')
  assert.equal(got.drift, 'true')
  assert.equal(got.docker, 'true')
})

// The three untrusted ranges all end in the full gate; each says which rule
// sent it there -- the line an operator reads in the step summary.
test('push: before all zeros (a new branch) -> the full gate', () => {
  const { dir, git } = repo()
  const { outputs, log } = run(dir, '--push', '0'.repeat(40), git('rev-parse', 'HEAD'))
  assert.deepEqual(outputs, FULL)
  assert.match(log, /no before \(a new branch\)/)
})

test('push: before not in the history -> the full gate', () => {
  const { dir, commit } = repo()
  const sha = commit({ 'docs/a.md': 'c\n' })
  const { outputs, log } = run(dir, '--push', 'deadbeef'.repeat(5), sha)
  assert.deepEqual(outputs, FULL)
  assert.match(log, /is not in the fetched history/)
})

test('push: a forced push (before not an ancestor of sha) -> the full gate', () => {
  // A docs-only rewrite: classified as a range it would skip everything, so
  // FULL here can only come from the forced-push rule.
  const { dir, git, commit } = repo()
  const base = git('rev-parse', 'HEAD')
  const before = commit({ 'docs/a.md': 'old head\n' }, 'the old head')
  git('reset', '-q', '--hard', base)
  const sha = commit({ 'docs/a.md': 'new head\n' }, 'the rewritten head')
  const { outputs, log } = run(dir, '--push', before, sha)
  assert.deepEqual(outputs, FULL)
  assert.match(log, /a forced push/)
})

// FE-239: the shared clone module behind the fetch script feeds the matrix
// like the script itself -- a change to it forces the whole gate.
test('pull request: the shared brand clone -> the full gate', () => {
  const { dir, commit } = repo()
  commit({ 'frontend/scripts/lib/brand-git.mjs': 'export const a = 1\n' }, 'base of the file')
  commit({ 'frontend/scripts/lib/brand-git.mjs': 'export const a = 2\n' })
  const got = classify(dir, 'HEAD^1', 'HEAD')
  assert.equal(got.frontend, 'full')
  assert.equal(got.drift, 'true')
  assert.equal(got.docker, 'true')
})

// BE-470: what validate-texts asks for is made by the image's build, and njs
// runs the check nowhere but there.
test('the notification contract, the profile and validate-texts -> the image too', () => {
  for (const file of [
    'contracts/comms-texts.yaml',
    'comms-profile/types.yaml',
    'frontend/scripts/export-comms-needs.mjs',
    'frontend/scripts/lib/texts-package.mjs',
  ]) {
    const { dir, git, commit } = repo()
    const before = git('rev-parse', 'HEAD')
    const sha = commit({ [file]: 'a: 1\n' })
    assert.equal(classify(dir, '--push', before, sha).docker, 'true', file)
  }
})

test('pull request: the merge commit against its first parent, as before', () => {
  const { dir, commit } = repo()
  commit({ 'backend/app/main.py': 'x = 4\n' })
  assert.deepEqual(classify(dir, 'HEAD^1', 'HEAD'), {
    frontend: 'skip',
    drift: 'true',
    docker: 'false',
    visual: 'false',
  })
})

// FE-212: a PR that changes the visual comparison itself runs it, without
// a label. One PR per path, each touching that path alone.
for (const file of [
  '.github/workflows/visual.yml',
  'frontend/e2e/visual/compare.ts',
  'frontend/e2e/visual/run.sh',
  'frontend/e2e/visual/har/student.har',
  'frontend/playwright.config.ts',
  'frontend/e2e/support/settle.ts',
]) {
  test(`pull request: the comparison itself (${file}) -> visual`, () => {
    const { dir, commit } = repo()
    commit({ [file]: 'base\n' }, 'base of the file')
    commit({ [file]: 'changed\n' })
    assert.equal(classify(dir, 'HEAD^1', 'HEAD').visual, 'true')
  })
}

// FE-234: the screens themselves. Any template under src/ (a component, a
// view, App.vue) is drawn on both skins; a .ts file there is not a visual path.
for (const file of [
  'frontend/src/App.vue',
  'frontend/src/components/ui/VButton.vue',
  'frontend/src/views/user/UserDashboardView.vue',
]) {
  test(`pull request: a screen template (${file}) -> visual`, () => {
    const { dir, commit } = repo()
    commit({ [file]: '<template><i /></template>\n' }, 'base of the file')
    commit({ [file]: '<template><b /></template>\n' })
    assert.equal(classify(dir, 'HEAD^1', 'HEAD').visual, 'true')
  })
}

// FE-429: a stylesheet under src/ outside styles/ (the desktop master
// workplace lives in views/shells/masterWorkplace.css) is drawn on both skins.
for (const file of [
  'frontend/src/views/shells/masterWorkplace.css',
  'frontend/src/components/ui/button.css',
]) {
  test(`pull request: a stylesheet beside the screens (${file}) -> visual`, () => {
    const { dir, commit } = repo()
    commit({ [file]: '.a { color: red; }\n' }, 'base of the file')
    commit({ [file]: '.a { color: blue; }\n' })
    assert.equal(classify(dir, 'HEAD^1', 'HEAD').visual, 'true')
  })
}

test('pull request: a comment-only edit of such a stylesheet still runs the comparison', () => {
  const { dir, commit } = repo()
  const file = 'frontend/src/views/shells/masterWorkplace.css'
  commit({ [file]: '/* a */\n.a { color: red; }\n' }, 'base of the file')
  commit({ [file]: '/* b */\n.a { color: red; }\n' })
  const got = classify(dir, 'HEAD^1', 'HEAD')
  assert.equal(got.frontend, 'light')
  assert.equal(got.visual, 'true')
})

// FE-429: the start page (skin slots, the static #app-bg layer) is drawn before any template.
test('pull request: the start page frontend/index.html -> visual', () => {
  const { dir, commit } = repo()
  const file = 'frontend/index.html'
  commit({ [file]: '<div id="app-bg"></div>\n' }, 'base of the file')
  commit({ [file]: '<div id="app-bg" class="x"></div>\n' })
  assert.equal(classify(dir, 'HEAD^1', 'HEAD').visual, 'true')
})

test('pull request: another index.html (not the app start page) -> no visual', () => {
  const { dir, commit } = repo()
  commit({ 'frontend/e2e/support/index.html': '<p>a</p>\n' }, 'base')
  commit({ 'frontend/e2e/support/index.html': '<p>b</p>\n' })
  assert.equal(classify(dir, 'HEAD^1', 'HEAD').visual, 'false')
})

test('pull request: a stylesheet outside src/ -> no visual', () => {
  const { dir, commit } = repo()
  commit({ 'frontend/e2e/support/page.css': '.a { color: red; }\n' }, 'base')
  commit({ 'frontend/e2e/support/page.css': '.a { color: blue; }\n' })
  assert.equal(classify(dir, 'HEAD^1', 'HEAD').visual, 'false')
})

// FE-440: the code that decides what a screen is drawn with, with no template touched.
for (const file of [
  'frontend/src/locales/index.ts',
  'frontend/src/platform/texts.ts',
  'frontend/src/router/routes/master.ts',
  'frontend/vite.config.ts',
]) {
  test(`pull request: what the screens are drawn with (${file}) -> visual`, () => {
    const { dir, commit } = repo()
    commit({ [file]: 'export const a = 1\n' }, 'base of the file')
    commit({ [file]: 'export const a = 2\n' })
    assert.equal(classify(dir, 'HEAD^1', 'HEAD').visual, 'true')
  })
}

// ... and its neighbours in the same folders stay out: only the named files.
for (const file of ['frontend/src/locales/testing.ts', 'frontend/src/router/guards.ts']) {
  test(`pull request: a neighbour of the drawing code (${file}) -> no visual`, () => {
    const { dir, commit } = repo()
    commit({ [file]: 'export const a = 1\n' }, 'base of the file')
    commit({ [file]: 'export const a = 2\n' })
    assert.equal(classify(dir, 'HEAD^1', 'HEAD').visual, 'false')
  })
}

test('pull request: a .ts file under components -> no visual', () => {
  const { dir, commit } = repo()
  commit({ 'frontend/src/components/ui/helper.ts': 'export const a = 1\n' }, 'base')
  commit({ 'frontend/src/components/ui/helper.ts': 'export const a = 2\n' })
  assert.equal(classify(dir, 'HEAD^1', 'HEAD').visual, 'false')
})

// The e2e files the comparison imports but left out of VISUAL on purpose
// (see VISUAL in ci-scope.mjs): the smoke e2e, typecheck and the sweep cover
// them, and routes.ts changes with every new route.
for (const file of ['frontend/e2e/support/test.ts', 'frontend/e2e/sweep/routes.ts']) {
  test(`pull request: shared e2e code (${file}) -> no visual`, () => {
    const { dir, commit } = repo()
    commit({ [file]: 'base\n' }, 'base of the file')
    commit({ [file]: 'changed\n' })
    assert.equal(classify(dir, 'HEAD^1', 'HEAD').visual, 'false')
  })
}
