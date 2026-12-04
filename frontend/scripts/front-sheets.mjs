#!/usr/bin/env node
// =============================================================================
// FE-224 -- the Figma mirror sheets ("Front" pages) vs code (docs/figma-protocol.md §8)
// =============================================================================
//
// Which mirror sheets in Figma a change touches, and which sheets went stale.
// Reads git only (never Figma, never the working tree): the code at --ref and
// the sheet manifest frontend/design/figma-front-sheets.json. Mapping rules:
// scripts/lib/front-sheets.mjs.
//
// MODES
//   --pr <n>                 files of a GitHub PR. Merged with a merge commit
//                            (two parents): `git diff <merge>^1 <merge>`; squash,
//                            rebase or open: `gh pr diff --name-only` (the whole
//                            PR, not only its last commit). Code ref: the merge
//                            commit of a merged PR, else origin/deploy-machine.
//   --files <a,b,...>        an explicit list of changed files
//   --base <ref> [--head <ref>]  files of `git diff base...head` (head: --ref)
//   --stale <inventory.json> weekly check: every sheet's c2f:commit vs --ref.
//                            The inventory is what `c2fInventory()` of the repo's
//                            docs/figma/front/front-lib.figma.js returns in Figma.
//                            Each stale sheet gets a reason (§8.5): `files-only` (Visual was
//                            clean for every change), `pixels` (a PR carried visual-change),
//                            `unproven` (no verdict, a screen Visual does not shoot, a direct
//                            commit). Asks `gh` per PR; --no-why skips that. It opens no task.
//   --write-manifest <inventory.json>  regenerate the manifest from Figma.
//   --restamp --inventory <inventory.json> [--pr <n>]   FE-336, docs/figma-protocol.md §8.5:
//                            the stale sheets whose pixels did not change get a stamp, not a
//                            resnap. Per stale sheet: every change since its capture came in a
//                            PR with a clean Visual verdict (`gh`) that shoots the sheet's
//                            screen. Prints the stamp list, the resnap list with the reason, and
//                            (--emit-js <file>) the figma_execute body that writes the stamp
//                            (the Desktop Bridge is a websocket the plugin dials into: writing
//                            to Figma needs a plugin session, a plain script cannot).
//                            --pr <n>: only the sheets that merged PR touched, stamped at its
//                            merge commit; without it, all stale sheets, stamped at --ref.
//                            Options: --thread <id> --task <KEY> (lock and version names).
//
// OPTIONS
//   --ref <git ref>          code version to read (default origin/deploy-machine)
//   --manifest <file>        manifest file (default: the manifest at
//                            --manifest-ref, origin/deploy-machine)
//   --repo <dir>             repository root (default: git top level of cwd)
//   --json                   machine output
//   --no-why                 --stale without the Visual reasons (git only)
//   --notes                  list the manifest notes (moved / missing sources)
//
// Exit codes: 0 done (an empty list is a result) · 1 error.
// Run `git fetch origin` first: the script reads refs, it does not fetch.
// =============================================================================

import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  affectedSheets,
  createGraph,
  dependencyFilter,
  parseCatFileBatch,
  staleSheets,
  toManifest,
  GRAPH_ROOTS,
  isTextFile,
} from './lib/front-sheets.mjs'
import {
  explainChanges,
  restampPlan,
  stampScript,
  readsInstanceOptions,
  visualScreens,
  visualVerdict,
} from './lib/front-sheets-restamp.mjs'

const MANIFEST_PATH = 'frontend/design/figma-front-sheets.json'
const DEFAULT_REF = 'origin/deploy-machine'

function parseArgs(argv) {
  const a = { json: false }
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i]
    if (k === '--json') a.json = true
    else if (k === '--notes') a.notes = true
    else if (k === '--restamp') a.restamp = true
    else if (k === '--no-why') a.noWhy = true
    else if (k.startsWith('--')) a[k.slice(2)] = argv[++i]
    else throw new Error(`unexpected argument: ${k}`)
  }
  return a
}

const git = (repo, args, opts = {}) =>
  execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', maxBuffer: 64 << 20, ...opts })

function tryGit(repo, args) {
  try {
    return git(repo, args, { stdio: ['ignore', 'pipe', 'ignore'] })
  } catch {
    return null
  }
}

/** The repo at `ref`: file list + contents of the graph's source files (one cat-file batch). */
function gitRepo(repo, ref) {
  const list = git(repo, [
    'ls-tree',
    '-r',
    '--name-only',
    ref,
    '--',
    'frontend',
    'packages/velo-ui',
  ])
  const files = new Set(list.split('\n').filter(Boolean))
  const wanted = [...files].filter(
    (f) =>
      (GRAPH_ROOTS.some((r) => f.startsWith(r)) && /\.(vue|[cm]?[jt]s|css|scss)$/.test(f)) ||
      isTextFile(f), // key namespaces of the texts (ru and uk catalogs)
  )
  const buf = execFileSync('git', ['-C', repo, 'cat-file', '--batch'], {
    input: wanted.map((f) => `${ref}:${f}`).join('\n') + '\n',
    maxBuffer: 256 << 20,
  })
  const contents = parseCatFileBatch(buf, wanted)
  return { files, read: (/** @type {string} */ p) => contents.get(p) ?? null }
}

function loadManifest(repo, a) {
  if (a.manifest) return JSON.parse(readFileSync(a.manifest, 'utf8'))
  const ref = a['manifest-ref'] || DEFAULT_REF
  const raw = tryGit(repo, ['show', `${ref}:${MANIFEST_PATH}`])
  if (raw === null) throw new Error(`no ${MANIFEST_PATH} at ${ref}: pass --manifest <file>`)
  return JSON.parse(raw)
}

/**
 * Files of a PR. Merged: `git diff <merge>^1 <merge>` (complete; the merge commit must be
 * fetched). Open: `gh pr diff --name-only` (not capped like `gh pr view --json files`).
 */
function prInfo(repo, n) {
  const gh = (args) => execFileSync('gh', args, { cwd: repo, encoding: 'utf8' })
  const pr = JSON.parse(gh(['pr', 'view', String(n), '--json', 'number,title,state,mergeCommit']))
  const label = `PR #${pr.number} (${pr.state.toLowerCase()}): ${pr.title}`
  if (pr.state === 'MERGED' && pr.mergeCommit) {
    const merge = pr.mergeCommit.oid
    if (tryGit(repo, ['cat-file', '-e', `${merge}^{commit}`]) === null)
      throw new Error(`merge commit ${merge} is not in the local repo: run git fetch origin`)
    const parents =
      git(repo, ['rev-list', '--parents', '-n', '1', merge]).trim().split(' ').length - 1
    // a squash or rebase merge has one parent: its ^1 diff would hold only the last commit
    const out =
      parents === 2
        ? git(repo, ['diff', '--name-only', `${merge}^1`, merge])
        : gh(['pr', 'diff', String(n), '--name-only'])
    return { files: out.split('\n').filter(Boolean), ref: merge, label }
  }
  const files = gh(['pr', 'diff', String(n), '--name-only'])
    .split('\n')
    .filter(Boolean)
  return { files, ref: null, label }
}

/**
 * First-parent changes from a commit (exclusive) to `ref`, oldest first: the PR merges (and direct
 * commits) of the branch with their files. `null` = the commit is not an ancestor of `ref`.
 * A PR number comes from `Merge pull request #N` or a squash subject `(#N)`.
 */
function historyOf(repo, ref) {
  const filesOf = new Map()
  return (commit) => {
    if (tryGit(repo, ['merge-base', '--is-ancestor', commit, ref]) === null) return null
    const log = git(repo, [
      'log',
      '--first-parent',
      '--reverse',
      '--format=%H%x09%P%x09%s',
      `${commit}..${ref}`,
    ])
    return log
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const [sha, parents, subject] = line.split('\t')
        const merge = parents.split(' ').filter(Boolean).length >= 2
        const pr =
          /^Merge pull request #(\d+)\b/.exec(subject)?.[1] ?? /\(#(\d+)\)\s*$/.exec(subject)?.[1]
        if (!filesOf.has(sha)) {
          const out = merge
            ? git(repo, ['diff', '--name-only', `${sha}^1`, sha])
            : git(repo, ['diff-tree', '--no-commit-id', '--name-only', '-r', sha])
          filesOf.set(sha, out.split('\n').filter(Boolean))
        }
        return { sha, pr: pr === undefined ? null : Number(pr), files: filesOf.get(sha) }
      })
  }
}

/**
 * What a failed `gh pr view` means: an Error that says what to do, or null when the PR simply is not
 * there (then its verdict is "not found": the sheet stays for a resnap).
 */
function ghFailure(e, n) {
  if (e.code === 'ENOENT')
    return new Error(
      'gh is not installed: the Visual verdicts are read through it (`--stale --no-why` needs git only)',
    )
  const said = String(e.stderr || '').trim()
  if (/Could not resolve to a PullRequest|HTTP 404/i.test(said)) return null
  if (e.status === 4 || /gh auth login|not logged in|HTTP 401|Bad credentials/i.test(said))
    return new Error('gh is not signed in: run `gh auth login` (`--stale --no-why` needs git only)')
  return new Error(
    `gh pr view ${n} failed: ${said || e.message} (\`--stale --no-why\` needs git only)`,
  )
}

/**
 * The Visual evidence of a PR through `gh`, cached. null = the PR is not there. A missing or signed-out
 * `gh` and any other failure stop the run with a message: a silent null would send every sheet to
 * a resnap and look like a real answer.
 */
function verdictsOf(repo) {
  const cache = new Map()
  return (n) => {
    if (!cache.has(n)) {
      let v = null
      try {
        const raw = execFileSync(
          'gh',
          ['pr', 'view', String(n), '--json', 'number,labels,statusCheckRollup'],
          { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
        )
        v = visualVerdict(JSON.parse(raw))
      } catch (e) {
        const failure = ghFailure(e, n)
        if (failure) throw failure
      }
      cache.set(n, v)
    }
    return cache.get(n)
  }
}

/**
 * Whether a file reads the instance options (`isOptionEnabled`, platform/instance.ts, or a constant
 * that wraps it, OPTION_WRAPPERS) in a change or before it; cached. Visual shoots every option on, a sheet shows the options of its instance.
 */
function optionReadersOf(repo) {
  const cache = new Map()
  return (sha, file) => {
    const key = `${sha}:${file}`
    if (!cache.has(key)) {
      const reads = (rev) => readsInstanceOptions(tryGit(repo, ['show', `${rev}:${file}`]) ?? '')
      cache.set(key, reads(sha) || reads(`${sha}^1`))
    }
    return cache.get(key)
  }
}

/** The screens Visual shoots at a commit (frontend/e2e/visual/screens.ts), cached; empty when unreadable. */
function screensOf(repo) {
  const cache = new Map()
  return (sha) => {
    if (!cache.has(sha))
      cache.set(
        sha,
        visualScreens(tryGit(repo, ['show', `${sha}:frontend/e2e/visual/screens.ts`]) ?? ''),
      )
    return cache.get(sha)
  }
}

/** Reasons of the stale sheets (§8.5): what the changes since the capture say about the pixels. */
function explainStale(repo, ref, code, graph, inventory, stale) {
  const history = historyOf(repo, ref)
  const verdictOf = verdictsOf(repo)
  const screensAt = screensOf(repo)
  const readsOptions = optionReadersOf(repo)
  const byId = new Map((inventory.sheets || []).map((s) => [s.id, s]))
  for (const s of stale) {
    const entries = history(s.commit)
    if (entries === null) {
      s.why = { kind: 'unproven', prs: [], notes: [`${s.commit} is not an ancestor of ${ref}`] }
      continue
    }
    const filter = dependencyFilter(byId.get(s.id) ?? s, code, graph)
    s.why = explainChanges(
      s,
      entries.map((e) => ({ ...e, reasons: filter(e.files) })).filter((e) => e.reasons.length),
      verdictOf,
      screensAt,
      readsOptions,
    )
  }
}

const KIND_LABEL = {
  'files-only': 'files only: Visual was clean',
  pixels: 'pixels changed on purpose',
  unproven: 'unproven',
}

function printRestamp(plan, label) {
  const lines = [label, `stamp commit: ${plan.ref} (${plan.committedAt})`]
  lines.push(`stamp, no pixel change: ${plan.stamp.length}`)
  for (const s of plan.stamp)
    lines.push(`- ${s.page} / ${s.name} [${s.key}] node ${s.id} was ${s.was}: ${s.evidence}`)
  lines.push(`resnap: ${plan.resnap.length}`)
  for (const s of plan.resnap) {
    lines.push(`- ${s.page} / ${s.name} [${s.key}] node ${s.id} (${KIND_LABEL[s.kind] ?? s.kind})`)
    for (const n of s.notes) lines.push(`    ${n}`)
  }
  console.log(lines.join('\n'))
}

function printAffected(r, label, ref, verbose) {
  const lines = [`${label}`, `code: ${ref}`]
  if (!r.sheets.length) lines.push('No mirror sheets to update.')
  else lines.push(`${r.sheets.length} sheet(s) to resnap:`)
  for (const s of r.sheets) {
    lines.push(`- ${s.page} / ${s.name}  [${s.key}]  node ${s.id}`)
    for (const f of s.reasons) lines.push(`    ${f}`)
  }
  if (r.tokens) {
    lines.push(
      'Tokens changed: bring the Figma variables to tokens.json first (drift: scripts/sync-figma-variables.mjs --snapshot), then the sheets above.',
    )
  }
  if (r.texts)
    lines.push('Texts changed: the sheets above that translate show the new copy after the resnap.')
  if (r.screensWithoutSheet.length)
    lines.push(`Screens changed without a sheet (no action): ${r.screensWithoutSheet.join(', ')}`)
  lines.push(...noteLines(r.notes, verbose))
  console.log(lines.join('\n'))
}

/** Manifest notes: a count by default (a moved source still maps), the list with --notes. */
function noteLines(notes, verbose) {
  if (!notes.length) return []
  if (verbose) return ['Manifest notes:', ...notes.map((n) => `  ${n}`)]
  const moved = notes.filter((n) => n.includes('source moved')).length
  return [
    `Manifest notes: ${moved} moved source(s) (mapped by file name), ${notes.length - moved} not found; --notes lists them.`,
  ]
}

function printStale(r, ref) {
  const lines = [`code: ${ref}`]
  const list = (title, items, fmt) => {
    lines.push(`${title}: ${items.length}`)
    for (const s of items) lines.push(`- ${fmt(s)}`)
  }
  list(
    'stale (code changed after the capture)',
    r.stale,
    (s) =>
      `${s.page} / ${s.name} [${s.key}] node ${s.id} since ${s.commit}: ${s.reasons.join(', ')}` +
      (s.why
        ? `\n    ${KIND_LABEL[s.why.kind]}${s.why.prs.length ? ` (${s.why.prs.map((n) => `#${n}`).join(', ')})` : ''}` +
          s.why.notes.map((n) => `\n    ${n}`).join('')
        : ''),
  )
  if (r.stale.some((s) => s.why)) {
    const count = (k) => r.stale.filter((s) => s.why?.kind === k).length
    lines.push(
      `stale by reason: files only ${count('files-only')}, pixels changed ${count('pixels')}, unproven ${count('unproven')} (files only = a stamp without a shoot: --restamp)`,
    )
  }
  list(
    'unsealed (commit without a seal: cannot prove it is unedited)',
    r.unsealed,
    (s) => `${s.page} / ${s.name} [${s.key}] node ${s.id} at ${s.commit}`,
  )
  list(
    'unknown (cannot tell)',
    r.unknown,
    (s) => `${s.page} / ${s.name} [${s.key}] node ${s.id}: ${s.why}`,
  )
  list(
    'edited after the capture (seal broken: by hand, or by a kit / variable update)',
    r.edited,
    (s) => `${s.page} / ${s.name} [${s.key}] node ${s.id}`,
  )
  lines.push(`fresh: ${r.fresh.length}; not mirroring code: ${r.notMirroring.length}`)
  if (r.drift.length) list('manifest drift', r.drift, (d) => d)
  console.log(lines.join('\n'))
}

/** `--restamp`: the stale sheets whose pixels did not change get a stamp (docs/figma-protocol.md §8.5). */
function restamp(repo, a) {
  if (!a.inventory)
    throw new Error('--restamp needs --inventory <inventory.json> (c2fInventory() output)')
  const inventory = JSON.parse(readFileSync(a.inventory, 'utf8'))
  let ref = a.ref
  let label = 'all stale sheets'
  let inScope
  if (a.pr) {
    const pr = prInfo(repo, a.pr)
    if (!pr.ref)
      throw new Error(`PR #${a.pr} is not merged: stamp at its merge commit, after the merge`)
    ref = ref || pr.ref
    label = pr.label
    const code = gitRepo(repo, ref)
    const graph = createGraph(code)
    const touched = new Set(
      affectedSheets(pr.files, inventory, code, graph).sheets.map((s) => s.id),
    )
    inScope = (sheet) => touched.has(sheet.id)
  }
  ref = ref || DEFAULT_REF
  const sha = git(repo, ['rev-parse', `${ref}^{commit}`]).trim()
  const committedAt = git(repo, ['show', '-s', '--format=%cI', sha]).trim()
  const code = gitRepo(repo, sha)
  const plan = restampPlan({
    inventory,
    repo: code,
    graph: createGraph(code),
    ref: sha,
    committedAt,
    changedSince: (commit) =>
      tryGit(repo, ['cat-file', '-e', `${commit}^{commit}`]) === null
        ? null
        : git(repo, ['diff', '--name-only', commit, sha]).split('\n').filter(Boolean),
    history: historyOf(repo, sha),
    verdictOf: verdictsOf(repo),
    screensAt: screensOf(repo),
    readsOptions: optionReadersOf(repo),
    inScope,
  })
  if (a['emit-js']) {
    writeFileSync(
      a['emit-js'],
      stampScript(plan, {
        thread: a.thread || process.env.BB_THREAD_ID || 'unknown-thread',
        task: a.task || 'FE-NNN',
        label: a.pr ? `restamp #${a.pr}, no pixel change` : 'restamp, no pixel change',
      }),
    )
  }
  if (a.json) console.log(JSON.stringify({ label, ...plan }, null, 2))
  else printRestamp(plan, label)
}

function main() {
  const a = parseArgs(process.argv.slice(2))
  const repo = a.repo || git(process.cwd(), ['rev-parse', '--show-toplevel']).trim()

  if (a['write-manifest']) {
    const inv = JSON.parse(readFileSync(a['write-manifest'], 'utf8'))
    const m = toManifest(inv, new Date().toISOString().slice(0, 10))
    writeFileSync(join(repo, MANIFEST_PATH), JSON.stringify(m, null, 2) + '\n')
    console.log(`wrote ${MANIFEST_PATH}: ${m.sheets.length} sheets`)
    return
  }

  if (a.restamp) {
    restamp(repo, a)
    return
  }

  if (a.stale) {
    const ref = a.ref || DEFAULT_REF
    const inv = JSON.parse(readFileSync(a.stale, 'utf8'))
    let manifest
    try {
      manifest = loadManifest(repo, a)
    } catch {
      manifest = null // the drift check is skipped, the stale check still runs
    }
    const changedSince = (commit) => {
      if (tryGit(repo, ['cat-file', '-e', `${commit}^{commit}`]) === null) return null
      return git(repo, ['diff', '--name-only', commit, ref]).split('\n').filter(Boolean)
    }
    const code = gitRepo(repo, ref)
    const graph = createGraph(code)
    const r = staleSheets(inv, manifest, code, changedSince, graph)
    if (!manifest) r.drift.push('manifest not found: drift not checked')
    if (!a.noWhy) explainStale(repo, ref, code, graph, inv, r.stale)
    if (a.json) console.log(JSON.stringify({ ref, ...r }, null, 2))
    else printStale(r, ref)
    return
  }

  let files
  let label
  let ref = a.ref
  if (a.pr) {
    const pr = prInfo(repo, a.pr)
    files = pr.files
    label = pr.label
    ref = ref || pr.ref || DEFAULT_REF
  } else if (a.files) {
    files = a.files
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
    label = `${files.length} file(s)`
  } else if (a.base) {
    const head = a.head || a.ref || DEFAULT_REF
    files = git(repo, ['diff', '--name-only', `${a.base}...${head}`])
      .split('\n')
      .filter(Boolean)
    label = `${a.base}...${head}`
  } else {
    throw new Error('pass --pr <n>, --files, --base or --stale (see the header of this file)')
  }
  ref = ref || DEFAULT_REF
  const code = gitRepo(repo, ref)
  const r = affectedSheets(files, loadManifest(repo, a), code, createGraph(code))
  if (a.json) console.log(JSON.stringify({ label, ref, ...r }, null, 2))
  else printAffected(r, label, ref, a.notes !== undefined)
}

try {
  main()
} catch (e) {
  console.error(`front-sheets: ${e instanceof Error ? e.message : String(e)}`)
  process.exit(1)
}
