// tz-i18n §4.4 key audit: catalog <-> code consistency gate.
//
// Checks over the composed ru catalog: a shallow spread over the glob-sorted
// files, the way src/locales/index.ts composes its parts (eager core, lazy
// zone catalogs). timezones.json is in the spread as a seed, though the
// runtime never merges it into messages (utils/timezoneCities.ts reads it):
//   1. MISSING  -- a t('key') reference in src that no catalog path resolves.
//                  These render the raw key path to users; tests never catch
//                  them (test i18n silences missingWarn, hidden v-if blocks
//                  don't render). Fails the gate.
//   2. UNUSED   -- a catalog leaf no t() reference reaches. Mostly codemod
//                  residue (numbered dupes, orphaned toast copies). Fails the
//                  gate so the catalog can only shrink, not rot.
//   3. COLLISION-- the same ROOT key contributed by two locale files: the
//                  shallow merge silently drops one (the 'composer' incident).
//                  Fails the gate.
//   4. FLAT-DOTTED-- a key whose NAME contains '.': string-collides with the
//                  nested path of the same name in usage audits, and vue-i18n
//                  flat-vs-nested resolution is ambiguous. Fails the gate.
//   5. ZONE     -- a key of a lazy zone catalog (master.json, admin.json)
//                  read by code that also runs outside the zone (2g below).
//                  Fails the gate.
//   6. BRAND    -- src/locales/brand-keys.json lists the keys the core reads
//                  only from the brand packages (BE-409, owner's ruling
//                  22.12): a listed key is not MISSING; a listed key found
//                  in a core catalog of any locale, a listed key no t()
//                  reaches, a key listed twice each fail the gate (2h).
//
// Dynamic keys are legal (t(`report.reasons.${code}`)); the audit collects
// every ${...} prefix in source and treats catalog paths under them as used.
// Interpolation params are fine -- only the KEY PATH is audited.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { createI18n } = require('vue-i18n')

const srcRoot = 'src'
const DEFAULT_LOCALE = 'ru'
// every locale folder under src/locales (ru canonical; others must keep
// key parity with it -- fallbackLocale covers gaps, but the gate reports
// them so the translation progress is measurable and can only grow)
const localeDirs = readdirSync('src/locales')
  .filter((name) => {
    const p = join('src/locales', name)
    return statSync(p).isDirectory() && readdirSync(p).some((f) => f.endsWith('.json'))
  })
  .sort()
const filesFor = (locale) =>
  readdirSync(join('src/locales', locale))
    .filter((f) => f.endsWith('.json'))
    .sort()
const catalogOf = (locale) => {
  const catalog = {}
  for (const f of filesFor(locale))
    Object.assign(catalog, JSON.parse(readFileSync(join('src/locales', locale, f), 'utf8')))
  return catalog
}
const catalog = catalogOf(DEFAULT_LOCALE)
const files = filesFor(DEFAULT_LOCALE)
// The keys whose words live only in the brands' texts/ui (check 6).
const brandKeyList = JSON.parse(readFileSync('src/locales/brand-keys.json', 'utf8')).keys
const brandKeys = new Set(brandKeyList)

// -- collect source files ------------------------------------------------------
const srcFiles = []
function walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    const st = statSync(p)
    if (st.isDirectory()) {
      if (p === 'src/locales') continue
      walk(p)
    } else if (/\.(ts|vue)$/.test(name) && !name.includes('.test.')) {
      srcFiles.push(p)
    }
  }
}
walk(srcRoot)
// FE-116 (tz-ui-package.md §3.7): t() references from packages/velo-ui
// resolve against the app catalogs too (the P3 i18n seam has the package
// calling the host's keys) -- the audit must see them from day one.
walk('../packages/velo-ui/src')

const KEY_CALL = /\bt\(\s*(['"`])([^'"`]+)\1/g

// Quote-aware comment stripper: removes // and /* */ only OUTSIDE string
// literals (regex comment-stripping once ate half a file because the HTML
// header comment contained "/api/v1/admin/taxonomy/*" -- the gate then read
// the template as code). Keeps string contents byte-identical.
function stripJsComments(src) {
  let out = ''
  let i = 0
  let quote = null
  while (i < src.length) {
    const ch = src[i]
    if (quote) {
      out += ch
      if (ch === '\\') {
        out += src[i + 1] ?? ''
        i += 2
        continue
      }
      if (ch === quote) quote = null
      i++
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch
      out += ch
      i++
      continue
    }
    if (ch === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n') i++
      continue
    }
    if (ch === '/' && src[i + 1] === '*') {
      i += 2
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i++
      i += 2
      continue
    }
    out += ch
    i++
  }
  return out
}

const usedExact = new Set()
const dynamicPrefixes = new Set()
// Per file, for the zone check (2g): every referenced key path or dynamic
// prefix, and the comment-free script code (its static imports).
const refsByFile = new Map()
const scriptByFile = new Map()
for (const p of srcFiles) {
  const raw = readFileSync(p, 'utf8')
  // .vue: the template gets only HTML-comment stripping (a "/*" inside an
  // HTML comment once swallowed the whole template under JS rules); the
  // script block gets the quote-aware JS stripper.
  const tplMatch = // order-agnostic: some SFCs put <script> first
    raw.match(/<template>[\s\S]*<\/template>/)
  const scriptMatch = raw.match(/<script[^>]*>([\s\S]*?)<\/script>/)
  // Template refs are scanned WITH their HTML comments: a hidden-but
  // commented-out block (the "legend: HIDDEN for now" pattern) is a live
  // reference -- the key must survive until the owner deletes the block.
  // JS comments in the script stay stripped (commented t() there is dead).
  const src = [
    tplMatch ? tplMatch[0] : '',
    scriptMatch ? stripJsComments(scriptMatch[1]) : '',
    scriptMatch ? '' : stripJsComments(raw),
  ].join('\n')
  const refs = new Set()
  for (const m of src.matchAll(KEY_CALL)) {
    const path = m[2]
    if (path.includes('${')) dynamicPrefixes.add(path.split('${')[0])
    else usedExact.add(path)
    refs.add(path.split('${')[0])
  }
  refsByFile.set(p, refs)
  // Every script block (an SFC may carry <script> and <script setup>).
  const code = p.endsWith('.vue')
    ? [...raw.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)]
        .map((m) => stripJsComments(m[1]))
        .join('\n')
    : stripJsComments(raw)
  scriptByFile.set(p, code)
}

function resolve(path) {
  let node = catalog
  for (const part of path.split('.')) {
    if (node == null || typeof node !== 'object' || !(part in node)) return undefined
    node = node[part]
  }
  return node
}

// -- 1. missing ---------------------------------------------------------------
const missing = []
for (const path of usedExact) {
  const node = resolve(path)
  if (node === undefined && !brandKeys.has(path)) missing.push(path)
}

// -- 2. unused ----------------------------------------------------------------
// Catalog-as-data: not t()-targets, keyed by backend codes or read by seed
// imports (utils/timezoneCities.ts, utils/format.ts, utils/languages.ts,
// schoolBranding). Their leaves are exempt from the unused check.
const DATA_ROOTS = new Set(['errors', 'storeErrors', 'transcription'])
const SEED_FILES = new Set(['timezones.json', 'dates.json', 'languages.json', 'taxonomy.json'])
// Read at BUILD time by Node (pwa/manifest-locales.ts, FE-155), never by t().
const BUILD_TIME_KEYS = new Set(['common.pwaDescription'])
const unusedSkippedFiles = new Set(
  files
    .filter((f) => SEED_FILES.has(f))
    .map(
      (f) =>
        Object.keys(JSON.parse(readFileSync(join('src/locales', DEFAULT_LOCALE, f), 'utf8')))[0],
    ),
)
const isDynUsed = (path) => {
  for (const pre of dynamicPrefixes) {
    if (path === pre.replace(/\.$/, '') || path.startsWith(pre)) return true
  }
  return false
}
const unused = []
function walkUnused(node, path) {
  if (node != null && typeof node === 'object') {
    for (const k of Object.keys(node)) walkUnused(node[k], path ? `${path}.${k}` : k)
    return
  }
  if (path.endsWith('._comment') || path === '_comment') return
  if (BUILD_TIME_KEYS.has(path)) return
  if (DATA_ROOTS.has(path.split('.')[0]) || unusedSkippedFiles.has(path.split('.')[0])) return
  if (!usedExact.has(path) && !isDynUsed(path)) unused.push(path)
}
for (const f of files) {
  if (SEED_FILES.has(f)) continue
  walkUnused(JSON.parse(readFileSync(join('src/locales', DEFAULT_LOCALE, f), 'utf8')), '')
}

// -- 2h. brand keys -------------------------------------------------------------
// The core holds no words of a brand key (owner's ruling 22.12): a listed key
// in a core catalog would be read from the core wherever the brand lacks it,
// and the rule would hold only by luck. A listed key nobody reads, or listed
// twice, is a list that drifts from the code.
const brandViolations = []
const brandSeen = new Set()
for (const key of brandKeyList) {
  if (brandSeen.has(key)) brandViolations.push(`${key}: listed twice`)
  brandSeen.add(key)
}
for (const key of brandSeen) {
  for (const locale of localeDirs) {
    if (resolveLocale(catalogOf(locale), key) !== undefined)
      brandViolations.push(`${key}: in the core catalog of ${locale} -- its words go to the brands`)
  }
  if (!usedExact.has(key) && !isDynUsed(key)) brandViolations.push(`${key}: no t() reads it`)
}

// -- 2b. flat-dotted key names -------------------------------------------------
const flatDotted = []
function walkFlat(node, path) {
  if (node != null && typeof node === 'object') {
    for (const k of Object.keys(node)) {
      if (k.includes('.'))
        flatDotted.push(`${path ? `${path}.` : ''}${k} = ${String(node[k]).slice(0, 50)}`)
      else walkFlat(node[k], path ? `${path}.${k}` : k)
    }
  }
}
for (const f of files) {
  if (SEED_FILES.has(f)) continue
  walkFlat(JSON.parse(readFileSync(join('src/locales', DEFAULT_LOCALE, f), 'utf8')), '')
}

// -- 2c. message compilation ---------------------------------------------------
// Every leaf must COMPILE: broken vue-i18n syntax (wrong literal escape,
// unbalanced braces) crashes the whole screen's render at runtime, and no
// test is guaranteed to render that exact message (the {'@'} incident).
const compileI18n = createI18n({
  legacy: false,
  locale: 'ru',
  fallbackLocale: 'ru',
  missingWarn: false,
  fallbackWarn: false,
  warnHtmlMessage: false,
})
compileI18n.global.setLocaleMessage('ru', catalog)
const compileFails = []
function walkCompile(node, path) {
  if (node != null && typeof node === 'object') {
    for (const k of Object.keys(node)) walkCompile(node[k], path ? `${path}.${k}` : k)
    return
  }
  if (typeof node !== 'string' || path.includes('_comment')) return
  try {
    compileI18n.global.t(path)
  } catch (e) {
    compileFails.push(`${path} :: ${String(e instanceof Error ? e.message : e).slice(0, 100)}`)
  }
}
walkCompile(catalog, '')

// -- 2d. non-default locales: parity, compile, flat-dotted ---------------------
const parityMissing = {}
const foreignCompileFails = []
const foreignFlatDotted = []
for (const locale of localeDirs) {
  if (locale === DEFAULT_LOCALE) continue
  const cat = catalogOf(locale)
  // parity: every canonical (referenced-or-not) ru path must exist here
  const ruPaths = []
  function walkRu(node, path) {
    if (node != null && typeof node === 'object') {
      for (const k of Object.keys(node)) walkRu(node[k], path ? `${path}.${k}` : k)
      return
    }
    ruPaths.push(path)
  }
  walkRu(catalog, '')
  const missing = ruPaths.filter(
    (p) => !p.includes('_comment') && resolveLocale(cat, p) === undefined,
  )
  if (missing.length > 0) parityMissing[locale] = missing
  // compile every message the locale actually has
  function walkCompileLocale(node, path) {
    if (node != null && typeof node === 'object') {
      for (const k of Object.keys(node)) walkCompileLocale(node[k], path ? `${path}.${k}` : k)
      return
    }
    if (typeof node !== 'string' || path.includes('_comment')) return
    try {
      compileI18n.global.t(path)
    } catch (e) {
      foreignCompileFails.push(
        `${locale}: ${path} :: ${String(e instanceof Error ? e.message : e).slice(0, 90)}`,
      )
    }
  }
  walkCompileLocale(cat, '')
  function walkFlatLocale(node, path) {
    if (node != null && typeof node === 'object') {
      for (const k of Object.keys(node)) {
        if (k.includes('.')) foreignFlatDotted.push(`${locale}: ${path ? `${path}.` : ''}${k}`)
        else walkFlatLocale(node[k], path ? `${path}.${k}` : k)
      }
    }
  }
  walkFlatLocale(cat, '')
}
function resolveLocale(catalog, path) {
  let node = catalog
  for (const part of path.split('.')) {
    if (node == null || typeof node !== 'object' || !(part in node)) return undefined
    node = node[part]
  }
  return node
}
// ru compile uses the shared instance; re-point it per foreign locale above
// is done through compileI18n message swaps per locale:
for (const locale of localeDirs) {
  if (locale === DEFAULT_LOCALE) continue
  compileI18n.global.setLocaleMessage(DEFAULT_LOCALE, catalogOf(locale))
  const cat = catalogOf(locale)
  function walkC(node, path) {
    if (node != null && typeof node === 'object') {
      for (const k of Object.keys(node)) walkC(node[k], path ? `${path}.${k}` : k)
      return
    }
    if (typeof node !== 'string' || path.includes('_comment')) return
    try {
      compileI18n.global.t(path)
    } catch {
      /* counted above */
    }
  }
  walkC(cat, '')
  compileI18n.global.setLocaleMessage(DEFAULT_LOCALE, catalog)
}

// -- 2e. ERROR_CODES <-> errors catalog parity ---------------------------------
// api/errorMessages.ts maps every backend code to errors.<code>; the errors
// root is exempt from the unused-check as catalog-as-data, so THIS check is
// what keeps the list and the catalog from drifting apart (a code added to
// ERROR_CODES with no phrase would silently render errors.generic forever;
// a phrase with no code is dead weight the list no longer explains).
const errorCodesSrc = readFileSync(join('src', 'api', 'errorMessages.ts'), 'utf8')
const listMatch = errorCodesSrc.match(/export const ERROR_CODES = \[([\s\S]*?)\] as const/)
if (!listMatch) throw new Error('key-audit: cannot parse ERROR_CODES in src/api/errorMessages.ts')
const errorCodes = [...listMatch[1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1])
const errorCodeMismatches = []
for (const locale of localeDirs) {
  const errRoot = catalogOf(locale).errors ?? {}
  for (const code of errorCodes) {
    // A brand code has no phrase in the core: 2h holds that.
    if (!(code in errRoot) && !brandKeys.has(`errors.${code}`))
      errorCodeMismatches.push(`${locale}: errors.${code} missing (in ERROR_CODES)`)
  }
  for (const key of Object.keys(errRoot)) {
    if (key !== 'generic' && !errorCodes.includes(key)) {
      errorCodeMismatches.push(`${locale}: errors.${key} present but not in ERROR_CODES`)
    }
  }
}

// -- 2f. @velo/ui registry: every UI_I18N_KEYS resolves in EVERY locale -------
// FE-118 (tz-ui-package.md §4 P3): kit components render ui.* keys through
// the injected host translator, so a registry key missing from ANY shipped
// locale renders a raw path inside the KIT. Unlike the app parity report
// above (fallback covers, translation may trail), the kit registry is a
// HARD gate -- the package cannot ship against a half-translated host.
// node cannot import the TS module, so the literals are read off the
// UI_I18N_KEYS array like any other source scan; a shape change in the
// module fails loudly instead of skipping the check.
const i18nModuleSrc = readFileSync(join('..', 'packages', 'velo-ui', 'src', 'i18n.ts'), 'utf8')
const registryMatch = i18nModuleSrc.match(/export const UI_I18N_KEYS = \[([\s\S]*?)\] as const/)
const registryKeys = registryMatch
  ? [...registryMatch[1].matchAll(/'(ui\.[A-Za-z0-9_.]+)'/g)].map((m) => m[1])
  : []
const registryViolations = []
if (registryKeys.length === 0) {
  registryViolations.push(
    'cannot extract UI_I18N_KEYS from ../packages/velo-ui/src/i18n.ts -- the module moved or the array is empty',
  )
} else {
  for (const locale of localeDirs) {
    const cat = catalogOf(locale)
    for (const key of registryKeys) {
      if (resolveLocale(cat, key) === undefined)
        registryViolations.push(`${locale}: ${key} (UI_I18N_KEYS) missing`)
    }
  }
}

// -- 2g. zone catalogs: which code may read their keys --------------------------
// FE-157: the zone catalogs (ZONE_CATALOGS in src/locales/index.ts) load only
// with their zone's routes (router/catalogs.ts). A zone key read by code that
// also runs outside the zone renders its raw path there -- and no test sees
// it: the suite preloads every catalog (test-setup.ts). A file may read a
// zone's keys when it lives in one of the zone's folders, or when EVERY file
// importing it statically may (a shared component only zone screens mount).
// A route screen outside the folders has no static importer and fails.
// ZONE_READER_EXCEPTIONS names the files the file-level graph cannot judge
// (only some exports read zone keys): an importer outside the zone may import
// the listed exports only.
const ZONE_FOLDERS = {
  // FE-411: components/masterWeb mounts only inside the /master record.
  // FE-451: the console's master card and create screen for a master; FE-492:
  // the practice card, where an admin edits and cancels a master's one. Their
  // records in routes/console.ts ask for the master catalog.
  master: [
    'src/views/master/',
    'src/components/masterWeb/',
    'src/views/console/people/ConsoleMasterDetailView.vue',
    'src/views/console/people/ConsoleMasterPracticeNewView.vue',
    'src/views/console/ConsolePracticeDetailView.vue',
  ],
  // FE-272: the admin zone is the web console.
  admin: ['src/views/console/', 'src/components/console/'],
  // FE-431: the student screens, the master ones (every master route record
  // names the user catalog next to the master one, routes/master.ts) and the
  // admin's own notification settings (its route record asks for it,
  // routes/console.ts). BE-422: the call screens open only from the practice
  // screen (views/user/PracticeLiveView.vue), through calls/registry.ts -- by
  // a glob, which the importer graph does not see.
  user: [
    'src/views/user/',
    'src/calls/',
    'src/views/master/',
    'src/components/masterWeb/',
    'src/views/console/ConsoleNotificationsView.vue',
  ],
}
const ZONE_READER_EXCEPTIONS = {
  // The status / category labels read adminScreens.adminSupport.*; the user
  // and master support screens import only the topic label (supportTopics.*,
  // common.json).
  'src/utils/supportTopics.ts': { zone: 'admin', sharedExports: ['supportTopicLabel'] },
}
const localesIndexSrc = readFileSync(join('src', 'locales', 'index.ts'), 'utf8')
const zoneListMatch = localesIndexSrc.match(/export const ZONE_CATALOGS = \[([^\]]*)\] as const/)
if (!zoneListMatch) throw new Error('key-audit: cannot parse ZONE_CATALOGS in src/locales/index.ts')
const zoneOfRoot = new Map()
for (const [, zone] of zoneListMatch[1].matchAll(/'([a-z]+)'/g)) {
  if (!ZONE_FOLDERS[zone])
    throw new Error(`key-audit: zone catalog '${zone}' has no ZONE_FOLDERS entry`)
  const file = join('src', 'locales', DEFAULT_LOCALE, `${zone}.json`)
  for (const root of Object.keys(JSON.parse(readFileSync(file, 'utf8')))) zoneOfRoot.set(root, zone)
}

const STATIC_IMPORT =
  /(?:^|\n)\s*(?:import|export)\s+(?!type\b)(?:[\w*{}\s,$]+?\s+from\s+)?['"]([^'"]+)['"]/g
function resolveImport(from, spec) {
  let base
  if (spec.startsWith('@/')) base = join('src', spec.slice(2))
  else if (spec.startsWith('.')) base = join(dirname(from), spec)
  else return null
  for (const candidate of [base, `${base}.ts`, `${base}.vue`, join(base, 'index.ts')]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate
  }
  return null
}
const importersOf = new Map()
for (const [file, code] of scriptByFile) {
  for (const [, spec] of code.matchAll(STATIC_IMPORT)) {
    const target = resolveImport(file, spec)
    if (target) importersOf.set(target, (importersOf.get(target) ?? new Set()).add(file))
  }
}

const inZone = (file, zone) => ZONE_FOLDERS[zone].some((dir) => file.startsWith(dir))
const mayReadMemo = new Map()
function mayRead(file, zone, visiting = new Set()) {
  if (inZone(file, zone)) return true
  const key = `${zone}:${file}`
  if (mayReadMemo.has(key)) return mayReadMemo.get(key)
  if (visiting.has(file)) return true // an import cycle decides nothing on its own
  visiting.add(file)
  const importers = [...(importersOf.get(file) ?? [])]
  const ok = importers.length > 0 && importers.every((imp) => mayRead(imp, zone, visiting))
  mayReadMemo.set(key, ok)
  return ok
}
/** Names `importer` takes from `target` (null: a default/namespace import). */
function namedImports(importer, target) {
  const names = []
  const re = /import\s+(?!type\b)([\w*{}\s,$]+?)\s+from\s+['"]([^'"]+)['"]/g
  for (const [, clause, spec] of scriptByFile.get(importer).matchAll(re)) {
    if (resolveImport(importer, spec) !== target) continue
    const braces = clause.match(/^\{([^}]*)\}$/)
    if (!braces) return null
    for (const part of braces[1].split(',')) {
      const name = part
        .trim()
        .replace(/^type\s+/, '')
        .split(/\s+as\s+/)[0]
      if (name) names.push(name)
    }
  }
  return names
}

const zoneViolations = []
for (const [file, refs] of refsByFile) {
  const zones = new Map()
  for (const ref of refs) {
    const zone = zoneOfRoot.get(ref.split('.')[0])
    // A brand key comes with the instance's texts package, which is merged over
    // every catalog and waits for no zone (applyInstanceOverrides).
    if (zone && !brandKeys.has(ref)) zones.set(zone, [...(zones.get(zone) ?? []), ref])
  }
  for (const [zone, keys] of zones) {
    if (mayRead(file, zone)) continue
    const exception = ZONE_READER_EXCEPTIONS[file]
    if (exception?.zone === zone) {
      for (const importer of importersOf.get(file) ?? []) {
        if (mayRead(importer, zone)) continue
        const names = namedImports(importer, file)
        const extra =
          names === null
            ? ['(default or namespace import)']
            : names.filter((n) => !exception.sharedExports.includes(n))
        if (extra.length > 0) {
          zoneViolations.push(
            `${importer}: imports ${extra.join(', ')} from ${file} (reads ${zone}.json keys)`,
          )
        }
      }
      continue
    }
    zoneViolations.push(
      `${file}: ${keys.slice(0, 3).join(', ')}${keys.length > 3 ? ', ...' : ''} (${zone}.json)`,
    )
  }
}

// -- 3. root collisions (per locale dir) ---------------------------------------
const rootsByFile = new Map()
for (const f of filesFor(DEFAULT_LOCALE)) {
  const data = JSON.parse(readFileSync(join('src/locales', DEFAULT_LOCALE, f), 'utf8'))
  for (const k of Object.keys(data)) rootsByFile.set(k, (rootsByFile.get(k) ?? new Set()).add(f))
}

// -- 3. root collisions -------------------------------------------------------
const collisions = []
for (const [root, fs] of rootsByFile) {
  if (fs.size > 1) collisions.push(`${root}: ${[...fs].join(', ')}`)
}

let failed = false
if (missing.length > 0) {
  failed = true
  console.error(`key-audit: ${missing.length} MISSING key(s) -- t() renders the raw path:\n`)
  for (const k of missing) console.error(`   ${k}`)
}
if (unused.length > 0) {
  failed = true
  console.error(`\nkey-audit: ${unused.length} UNUSED leaf(s) -- delete or reference:\n`)
  for (const k of unused) console.error(`   ${k}`)
}
if (flatDotted.length > 0) {
  failed = true
  console.error(`\nkey-audit: ${flatDotted.length} FLAT-DOTTED key(s) -- rename to nested:\n`)
  for (const k of flatDotted) console.error(`   ${k}`)
}
if (compileFails.length > 0) {
  failed = true
  console.error(
    `\nkey-audit: ${compileFails.length} message(s) fail to COMPILE -- screen render would crash:\n`,
  )
  for (const k of compileFails) console.error(`   ${k}`)
}
if (collisions.length > 0) {
  failed = true
  console.error(
    `\nkey-audit: ${collisions.length} ROOT collision(s) -- shallow merge drops one file's section:\n`,
  )
  for (const k of collisions) console.error(`   ${k}`)
}
// Parity is a REPORT, not a failure: fallbackLocale covers gaps, and the
// translation may legally trail the ru catalog (incremental rollout).
for (const [locale, missing] of Object.entries(parityMissing)) {
  console.error(
    `key-audit: ${locale} trails ${DEFAULT_LOCALE} by ${missing.length} key(s) (fallback covers)`,
  )
}
if (foreignCompileFails.length > 0) {
  failed = true
  console.error(`\nkey-audit: ${foreignCompileFails.length} non-ru message(s) fail to COMPILE:\n`)
  for (const k of foreignCompileFails) console.error(`   ${k}`)
}
if (foreignFlatDotted.length > 0) {
  failed = true
  console.error(`\nkey-audit: ${foreignFlatDotted.length} non-ru FLAT-DOTTED key(s):\n`)
  for (const k of foreignFlatDotted) console.error(`   ${k}`)
}
if (errorCodeMismatches.length > 0) {
  failed = true
  console.error(
    `\nkey-audit: ${errorCodeMismatches.length} ERROR_CODES <-> errors catalog mismatch(es):\n`,
  )
  for (const k of errorCodeMismatches) console.error(`   ${k}`)
}
if (registryViolations.length > 0) {
  failed = true
  console.error(`\nkey-audit: ${registryViolations.length} @velo/ui registry key(s) unresolved:\n`)
  for (const k of registryViolations) console.error(`   ${k}`)
}
if (brandViolations.length > 0) {
  failed = true
  console.error(
    `\nkey-audit: ${brandViolations.length} brand key violation(s) (src/locales/brand-keys.json):\n`,
  )
  for (const k of brandViolations) console.error(`   ${k}`)
}
if (zoneViolations.length > 0) {
  failed = true
  console.error(
    `\nkey-audit: ${zoneViolations.length} zone catalog key(s) read outside their zone -- ` +
      'move the key to an eager catalog or the reader into the zone:\n',
  )
  for (const k of zoneViolations) console.error(`   ${k}`)
}
if (failed) process.exit(1)
console.log(
  `key-audit: clean (${files.length} catalogs, ${usedExact.size} referenced keys, ${dynamicPrefixes.size} dynamic prefixes, ${brandSeen.size} brand keys)`,
)
