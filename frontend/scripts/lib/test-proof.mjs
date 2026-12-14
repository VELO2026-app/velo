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
import { execFileSync, spawn } from 'node:child_process'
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

const isCase = (node) =>
  ts.isCallExpression(node) && ['it', 'test'].includes(rootName(node.expression) ?? '')

const holdsCases = (node) =>
  isCase(node) || ts.forEachChild(node, (child) => holdsCases(child) || undefined) === true

/** The names a variable declaration binds: one, or those of a pattern. */
const bound = (name) =>
  ts.isIdentifier(name)
    ? [name.text]
    : name.elements.flatMap((e) => (ts.isBindingElement(e) ? bound(e.name) : []))

/**
 * name -> what its declaration reads, for every declaration outside the cases.
 * `places`, when given, gets the declarations themselves.
 */
function declarations(file, places = new Map()) {
  const found = new Map()
  const add = (name, node) => {
    found.set(name, references(node, found.get(name)))
    places.set(name, [...(places.get(name) ?? []), node])
  }
  const visit = (node) => {
    if (isCase(node)) return
    if ((ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) && node.name)
      add(node.name.text, node)
    else if (ts.isVariableDeclaration(node)) for (const name of bound(node.name)) add(name, node)
    ts.forEachChild(node, visit)
  }
  visit(file)
  return found
}

/** Adds what the declarations of `names` read, and so on. */
function through(names, helpers) {
  // A Set visits what is added while it is walked.
  for (const name of names) for (const next of helpers.get(name) ?? []) names.add(next)
  return names
}

const isFunctionValue = (/** @type {ts.VariableDeclaration} */ { initializer }) =>
  initializer !== undefined &&
  (ts.isArrowFunction(initializer) || ts.isFunctionExpression(initializer))

/**
 * Whether a statement of a file or a block runs for every case in it: a hook, a
 * call, a value of a `describe` body. A function, and a top-level value, reach a
 * case only by their name.
 */
function runsForAll(statement, top) {
  if (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) return false
  if (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) return false
  if (ts.isVariableStatement(statement))
    return !top && !statement.declarationList.declarations.every(isFunctionValue)
  return true
}

/**
 * The test cases of a file: their line ranges and the names they read -- in
 * their own body, in the hooks and the `describe` bodies around them, and in the
 * declarations all of these name. `table` is the lines outside a case that make
 * it: the rows of `it.each`, `describe.each` or a loop, and the declarations
 * those are built of.
 */
export function testCases(path, source) {
  const file = parse(path, source)
  const line = (position) => file.getLineAndCharacterOfPosition(position).line + 1
  const lines = (node) => [line(node.getStart()), line(node.getEnd())]
  const places = new Map()
  const helpers = declarations(file, places)
  const cases = []
  const walk = (node, around, heads) => {
    if (isCase(node)) {
      const names = through(references(node, new Set(around)), helpers)
      const rows = [...heads, node.expression]
      const built = through(new Set(rows.flatMap((row) => [...references(row)])), helpers)
      const table = [...rows, ...[...built].flatMap((name) => places.get(name) ?? [])].map(lines)
      cases.push({ lines: lines(node), names, table })
      return
    }
    const children = []
    ts.forEachChild(node, (child) => void children.push(child))
    const block = ts.isSourceFile(node) || ts.isBlock(node)
    const shared = new Set(around)
    for (const child of children) {
      if (holdsCases(child)) continue
      if (!block || runsForAll(child, ts.isSourceFile(node))) references(child, shared)
    }
    // What heads a suite or a loop: `describe.each(ROWS)`, `of ROWS`.
    const above = block ? heads : [...heads, ...children.filter((c) => !holdsCases(c))]
    for (const child of children) if (holdsCases(child)) walk(child, shared, above)
  }
  walk(file, new Set(), [])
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
 * The exports of a carried test helper that read something the base does not
 * have: name -> what is missing. The name '*' means the file reads it as soon as
 * it is imported (a hook, a top-level call).
 */
function brokenExports(module, read, seen = new Set([module.path])) {
  const missing = missingImports(module.path, module.source, read, seen)
  const file = parse(module.path, module.source)
  const helpers = declarations(file)
  const broken = new Map()
  const mark = (name, reads) => {
    for (const used of through(reads, helpers)) {
      const why = missing.get('*') ?? missing.get(used)
      if (why) return void broken.set(name, why)
    }
  }
  for (const statement of file.statements) {
    if (ts.isExportAssignment(statement)) mark('default', references(statement))
    else if (ts.isExportDeclaration(statement)) {
      const clause = statement.exportClause
      const elements = clause && ts.isNamedExports(clause) ? clause.elements : undefined
      const specifier = statement.moduleSpecifier
      if (!specifier) {
        for (const e of elements ?? [])
          mark(e.name.text, new Set([(e.propertyName ?? e.name).text]))
        continue
      }
      // `export ... from`: ask the file it comes from.
      const text = /** @type {ts.StringLiteral} */ (specifier).text
      const path = localPath(text, module.path)
      const target = path === null ? null : resolveModule(path, read)
      if (!target || seen.has(target.path)) continue
      const helper = isTestSupport(target.path)
      const inner = helper ? brokenExports(target, read, new Set([...seen, target.path])) : null
      const names = exportsOf(target, read)
      if (!elements) for (const [name, why] of inner ?? []) broken.set(name, why)
      for (const e of elements ?? []) {
        const from = (e.propertyName ?? e.name).text
        const why =
          inner?.get(from) ??
          (names && !names.has(from) ? `the export '${from}' of '${text}'` : undefined)
        if (why) broken.set(e.name.text, why)
      }
    } else if (exported(statement)) {
      if (ts.isVariableStatement(statement))
        for (const declaration of statement.declarationList.declarations)
          for (const name of bound(declaration.name)) mark(name, references(declaration))
      else {
        const { name } = /** @type {ts.DeclarationStatement} */ (statement)
        const as = hasDefault(statement) ? 'default' : name?.getText()
        if (as) mark(as, references(statement))
      }
    } else if (runsForAll(statement, true)) mark('*', references(statement))
  }
  return broken
}

/**
 * The imports of a test that the base does not provide: local name -> what is
 * missing, '*' for all of the file. Reading such a name gives `undefined`, and an
 * assertion on it fails like a real one, so the failure message alone cannot
 * tell. A test helper is followed into: what it imports may be missing too.
 *
 * @param {string} path
 * @param {string} source
 * @param {(path: string) => string | null} read the base code with the head's test helpers
 * @param {Set<string>} [seen] helpers already being read
 */
export function missingImports(path, source, read, seen = new Set([path])) {
  const missing = new Map()
  for (const statement of parse(path, source).statements) {
    if (!ts.isImportDeclaration(statement)) continue
    const clause = statement.importClause
    if (clause?.phaseModifier === ts.SyntaxKind.TypeKeyword) continue
    const specifier = /** @type {ts.StringLiteral} */ (statement.moduleSpecifier).text
    const target = localPath(specifier, path)
    if (target === null) continue
    const wanted = []
    if (clause?.name) wanted.push({ local: clause.name.text, name: 'default' })
    const bindings = clause?.namedBindings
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
    const broken =
      module && isTestSupport(module.path) && !seen.has(module.path)
        ? brokenExports(module, read, new Set([...seen, module.path]))
        : new Map()
    if (broken.has('*')) missing.set('*', `${broken.get('*')} (on import of '${specifier}')`)
    for (const { local, name } of wanted) {
      if (!module) missing.set(local, `the file '${specifier}'`)
      else if (name && names && !names.has(name))
        missing.set(local, `the export '${name}' of '${specifier}'`)
      else {
        // A namespace gives the whole helper.
        const why = name ? broken.get(name) : broken.values().next().value
        if (why) missing.set(local, `${why} (through '${name ?? local}' of '${specifier}')`)
      }
    }
  }
  return missing
}

// Messages that can only mean code that is not there. A bare "x is not a
// function" is not one of them: the bug itself throws that too.
const MISSING =
  /Failed to resolve import|Cannot find (module|package)|ERR_MODULE_NOT_FOUND|does not provide an export named|export is defined on the .* mock|ENOENT|__vi(te_ssr)?_import_\d+__\.\w+\)? is not a (function|constructor)/

/** The message of a vitest failure without its stack. */
export function headline(message) {
  const text = message.split('\n    at ')[0].trim()
  // Vitest keeps the message of a timeout out of the stack it reports.
  return text === 'Error: STACK_TRACE_ERROR' ? 'Error: the test timed out' : text
}

/** `.resolves`, `.rejects` and `expect.poll` report a failed assertion as a plain Error. */
function isAssertion(message) {
  const [head, frame = ''] = message.split('\n    at ')
  if (/^(\w*AssertionError\b|Error: Snapshot .* mismatched)/.test(head)) return true
  // The first frame is vitest's own: the code under test did not throw this.
  return (
    // `expect.poll` gives that frame to a thrown "expected a number" too.
    /^Error: (expected .* to |promise (rejected|resolved) )/s.test(head) &&
    /node_modules\/(@vitest\/expect|vitest)\//.test(frame)
  )
}

// Assertions about something thrown: there the failure may still be a broken call.
const ABOUT_A_THROW =
  /to (not )?throw|promise rejected|^\w*Error: expected (TypeError|ReferenceError|\w*Error: |error to (be instance|match asymmetric)|a thrown error)/
// What the engine says in a TypeError or a ReferenceError, for where the class is not shown.
const ENGINE =
  /is not a function|is not a constructor|is not defined|is not iterable|Cannot (read|set) propert|Cannot access .* before initialization|Cannot destructure/

// Where a message shows the thrown thing itself.
const SHOWN = [
  /promise rejected "(.*)" instead of resolving/s,
  /an error but (.*) was thrown/s,
  // As the subject: `expected Error: a long messa… { status: … } to be null`.
  /^\w*Error: expected (\w*Error: .*?…(?:\(\d+\))?'?(?: \{.*?\}| \})?) (?:not )?to /s,
]

// Vitest cuts a long value and marks the cut with "…". What is left no longer
// tells a missing export or method from the bug.
const isCut = (head) =>
  SHOWN.some((pattern) => {
    const thrown = pattern.exec(head)?.[1] ?? ''
    return thrown.includes('…') && !/^['"]?AssertionError\b/.test(thrown)
  })

/** Whether the thrown thing an assertion is about is, or may be, a broken call. */
function brokenCall(head) {
  if (
    /(an error but|promise rejected|^\w*Error: expected) ['"]?(TypeError|ReferenceError)\b/.test(
      head,
    )
  )
    return true
  // `toThrow(x)` shows the message without its class, and cuts a long one.
  const got = /to throw error .* but got ['"](.*)['"]$/s.exec(head)?.[1]
  if (got !== undefined) return got.endsWith('…') || ENGINE.test(got)
  if (isCut(head)) return true
  // These do not show what was thrown at all.
  return /expected error to (be instance of|match asymmetric)|expected a thrown error to be/.test(
    head,
  )
}

/** 'assertion' is a proof; 'missing' and 'error' are not. */
export function classifyFailure(message) {
  const head = headline(message)
  if (!isAssertion(message)) return MISSING.test(head) ? 'missing' : 'error'
  if (!ABOUT_A_THROW.test(head)) return 'assertion'
  if (MISSING.test(head)) return 'missing'
  return brokenCall(head) ? 'error' : 'assertion'
}

/** An assertion on `undefined` may be about a value the base does not have yet. */
export const readThis = (detail) => /^\w*Error: expected undefined to /.test(detail)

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
 * diff touches its lines or those of its table. An untouched case is listed only when it, too, fails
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
    const changed =
      !before.has(name) ||
      (range !== undefined && [range.lines, ...range.table].some((at) => touches(hunks, at)))
    const at = (verdict, detail) => ({
      ...finding(result.line, name, verdict, detail),
      declaration: range?.lines[0],
    })
    if (result.status === 'failed')
      return [at('head-fails', headline(result.messages[0] ?? 'failed'))]
    const old = without.get(name)
    // A case whose lines are not known may read any of them.
    const absent =
      missing.get('*') ??
      (range
        ? [...missing].find(([local]) => range.names.has(local))?.[1]
        : [...missing.values()][0])
    const kind = old?.status === 'failed' ? classifyFailure(old.messages[0] ?? '') : null
    const message = headline(old?.messages[0] ?? '')
    if (!changed) return kind === 'assertion' && !absent ? [at('also-proven', message)] : []
    // A pass is a pass whatever the case reads; only a failure needs a reason.
    if (old?.status === 'passed') return [at('passes-on-base')]
    if (absent) return [at('unproven', `it uses ${absent}, which the base does not have`)]
    if (kind === 'assertion') return [at('proven', message)]
    if (kind === 'missing')
      return [at('unproven', `an import, file or export is not on the base: ${message}`)]
    if (kind === 'error')
      return [at('unproven', `it fails on something thrown (a new API or the bug): ${message}`)]
    const why = base?.failed && base.cases.length === 0 ? headline(base.message) : ''
    return [at('unproven', why ? `the file does not load: ${why}` : 'it did not run on the base')]
  })
  return fold(rows)
}

// With -t an untouched case is not what was asked about.
const catches = (finding, named) =>
  finding.verdict === 'proven' || (!named && finding.verdict === 'also-proven')

/**
 * The test files whose checked tests all pass without the fix. A file with an
 * unproven or a red test is not one: whether it catches the bug is not known.
 */
export function uncaught(findings, named = false) {
  const open = (f) => catches(f, named) || f.verdict === 'unproven' || f.verdict === 'head-fails'
  return [...new Set(findings.map((f) => f.file))].filter((file) => {
    const rows = findings.filter((f) => f.file === file)
    return rows.some((f) => f.verdict === 'passes-on-base') && !rows.some(open)
  })
}

/**
 * 0 every changed test file catches the bug; 1 one does not, or a test is red,
 * or there is no test; 2 nothing wrong, not proven. A test that passes without
 * the fix is a control and fails nothing, unless `strict`.
 */
export function exitCode({ findings, specs }, { strict = false, named = false } = {}) {
  const has = (verdict) => findings.some((f) => f.verdict === verdict)
  if (has('head-fails') || (strict && has('passes-on-base'))) return 1
  if (uncaught(findings, named).length) return 1
  if (has('unproven')) return 2
  if (findings.some((f) => catches(f, named))) return 0
  return specs.length ? 2 : 1
}

// Which config git reads is the caller's choice, not a hook's.
const KEPT = ['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_SYSTEM']

// Without the variables a git hook exports (FE-408), so `-C` picks the repository.
export const cleanEnv = () =>
  Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_') || KEPT.includes(key)),
  )

const git = (dir, ...args) =>
  execFileSync('git', ['-C', dir, ...args], {
    encoding: 'utf8',
    env: cleanEnv(),
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  })

/**
 * Remove the temporary worktree. git gets a process group of its own: a Ctrl-C
 * on the terminal must not stop the cleanup half way.
 */
function removeWorktree(root, tree) {
  return new Promise((resolve, reject) => {
    const child = spawn('git', ['-C', root, 'worktree', 'remove', '--force', tree], {
      env: cleanEnv(),
      detached: true,
      stdio: ['ignore', 'ignore', 'pipe'],
    })
    let error = ''
    child.stderr?.on('data', (data) => (error += data))
    child.on('error', reject)
    child.on('close', (status) =>
      status === 0 ? resolve(undefined) : reject(new Error(error.trim() || `exit ${status}`)),
    )
  })
}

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
 * @param {(message: string) => void} [options.warn]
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
  warn = console.warn,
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
  /**
   * @type {{ mergeBase: string, head: string, specs: string[], findings: Finding[], idle: string[] }}
   * `idle`: changed test files with no new or changed case.
   */
  const report = { mergeBase, head: headSha, specs, findings: [], idle: [] }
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
  // Untracked files of a run -- a written snapshot -- must not reach the next one.
  const clean = () => git(tree, 'clean', '-fdx', '--quiet', '-e', 'node_modules')
  git(root, 'worktree', 'add', '--quiet', '--detach', tree, mergeBase)
  try {
    await install(tree)
    // The tests as the base has them, to tell a new case from an old one.
    const original = await run(tests.filter((c) => c.status !== 'A').map((c) => c.from))
    clean()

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
    // A setup file runs for every test of its member, imported by none.
    for (const c of support.filter((s) => /\/test-setup[^/]*$/.test(s.path))) {
      const source = read(c.path)
      if (source === null) continue
      const why = brokenExports({ path: c.path, source }, read).get('*')
      if (!why) continue
      for (const p of paths.filter((p) => memberOf(p) === memberOf(c.path)))
        missing.get(p)?.set('*', `${why} (in the setup file)`)
    }

    git(tree, 'checkout', '--quiet', '--force', '--detach', headSha)
    clean()
    await install(tree)
    const fixed = await run(paths)

    for (const c of tests) {
      // A user's colour or external diff settings would hide the hunk headers.
      const flags = ['-U0', '-M', '--no-color', '--no-ext-diff']
      const diff = git(root, 'diff', ...flags, mergeBase, headSha, '--', c.from, c.path)
      const findings = judgeFile({
        file: c.path,
        head: fixed.get(c.path),
        base: without.get(c.path),
        original: original.get(c.from),
        source: sources.get(c.path) ?? '',
        hunks: parseHunks(diff),
        missing: missing.get(c.path) ?? new Map(),
        names,
      })
      if (findings.length) report.findings.push(...findings)
      else report.idle.push(c.path)
    }
    return report
  } finally {
    // A failed cleanup is told, and does not replace the error of the run.
    await removeWorktree(root, tree).catch((error) =>
      warn(
        `test-proof: the temporary worktree is left (${error.message}). Remove it with:\n` +
          `  git -C ${root} worktree remove --force --force ${tree}`,
      ),
    )
  }
}
