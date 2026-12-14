// FE-442 -- does a new or changed test fail without the fix?
//
// The logic of scripts/test-proof.mjs. The git side works on a temporary
// worktree, never on the caller's; installing and running the tests are passed
// in, so the tests of this file need neither.
//
// The "base" run is the merge-base code plus the head's test files and test
// helpers. A case proves the fix only when it fails there on an assertion: a
// failure because a file, an export or a method is not there yet says nothing
// about the bug.
import { execFileSync } from 'node:child_process'
import { join, posix } from 'node:path'
import process from 'node:process'
import ts from 'typescript'

const MEMBER = /^(frontend|packages\/[^/]+)\//

/** A test file of the app or of a package that vitest runs. */
export const isTestFile = (path) => MEMBER.test(path) && /\.test\.(ts|mjs)$/.test(path)

/** A Playwright spec: it needs a browser and a server, this check does not run it. */
export const isSpecFile = (path) => MEMBER.test(path) && /\.spec\.ts$/.test(path)

/** Test-only code that goes onto the base together with the tests. */
export const isTestSupport = (path) =>
  MEMBER.test(path) &&
  /\/(__(snapshots|mocks|fixtures)__\/.+|[^/]+\.test\.fixture\.ts|([^/]+\.)?testing\.ts|test-setup(\.node)?\.ts|test-[^/]*fixtures\.mjs|vitest\.(config|sequencer)\.ts)$/.test(
    path,
  )

export const memberOf = (path) => /** @type {RegExpExecArray} */ (MEMBER.exec(path))[1]

/** The head side of the hunks of a `git diff -U0`. */
export const parseHunks = (diff) =>
  [...diff.matchAll(/^@@ -\S+ \+(\d+)(?:,(\d+))? @@/gm)].map(([, start, count = '1']) => ({
    start: Number(start),
    count: Number(count),
  }))

// A hunk with count 0 is a removal between line `start` and the next one.
export const touches = (hunks, [first, last]) =>
  hunks.some(({ start, count }) =>
    count === 0 ? start >= first && start < last : start <= last && start + count - 1 >= first,
  )

const parse = (path, source) =>
  ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)

/** `it` for `it(...)`, `it.skipIf(x)(...)`, `test.each(rows)(...)`. */
function rootName(node) {
  if (ts.isIdentifier(node)) return node.text
  if (ts.isTaggedTemplateExpression(node)) return rootName(node.tag)
  if (ts.isPropertyAccessExpression(node) || ts.isCallExpression(node))
    return rootName(node.expression)
  return null
}

/** Names a subtree reads at run time: no types, no property names. */
function references(node, into = new Set()) {
  if (ts.isTypeNode(node)) return into
  if (ts.isIdentifier(node)) into.add(node.text)
  else if (ts.isPropertyAccessExpression(node)) references(node.expression, into)
  else if (ts.isPropertyAssignment(node)) references(node.initializer, into)
  else ts.forEachChild(node, (child) => void references(child, into))
  return into
}

/**
 * The test cases of a file: their line ranges and the names they read, the
 * file's own top-level helpers followed through.
 */
export function testCases(path, source) {
  const file = parse(path, source)
  const line = (position) => file.getLineAndCharacterOfPosition(position).line + 1
  const helpers = new Map()
  for (const statement of file.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name) {
      helpers.set(statement.name.text, references(statement))
    } else if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name))
          helpers.set(declaration.name.text, references(declaration))
      }
    }
  }
  const cases = []
  const visit = (node) => {
    if (ts.isCallExpression(node) && ['it', 'test'].includes(rootName(node.expression) ?? '')) {
      const names = references(node)
      // A Set visits what is added while it is walked.
      for (const name of names) for (const next of helpers.get(name) ?? []) names.add(next)
      cases.push({ lines: [line(node.getStart()), line(node.getEnd())], names })
      return
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return cases
}

/** The repository path a specifier points at; null for a third-party module. */
function localPath(specifier, from) {
  const bare = specifier.split('?')[0]
  if (bare.startsWith('.')) return posix.join(posix.dirname(from), bare)
  if (bare.startsWith('@/')) return `${memberOf(from)}/src/${bare.slice(2)}`
  if (bare === '@velo/ui') return 'packages/velo-ui/src/index.ts'
  return null
}

function resolveModule(path, read) {
  for (const suffix of ['', '.ts', '.mjs', '.js', '.d.ts', '/index.ts']) {
    const source = read(path + suffix)
    if (source !== null) return { path: path + suffix, source }
  }
  return null
}

const exported = (node) =>
  ts.canHaveModifiers(node) &&
  (ts.getModifiers(node)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) ?? false)

const hasDefault = (node) =>
  ts.getCombinedModifierFlags(/** @type {ts.Declaration} */ (node)) & ts.ModifierFlags.Default

/** What a script module exports; null when that cannot be told. */
function exportsOf(module, read, seen = new Set()) {
  if (!/\.(ts|mjs|js)$/.test(module.path)) return null
  seen.add(module.path)
  const names = new Set()
  const bind = (name) => {
    if (ts.isIdentifier(name)) names.add(name.text)
    else for (const element of name.elements) if (ts.isBindingElement(element)) bind(element.name)
  }
  for (const statement of parse(module.path, module.source).statements) {
    if (ts.isExportAssignment(statement)) names.add('default')
    else if (ts.isExportDeclaration(statement)) {
      const clause = statement.exportClause
      if (clause && ts.isNamespaceExport(clause)) names.add(clause.name.text)
      else if (clause) for (const element of clause.elements) names.add(element.name.text)
      else {
        const specifier = /** @type {ts.StringLiteral} */ (statement.moduleSpecifier).text
        const path = localPath(specifier, module.path)
        const target = path === null ? null : resolveModule(path, read)
        if (!target) return null
        if (seen.has(target.path)) continue
        const more = exportsOf(target, read, seen)
        if (!more) return null
        for (const name of more) names.add(name)
      }
    } else if (exported(statement)) {
      if (ts.isVariableStatement(statement))
        for (const declaration of statement.declarationList.declarations) bind(declaration.name)
      else if (hasDefault(statement)) names.add('default')
      else {
        const { name } = /** @type {ts.DeclarationStatement} */ (statement)
        if (name && ts.isIdentifier(name)) names.add(name.text)
      }
    }
  }
  return names
}

/**
 * The imports of a test that the base does not provide: local name -> what is
 * missing. Reading such a name gives `undefined`, and an assertion on it fails
 * like a real one, so the failure message alone cannot tell.
 *
 * @param {string} path
 * @param {string} source
 * @param {(path: string) => string | null} read the base code with the head's test helpers
 */
export function missingImports(path, source, read) {
  const missing = new Map()
  for (const statement of parse(path, source).statements) {
    if (!ts.isImportDeclaration(statement)) continue
    const clause = statement.importClause
    if (!clause || clause.phaseModifier === ts.SyntaxKind.TypeKeyword) continue
    const specifier = /** @type {ts.StringLiteral} */ (statement.moduleSpecifier).text
    const target = localPath(specifier, path)
    if (target === null) continue
    const wanted = []
    if (clause.name) wanted.push({ local: clause.name.text, name: 'default' })
    const bindings = clause.namedBindings
    if (bindings && ts.isNamespaceImport(bindings)) wanted.push({ local: bindings.name.text })
    else if (bindings) {
      for (const element of bindings.elements) {
        if (!element.isTypeOnly)
          wanted.push({
            local: element.name.text,
            name: (element.propertyName ?? element.name).text,
          })
      }
    }
    const module = resolveModule(target, read)
    const names = module && exportsOf(module, read)
    for (const { local, name } of wanted) {
      if (!module) missing.set(local, `the file '${specifier}'`)
      else if (name && names && !names.has(name))
        missing.set(local, `the export '${name}' of '${specifier}'`)
    }
  }
  return missing
}

// Messages that can only mean code that is not there. A bare "x is not a
// function" is not one of them: the bug itself throws that too.
const MISSING =
  /Failed to resolve import|Cannot find (module|package)|ERR_MODULE_NOT_FOUND|does not provide an export named|export is defined on the .* mock|ENOENT|__vi(te_ssr)?_import_\d+__\.\w+\)? is not a (function|constructor)/

/** The message of a vitest failure without its stack. */
export const headline = (message) => message.split('\n    at ')[0].trim()

/** 'assertion' is a proof; 'missing' and 'error' are not. */
export function classifyFailure(message) {
  const text = headline(message)
  const assertion = /^(\w*AssertionError\b|Error: Snapshot .* mismatched)/.test(text)
  // An assertion about a throw carries the thrown message: look inside it.
  if (assertion && !/to not throw an error but|promise rejected/.test(text)) return 'assertion'
  if (MISSING.test(text)) return 'missing'
  return assertion ? 'assertion' : 'error'
}

/**
 * @typedef {object} Finding
 * @property {string} file
 * @property {number} line
 * @property {string} name
 * @property {string} verdict
 * @property {string} detail
 * @property {string} [count] how many rows of the declaration have the verdict
 */

/** Cases by name; `it` in a loop repeats a name, so the second one is `name #2`. */
function byName(cases) {
  const seen = new Map()
  return new Map(
    cases.map((c) => {
      const n = (seen.get(c.name) ?? 0) + 1
      seen.set(c.name, n)
      return [n === 1 ? c.name : `${c.name} #${n}`, c]
    }),
  )
}

// Worst first; a declaration takes the first one any of its rows has, except
// that one row failing without the fix proves it: the other rows of a table are
// often the inputs that have to stay accepted.
const FOLD = ['head-fails', 'proven', 'unproven', 'passes-on-base', 'also-proven']

/** One finding per `it`: an `it.each` or an `it` in a loop is one test. */
function fold(findings) {
  const declarations = new Map()
  for (const f of findings) {
    const key = f.declaration ?? f.name
    declarations.set(key, [...(declarations.get(key) ?? []), f])
  }
  return [...declarations.values()].map((rows) => {
    const verdict = /** @type {string} */ (FOLD.find((v) => rows.some((r) => r.verdict === v)))
    const same = rows.filter((r) => r.verdict === verdict)
    const { file, line, name, detail } = same[0]
    const count = rows.length > 1 ? `${same.length} of ${rows.length} rows` : ''
    return { file, line, name, verdict, detail, count }
  })
}

/**
 * The verdict on the tests of one file. A case is checked when it is new or the
 * diff touches its lines. An untouched case is listed only when it, too, fails
 * without the fix (a changed fixture can do that). `names`, when not empty,
 * leaves out the cases whose name has none of them.
 *
 * @returns {Finding[]}
 */
export function judgeFile({
  file,
  head,
  base,
  original,
  source,
  hunks,
  missing,
  names = /** @type {string[]} */ ([]),
}) {
  const finding = (line, name, verdict, detail = '') => ({ file, line, name, verdict, detail })
  if (!head) return [finding(0, '(whole file)', 'unproven', 'vitest did not run it on the head')]
  if (head.cases.length === 0 && head.failed)
    return [finding(0, '(whole file)', 'head-fails', headline(head.message))]
  const ranges = testCases(file, source)
  const before = byName(original?.cases ?? [])
  const without = byName(base?.cases ?? [])
  const rows = [...byName(head.cases)].flatMap(([name, result]) => {
    if (result.status !== 'passed' && result.status !== 'failed') return []
    if (names.length && !names.some((part) => name.includes(part))) return []
    const range = ranges.find((r) => r.lines[0] <= result.line && result.line <= r.lines[1])
    const changed = !before.has(name) || (range !== undefined && touches(hunks, range.lines))
    const at = (verdict, detail) => ({
      ...finding(result.line, name, verdict, detail),
      declaration: range?.lines[0],
    })
    if (result.status === 'failed')
      return [at('head-fails', headline(result.messages[0] ?? 'failed'))]
    const old = without.get(name)
    const absent = [...missing].find(([local]) => range?.names.has(local))?.[1]
    const kind = old?.status === 'failed' ? classifyFailure(old.messages[0] ?? '') : null
    const message = headline(old?.messages[0] ?? '')
    if (!changed) return kind === 'assertion' && !absent ? [at('also-proven', message)] : []
    if (absent) return [at('unproven', `it uses ${absent}, which the base does not have`)]
    if (old?.status === 'passed') return [at('passes-on-base')]
    if (kind === 'assertion') return [at('proven', message)]
    if (kind === 'missing')
      return [at('unproven', `an import, file or export is not on the base: ${message}`)]
    if (kind === 'error')
      return [at('unproven', `no assertion failed, it throws (a new API or the bug): ${message}`)]
    const why = base?.failed && base.cases.length === 0 ? headline(base.message) : ''
    return [at('unproven', why ? `the file does not load: ${why}` : 'it did not run on the base')]
  })
  return fold(rows)
}

/** 0 proven; 1 a test does not catch the bug or is red; 2 nothing wrong, not proven. */
export function exitCode({ findings, specs }) {
  const has = (verdict) => findings.some((f) => f.verdict === verdict)
  if (has('head-fails') || has('passes-on-base')) return 1
  if (has('unproven')) return 2
  if (has('proven') || has('also-proven')) return 0
  return specs.length ? 2 : 1
}

// Without the variables a git hook exports (FE-408), so `-C` picks the repository.
export const cleanEnv = () =>
  Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')))

const git = (dir, ...args) =>
  execFileSync('git', ['-C', dir, ...args], {
    encoding: 'utf8',
    env: cleanEnv(),
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  })

/**
 * Run the changed tests of `head` on the merge-base code and on `head`.
 *
 * @param {object} options
 * @param {string} options.repo a directory of the repository; only read
 * @param {string} options.base the branch the change goes into
 * @param {string} options.head the commit under check
 * @param {string} options.scratch an empty directory for the temporary worktree
 * @param {string[]} [options.only] parts of test paths; empty takes every changed test
 * @param {string[]} [options.names] parts of case names; empty judges every changed case
 * @param {(tree: string) => unknown} options.install dependencies of the checked-out tree; awaited
 * @param {(tree: string, member: string, files: string[]) => any} options.runTests
 *   results by repository path; `files` are repository paths of one member
 */
export async function prove({
  repo,
  base,
  head,
  scratch,
  only = [],
  names = [],
  install,
  runTests,
}) {
  const root = git(repo, 'rev-parse', '--show-toplevel').trim()
  const headSha = git(root, 'rev-parse', '--verify', `${head}^{commit}`).trim()
  const mergeBase = git(root, 'merge-base', base, headSha).trim()
  const fields = git(root, 'diff', '--name-status', '-z', '-M', mergeBase, headSha).split('\0')
  const changes = []
  for (let i = 0; i + 1 < fields.length;) {
    const status = fields[i++][0]
    const from = fields[i++]
    const path = status === 'R' ? fields[i++] : from
    changes.push({ status, from, path })
  }
  const wanted = (path) => only.length === 0 || only.some((part) => path.includes(part))
  const tests = changes.filter((c) => c.status !== 'D' && isTestFile(c.path) && wanted(c.path))
  const support = changes.filter((c) => isTestSupport(c.path) || isTestSupport(c.from))
  const specs = changes
    .filter((c) => c.status !== 'D' && isSpecFile(c.path))
    .map((c) => c.path)
    .filter(wanted)
  /** @type {{ mergeBase: string, head: string, specs: string[], findings: Finding[] }} */
  const report = { mergeBase, head: headSha, specs, findings: [] }
  if (tests.length === 0) return report

  const tree = join(scratch, 'tree')
  const run = async (paths) => {
    const results = new Map()
    for (const member of new Set(paths.map(memberOf))) {
      const files = paths.filter((p) => memberOf(p) === member)
      for (const [path, result] of await runTests(tree, member, files)) results.set(path, result)
    }
    return results
  }
  git(root, 'worktree', 'add', '--quiet', '--detach', tree, mergeBase)
  try {
    await install(tree)
    // The tests as the base has them, to tell a new case from an old one.
    const original = await run(tests.filter((c) => c.status !== 'A').map((c) => c.from))

    const overlay = [...tests, ...support].filter((c) => c.status !== 'D')
    const gone = [...tests, ...support].filter((c) => c.status === 'D' || c.status === 'R')
    if (gone.length)
      git(tree, 'rm', '--quiet', '--force', '--ignore-unmatch', '--', ...gone.map((c) => c.from))
    git(tree, 'checkout', headSha, '--', ...new Set(overlay.map((c) => c.path)))
    const read = (path) => {
      try {
        return git(tree, 'show', `:${path}`)
      } catch {
        return null
      }
    }
    const paths = tests.map((c) => c.path)
    const without = await run(paths)
    const sources = new Map(paths.map((p) => [p, read(p) ?? '']))
    const missing = new Map(paths.map((p) => [p, missingImports(p, sources.get(p) ?? '', read)]))

    git(tree, 'checkout', '--quiet', '--force', '--detach', headSha)
    await install(tree)
    const fixed = await run(paths)

    for (const c of tests) {
      // A user's colour or external diff settings would hide the hunk headers.
      const flags = ['-U0', '-M', '--no-color', '--no-ext-diff']
      const diff = git(root, 'diff', ...flags, mergeBase, headSha, '--', c.from, c.path)
      report.findings.push(
        ...judgeFile({
          file: c.path,
          head: fixed.get(c.path),
          base: without.get(c.path),
          original: original.get(c.from),
          source: sources.get(c.path) ?? '',
          hunks: parseHunks(diff),
          missing: missing.get(c.path) ?? new Map(),
          names,
        }),
      )
    }
    return report
  } finally {
    git(root, 'worktree', 'remove', '--force', tree)
  }
}
