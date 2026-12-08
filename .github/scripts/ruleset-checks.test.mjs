#!/usr/bin/env node
// =============================================================================
// VELO CI -- every required status of deploy-machine is there on every PR
// (FE-222)
//
// docs/ci/deploy-machine-ruleset-gate.json names the required statuses by
// their exact job names; the ruleset and the release button read that list. A
// required status that a PR never reports waits in "Expected" forever, and
// that PR cannot merge. One that is skipped because a job before it failed
// counts as passed, and the red PR can merge. This test fails when:
//   - no job, or more than one, carries the name (renamed or duplicated); a
//     name with `${{ }}` counts when it could come out as the required one;
//   - any workflow has a job this reader cannot name, which could be a second
//     check under a required name. It reads two-space job keys, four-space
//     keys inside them and a `name:` on one line, plain or quoted with no
//     escapes;
//   - the job gets a matrix (its name then carries the cell);
//   - the job becomes a call of a reusable workflow (`uses:` -- it reports as
//     "caller / job" when it runs and as "caller" when skipped);
//   - the job has `needs` and its `if:` is not `always()` alone (a failure
//     upstream skips it, and GitHub takes "skipped" for success); a longer
//     condition, `always() && ...`, is refused too;
//   - its workflow has no `pull_request:` block read here (an inline `on:`,
//     `pull_request: { ... }`, other indentation), or filters it by `paths`,
//     `paths-ignore`, `branches-ignore`, `branches` without deploy-machine or
//     with a `!` pattern, or `types` without opened, synchronize and reopened
//     (some PRs then never start it). `branches` and `types` are read as
//     inline lists only.
// It does not check what a job does with a failure: whether a job under
// `always()` reads the results it needs, and `continue-on-error`, are left to
// review. The docs point here instead of repeating this list. It also holds
// who may bypass the ruleset: users other than the front agents' account,
// organisation owners and deploy keys, no other kind of actor.
//
// A job without `needs` that its own `if:` skips is fine: GitHub reports it
// as "skipped" under the same static name, and that satisfies the status.
//
// Run by the scope job of ci.yml next to ci-gate.test.mjs.
// Locally: node --test .github/scripts/ruleset-checks.test.mjs
// Node stdlib only: workflows are read line by line, not parsed as YAML
// (two-space keys under `on:` and `jobs:`, four-space keys inside them).
// =============================================================================
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import assert from 'node:assert/strict'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const WORKFLOWS = join(ROOT, '.github', 'workflows')
const RULESET = join(ROOT, 'docs', 'ci', 'deploy-machine-ruleset-gate.json')
const GITHUB_ACTIONS_APP = 15368

const ruleset = JSON.parse(readFileSync(RULESET, 'utf8'))
const ruleOf = (type) => ruleset.rules.find((r) => r.type === type)
const required = ruleOf('required_status_checks').parameters.required_status_checks

const unquote = (text) => text.trim().replace(/^(["'])(.*)\1$/, '$2')
// A `#` starts a comment, except inside a quoted value or list item.
const uncomment = (text) =>
  text.replace(/(?<=^\s*|[[,]\s*)("[^"]*"|'[^']*')|(^|\s)#.*$/g, (_, quoted) => quoted ?? '').trim()
const keyAt = (indent) => new RegExp(`^ {${indent}}(["']?)([A-Za-z0-9_-]+)\\1:(.*)$`)
const [TWO_SPACE_KEY, FOUR_SPACE_KEY] = [keyAt(2), keyAt(4)]
/** `[a, 'b'] # why` -> ['a', 'b']; a block list or a scalar -> []. */
const inlineList = (value) => (/^\[(.*)\]$/.exec(uncomment(value))?.[1] ?? '').split(',').map(unquote)

/** The lines of a top-level block (`on:` or `jobs:`), comments dropped. */
function block(lines, key) {
  const start = lines.findIndex((l) => l === `${key}:` || l === `'${key}':` || l === `"${key}":`)
  if (start < 0) return null
  const out = []
  for (const line of lines.slice(start + 1)) {
    // Comments first: one in column 0 does not end the block.
    if (/^\s*#/.test(line) || !line.trim()) continue
    if (/^\S/.test(line)) break
    out.push(line)
  }
  return out
}

/** Two-space children of a block: key -> their own lines. */
function children(lines) {
  const found = new Map()
  let current = null
  for (const line of lines) {
    const key = TWO_SPACE_KEY.exec(line)
    if (key) {
      current = [uncomment(key[3])].filter(Boolean)
      found.set(key[2], current)
    } else if (current) current.push(line)
  }
  return found
}

/** The four-space keys of a job or an event: key -> the rest of its line. */
function keysOf(lines) {
  const found = lines.map((l) => FOUR_SPACE_KEY.exec(l)).filter(Boolean)
  return new Map(found.map((m) => [m[2], m[3].trim()]))
}

// One line: plain (no YAML indicator first), or quoted with no escapes.
const READABLE_NAME = /^([^-?:,[\]{}#&*!|>'"%@`\s].*|'[^']*'|"[^"\\]*")$/

/** A job's `name:` (undefined: it has none), or null when it cannot be told. */
function nameOf(body) {
  // Nothing at four spaces or less but keys and the items of their lists.
  const known = (l) => !/^ {0,4}\S/.test(l) || FOUR_SPACE_KEY.test(l) || /^ {4}- /.test(l)
  if (!/^ {4}\S/.test(body[0] ?? '') || !body.every(known)) return null
  const at = body.findIndex((l) => FOUR_SPACE_KEY.exec(l)?.[2] === 'name')
  if (at < 0) return undefined
  const value = uncomment(FOUR_SPACE_KEY.exec(body[at])[3])
  // A deeper line after `name:` folds into it.
  return READABLE_NAME.test(value) && !/^ {5}/.test(body[at + 1] ?? '') ? unquote(value) : null
}

function readWorkflow(file, text) {
  const lines = text.split('\n')
  const entries = block(lines, 'jobs') ?? []
  const jobs = [...children(entries)].map(([key, body]) => {
    const own = keysOf(body)
    return {
      key,
      name: nameOf(body),
      matrix: own.has('strategy'),
      call: own.has('uses'),
      needs: own.has('needs'),
      condition: uncomment(own.get('if') ?? ''),
    }
  })
  const unread = jobs
    .filter((j) => j.name === null)
    .map((j) => `${file} job ${j.key}: this reader cannot name it`)
  if (!TWO_SPACE_KEY.test(entries[0] ?? '')) unread.push(`${file}: its jobs are not read`)
  return { file, on: children(block(lines, 'on') ?? []), jobs, unread }
}

const literal = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** Whether a job's name is `context`, or an expression in it could make it so. */
const carries = (name, context) =>
  !!name && new RegExp(`^${name.split(/\$\{\{.*\}\}/).map(literal).join('.*')}$`).test(context)

/** Why a PR could merge without this status's own verdict, or never merge. */
function problemsOf(context, workflows) {
  const unread = workflows.flatMap((w) => w.unread)
  if (unread.length) return unread
  const hits = workflows.flatMap((w) =>
    w.jobs.filter((j) => carries(j.name, context)).map((job) => ({ job, w })),
  )
  if (hits.length !== 1) return [`expected one job named "${context}", found ${hits.length}`]
  const [{ job, w }] = hits
  const problems = []
  const say = (why) => problems.push(`${w.file} job ${job.key}: ${why}`)

  if (job.matrix) say('a matrix job reports under its cell, not under its name')
  if (job.call) say('a `uses:` job reports as "caller / job", not under its name')
  if (job.needs && !/^(always\(\)|\$\{\{\s*always\(\)\s*\}\})$/.test(job.condition)) {
    say('`needs` without `if: always()`: a failure upstream skips it, and a skip passes')
  }

  const pr = w.on.get('pull_request')
  if (!pr) {
    say('no `pull_request:` block this reader knows')
    return problems
  }
  if (pr.length && !/^ {4}\S/.test(pr[0])) {
    say('pull_request is not written as four-space keys, its filters cannot be read')
    return problems
  }
  const own = keysOf(pr)
  for (const filter of ['paths', 'paths-ignore', 'branches-ignore']) {
    if (own.has(filter)) say(`pull_request has \`${filter}\`, some PRs never start it`)
  }
  if (own.has('branches')) {
    const branches = inlineList(own.get('branches'))
    // Whole entries, not a substring: `deploy-machine-v2` is another branch.
    if (!branches.includes('deploy-machine')) {
      say('pull_request branches miss deploy-machine (inline list expected)')
    }
    // GitHub reads the patterns in order: a later `!` takes a branch out.
    if (branches.some((b) => b.startsWith('!'))) {
      say('pull_request branches have a `!` pattern, which can take deploy-machine out')
    }
  }
  if (own.has('types')) {
    const types = inlineList(own.get('types'))
    for (const t of ['opened', 'synchronize', 'reopened']) {
      if (!types.includes(t)) say(`pull_request types miss ${t}`)
    }
  }
  return problems
}

const workflows = readdirSync(WORKFLOWS)
  .filter((f) => /\.ya?ml$/.test(f))
  .map((file) => readWorkflow(file, readFileSync(join(WORKFLOWS, file), 'utf8')))

test('the ruleset requires CI — gate, merge commits only, from GitHub Actions', () => {
  assert.ok(
    required.some((c) => c.context === 'CI — gate'),
    'CI — gate is not required',
  )
  for (const c of required) {
    assert.equal(c.integration_id, GITHUB_ACTIONS_APP, `${c.context}: not pinned to GitHub Actions`)
  }
  assert.deepEqual(ruleOf('pull_request').parameters.allowed_merge_methods, ['merge'])
  assert.deepEqual(ruleset.conditions.ref_name.include, ['refs/heads/deploy-machine'])
})

// -- who may bypass the ruleset -----------------------------------------------

const BACKEND = 26777248 // inzoddwetrust, delivers by direct push (BE-285)
const FRONT_AGENTS = 40345316 // sstark21, an admin of the repository

const KINDS = ['User', 'OrganizationAdmin', 'DeployKey']

const isBackend = (a) => a.actor_type === 'User' && a.actor_id === BACKEND
const isMachine = (a) => a.actor_type === 'DeployKey'

/** What is wrong with a bypass list: too wide, or too narrow to deliver. */
function bypassProblems(actors) {
  const problems = []
  for (const a of actors) {
    const who = `${a.actor_type} ${a.actor_id}`
    // An allow list. A role or a team holds the front agents, and an app such
    // as GitHub Actions acts for whatever workflow they write.
    const own = a.actor_type === 'User' && Number(a.actor_id) === FRONT_AGENTS
    if (own || !KINDS.includes(a.actor_type)) {
      problems.push(`${who}: may reach the front agents`)
    }
    // Every mode but pull_request (an omitted one is `always`) lets a push past.
    if (a.bypass_mode !== 'pull_request' && !isBackend(a) && !isMachine(a)) {
      problems.push(`${who}: may push past the rules`)
    }
  }
  const always = actors.filter((a) => a.bypass_mode === 'always')
  if (!always.some(isBackend)) problems.push('the backend has no `always`: its push is rejected')
  if (!always.some(isMachine)) problems.push('the deploy machine cannot push its types')
  return problems
}

test('the backend pushes past the ruleset, the front agents do not', () => {
  assert.deepEqual(bypassProblems(ruleset.bypass_actors), [])
})

test('the bypass guard holds the property, not one list', () => {
  const backend = { actor_id: BACKEND, actor_type: 'User', bypass_mode: 'always' }
  const machine = { actor_id: null, actor_type: 'DeployKey', bypass_mode: 'always' }
  const owner = { actor_id: 1, actor_type: 'OrganizationAdmin', bypass_mode: 'pull_request' }
  const another = { actor_id: 7, actor_type: 'User', bypass_mode: 'pull_request' }
  assert.deepEqual(bypassProblems([machine, owner, another, backend]), [])
  const refused = [
    [/front agents/, [backend, machine, { ...another, actor_type: 'RepositoryRole' }]],
    [/front agents/, [backend, machine, { ...another, actor_type: 'Team' }]],
    [/front agents/, [backend, machine, { ...another, actor_id: FRONT_AGENTS }]],
    [/front agents/, [backend, machine, { ...another, actor_id: String(FRONT_AGENTS) }]],
    [/front agents/, [backend, machine, { ...another, actor_type: 'Integration' }]],
    [/front agents/, [backend, machine, { ...another, actor_type: 'EnterpriseOwner' }]],
    [/push past/, [backend, machine, { ...owner, bypass_mode: 'always' }]],
    [/push past/, [backend, machine, { ...owner, bypass_mode: 'exempt' }]],
    [/push past/, [backend, machine, { actor_id: 7, actor_type: 'User' }]],
    [/backend has no/, [machine]],
    [/backend has no/, [{ ...backend, bypass_mode: 'pull_request' }, machine]],
    [/deploy machine/, [backend]],
  ]
  for (const [why, actors] of refused) {
    assert.match(bypassProblems(actors).join('\n'), why, JSON.stringify(actors))
  }
})

for (const { context } of required) {
  test(`"${context}" answers on every PR to deploy-machine`, () => {
    assert.deepEqual(problemsOf(context, workflows), [])
  })
}

// -- the guard on examples of its own (docs/testing.md, rules 8 and 23) -------

const PR = '  pull_request:\n'
const JOB = '  job:\n    name: the check\n'
const judge = (on, jobs = JOB) =>
  problemsOf('the check', [readWorkflow('w.yml', `on:\n${on}jobs:\n${jobs}`)])

test('the guard passes the forms in which every PR gets its answer', () => {
  const forms = [
    [PR],
    [`${PR}    branches: [deploy-machine]\n`],
    [`${PR}    branches: [test, 'deploy-machine'] # the trunk\n`],
    [`${PR}    types: [opened, synchronize, reopened, labeled] # labels\n`],
    [`${PR}    branches: ['release #1', deploy-machine]\n`],
    [PR, '  job:\n    name: the check # why\n'],
    [PR, `  job:\n    name: 'the check'\n`],
    [PR, '  job:\n    name: "the check" # why\n'],
    [PR, `${JOB}  other:\n    name: another (\${{ matrix.x }})\n`],
    [PR, `${JOB}    needs:\n    - a\n    if: always()\n`],
    [PR, `${JOB}    if: github.actor != 'x'\n`],
    [PR, `${JOB}    needs: [a]\n    if: always()\n`],
    [PR, `${JOB}    needs: a\n    if: \${{ always() }} # even after a failure\n`],
  ]
  for (const [on, jobs] of forms) assert.deepEqual(judge(on, jobs), [], on + (jobs ?? ''))
})

test('the guard refuses each form that loses the answer', () => {
  const forms = [
    [/found 0/, PR, '  job:\n    name: renamed\n'],
    [/found 2/, PR, `${JOB}  twin:\n    name: the check\n`],
    [/found 2/, PR, `${JOB}  twin:\n    name: the check # twin\n`],
    [/found 2/, PR, `${JOB}# a note\n  twin:\n    name: the check\n`],
    [/found 2/, PR, `${JOB}  twin:\n    name: \${{ 'the check' }}\n`],
    [/found 2/, PR, `${JOB}  twin:\n    name: the \${{ matrix.x }}\n`],
    [/cannot name/, PR, `${JOB}  twin:\n    name: >-\n      the check\n`],
    [/cannot name/, PR, `${JOB}  twin:\n    name: |-\n      the check\n`],
    [/cannot name/, PR, `${JOB}  twin:\n    name: "the\\x20check"\n`],
    [/cannot name/, PR, `${JOB}  twin:\n    name: &n the check\n`],
    [/cannot name/, PR, `${JOB}  twin:\n    name: the\n      check\n`],
    [/cannot name/, PR, `${JOB}  twin:\n    name:\n      the check\n`],
    [/cannot name/, PR, `${JOB}  twin:\n    name : the check\n`],
    [/cannot name/, PR, `${JOB}  twin :\n    name: the check\n`],
    [/cannot name/, PR, `${JOB}  twin: { name: the check }\n`],
    [/cannot name/, PR, `${JOB}  twin:\n      name: the check\n`],
    [/jobs are not read/, PR, '    job:\n        name: the check\n'],
    [/matrix/, PR, `${JOB}    strategy:\n      matrix:\n        x: [1]\n`],
    [/caller/, PR, `${JOB}    uses: ./.github/workflows/x.yml\n`],
    [/upstream/, PR, `${JOB}    needs: [a]\n`],
    [/upstream/, PR, `${JOB}    needs: a\n    if: success() # not always()\n`],
    [/no `pull_request:`/, '  push:\n'],
    [/no `pull_request:`/, '  pull_request_target:\n'],
    [/four-space/, '  pull_request: { paths: [backend/**] }\n'],
    [/four-space/, `${PR}      paths:\n        - backend/**\n`],
    [/`paths`/, `${PR}    paths:\n      - backend/**\n`],
    [/`paths`/, `${PR}# a note\n    paths:\n      - backend/**\n`],
    [/`paths-ignore`/, `${PR}    'paths-ignore': [docs/**]\n`],
    [/`branches-ignore`/, `${PR}    branches-ignore: [x]\n`],
    [/branches miss/, `${PR}    branches: [test] # deploy-machine\n`],
    [/branches miss/, `${PR}    branches: [test, deploy-machine-v2]\n`],
    [/branches miss/, `${PR}    branches: [test, old/deploy-machine]\n`],
    [/branches miss/, `${PR}    branches:\n      - deploy-machine\n`],
    [/`!` pattern/, `${PR}    branches: [deploy-machine, '!deploy-machine']\n`],
    [/types miss synchronize/, `${PR}    types: [opened, reopened]\n`],
    [/types miss opened/, `${PR}    types: [labeled] # opened, synchronize, reopened\n`],
  ]
  for (const [why, on, jobs] of forms) {
    assert.match(judge(on, jobs).join('\n'), why, on + (jobs ?? ''))
  }
})
