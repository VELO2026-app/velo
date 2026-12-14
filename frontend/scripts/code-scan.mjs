// FE-441 -- dead code and duplicates of the frontend and packages/*.
//
//   pnpm scan:code [--out <dir>]        (from the repository root)
//
// Writes <dir>/report.md (default .tmp/code-scan, ignored by git) and prints its
// summary. A report, not a gate: findings leave the exit code at 0, a tool that
// fails to run does not. What knip reads and skips: knip.jsonc at the root.
// What jscpd reads and skips: JSCPD below (its config file takes no comments).
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const ROOT = fileURLToPath(new URL('../..', import.meta.url))

// Only sources are scanned, so e2e, build scripts and skin packages (deploy
// input, never committed) stay out without a pattern of their own.
const SCAN_DIRS = [
  'frontend/src',
  ...readdirSync(join(ROOT, 'packages'))
    .map((name) => `packages/${name}/src`)
    .filter((dir) => existsSync(join(ROOT, dir))),
]

const JSCPD = {
  // Below this jscpd reports mostly three-line CSS rules.
  minTokens: 70,
  minLines: 8,
  ignore: [
    // Tests repeat their arrange blocks on purpose, so do their helpers.
    '**/*.test.ts',
    '**/*.testing.ts',
    '**/*.fixture.ts',
    '**/testing.ts',
    '**/test-setup*.ts',
    // Generated from the backend's OpenAPI.
    '**/generated.ts',
    // Text catalogs repeat their keys in every language; skin input is not ours.
    '**/*.json',
    // Demo data: rows shaped like the API, repetitive by nature.
    '**/*Demo.ts',
    // SVG artwork.
    '**/components/icons/**',
    // The kit keeps its own document seam: the app may not import the kit's
    // internals, the kit may not import the app.
    '**/packages/velo-ui/src/platform/dom.ts',
  ],
}

/** Test hooks a production module exports on purpose, by naming convention. */
const TEST_HOOK = /^_|ForTests?$/

/** A line that declares what it exports; anything else passes a name on. */
const DECLARATION =
  /^\s*export\s+(declare\s+)?(default\s+)?(abstract\s+)?(async\s+)?(function|const|let|var|class|interface|enum|type\s+[A-Za-z_$])/

const DEPENDENCY_KINDS = [
  'dependencies',
  'devDependencies',
  'optionalPeerDependencies',
  'unlisted',
  'binaries',
  'unresolved',
]

const { values: args } = parseArgs({
  options: { out: { type: 'string', default: join(ROOT, '.tmp/code-scan') } },
})
const outDir = resolve(args.out)
mkdirSync(outDir, { recursive: true })

/** Runs a tool installed at the repository root; returns its stdout. */
function run(bin, argv) {
  const done = spawnSync(join(ROOT, 'node_modules/.bin', bin), argv, {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
  if (done.status !== 0) {
    throw new Error(`${bin} failed (${done.status}): ${done.error?.message ?? done.stderr}`)
  }
  return done.stdout
}

/** @typedef {{ file: string, name: string, line?: number }} Finding */

/** One knip pass as flat lists: { files: [{ file, name, line }], ... }. */
function knip(extra) {
  const out = run('knip', ['--reporter', 'json', '--no-exit-code', ...extra])
  /** @type {Record<string, Finding[]>} */
  const found = {}
  for (const issue of JSON.parse(out).issues) {
    for (const [kind, items] of Object.entries(issue)) {
      if (!Array.isArray(items)) continue
      found[kind] ??= []
      found[kind].push(...items.flat().map((item) => ({ ...item, file: issue.file })))
    }
  }
  return found
}

function jscpd() {
  const work = join(outDir, 'jscpd')
  mkdirSync(work, { recursive: true })
  const config = join(work, 'config.json')
  writeFileSync(config, JSON.stringify(JSCPD))
  run('jscpd', [...SCAN_DIRS, '-c', config, '-a', '-r', 'json', '-o', work, '--silent'])
  const report = JSON.parse(readFileSync(join(work, 'jscpd-report.json'), 'utf8'))
  rmSync(work, { recursive: true, force: true })
  return report
}

const sources = new Map()
/** Whether the finding sits on the declaration itself, not on a re-export. */
function declaredHere(/** @type {Finding} */ { file, line = 0 }) {
  if (!sources.has(file)) sources.set(file, readFileSync(join(ROOT, file), 'utf8').split('\n'))
  return DECLARATION.test(sources.get(file)[line - 1] ?? '')
}

/** `- file: name, name` lines, one per file. */
function byFile(items) {
  const names = new Map()
  for (const { file, name } of items) names.set(file, [...(names.get(file) ?? []), name])
  return [...names].map(([file, list]) => `- ${file}: ${list.join(', ')}`)
}

const key = (item) => `${item.file}#${item.name}`
/** What the second list has and the first does not. */
function added(first = [], second = []) {
  const known = new Set(first.map(key))
  return second.filter((item) => !known.has(key(item)))
}

const all = knip([])
const production = knip(['--production', '--include', 'files,exports,types'])
const clones = jscpd()

const files = (all.files ?? []).map((item) => `- ${item.name}`)
const dependencies = DEPENDENCY_KINDS.flatMap((kind) =>
  (all[kind] ?? []).map((item) => `- ${item.file}: ${item.name} (${kind})`),
)
const symbols = [...(all.exports ?? []), ...(all.types ?? [])]
const declared = symbols.filter(declaredHere)
const passedOn = symbols.filter((item) => !declaredHere(item))

const testOnlyFiles = added(all.files, production.files)
const testOnlyAll = added(
  [...symbols, ...(all.files ?? [])],
  [...(production.exports ?? []), ...(production.types ?? [])],
)
const testOnly = testOnlyAll.filter((item) => !TEST_HOOK.test(item.name))
const hooks = testOnlyAll.length - testOnly.length

const short = (path) => relative(ROOT, path)
const duplicates = [...clones.duplicates]
  .sort((a, b) => b.tokens - a.tokens)
  .map((clone) => {
    const [a, b] = [clone.firstFile, clone.secondFile]
    const where = (side) => `${short(side.name)}:${side.start}-${side.end}`
    return { format: clone.format, text: `- ${clone.lines} lines: ${where(a)} = ${where(b)}` }
  })
const formats = [...new Set(duplicates.map((clone) => clone.format))].sort()
const { total } = clones.statistics

const summary = [
  `| Finding | Count |`,
  `| --- | --- |`,
  `| Unused files | ${files.length} |`,
  `| Unused or missing dependencies | ${dependencies.length} |`,
  `| Unused exports and types, declared in place | ${declared.length} |`,
  `| Unused re-exports (barrels, API types) | ${passedOn.length} |`,
  `| Files only tests reach | ${testOnlyFiles.length} |`,
  `| Exports only tests use (without ${hooks} test hooks) | ${testOnly.length} |`,
  `| Duplicate blocks (${formats.map((f) => `${f} ${duplicates.filter((c) => c.format === f).length}`).join(', ')}) | ${duplicates.length} |`,
  `| Duplicated lines | ${total.duplicatedLines} of ${total.lines} (${total.percentage.toFixed(2)} %) |`,
].join('\n')

const section = (title, note, lines) =>
  `## ${title}\n\n${note}\n\n${lines.length ? lines.join('\n') : 'None.'}\n`

const report = [
  `# Dead code and duplicates`,
  summary,
  `A finding is a candidate, not a verdict. Before deleting: search the whole repository for the name (static and dynamic use), read its comment and \`git log\` for a decision to keep it. Icons, illustrations, kit components and barrels are the design inventory (frontend/design/component-map.md): removing one is the owner's call.`,
  section('Unused files', 'No import leads to them, tests included.', files),
  section('Dependencies', 'Per manifest.', dependencies),
  section('Unused exports, declared in place', 'Nothing imports the name.', byFile(declared)),
  section(
    'Unused re-exports',
    'A barrel or the API type module passes the name on and nobody takes it from there.',
    byFile(passedOn),
  ),
  section(
    'Reached only by tests',
    'The app does not use them; a test keeps them alive. Remove with their tests, or keep.',
    [...testOnlyFiles.map((item) => `- ${item.name} (whole file)`), ...byFile(testOnly)],
  ),
  ...formats.map((format) =>
    section(
      `Duplicates: ${format}`,
      `Largest first; at least ${JSCPD.minLines} lines and ${JSCPD.minTokens} tokens.`,
      duplicates.filter((clone) => clone.format === format).map((clone) => clone.text),
    ),
  ),
].join('\n\n')

const reportPath = join(outDir, 'report.md')
writeFileSync(reportPath, report)
console.log(`${summary}\n\nFull report: ${reportPath}`)
