#!/usr/bin/env node
// =============================================================================
// VELO CI -- smoke test of the built frontend IMAGE (FE-159).
//
// The other jobs check the app as vite builds it; nothing checked the image
// the machine actually runs -- the Dockerfile's COPY paths and pnpm filter,
// the nginx config, the entrypoint scripts and the /config.json template.
// The stand fell three times on exactly that (05-07.11). This script starts
// the image the way the machine does (environment only, `app` resolvable for
// the /api proxy_pass) and asserts what the machine relies on:
//
//   /config.json          -- every declared key rendered from the environment
//                            under its primer.yaml name, nothing left as
//                            ${...}, no `brand` (a skin property since 09.11),
//                            no key beyond the declared set. A renamed env
//                            var (DEFAULT_LOCALE -> DEFAULT_LANGUAGE, FE-158)
//                            shows up as an empty or unrendered value. The
//                            option flags OPTION_<O> (every one of primer.yaml) land in the
//                            `options` block (FE-151), on AND off.
//   /                     -- 200, the SPA's index.html.
//   /health, /ready       -- 404: closed in this container (protocol 9.3).
//   /manifest.webmanifest -- lang of the instance (FE-155), not the golden 'ru'.
//   /build-info.json      -- the release/commit the build was given.
//   assets/               -- the master's computer workplace is in the build
//                            (FE-425): its chunk exists only with it on.
//   validate-texts        -- run as the machine runs it, over a package with
//                            every notification text this build needs and over
//                            one without one of them (BE-470): the check under
//                            the image's own njs, on the needs the image
//                            carries, with the release and commit of the build.
//
// Node stdlib + the docker CLI only.
// Usage: node .github/scripts/docker-smoke.mjs <image> [expected-commit] [expected-release]
// =============================================================================
import { execFileSync, spawnSync } from 'node:child_process'
import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fullSheet } from '../../frontend/scripts/lib/comms-sheet.fixture.mjs'

const [image, expectedCommit, expectedRelease] = process.argv.slice(2)
if (!image) {
  console.error('usage: docker-smoke.mjs <image> [expected-commit] [expected-release]')
  process.exit(2)
}

// The instance environment. Every value differs from any golden default, so
// a value that did not come from HERE cannot pass. DEFAULT_LANGUAGE is 'en'
// because the golden manifest is 'ru'. The option flags (FE-151) mix 'true'
// and 'false': the golden build is every option on, and a flag rendered into
// the wrong key cannot pass both ways.
const ENV = {
  API_BASE_URL: 'api.example.test',
  TELEGRAM_BOT_URL: 'https://t.me/velo_ci_smoke_bot',
  DEFAULT_LANGUAGE: 'en',
  LANGUAGES: 'en,ru',
  CURRENCY: 'uah',
  OPTION_PAYMENTS: 'false',
  OPTION_SCHOOLS: 'true',
  OPTION_STREAM: 'true',
  OPTION_TELEGRAM: 'true',
  OPTION_LLM: 'false',
  OPTION_LOGIN_EMAIL: 'true',
  OPTION_EMAIL: 'true',
  OPTION_EMAIL_OPEN: 'false',
  OPTION_LOGIN: 'true',
  OPTION_OAUTH: 'false',
  // FE-491: the option on, so the entrypoint writes PostHog's address into the
  // CSP; an invented key and address (no real project in this repository).
  OPTION_POSTHOG: 'true',
  POSTHOG_KEY: 'phc_velo_ci_smoke_not_a_key',
  POSTHOG_HOST: 'https://ph.example.test',
  // BE-422: the option stream on, so the entrypoint writes the domains of the
  // calls into the CSP too; invented hosts, one with everything under it.
  STREAM_CALLS_DOMAINS: 'calls.example.test,*.reserve.example.test',
}
// config.json key -> the env var it must carry (nginx/config.json.template).
// A dotted key is a key inside a block: `options.payments` is
// config.options.payments.
const CONFIG = {
  apiBaseUrl: 'API_BASE_URL',
  telegramBotUrl: 'TELEGRAM_BOT_URL',
  defaultLocale: 'DEFAULT_LANGUAGE',
  locales: 'LANGUAGES',
  currency: 'CURRENCY',
  posthogKey: 'POSTHOG_KEY',
  posthogHost: 'POSTHOG_HOST',
  'options.payments': 'OPTION_PAYMENTS',
  'options.schools': 'OPTION_SCHOOLS',
  'options.stream': 'OPTION_STREAM',
  'options.telegram': 'OPTION_TELEGRAM',
  'options.llm': 'OPTION_LLM',
  'options.login_email': 'OPTION_LOGIN_EMAIL',
  'options.email': 'OPTION_EMAIL',
  'options.email_open': 'OPTION_EMAIL_OPEN',
  'options.login': 'OPTION_LOGIN',
  'options.oauth': 'OPTION_OAUTH',
  'options.posthog': 'OPTION_POSTHOG',
}
// The value at a dotted CONFIG key, or undefined.
const at = (obj, key) => key.split('.').reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), obj)
// The keys CONFIG declares at one level: '' -> the top level, 'options' -> the block.
const declared = (prefix) =>
  new Set(
    Object.keys(CONFIG)
      .filter((k) => (prefix ? k.startsWith(`${prefix}.`) : true))
      .map((k) => (prefix ? k.slice(prefix.length + 1) : k).split('.')[0]),
  )

const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8' }).trim()

const failures = []
const check = (ok, what) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${what}`)
  if (!ok) failures.push(what)
}

const name = `velo-frontend-smoke-${process.pid}`
const envArgs = Object.entries(ENV).flatMap(([k, v]) => ['-e', `${k}=${v}`])
// --add-host: nginx resolves the /api upstream (`app`) at start; without it
// the container exits before serving anything. Random host port: the script
// also runs on a developer machine where 3000 may be taken.
docker('run', '-d', '--name', name, '--add-host', 'app:127.0.0.1', ...envArgs, '-p', '127.0.0.1::3000', image)

// Ctrl-C / a cancelled job must not leave the container behind.
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    spawnSync('docker', ['rm', '-f', name])
    process.exit(130)
  })
}

let exitCode = 1
try {
  const base = `http://${docker('port', name, '3000/tcp').split('\n')[0]}`
  console.log(`container ${name} on ${base}\n`)

  // Wait for nginx: the entrypoint scripts run first.
  let up = false
  for (let i = 0; i < 60 && !up; i++) {
    try {
      await fetch(`${base}/`, { signal: AbortSignal.timeout(5000) })
      up = true
    } catch {
      if (docker('inspect', '-f', '{{.State.Running}}', name) !== 'true') break
      await new Promise((r) => setTimeout(r, 500))
    }
  }
  if (!up) throw new Error('the container never served HTTP (see its log below)')

  const get = async (path) => {
    const res = await fetch(`${base}${path}`, { redirect: 'manual', signal: AbortSignal.timeout(5000) })
    return { status: res.status, type: res.headers.get('content-type') ?? '', body: await res.text() }
  }
  const json = (body) => {
    try {
      return JSON.parse(body)
    } catch {
      return undefined
    }
  }

  // --- /config.json ---------------------------------------------------------
  const cfg = await get('/config.json')
  check(cfg.status === 200, `/config.json -> 200 (got ${cfg.status})`)
  check(!cfg.body.includes('${'), '/config.json has no unrendered ${...}')
  const config = json(cfg.body)
  check(config !== undefined && typeof config === 'object', '/config.json is valid JSON')
  if (config) {
    for (const [key, env] of Object.entries(CONFIG)) {
      check(at(config, key) === ENV[env], `config.${key} = $${env} (${JSON.stringify(ENV[env])}; got ${JSON.stringify(at(config, key))})`)
    }
    check(!('brand' in config), 'config has no `brand`')
    const top = declared('')
    const extra = Object.keys(config).filter((k) => !top.has(k))
    check(extra.length === 0, `config has no undeclared keys${extra.length ? ` (got ${extra.join(', ')})` : ''}`)
    const options = config.options && typeof config.options === 'object' ? config.options : {}
    const known = declared('options')
    const extraOptions = Object.keys(options).filter((k) => !known.has(k))
    check(
      extraOptions.length === 0,
      `config.options has no undeclared options${extraOptions.length ? ` (got ${extraOptions.join(', ')})` : ''}`,
    )
  }

  // --- / and the SPA --------------------------------------------------------
  const root = await get('/')
  check(root.status === 200, `/ -> 200 (got ${root.status})`)
  check(root.type.startsWith('text/html') && root.body.includes('id="app"'), '/ serves the SPA index.html')

  // --- CSP: the instance's sources in the policy (FE-491, BE-422) -----------
  const csp = (await fetch(`${base}/`, { signal: AbortSignal.timeout(5000) })).headers.get(
    'content-security-policy-report-only',
  ) ?? ''
  const connect = /connect-src ([^;]*)/.exec(csp)?.[1] ?? ''
  check(
    connect.split(' ').includes(ENV.POSTHOG_HOST),
    `CSP connect-src lists $POSTHOG_HOST (got ${JSON.stringify(connect)})`,
  )
  const frame = /frame-src ([^;]*)/.exec(csp)?.[1] ?? ''
  for (const domain of ENV.STREAM_CALLS_DOMAINS.split(',')) {
    for (const [name, got] of [['connect-src', connect], ['frame-src', frame]]) {
      check(
        got.split(' ').includes(`https://${domain}`),
        `CSP ${name} lists https://${domain} of $STREAM_CALLS_DOMAINS (got ${JSON.stringify(got)})`,
      )
    }
  }

  // --- health endpoints are closed here -------------------------------------
  for (const path of ['/health', '/ready']) {
    const r = await get(path)
    check(r.status === 404, `${path} -> 404 (got ${r.status})`)
  }

  // --- manifest: instance language (FE-155) ---------------------------------
  const man = await get('/manifest.webmanifest')
  const manifest = json(man.body)
  check(man.status === 200, `/manifest.webmanifest -> 200 (got ${man.status})`)
  check(
    manifest?.lang === ENV.DEFAULT_LANGUAGE,
    `manifest.lang = $DEFAULT_LANGUAGE (${ENV.DEFAULT_LANGUAGE}; got ${JSON.stringify(manifest?.lang)})`,
  )

  // --- build identity -------------------------------------------------------
  const info = json((await get('/build-info.json')).body)
  check(typeof info?.release === 'string' && info.release !== '', `build-info.json has a release (got ${JSON.stringify(info?.release)})`)
  if (expectedRelease) {
    check(info?.release === expectedRelease, `build-info.json release = ${expectedRelease} (got ${JSON.stringify(info?.release)})`)
  }
  if (expectedCommit) {
    check(info?.commit === expectedCommit, `build-info.json commit = ${expectedCommit} (got ${JSON.stringify(info?.commit)})`)
  }

  // --- the master's computer workplace is built in (FE-425) -----------------
  const assets = docker('exec', name, 'ls', '/usr/share/nginx/html/assets').split('\n')
  check(
    assets.some((file) => /^MasterWorkplace-[\w-]+\.js$/.test(file)),
    "the image carries the master's computer workplace (assets/MasterWorkplace-*.js)",
  )

  // --- validate-texts over a package of texts (BE-470) ----------------------
  const lib = '/usr/local/lib/primer'
  const needs = json(docker('exec', name, 'cat', `${lib}/comms-needs.json`))
  const languages = docker('exec', name, 'ls', `${lib}/texts`)
    .split('\n')
    .map((file) => file.replace(/\.json$/, ''))
  const type = Object.keys(needs?.types ?? {}).find((t) => needs.types[t].required)
  check(type !== undefined && languages.length > 0, 'the image says which notification texts it needs')
  const texts = mkdtempSync(join(tmpdir(), 'velo-texts-'))
  try {
    mkdirSync(join(texts, 'comms'))
    writeFileSync(join(texts, 'primer-package.yaml'), 'schema: 1\ncontract: "1.0"\n')
    for (const language of languages) writeFileSync(join(texts, `comms/${language}.yaml`), fullSheet(needs))
    // Root of the container without capabilities reads what anybody may.
    chmodSync(texts, 0o755)
    // The machine's own way (pridem steps/packages.py): no network, no capability.
    const validate = () => {
      const run = spawnSync(
        'docker',
        ['run', '--rm', '--network', 'none', '--cap-drop', 'ALL', '-v', `${texts}:/srv/texts:ro`, image, 'validate-texts', '/srv/texts'],
        { encoding: 'utf8', timeout: 60_000 },
      )
      return { status: run.status, said: `${run.stdout}${run.stderr}` }
    }
    const good = validate()
    check(good.status === 0, `validate-texts passes a package with every text (exit ${good.status}: ${good.said.trim()})`)
    writeFileSync(join(texts, `comms/${languages[0]}.yaml`), fullSheet(needs, (t) => t === type))
    const bad = validate()
    const velo = `velo ${expectedRelease ?? needs.release} (${(expectedCommit ?? needs.commit).slice(0, 8)})`
    check(bad.status === 1, `validate-texts refuses a package without ${type} (exit ${bad.status})`)
    for (const said of [`comms/${languages[0]}.yaml: ${type}: missing: `, `; needed by ${velo}: `]) {
      check(bad.said.includes(said), `validate-texts says ${JSON.stringify(said)} (got ${JSON.stringify(bad.said)})`)
    }
  } finally {
    rmSync(texts, { recursive: true, force: true })
  }

  exitCode = failures.length ? 1 : 0
} catch (err) {
  failures.push(String(err?.message ?? err))
  console.error(`\nFAIL  ${err?.message ?? err}`)
} finally {
  if (exitCode !== 0) {
    console.error('\n--- container log ---')
    // nginx logs to both streams; keep both.
    const logs = spawnSync('docker', ['logs', name], { encoding: 'utf8' })
    console.error(`${logs.stdout ?? ''}${logs.stderr ?? ''}`)
  }
  try {
    docker('rm', '-f', name)
  } catch {
    // already gone
  }
}

const summary = failures.length ? `${failures.length} check(s) failed` : 'all checks passed'
console.log(`\n${summary}`)
if (process.env.GITHUB_STEP_SUMMARY) {
  appendFileSync(
    process.env.GITHUB_STEP_SUMMARY,
    `### Image smoke: ${summary}\n\n${failures.map((f) => `- ${f}`).join('\n')}\n`,
  )
}
process.exit(exitCode)
