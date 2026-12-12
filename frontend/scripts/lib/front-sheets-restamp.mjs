// =============================================================================
// FE-336 -- a mirror sheet whose pixels did not change gets a new stamp, not a
// resnap (docs/figma-protocol.md §8.5). Pure logic; the CLI is
// scripts/front-sheets.mjs (`--restamp`, and the reasons of `--stale`).
// =============================================================================
//
// A sheet is stale when a file it depends on changed after its capture
// (front-sheets.mjs). Most such changes move no pixel: a prop that is off by
// default, a text key, a refactor. The Visual workflow of the PR that made the
// change already compared the key screens of both skins, pixel by pixel. That
// verdict is the evidence, and the sheet needs a stamp only, not a model-driven
// resnap (60-90 model calls).
//
// What counts as proof, per sheet, for EVERY change since the capture:
//   - the change came with a PR (a direct commit has no verdict);
//   - the PR has no `visual-change` label (the look did not change on purpose);
//   - `visual — verdict` of the PR is green;
//   - the Visual comparison of THE SKIN of the sheet's page ran and passed
//     (a skipped comparison compared nothing);
//   - Visual shoots the sheet's screen (e2e/visual/screens.ts): its default
//     state, by route, or the state the sheet shows (a `state` row of
//     screens.ts, VISUAL_STATES below). A screen Visual does not shoot has no
//     verdict at all, whatever the check says; a window or other state that no
//     row names is not shot;
//   - the change touches no language Visual does not render: Visual shoots
//     with the en-US browser locale (playwright.config.ts) and the HAR is en,
//     so a change to a ru or uk catalog never showed in the comparison;
//   - the change touches no file that reads the instance options
//     (`isOptionEnabled`, or a constant of utils/constants.ts that wraps it,
//     OPTION_WRAPPERS): Visual shoots one options set, the golden build with
//     every option on, and a sheet shows the options of its own instance.
// The sheet must also be intact (its seal matches): a stamp seals the sheet as
// it is, so a sheet edited by hand would be blessed. Anything else stays on the
// list for a resnap, with the reason.
// =============================================================================

import { createGraph, dependencyFilter, isScreenKey, textLocale } from './front-sheets.mjs'

export const VERDICT_CHECK = 'visual — verdict'
export const VISUAL_LABEL = 'visual-change'
/**
 * The language of the interface Visual shoots: the browser locale of the Playwright config is en-US
 * and the recorded API answers carry `Accept-Language: en-US` (frontend/playwright.config.ts).
 */
export const VISUAL_LOCALE = 'en'
/** The matrix cells of the Visual workflow, by brand package. */
export const SKINS = ['velo-brand', 'goodo-brand']
const CELL_RE = /^visual — base vs head \(([\w-]+)\)(?: \(not run\))?$/
/** The brand package an instance's `<Instance> · Приложение` page is built with. */
const SKIN_OF_INSTANCE = { Gold: 'velo-brand', Goodo: 'goodo-brand' }

/** The Visual skin of a Figma page, or null when the page has none (kit, skins, an unknown instance). */
export function skinOfPage(page) {
  const m = /^([A-Z][A-Za-z0-9-]*) · Приложение$/.exec(page || '')
  return (m && SKIN_OF_INSTANCE[m[1]]) || null
}

/** `sheet:<route>` or `sheet:<route>:<state>` (also the legacy `screen:`): the route and the state suffix. */
export function sheetRoute(key) {
  const m = /^(?:sheet|screen):([^:]+)(?::(.+))?$/.exec(key || '')
  return m ? { route: m[1], state: m[2] || null } : null
}

/**
 * The state sheets Visual shoots (FE-338): route -> the state of the sheet key (`sheet:<route>:<state>`,
 * the label the sheet carries on its Figma page) -> the `state` of the row of screens.ts that shoots it.
 * Gold and Goodo name the same state in their own language, so one row serves both pages. A state
 * sheet that is not here, or whose row is not in screens.ts, is not shot.
 */
export const VISUAL_STATES = {
  'practice-detail': { 'запись (окно)': 'booking-window', 'Запис (вікно)': 'booking-window' },
  'master-dashboard': { онбординг: 'master-onboarding' },
}

/**
 * The screens Visual shoots, from the text of frontend/e2e/visual/screens.ts: `<route>` for a row
 * of the default state, `<route>:<state>` for a `state` row (a state row does not shoot the
 * default look of its route). A row with an `instance` or `computer` is a variant of a screen
 * (no sheet shows it), left out.
 * @returns {Set<string>}
 */
export function visualScreens(source) {
  const names = new Set()
  for (const m of String(source || '').matchAll(/\{\s*name:\s*'([^']+)'([^}]*)\}/g)) {
    if (/\b(?:instance|computer)\s*:/.test(m[2])) continue
    const state = /\bstate\s*:\s*'([^']+)'/.exec(m[2])?.[1]
    names.add(state ? `${m[1]}:${state}` : m[1])
  }
  return names
}

/** Why Visual does not cover a sheet, or null when it shoots the sheet's screen (or its state). */
export function notShot(sheet, screens) {
  const r = isScreenKey(sheet.key || '') ? sheetRoute(sheet.key) : null
  if (!r) return `${sheet.key} is not a screen: Visual compares screens only`
  if (r.state) {
    const id = VISUAL_STATES[r.route]?.[r.state]
    if (!id) return `Visual shoots the default state of ${r.route}, not "${r.state}"`
    if (!screens.has(`${r.route}:${id}`)) return `Visual does not shoot "${r.state}" of ${r.route}`
    return null
  }
  if (!screens.has(r.route)) return `Visual does not shoot ${r.route}`
  return null
}

/**
 * The constants of frontend/src/utils/constants.ts that wrap `isOptionEnabled('llm')` (the voice
 * mics, FE-326): a file that reads one branches on the option without calling it. A test reads
 * constants.ts and fails when a wrapper is missing here.
 */
export const OPTION_WRAPPERS = ['COMPOSER_VOICE_INPUT', 'TEXTAREA_VOICE_INPUT']

const OPTION_READ_RE = new RegExp(
  `\\bisOptionEnabled\\s*\\(|\\b(?:${OPTION_WRAPPERS.join('|')})\\b`,
)

/** Whether a source file reads the instance options: calls `isOptionEnabled(` or uses a wrapper constant. */
export function readsInstanceOptions(source) {
  return OPTION_READ_RE.test(String(source || ''))
}

/**
 * The Visual evidence of one PR, from `gh pr view --json number,labels,statusCheckRollup`.
 * The newest run of a check wins (every label event runs the whole workflow again).
 * @returns {{ number: number, clean: boolean, why: string | null, labelled: boolean,
 *             verdict: string | null, cells: Record<string, string> }}
 *   `cells[skin]`: `success`, `failure`, `skipped`, … or `not-run` / `absent`.
 */
export function visualVerdict(pr) {
  const labels = (pr.labels || []).map((l) => (typeof l === 'string' ? l : l.name))
  const runs = []
  for (const c of pr.statusCheckRollup || []) {
    if (c.__typename && c.__typename !== 'CheckRun') continue
    const m = CELL_RE.exec(c.name || '')
    runs.push({
      name: c.name,
      at: Date.parse(c.completedAt || c.startedAt || '') || 0,
      // a run that has not finished proves nothing
      state:
        c.status && c.status !== 'COMPLETED' ? 'pending' : String(c.conclusion || '').toLowerCase(),
      cell: m ? { skin: m[1], notRun: / \(not run\)$/.test(c.name) } : null,
      unnamedCell: !m && /^visual — base vs head/.test(c.name || ''),
    })
  }
  const newest = (list) => list.reduce((a, b) => (!a || b.at >= a.at ? b : a), null)
  const verdict = newest(runs.filter((r) => r.name === VERDICT_CHECK))?.state ?? null
  /** @type {Record<string, string>} */
  const cells = {}
  for (const skin of SKINS) {
    const mine = runs.filter(
      (r) => r.unnamedCell || (r.cell && (r.cell.skin === skin || r.cell.notRun)),
    )
    const last = newest(mine)
    cells[skin] = !last ? 'absent' : last.unnamedCell || last.cell?.notRun ? 'not-run' : last.state
  }
  const labelled = labels.includes(VISUAL_LABEL)
  let why = null
  if (labelled) why = `PR #${pr.number} carries ${VISUAL_LABEL}: the look changed on purpose`
  else if (verdict === null) why = `PR #${pr.number} has no "${VERDICT_CHECK}" check`
  else if (verdict !== 'success') why = `"${VERDICT_CHECK}" of PR #${pr.number} is ${verdict}`
  return { number: pr.number, clean: why === null, why, labelled, verdict, cells }
}

/**
 * Why one stale sheet is stale: what the changes since its capture say about the pixels.
 *   files-only  every change came in a PR with a clean verdict that covers this sheet
 *   pixels      a PR changed the look on purpose (`visual-change`): a resnap
 *   unproven    anything else (no verdict, a screen Visual does not shoot, a direct commit, a
 *               language or an instance option Visual does not render)
 * @param {{ page: string, key: string }} sheet
 * @param {{ sha: string, pr: number | null, files: string[], reasons: string[] }[]} touching  the
 *        changes since the capture that reach the sheet (first parent, oldest first); `reasons` =
 *        the files of the change the sheet depends on
 * @param {(pr: number) => ReturnType<typeof visualVerdict> | null} verdictOf  null = not found
 * @param {(sha: string) => Set<string>} screensAt  the screens Visual shoots at a change (the head
 *        of a PR is what its verdict compared: a screen added to Visual later was not in it)
 * @param {(sha: string, file: string) => boolean} readsOptions  whether a file reads the instance
 *        options (`isOptionEnabled`) in the change or before it
 * @returns {{ kind: 'files-only' | 'pixels' | 'unproven', prs: number[], notes: string[] }}
 */
export function explainChanges(sheet, touching, verdictOf, screensAt, readsOptions) {
  const skin = skinOfPage(sheet.page)
  const notes = []
  let pixels = false
  let proven = touching.length > 0
  if (!touching.length) notes.push('no change found in the history since the capture')
  for (const e of touching) {
    if (e.pr === null) {
      proven = false
      notes.push(`${e.sha.slice(0, 8)}: no PR (a direct commit has no verdict)`)
      continue
    }
    const v = verdictOf(e.pr)
    if (!v) {
      proven = false
      notes.push(`#${e.pr}: verdict not found`)
    } else if (v.labelled) {
      pixels = true
      notes.push(`#${e.pr}: ${VISUAL_LABEL} (the look changed on purpose)`)
    } else if (!v.clean) {
      proven = false
      notes.push(`#${e.pr}: ${v.why}`)
    } else {
      // a clean verdict is the evidence only for what Visual shot: say everything it did not
      const gaps = []
      const gap = notShot(sheet, screensAt(e.sha))
      if (gap) gaps.push(gap)
      if (!skin) gaps.push(`page "${sheet.page}" has no Visual skin`)
      else if (v.cells[skin] !== 'success') gaps.push(`the ${skin} comparison is ${v.cells[skin]}`)
      const text = e.reasons.find((f) => {
        const lang = textLocale(f)
        return lang !== null && lang !== VISUAL_LOCALE
      })
      if (text)
        gaps.push(
          `${text} changes ${textLocale(text)} texts, Visual shoots ${VISUAL_LOCALE}: the new copy was not rendered`,
        )
      const reader = e.reasons.find((f) => /\.(vue|[cm]?[jt]s)$/.test(f) && readsOptions(e.sha, f))
      if (reader)
        gaps.push(
          `${reader} reads instance options, Visual shoots every option on: the options of this instance were not rendered`,
        )
      if (gaps.length) {
        proven = false
        notes.push(`#${e.pr}: verdict clean, but ${gaps.join('; ')}`)
      }
    }
  }
  const prs = [...new Set(touching.map((e) => e.pr).filter((n) => n !== null))]
  const kind = pixels ? 'pixels' : proven ? 'files-only' : 'unproven'
  return { kind, prs, notes }
}

/**
 * @typedef {{ key: string, id: string, page: string, name: string }} SheetRef
 * @typedef {SheetRef & { kind: string, notes: string[], was?: string, reasons?: string[], prs?: number[] }} ResnapEntry
 * @typedef {SheetRef & { was: string, reasons: string[], commit: string, committedAt: string,
 *           captured: string | null, prs: number[], evidence: string }} StampEntry
 */

/**
 * The restamp plan: every stale sheet of the inventory is either stamped (the pixels did not change)
 * or left for a resnap, with the reason. Pure: git and gh come in as functions.
 * @param {object} p
 * @param {{ sheets: any[] }} p.inventory  `c2fInventory()` of the repo's front-lib.figma.js
 * @param {{ files: Set<string>, read: (path: string) => string | null }} p.repo  the code at `p.ref`
 * @param {string} p.ref  full sha every stamped sheet will show
 * @param {string} p.committedAt  `git show -s --format=%cI <ref>`
 * @param {(commit: string) => string[] | null} p.changedSince  files changed from a commit to `ref`, null = unknown commit
 * @param {(commit: string) => { sha: string, pr: number | null, files: string[] }[] | null} p.history
 *        first-parent changes from a commit (exclusive) to `ref`, oldest first; null = not an ancestor
 * @param {(pr: number) => ReturnType<typeof visualVerdict> | null} p.verdictOf
 * @param {(sha: string) => Set<string>} p.screensAt  see explainChanges
 * @param {(sha: string, file: string) => boolean} p.readsOptions  see explainChanges
 * @param {(sheet: any) => boolean} [p.inScope]  limits the plan (the sheets one PR touched)
 * @param {ReturnType<typeof createGraph>} [p.graph]
 * @returns {{ ref: string, committedAt: string, stamp: StampEntry[], resnap: ResnapEntry[] }}
 */
export function restampPlan(p) {
  const graph = p.graph ?? createGraph(p.repo)
  const inScope = p.inScope ?? (() => true)
  /** @type {{ ref: string, committedAt: string, stamp: StampEntry[], resnap: ResnapEntry[] }} */
  const out = { ref: p.ref, committedAt: p.committedAt, stamp: [], resnap: [] }
  // the same staleness as the weekly check (a dependency changed since the capture), then the
  // evidence per stale sheet
  const stale = []
  for (const sheet of p.inventory.sheets || []) {
    if (!sheet.commit || !inScope(sheet)) continue
    const changed = p.changedSince(sheet.commit)
    if (changed === null) {
      out.resnap.push({
        ...ident(sheet),
        kind: 'unproven',
        notes: [`commit ${sheet.commit} not in the repo`],
      })
      continue
    }
    const reasons = dependencyFilter(sheet, p.repo, graph)(changed)
    if (reasons.length) stale.push({ sheet, reasons })
  }
  for (const { sheet, reasons } of stale) {
    const base = { ...ident(sheet), was: sheet.commit, reasons }
    if (sheet.intact !== true) {
      out.resnap.push({
        ...base,
        kind: 'unproven',
        notes: [
          sheet.intact === false
            ? 'edited after the capture (the seal does not match): a stamp would bless the edit'
            : 'no seal: cannot prove the sheet is unedited',
        ],
      })
      continue
    }
    const entries = p.history(sheet.commit)
    if (entries === null) {
      out.resnap.push({
        ...base,
        kind: 'unproven',
        notes: [`${sheet.commit} is not an ancestor of ${p.ref.slice(0, 8)}`],
      })
      continue
    }
    const filter = dependencyFilter(sheet, p.repo, graph)
    const touching = entries
      .map((e) => ({ ...e, reasons: filter(e.files) }))
      .filter((e) => e.reasons.length)
    const why = explainChanges(sheet, touching, p.verdictOf, p.screensAt, p.readsOptions)
    if (why.kind !== 'files-only') {
      out.resnap.push({ ...base, kind: why.kind, prs: why.prs, notes: why.notes })
      continue
    }
    const route = sheetRoute(sheet.key)?.route
    out.stamp.push({
      ...base,
      commit: p.ref,
      committedAt: p.committedAt,
      captured: sheet.captured ?? null,
      prs: why.prs,
      evidence: `no pixel change, visual verdict clean: ${why.prs.map((n) => `PR #${n}`).join(', ')} (${skinOfPage(sheet.page)} comparison, screen ${route})`,
    })
  }
  return out
}

/** @param {{ key: string, id: string, page: string, name: string }} s */
const ident = (s) => ({ key: s.key, id: s.id, page: s.page, name: s.name })

/**
 * The figma_execute body that stamps the planned sheets, for the front-lib of the repo
 * (docs/figma/front/front-lib.figma.js, loaded before this code: it defines makeFront, c2fSealState).
 * Written for a plugin session because the Desktop Bridge is a websocket the plugin dials into, so a
 * plain script cannot write to Figma. Before each stamp the code re-reads the sheet in Figma: the
 * key, the commit the plan started from, and the seal must still be what the plan saw.
 * @param {{ ref: string, stamp: StampEntry[] }} plan
 * @param {{ thread: string, task: string, label?: string }} o
 */
export function stampScript(plan, { thread, task, label }) {
  const pages = [...new Set(plan.stamp.map((s) => s.page))]
  const payload = {
    thread,
    task,
    label: label || 'restamp, no pixel change',
    pages,
    sheets: plan.stamp.map((s) => ({
      id: s.id,
      key: s.key,
      was: s.was,
      commit: s.commit,
      committedAt: s.committedAt,
      captured: s.captured,
      evidence: s.evidence,
    })),
  }
  return [
    `// FE-336 restamp: ${plan.stamp.length} sheet(s) at ${plan.ref.slice(0, 8)}. Run after front-lib.figma.js.`,
    `const RESTAMP = ${JSON.stringify(payload, null, 2)};`,
    'const FRONT = makeFront({ thread: RESTAMP.thread, task: RESTAMP.task });',
    'await FRONT.acquire(RESTAMP.pages);',
    'try {',
    '  return await FRONT.write(RESTAMP.pages, RESTAMP.label, async () => {',
    '    const sheets = [];',
    '    for (const s of RESTAMP.sheets) {',
    '      const n = await figma.getNodeByIdAsync(s.id);',
    '      const why = !n ? "node not found"',
    '        : n.getPluginData("c2f:key") !== s.key ? "key is " + n.getPluginData("c2f:key")',
    '        : n.getPluginData("c2f:commit") !== s.was ? "commit is " + n.getPluginData("c2f:commit") + ", the plan saw " + s.was',
    '        : c2fSealState(n).intact !== true ? "seal is not intact"',
    '        : null;',
    '      if (why) { sheets.push({ id: s.id, skipped: why }); continue; }',
    '      const m = { commit: s.commit, committedAt: s.committedAt, evidence: s.evidence };',
    '      if (s.captured) m.captured = s.captured;',
    '      sheets.push(await FRONT.stamp(s.id, m));',
    '    }',
    '    return { sheets };',
    '  });',
    '} finally {',
    '  await FRONT.release(RESTAMP.pages);',
    '}',
    '',
  ].join('\n')
}
