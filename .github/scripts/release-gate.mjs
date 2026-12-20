#!/usr/bin/env node
// =============================================================================
// VELO CI -- the gate of a release (BE-239): .github/workflows/release.yml
//
// A release of velo is a tag vX.Y.Z on a commit of deploy-machine. The deploy
// machine installs prod and preview from such tags alone and does not run the
// product's tests there, so the tag IS the proof that the commit was checked.
// This script holds the three questions the button asks before it makes one.
//
//   plan    -- the tag: v<version of the root package.json> (the one place of
//              the product's version), X.Y.Z, not made yet, after the last
//              vX.Y.Z tag by number (v1.10.0 is after v1.9.0), the last tag
//              an ancestor of the commit and at least one commit since it.
//              Writes TAG, LAST (empty for the first release) and SHA to
//              $GITHUB_ENV.
//   checks  -- every status docs/ci/deploy-machine-ruleset-gate.json requires
//              is green -- the one list for the ruleset and the release. A
//              check whose workflow runs on a push to deploy-machine must be
//              `success` on the commit itself; a check that runs on PRs
//              alone (labels, commit subjects, the visual verdict) has no
//              run on a commit of the branch, so it must be `success` or
//              `skipped` (what the ruleset accepts) on the head of the PR
//              this commit merged; a merge commit no PR made is refused.
//              Which of the two a check is, is read from its workflow, not
//              listed here. The latest run of a name from GitHub Actions
//              decides; one that is still queued or running refuses at once
//              -- no waiting.
//              A COMMIT OF A DIRECT PUSH (BE-285; one parent -- the owner,
//              02.12: the backend is delivered by direct push, no branches
//              and no PRs, ever): no PR made it, so the PR-only checks (the
//              bundle, the visual verdict) are not the release's to ask;
//              the checks of the push are, as for every commit.
//   subjects -- (part of checks, BE-285) every commit the trunk itself took
//              since the last tag -- its first-parent line, merges left out,
//              so the direct pushes and never a PR's own commits, which
//              `commit subjects` judged in their PR -- passes
//              scripts/check-commit-msg.sh --ci, the very rule of `commit
//              subjects`. The deploy machine's own commits (the types step,
//              author <name>@pridem.invalid) are not judged: commit subjects
//              leaves a bot's PR alone the same way. With no last tag the
//              whole first-parent history is judged -- loud, never skipped.
//   notes   -- the release notes: the `Task:` trailers of the commits since
//              the last tag, each key once, with the subject of its first
//              commit titled `KEY-N: ...` (else of its first commit). The
//              first release gets one line.
//
// A refusal prints its reason and exits 1; nothing is made before all three
// passed (release.yml makes the tag only after them).
//
// The workflow files are read line by line, by the rules of .github/scripts/
// ruleset-checks.test.mjs (two-space keys under `on:` and `jobs:`, four-space
// keys inside them, comments dropped, a `name:` on one line), stricter under
// `on:` and `push:`: a form this reader does not know is a refusal, never a
// guess. A job it cannot name refuses in ANY workflow -- it could be a second
// check under a required name. So do `push:` branches with a `!`, and with a
// pattern in a list that does not name deploy-machine. A job without `name:`
// (its key) and a name with `${{ }}` count when they could be a required one,
// but only a `name:` that spells it out answers for it.
//
// The same rule of a green commit -- checkInputs, then checkProblems -- is
// what .github/scripts/velo-dev-update.mjs asks before velo-dev takes a
// commit (BE-399). It is used there, not copied.
//
// Node stdlib only; tested by release-gate.test.mjs (run by the scope job of
// ci.yml and by release.yml before the gate).
// Usage: node .github/scripts/release-gate.mjs plan|checks|notes
// =============================================================================
import { execFileSync } from 'node:child_process'
import { appendFileSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
export const BRANCH = 'deploy-machine'
export const GITHUB_ACTIONS_APP = 15368

const NUMBER = '(0|[1-9][0-9]*)'
const VERSION = new RegExp(`^${NUMBER}\\.${NUMBER}\\.${NUMBER}$`)
const RELEASE_TAG = new RegExp(`^v${NUMBER}\\.${NUMBER}\\.${NUMBER}$`)
const TASK = /^([A-Z][A-Z0-9]*)-([0-9]+)$/

/** A reason not to release: printed as is, exit 1. */
export class Refusal extends Error {}

// -- plan ---------------------------------------------------------------------

/** The product's version from the text of the root package.json. */
export function productVersion(text) {
  let pkg
  try {
    pkg = JSON.parse(text)
  } catch {
    throw new Refusal('package.json is not JSON')
  }
  const version = pkg?.version
  if (typeof version !== 'string' || !VERSION.test(version)) {
    throw new Refusal(`package.json: version ${JSON.stringify(version)} is not X.Y.Z`)
  }
  return version
}

const numbers = (tag) => tag.slice(1).split('.').map(BigInt)

/** Release tags by number, not by text: <0, 0, >0. */
export function compareTags(a, b) {
  const [x, y] = [numbers(a), numbers(b)]
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1
  return 0
}

/** The highest vX.Y.Z among the tags; other tags are not releases. */
export function lastTag(tags) {
  const releases = tags.filter((t) => RELEASE_TAG.test(t)).sort(compareTags)
  return releases.at(-1) ?? null
}

/** The tag of this release and the last one before it (null: the first). */
export function planTag(version, tags) {
  const tag = `v${version}`
  if (tags.includes(tag)) {
    throw new Refusal(
      `${tag} exists: this version is released -- raise the version in the root package.json`,
    )
  }
  const last = lastTag(tags)
  if (last && compareTags(tag, last) <= 0) {
    throw new Refusal(`${tag} is not after the last release ${last}`)
  }
  return { tag, last }
}

// -- checks: which required check runs where ---------------------------------

const unquote = (text) => text.trim().replace(/^(["'])(.*)\1$/, '$2')
// A `#` starts a comment, except inside a quoted value or list item.
const uncomment = (text) =>
  text.replace(/(?<=^\s*|[[,]\s*)("[^"]*"|'[^']*')|(^|\s)#.*$/g, (_, quoted) => quoted ?? '').trim()
const keyAt = (indent) => new RegExp(`^ {${indent}}(["']?)([A-Za-z0-9_-]+)\\1:(.*)$`)
const [TWO_SPACE_KEY, FOUR_SPACE_KEY] = [keyAt(2), keyAt(4)]

/** Whether every line not deeper than `indent` is a key or a list item there. */
const onlyKeys = (lines, indent) => {
  const key = keyAt(indent)
  const item = `${' '.repeat(indent)}- `
  return lines.every((l) => l.search(/\S/) > indent || key.test(l) || l.startsWith(item))
}
/** Whether the own lines of a job or an event are written as four-space keys. */
const fourSpaceBody = (body) => FOUR_SPACE_KEY.test(body[0] ?? '') && onlyKeys(body, 4)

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

/** Two-space children of a block: key -> [inline value?, ...own lines]. */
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

// One line: plain (no YAML indicator first), or quoted with no escapes.
const READABLE_NAME = /^([^-?:,[\]{}#&*!|>'"%@`\s].*|'[^']*'|"[^"\\]*")$/

/** A job's `name:` (undefined: it has none), or null when it cannot be told. */
function nameOf(body) {
  if (!fourSpaceBody(body)) return null
  const at = body.findIndex((l) => FOUR_SPACE_KEY.exec(l)?.[2] === 'name')
  if (at < 0) return undefined
  const value = uncomment(FOUR_SPACE_KEY.exec(body[at])[3])
  // A deeper line after `name:` folds into it.
  return READABLE_NAME.test(value) && !/^ {5}/.test(body[at + 1] ?? '') ? unquote(value) : null
}

/**
 * A workflow file's triggers and jobs; `unread`: why its jobs cannot all be
 * named. `on` is null when the block is not one this reader knows.
 */
export function readWorkflow(file, text) {
  const lines = text.split('\n')
  const on = block(lines, 'on')
  const entries = block(lines, 'jobs') ?? []
  const jobs = [...children(entries)].map(([key, body]) => ({ key, name: nameOf(body) }))
  const unread = jobs
    .filter((j) => j.name === null)
    .map((j) => `${file} job ${j.key}: this gate cannot name it`)
  if (!TWO_SPACE_KEY.test(entries[0] ?? '')) unread.push(`${file}: its jobs are not read`)
  return { file, on: on && onlyKeys(on, 2) ? children(on) : null, jobs, unread }
}

/** Every workflow of the repository at `root`. */
export function workflowsAt(root) {
  const dir = join(root, '.github', 'workflows')
  return readdirSync(dir)
    .filter((f) => /\.ya?ml$/.test(f))
    .map((f) => readWorkflow(f, readFileSync(join(dir, f), 'utf8')))
}

/** The required statuses of the ruleset at `root`. */
export function requiredAt(root) {
  const text = readFileSync(join(root, 'docs', 'ci', 'deploy-machine-ruleset-gate.json'), 'utf8')
  const rule = JSON.parse(text).rules.find((r) => r.type === 'required_status_checks')
  const names = rule?.parameters?.required_status_checks?.map((c) => c.context) ?? []
  if (!names.length)
    throw new Refusal('the ruleset requires no status: nothing to hold a release to')
  return names
}

/** Whether a `push:` trigger starts on every push to deploy-machine. */
function pushesTo(file, name, push) {
  if (!push.length) return true
  if (!fourSpaceBody(push))
    throw new Refusal(`${file}: push is not written as four-space keys this gate reads`)
  const keys = new Map(
    push
      .map((l) => FOUR_SPACE_KEY.exec(l))
      .filter(Boolean)
      .map((m) => [m[2], m[3]]),
  )
  const other = [...keys.keys()].filter((k) => k !== 'branches')
  if (other.length)
    throw new Refusal(
      `${file}: push has \`${other.join('`, `')}\`: "${name}" may not run on every commit`,
    )
  if (!keys.has('branches')) return true
  const list = /^\[(.*)\]$/.exec(uncomment(keys.get('branches')))
  if (!list) throw new Refusal(`${file}: push branches are not an inline list`)
  const branches = list[1].split(',').map(unquote)
  // GitHub reads the patterns in order: a later `!` takes a branch out.
  if (branches.some((b) => b.startsWith('!')))
    throw new Refusal(`${file}: push branches have a \`!\` pattern`)
  if (branches.includes(BRANCH)) return true
  if (branches.some((b) => /[*?+[]/.test(b)))
    throw new Refusal(`${file}: push branches have a pattern this gate does not match`)
  return false
}

const literal = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** Whether a job's name is `context`, or an expression in it could make it so. */
const carries = (name, context) =>
  new RegExp(
    `^${name
      .split(/\$\{\{.*\}\}/)
      .map(literal)
      .join('.*')}$`,
  ).test(context)

/**
 * Where each required check runs: 'push' -- on every push to deploy-machine,
 * so on the commit itself; 'pr' -- on pull requests alone. A form that says
 * neither for sure (a `paths` filter, an inline `on:`, no such job, a job that
 * cannot be named) refuses.
 */
export function classify(required, workflows) {
  const unread = workflows.flatMap((w) => w.unread)
  if (unread.length) throw new Refusal(unread.join('\n'))
  const kinds = new Map()
  for (const name of required) {
    // Every job that could report under it: one without `name:` does under
    // its key.
    const hits = workflows.flatMap((w) =>
      w.jobs.filter((j) => carries(j.name ?? j.key, name)).map((j) => ({ j, w })),
    )
    if (hits.length !== 1)
      throw new Refusal(`"${name}": ${hits.length} jobs carry this name, one expected`)
    const [{ j, w }] = hits
    // A key or an expression only might be it: `pr` read from such a job would
    // drop the check from a direct push.
    if (j.name !== name)
      throw new Refusal(`${w.file} job ${j.key}: "${name}" is not spelled out in its \`name:\``)
    if (!w.on) throw new Refusal(`${w.file}: no \`on:\` block this gate can read`)
    const push = w.on.get('push')
    if (push && pushesTo(w.file, name, push)) {
      kinds.set(name, 'push')
      continue
    }
    if (!w.on.has('pull_request'))
      throw new Refusal(`${w.file}: "${name}" runs neither on a push to ${BRANCH} nor on a PR`)
    kinds.set(name, 'pr')
  }
  return kinds
}

// -- checks: the verdicts -----------------------------------------------------

/** The run of `name` that decides: GitHub Actions' newest (highest id). */
export function latestRun(runs, name) {
  return runs
    .filter((r) => r.name === name && r.app?.id === GITHUB_ACTIONS_APP)
    .reduce((best, r) => (best && best.id > r.id ? best : r), null)
}

/** null when the run passes, else why not. */
export function runProblem(run, accepted) {
  if (!run) return 'no run'
  if (run.status !== 'completed') return `still ${run.status}`
  if (!accepted.includes(run.conclusion)) return run.conclusion
  return null
}

/** The PR into deploy-machine whose merge commit is `sha`, or null. */
export function mergedPull(pulls, sha) {
  const hits = pulls.filter(
    (p) => p.merged_at && p.base?.ref === BRANCH && p.merge_commit_sha === sha,
  )
  if (hits.length > 1) throw new Refusal(`${hits.length} PRs claim ${sha} as their merge commit`)
  return hits[0] ?? null
}

/**
 * Every reason the required checks do not let `sha` be released. `direct`:
 * the commit of a direct push (one parent) -- the PR-only checks are not
 * asked of it (header, BE-285).
 */
export function checkProblems({ kinds, sha, shaRuns, pull, headRuns, direct = false }) {
  const problems = []
  for (const [name, kind] of kinds) {
    if (kind === 'push') {
      const why = runProblem(latestRun(shaRuns.get(name) ?? [], name), ['success'])
      if (why) problems.push(`"${name}" on ${sha}: ${why}`)
    } else if (direct) {
      continue
    } else if (!pull) {
      problems.push(`"${name}" runs on PRs alone, and no PR into ${BRANCH} merged ${sha}`)
    } else {
      const why = runProblem(latestRun(headRuns.get(name) ?? [], name), ['success', 'skipped'])
      if (why)
        problems.push(`"${name}" on the head of PR #${pull.number} (${pull.head.sha}): ${why}`)
    }
  }
  return problems
}

// -- subjects (BE-285) --------------------------------------------------------

/** The author domain of the deploy machine's own commits (pridem's types
 * step commits as <commit_as>@pridem.invalid). */
export const MACHINE_EMAIL = '@pridem.invalid'

/**
 * Every reason the subjects of `commits` -- [{sha, email, message}], the
 * trunk's own commits since the last tag -- do not pass. `judge(message)`
 * is the rule of `commit subjects`: null when the message passes, else why.
 */
export function subjectProblems(commits, judge) {
  const problems = []
  for (const { sha, email, message } of commits) {
    if (email.endsWith(MACHINE_EMAIL)) continue
    const why = judge(message)
    if (why) problems.push(`the subject of ${sha.slice(0, 12)}: ${why}`)
  }
  return problems
}

/** Every reason not to release: the checks and the subjects (BE-285). */
export function releaseProblems({ commits, judge, ...checks }) {
  return [...checkProblems(checks), ...subjectProblems(commits, judge)]
}

/** A commit of a direct push: one parent (a merge has two). */
export function isDirectPush(sha, cwd = ROOT) {
  const line = execFileSync('git', ['rev-list', '--parents', '-n', '1', sha], {
    cwd,
    encoding: 'utf8',
  })
  return line.trim().split(' ').length - 1 === 1
}

/** scripts/check-commit-msg.sh --ci on a message: null, or its complaint. */
export function checkCommitMsg(message) {
  try {
    execFileSync('bash', [join(ROOT, 'scripts', 'check-commit-msg.sh'), '--ci', '-'], {
      input: message,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    return null
  } catch (error) {
    const said = `${error.stderr ?? ''}${error.stdout ?? ''}`.trim().split('\n')[0]
    return said || `check-commit-msg.sh exited ${error.status}`
  }
}

/**
 * The trunk's own commits of the range, newest first (header, subjects):
 * [{sha, email, message}]. `cwd`: the repository (a test's own).
 */
export function trunkCommits(last, sha, cwd = ROOT) {
  const run = (...args) =>
    execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 256 << 20 })
  const range = last ? `${last}..${sha}` : sha
  return run('rev-list', '--first-parent', '--no-merges', range)
    .split('\n')
    .filter(Boolean)
    .map((commit) => ({
      sha: commit,
      email: run('show', '-s', '--format=%ae', commit).trim(),
      message: run('show', '-s', '--format=%B', commit),
    }))
}

// -- notes ----------------------------------------------------------------------

/** The output of `git log --format=<LOG_FORMAT>` as commits, newest first. */
export const LOG_FORMAT = '%H%x1f%s%x1f%(trailers:key=Task,valueonly,separator=%x1e)%x1d'
export function parseLog(text) {
  return text
    .split('\x1d')
    .map((r) => r.replace(/^\s+/, ''))
    .filter(Boolean)
    .map((record) => {
      const [sha, subject, trailers = ''] = record.split('\x1f')
      const tasks = trailers
        .split('\x1e')
        .map((t) => t.trim())
        .filter(Boolean)
      return { sha, subject, tasks }
    })
}

const byKey = (a, b) => {
  const [, ta, na] = TASK.exec(a)
  const [, tb, nb] = TASK.exec(b)
  return ta === tb ? Number(na) - Number(nb) : ta < tb ? -1 : 1
}

/** The release notes; `commits` newest first, as git log gives them. */
export function releaseNotes({ sha, last, commits }) {
  if (!last) return `First release of velo, at ${sha}.\n`
  // Oldest first: a key's line is the subject of its first commit that is
  // titled by that key, else of its first commit at all.
  const subjects = new Map()
  const titled = new Set()
  let malformed = 0
  for (const { subject, tasks } of [...commits].reverse()) {
    for (const task of tasks) {
      if (!TASK.test(task)) {
        malformed++
        continue
      }
      const own = subject.startsWith(`${task}: `)
      if (titled.has(task) || (subjects.has(task) && !own)) continue
      subjects.set(task, own ? subject.slice(task.length + 2) : subject)
      if (own) titled.add(task)
    }
  }
  const out = [`${commits.length} commits since ${last}.`, '']
  if (subjects.size)
    for (const task of [...subjects.keys()].sort(byKey))
      out.push(`- ${task}: ${subjects.get(task)}`)
  else out.push(`No \`Task:\` trailer in these commits.`)
  if (malformed) out.push('', `${malformed} \`Task:\` trailers not of the form KEY-N are left out.`)
  return out.join('\n') + '\n'
}

// -- the commands ---------------------------------------------------------------

const git = (...args) =>
  execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 256 << 20 })

function env(name) {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is not set`)
  return value
}

function plan() {
  const sha = env('GITHUB_SHA')
  if (env('GITHUB_REF') !== `refs/heads/${BRANCH}`) {
    throw new Refusal(`a release is run on ${BRANCH}, not on ${process.env.GITHUB_REF}`)
  }
  if (git('rev-parse', 'HEAD').trim() !== sha) throw new Refusal(`the checkout is not ${sha}`)
  const version = productVersion(readFileSync(join(ROOT, 'package.json'), 'utf8'))
  const { tag, last } = planTag(version, git('tag', '--list').split('\n').filter(Boolean))
  if (last) {
    try {
      git('merge-base', '--is-ancestor', last, sha)
    } catch {
      throw new Refusal(`the last release ${last} is not an ancestor of ${sha}`)
    }
    if (Number(git('rev-list', '--count', `${last}..${sha}`).trim()) === 0) {
      throw new Refusal(`no commit since ${last}: nothing to release`)
    }
  }
  appendFileSync(env('GITHUB_ENV'), `TAG=${tag}\nLAST=${last ?? ''}\nSHA=${sha}\n`)
  console.log(`release ${tag} at ${sha}; last release: ${last ?? 'none'}`)
}

/** GET a path of this repository's GitHub API (GH_TOKEN, GITHUB_REPOSITORY). */
export async function api(path) {
  const base = process.env.GITHUB_API_URL || 'https://api.github.com'
  const response = await fetch(`${base}/repos/${env('GITHUB_REPOSITORY')}/${path}`, {
    headers: {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${env('GH_TOKEN')}`,
      'x-github-api-version': '2022-11-28',
    },
  })
  if (!response.ok) throw new Error(`GET ${path}: ${response.status} ${await response.text()}`)
  return response.json()
}

/** The check runs of GitHub Actions under `name` on `sha`; more than one page refuses. */
export async function runsOf(sha, name) {
  const query = new URLSearchParams({
    check_name: name,
    filter: 'all',
    app_id: String(GITHUB_ACTIONS_APP),
    per_page: '100',
  })
  const page = await api(`commits/${sha}/check-runs?${query}`)
  if (page.total_count > page.check_runs.length) {
    throw new Refusal(
      `"${name}" on ${sha}: ${page.total_count} runs, more than one page -- not all seen`,
    )
  }
  return page.check_runs
}

/**
 * What checkProblems is asked about `sha`: the kind of every required check,
 * the runs on the commit, whether it is a direct push, its PR and the runs on
 * the PR's head. This is the one place that gathers them, for the release
 * (checks below) and for velo-dev (velo-dev-update.mjs, BE-399). `deps` is
 * for a test to pass its own.
 */
export async function checkInputs(
  sha,
  {
    root = ROOT,
    api: get = api,
    runsOf: runs = runsOf,
    isDirectPush: oneParent = isDirectPush,
  } = {},
) {
  const kinds = classify(requiredAt(root), workflowsAt(root))
  const names = (kind) => [...kinds].filter(([, k]) => k === kind).map(([n]) => n)
  const shaRuns = new Map()
  for (const name of names('push')) shaRuns.set(name, await runs(sha, name))
  // One parent: a direct push (BE-285); more: a merge, which a PR made.
  const direct = oneParent(sha, root)
  let pull = null
  const headRuns = new Map()
  if (!direct && names('pr').length) {
    pull = mergedPull(await get(`commits/${sha}/pulls?per_page=100`), sha)
    if (pull) for (const name of names('pr')) headRuns.set(name, await runs(pull.head.sha, name))
  }
  return { kinds, sha, shaRuns, pull, headRuns, direct }
}

async function checks() {
  const sha = env('SHA')
  const input = await checkInputs(sha)
  const { kinds, direct, pull } = input
  for (const [name, kind] of kinds) {
    const where =
      kind === 'push' ? 'on the commit' : direct ? 'not asked (direct push)' : 'on the PR head'
    console.log(`${where}: ${name}`)
  }
  const commits = trunkCommits(process.env.LAST || null, sha)
  const problems = releaseProblems({ ...input, commits, judge: checkCommitMsg })
  if (problems.length) throw new Refusal(`not released:\n  ${problems.join('\n  ')}`)
  const how = direct ? 'a direct push' : `PR #${pull.number}`
  console.log(`every required check is green (${how}); ${commits.length} subjects judged`)
}

function notes() {
  const sha = env('SHA')
  const last = process.env.LAST || null
  const commits = last ? parseLog(git('log', `--format=${LOG_FORMAT}`, `${last}..${sha}`)) : []
  process.stdout.write(releaseNotes({ sha, last, commits }))
}

const COMMANDS = { plan, checks, notes }

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const command = COMMANDS[process.argv[2]]
  if (!command) {
    console.error(`usage: release-gate.mjs ${Object.keys(COMMANDS).join('|')}`)
    process.exit(2)
  }
  try {
    await command()
  } catch (error) {
    console.error(error instanceof Refusal ? error.message : error)
    process.exit(1)
  }
}
