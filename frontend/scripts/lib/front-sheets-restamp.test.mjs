// =============================================================================
// FE-336 -- unit tests for the restamp rule (Vitest, the `scripts` project): a stale mirror sheet
// is stamped, not resnapped, when every change since its capture came in a PR with a clean Visual
// verdict that shoots the sheet's screen (docs/figma-protocol.md §8.5).
// =============================================================================
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import {
  OPTION_WRAPPERS,
  VISUAL_STATES,
  explainChanges,
  notShot,
  readsInstanceOptions,
  restampPlan,
  sheetRoute,
  skinOfPage,
  stampScript,
  visualScreens,
  visualVerdict,
} from './front-sheets-restamp.mjs'

const GOLD = 'Gold · Приложение'
const GOODO = 'Goodo · Приложение'

// --- the Visual evidence of a PR --------------------------------------------------------
const run = (name, conclusion = 'SUCCESS', at = '2026-12-04T09:00:00Z') => ({
  __typename: 'CheckRun',
  name,
  status: 'COMPLETED',
  conclusion,
  completedAt: at,
})
const CELLS = [
  run('visual — base vs head (velo-brand)'),
  run('visual — base vs head (goodo-brand)'),
  run('visual — verdict'),
]
const pr = (number, over = {}) => ({ number, labels: [], statusCheckRollup: CELLS, ...over })

test('visualVerdict: a green verdict and both skin comparisons, no label, is clean', () => {
  const v = visualVerdict(pr(311, { labels: [{ name: 'review:R2' }] }))
  assert.equal(v.clean, true)
  assert.equal(v.why, null)
  assert.deepEqual(v.cells, { 'velo-brand': 'success', 'goodo-brand': 'success' })
})

test('visualVerdict: visual-change, a red verdict and a missing verdict are not clean', () => {
  const labelled = visualVerdict(pr(1, { labels: [{ name: 'visual-change' }] }))
  assert.equal(labelled.clean, false)
  assert.equal(labelled.labelled, true)
  assert.match(String(labelled.why), /visual-change/)

  const red = visualVerdict(
    pr(2, { statusCheckRollup: [...CELLS.slice(0, 2), run('visual — verdict', 'FAILURE')] }),
  )
  assert.equal(red.clean, false)
  assert.match(String(red.why), /is failure/)

  const none = visualVerdict(pr(3, { statusCheckRollup: [run('lint — eslint budget / format')] }))
  assert.equal(none.clean, false)
  assert.equal(none.verdict, null)
  assert.match(String(none.why), /no "visual — verdict" check/)
})

test('visualVerdict: the newest run of a check wins, an unfinished run proves nothing', () => {
  const newer = visualVerdict(
    pr(4, {
      statusCheckRollup: [
        run('visual — verdict', 'FAILURE', '2026-12-04T08:00:00Z'),
        run('visual — verdict', 'SUCCESS', '2026-12-04T09:00:00Z'),
      ],
    }),
  )
  assert.equal(newer.clean, true)
  const older = visualVerdict(
    pr(5, {
      statusCheckRollup: [
        run('visual — verdict', 'SUCCESS', '2026-12-04T08:00:00Z'),
        run('visual — verdict', 'FAILURE', '2026-12-04T09:00:00Z'),
      ],
    }),
  )
  assert.equal(older.clean, false)
  const pending = visualVerdict(
    pr(6, {
      statusCheckRollup: [
        { __typename: 'CheckRun', name: 'visual — verdict', status: 'IN_PROGRESS' },
      ],
    }),
  )
  assert.equal(pending.clean, false)
  assert.match(String(pending.why), /is pending/)
})

test('visualVerdict: a green verdict with skipped comparisons compared nothing', () => {
  const skipped = visualVerdict(
    pr(7, {
      statusCheckRollup: [
        run('visual — base vs head (velo-brand) (not run)', 'SKIPPED'),
        run('visual — base vs head (goodo-brand) (not run)', 'SKIPPED'),
        run('visual — verdict'),
      ],
    }),
  )
  assert.equal(skipped.clean, true) // the verdict itself is green: the PR touched no visual path
  assert.deepEqual(skipped.cells, { 'velo-brand': 'not-run', 'goodo-brand': 'not-run' })
  const oneSkin = visualVerdict(
    pr(8, {
      statusCheckRollup: [
        run('visual — base vs head (velo-brand)'),
        run('visual — base vs head (goodo-brand)', 'FAILURE'),
        run('visual — verdict'),
      ],
    }),
  )
  assert.deepEqual(oneSkin.cells, { 'velo-brand': 'success', 'goodo-brand': 'failure' })
})

test('visualVerdict: the skipped matrix job keeps its unevaluated template as the name (as GitHub reports it)', () => {
  // seen on a PR that touches no visual path: the name of a skipped matrix job is never expanded
  const literal =
    "visual — base vs head (${{ matrix.skin }})${{ (((needs.visual-scope.outputs.run != 'true') && ' (not run)') || '') }}"
  const skipped = visualVerdict(
    pr(9, { statusCheckRollup: [run(literal, 'SKIPPED'), run('visual — verdict')] }),
  )
  assert.deepEqual(skipped.cells, { 'velo-brand': 'not-run', 'goodo-brand': 'not-run' })
  // the newest run wins: an earlier green comparison does not outlive a later skipped run
  const later = visualVerdict(
    pr(10, {
      statusCheckRollup: [
        run('visual — base vs head (goodo-brand)', 'SUCCESS', '2026-12-04T08:00:00Z'),
        run(literal, 'SKIPPED', '2026-12-04T09:00:00Z'),
        run('visual — verdict', 'SUCCESS', '2026-12-04T09:01:00Z'),
      ],
    }),
  )
  assert.equal(later.cells['goodo-brand'], 'not-run')
})

// --- what Visual shoots ------------------------------------------------------------------
const SCREENS_TS = `
export interface VisualScreen { name: string; role: SweepRole }
export const SCREENS: VisualScreen[] = [
  { name: 'user-home', role: S },
  { name: 'practice-detail', role: S },
  // FE-275: the console of the Goodo instance
  { name: 'console-dashboard', role: A },
  { name: 'console-dashboard', role: A, instance: 'goodo' },
  // FE-425: the computer workplace, no phone sheet of its own
  { name: 'master-students', role: M, computer: true },
]
`
const SHOT = visualScreens(SCREENS_TS)

test('visualScreens: reads the rows of screens.ts, leaves out instance and computer variants and the type', () => {
  assert.deepEqual([...SHOT].sort(), ['console-dashboard', 'practice-detail', 'user-home'])
  assert.equal(visualScreens('').size, 0)
})

test('sheetRoute and skinOfPage: the route and state of a key, the skin of a page', () => {
  assert.deepEqual(sheetRoute('sheet:user-home'), { route: 'user-home', state: null })
  assert.deepEqual(sheetRoute('sheet:practice-detail:Запис (вікно)'), {
    route: 'practice-detail',
    state: 'Запис (вікно)',
  })
  assert.deepEqual(sheetRoute('screen:user-home'), { route: 'user-home', state: null })
  assert.equal(sheetRoute('component:Actions'), null)
  assert.equal(skinOfPage(GOLD), 'velo-brand')
  assert.equal(skinOfPage(GOODO), 'goodo-brand')
  assert.equal(skinOfPage('Kit и токены'), null)
  assert.equal(skinOfPage('Next · Приложение'), null)
})

/** screens.ts with the two state rows (FE-338): a state row shoots its state, not the default look. */
const STATE_ROWS_TS = `
export const SCREENS: VisualScreen[] = [
  { name: 'practice-detail', role: S, state: 'booking-window' },
  { name: 'master-dashboard', role: M },
  { name: 'master-dashboard', role: M, state: 'master-onboarding' },
  { name: 'practice-detail', role: S, state: 'booking-window', instance: 'goodo' },
]
`
const STATES_SHOT = visualScreens(STATE_ROWS_TS)

test('visualScreens: a state row is <route>:<state> and does not shoot the default look of its route', () => {
  assert.deepEqual([...STATES_SHOT].sort(), [
    'master-dashboard',
    'master-dashboard:master-onboarding',
    'practice-detail:booking-window',
  ])
  assert.equal(STATES_SHOT.has('practice-detail'), false)
})

test('notShot: a state sheet is covered by the row of its state, on the Gold and on the Goodo label', () => {
  assert.equal(notShot({ key: 'sheet:practice-detail:запись (окно)' }, STATES_SHOT), null)
  assert.equal(notShot({ key: 'sheet:practice-detail:Запис (вікно)' }, STATES_SHOT), null)
  assert.equal(notShot({ key: 'sheet:master-dashboard:онбординг' }, STATES_SHOT), null)
})

test('notShot: a state sheet is not covered without its row, by the row of the default look, or without a mapping', () => {
  // the row of the state is missing: the screen alone says nothing about the window
  assert.match(
    String(notShot({ key: 'sheet:practice-detail:Запис (вікно)' }, new Set(['practice-detail']))),
    /does not shoot "Запис \(вікно\)" of practice-detail/,
  )
  // the state of another route's row does not count
  assert.match(
    String(
      notShot(
        { key: 'sheet:master-dashboard:онбординг' },
        new Set(['practice-detail:booking-window']),
      ),
    ),
    /does not shoot "онбординг" of master-dashboard/,
  )
  // a state no row maps (VISUAL_STATES)
  assert.match(
    String(notShot({ key: 'sheet:practice-detail:Інший стан' }, STATES_SHOT)),
    /default state of practice-detail, not "Інший стан"/,
  )
})

test('VISUAL_STATES and the real screens.ts agree: every mapped state has its row, every state row is mapped', () => {
  const real = visualScreens(readFileSync('e2e/visual/screens.ts', 'utf8'))
  const mapped = Object.entries(VISUAL_STATES).flatMap(([route, states]) =>
    [...new Set(Object.values(states))].map((id) => `${route}:${id}`),
  )
  for (const entry of mapped) assert.ok(real.has(entry), `screens.ts has no row for ${entry}`)
  const rows = [...real].filter((name) => name.includes(':'))
  assert.deepEqual(rows.sort(), mapped.sort())
})

test('notShot: a screen Visual shoots is covered in its default state, a state no row names is not', () => {
  assert.equal(notShot({ key: 'sheet:user-home' }, SHOT), null)
  assert.match(String(notShot({ key: 'sheet:user-inbox' }, SHOT)), /does not shoot user-inbox/)
  assert.match(
    String(notShot({ key: 'sheet:practice-detail:Запис (вікно)' }, SHOT)),
    /does not shoot "Запис \(вікно\)" of practice-detail/,
  )
  assert.match(String(notShot({ key: 'component:Actions' }, SHOT)), /not a screen/)
})

// --- why a sheet is stale ----------------------------------------------------------------
const clean = (n) => visualVerdict(pr(n))
const verdicts = (map) => (n) => map[n] ?? null
const screensAt = () => SHOT
/** @type {(sha: string, file: string) => boolean} */
const noReader = () => false
const change = (prNumber, sha = 'a'.repeat(40), files = ['x']) => ({
  sha,
  pr: prNumber,
  files,
  reasons: files,
})
/** explainChanges with the screens of today and no file that reads instance options */
const explain = (sheet, touching, verdictOf, screens = screensAt, reads = noReader) =>
  explainChanges(sheet, touching, verdictOf, screens, reads)
const homeSheet = { page: GOODO, key: 'sheet:user-home' }
const windowSheet = { page: GOODO, key: 'sheet:practice-detail:Запис (вікно)' }

test('explainChanges: every change in a PR with a clean verdict that covers the sheet is files-only', () => {
  const r = explain(
    homeSheet,
    [change(1), change(2)],
    verdicts({ 1: clean(1), 2: clean(2) }),
    screensAt,
  )
  assert.equal(r.kind, 'files-only')
  assert.deepEqual(r.prs, [1, 2])
  assert.deepEqual(r.notes, [])
})

test('explainChanges: a PR with visual-change makes it pixels, whatever the others say', () => {
  const labelled = visualVerdict(pr(2, { labels: [{ name: 'visual-change' }] }))
  const r = explain(
    homeSheet,
    [change(1), change(2)],
    verdicts({ 1: clean(1), 2: labelled }),
    screensAt,
  )
  assert.equal(r.kind, 'pixels')
  assert.match(r.notes.join('\n'), /#2: visual-change/)
})

test('explainChanges: a missing verdict, a red one, a direct commit, no change at all are unproven', () => {
  assert.equal(explain(homeSheet, [change(1)], verdicts({}), screensAt).kind, 'unproven')
  const red = visualVerdict(
    pr(3, { statusCheckRollup: [...CELLS.slice(0, 2), run('visual — verdict', 'FAILURE')] }),
  )
  assert.equal(explain(homeSheet, [change(3)], verdicts({ 3: red }), screensAt).kind, 'unproven')
  const direct = explain(homeSheet, [change(null)], verdicts({}), screensAt)
  assert.equal(direct.kind, 'unproven')
  assert.match(direct.notes[0], /no PR/)
  assert.equal(explain(homeSheet, [], verdicts({}), screensAt).kind, 'unproven')
  // one clean PR does not cover a direct commit next to it
  assert.equal(
    explain(homeSheet, [change(1), change(null)], verdicts({ 1: clean(1) }), screensAt).kind,
    'unproven',
  )
})

test('explainChanges: a clean verdict says nothing about a screen Visual does not shoot, or a comparison that did not run', () => {
  const inbox = { page: GOODO, key: 'sheet:user-inbox' }
  const r = explain(inbox, [change(1)], verdicts({ 1: clean(1) }), screensAt)
  assert.equal(r.kind, 'unproven')
  assert.match(r.notes[0], /does not shoot user-inbox/)
  const kit = explain(
    { page: 'Kit и токены', key: 'component:Actions' },
    [change(1)],
    verdicts({ 1: clean(1) }),
    screensAt,
  )
  assert.equal(kit.kind, 'unproven')
  const notRun = visualVerdict(
    pr(4, {
      statusCheckRollup: [
        run('visual — base vs head (velo-brand) (not run)', 'SKIPPED'),
        run('visual — base vs head (goodo-brand) (not run)', 'SKIPPED'),
        run('visual — verdict'),
      ],
    }),
  )
  const skipped = explain(homeSheet, [change(4)], verdicts({ 4: notRun }), screensAt)
  assert.equal(skipped.kind, 'unproven')
  assert.match(skipped.notes[0], /goodo-brand comparison is not-run/)
  // the skin of the sheet's own page counts: gold passed, goodo failed
  const goodoRed = visualVerdict(
    pr(5, {
      statusCheckRollup: [
        run('visual — base vs head (velo-brand)'),
        run('visual — base vs head (goodo-brand)', 'FAILURE'),
        run('visual — verdict'),
      ],
    }),
  )
  assert.equal(
    explain(
      { page: GOLD, key: 'sheet:user-home' },
      [change(5)],
      verdicts({ 5: goodoRed }),
      screensAt,
    ).kind,
    'files-only',
  )
})

test('explainChanges: the screens Visual shot at the change count, not the ones of today', () => {
  const early = (sha) => (sha === 'e'.repeat(40) ? new Set() : SHOT)
  const r = explain(homeSheet, [change(1, 'e'.repeat(40))], verdicts({ 1: clean(1) }), early)
  assert.equal(r.kind, 'unproven')
  assert.match(r.notes[0], /does not shoot user-home/)
})

const UK = 'frontend/src/locales/uk/master.json'
const RU = 'frontend/src/locales/ru/user.json'
const SEAM = 'packages/velo-ui/src/i18n.ts'
const VUE = 'frontend/src/components/layout/VHeader.vue'

test('explainChanges: Visual shoots en, so a clean verdict does not prove a change of uk or ru texts', () => {
  for (const file of [UK, RU]) {
    // the .vue next to the catalog is shot and clean, the new copy was not rendered in its language
    const r = explain(homeSheet, [change(1, undefined, [VUE, file])], verdicts({ 1: clean(1) }))
    assert.equal(r.kind, 'unproven', file)
    assert.match(r.notes[0], new RegExp(`${file.replace(/\./g, '\\.')} changes (uk|ru) texts`))
    assert.match(r.notes[0], /Visual shoots en/)
  }
  // the kit seam is a key registry, not a catalog of a language: it stays covered
  const seam = explain(homeSheet, [change(1, undefined, [SEAM])], verdicts({ 1: clean(1) }))
  assert.equal(seam.kind, 'files-only')
  // an en catalog would be rendered; the rule names the shot language, not a list of banned ones
  const en = explain(
    homeSheet,
    [change(1, undefined, ['frontend/src/locales/en/user.json'])],
    verdicts({ 1: clean(1) }),
  )
  assert.equal(en.kind, 'files-only')
})

test('explainChanges: one change of texts among clean ones leaves the sheet unproven', () => {
  const r = explain(
    homeSheet,
    [change(1, undefined, [VUE]), change(2, 'b'.repeat(40), [UK])],
    verdicts({ 1: clean(1), 2: clean(2) }),
  )
  assert.equal(r.kind, 'unproven')
  assert.deepEqual(r.prs, [1, 2])
  assert.doesNotMatch(r.notes.join('\n'), /#1:/)
  assert.match(r.notes.join('\n'), /#2: verdict clean, but/)
})

test('explainChanges: a file that reads instance options is unproven, Visual shoots every option on', () => {
  /** @type {string[][]} */
  const asked = []
  const reads = (/** @type {string} */ sha, /** @type {string} */ file) => {
    asked.push([sha, file])
    return file === VUE
  }
  const r = explain(
    homeSheet,
    [change(1, undefined, [VUE, 'frontend/src/styles/global.css'])],
    verdicts({ 1: clean(1) }),
    screensAt,
    reads,
  )
  assert.equal(r.kind, 'unproven')
  assert.match(r.notes[0], /VHeader\.vue reads instance options/)
  assert.match(r.notes[0], /every option on/)
  assert.ok(asked.some(([sha, file]) => sha === 'a'.repeat(40) && file === VUE))
  // a style file is never opened to look for options
  assert.ok(!asked.some(([, file]) => file.endsWith('.css')))
  // a file that does not read them leaves the change covered
  const plain = explain(
    homeSheet,
    [change(1, undefined, [VUE])],
    verdicts({ 1: clean(1) }),
    screensAt,
    () => false,
  )
  assert.equal(plain.kind, 'files-only')
})

// --- the plan --------------------------------------------------------------------------
const SRC = {
  'frontend/src/components/layout/VHeader.vue': '<template><header /></template>',
  'frontend/src/views/user/HomeView.vue':
    "<script setup>\nimport VHeader from '@/components/layout/VHeader.vue'\nconst title = t('user.title')\n</script>",
  'frontend/src/locales/uk/user.json': '{"user":{"title":"x"}}',
  'frontend/src/locales/ru/user.json': '{"user":{"title":"x"}}',
  'frontend/src/views/user/InboxView.vue':
    "<script setup>\nimport VHeader from '@/components/layout/VHeader.vue'\n</script>",
  'frontend/src/views/user/LonelyView.vue': '<template><p /></template>',
  'frontend/src/views/shells/UserShell.vue': '<template><main /></template>',
  'frontend/src/styles/global.css': 'body {}',
  'frontend/tokens.json': '{}',
}
const repo = { files: new Set(Object.keys(SRC)), read: (p) => (p in SRC ? SRC[p] : null) }
const sheet = (key, id, view, over = {}) => ({
  key,
  id,
  page: GOODO,
  name: key,
  sources: [`frontend/src/views/user/${view}`],
  commit: 'aaaaaaa',
  captured: '2026-12-01T10:00:00.000Z',
  seal: 'v2:5:abcd',
  intact: true,
  ...over,
})
const HEADER = 'frontend/src/components/layout/VHeader.vue'
const REF = 'f'.repeat(40)
const plan = (sheets, over = {}) =>
  restampPlan({
    readsOptions: noReader,
    inventory: { sheets },
    repo,
    ref: REF,
    committedAt: '2026-12-04T09:21:17Z',
    changedSince: () => [HEADER],
    history: () => [{ sha: 'b'.repeat(40), pr: 311, files: [HEADER] }],
    verdictOf: verdicts({ 311: clean(311) }),
    screensAt,
    ...over,
  })

test('restampPlan: a stale sheet of a shot screen, clean verdict, is stamped at the ref with the evidence', () => {
  const r = plan([sheet('sheet:user-home', '1:1', 'HomeView.vue')])
  assert.equal(r.resnap.length, 0)
  assert.equal(r.stamp.length, 1)
  const s = r.stamp[0]
  assert.equal(s.commit, REF)
  assert.equal(s.committedAt, '2026-12-04T09:21:17Z')
  assert.equal(s.was, 'aaaaaaa')
  assert.equal(s.captured, '2026-12-01T10:00:00.000Z')
  assert.deepEqual(s.prs, [311])
  assert.equal(
    s.evidence,
    'no pixel change, visual verdict clean: PR #311 (goodo-brand comparison, screen user-home)',
  )
})

test('restampPlan: a screen Visual does not shoot stays on the resnap list with the reason', () => {
  const r = plan([sheet('sheet:user-inbox', '1:2', 'InboxView.vue')])
  assert.equal(r.stamp.length, 0)
  assert.equal(r.resnap[0].kind, 'unproven')
  assert.match(r.resnap[0].notes[0], /does not shoot user-inbox/)
})

test('restampPlan: a PR with visual-change, a missing verdict, a direct commit send the sheet to the resnap list', () => {
  const home = sheet('sheet:user-home', '1:1', 'HomeView.vue')
  const labelled = visualVerdict(pr(311, { labels: [{ name: 'visual-change' }] }))
  const a = plan([home], { verdictOf: verdicts({ 311: labelled }) })
  assert.equal(a.stamp.length, 0)
  assert.equal(a.resnap[0].kind, 'pixels')
  const b = plan([home], { verdictOf: verdicts({}) })
  assert.equal(b.stamp.length, 0)
  assert.match(b.resnap[0].notes[0], /verdict not found/)
  const c = plan([home], { history: () => [{ sha: 'c'.repeat(40), pr: null, files: [HEADER] }] })
  assert.equal(c.stamp.length, 0)
  assert.match(c.resnap[0].notes[0], /no PR/)
})

test('restampPlan: an earlier change that moved pixels on purpose blocks the stamp of a later clean PR', () => {
  const r = plan([sheet('sheet:user-home', '1:1', 'HomeView.vue')], {
    history: () => [
      { sha: 'b'.repeat(40), pr: 300, files: [HEADER] },
      { sha: 'c'.repeat(40), pr: 311, files: [HEADER] },
    ],
    verdictOf: verdicts({
      300: visualVerdict(pr(300, { labels: [{ name: 'visual-change' }] })),
      311: clean(311),
    }),
  })
  assert.equal(r.stamp.length, 0)
  assert.equal(r.resnap[0].kind, 'pixels')
})

test('restampPlan: a sheet edited after the capture, or without a seal, is never stamped', () => {
  const edited = plan([sheet('sheet:user-home', '1:1', 'HomeView.vue', { intact: false })])
  assert.equal(edited.stamp.length, 0)
  assert.match(edited.resnap[0].notes[0], /edited after the capture/)
  const unsealed = plan([
    sheet('sheet:user-home', '1:1', 'HomeView.vue', { seal: null, intact: null }),
  ])
  assert.equal(unsealed.stamp.length, 0)
  assert.match(unsealed.resnap[0].notes[0], /no seal/)
})

test('restampPlan: a uk catalog change of the Goodo sheet is a resnap, a ru one of a Gold sheet too', () => {
  const home = sheet('sheet:user-home', '1:1', 'HomeView.vue')
  const goodo = plan([home], {
    changedSince: () => [HEADER, 'frontend/src/locales/uk/user.json'],
    history: () => [
      { sha: 'b'.repeat(40), pr: 311, files: [HEADER, 'frontend/src/locales/uk/user.json'] },
    ],
  })
  assert.equal(goodo.stamp.length, 0)
  assert.equal(goodo.resnap[0].kind, 'unproven')
  assert.match(goodo.resnap[0].notes[0], /locales\/uk\/user\.json changes uk texts/)
  const gold = plan([{ ...home, page: GOLD }], {
    changedSince: () => [HEADER, 'frontend/src/locales/ru/user.json'],
    history: () => [
      { sha: 'b'.repeat(40), pr: 311, files: [HEADER, 'frontend/src/locales/ru/user.json'] },
    ],
  })
  assert.equal(gold.stamp.length, 0)
  assert.match(gold.resnap[0].notes[0], /locales\/ru\/user\.json changes ru texts/)
  // the other language is not a dependency of this sheet: it does not hold the stamp back
  const other = plan([home], {
    changedSince: () => [HEADER, 'frontend/src/locales/ru/user.json'],
    history: () => [
      { sha: 'b'.repeat(40), pr: 311, files: [HEADER, 'frontend/src/locales/ru/user.json'] },
    ],
  })
  assert.equal(other.stamp.length, 1)
})

test('restampPlan: a change in a file that reads instance options is a resnap', () => {
  const r = plan([sheet('sheet:user-home', '1:1', 'HomeView.vue')], {
    readsOptions: (/** @type {string} */ _sha, /** @type {string} */ file) => file === HEADER,
  })
  assert.equal(r.stamp.length, 0)
  assert.equal(r.resnap[0].kind, 'unproven')
  assert.match(r.resnap[0].notes[0], /reads instance options/)
})

test('restampPlan: a sheet the changes do not reach is in neither list; an unknown commit is a resnap', () => {
  const lonely = sheet('sheet:user-lonely', '1:3', 'LonelyView.vue')
  const r = plan([lonely, sheet('sheet:user-home', '1:1', 'HomeView.vue', { commit: 'ghost00' })], {
    changedSince: (c) => (c === 'ghost00' ? null : [HEADER]),
  })
  assert.equal(r.stamp.length, 0)
  assert.deepEqual(
    r.resnap.map((s) => [s.id, s.notes[0]]),
    [['1:1', 'commit ghost00 not in the repo']],
  )
})

test('restampPlan: a commit that is not an ancestor of the ref is a resnap; inScope limits the plan', () => {
  const home = sheet('sheet:user-home', '1:1', 'HomeView.vue')
  const lost = plan([home], { history: () => null })
  assert.equal(lost.stamp.length, 0)
  assert.match(lost.resnap[0].notes[0], /not an ancestor/)
  const scoped = plan([home, sheet('sheet:user-inbox', '1:2', 'InboxView.vue')], {
    inScope: (s) => s.id === '1:1',
  })
  assert.deepEqual(
    scoped.stamp.map((s) => s.id),
    ['1:1'],
  )
  assert.equal(scoped.resnap.length, 0)
})

// --- the Figma side ----------------------------------------------------------------------
/** Runs the figma_execute body of stampScript against a fake Figma and FRONT. */
async function runScript(planned, nodes, { writeThrows = false } = {}) {
  /** @type {{ stamp: unknown[][], release: number, acquire: number, wrote: { pages: string[], label: string } | null }} */
  const calls = { stamp: [], release: 0, acquire: 0, wrote: null }
  const FRONT = {
    acquire: () => {
      calls.acquire++
      return Promise.resolve()
    },
    release: () => {
      calls.release++
      return Promise.resolve()
    },
    /** @param {string[]} pages @param {string} label @param {() => Promise<unknown>} fn */
    write: (pages, label, fn) => {
      calls.wrote = { pages, label }
      return writeThrows ? Promise.reject(new Error('СТРАНИЦА ЗАНЯТА')) : fn()
    },
    /** @param {string} id @param {object} m */
    stamp: (id, m) => {
      calls.stamp.push([id, m])
      return Promise.resolve({ sheet: id, stamped: 1 })
    },
  }
  const figma = {
    getNodeByIdAsync: (id) =>
      Promise.resolve(
        nodes[id]
          ? { getPluginData: (k) => nodes[id].data[k] ?? '', intact: nodes[id].intact }
          : null,
      ),
  }
  const body = stampScript(planned, { thread: 'thr_x', task: 'FE-336' })
  const out = await runInNewContext(`(async () => {\n${body}\n})()`, {
    makeFront: () => FRONT,
    c2fSealState: (n) => ({ intact: n.intact }),
    figma,
  }).catch((e) => ({ error: e.message }))
  // the script ran in its own vm context: hand back plain JSON, not objects of another realm
  return { out: JSON.parse(JSON.stringify(out)), calls: JSON.parse(JSON.stringify(calls)) }
}

const planned = () => plan([sheet('sheet:user-home', '1:1', 'HomeView.vue')])

test('stampScript: stamps a sheet that still looks as the plan saw it, with the plan evidence', async () => {
  const { out, calls } = await runScript(planned(), {
    '1:1': { data: { 'c2f:key': 'sheet:user-home', 'c2f:commit': 'aaaaaaa' }, intact: true },
  })
  assert.deepEqual(out.sheets, [{ sheet: '1:1', stamped: 1 }])
  assert.equal(calls.acquire, 1)
  assert.equal(calls.release, 1)
  assert.deepEqual(calls.wrote.pages, [GOODO])
  assert.deepEqual(calls.stamp, [
    [
      '1:1',
      {
        commit: REF,
        committedAt: '2026-12-04T09:21:17Z',
        evidence:
          'no pixel change, visual verdict clean: PR #311 (goodo-brand comparison, screen user-home)',
        captured: '2026-12-01T10:00:00.000Z',
      },
    ],
  ])
})

test('stampScript: a sheet that changed in Figma since the plan is skipped, not stamped', async () => {
  /** @type {[string, any][]} */
  const cases = [
    ['node not found', undefined],
    ['key is', { data: { 'c2f:key': 'sheet:other', 'c2f:commit': 'aaaaaaa' }, intact: true }],
    [
      'commit is bbbbbbb',
      { data: { 'c2f:key': 'sheet:user-home', 'c2f:commit': 'bbbbbbb' }, intact: true },
    ],
    [
      'seal is not intact',
      { data: { 'c2f:key': 'sheet:user-home', 'c2f:commit': 'aaaaaaa' }, intact: false },
    ],
  ]
  for (const [why, node] of cases) {
    const { out, calls } = await runScript(planned(), { '1:1': node })
    assert.equal(calls.stamp.length, 0, why)
    assert.match(String(out.sheets[0].skipped), new RegExp(why))
  }
})

test('stampScript: the lock is released when the write stops', async () => {
  const { out, calls } = await runScript(planned(), {}, { writeThrows: true })
  assert.match(out.error, /СТРАНИЦА ЗАНЯТА/)
  assert.equal(calls.release, 1)
})

// --- states shot by Visual (FE-338) ------------------------------------------------------
test('explainChanges: a state sheet is files-only when a clean verdict covers its state, unproven when no row shoots it', () => {
  const verdictOf = verdicts({ 1: clean(1) })
  const shot = explain(windowSheet, [change(1)], verdictOf, () => STATES_SHOT)
  assert.equal(shot.kind, 'files-only')
  const unshot = explain(windowSheet, [change(1)], verdictOf, () => new Set(['practice-detail']))
  assert.equal(unshot.kind, 'unproven')
  assert.match(unshot.notes.join('\n'), /does not shoot "Запис \(вікно\)" of practice-detail/)
})

// --- files that read the instance options (rule 8) -----------------------------------------
test('readsInstanceOptions: a call of isOptionEnabled reads the options', () => {
  assert.equal(readsInstanceOptions("const on = isOptionEnabled('payments')"), true)
  assert.equal(readsInstanceOptions('v-if="isOptionEnabled (\'stream\')"'), true)
  assert.equal(readsInstanceOptions('const title = t("master.title")'), false)
  assert.equal(readsInstanceOptions(''), false)
  assert.equal(readsInstanceOptions(null), false)
})

for (const wrapper of ['COMPOSER_VOICE_INPUT', 'TEXTAREA_VOICE_INPUT']) {
  test(`readsInstanceOptions: the wrapper ${wrapper} of the llm option reads the options without calling isOptionEnabled`, () => {
    assert.equal(readsInstanceOptions(`<VoiceTextarea v-if="${wrapper}" />`), true)
    assert.equal(readsInstanceOptions(`import { ${wrapper} } from '@/utils/constants'`), true)
    // a longer name is another constant
    assert.equal(readsInstanceOptions(`const x = ${wrapper}_OTHER`), false)
  })
}

test('OPTION_WRAPPERS is every exported constant of utils/constants.ts that is built from isOptionEnabled', () => {
  const source = readFileSync('src/utils/constants.ts', 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
  const wrapped = source
    .split(/^export /m)
    .slice(1)
    .filter((declaration) => /\bisOptionEnabled\s*\(/.test(declaration))
    .map((declaration) => /^(?:const|let|function)\s+(\w+)/.exec(declaration)?.[1])
  assert.deepEqual([...OPTION_WRAPPERS].sort(), wrapped.sort())
})
