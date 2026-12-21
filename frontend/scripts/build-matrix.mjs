// =============================================================================
// VELO Frontend -- build matrix, the whitelabel acceptance GATE
// (FE-114, F5.1; moved onto the machine's channel by FE-152, F5 rev.4)
// =============================================================================
// Builds a SKIN x EDITION matrix from the current working tree, through the
// same two inputs the deploy machine uses -- and nothing else:
//
//   edition   PRIMER_EDITION, resolved through editions.json at the repo
//             root (FE-130). VITE_FEATURES is stripped from the build env:
//             it is the local-dev channel, the machine never builds through
//             it.
//   skin      the package copied WHOLE into public/skin/ (the machine's
//             build context, FE-148), then gated by validate-skin on that
//             very directory. A rejected package aborts the matrix.
//
// The cells (not the full product -- tz-whitelabel §6, F5 rev.4):
//
//   golden x every edition of editions.json   (core, school, ...)
//   every skin x full     (the --skin list; velo carries no skins -- FE-131,
//                          partner skins live in their own repositories)
//
// After each `vite build` the dist facts are snapshotted. The GATE part
// (any FAIL = exit 1), all of it read from dist/:
//
//   a. identity: title + theme-color equal the cell's source of record --
//      the skin's brand record, or the core defaults (CORE_DISPLAY_NAME,
//      CORE_THEME_COLOR) for golden cells. "golden" names the cells WITHOUT a skin
//      package; since FE-230 that build is the neutral core, not VELO;
//   b. brand grep: a skin cell's bundle carries the skin's displayName, its
//      supportEmail when the package has one (FE-251), the path data of every
//      mood icon when it ships the set (FE-273), and every one of its token
//      declarations; a golden cell carries NO matrix skin's
//      displayName, supportEmail or mood icon, none of its distinctive declarations
//      (the ones variables.css does not already declare verbatim), and no
//      dist/skin/ copy of a package at all;
//   c. DCE: a module the cell's edition turns on has its chunks in dist, a
//      module it leaves off has NONE (tz-whitelabel §4: "a disabled module
//      leaves no chunks", F3 variant "a");
//   d. the dist asset COUNT is equal across all `full` cells (a skin
//      repaints, it never adds or removes chunks);
//   e. no cell carries a console demo (FE-353, FE-358, FE-270, FE-271): its
//      invented money figures, bookings, admins, journal and console fields
//      exist only in a build asked for with VITE_FINANCE_DEMO;
//   f. the service worker (FE-493): sw.js precaches no URL twice (two
//      revisions of one URL and workbox refuses the whole worker) and has no
//      navigation route to the app shell (a file such as /build-info.json
//      must be answered by the server).
//
// The pre-run public/skin/ is backed up and put back verbatim, then dist/ is
// rebuilt from it with the ambient env (what a plain `pnpm build` makes).
//
// Usage: node scripts/build-matrix.mjs [--skin <path>]... [--no-restore]
//          --skin        adds a skin package directory (repeatable): a package
//                        directory -- a broken one fails the matrix
//          --no-restore  skip the final rebuild (CI: dist/ is thrown away)
//          --cell <name> build and gate ONE cell (e.g. golden/core) -- CI
//                        fans the cells out as a job matrix. Invariant d
//                        spans cells, so it is checked after the fan-in
//                        (--check-assets); a lone cell cannot trip it.
//          --facts-out <file>  write the cell's asset facts as JSON
//          --list        print the cell names as a JSON array and exit
//                        (builds nothing; needs no node_modules)
//          --check-assets <dir>  fan-in: invariant d over every --facts-out
//                        file in <dir>
//        (or: pnpm build:matrix)
// evaluateMatrix() and planCells() are exported for the unit suite
// (src/platform/build-matrix.test.ts).
// =============================================================================

import { spawnSync } from 'node:child_process'
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { findBuildLogWarnings } from './lib/build-log-gate.mjs'
import {
  CORE_DISPLAY_NAME,
  CORE_THEME_COLOR,
  SKIN_ASSETS,
  loadSkinPackage,
  preloadedFonts,
  readGoldenTokens,
} from './lib/skin-package.mjs'

// Resolved lazily: under vitest import.meta.url is not file:// (the same
// reason passport-html tests anchor to process.cwd()), and the unit suite
// imports this module for the pure functions only.
const frontendDir = () => resolve(fileURLToPath(new URL('..', import.meta.url)))

/** Chunk-name probes per switchable module (§4): the route files a cut
 *  module would leave behind. Keys mirror FEATURE_NAMES (platform/
 *  features.ts) -- the unit suite pins the two lists together. */
export const MODULE_CHUNKS = {
  ai: [/AiSummary/, /AiConnections/],
}

/** Strings only the finance demos carry (src/components/console/finance/
 *  financeReportsDemo.ts, financeAccrualsDemo.ts, financeInvoicesDemo.ts,
 *  FE-353), one per module: invented money must never be in a build the matrix
 *  makes. A content probe, not a chunk name -- a static import would fold a
 *  demo into another chunk. */
export const FINANCE_DEMO_MARKERS = ['demo-finance:', 'demo-master-', 'demo-company-']

/** The same probe for the invented cancelled bookings of a practice
 *  (src/components/console/content/practiceCancellationsDemo.ts and
 *  CancelledBookings.vue, FE-271). FE-358 guarded it by accident with the
 *  prefix of its own outcomes demo; that demo is gone, the probe stays. */
export const CANCELLATIONS_DEMO_MARKER = 'demo-booking-cancelled'

/** The same probe for the money blocks of the dashboard, carried by each of
 *  them (MarginTile, DirectionsCard, TopMastersCard in
 *  src/components/console/overview, FE-371): any one of them in a normal build
 *  fails. */
export const DASHBOARD_DEMO_MARKER = 'demo-dashboard-money'

/** The same probe for the invented prices and companies demo
 *  (src/components/console/finance/financeCompaniesDemo.ts, FE-356). */
export const COMPANIES_DEMO_MARKER = 'demo-price:'

/** The same probe for the console demos of the fields without an API
 *  (DEMO_EXTRA, src/components/console/demo/demoData.ts, FE-271). */
export const EXTRAS_DEMO_MARKER = 'demo-extra-'

/** The same probe for the invented admin team and journal of the roles demo
 *  (src/components/console/settings/adminAccessDemo.ts, FE-270). */
export const ADMIN_DEMO_MARKER = 'demo-admin-'

/** The same probe for the invented price and reviews of a practice and the
 *  pieces that show them (src/components/console/content/
 *  practiceExtrasDemo.ts, PracticesCalendar.vue, PracticeReviewsPanel.vue;
 *  FE-370). */
export const PRACTICE_DEMO_MARKER = 'demo-practice:'

/** The same probe for the invented held payment facts of the finance demo
 *  (src/components/console/finance/financeHeldDemo.ts, FE-392). */
export const HELD_DEMO_MARKER = 'demo-velpay:'

/** The edition every skin cell is built at: `full` while editions.json has
 *  it, and the one edition there is once the file holds a single one
 *  (BE-182 left `ai`) -- a skin repaints the whole product, whatever the
 *  product is called. */
const SKIN_EDITION = 'full'
export function skinEditionOf(editions) {
  const names = Object.keys(editions.editions)
  return names.length === 1 ? names[0] : SKIN_EDITION
}

/** The cells: golden x every edition, every skin x full. `skins` are
 *  { label, source } pairs; `editions` is the parsed editions.json. Each
 *  cell carries the module set its edition turns on (names outside
 *  MODULE_CHUNKS are ignored -- the backend's list is a superset, the same
 *  rule platform/features.ts applies). */
export function planCells(editions, skins) {
  const modulesOf = (edition) => {
    const entry = editions.editions[edition]
    if (!entry) {
      throw new Error(
        `edition "${edition}" is not in editions.json (known: ${Object.keys(editions.editions).join(', ')})`,
      )
    }
    return Object.fromEntries(
      Object.keys(MODULE_CHUNKS).map((name) => [name, entry.modules.includes(name)]),
    )
  }
  const labels = skins.map((s) => s.label)
  const dup = labels.find((label, i) => labels.indexOf(label) !== i)
  if (dup !== undefined)
    throw new Error(`two skins share the label "${dup}" -- their cells would overwrite each other`)
  const skinEdition = skinEditionOf(editions)
  return [
    ...Object.keys(editions.editions).map((edition) => ({
      name: `golden/${edition}`,
      skin: null,
      edition,
      modules: modulesOf(edition),
    })),
    ...skins.map((skin) => ({
      name: `${skin.label}/${skinEdition}`,
      skin,
      edition: skinEdition,
      modules: modulesOf(skinEdition),
    })),
  ]
}

// -- the brand/token grep helpers ---------------------------------------------

/** One CSS declaration value in a comparable shape: the minifier drops
 *  spaces, leading zeros and may swap quote style; case is irrelevant. */
export function normalizeDecl(decl) {
  return decl
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/'/g, '"')
    .replace(/([^0-9])0\./g, '$1.')
}

/** The custom-property declarations of a CSS text, normalized. */
export function tokenDecls(css) {
  const flat = css.replace(/\/\*[\s\S]*?\*\//g, '')
  return [...flat.matchAll(/(--[a-zA-Z0-9-]+)\s*:\s*([^;}]+)[;}]/g)].map((m) =>
    normalizeDecl(`${m[1]}:${m[2]}`),
  )
}

/** Does the normalized dist CSS carry the WHOLE declaration `decl`? The
 *  value must end where the declaration ends (`;`, `}` or the end of the
 *  text) -- `--velo-radius:1` is not satisfied by `--velo-radius:12px`. The
 *  name must start a declaration too (`{`, `;` or the start). */
export function cssHasDecl(css, decl) {
  for (let i = css.indexOf(decl); i !== -1; i = css.indexOf(decl, i + 1)) {
    const before = i === 0 ? '' : css[i - 1]
    const after = css[i + decl.length] ?? ''
    if (
      (before === '' || before === '{' || before === ';') &&
      (after === '' || after === ';' || after === '}')
    )
      return true
  }
  return false
}

/** The bundle text with the JS string escapes a minifier emits decoded
 *  (\uXXXX, \u{X}, \xXX, \n, \t, \r), so a name next to a line break or
 *  written as escapes reads as plain text. Pure. */
export function unescapeBundle(bundle) {
  return bundle.replace(
    /\\(?:u\{([0-9a-fA-F]+)\}|u([0-9a-fA-F]{4})|x([0-9a-fA-F]{2})|([ntr]))/g,
    (_, cp, u4, x2, ch) =>
      ch !== undefined
        ? { n: '\n', t: '\t', r: '\r' }[ch]
        : String.fromCodePoint(parseInt(cp ?? u4 ?? x2, 16)),
  )
}

/** A letter or digit of any script, `_` or `-`: an identifier character. */
const WORD = String.raw`[\p{L}\p{N}_\-]`
/** The same plus `$` (a template-literal hole: `velo:${source}`). */
const IDENT = String.raw`[\p{L}\p{N}_$\-]`

/** Does the bundle text carry `text` as a word, in any case (the escapes
 *  decoded first)? A word, so the name is found inside a message ("Support
 *  Goodo", "Hi!\nGoodo", "«Goodo.»", "...Goodo") and a name like "Velo Pro"
 *  is told from the core's own identifiers: an identifier character next to
 *  it, or `.`/`:`/`/`/`@` joining it to one, makes it part of an identifier
 *  (--velo-primary, the velo:* storage keys and log tags, support@velo.app).
 *  Pure. */
export function bundleHas(bundle, text) {
  const name = text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(?<!${WORD}|${WORD}[.:/@])${name}(?!${WORD}|[.:/@]${IDENT})`, 'iu').test(
    unescapeBundle(bundle),
  )
}

/** The declarations of a skin cell the dist CSS lacks. A declaration the
 *  core's variables.css already makes verbatim (a brand that keeps a core
 *  value) is merged by the CSS minifier: nothing to find. Pure. */
export function missingTokens(decls, css, goldenDecls) {
  return decls.filter((d) => !goldenDecls.has(d) && !cssHasDecl(css, d))
}

/** Does the bundle carry the support address? An address is a closed
 *  alphabet (the engine's SUPPORT_EMAIL), so a plain substring of the
 *  decoded bundle is enough. Pure. */
export function bundleHasEmail(bundle, email) {
  return unescapeBundle(bundle).toLowerCase().includes(email.toLowerCase())
}

/** @typedef {import('./lib/skin-package.mjs').MoodSvgNode} MoodSvgNode */
/** The mood icons of a package by key (the engine's trees).
 *  @typedef {Record<string, MoodSvgNode>} MoodSet */

/** Every path data string of an icon tree, in drawing order.
 *  @param {MoodSvgNode} node
 *  @returns {string[]} */
function pathData(node) {
  return [...(node.attrs?.d ? [node.attrs.d] : []), ...(node.children ?? []).flatMap(pathData)]
}

/**
 * The literals that tell the icons of a set apart in a bundle: per icon, its
 * longest path data that no OTHER icon of the set carries. Two icons can share
 * a path (the glow of one size), so "the first path" would not tell them
 * apart; an icon with no path of its own is told by all of its paths. Pure.
 *
 * @param {MoodSet} set
 * @returns {Record<string, string[]>}
 */
export function moodProbes(set) {
  /** @type {Array<[string, string[]]>} */
  const own = Object.entries(set).map(([key, tree]) => [key, pathData(tree)])
  return Object.fromEntries(
    own.map(([key, paths]) => {
      const others = new Set(own.filter(([other]) => other !== key).flatMap(([, d]) => d))
      const [longest] = paths.filter((d) => !others.has(d)).sort((a, b) => b.length - a.length)
      return [key, longest === undefined ? paths : [longest]]
    }),
  )
}

/** Which icons of the set the bundle carries, in key order.
 *  @param {string} bundle
 *  @param {MoodSet} set
 *  @returns {boolean[]} */
function carriedMoodIcons(bundle, set) {
  const text = unescapeBundle(bundle)
  return Object.values(moodProbes(set)).map(
    (probes) => probes.length > 0 && probes.every((d) => text.includes(d)),
  )
}

/** Does the bundle carry EVERY icon of the mood set? Pure.
 *  @param {string} bundle
 *  @param {MoodSet} set
 *  @returns {boolean} */
export function bundleHasAllMoodIcons(bundle, set) {
  return carriedMoodIcons(bundle, set).every(Boolean)
}

/** Does the bundle carry at least ONE icon of the mood set? Pure.
 *  @param {string} bundle
 *  @param {MoodSet} set
 *  @returns {boolean} */
export function bundleHasAnyMoodIcon(bundle, set) {
  return carriedMoodIcons(bundle, set).some(Boolean)
}

/** What of one skin leaked into a core (skinless) build, as labels for
 *  facts.leaked: its name as a bundle literal or the tab title, its support
 *  address (FE-251), its mood icons (FE-273), and its distinctive token
 *  declarations. A brand named like the core's own word
 *  (CORE_DISPLAY_NAME) cannot be told from the core by its name, so its name
 *  is not probed. Pure. */
export function skinLeaks({
  label,
  brand,
  decls,
  js,
  html,
  css,
  goldenDecls,
  coreName,
  moodIcons = /** @type {MoodSet | null} */ (null),
}) {
  const leaked = []
  const title = html.match(/<title>([^<]*)<\/title>/)?.[1]
  if (
    brand.displayName !== coreName &&
    (bundleHas(js, brand.displayName) || title === brand.displayName)
  )
    leaked.push(`${label} displayName`)
  if (brand.supportEmail && bundleHasEmail(js, brand.supportEmail))
    leaked.push(`${label} supportEmail`)
  if (moodIcons !== null && bundleHasAnyMoodIcon(js, moodIcons)) leaked.push(`${label} moodIcons`)
  const foreign = decls.filter((d) => !goldenDecls.has(d) && cssHasDecl(css, d))
  if (foreign.length > 0) leaked.push(`${label} tokens (${foreign.join(', ')})`)
  return leaked
}

/** What the gate reads from a built sw.js (generateSW inlines the precache
 *  as `precacheAndRoute([{url:"...",revision:...}, ...])`): the URLs listed
 *  more than once, and whether a navigation route answers with the shell.
 *  Throws when there is no precache list to read. Pure. */
export function serviceWorkerFacts(sw) {
  const list = sw.match(/precacheAndRoute\(\s*\[([\s\S]*?)\]\s*[,)]/)
  if (!list) throw new Error('sw.js: no precacheAndRoute([...]) list')
  const urls = [...list[1].matchAll(/url:\s*"([^"]+)"/g)].map((m) => m[1])
  return {
    swRepeats: [...new Set(urls.filter((url, i) => urls.indexOf(url) !== i))],
    swShellFallback: /\bNavigationRoute\b/.test(sw),
  }
}

// -- the gate -----------------------------------------------------------------

/** The gate: dist facts vs every cell's source of record. Pure -- the unit
 *  suite pins every FAIL branch. `cells` come from planCells(); `facts` and
 *  `expected` are keyed by cell name.
 *
 *  facts[cell]    { title, theme, assets, chunks: { <module>: [files] },
 *                   brandMissing: bool,       (skin cells)
 *                   supportEmailMissing: bool, (skin cells, FE-251)
 *                   moodIconsMissing: bool,   (skin cells, FE-273)
 *                   tokensMissing: [decl],    (skin cells)
 *                   layout: [problem],        (skin cells: asset spill,
 *                                              dist/skin prune, fonts)
 *                   swRepeats: [url],         (FE-493, serviceWorkerFacts)
 *                   swShellFallback: bool,
 *                   leaked: [what] }          (golden cells)
 *  expected[cell] { title, theme } */
export function evaluateMatrix({ cells, facts, expected }) {
  const fails = []
  for (const cell of cells) {
    const f = facts[cell.name]
    if (!f) {
      fails.push(`${cell.name}: no dist facts -- the cell never built`)
      continue
    }
    const e = expected[cell.name]

    // a. identity
    if (f.title !== e.title)
      fails.push(`${cell.name}: dist title "${f.title}" != expected "${e.title}" (brand source)`)
    if (f.theme !== e.theme)
      fails.push(`${cell.name}: dist theme-color "${f.theme}" != expected "${e.theme}"`)

    // b. brand grep
    if (cell.skin) {
      if (f.brandMissing)
        fails.push(`${cell.name}: the skin's displayName "${e.title}" is not in the JS bundle`)
      if (f.supportEmailMissing)
        fails.push(`${cell.name}: the skin's supportEmail is not in the JS bundle`)
      if (f.moodIconsMissing)
        fails.push(`${cell.name}: the skin's mood icons are not in the JS bundle`)
      if ((f.tokensMissing ?? []).length > 0)
        fails.push(
          `${cell.name}: skin token declarations missing from dist CSS: ${f.tokensMissing.join(', ')}`,
        )
      for (const problem of f.layout ?? []) fails.push(`${cell.name}: ${problem}`)
    } else if ((f.leaked ?? []).length > 0) {
      fails.push(`${cell.name}: skin leaked into a core build: ${f.leaked.join(', ')}`)
    }

    if (f.demo) fails.push(`${cell.name}: the finance demo figures are in a normal build`)

    // f. the service worker (FE-493)
    if ((f.swRepeats ?? []).length > 0)
      fails.push(
        `${cell.name}: sw.js precaches a URL twice (${f.swRepeats.join(', ')}) -- with two revisions the worker does nothing`,
      )
    if (f.swShellFallback)
      fails.push(
        `${cell.name}: sw.js answers navigations with the app shell -- /build-info.json would show the 404 screen`,
      )

    // c. DCE per module
    for (const [module, on] of Object.entries(cell.modules)) {
      const survivors = f.chunks?.[module] ?? []
      if (on && survivors.length === 0)
        fails.push(
          `${cell.name}: ${module} chunks missing -- edition "${cell.edition}" turns it on`,
        )
      if (!on && survivors.length > 0)
        fails.push(
          `${cell.name}: chunks of the DISABLED ${module} module survived the cut: ${survivors.join(', ')}`,
        )
    }
  }

  // d. asset-count invariant across the cells of one edition that built (a
  //    skin repaints, it never adds or removes chunks)
  const built = cells.filter((c) => facts[c.name])
  for (const group of byEdition(built, (c) => c.edition)) {
    const counts = group.map((c) => facts[c.name].assets)
    if (new Set(counts).size > 1)
      fails.push(
        `asset count differs across ${group[0].edition} cells (${group.map((c) => `${c.name}:${facts[c.name].assets}`).join(' ')}) -- a skin must repaint, not re-chunk`,
      )
  }
  return fails
}

/** The items grouped by their edition, in first-seen order. */
function byEdition(items, editionOf) {
  const groups = new Map()
  for (const item of items) {
    const key = editionOf(item)
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(item)
  }
  return [...groups.values()]
}

/** Invariant d on its own, for the fan-in of per-cell runs: `entries` are
 *  the --facts-out records ({ cell, edition, assets }). Same rule as in
 *  evaluateMatrix(): the cells of one edition have the same asset count. */
export function assetCountFails(entries) {
  const fails = []
  for (const group of byEdition(entries, (e) => e.edition)) {
    if (new Set(group.map((e) => e.assets)).size <= 1) continue
    fails.push(
      `asset count differs across ${group[0].edition} cells (${group.map((e) => `${e.cell}:${e.assets}`).join(' ')}) -- a skin must repaint, not re-chunk`,
    )
  }
  return fails
}

/** The whole fan-in verdict (--check-assets): every planned cell reported --
 *  a cell that never ran is not a green cell -- and invariant d holds. */
export function fanInFails(cellNames, entries) {
  const missing = cellNames.filter((n) => !entries.some((e) => e.cell === n))
  return [
    ...missing.map((n) => `${n}: no facts file -- the cell never reported`),
    ...assetCountFails(entries),
  ]
}

// -- the impure part (CLI only) -----------------------------------------------

const publicSkin = () => join(frontendDir(), 'public', 'skin')

/** A package directory -> { label, source }. A missing one fails the
 *  matrix in its pre-flight, named. */
function resolveSkin(arg) {
  const source = resolve(arg)
  // A package checked out as <repo>/skin is named after its repository.
  const label = basename(source) === 'skin' ? basename(resolve(source, '..')) : basename(source)
  return { label, source }
}

/** The machine's path: the package lands WHOLE in public/skin/ and is gated
 *  there (FE-148: an unfit skin fails the build). `pnpm build` runs that
 *  gate as `validate-skin --build`; the matrix calls `vite build` directly,
 *  so it runs the same validator on the same directory itself. */
async function stageSkin(skin) {
  rmSync(publicSkin(), { recursive: true, force: true })
  if (!skin) return
  if (!existsSync(skin.source))
    throw new Error(`skin "${skin.label}": no package at ${skin.source}`)
  cpSync(skin.source, publicSkin(), { recursive: true })
  const { validateSkin } = await import('./validate-skin.mjs')
  const report = validateSkin(publicSkin(), frontendDir())
  if (report.fails.length > 0) {
    for (const line of report.fails) console.error(`  ${line}`)
    throw new Error(
      `skin "${skin.label}" REJECTED by validate-skin (${report.fails.length} fail(s))`,
    )
  }
}

/** A matrix cell builds through the machine's channel only (`edition` set,
 *  VITE_FEATURES stripped); `undefined` is the restore build -- the ambient
 *  env untouched, i.e. what a plain `pnpm build` makes. */
function build(edition) {
  const env = { ...process.env }
  if (edition) {
    delete env.VITE_FEATURES
    delete env.VITE_FINANCE_DEMO
    env.PRIMER_EDITION = edition
  }
  // FE-153: every matrix build's log goes through the same gate as the plain
  // CI build (scripts/lib/build-log-gate.mjs) -- a cycle that only one
  // edition's chunking produces must not slip through. The output is
  // captured, then echoed whole (no live streaming).
  const res = spawnSync('node_modules/.bin/vite', ['build'], {
    cwd: frontendDir(),
    stdio: ['inherit', 'pipe', 'pipe'],
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    env,
  })
  process.stdout.write(res.stdout ?? '')
  process.stderr.write(res.stderr ?? '')
  if (res.status !== 0) throw new Error(`vite build (PRIMER_EDITION=${edition ?? '-'}) failed`)
  const findings = findBuildLogWarnings(`${res.stdout ?? ''}\n${res.stderr ?? ''}`)
  if (findings.length > 0) {
    const lines = findings.map(({ rule, line }) => `  [${rule}] ${line}`).join('\n')
    throw new Error(
      `vite build (PRIMER_EDITION=${edition ?? '-'}): gated build-log warnings\n${lines}`,
    )
  }
}

function readAll(dir, ext) {
  return readdirSync(dir)
    .filter((f) => f.endsWith(ext))
    .map((f) => readFileSync(join(dir, f), 'utf8'))
    .join('\n')
}

/** The skin's own identity + tokens, read from its source package by the
 *  engine the build converts it with (FE-131). */
function skinRecord(skin) {
  const pkg = loadSkinPackage(skin.source, readGoldenTokens(frontendDir()))
  const decls = pkg.decls.map(([name, value]) => normalizeDecl(`${name}:${value}`))
  // The matrix packages are known-good fixtures: a null brand means the
  // package did not load, which loadSkinPackage reports in pkg.problems.
  if (pkg.brand === null) throw new Error(`${skin.label}: ${pkg.problems.join('; ')}`)
  return {
    brand: pkg.brand,
    decls,
    files: pkg.files,
    moodIcons: pkg.moodIcons,
    headingWeight: pkg.headingWeight,
  }
}

/** Where the build must have put the package (FE-131): the fixed assets on
 *  /icons, assets/bg and assets/onboarding on /bg and /onboarding, byte for
 *  byte; dist/skin/ pruned to the fonts; every font behind an @font-face,
 *  and a preload for exactly the faces preloadedFonts names (FE-278).
 *  Returns the problems, [] when the layout holds. */
function skinLayout(source, files, brand, headingWeight, distDir, html, css) {
  const problems = []
  const same = (a, b) => existsSync(b) && readFileSync(a).equals(readFileSync(b))
  // The logo set is optional (contract 2.1): only what the package ships.
  for (const name of SKIN_ASSETS.filter((n) => files.includes(`assets/${n}`)))
    if (!same(join(source, 'assets', name), join(distDir, 'icons', name)))
      problems.push(`dist/icons/${name} is not the package's assets/${name}`)
  for (const file of files.filter((f) => /^assets\/(bg|onboarding)\//.test(f)))
    if (!same(join(source, file), join(distDir, file.slice('assets/'.length))))
      problems.push(`dist/${file.slice('assets/'.length)} is not the package's ${file}`)
  const shipped = []
  const walk = (rel) => {
    const abs = join(distDir, 'skin', rel)
    if (!existsSync(abs)) return
    for (const entry of readdirSync(abs, { withFileTypes: true })) {
      const next = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.isDirectory()) walk(next)
      else shipped.push(next)
    }
  }
  walk('')
  const extra = shipped.filter(
    (f) => !f.startsWith('assets/fonts/') && f !== 'LICENSE' && f !== 'report.json',
  )
  if (extra.length > 0)
    problems.push(
      `dist/skin/ ships more than the fonts, the license and report.json: ${extra.join(', ')}`,
    )
  if (!shipped.includes('report.json')) problems.push('dist/skin/report.json missing')
  if (files.includes('LICENSE') && !same(join(source, 'LICENSE'), join(distDir, 'skin', 'LICENSE')))
    problems.push("dist/skin/LICENSE is not the package's LICENSE")
  for (const font of brand.fonts) {
    if (!shipped.includes(font.file)) problems.push(`dist/skin/${font.file} missing`)
    if (!css.includes(`/skin/${font.file}`))
      problems.push(`no @font-face for ${font.file} in dist CSS`)
  }
  problems.push(...fontPreloadProblems(brand.fonts, headingWeight, html))
  return problems
}

/** index.html preloads exactly the faces preloadedFonts names (FE-278): the
 *  regular one and the one of headings and buttons -- not fewer, not more.
 *  Returns the problems, [] when the set holds. */
export function fontPreloadProblems(fonts, headingWeight, html) {
  const due = preloadedFonts(fonts, headingWeight)
  const problems = []
  for (const font of fonts) {
    const preloaded = html.includes(`href="/skin/${font.file}"`)
    if (due.includes(font) && !preloaded) problems.push(`no preload of ${font.file} in index.html`)
    if (!due.includes(font) && preloaded)
      problems.push(`${font.file} is preloaded, but only the regular and heading faces should be`)
  }
  return problems
}

function snapshot(cell, skins, goldenDecls, coreName) {
  const distDir = join(frontendDir(), 'dist')
  const html = readFileSync(join(distDir, 'index.html'), 'utf8')
  const assetsDir = join(distDir, 'assets')
  const assets = readdirSync(assetsDir)
  const js = readAll(assetsDir, '.js')
  const css = normalizeDecl(readAll(assetsDir, '.css'))
  const facts = {
    title: html.match(/<title>([^<]*)<\/title>/)?.[1] ?? '?',
    theme: html.match(/theme-color" content="([^"]*)/)?.[1] ?? '?',
    assets: assets.length,
    demo: [
      ...FINANCE_DEMO_MARKERS,
      CANCELLATIONS_DEMO_MARKER,
      DASHBOARD_DEMO_MARKER,
      COMPANIES_DEMO_MARKER,
      ADMIN_DEMO_MARKER,
      EXTRAS_DEMO_MARKER,
      PRACTICE_DEMO_MARKER,
      HELD_DEMO_MARKER,
    ].some((m) => js.includes(m)),
    chunks: Object.fromEntries(
      Object.entries(MODULE_CHUNKS).map(([module, probes]) => [
        module,
        assets.filter((a) => probes.some((re) => re.test(a))),
      ]),
    ),
  }
  Object.assign(facts, serviceWorkerFacts(readFileSync(join(distDir, 'sw.js'), 'utf8')))
  if (cell.skin) {
    const { brand, decls, files, moodIcons, headingWeight } = skinRecord(cell.skin)
    facts.brandMissing = !bundleHas(js, brand.displayName)
    facts.supportEmailMissing =
      brand.supportEmail !== null && !bundleHasEmail(js, brand.supportEmail)
    facts.moodIconsMissing = moodIcons !== null && !bundleHasAllMoodIcons(js, moodIcons)
    facts.tokensMissing = missingTokens(decls, css, goldenDecls)
    facts.layout = skinLayout(
      cell.skin.source,
      files,
      brand,
      headingWeight,
      distDir,
      html,
      readAll(assetsDir, '.css'),
    )
  } else {
    facts.leaked = existsSync(join(distDir, 'skin')) ? ['dist/skin/ (a package shipped)'] : []
    for (const skin of skins) {
      const { brand, decls, moodIcons } = skinRecord(skin)
      facts.leaked.push(
        ...skinLeaks({
          label: skin.label,
          brand,
          decls,
          js,
          html,
          css,
          goldenDecls,
          coreName,
          moodIcons,
        }),
      )
    }
  }
  return facts
}

function expectationOf(cell) {
  if (!cell.skin) return { title: CORE_DISPLAY_NAME, theme: CORE_THEME_COLOR }
  const { brand } = skinRecord(cell.skin)
  return { title: brand.displayName, theme: brand.themeColor }
}

function printTable(cells, facts) {
  const cols = ['cell', 'title', 'theme', 'assets', ...Object.keys(MODULE_CHUNKS), 'brand-grep']
  const pad = (v, i) => v.padEnd(i === 0 ? 24 : 14)
  console.log(`\n${cols.map(pad).join('  ')}`)
  for (const cell of cells) {
    const f = facts[cell.name]
    if (!f) continue
    const grep = cell.skin
      ? !f.brandMissing && f.tokensMissing.length === 0
        ? 'skin ok'
        : 'SKIN MISSING'
      : f.leaked.length === 0
        ? 'no leak'
        : 'LEAK'
    console.log(
      [
        cell.name,
        f.title.slice(0, 14),
        f.theme,
        String(f.assets),
        ...Object.keys(MODULE_CHUNKS).map((m) => (f.chunks[m].length > 0 ? 'yes' : 'no')),
        grep,
      ]
        .map(pad)
        .join('  '),
    )
  }
}

function parseArgs(argv) {
  const skins = []
  let restore = true
  let cell = null
  let factsOut = null
  let list = false
  let checkAssets = null
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--skin') skins.push(argv[++i])
    else if (argv[i] === '--no-restore') restore = false
    else if (argv[i] === '--cell') cell = argv[++i]
    else if (argv[i] === '--facts-out') factsOut = argv[++i]
    else if (argv[i] === '--list') list = true
    else if (argv[i] === '--check-assets') checkAssets = argv[++i]
    else throw new Error(`unknown argument "${argv[i]}"`)
  }
  if (
    (cell !== null && !cell) ||
    (factsOut !== null && !factsOut) ||
    (checkAssets !== null && !checkAssets)
  )
    throw new Error('--cell, --facts-out and --check-assets need a value')
  return { skins, restore, cell, factsOut, list, checkAssets }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = parseArgs(process.argv.slice(2))
  const editions = JSON.parse(readFileSync(join(frontendDir(), '..', 'editions.json'), 'utf8'))
  const skins = args.skins.map(resolveSkin)
  const allCells = planCells(editions, skins)

  if (args.list) {
    console.log(JSON.stringify(allCells.map((c) => c.name)))
    process.exit(0)
  }
  if (args.checkAssets) {
    const dir = resolve(args.checkAssets)
    const entries = readdirSync(dir)
      .filter((f) => f.endsWith('.json'))
      .map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')))
    const fails = fanInFails(
      allCells.map((c) => c.name),
      entries,
    )
    if (fails.length > 0) {
      for (const f of fails) console.error('  FAIL ' + f)
      console.error(`\nbuild-matrix: ${fails.length} FAIL(s) at the fan-in`)
      process.exit(1)
    }
    console.log(`build-matrix: fan-in green -- ${entries.length} cells, asset counts agree`)
    process.exit(0)
  }

  const cells = args.cell ? allCells.filter((c) => c.name === args.cell) : allCells
  if (cells.length === 0) {
    console.error(
      `build-matrix: no cell "${args.cell}" (known: ${allCells.map((c) => c.name).join(', ')})`,
    )
    process.exit(1)
  }
  const goldenDecls = new Set(
    tokenDecls(readFileSync(join(frontendDir(), 'src', 'styles', 'variables.css'), 'utf8')),
  )

  // Pre-flight: every skin is validated BEFORE the first build -- a broken
  // package fails fast and named (the golden cells read every skin's
  // brand record and tokens for the leak grep, so a package-less dir would
  // otherwise surface as a bare ENOENT). stageSkin() re-runs the validator
  // on public/skin/ -- the machine's path -- before each skin cell.
  {
    const { validateSkin } = await import('./validate-skin.mjs')
    let rejected = 0
    for (const skin of skins) {
      const report = validateSkin(skin.source, frontendDir())
      if (report.fails.length === 0) continue
      rejected++
      console.error(`build-matrix: skin "${skin.label}" REJECTED by validate-skin:`)
      for (const line of report.fails) console.error(`  ${line}`)
    }
    if (rejected > 0) {
      console.error(`\nbuild-matrix: ${rejected} skin(s) rejected -- matrix FAILED (nothing built)`)
      process.exit(1)
    }
  }

  // Back up the owner's public/skin/ -- restored verbatim, whatever it was.
  const backup = existsSync(publicSkin()) ? mkdtempSync(join(tmpdir(), 'velo-matrix-skin-')) : null
  if (backup) cpSync(publicSkin(), backup, { recursive: true })
  const restore = () => {
    rmSync(publicSkin(), { recursive: true, force: true })
    if (backup) {
      cpSync(backup, publicSkin(), { recursive: true })
      rmSync(backup, { recursive: true, force: true })
    }
    if (args.restore) build(undefined)
  }

  console.log(
    `build-matrix: ${cells.length} cells -- ${cells.map((c) => c.name).join(', ')}` +
      (args.restore ? ' (then the pre-run tree is rebuilt)' : '') +
      '\n',
  )

  const facts = {}
  const expected = {}
  /** @type {Error | null} */
  let aborted = null
  try {
    for (const cell of cells) {
      console.log(`\n== build-matrix: ${cell.name} (PRIMER_EDITION=${cell.edition}) ==`)
      await stageSkin(cell.skin)
      build(cell.edition)
      facts[cell.name] = snapshot(cell, skins, goldenDecls, CORE_DISPLAY_NAME)
      expected[cell.name] = expectationOf(cell)
      if (args.factsOut)
        writeFileSync(
          args.factsOut,
          JSON.stringify({
            cell: cell.name,
            edition: cell.edition,
            assets: facts[cell.name].assets,
          }),
        )
    }
  } catch (err) {
    aborted = err instanceof Error ? err : new Error(String(err))
  }
  try {
    restore()
  } catch (restoreErr) {
    console.error(
      `build-matrix: restore failed (${restoreErr instanceof Error ? restoreErr.message : String(restoreErr)}) -- fix the tree`,
    )
    process.exit(1)
  }
  if (aborted) {
    console.error(`\nbuild-matrix: ${aborted.message} -- matrix FAILED`)
    process.exit(1)
  }

  printTable(cells, facts)
  const fails = evaluateMatrix({ cells, facts, expected })
  if (fails.length > 0) {
    console.error(`\nbuild-matrix: ${fails.length} FAIL(s):`)
    for (const f of fails) console.error('  FAIL ' + f)
    process.exit(1)
  }
  console.log("\nbuild-matrix: green -- facts match every cell's source of record")
}
