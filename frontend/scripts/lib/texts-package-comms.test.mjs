// BE-470 -- the notification texts of a brand against what velo needs
// (Vitest, the `scripts` project; part of `pnpm test`).
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import primer from './texts-package.mjs'
import { commsNeeds, readCommsNeeds } from '../export-comms-needs.mjs'
import { fullSheet } from './comms-sheet.fixture.mjs'

const REPO = join(import.meta.dirname, '../../..')
const COMMIT = '7ec09b20f944eef0dbba9d724a1cf4f2ff8f6e61'
const NEEDS = readCommsNeeds('v1.2.3', COMMIT)
const LANGUAGES = ['en', 'ru', 'uk']
const NEEDED = '; needed by velo v1.2.3 (7ec09b20): take a version of the brand that has it'
const CLOSING =
  'this package does not have every notification text velo v1.2.3 (7ec09b20) needs; nothing is wrong with the server itself'
const FULL = fullSheet(NEEDS)
const COUNT = Object.values(NEEDS.types).filter((t) => t.required).length

/**
 * A package whose sheets are full but for `sheets` (undefined -- no file),
 * checked against `needs` (null -- the file is not there).
 *
 * @param {Record<string, string | Buffer | undefined>} [sheets]
 * @param {unknown} [needs]
 */
function check(sheets = {}, needs = NEEDS) {
  const root = mkdtempSync(join(tmpdir(), 'comms-'))
  try {
    for (const dir of ['pkg', 'pkg/comms', 'base']) mkdirSync(join(root, dir))
    writeFileSync(join(root, 'pkg/primer-package.yaml'), 'schema: 1\ncontract: "1.0"\n')
    for (const language of LANGUAGES) writeFileSync(join(root, `base/${language}.json`), '{}')
    const files = Object.fromEntries(LANGUAGES.map((l) => [`${l}.yaml`, FULL]))
    for (const [name, body] of Object.entries({ ...files, ...sheets }))
      if (body !== undefined) writeFileSync(join(root, 'pkg/comms', name), body)
    if (needs !== null) writeFileSync(join(root, 'needs.json'), JSON.stringify(needs))
    const r = primer.checkTexts(join(root, 'pkg'), join(root, 'base'), join(root, 'needs.json'))
    return {
      problems: r.problems.map((p) => p.replaceAll(root, '')),
      warnings: r.warnings.filter((w) => !w.startsWith('legal/')),
      lacking: r.lacking,
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}
const GOOD = { problems: [], warnings: [], lacking: '' }
/** What a `ru` sheet of `body` is told. */
const ru = (body) => check({ 'ru.yaml': body })
const lacks = (...told) => ({
  problems: told.map((t) => t + NEEDED),
  warnings: [],
  lacking: CLOSING,
})

// -- 1. what velo needs ---------------------------------------------------------

test('needs: every type whose words are in the template alone', () => {
  const { types, others } = NEEDS
  // The two the machine does not ask for and CI does of a brand: the words of
  // an announcement come with it; nobody sends the request for a review. A new
  // type is required, or is added here with its reason.
  assert.deepEqual(
    Object.keys(types).filter((type) => !types[type].required),
    ['prompt.leave_review', 'system.announcement'],
  )
  // comms sends it, with no words of velo's to fall back on.
  assert.deepEqual(types['login.email_code'], {
    required: true,
    channels: { email: ['subject', 'body'] },
  })
  assert.deepEqual(types['booking.reminder_3d'], {
    required: true,
    channels: {
      in_app: ['title', 'body'],
      telegram: ['title', 'body'],
      email: ['subject', 'body'],
    },
  })
  assert.ok(others.includes('voice.transcribe') && others.includes('msg.support_message'))
  assert.deepEqual(
    others.filter((type) => type in types),
    [],
  )
})

test('needs: a contract and a profile that disagree fail the build', () => {
  const channels = { email: { required: ['subject'], optional: [] } }
  const contract = { channels, types: { a: { words: 'core' } } }
  const profile = { types: { a: { channels: ['email'] } } }
  const make = (c, p) => () => commsNeeds({ ...contract, ...c }, { ...profile, ...p }, 'r', 'c')
  assert.deepEqual(make({}, {})().types, {
    a: { required: true, channels: { email: ['subject'] } },
  })
  assert.throws(make({ types: {} }, {}), /disagree on: a/)
  assert.throws(make({ types: { ...contract.types, b: {} } }, {}), /disagree on: b/)
  assert.throws(make({ types: { a: { words: 'request' } } }, {}), /no notification is required/)
  assert.throws(make({ types: {} }, { types: {} }), /no notification is required/)
  assert.throws(
    make({ channels: { email: { required: [], optional: [] } } }, {}),
    /no required field/,
  )
  assert.throws(() => commsNeeds(contract, profile, 'r', ''), /release and the commit/)
  assert.throws(() => commsNeeds(contract, profile, undefined, 'c'), /release and the commit/)
})

test('needs: the build writes them where the check reads them, twice the same', () => {
  const root = mkdtempSync(join(tmpdir(), 'needs-'))
  try {
    const written = [1, 2].map((n) => {
      const file = join(root, `${n}.json`)
      const script = join(REPO, 'frontend/scripts/export-comms-needs.mjs')
      execFileSync(process.execPath, [script, file, 'v1.2.3', COMMIT])
      return readFileSync(file, 'utf8')
    })
    assert.equal(written[0], written[1])
    assert.deepEqual(JSON.parse(written[0]), NEEDS)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
  const dockerfile = readFileSync(join(REPO, 'frontend/Dockerfile'), 'utf8')
  const step =
    /^RUN node frontend\/scripts\/export-comms-needs\.mjs (\S+) \\\n +"\$PRIMER_RELEASE" "\$PRIMER_COMMIT"$/m
  const made = step.exec(dockerfile)?.[1]
  assert.ok(made, 'the Dockerfile writes the needs of its release and commit')
  assert.ok(dockerfile.includes(`\nCOPY --from=builder ${made} ${primer.NEEDS_FILE}\n`))
  // The two files they are written from are in the build's context.
  for (const file of ['contracts/comms-texts.yaml', 'comms-profile/types.yaml'])
    assert.ok(dockerfile.includes(`\nCOPY ${file} `), file)
  const ignored = readFileSync(join(REPO, '.dockerignore'), 'utf8')
  assert.ok(ignored.includes('\ncomms-profile/*\n!comms-profile/types.yaml\n'))
})

// -- 2. a text that is missing, at the highest level it is missing at -----------

test('a package with every text passes', () => {
  assert.deepEqual(check(), GOOD)
})

test('no type: its channels and fields in one line', () => {
  const body = fullSheet(NEEDS, (type) => type === 'booking.reminder_3d')
  const told =
    'comms/ru.yaml: booking.reminder_3d: missing: in_app (title, body), telegram (title, body), email (subject, body)'
  assert.deepEqual(ru(body), lacks(told))
  // A key with nothing under it is the same.
  assert.deepEqual(ru(`${body}booking.reminder_3d:\n`), lacks(told))
})

test('a brand of before BE-348: its three types, in every language', () => {
  const three = [
    'booking.reminder_3d',
    'booking.reminder_3d_past_deadline',
    'practice.master_reminder_3d',
  ]
  const old = fullSheet(NEEDS, (type) => three.includes(type))
  const r = check(Object.fromEntries(LANGUAGES.map((l) => [`${l}.yaml`, old])))
  assert.deepEqual(
    r.problems.map((p) => p.split(': missing')[0]),
    LANGUAGES.flatMap((l) => three.map((type) => `comms/${l}.yaml: ${type}`)),
  )
  assert.equal(r.lacking, CLOSING)
})

test('no channel, no field, an empty one', () => {
  const at = (...path) => path.join('.')
  const without = (...path) => fullSheet(NEEDS, (...here) => at(...here) === at(...path))
  assert.deepEqual(
    ru(without('booking.confirmed', 'email')),
    lacks('comms/ru.yaml: booking.confirmed.email: missing: subject, body'),
  )
  assert.deepEqual(
    ru(without('booking.confirmed', 'telegram', 'body')),
    lacks('comms/ru.yaml: booking.confirmed.telegram.body: missing'),
  )
  assert.deepEqual(
    ru(without('login.email_code', 'email', 'subject')),
    lacks('comms/ru.yaml: login.email_code.email.subject: missing'),
  )
  const [line] = /^ {4}subject: .*$/m.exec(FULL) ?? ['']
  for (const empty of ['""', "''", '"  \\n\\t"', '"\\u00a0"', '', '|', '|\n      '])
    assert.deepEqual(
      ru(FULL.replace(line, `    subject: ${empty}`)),
      lacks('comms/ru.yaml: booking.confirmed.email.subject: empty'),
      JSON.stringify(empty),
    )
  for (const other of ['true', '12', '~', '2026-01-01', '1.5'])
    assert.deepEqual(
      ru(FULL.replace(line, `    subject: ${other}`)),
      lacks('comms/ru.yaml: booking.confirmed.email.subject: not a text: put it in quotes'),
      other,
    )
  assert.deepEqual(
    ru(FULL.replace(line, '    subject:\n      deeper: "x"')),
    lacks('comms/ru.yaml: booking.confirmed.email.subject: not a text: put it in quotes'),
  )
})

test('a text where a section has to be', () => {
  const rest = fullSheet(NEEDS, (type) => type === 'account.exists')
  assert.deepEqual(
    ru(`${rest}account.exists: "x"\n`),
    lacks('comms/ru.yaml: account.exists: not a section of channels: email (subject, body)'),
  )
  assert.deepEqual(
    ru(`${rest}account.exists:\n  email: "x"\n`),
    lacks('comms/ru.yaml: account.exists.email: not a section of fields: subject, body'),
  )
})

test('no language: one line for it, whatever way it is not there', () => {
  const told = lacks(`comms/uk.yaml: missing: no notification text in uk (${COUNT} types)`)
  assert.deepEqual(check({ 'uk.yaml': undefined }), told)
  assert.deepEqual(check({ 'uk.yaml': undefined, 'uk.yml': FULL }), told)
  for (const empty of ['', '\n\n', '# not yet\n', '---\n', '\ufeff'])
    assert.deepEqual(check({ 'uk.yaml': empty }), told, JSON.stringify(empty))
})

test('no comms/ at all', () => {
  const none = Object.fromEntries(LANGUAGES.map((l) => [`${l}.yaml`, undefined]))
  assert.deepEqual(
    check(none),
    lacks(`comms/: missing: no notification text at all (${COUNT} types)`),
  )
})

test('every missing text is told, not the first', () => {
  const one = (type) => fullSheet(NEEDS, (t) => t === type)
  const r = check({
    'en.yaml': one('booking.confirmed'),
    'ru.yaml': 'a: [1]\n',
    'uk.yaml': fullSheet(NEEDS, (t, c) => t === 'account.exists' || c === 'telegram'),
  })
  const telegrams = Object.values(NEEDS.types).filter((t) => t.required && t.channels.telegram)
  assert.equal(r.problems.filter((p) => p.startsWith('comms/en.yaml')).length, 1)
  assert.equal(r.problems.filter((p) => p.startsWith('comms/ru.yaml: line 1')).length, 1)
  assert.equal(r.problems.filter((p) => p.startsWith('comms/uk.yaml')).length, 1 + telegrams.length)
  assert.equal(r.lacking, CLOSING)
})

// -- 3. what refuses nothing ----------------------------------------------------

test('a brand newer than velo: what velo does not know is a warning', () => {
  const r = ru(`${FULL}booking.reminder_9d:
  email:
    subject: "x"
system.announcement:
  sms:
    body: "x"
`)
  assert.deepEqual(r, {
    ...GOOD,
    warnings: [
      'comms/ru.yaml: booking.reminder_9d: not a notification of this velo',
      'comms/ru.yaml: system.announcement.sms: velo does not send it there',
    ],
  })
  assert.deepEqual(check({ 'de.yaml': 'a: [not read]' }), {
    ...GOOD,
    warnings: ["comms/de.yaml: language de is not one of the product's"],
  })
})

test("comms' own sections, its own types and the optional fields say nothing", () => {
  assert.deepEqual(
    ru(`# a comment
${FULL}email_frame:
  footer: "x"
oauth:
  scopes:
    "diary:read": "x"
msg.support_message:
  telegram:
    silent: true
    title: "x"
`),
    GOOD,
  )
})

test('what velo needs is not there: never a pass', () => {
  assert.match(check({}, null).problems.join(), /\/needs\.json: cannot be read/)
  const broken = [
    [],
    {},
    { ...NEEDS, types: {} },
    { ...NEEDS, release: '' },
    { ...NEEDS, commit: undefined },
    { ...NEEDS, others: undefined },
    { ...NEEDS, types: { a: { required: false, channels: {} } } },
  ]
  for (const needs of broken)
    assert.deepEqual(
      check({}, needs).problems,
      ['/needs.json: does not say what velo needs of the notification texts'],
      JSON.stringify(needs).slice(0, 60),
    )
})

// -- 4. the sheet, read ----------------------------------------------------------

test('readSheet: the forms a sheet is written in', () => {
  const text = `\ufeff---
# a comment
a.b:   # another

  c: "one \\"two\\" \\\\ \\n\\u00e9\\x41 # not a comment" # a comment
  'd''e': 'it''s: \\n'
  "f:g": plain text, {x} -- and # a comment
  h: |
      first
        # not a comment

      last: 1
  i: >-  # folded
    x
  j:
k: -5 is not a number alone
l: true
m: |+
`
  const expected = {
    sheet: {
      'a.b': {
        c: 'one "two" \\ \n\u00e9A # not a comment',
        "d'e": "it's: \\n",
        'f:g': 'plain text, {x} -- and',
        h: 'first\n  # not a comment\nlast: 1\n',
        i: 'x\n',
        j: null,
      },
      k: '-5 is not a number alone',
      l: false,
      m: '',
    },
  }
  assert.deepEqual(primer.readSheet(text), expected)
  assert.deepEqual(primer.readSheet(text.replaceAll('\n', '\r\n')), expected)
  // The whole sheet indented, as YAML allows.
  assert.deepEqual(primer.readSheet('  a:\n    b: "x"\n  c: "y"\n'), {
    sheet: { a: { b: 'x' }, c: 'y' },
  })
})

test('readSheet: what it does not read is refused by its line', () => {
  /** @type {[string, number, RegExp][]} */
  const cases = [
    ['a:\n  - "x"\n', 2, /a list/],
    ['a: [x]\n', 1, /\[\] or \{\}/],
    ['a: {b: c}\n', 1, /\[\] or \{\}/],
    ['a: &x "t"\nb: *x\n', 1, /an anchor or an alias/],
    ['a: "t"\nb: *x\n', 2, /an anchor or an alias/],
    ['a: !!str 1\n', 1, /put it in quotes/],
    ['a: @x\n', 1, /put it in quotes/],
    ['a: one: two\n', 1, /a colon or a tab/],
    ['a: "one\n  two"\n', 1, /not closed on its line/],
    ["a: 'one\n", 1, /not closed on its line/],
    ['a: one\n  two\n', 2, /deeper than the key above it/],
    ['a: "x" y\n', 1, /after the closing quote/],
    ['a: "\\q"\n', 1, /an escape YAML does not have/],
    ['a: "\\u12"\n', 1, /an escape YAML does not have/],
    ['a: "\\U00110000"\n', 1, /an escape YAML does not have/],
    ['a:\n\tb: "x"\n', 2, /a tab in the indentation/],
    ['a: \t"x"\n', 1, /a tab before the text/],
    ['a:\n    b: "x"\n  c: "y"\n', 3, /indentation is of no section/],
    ['a: "x"\na: "y"\n', 2, /the key a is given twice/],
    ['a:\n  b: "x"\n  "b": "y"\n', 3, /the key b is given twice/],
    ['a: "x"\n---\nb: "y"\n', 2, /a second document/],
    ['---\n---\n', 2, /a second document/],
    ['a: "x"\n...\n', 2, /a second document/],
    ['just words\n', 1, /not a key/],
    ['a:"x"\n', 1, /not a key/],
    ['<<: "x"\n', 1, /not a key/],
    ['__proto__:\n  a: "x"\n', 1, /is not __proto__/],
    ['"": "x"\n', 1, /a key is non-empty/],
    ['a: |2\n    x\n', 1, /a block with a number/],
    ['a: |\n    x\n  y\n', 3, /indented unevenly/],
    ['a: |\n      \n  x\n', 3, /indented unevenly/],
    ['a: "x\u0007"\n', 1, /a control character/],
    ['a: |\n  x\n  \u0085y\n', 3, /a control character/],
    ['a: "x\ry"\n', 1, /a control character/],
    [
      'a:\n b:\n  c:\n   d:\n    e:\n     f:\n      g:\n       h:\n        i: "x"\n',
      9,
      /nested deeper/,
    ],
  ]
  for (const [text, line, error] of cases) {
    const r = primer.readSheet(text)
    assert.equal(r.line, line, text)
    assert.match(String(r.error), error, text)
  }
})

test('a sheet that is not read is a problem with its line, and nothing of it is judged', () => {
  const alias = FULL.replace(/^ {4}subject: .*$/m, '    subject: *again')
  const line = alias.split('\n').findIndex((l) => l.includes('*again')) + 1
  assert.deepEqual(ru(alias), {
    ...GOOD,
    problems: [
      `comms/ru.yaml: line ${line}: cannot be read: an anchor or an alias; a sheet is nested keys and strings: key: "text" on one line, or a block under |`,
    ],
  })
  const latin = Buffer.concat([
    Buffer.from('a: "x"\nb: "'),
    Buffer.from([0xe9]),
    Buffer.from('"\n'),
  ])
  assert.deepEqual(ru(latin).problems, ['comms/ru.yaml: line 2: not UTF-8'])
  assert.deepEqual(ru(`a: "${'x'.repeat(1024 * 1024)}"\n`).problems, [
    'comms/ru.yaml: larger than 1048576 bytes',
  ])
})

// -- 5. the command under Node ---------------------------------------------------

test('validate-texts: every problem, then the closing words, exit 1; exit 0 with none', () => {
  const root = mkdtempSync(join(tmpdir(), 'comms-'))
  try {
    mkdirSync(join(root, 'comms'))
    writeFileSync(join(root, 'primer-package.yaml'), 'schema: 1\ncontract: "1.0"\n')
    for (const language of LANGUAGES) writeFileSync(join(root, `comms/${language}.yaml`), FULL)
    const run = () =>
      spawnSync(process.execPath, [join(REPO, 'frontend/scripts/validate-texts.mjs'), root], {
        encoding: 'utf8',
      })
    const good = run()
    assert.equal(good.status, 0, good.stdout + good.stderr)
    assert.match(good.stdout, /validate-texts: 0 problem\(s\), 1 warning\(s\)\n$/)
    rmSync(join(root, 'comms/uk.yaml'))
    const bad = run()
    assert.equal(bad.status, 1)
    const velo = 'velo of this checkout (unbuilt)'
    assert.deepEqual(bad.stdout.split('\n').slice(-4), [
      `validate-texts: comms/uk.yaml: missing: no notification text in uk (${COUNT} types); needed by ${velo}: take a version of the brand that has it`,
      `validate-texts: this package does not have every notification text ${velo} needs; nothing is wrong with the server itself`,
      'validate-texts: 1 problem(s), 1 warning(s)',
      '',
    ])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
