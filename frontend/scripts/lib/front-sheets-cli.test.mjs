// =============================================================================
// FE-316 -- the front-sheets CLI against a real git repository: gitRepo() must read
// every text catalog of the mapping (ru and uk), or a uk change reaches every
// translating Goodo sheet instead of the sheets that render its namespaces.
// =============================================================================
import { test, beforeAll, afterAll } from 'vitest'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { fixtureEnv, run } from './test-git-fixtures.mjs'

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'front-sheets.mjs')
const GOLD = 'Gold · Приложение'
const GOODO = 'Goodo · Приложение'

const FILES = {
  'frontend/src/views/user/HomeView.vue':
    "<script setup>\nconst title = t('card.title')\n</script>",
  'frontend/src/locales/ru/user.json': '{ "card": { "title": "a" } }',
  'frontend/src/locales/ru/other.json': '{ "other": { "x": "b" } }',
  'frontend/src/locales/uk/user.json': '{ "card": { "title": "c" } }',
  'frontend/src/locales/uk/other.json': '{ "other": { "x": "d" } }',
}
const MANIFEST = {
  sheets: ['1:1', '1:2'].map((id, i) => ({
    key: 'sheet:user-home',
    id,
    page: i ? GOODO : GOLD,
    name: 'Screen / user-home',
    sources: ['frontend/src/views/user/HomeView.vue'],
  })),
}

let dir
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'front-sheets-cli-'))
  execFileSync('git', ['init', '--quiet', dir], { env: fixtureEnv })
  for (const [path, text] of Object.entries(FILES)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), text)
  }
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(MANIFEST))
  run(dir, 'add', '.')
  run(dir, 'commit', '--quiet', '--no-gpg-sign', '-m', 'fixture')
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const sheetsFor = (file) =>
  JSON.parse(
    execFileSync(
      'node',
      [
        CLI,
        '--repo',
        dir,
        '--ref',
        'HEAD',
        '--manifest',
        join(dir, 'manifest.json'),
        '--files',
        file,
        '--json',
      ],
      { encoding: 'utf8', env: fixtureEnv },
    ),
  ).sheets.map((s) => s.page)

test('front-sheets CLI: a ru catalog file reaches the Gold sheet, a uk one the Goodo sheet, by key namespace', () => {
  assert.deepEqual(sheetsFor('frontend/src/locales/ru/user.json'), [GOLD])
  assert.deepEqual(sheetsFor('frontend/src/locales/uk/user.json'), [GOODO])
})

test('front-sheets CLI: a catalog file of a namespace no sheet renders reaches nothing, in ru and in uk', () => {
  assert.deepEqual(sheetsFor('frontend/src/locales/ru/other.json'), [])
  assert.deepEqual(sheetsFor('frontend/src/locales/uk/other.json'), [])
})
