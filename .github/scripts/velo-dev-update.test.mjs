#!/usr/bin/env node
// =============================================================================
// VELO CI -- velo-dev takes a commit only as velo-dev-update.mjs says (BE-399)
//
// No network: GitHub and the hook answer as data. The required checks and
// their kinds are this repository's own (classify on its workflows), so a new
// required check changes what these tests ask, not a list here.
//
// Run by the scope job of ci.yml.
// Locally: node --test .github/scripts/velo-dev-update.test.mjs
// =============================================================================
import { execFile } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'
import assert from 'node:assert/strict'

import {
  GITHUB_ACTIONS_APP,
  ROOT,
  checkInputs,
  classify,
  readWorkflow,
  requiredAt,
  workflowsAt,
} from './release-gate.mjs'
import {
  HOOK,
  POLL_MS,
  RETRIES,
  WAIT_MS,
  decide,
  hookRequest,
  readAnswer,
  reasonText,
  scrub,
  update,
} from './velo-dev-update.mjs'

const SHA = 'a'.repeat(40)
const PR_HEAD = 'b'.repeat(40)
const NEXT = 'c'.repeat(40)
// Stands for the secret in these tests; the real one is never here.
const TOKEN = 'placeholder-of-the-secret'
const OURS = 'https://panel.test/runs/2'
const OLD = 'https://panel.test/runs/1'

const KINDS = classify(requiredAt(ROOT), workflowsAt(ROOT))
const named = (kind) => [...KINDS].filter(([, k]) => k === kind).map(([n]) => n)
const PUSH = named('push')
const PR = named('pr')

const run = (name, conclusion, extra = {}) => ({
  id: 1,
  name,
  status: 'completed',
  conclusion,
  app: { id: GITHUB_ACTIONS_APP },
  ...extra,
})
const green = (names) => Object.fromEntries(names.map((n) => [n, [run(n, 'success')]]))
const pull = { number: 7, merged_at: 'x', base: { ref: 'deploy-machine' }, merge_commit_sha: SHA }
const merged = { ...pull, head: { sha: PR_HEAD } }

/**
 * decide's world: the heads of deploy-machine, asked one after another (the
 * last one stays); the runs on the commit and on its PR head; its parents and
 * its PR. inputs() is checkInputs itself, on GitHub's answers as data.
 */
function world({
  heads = [SHA],
  known = true,
  runs = green(PUSH),
  prRuns = green(PR),
  direct = true,
  pulls = [merged],
  fail = null,
} = {}) {
  const asked = { inputs: 0, pulls: 0 }
  const queue = [...heads]
  return {
    asked,
    head: async () => {
      if (fail) throw new Error(fail)
      return queue.length > 1 ? queue.shift() : queue[0]
    },
    known: () => known,
    inputs: (sha) => {
      asked.inputs += 1
      return checkInputs(sha, {
        runsOf: async (commit, name) => (commit === sha ? runs : prRuns)[name] ?? [],
        isDirectPush: () => direct,
        api: async (path) => {
          asked.pulls += 1
          assert.equal(path, `commits/${sha}/pulls?per_page=100`)
          return pulls
        },
      })
    },
  }
}

// The hook's answers, in order: GET -> 200, POST -> 202 unless said.
const get = (body, status = 200) => ({ method: 'GET', status, body })
const post = (body, status = 202) => ({ method: 'POST', status, body })
const running = (run_url = OURS) => ({ state: 'running', reason: null, commit: null, run_url })
const done = (commit = SHA, run_url = OURS) => ({ state: 'done', reason: null, commit, run_url })
const failed = (reason, run_url = OURS) => ({ state: 'failed', reason, commit: null, run_url })
const NONE = { state: 'none', reason: null, commit: null, run_url: null }
const ACCEPTED = { state: 'running', run_url: OURS }
const BUSY = { state: 'running', reason: { code: 'already-running' }, run_url: OLD }

/** The whole job on a world and the hook's answers: its outcome and what it did. */
async function go({ answers = [], token = TOKEN, ...worldOf } = {}) {
  const w = world(worldOf)
  const left = [...answers]
  const methods = []
  let now = 0
  const lines = []
  const outcome = await update({
    sha: SHA,
    token,
    deps: w,
    hook: async (method) => {
      const next = left.shift()
      assert.ok(next, `the hook was asked a ${method} no answer was written for`)
      assert.equal(method, next.method)
      methods.push(method)
      const text = typeof next.body === 'string' ? next.body : JSON.stringify(next.body)
      return { status: next.status, text }
    },
    sleep: async (ms) => {
      now += ms
    },
    clock: () => now,
    say: (line) => lines.push(line),
  })
  return {
    ...outcome,
    posts: methods.filter((m) => m === 'POST').length,
    calls: methods.length,
    unused: left.length,
    minutes: now / 60_000,
    log: [...lines, outcome.text].join('\n'),
    asked: w.asked,
  }
}

// -- the decision: green and the head, or no call ---------------------------------

test('this repository has required checks of both kinds to ask', () => {
  // Y for the tests below: what they ask is not empty.
  assert.ok(PUSH.length >= 1, 'no required check runs on a push')
  assert.ok(PR.length >= 1, 'no required check runs on PRs alone')
})

test('the head, every required check green: the hook is called', async () => {
  const yes = await decide(SHA, world())
  assert.equal(yes.call, true, yes.why)
})

test('not the head: no call, and its checks are not even asked', async () => {
  const w = world({ heads: [NEXT] })
  const no = await decide(SHA, w)
  assert.equal(no.call, false)
  assert.match(no.why, new RegExp(`not the head .*${NEXT}`))
  assert.equal(w.asked.inputs, 0)
})

test('not in the checkout: no call', async () => {
  const no = await decide(SHA, world({ known: false }))
  assert.equal(no.call, false)
  assert.match(no.why, /not in the checkout/)
})

test('one required check red on the commit: no call, its name and verdict said', async () => {
  for (const name of PUSH) {
    for (const conclusion of ['failure', 'cancelled', 'timed_out', 'skipped']) {
      const runs = { ...green(PUSH), [name]: [run(name, conclusion)] }
      const no = await decide(SHA, world({ runs }))
      assert.equal(no.call, false, `${name}: ${conclusion}`)
      assert.ok(no.why.includes(`"${name}" on ${SHA}: ${conclusion}`), no.why)
    }
  }
})

test('one required check still running: no call -- the last completion calls', async () => {
  for (const name of PUSH) {
    for (const status of ['queued', 'in_progress']) {
      const runs = { ...green(PUSH), [name]: [run(name, null, { status })] }
      const no = await decide(SHA, world({ runs }))
      assert.equal(no.call, false, `${name}: ${status}`)
      assert.ok(no.why.includes(`"${name}" on ${SHA}: still ${status}`), no.why)
    }
  }
})

test('one required check with no run yet: no call', async () => {
  for (const name of PUSH) {
    const runs = { ...green(PUSH), [name]: [] }
    const no = await decide(SHA, world({ runs }))
    assert.equal(no.call, false, name)
    assert.ok(no.why.includes(`"${name}" on ${SHA}: no run`), no.why)
  }
})

test('a re-run that went green after a red one decides: the hook is called', async () => {
  const [name] = PUSH
  const runs = {
    ...green(PUSH),
    [name]: [run(name, 'failure', { id: 1 }), run(name, 'success', { id: 2 })],
  }
  assert.equal((await decide(SHA, world({ runs }))).call, true)
})

test('a direct push: the PR-only checks are not asked', async () => {
  const w = world({ prRuns: {}, pulls: [] })
  assert.equal((await decide(SHA, w)).call, true)
  assert.equal(w.asked.pulls, 0)
})

test('a merge: the PR-only checks are asked on the head of its PR', async () => {
  // Green or skipped there: called.
  const skipped = Object.fromEntries(PR.map((n) => [n, [run(n, 'skipped')]]))
  for (const prRuns of [green(PR), skipped]) {
    const w = world({ direct: false, prRuns })
    assert.equal((await decide(SHA, w)).call, true)
    assert.equal(w.asked.pulls, 1)
  }
  // One red there: no call.
  for (const name of PR) {
    const prRuns = { ...green(PR), [name]: [run(name, 'failure')] }
    const no = await decide(SHA, world({ direct: false, prRuns }))
    assert.equal(no.call, false, name)
    assert.ok(no.why.includes(`"${name}" on the head of PR #7 (${PR_HEAD}): failure`), no.why)
  }
  // A merge no PR made: no call.
  const orphan = await decide(SHA, world({ direct: false, pulls: [] }))
  assert.equal(orphan.call, false)
  assert.match(orphan.why, /runs on PRs alone, and no PR/)
})

test('no call: the job is green, the hook is never asked', async () => {
  const runs = { ...green(PUSH), [PUSH[0]]: [run(PUSH[0], 'failure')] }
  for (const worldOf of [{ heads: [NEXT] }, { known: false }, { runs }]) {
    const out = await go(worldOf)
    assert.equal(out.ok, true, out.log)
    assert.match(out.text, /^no call: /)
    assert.equal(out.calls, 0)
  }
})

test('no secret: red, and nothing is asked -- neither GitHub nor the hook', async () => {
  for (const token of ['', null]) {
    const out = await go({ token })
    assert.equal(out.ok, false)
    assert.equal(out.text, 'PRIMER_UPDATE_TOKEN is not set: the hook was not called')
    assert.equal(out.calls, 0)
    assert.equal(out.asked.inputs, 0)
  }
})

test('GitHub fails while deciding: red "cannot decide", the hook never asked', async () => {
  const out = await go({ fail: 'GET branches/deploy-machine: 502 bad gateway' })
  assert.equal(out.ok, false)
  assert.match(out.text, /^cannot decide: GET branches\/deploy-machine: 502/)
  assert.equal(out.calls, 0)
})

// -- the hook's answers -----------------------------------------------------------

test('what the hook says: each answer read as it promised, anything else refused', () => {
  const read = (method, status, body) =>
    readAnswer(method, { status, text: typeof body === 'string' ? body : JSON.stringify(body) })
  assert.deepEqual(read('POST', 202, ACCEPTED), {
    kind: 'accepted',
    said: `POST ${HOOK}: 202 ${JSON.stringify(ACCEPTED)}`,
    run_url: OURS,
  })
  assert.equal(read('POST', 409, BUSY).kind, 'busy')
  assert.equal(read('GET', 200, done()).kind, 'state')
  assert.deepEqual(
    ['running', 'done', 'failed', 'none'].map((state) => read('GET', 200, { state }).state),
    ['running', 'done', 'failed', 'none'],
  )
  // A missing field reads as null, never as undefined.
  assert.deepEqual(read('GET', 200, { state: 'none' }), {
    kind: 'state',
    said: `GET ${HOOK}: 200 {"state":"none"}`,
    state: 'none',
    commit: null,
    reason: null,
    run_url: null,
  })
  for (const status of [500, 502, 503, 0]) assert.equal(read('GET', status, '').kind, 'transient')
  assert.equal(read('GET', 0, 'fetch failed').said, `GET ${HOOK}: no answer fetch failed`)
  const fatal = [
    ['GET', 401, { message: 'bad token' }],
    ['GET', 403, ''],
    ['GET', 404, ''],
    ['POST', 401, ''],
    ['GET', 200, 'not json'],
    ['GET', 200, '[]'],
    ['GET', 200, 'null'],
    ['GET', 200, { state: 'paused' }],
    ['GET', 200, {}],
    ['POST', 409, { reason: { code: 'locked' } }],
    ['POST', 409, {}],
    ['POST', 202, { state: 'running' }],
    ['POST', 202, { state: 'running', run_url: '' }],
    ['POST', 202, { state: 'done', run_url: OURS }],
    ['POST', 200, ACCEPTED],
    ['GET', 202, done()],
    ['GET', 409, BUSY],
  ]
  for (const [method, status, body] of fatal) {
    const answer = read(method, status, body)
    assert.equal(answer.kind, 'fatal', `${method} ${status} ${JSON.stringify(body)}`)
    assert.ok(answer.said.startsWith(`${method} ${HOOK}: ${status}`), answer.said)
  }
})

test('the token never reaches the log: an answer is scrubbed and cut short', () => {
  const echo = `{"error":"token ${TOKEN} refused"}`
  const answer = readAnswer('GET', { status: 401, text: echo }, TOKEN)
  assert.ok(!answer.said.includes(TOKEN), answer.said)
  // Y: the rest of the answer is still there.
  assert.ok(answer.said.includes('"error":"token *** refused"'), answer.said)
  const long = scrub('x'.repeat(1000), TOKEN)
  assert.equal(long, `${'x'.repeat(300)}...`)
  assert.equal(scrub('short', TOKEN), 'short')
  assert.equal(scrub('short', ''), 'short')
})

test('a request to the hook: its address, its method, the token in the header alone', async () => {
  const sent = []
  const fetcher = async (url, init) => {
    sent.push({ url, init })
    return { status: 202, text: async () => JSON.stringify(ACCEPTED) }
  }
  assert.deepEqual(await hookRequest('POST', TOKEN, fetcher), {
    status: 202,
    text: JSON.stringify(ACCEPTED),
  })
  assert.equal(sent[0].url, 'https://api.primer.team/hook/update')
  assert.equal(sent[0].init.method, 'POST')
  assert.equal(sent[0].init.headers.authorization, `Bearer ${TOKEN}`)
  assert.equal(sent[0].init.body, undefined)
  // No answer: status 0 and the error's own message -- not the request.
  const broken = async () => {
    throw Object.assign(new Error('fetch failed'), { cause: new Error('getaddrinfo ENOTFOUND') })
  }
  const lost = await hookRequest('GET', TOKEN, broken)
  assert.deepEqual(lost, { status: 0, text: 'getaddrinfo ENOTFOUND' })
})

test('the reason of a failed update in words: code, step, words -- or that there is none', () => {
  assert.equal(
    reasonText({ code: 'passport', step: 'plan', words: 'a new passport is needed' }),
    'passport at step plan: a new passport is needed',
  )
  assert.equal(reasonText(null), 'the hook gave no reason')
  assert.equal(reasonText('text'), 'the hook gave no reason')
  assert.equal(reasonText({ code: 'x' }), 'x at step ?: no words')
})

// -- the update: POST once, followed to its own end ---------------------------------

test('none yet -> POST 202 -> running -> done here: green, one POST', async () => {
  const out = await go({
    answers: [get(NONE), post(ACCEPTED), get(running()), get(done())],
  })
  assert.equal(out.ok, true, out.log)
  assert.equal(out.text, `velo-dev is on ${SHA}: ${OURS}`)
  assert.match(out.log, /POST 202: the update of velo-dev runs/)
  assert.equal(out.posts, 1)
  assert.equal(out.unused, 0)
})

test('velo-dev already on the commit (a second completion, the 06:00 update): no POST', async () => {
  const out = await go({ answers: [get(done(SHA, OLD))] })
  assert.equal(out.ok, true, out.log)
  assert.equal(out.text, `velo-dev is already on ${SHA}: no call`)
  assert.equal(out.posts, 0)
})

test('a last update failed or on another commit: POST', async () => {
  for (const before of [failed({ code: 'x' }, OLD), done(NEXT, OLD)]) {
    const out = await go({ answers: [get(before), post(ACCEPTED), get(done())] })
    assert.equal(out.ok, true, out.log)
    assert.equal(out.posts, 1)
  }
})

test('an update running before ours: wait for its end, then POST', async () => {
  const out = await go({
    answers: [
      get(running(OLD)),
      get(running(OLD)),
      get(done(NEXT, OLD)),
      post(ACCEPTED),
      get(done()),
    ],
  })
  assert.equal(out.ok, true, out.log)
  assert.equal(out.posts, 1)
  assert.match(out.log, /an update is running \(https:\/\/panel\.test\/runs\/1\): waiting/)
})

test('409 already-running: wait, and the head moved meanwhile -- no second POST', async () => {
  // decide sees SHA, the check before the first POST too, the one after the wait does not.
  const out = await go({
    heads: [SHA, SHA, NEXT],
    answers: [get(NONE), post(BUSY, 409), get(running(OLD)), get(failed(null, OLD))],
  })
  assert.equal(out.ok, true, out.log)
  assert.equal(
    out.text,
    `no call: ${SHA} is no longer the head of deploy-machine (the head is ${NEXT})`,
  )
  assert.equal(out.posts, 1)
  assert.equal(out.unused, 0)
})

test('409 already-running: the update that ran took the commit -- no second POST', async () => {
  const out = await go({
    answers: [get(NONE), post(BUSY, 409), get(running(OLD)), get(done(SHA, OLD))],
  })
  assert.equal(out.ok, true, out.log)
  assert.equal(out.text, `velo-dev is already on ${SHA}: no call`)
  assert.equal(out.posts, 1)
})

test('409 already-running: wait, still the head -- POST again', async () => {
  const out = await go({
    answers: [
      get(NONE),
      post(BUSY, 409),
      get(running(OLD)),
      get(done(NEXT, OLD)),
      post(ACCEPTED),
      get(done()),
    ],
  })
  assert.equal(out.ok, true, out.log)
  assert.equal(out.posts, 2)
  assert.equal(out.unused, 0)
})

test('only the answer with our run_url is our outcome', async () => {
  // The GET still shows the update before ours, then ours.
  const out = await go({
    answers: [
      get(NONE),
      post(ACCEPTED),
      get(failed({ code: 'old' }, OLD)),
      get(done(NEXT, OLD)),
      get(NONE),
      get(running()),
      get(done()),
    ],
  })
  assert.equal(out.ok, true, out.log)
  assert.equal(out.text, `velo-dev is on ${SHA}: ${OURS}`)
})

test('failed: red with its code, step, words and run_url', async () => {
  const reason = { code: 'passport-changed', step: 'plan', words: 'a new passport is needed' }
  const out = await go({ answers: [get(NONE), post(ACCEPTED), get(failed(reason))] })
  assert.equal(out.ok, false)
  assert.equal(
    out.text,
    `the update failed: passport-changed at step plan: a new passport is needed; ${OURS}`,
  )
  const bare = await go({ answers: [get(NONE), post(ACCEPTED), get(failed(null))] })
  assert.equal(bare.ok, false)
  assert.equal(bare.text, `the update failed: the hook gave no reason; ${OURS}`)
})

test('done on another commit: green, the head moved on -- the KNOWN CEILING named', async () => {
  const out = await go({ answers: [get(NONE), post(ACCEPTED), get(done(NEXT))] })
  assert.equal(out.ok, true, out.log)
  assert.ok(out.text.startsWith(`the head moved on: velo-dev is on ${NEXT}, not ${SHA}`), out.text)
  assert.match(out.text, /KNOWN CEILING/)
  assert.ok(out.text.endsWith(OURS), out.text)
})

test('ours answers none after it ran: red, not taken for an outcome', async () => {
  const out = await go({ answers: [get(NONE), post(ACCEPTED), get({ ...NONE, run_url: OURS })] })
  assert.equal(out.ok, false)
  assert.equal(out.text, `the update answered none: ${OURS}`)
})

test('ours still running after 30 min: red with its run_url', async () => {
  const polls = WAIT_MS / POLL_MS
  const out = await go({
    answers: [get(NONE), post(ACCEPTED), ...Array.from({ length: polls }, () => get(running()))],
  })
  assert.equal(out.ok, false)
  assert.equal(out.text, `no outcome after 30 min: ${OURS}`)
  assert.equal(out.minutes, 30)
  assert.equal(out.unused, 0)
})

test('another update still running after 30 min before ours: red, no POST', async () => {
  const polls = WAIT_MS / POLL_MS + 1
  const out = await go({ answers: Array.from({ length: polls }, () => get(running(OLD))) })
  assert.equal(out.ok, false)
  assert.equal(out.text, `an update still runs after 30 min: ${OLD}`)
  assert.equal(out.posts, 0)
  assert.equal(out.unused, 0)
})

test('a GET failing with 5xx or no answer: three more tries, a fourth failure is red', async () => {
  const flaky = [get('', 502), get('', 0), get('', 503)]
  const ok = await go({ answers: [get(NONE), post(ACCEPTED), ...flaky, get(done())] })
  assert.equal(ok.ok, true, ok.log)
  assert.equal(RETRIES, 3)
  const lost = await go({ answers: [get(NONE), post(ACCEPTED), ...flaky, get('', 500)] })
  assert.equal(lost.ok, false)
  assert.match(
    lost.text,
    /^GET .*: 500 -- 4 times in a row; the update: https:\/\/panel\.test\/runs\/2$/,
  )
  assert.equal(lost.unused, 0)
  // Before the POST too.
  const before = await go({ answers: [get('', 502), get('', 502), get('', 502), get('', 502)] })
  assert.equal(before.ok, false)
  assert.equal(before.posts, 0)
})

test('a POST that fails in any way: red at once, never a second POST', async () => {
  for (const [status, body] of [
    [500, ''],
    [0, 'fetch failed'],
    [401, ''],
    [404, ''],
    [202, 'not json'],
    [409, { reason: { code: 'locked' } }],
  ]) {
    const out = await go({ answers: [get(NONE), post(body, status)] })
    assert.equal(out.ok, false, `${status}`)
    assert.ok(out.text.startsWith(`POST ${HOOK}: ${status || 'no answer'}`), out.text)
    assert.equal(out.posts, 1)
    assert.equal(out.unused, 0)
  }
})

test('a GET answered 401, 403, 404, an unknown state or not JSON: red', async () => {
  for (const answer of [
    get({ message: 'no' }, 401),
    get('', 403),
    get('', 404),
    get({ state: 'paused' }),
    get('<html>'),
  ]) {
    const out = await go({ answers: [answer] })
    assert.equal(out.ok, false, JSON.stringify(answer))
    assert.equal(out.posts, 0)
  }
})

test('GitHub fails at the head check before a POST: red "cannot decide", no POST', async () => {
  const w = world()
  let asked = 0
  const head = w.head
  w.head = async () => {
    asked += 1
    if (asked > 1) throw new Error('GET branches/deploy-machine: 500')
    return head()
  }
  let now = 0
  const sent = []
  const out = await update({
    sha: SHA,
    token: TOKEN,
    deps: w,
    hook: async (method) => {
      sent.push(method)
      return { status: 200, text: JSON.stringify(NONE) }
    },
    sleep: async (ms) => {
      now += ms
    },
    clock: () => now,
    say: () => {},
  })
  assert.equal(out.ok, false)
  assert.equal(out.text, 'cannot decide: GET branches/deploy-machine: 500')
  assert.deepEqual(sent, ['GET'])
})

// -- the workflow: when it runs, what it may do --------------------------------------

const WORKFLOWS = join(ROOT, '.github', 'workflows')
const FILE = 'velo-dev-update.yml'
const text = readFileSync(join(WORKFLOWS, FILE), 'utf8')
const code = text
  .split('\n')
  .filter((l) => !/^\s*#/.test(l))
  .join('\n')

test('it runs on the push workflows that carry required checks, no more, no fewer', () => {
  // Their `name:` (what workflow_run names), from the job that carries each.
  const carriers = new Set()
  for (const file of readdirSync(WORKFLOWS).filter((f) => /\.ya?ml$/.test(f))) {
    const own = readFileSync(join(WORKFLOWS, file), 'utf8')
    const { jobs } = readWorkflow(file, own)
    if (jobs.some((j) => PUSH.includes(j.name))) carriers.add(/^name: (.+)$/m.exec(own)[1].trim())
  }
  const listed = /^ {4}workflows: \[(.*)\]$/m
    .exec(code)[1]
    .split(',')
    .map((n) => n.trim())
  assert.ok(carriers.size >= 1)
  assert.deepEqual([...listed].sort(), [...carriers].sort())
  assert.match(code, /^ {2}workflow_run:$/m)
  assert.match(code, /^ {4}types: \[completed\]$/m)
  assert.match(code, /^ {4}branches: \[deploy-machine\]$/m)
})

test('a push run of this repository alone; the default branch, whole; one at a time', () => {
  assert.match(
    code,
    /^ {4}if: github\.event\.workflow_run\.event == 'push' && github\.event\.workflow_run\.head_repository\.full_name == github\.repository$/m,
  )
  // The checkout is there, of the default branch: no ref, no head_sha.
  assert.match(code, /^ {6}- uses: actions\/checkout@v\d+$/m)
  assert.doesNotMatch(code, /^\s+ref:/m)
  assert.match(code, /^ {10}fetch-depth: 0$/m)
  assert.match(code, /^ {10}persist-credentials: false$/m)
  assert.match(code, /^ {2}group: velo-dev-update$/m)
  assert.match(code, /^ {2}cancel-in-progress: false$/m)
  // The outer bound is above two of the script's own waits. It used to hold
  // "above one wait" (30 min, the job at 45): right for a single wait, but a
  // wait for another update before the POST and the wait for ours after it
  // add up to 60 -- GitHub would stop the job before the script's red line
  // with the run_url reached the summary (BE-399, the dispatcher's letter of
  // 20.12). The bound is read from WAIT_MS, so a longer wait in the script
  // without a longer job turns this red.
  const minutes = Number(/^ {4}timeout-minutes: (\d+)$/m.exec(code)[1])
  assert.ok(minutes > (2 * WAIT_MS) / 60_000, `${minutes}`)
})

test('the least permissions, and the token from the secret alone', () => {
  const permissions = [...code.matchAll(/^ +([a-z-]+): (read|write|none)$/gm)]
    .map((m) => `${m[1]}: ${m[2]}`)
    .sort()
  assert.deepEqual(permissions, [
    'checks: read',
    'contents: read',
    'contents: read',
    'pull-requests: read',
  ])
  const token = code.split('\n').filter((l) => l.includes('PRIMER_UPDATE_TOKEN'))
  assert.deepEqual(token, ['          PRIMER_UPDATE_TOKEN: ${{ secrets.PRIMER_UPDATE_TOKEN }}'])
  assert.match(code, /^ {8}run: node \.github\/scripts\/velo-dev-update\.mjs$/m)
})

test('the release gate reads this workflow, and it carries no required check', () => {
  const read = readWorkflow(FILE, text)
  assert.deepEqual(read.unread, [])
  assert.deepEqual(read.jobs, [{ key: 'update', name: 'velo-dev update' }])
  for (const job of read.jobs) assert.ok(!KINDS.has(job.name), job.name)
})

// -- the command ------------------------------------------------------------------

const command = (env) => {
  const summary = join(mkdtempSync(join(tmpdir(), 'velo-dev-update-')), 'summary.md')
  const clean = { ...process.env }
  for (const key of ['PRIMER_UPDATE_TOKEN', 'GH_TOKEN', 'SHA']) delete clean[key]
  return promisify(execFile)(
    process.execPath,
    [join(ROOT, '.github/scripts/velo-dev-update.mjs')],
    {
      cwd: ROOT,
      // Were anything asked, it would go to a port nobody listens on.
      env: { ...clean, GITHUB_API_URL: 'http://127.0.0.1:9', GITHUB_STEP_SUMMARY: summary, ...env },
    },
  ).then(
    () => assert.fail('the command exited 0'),
    (error) => ({ code: error.code, err: error.stderr, summary: readFileSync(summary, 'utf8') }),
  )
}

test('the command without the secret: red in the log and the summary, exit 1', async () => {
  const out = await command({ SHA, PRIMER_UPDATE_TOKEN: '' })
  assert.equal(out.code, 1)
  const verdict = 'red: PRIMER_UPDATE_TOKEN is not set: the hook was not called'
  assert.equal(out.err.trim(), verdict)
  assert.equal(out.summary, `## velo-dev update\n\n\`\`\`\n${verdict}\n\`\`\`\n`)
})

test('the command on something that is not a commit: red, exit 1', async () => {
  for (const sha of ['', 'HEAD', SHA.slice(1), `${SHA}\n`]) {
    const out = await command({ SHA: sha, PRIMER_UPDATE_TOKEN: TOKEN })
    assert.equal(out.code, 1, JSON.stringify(sha))
    assert.match(out.err, /^red: SHA is not a commit/)
  }
})
