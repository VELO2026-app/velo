#!/usr/bin/env node
// =============================================================================
// VELO CI -- velo-dev takes a commit as soon as its CI is green (BE-399):
// .github/workflows/velo-dev-update.yml
//
// velo-dev updates itself every day at 06:00 (Kyiv) to the head of
// deploy-machine (DM-325). The hook of the deploy machine lets an urgent fix
// go there at once. The owner's decision 71 (20.12): the hook is called after
// the commit's CI is green, and only while the commit is still the head of
// the branch.
//
// The workflow runs when CI, Backend tests or Primer check completes on a push
// to deploy-machine -- the push workflows that carry required checks. This
// script then decides, for the commit of that run (SHA):
//
//   - the commit is the head of deploy-machine (GitHub's branch API) and is in
//     the checkout;
//   - every required check is green on it, by the rule of the release gate:
//     checkInputs, then checkProblems from release-gate.mjs, used and not
//     copied. A check that is still running or has no run yet means "not now".
//     The completion after which all checks are done is the one that calls.
//
// Either one fails -> no call, the reason goes to the log, the job is green.
// Both hold -> the hook:
//
//   GET first. velo-dev is already `done` on this commit -> no POST. An update
//   is `running` -> wait until it ends. Then the head is checked once more,
//   right before every POST. A 409 `already-running` -> wait the same way,
//   then the head again, then POST again.
//   After a 202 -> GET every 15 s, at most 30 min. Only the answer whose
//   `run_url` is the one the POST gave is our outcome: `done` on this commit
//   -> green; `done` on another commit -> green, "the head moved on" (the
//   ceiling below); `failed` -> red with its code, step, words and run_url,
//   in the log and in the job's summary.
//
// Red, with the reason: no PRIMER_UPDATE_TOKEN (nothing is called); GitHub's
// API fails while deciding ("cannot decide"); the hook answers 401, 403, 404
// or anything it did not promise; a POST that fails in any way (a second POST
// could start a second update); a GET that fails with 5xx or on the network
// more than three times in a row; a wait over 30 min.
//
// The token is the repository secret PRIMER_UPDATE_TOKEN. It goes into the
// Authorization header of the hook's requests alone. Nothing this script
// prints contains it: the hook's own answers are cut short and scrubbed of it.
//
// KNOWN CEILING -- velo-dev may stand on a commit this job did not see green.
//   Mechanics: the hook takes no commit. It moves velo-dev to the head of
//     deploy-machine as the machine reads it, some time after our last check
//     that SHA is that head. A commit merged into that gap goes to velo-dev
//     with its CI still running, or red. The outcome then is `done` with a
//     `commit` that is not SHA; this script says so and stays green, because
//     the job's question -- did velo-dev take an update -- has its answer.
//   Status: acknowledged by design.
//   Task: none named by BE-399. The fix is the deploy machine's (the DM
//     line); the gap is short -- from the POST to the machine reading the
//     branch -- and the next green commit's run of this workflow moves
//     velo-dev on again.
//   Trigger to reopen: a run of this workflow logs "the head moved on" (done
//     with a commit that is not SHA), and the CI of that commit is red.
//   Agreed form of the fix: the hook takes the commit to install ("this
//     commit") and refuses when it is no longer the head. This script then
//     passes SHA, and the head check moves to the machine.
//   Rejected: calling the hook right after the push (decision 71: an
//     unchecked commit, every time, not just in the gap); waiting until the
//     branch is quiet (it delays an urgent fix and still guarantees nothing).
//
// Node stdlib only; tested by velo-dev-update.test.mjs (run by the scope job
// of ci.yml).
// Usage: SHA=<commit> GH_TOKEN=... PRIMER_UPDATE_TOKEN=... \
//        node .github/scripts/velo-dev-update.mjs
// =============================================================================
import { execFileSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { BRANCH, ROOT, api, checkInputs, checkProblems } from './release-gate.mjs'

export const HOOK = 'https://api.primer.team/hook/update'
export const POLL_MS = 15_000
export const WAIT_MS = 30 * 60_000
/** A GET that fails with 5xx or on the network is tried again this many times. */
export const RETRIES = 3
const STATES = new Set(['running', 'done', 'failed', 'none'])
const SAID_LIMIT = 300

// -- the decision ---------------------------------------------------------------

/**
 * Whether to call the hook for `sha`: {call, why}. `deps`: head() -- the head
 * of deploy-machine now; known(sha) -- whether the checkout has the commit;
 * inputs(sha) -- checkInputs of release-gate.mjs. Their errors are thrown.
 */
export async function decide(sha, { head, known, inputs }) {
  const now = await head()
  if (now !== sha) {
    return { call: false, why: `${sha} is not the head of ${BRANCH} (the head is ${now})` }
  }
  if (!known(sha)) {
    return { call: false, why: `${sha} is not in the checkout of ${BRANCH}: not its head` }
  }
  const problems = checkProblems(await inputs(sha))
  if (problems.length) {
    return {
      call: false,
      why: `not every required check of ${sha} is green:\n  ${problems.join('\n  ')}`,
    }
  }
  return { call: true, why: `${sha} is the head of ${BRANCH}, every required check is green` }
}

// -- the hook ---------------------------------------------------------------------

/**
 * One request to the hook: {status, text}; status 0 -- it never answered.
 * The token goes into the header alone; an error is told by its message, never
 * by the request.
 */
export async function hookRequest(method, token, fetcher = fetch) {
  try {
    const response = await fetcher(HOOK, {
      method,
      headers: { accept: 'application/json', authorization: `Bearer ${token}` },
    })
    return { status: response.status, text: await response.text() }
  } catch (error) {
    return { status: 0, text: String(error?.cause?.message ?? error?.message ?? error) }
  }
}

/** Text of the hook, safe to print: without the token, cut short. */
export function scrub(text, token) {
  const clean = token ? String(text).split(token).join('***') : String(text)
  return clean.length > SAID_LIMIT ? `${clean.slice(0, SAID_LIMIT)}...` : clean
}

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * What one answer of the hook says. kind:
 *   'state'     -- a GET: {state, commit, reason, run_url};
 *   'accepted'  -- a POST was taken (202): {run_url};
 *   'busy'      -- a POST found an update running (409 already-running);
 *   'transient' -- 5xx, or no answer: a GET may be tried again;
 *   'fatal'     -- anything else.
 * `said`: the answer, fit to print.
 */
export function readAnswer(method, { status, text }, token) {
  const said = `${method} ${HOOK}: ${status || 'no answer'} ${scrub(text, token)}`.trim()
  if (status === 0 || status >= 500) return { kind: 'transient', said }
  if (status === 401 || status === 403 || status === 404) return { kind: 'fatal', said }
  let body
  try {
    body = JSON.parse(text)
  } catch {
    return { kind: 'fatal', said: `${said} -- not JSON` }
  }
  if (!isObject(body)) return { kind: 'fatal', said: `${said} -- not an object` }
  if (method === 'POST' && status === 409) {
    return body.reason?.code === 'already-running'
      ? { kind: 'busy', said }
      : { kind: 'fatal', said: `${said} -- a 409 the hook did not promise` }
  }
  if (method === 'POST' && status === 202) {
    if (body.state !== 'running' || typeof body.run_url !== 'string' || !body.run_url) {
      return { kind: 'fatal', said: `${said} -- a 202 without state running and a run_url` }
    }
    return { kind: 'accepted', said, run_url: body.run_url }
  }
  if (method === 'GET' && status === 200) {
    if (!STATES.has(body.state)) return { kind: 'fatal', said: `${said} -- an unknown state` }
    const { state, commit = null, reason = null, run_url = null } = body
    return { kind: 'state', said, state, commit, reason, run_url }
  }
  return { kind: 'fatal', said: `${said} -- an answer the hook did not promise` }
}

/** The reason of a `failed` update, in words. */
export function reasonText(reason) {
  if (!isObject(reason)) return 'the hook gave no reason'
  const { code = '?', step = '?', words = '' } = reason
  return `${code} at step ${step}: ${words || 'no words'}`
}

// -- the run ------------------------------------------------------------------

const green = (text) => ({ ok: true, text })
const red = (text) => ({ ok: false, text })

/**
 * The job: decide, then call the hook and follow it to its outcome; {ok, text}.
 * Everything outside is passed in: deps (decide's), hook(method) -> {status,
 * text}, sleep(ms), clock() -> ms, say(line).
 */
export async function update({ sha, token, deps, hook, sleep, clock, say }) {
  if (!token) return red('PRIMER_UPDATE_TOKEN is not set: the hook was not called')

  const headNow = async () => {
    try {
      return { sha: await deps.head() }
    } catch (error) {
      return { error: `cannot decide: ${error?.message ?? error}` }
    }
  }

  let decision
  try {
    decision = await decide(sha, deps)
  } catch (error) {
    return red(`cannot decide: ${error?.message ?? error}`)
  }
  if (!decision.call) return green(`no call: ${decision.why}`)
  say(decision.why)

  // A GET, tried again on 5xx and on no answer.
  const getState = async () => {
    for (let failures = 0; ;) {
      const answer = readAnswer('GET', await hook('GET'), token)
      if (answer.kind !== 'transient') return answer
      failures += 1
      say(answer.said)
      if (failures > RETRIES) {
        return { kind: 'fatal', said: `${answer.said} -- ${failures} times in a row` }
      }
      await sleep(POLL_MS)
    }
  }

  // Wait until the update the hook runs now ends: its last GET.
  const whileRunning = async (answer) => {
    const until = clock() + WAIT_MS
    let now = answer
    while (now.kind === 'state' && now.state === 'running') {
      if (clock() >= until) {
        return {
          kind: 'fatal',
          said: `an update still runs after ${WAIT_MS / 60_000} min: ${now.run_url}`,
        }
      }
      await sleep(POLL_MS)
      now = await getState()
    }
    return now
  }

  // GET until the update the POST started ends.
  const follow = async (runUrl) => {
    const until = clock() + WAIT_MS
    for (;;) {
      await sleep(POLL_MS)
      const now = await getState()
      if (now.kind !== 'state') return red(`${now.said}; the update: ${runUrl}`)
      if (now.run_url === runUrl && now.state !== 'running') {
        if (now.state === 'done' && now.commit === sha) {
          return green(`velo-dev is on ${sha}: ${runUrl}`)
        }
        if (now.state === 'done') {
          return green(
            `the head moved on: velo-dev is on ${now.commit}, not ${sha} ` +
              `(KNOWN CEILING in the header of velo-dev-update.mjs): ${runUrl}`,
          )
        }
        if (now.state === 'failed') {
          return red(`the update failed: ${reasonText(now.reason)}; ${runUrl}`)
        }
        return red(`the update answered ${now.state}: ${runUrl}`)
      }
      if (clock() >= until) {
        return red(`no outcome after ${WAIT_MS / 60_000} min: ${runUrl}`)
      }
    }
  }

  let state = await getState()
  for (;;) {
    if (state.kind !== 'state') return red(state.said)
    if (state.state === 'running') {
      say(`an update is running (${state.run_url}): waiting for it to end`)
      state = await whileRunning(state)
      continue
    }
    if (state.state === 'done' && state.commit === sha) {
      return green(`velo-dev is already on ${sha}: no call`)
    }
    // Right before every POST: still the head?
    const head = await headNow()
    if (head.error) return red(head.error)
    if (head.sha !== sha) {
      return green(`no call: ${sha} is no longer the head of ${BRANCH} (the head is ${head.sha})`)
    }
    const posted = readAnswer('POST', await hook('POST'), token)
    if (posted.kind === 'busy') {
      say(`${posted.said}: waiting for that update to end`)
      await sleep(POLL_MS)
      state = await getState()
      continue
    }
    if (posted.kind !== 'accepted') return red(posted.said)
    say(`POST 202: the update of velo-dev runs, ${posted.run_url}`)
    return follow(posted.run_url)
  }
}

// -- the command ----------------------------------------------------------------

/** Whether the checkout has `sha` as a commit. */
function known(sha) {
  try {
    execFileSync('git', ['cat-file', '-e', `${sha}^{commit}`], { cwd: ROOT, stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

async function main() {
  const sha = process.env.SHA ?? ''
  const token = process.env.PRIMER_UPDATE_TOKEN ?? ''
  const outcome = /^[0-9a-f]{40}$/.test(sha)
    ? await update({
        sha,
        token,
        deps: {
          head: async () => (await api(`branches/${BRANCH}`)).commit.sha,
          known,
          inputs: (commit) => checkInputs(commit),
        },
        hook: (method) => hookRequest(method, token),
        sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
        clock: () => Date.now(),
        say: (line) => console.log(line),
      })
    : red(`SHA is not a commit: "${sha}"`)
  const verdict = `${outcome.ok ? 'green' : 'red'}: ${outcome.text}`
  ;(outcome.ok ? console.log : console.error)(verdict)
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `## velo-dev update\n\n\`\`\`\n${verdict}\n\`\`\`\n`,
    )
  }
  process.exit(outcome.ok ? 0 : 1)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main()
