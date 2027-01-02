// FE-133 -- texts package check (Vitest, the `scripts` project; part of `pnpm test`).
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import primer from './texts-package.mjs'
import { readBaseTexts } from '../export-base-texts.mjs'
import { readCommsNeeds } from '../export-comms-needs.mjs'
import { validateTexts } from '../validate-texts.mjs'
import { fullSheet } from './comms-sheet.fixture.mjs'

const MANIFEST = 'schema: 1\ncontract: "1.0"\n'
const BASE = {
  ru: {
    common: { save: 'Сохранить', group: { a: 'b' } },
    dates: { shortMonths: ['янв', 'фев'] },
    brand: 'x',
  },
  en: { common: { save: 'Save' } },
}

/**
 * A package and its base on disk; `files` are the package's. All but what its
 * comms/ says (BE-470: texts-package-comms.test.mjs), so a package here needs
 * no notification texts.
 *
 * @param {Record<string, string>} files
 * @param {Record<string, object>} [base]
 */
function check(files, base = BASE) {
  const root = mkdtempSync(join(tmpdir(), 'texts-'))
  try {
    for (const [rel, body] of Object.entries(files)) {
      mkdirSync(dirname(join(root, 'pkg', rel)), { recursive: true })
      writeFileSync(join(root, 'pkg', rel), body)
    }
    mkdirSync(join(root, 'pkg'), { recursive: true })
    mkdirSync(join(root, 'base'))
    for (const [lang, messages] of Object.entries(base))
      writeFileSync(join(root, 'base', `${lang}.json`), JSON.stringify(messages))
    const { problems, warnings } = primer.checkPackage(join(root, 'pkg'), join(root, 'base'))
    return { problems, warnings }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

const NO_LEGAL = 'legal/: missing: the instance has no legal documents to show'
const OK = { 'primer-package.yaml': MANIFEST, 'ui/ru.json': '{"common":{"save":"Принять"}}' }
const ui = (body) => ({ ...OK, 'ui/ru.json': body })
const problemsOf = (files) => check(files).problems.join('\n')

test('a valid package passes', () => {
  const r = check(OK)
  assert.deepEqual(r.problems, [])
  // BE-225: the one thing this package lacks is legal/, and that refuses nothing.
  assert.deepEqual(r.warnings, [NO_LEGAL])
})

test('manifest: missing, bad schema, range instead of point, wrong major, unreadable', () => {
  assert.match(check({ 'ui/ru.json': '{}' }).problems.join('\n'), /primer-package\.yaml: missing/)
  const m = (body) => problemsOf({ ...OK, 'primer-package.yaml': body })
  assert.match(m('schema: 2\ncontract: "1.0"\n'), /schema must be 1/)
  assert.match(m('schema: 1\ncontract: ">=1,<2"\n'), /quoted point/)
  assert.match(m('schema: 1\ncontract: "2.0"\n'), /reads contract 1\.x/)
  assert.match(m('not a mapping'), /cannot read the line/)
})

test('parseManifest reads comments, BOM and CRLF', () => {
  const r = primer.parseManifest('﻿# c\r\nschema: 1 # x\r\ncontract: "1.2"\r\n')
  assert.deepEqual(r.fields, { schema: '1', contract: '"1.2"' })
})

test('a language outside the base texts is refused', () => {
  assert.match(
    problemsOf({ ...OK, 'ui/de.json': '{}' }),
    /language de is not one of the product's: en, ru/,
  )
})

test('a missing base is the product problem, reported', () => {
  assert.match(check(OK, {}).problems.join('\n'), /the product's base texts are not here/)
})

test('ui json: invalid JSON, non-object, non-string leaf, forbidden and dotted keys', () => {
  assert.match(problemsOf(ui('{')), /not valid JSON/)
  assert.match(problemsOf(ui('[]')), /JSON object/)
  assert.match(
    problemsOf(ui('{"common":{"save":1}}')),
    /common\.save: a text is a string, not number/,
  )
  assert.match(problemsOf(ui('{"common":{"__proto__":{"a":"x"}}}')), /not __proto__/)
  assert.match(problemsOf(ui('{"common":{"":"x"}}')), /non-empty/)
  assert.match(problemsOf(ui('{"common":{"a.b":"x"}}')), /no dot/)
})

test('the shape of an override is the shape of the base', () => {
  assert.match(problemsOf(ui('{"common":"flat"}')), /common: a message where the base has a group/)
  assert.match(
    problemsOf(ui('{"common":{"save":{"x":"y"}}}')),
    /common\.save: a group where the base has a message/,
  )
  assert.match(
    problemsOf(ui('{"dates":{"shortMonths":["a"]}}')),
    /a list of 1 where the base has 2/,
  )
  assert.match(
    problemsOf(ui('{"dates":{"shortMonths":"x"}}')),
    /a message where the base has a array/,
  )
})

test('an array of strings is allowed where the base has one', () => {
  assert.deepEqual(check(ui('{"dates":{"shortMonths":["a","b"]}}')).problems, [])
  assert.match(
    problemsOf(ui('{"dates":{"shortMonths":["a",2]}}')),
    /shortMonths\.1: a text is a string/,
  )
})

test('the brand is a skin property: the root key brand is refused', () => {
  assert.match(problemsOf(ui('{"brand":"Goodo"}')), /brand: the brand is a skin property/)
  // a nested key called brand is wording like any other
  assert.deepEqual(check(ui('{"common":{"brand":"x"}}')).problems, [])
})

test('texts are plain: markup, control characters and a long string are refused', () => {
  assert.match(problemsOf(ui('{"common":{"save":"<b>x</b>"}}')), /has markup/)
  assert.match(problemsOf(ui('{"common":{"save":"a\\u0001b"}}')), /control character/)
  assert.match(problemsOf(ui(`{"common":{"save":"${'x'.repeat(2001)}"}}`)), /longer than 2000/)
  assert.deepEqual(check(ui('{"common":{"save":"a < b, {n} | c\\nd"}}')).problems, [])
})

test('nesting depth is capped', () => {
  let doc = '"x"'
  for (let i = 0; i < 12; i++) doc = `{"k":${doc}}`
  assert.match(problemsOf(ui(doc)), /nested deeper/)
})

test('foreign files and traversal are refused; comms files are kept, never read', () => {
  const r = problemsOf({
    ...OK,
    'index.js': '1',
    'ui/ru.json.bak': '{}',
    'comms/templates/ru.yaml': '\0',
  })
  assert.match(r, /index\.js: not a file of the texts format/)
  assert.match(r, /ui\/ru\.json\.bak: not a file/)
  assert.doesNotMatch(r, /comms\/templates/)
})

test('a symlink and an executable file are refused', () => {
  const root = mkdtempSync(join(tmpdir(), 'texts-'))
  try {
    mkdirSync(join(root, 'pkg/ui'), { recursive: true })
    mkdirSync(join(root, 'pkg/comms'))
    mkdirSync(join(root, 'base'))
    writeFileSync(join(root, 'base/ru.json'), '{}')
    writeFileSync(join(root, 'pkg/primer-package.yaml'), MANIFEST)
    symlinkSync('/etc/hosts', join(root, 'pkg/ui/ru.json'))
    writeFileSync(join(root, 'pkg/comms/x.sh'), '#!/bin/sh')
    chmodSync(join(root, 'pkg/comms/x.sh'), 0o755)
    const text = primer.checkPackage(join(root, 'pkg'), join(root, 'base')).problems.join('\n')
    assert.match(text, /ui\/ru\.json: a symlink/)
    assert.match(text, /comms\/x\.sh: executable/)
    assert.match(
      primer.checkPackage(join(root, 'nope'), join(root, 'base')).problems.join('\n'),
      /nope: not a directory/,
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('dead keys warn, never fail', () => {
  const r = check(ui('{"common":{"save":"Ок","gone":"x"},"extra":{"a":"b"}}'))
  assert.deepEqual(r.problems, [])
  // The two keys, and the absent legal/ (BE-225).
  assert.equal(r.warnings.length, 3)
  assert.match(r.warnings.join('\n'), /common\.gone: not in the base texts/)
})

test('a package without ui/ (comms only) passes', () => {
  const r = check({ 'primer-package.yaml': MANIFEST, 'comms/templates/ru.yaml': 'x: y' })
  assert.deepEqual(r.problems, [])
})

test('the real base texts: an override of every kind of message passes', () => {
  const real = readBaseTexts(join(import.meta.dirname, '../../src/locales'))
  assert.deepEqual(Object.keys(real).sort(), ['en', 'ru', 'uk'])
  const root = mkdtempSync(join(tmpdir(), 'texts-'))
  try {
    mkdirSync(join(root, 'pkg/ui'), { recursive: true })
    writeFileSync(join(root, 'pkg/primer-package.yaml'), MANIFEST)
    const months = real.ru.dates.shortMonths.map((m) => `${m}.`)
    writeFileSync(join(root, 'pkg/ui/ru.json'), JSON.stringify({ dates: { shortMonths: months } }))
    // Since BE-470 velo asks for the notification texts too: none of them was
    // needed when this package was written.
    mkdirSync(join(root, 'pkg/comms'))
    for (const lang of Object.keys(real))
      writeFileSync(join(root, `pkg/comms/${lang}.yaml`), fullSheet(readCommsNeeds('r', 'c')))
    const r = validateTexts(join(root, 'pkg'))
    assert.deepEqual(r.problems, [])
    assert.deepEqual(r.warnings, [NO_LEGAL])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// -- BE-310: payments/, the Brand of velpay's page; contract 1.1 ---------------

const PAYMENTS = {
  'payments/skin.json': '\0 not read',
  'payments/logo.svg': '<svg/>',
  'payments/texts/uk-UA.json': '{',
}

test('payments files are kept, never read -- beside ui/ and comms/', () => {
  const r = check({ ...OK, 'comms/templates/ru.yaml': 'x: y', ...PAYMENTS })
  assert.deepEqual(r.problems, [])
  assert.deepEqual(r.warnings, [NO_LEGAL])
})

test('a package without payments/ passes too: velo does not ask for it', () => {
  assert.deepEqual(check({ ...OK, 'comms/templates/ru.yaml': 'x: y' }).problems, [])
})

test('the pair: a file beside ui/, comms/ and payments/ is still refused', () => {
  const r = problemsOf({
    ...OK,
    ...PAYMENTS,
    'payment/skin.json': '{}',
    'pay/x': '1',
    'payments.json': '{}',
    'x/payments/skin.json': '{}',
  })
  for (const file of ['payment/skin.json', 'pay/x', 'payments.json', 'x/payments/skin.json'])
    assert.match(r, new RegExp(`${file.replace(/[./]/g, '\\$&')}: not a file of the texts format`))
  assert.doesNotMatch(r, /^payments\//m)
})

// In memory, not on disk: macOS and Windows fold `Payments/` into `payments/`,
// so a package of both names cannot be written there.
test('the case is part of the name: Payments/ beside payments/ is refused', () => {
  const problems = []
  primer.checkFileNames(
    [
      'primer-package.yaml',
      'ui/ru.json',
      'comms/templates/ru.yaml',
      'payments/skin.json',
      'Payments/skin.json',
      'PAYMENTS/texts/en.json',
      'UI/en.json',
      'Comms/x.yaml',
    ],
    problems,
  )
  assert.deepEqual(
    problems.map((p) => p.split(':')[0]),
    ['Payments/skin.json', 'PAYMENTS/texts/en.json', 'UI/en.json', 'Comms/x.yaml'],
  )
})

test('a symlink or an executable file under payments/ is refused, as under comms/', () => {
  const root = mkdtempSync(join(tmpdir(), 'texts-'))
  try {
    mkdirSync(join(root, 'pkg/payments/texts'), { recursive: true })
    mkdirSync(join(root, 'base'))
    writeFileSync(join(root, 'base/ru.json'), '{}')
    writeFileSync(join(root, 'pkg/primer-package.yaml'), MANIFEST)
    symlinkSync('/etc/hosts', join(root, 'pkg/payments/texts/en.json'))
    writeFileSync(join(root, 'pkg/payments/x.sh'), '#!/bin/sh')
    chmodSync(join(root, 'pkg/payments/x.sh'), 0o755)
    const text = primer.checkPackage(join(root, 'pkg'), join(root, 'base')).problems.join('\n')
    assert.match(text, /payments\/texts\/en\.json: a symlink/)
    assert.match(text, /payments\/x\.sh: executable/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the contract: 1.x up to this product minor -- 1.0 to 1.2 pass, 1.3 and 2.0 do not', () => {
  assert.equal(primer.TEXTS_CONTRACT, '1.2')
  const m = (point) =>
    problemsOf({ ...OK, 'primer-package.yaml': `schema: 1\ncontract: "${point}"\n` })
  assert.equal(m('1.0'), '')
  assert.equal(m('1.1'), '')
  assert.equal(m('1.2'), '')
  // a 1.0 package may carry payments/: the file list is the gate, not the minor
  assert.deepEqual(check({ ...OK, ...PAYMENTS }).problems, [])
  assert.match(m('1.3'), /contract "1\.3": this product reads contract 1\.x up to 1\.2/)
  assert.match(m('1.10'), /contract "1\.10"/)
  assert.match(m('2.0'), /reads contract 1\.x up to 1\.2/)
})

// -- legal/, contract 1.2 (BE-225) --------------------------------------------

const TERMS = {
  id: 'terms',
  set: 'user',
  version: '0.1',
  effective_from: '2026-12-22',
  title: { ru: 'Условия', en: 'Terms' },
}

/**
 * A package with one document in two languages; `entry` replaces its fields,
 * `files` its files (undefined removes one).
 *
 * @param {Record<string, unknown>} [entry]
 * @param {Record<string, string | undefined>} [files]
 */
function legal(entry = {}, files = {}) {
  const all = {
    ...OK,
    'primer-package.yaml': 'schema: 1\ncontract: "1.2"\n',
    'comms/ru.yaml': 'a: b\n',
    'comms/en.yaml': 'a: b\n',
    'legal/index.json': JSON.stringify({ documents: [{ ...TERMS, ...entry }] }),
    'legal/terms/0.1/ru.md': '# Условия\n\n1. **Первое.**\r\n\n- a < b\n',
    'legal/terms/0.1/en.md': '# Terms\n\nText.\n',
    ...files,
  }
  return check(
    /** @type {Record<string, string>} */ (
      Object.fromEntries(Object.entries(all).filter(([, body]) => body !== undefined))
    ),
  )
}
const legalProblems = (entry, files) => legal(entry, files).problems.join('\n')

test('legal: a document with a text and a title in every language passes, with no warning', () => {
  assert.deepEqual(legal(), { problems: [], warnings: [] })
})

test('legal: a package without it passes with a warning, whatever its contract', () => {
  for (const point of ['1.0', '1.1', '1.2']) {
    const r = check({ ...OK, 'primer-package.yaml': `schema: 1\ncontract: "${point}"\n` })
    assert.deepEqual(r, { problems: [], warnings: [NO_LEGAL] })
  }
})

test('legal: under a contract older than 1.2 it is refused', () => {
  for (const point of ['1.0', '1.1'])
    assert.match(
      legalProblems({}, { 'primer-package.yaml': `schema: 1\ncontract: "${point}"\n` }),
      /primer-package\.yaml: legal\/ needs contract "1\.2" or newer/,
    )
})

test('legal: the index -- missing, broken, empty, of another shape', () => {
  const index = (body) => legalProblems({}, { 'legal/index.json': body })
  assert.match(index(undefined), /legal\/index\.json: missing/)
  assert.match(index('{'), /legal\/index\.json: not valid JSON/)
  for (const body of ['', '[]', 'null', '{}', '{"documents":[]}', '{"documents":{}}'])
    assert.match(index(body), /legal\/index\.json: /, body)
  assert.match(index(JSON.stringify({ documents: [TERMS], more: 1 })), /with at least one document/)
  assert.match(index('{"documents":["terms"]}'), /documents\.0: a document is a JSON object/)
})

test('legal: every field of a document has its form', () => {
  /** @type {[Record<string, unknown>, RegExp][]} */
  const cases = [
    [{ id: 'Terms' }, /documents\.0\.id/],
    [{ id: '1terms' }, /documents\.0\.id/],
    [{ id: 'a'.repeat(65) }, /documents\.0\.id/],
    [{ id: undefined }, /documents\.0\.id/],
    [{ set: 'admin' }, /documents\.0\.set: one of user, master/],
    [{ set: undefined }, /documents\.0\.set/],
    [{ version: '1' }, /documents\.0\.version/],
    [{ version: '01.0' }, /documents\.0\.version/],
    [{ version: '1.0.0' }, /documents\.0\.version/],
    [{ version: 0.1 }, /documents\.0\.version/],
    [{ effective_from: '2026-02-29' }, /documents\.0\.effective_from/],
    [{ effective_from: '22.12.2026' }, /documents\.0\.effective_from/],
    [{ effective_from: undefined }, /documents\.0\.effective_from/],
    [{ url: 'x' }, /documents\.0: unknown field url/],
    [{ title: 'Terms' }, /documents\.0\.title: one title per language/],
    [{ title: { ru: 'У' } }, /documents\.0\.title\.en: missing or empty/],
    [{ title: { ru: 'У', en: ' ' } }, /documents\.0\.title\.en: missing or empty/],
    [{ title: { ru: 'У', en: 'T', uk: 'У' } }, /documents\.0\.title\.uk: not a language/],
    [{ title: { ru: 'У', en: '<b>T</b>' } }, /documents\.0\.title\.en: has markup/],
    [{ title: { ru: 'У', en: 'a\nb' } }, /documents\.0\.title\.en: a title is one line/],
    [{ title: { ru: 'У', en: 'a'.repeat(201) } }, /documents\.0\.title\.en: longer than 200/],
  ]
  for (const [entry, said] of cases) assert.match(legalProblems(entry), said)
  // the pair: the edges that pass
  assert.equal(legalProblems({ effective_from: '2028-02-29', set: 'master' }), '')
})

test('legal: one version of a document -- the same id twice is refused', () => {
  const body = JSON.stringify({ documents: [TERMS, { ...TERMS, version: '0.2' }] })
  const text = legalProblems(
    {},
    {
      'legal/index.json': body,
      'legal/terms/0.2/ru.md': 'a',
      'legal/terms/0.2/en.md': 'a',
    },
  )
  assert.match(text, /documents\.1\.id: terms twice/)
})

test('legal: a text for every language of comms/, and none beside them', () => {
  assert.match(
    legalProblems({}, { 'legal/terms/0.1/en.md': undefined }),
    /legal\/terms\/0\.1\/en\.md: missing/,
  )
  assert.match(
    legalProblems({}, { 'comms/uk.yaml': 'a: b\n' }),
    /title\.uk: missing or empty\n.*legal\/terms\/0\.1\/uk\.md: missing/,
  )
  for (const stray of ['legal/terms/0.1/uk.md', 'legal/terms/0.0/ru.md', 'legal/old/0.1/ru.md'])
    assert.match(legalProblems({}, { [stray]: 'a' }), /not named by legal\/index\.json/)
  assert.match(
    legalProblems({}, { 'comms/ru.yaml': undefined, 'comms/en.yaml': undefined }),
    /no comms\/<lang>\.yaml to name its languages/,
  )
})

test('legal: a file of another name is not of the format', () => {
  for (const name of [
    'legal/readme.md',
    'legal/terms/ru.md',
    'legal/terms/0.1/ru.html',
    'legal/terms/1/ru.md',
    'legal/Terms/0.1/ru.md',
    'legal/terms/0.1/old/ru.md',
  ])
    assert.match(legalProblems({}, { [name]: 'a' }), /not a file of the texts format/, name)
})

test('legal: a text is Markdown with something in it -- no HTML, no image', () => {
  const said = (body) => legalProblems({}, { 'legal/terms/0.1/en.md': body })
  assert.match(said(' \n\n'), /en\.md: empty/)
  assert.match(said('a <script>x</script>'), /en\.md: has HTML/)
  assert.match(said('<!-- note -->'), /en\.md: has HTML/)
  assert.match(said('![logo](https://a.b/c.png)'), /en\.md: has an image/)
  assert.match(said('a\u0000b'), /en\.md: has a control character/)
  assert.match(said('a'.repeat(1024 * 1024 + 1)), /en\.md: larger than/)
  assert.equal(said('\ufeff# T\r\n\r\n[a](https://a.b) ! [1]\r\n'), '')
})

test('legal: a text that is not UTF-8 is refused', () => {
  const bad = /** @type {any} */ (Buffer.from([0xcf, 0xf0, 0xe8]))
  assert.match(legalProblems({}, { 'legal/terms/0.1/ru.md': bad }), /ru\.md: not UTF-8/)
})
