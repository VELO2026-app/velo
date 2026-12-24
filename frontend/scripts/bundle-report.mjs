// Bundle report (FE-157 stage 0.2): the size facts of a built dist/.
//
// Run AFTER `vite build` (or `pnpm build`). Prints:
//   - the startup app chunk (assets/app-*.js): raw and gzip;
//   - the startup JS (the entry, its modulepreloads, their static imports);
//   - total JS and CSS (and JS without the lazy call libraries);
//   - the PWA precache: entry count and bytes (parsed from dist/sw.js);
//   - the 15 largest files of dist/.
//
// Every gzip number is taken after the hashes in chunk names are replaced by
// one constant (FE-434, scripts/lib/chunk-names.mjs): a CSS edit renames a
// chunk, and gzip packs the startup chunk by up to ~100 B differently with the
// same code. The result is the size of the code, lower than the download by
// the cost of the names (~4.5 kB, 4528 B on the core build at BE-314); `gzipBuilt` in --json (and "as built" in the
// report) is the gzip of the files as they are. Raw bytes and the precache are
// not affected.
//
// Usage (from frontend/):
//   node scripts/bundle-report.mjs                 human-readable report
//   node scripts/bundle-report.mjs --json          the same facts as JSON (CI)
//   node scripts/bundle-report.mjs --dist <dir>    report another output dir
//   node scripts/bundle-report.mjs --modules       per-chunk module dump, see below
//   node scripts/bundle-report.mjs --budget [file] size gate, see below
//
// --budget compares the built dist/ with bundle-budget.json (default:
// frontend/bundle-budget.json). Rules live in scripts/lib/bundle-budget.mjs,
// policy and the agent rule in docs/agents/bundle.md (FE-183). Exit code 1 when
//   - a size is above the ceiling (hard limit, no tolerance), or
//   - a size is more than 2% above the floating budget, or
//   - a size is more than 2% below it (the failure prints the value to lower
//     the budget to, so a saving is locked in the same PR), or
//   - the hashes in chunk names cost more than NAME_COST_LIMIT (the ceiling no
//     longer covers the download, see the measure above).
// It prints a markdown table (delta against the budget and against the base
// branch build) and appends it to $GITHUB_STEP_SUMMARY when that is set (CI).
// --base <file> reads the base build sizes ({entryGzip, precacheBytes}) for the
// "vs base" column (a file taken with another measure, e.g. before FE-434, has
// no matching `measure` and is skipped); --save-sizes <file> writes this
// build's sizes in that shape (CI keeps them from the pushes to the base
// branch). Raising the budget needs
// the `bundle-growth` label, raising the ceiling `bundle-ceiling`: the
// bundle-budget-guard CI job checks the labels, no build needed.
//
// --modules runs its OWN production build into a temporary outDir (dist/ is
// left untouched on the core build; with a skin in public/skin/ the
// config's skinAssetSpill still copies the skin assets into frontend/dist/,
// its path is fixed there) with vite.config.ts unchanged: the config file is loaded as
// is, and an inline config (Vite's JS API merges it over the file) adds one
// generateBundle plugin that records chunk -> modules[renderedLength], plus
// the temporary outDir. No extra dependency. It answers "is X still in the
// startup set": the startup set is every initial entry chunk plus the app
// chunk (main.ts imports app.ts dynamically) and their static imports,
// transitively. Options:
//   --find <regex>   list every chunk holding a matching module id
//                    (e.g. --find luxon, --find 'locales/ru/master')
//   --top <n>        modules listed for the startup set (default 40)
//   --keep           keep the temporary directory (its modules.json path is printed)
// With --json, --modules prints the whole dump as JSON instead.
import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import { assertBudgetShape, budgetFor, checkBudget } from './lib/bundle-budget.mjs'
import { createNameNormalizer } from './lib/chunk-names.mjs'

const frontendDir = fileURLToPath(new URL('..', import.meta.url))

/**
 * How the gzip numbers are taken. Saved with --save-sizes; a --base file of
 * another measure (an older run kept in the CI cache, taken with the names as
 * built) is not compared: it is ~4.3 kB higher for the same code.
 */
const MEASURE = 'chunk-names-constant'

/** Return the value after `--name`, or undefined when the flag is absent. */
function flagValue(argv, name) {
  const at = argv.indexOf(name)
  return at === -1 ? undefined : argv[at + 1]
}

/** Format bytes in Vite's own unit (kB = 1000 bytes) so numbers match the build log. */
function kb(bytes) {
  return `${(bytes / 1000).toFixed(2)} kB`
}

/** List every file under `dir` with its size, paths relative to `dir` in POSIX form. */
function walkFiles(dir) {
  const out = []
  const visit = (abs) => {
    for (const name of readdirSync(abs)) {
      const path = join(abs, name)
      const st = statSync(path)
      if (st.isDirectory()) visit(path)
      else out.push({ file: relative(dir, path).split(sep).join('/'), bytes: st.size })
    }
  }
  visit(dir)
  return out
}

/**
 * gzip of one file's bytes: `gzip` after the chunk-name hashes are replaced
 * (the measure, FE-434), `gzipBuilt` as the file is shipped.
 */
function gzipOf(buf, normalize) {
  return { gzip: gzipSync(normalize(buf)).length, gzipBuilt: gzipSync(buf).length }
}

/** Sum raw and gzip bytes of the given dist-relative files. */
function sumSizes(distDir, files, normalize) {
  let bytes = 0
  let gzip = 0
  let gzipBuilt = 0
  for (const file of files) {
    const buf = readFileSync(join(distDir, file))
    bytes += buf.length
    const g = gzipOf(buf, normalize)
    gzip += g.gzip
    gzipBuilt += g.gzipBuilt
  }
  return { files: files.length, bytes, gzip, gzipBuilt }
}

/**
 * Read the precache manifest that vite-plugin-pwa (generateSW) inlines into
 * sw.js as `precacheAndRoute([{url:"...",revision:...}, ...])`.
 *
 * @returns The entry count and bytes, or null when dist/ has no sw.js.
 */
function precacheOf(distDir) {
  const swPath = join(distDir, 'sw.js')
  if (!existsSync(swPath)) return null
  const sw = readFileSync(swPath, 'utf8')
  const list = sw.match(/precacheAndRoute\(\s*\[([\s\S]*?)\]\s*[,)]/)
  if (!list) throw new Error('bundle-report: no precacheAndRoute([...]) list in sw.js')
  // Unique URLs: the browser downloads each URL once -- counting a repeat
  // would bill the budget for bytes no device fetches. A repeat itself is
  // build-matrix's failure (FE-493).
  const urls = [...new Set([...list[1].matchAll(/url:\s*"([^"]+)"/g)].map((m) => m[1]))]
  let bytes = 0
  const missing = []
  for (const url of urls) {
    const path = join(distDir, url)
    if (existsSync(path)) bytes += statSync(path).size
    else missing.push(url)
  }
  return { entries: urls.length, bytes, missing }
}

/** Static import edges of a built chunk: `from"./x.js"` and bare `import"./x.js"`. */
const STATIC_EDGE = /(?:from|import)\s*["']\.\/([^"']+\.js)["']/g

/**
 * The JS of the first open (FE-169): the files index.html loads (the entry
 * script, the modulepreloads) and their static imports, transitively.
 * Dynamic import() edges are not followed -- those are lazy screens.
 */
function startupJs(distDir) {
  const html = readFileSync(join(distDir, 'index.html'), 'utf8')
  /** @type {Set<string>} */
  const seen = new Set()
  /** @type {string[]} */
  const queue = [...html.matchAll(/(?:src|href)="\/(assets\/[^"]+\.js)"/g)].map((m) => m[1] ?? '')
  for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
    if (seen.has(file) || !existsSync(join(distDir, file))) continue
    seen.add(file)
    for (const m of readFileSync(join(distDir, file), 'utf8').matchAll(STATIC_EDGE)) {
      queue.push(`assets/${m[1]}`)
    }
  }
  return [...seen].sort()
}

/** Collect the size facts of a built dist/ directory. */
function report(distDir) {
  if (!existsSync(join(distDir, 'index.html'))) {
    throw new Error(`bundle-report: ${distDir} has no index.html -- run the build first`)
  }
  const files = walkFiles(distDir)
  const assets = files.map((f) => f.file).filter((f) => f.startsWith('assets/'))
  const js = assets.filter((f) => f.endsWith('.js'))
  const css = assets.filter((f) => f.endsWith('.css'))
  const appChunks = js.filter((f) => /^assets\/app-[\w-]+\.js$/.test(f))
  if (appChunks.length !== 1) {
    throw new Error(`bundle-report: expected one assets/app-*.js, found ${appChunks.length}`)
  }
  const appFile = appChunks[0]
  const appBuf = readFileSync(join(distDir, appFile))
  // Vite hashes what it emits into assets/; public files keep their names (a
  // `master-verdict-approved.svg` is not a hash).
  const normalize = createNameNormalizer(assets)
  return {
    dist: distDir,
    entry: { file: appFile, bytes: appBuf.length, ...gzipOf(appBuf, normalize) },
    js: sumSizes(distDir, js, normalize),
    jsWithoutCalls: sumSizes(
      distDir,
      js.filter((f) => !/^assets\/call-/.test(f)),
      normalize,
    ),
    css: sumSizes(distDir, css, normalize),
    startup: sumSizes(distDir, startupJs(distDir), normalize),
    precache: precacheOf(distDir),
    top: [...files].sort((a, b) => b.bytes - a.bytes).slice(0, 15),
  }
}

/** "gzip 134.72 kB (as built 138.98 kB)": the measure, then the files as shipped. */
function gzipText(sizes) {
  return `gzip ${kb(sizes.gzip)} (as built ${kb(sizes.gzipBuilt)})`
}

/** Print the report for humans. */
function printReport(r) {
  const line = (label, v) => console.log(`${label.padEnd(24)}${v}`)
  console.log(`bundle-report: ${relative(process.cwd(), r.dist) || '.'}`)
  console.log('gzip: chunk-name hashes replaced by a constant; "as built" = the files as shipped')
  line('app chunk', `${r.entry.file}  ${kb(r.entry.bytes)} | ${gzipText(r.entry)}`)
  line('JS total', `${r.js.files} files  ${kb(r.js.bytes)} | ${gzipText(r.js)}`)
  line(
    'JS without call libs',
    `${r.jsWithoutCalls.files} files  ${kb(r.jsWithoutCalls.bytes)} | ${gzipText(r.jsWithoutCalls)}`,
  )
  line('CSS total', `${r.css.files} files  ${kb(r.css.bytes)} | ${gzipText(r.css)}`)
  line('startup JS', `${r.startup.files} files  ${kb(r.startup.bytes)} | ${gzipText(r.startup)}`)
  if (r.precache) {
    line('precache', `${r.precache.entries} entries  ${kb(r.precache.bytes)}`)
    if (r.precache.missing.length) {
      line('precache (not in dist)', r.precache.missing.join(', '))
    }
  } else {
    line('precache', 'no sw.js in dist/')
  }
  console.log('top 15 files:')
  for (const f of r.top) console.log(`  ${kb(f.bytes).padStart(12)}  ${f.file}`)
}

/**
 * Collapse a module id to a readable group: the npm package for
 * node_modules, the path relative to frontend/ (or to the repository root
 * for workspace packages such as packages/velo-ui) otherwise.
 */
function moduleLabel(id) {
  const clean = id.replace(/^\0/, '').replace(/\?.*$/, '').split(sep).join('/')
  const nm = clean.lastIndexOf('node_modules/')
  if (nm !== -1) {
    const rest = clean.slice(nm + 'node_modules/'.length).split('/')
    return `npm:${rest[0].startsWith('@') ? `${rest[0]}/${rest[1]}` : rest[0]}`
  }
  const rel = relative(frontendDir, clean).split(sep).join('/')
  if (!rel.startsWith('..')) return rel
  const repoRel = relative(join(frontendDir, '..'), clean).split(sep).join('/')
  return repoRel.startsWith('..') ? clean : repoRel
}

/** Run a production build into a temporary outDir and dump the chunk graph. */
async function dumpModules() {
  const { build } = await import('vite')
  const tmp = mkdtempSync(join(tmpdir(), 'velo-bundle-report-'))
  const outDir = join(tmp, 'dist')
  const chunks = []
  await build({
    root: frontendDir,
    configFile: join(frontendDir, 'vite.config.ts'),
    logLevel: 'warn',
    build: { outDir, emptyOutDir: true },
    plugins: [
      {
        name: 'velo-bundle-report-modules',
        apply: 'build',
        generateBundle(_options, bundle) {
          for (const out of Object.values(bundle)) {
            if (out.type !== 'chunk') continue
            chunks.push({
              file: out.fileName,
              isEntry: out.isEntry,
              isDynamicEntry: out.isDynamicEntry,
              facadeModuleId: out.facadeModuleId,
              imports: out.imports,
              modules: Object.fromEntries(
                Object.entries(out.modules).map(([id, m]) => [id, m.renderedLength]),
              ),
            })
          }
        },
      },
    ],
  })
  writeFileSync(join(tmp, 'modules.json'), JSON.stringify(chunks, null, 2))
  return { tmp, chunks }
}

/** The chunks loaded on start: initial entries + the app chunk, with static imports. */
function startupSet(chunks) {
  const byFile = new Map(chunks.map((c) => [c.file, c]))
  // The dynamic entry of app.ts: the chunk holding it, or (Vite 8, FE-169)
  // the facade chunk that imports the 'app' group chunk.
  const isApp = (id) => id?.endsWith('/src/app.ts') ?? false
  const roots = chunks.filter(
    (c) =>
      c.isEntry ||
      (c.isDynamicEntry && (isApp(c.facadeModuleId) || Object.keys(c.modules).some(isApp))),
  )
  const seen = new Set()
  const visit = (file) => {
    if (seen.has(file)) return
    const chunk = byFile.get(file)
    if (!chunk) return
    seen.add(file)
    for (const dep of chunk.imports) visit(dep)
  }
  for (const root of roots) visit(root.file)
  return [...seen].map((f) => byFile.get(f))
}

/** Print the startup set grouped by package / source file, and --find hits. */
function printModules(chunks, { find, top }) {
  const startup = startupSet(chunks)
  console.log(`startup set: ${startup.map((c) => c.file).join(', ')}`)
  const groups = new Map()
  let total = 0
  for (const chunk of startup) {
    for (const [id, len] of Object.entries(chunk.modules)) {
      const label = moduleLabel(id)
      groups.set(label, (groups.get(label) ?? 0) + len)
      total += len
    }
  }
  console.log(`startup modules (rendered, pre-minify sum ${kb(total)}), top ${top}:`)
  for (const [label, len] of [...groups].sort((a, b) => b[1] - a[1]).slice(0, top)) {
    console.log(`  ${kb(len).padStart(12)}  ${label}`)
  }
  if (!find) return
  const re = new RegExp(find)
  const startupFiles = new Set(startup.map((c) => c.file))
  let hits = 0
  console.log(`--find ${find}:`)
  for (const chunk of chunks) {
    const matched = Object.entries(chunk.modules).filter(([id]) => re.test(id))
    if (!matched.length) continue
    hits += matched.length
    const sum = matched.reduce((acc, [, len]) => acc + len, 0)
    const tag = startupFiles.has(chunk.file) ? 'STARTUP' : 'lazy'
    console.log(`  [${tag}] ${chunk.file}: ${matched.length} modules, ${kb(sum)}`)
  }
  if (!hits) console.log('  no module matches')
}

const argv = process.argv.slice(2)
const asJson = argv.includes('--json')

if (argv.includes('--modules')) {
  const { tmp, chunks } = await dumpModules()
  if (asJson) {
    console.log(JSON.stringify(chunks))
  } else {
    printModules(chunks, {
      find: flagValue(argv, '--find'),
      top: Number(flagValue(argv, '--top') ?? 40),
    })
  }
  if (argv.includes('--keep')) console.error(`modules dump kept: ${join(tmp, 'modules.json')}`)
  else rmSync(tmp, { recursive: true, force: true })
} else {
  const distDir = flagValue(argv, '--dist') ?? join(frontendDir, 'dist')
  const r = report(distDir)
  if (argv.includes('--budget')) {
    const next = argv[argv.indexOf('--budget') + 1]
    const budgetPath =
      next && !next.startsWith('--') ? next : join(frontendDir, 'bundle-budget.json')
    const budget = JSON.parse(readFileSync(budgetPath, 'utf8'))
    assertBudgetShape(budget, budgetPath)
    const sizes = {
      entryGzip: r.entry.gzip,
      precacheBytes: r.precache ? r.precache.bytes : null,
      startupGzip: r.startup.gzip,
    }
    const basePath = flagValue(argv, '--base')
    const baseSizes =
      basePath && existsSync(basePath) ? JSON.parse(readFileSync(basePath, 'utf8')) : null
    // A base taken with another measure is not comparable: the column says n/a.
    const base = baseSizes?.measure === MEASURE ? baseSizes : null
    // A build with a skin package writes dist/skin/report.json; a core
    // build prunes dist/skin/. The skinned line holds the production size (FE-230).
    const skinned = existsSync(join(distDir, 'skin', 'report.json'))
    // `built` is what the user downloads. The gate does not hold the size to
    // it (it moves with the hashes); it holds the cost of the names to
    // NAME_COST_LIMIT, which is what the ceiling leaves for them.
    const built = { entryGzip: r.entry.gzipBuilt, startupGzip: r.startup.gzipBuilt }
    const { md, failures } = checkBudget(
      sizes,
      budgetFor(budget, skinned),
      skinned ? null : base,
      built,
    )
    console.log(md)
    if (process.env.GITHUB_STEP_SUMMARY) {
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${md}\n`)
    }
    const savePath = flagValue(argv, '--save-sizes')
    if (savePath) writeFileSync(savePath, `${JSON.stringify({ ...sizes, measure: MEASURE })}\n`)
    if (failures.length) process.exit(1)
  } else if (asJson) console.log(JSON.stringify(r, null, 2))
  else printReport(r)
}
