// =============================================================================
// VELO Frontend -- Instance Passport tests (tz-whitelabel §1, F1)
// =============================================================================
// The ONE place that reads instance-level VITE_* values. Every seam carries
// today's behavior as its default, so this suite pins the golden contract:
// a build without a passport is indistinguishable from the app as it ships.
//
// Every seam is a GETTER (FE-129): the runtime config must be visible at any
// access time -- launch.ts applies it only after this module has first been
// imported -- and vi.stubEnv keeps working after import too. Env-variant
// suites still go through resetModules + re-import for clean module state.
// =============================================================================

import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

/** The repository root: primer.yaml and the nginx template live outside src/. */
const REPO_ROOT = resolve(__dirname, '../../..')

async function loadInstance(): Promise<typeof import('@/platform/instance')> {
  vi.resetModules()
  return await import('@/platform/instance')
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.resetModules()
})

describe('INSTANCE -- golden defaults (a passport-less build is the golden build)', () => {
  it('every seam falls back to the shipped behavior', async () => {
    for (const name of [
      'VITE_API_BASE_URL',
      'VITE_TELEGRAM_BOT_URL',
      'VITE_DEFAULT_LOCALE',
      'VITE_LOCALES',
      'VITE_FEATURES',
    ]) {
      vi.stubEnv(name, undefined)
    }
    const { INSTANCE } = await loadInstance()

    expect(INSTANCE.apiBaseUrl).toBe('')
    expect(INSTANCE.telegramBotUrl).toBe('https://telegram.me/veloappbot')
    expect(INSTANCE.defaultLocale).toBe('ru')
    expect(INSTANCE.locales).toEqual(['ru'])
    expect(INSTANCE.features).toEqual({ all: true })
  })
})

describe('SUPPORTED_LOCALES -- the product locales (BE-188)', () => {
  it('is exactly ru, en, uk -- the catalogs in src/locales, the backend set', async () => {
    const { SUPPORTED_LOCALES, isSupportedLocale } = await loadInstance()

    expect([...SUPPORTED_LOCALES].sort()).toEqual(['en', 'ru', 'uk'])
    // Not product locales any more, and never were catalogs.
    expect(isSupportedLocale('de')).toBe(false)
    expect(isSupportedLocale('es')).toBe(false)
  })
})

describe('INSTANCE -- locale parsing (tz-i18n 0.5)', () => {
  it('an unsupported default locale falls back to ru', async () => {
    vi.stubEnv('VITE_DEFAULT_LOCALE', 'xx')
    const { INSTANCE, isSupportedLocale } = await loadInstance()

    expect(INSTANCE.defaultLocale).toBe('ru')
    expect(isSupportedLocale('en')).toBe(true)
    expect(isSupportedLocale('xx')).toBe(false)
  })

  it('the locale set keeps only known locales, in the requested order', async () => {
    vi.stubEnv('VITE_LOCALES', 'en, ru, xx')
    const { INSTANCE } = await loadInstance()

    expect(INSTANCE.locales).toEqual(['en', 'ru'])
  })

  it('a locale set with nothing known collapses to ru', async () => {
    vi.stubEnv('VITE_LOCALES', 'xx,yy')
    const { INSTANCE } = await loadInstance()

    expect(INSTANCE.locales).toEqual(['ru'])
  })
})

describe('INSTANCE -- runtime config.json (FE-129)', () => {
  it('runtime values win over the build env', async () => {
    const { INSTANCE, applyInstanceConfig } = await loadInstance()

    applyInstanceConfig({
      apiBaseUrl: 'https://api.school.example',
      telegramBotUrl: 'https://t.me/schoolbot',
      defaultLocale: 'en',
      locales: 'en,ru',
    })

    expect(INSTANCE.apiBaseUrl).toBe('https://api.school.example')
    expect(INSTANCE.telegramBotUrl).toBe('https://t.me/schoolbot')
    expect(INSTANCE.defaultLocale).toBe('en')
    expect(INSTANCE.locales).toEqual(['en', 'ru'])
  })

  it('empty runtime values fall through to the build env and golden defaults', async () => {
    const { INSTANCE, applyInstanceConfig } = await loadInstance()

    applyInstanceConfig({ apiBaseUrl: '', telegramBotUrl: '', defaultLocale: '', locales: '' })

    expect(INSTANCE.apiBaseUrl).toBe('')
    expect(INSTANCE.telegramBotUrl).toBe('https://telegram.me/veloappbot')
    expect(INSTANCE.defaultLocale).toBe('ru')
    expect(INSTANCE.locales).toEqual(['ru'])
  })

  it('a runtime defaultLocale outside the declared set falls back to ru', async () => {
    const { INSTANCE, applyInstanceConfig } = await loadInstance()

    applyInstanceConfig({ defaultLocale: 'de' })

    expect(INSTANCE.defaultLocale).toBe('ru')
  })

  it('null/undefined config resets to build env and golden', async () => {
    const { INSTANCE, applyInstanceConfig } = await loadInstance()

    applyInstanceConfig({ apiBaseUrl: 'api.school.example' })
    expect(INSTANCE.apiBaseUrl).toBe('https://api.school.example')

    applyInstanceConfig(null)
    expect(INSTANCE.apiBaseUrl).toBe('')
  })

  it('an unrendered envsubst placeholder is treated as empty', async () => {
    const { INSTANCE, applyInstanceConfig } = await loadInstance()

    // An env var absent at container start leaves `${NAME}` in /config.json.
    applyInstanceConfig({
      apiBaseUrl: '${API_BASE_URL}',
      telegramBotUrl: '${TELEGRAM_BOT_URL}',
      defaultLocale: '${DEFAULT_LANGUAGE}',
      locales: '${LANGUAGES}',
    })

    expect(INSTANCE.apiBaseUrl).toBe('')
    expect(INSTANCE.telegramBotUrl).toBe('https://telegram.me/veloappbot')
    expect(INSTANCE.defaultLocale).toBe('ru')
    expect(INSTANCE.locales).toEqual(['ru'])
  })
})

describe('normalizeApiBase -- two domains, the passport ships a host (owner 09.11)', () => {
  it('a bare host gets https://', async () => {
    const { normalizeApiBase } = await loadInstance()
    expect(normalizeApiBase('api.velo-test.xyz')).toBe('https://api.velo-test.xyz')
  })

  it('an explicit scheme is kept, the trailing slash dropped', async () => {
    const { normalizeApiBase } = await loadInstance()
    expect(normalizeApiBase('https://api.velo-test.xyz/')).toBe('https://api.velo-test.xyz')
    expect(normalizeApiBase('http://localhost:8000')).toBe('http://localhost:8000')
  })

  it('empty and whitespace stay same-origin', async () => {
    const { normalizeApiBase } = await loadInstance()
    expect(normalizeApiBase('')).toBe('')
    expect(normalizeApiBase('  ')).toBe('')
    expect(normalizeApiBase(undefined)).toBe('')
  })
})

describe('INSTANCE -- feature registry (tz-whitelabel §4, F3 consumes this)', () => {
  it("absent, empty and 'full' mean everything", async () => {
    vi.stubEnv('VITE_FEATURES', 'full')
    const { INSTANCE, hasFeature } = await loadInstance()

    expect(hasFeature(INSTANCE.features, 'payments')).toBe(true)
    expect(hasFeature(INSTANCE.features, 'anything-unheard-of')).toBe(true)
  })

  it('a comma list enables exactly the named modules; unknown names never match', async () => {
    vi.stubEnv('VITE_FEATURES', 'payments,ai')
    const { INSTANCE, hasFeature } = await loadInstance()

    expect(INSTANCE.features).toEqual({
      all: false,
      enabled: new Set(['payments', 'ai']),
    })
    expect(hasFeature(INSTANCE.features, 'payments')).toBe(true)
    expect(hasFeature(INSTANCE.features, 'ai')).toBe(true)
    expect(hasFeature(INSTANCE.features, 'diary')).toBe(false)
  })
})

describe('INSTANCE -- the URL seams read live (getter contract)', () => {
  // These two keep the per-mount read the former inline import.meta.env reads
  // had: stubbing AFTER the module is imported must still be visible.
  it('apiBaseUrl follows the env at access time', async () => {
    const { INSTANCE } = await loadInstance()

    expect(INSTANCE.apiBaseUrl).toBe('')

    vi.stubEnv('VITE_API_BASE_URL', 'https://velo-backend.test')
    expect(INSTANCE.apiBaseUrl).toBe('https://velo-backend.test')

    vi.stubEnv('VITE_API_BASE_URL', '')
    expect(INSTANCE.apiBaseUrl).toBe('')
  })

  it('telegramBotUrl falls back to the bot when the build has none', async () => {
    const { INSTANCE } = await loadInstance()

    vi.stubEnv('VITE_TELEGRAM_BOT_URL', 'https://t.me/schoolbot')
    expect(INSTANCE.telegramBotUrl).toBe('https://t.me/schoolbot')

    vi.stubEnv('VITE_TELEGRAM_BOT_URL', '')
    expect(INSTANCE.telegramBotUrl).toBe('https://telegram.me/veloappbot')
  })
})

describe('isOptionEnabled -- instance options (FE-151, protocol 5.2.3)', () => {
  it('the eleven options of primer.yaml, in its order', async () => {
    // BE-284: login, comms' sign-in module, joined the nine. BE-325: oauth,
    // comms' door of the AI clients, took the place of mcp (velo's own).
    // BE-422: stream, the calls of any service, took the place of the two options
    // of the two services -- twelve were right until then.
    const { OPTION_NAMES } = await loadInstance()
    expect(OPTION_NAMES).toEqual([
      'payments',
      'schools',
      'stream',
      'telegram',
      'llm',
      'login_email',
      'email',
      'email_open',
      'login',
      'oauth',
      'posthog',
    ])
  })

  it('names exactly the options of primer.yaml and of the rendered /config.json', async () => {
    // An option the passport carries but this list lacks is never read: the
    // flag arrives and the screen behind it stays shut (BE-271 login_email).
    const { OPTION_NAMES } = await loadInstance()
    const primer = readFileSync(resolve(REPO_ROOT, 'primer.yaml'), 'utf8')
    const declared = /^options:\s*\[([^\]]*)\]/m.exec(primer)?.[1] ?? ''
    expect(declared.split(',').map((name) => name.trim())).toEqual([...OPTION_NAMES])

    const template = JSON.parse(
      readFileSync(resolve(REPO_ROOT, 'frontend/nginx/config.json.template'), 'utf8'),
    ) as { options: Record<string, string> }
    expect(Object.keys(template.options)).toEqual([...OPTION_NAMES])
  })

  it('every option flag reaches /config.json: the template, the image filter and its smoke', async () => {
    // BE-284 fix: OPTION_LOGIN was in the template but not in the image's
    // envsubst filter, so the rendered /config.json kept ${OPTION_LOGIN} on
    // every server; the image's smoke did not name it either. Each place
    // that lists the flags is held to primer.yaml's options here.
    const { OPTION_NAMES } = await loadInstance()
    const flag = (name: string) => `OPTION_${name.toUpperCase()}`
    const wanted = OPTION_NAMES.map(flag)

    const template = JSON.parse(
      readFileSync(resolve(REPO_ROOT, 'frontend/nginx/config.json.template'), 'utf8'),
    ) as { options: Record<string, string> }
    expect(template.options).toEqual(
      Object.fromEntries(OPTION_NAMES.map((name) => [name, `\${${flag(name)}}`])),
    )

    // frontend/Dockerfile: envsubst renders only the names its filter lets
    // through; a flag outside it stays a placeholder.
    const dockerfile = readFileSync(resolve(REPO_ROOT, 'frontend/Dockerfile'), 'utf8')
    const filters = [...dockerfile.matchAll(/NGINX_ENVSUBST_FILTER='\^\(([^)]*)\)\$'/g)]
    expect(filters).toHaveLength(1)
    const filtered = (filters[0]?.[1] ?? '').split('|')
    expect(filtered.filter((name) => name.startsWith('OPTION_'))).toEqual(wanted)

    // .github/scripts/docker-smoke.mjs: the environment it starts the image
    // with, and the config.json key each flag must land in.
    const smoke = readFileSync(resolve(REPO_ROOT, '.github/scripts/docker-smoke.mjs'), 'utf8')
    const block = (name: string) =>
      /\{([^}]*)\}/.exec(smoke.split(`const ${name} = `)[1] ?? '')?.[1] ?? ''
    const env = [...block('ENV').matchAll(/^\s*(OPTION_[A-Z_]+):/gm)].map((m) => m[1])
    expect(env).toEqual(wanted)
    const config = [...block('CONFIG').matchAll(/'options\.([a-z_]+)':\s*'([A-Z_]+)'/g)].map(
      (m) => [m[1], m[2]],
    )
    expect(config).toEqual(OPTION_NAMES.map((name) => [name, flag(name)]))
  })

  it('login_email follows its flag like any other option', async () => {
    const { applyInstanceConfig, isOptionEnabled } = await loadInstance()
    expect(isOptionEnabled('login_email')).toBe(true)
    applyInstanceConfig({ options: { login_email: 'false' } })
    expect(isOptionEnabled('login_email')).toBe(false)
    applyInstanceConfig({ options: { login_email: 'true' } })
    expect(isOptionEnabled('login_email')).toBe(true)
  })

  it('no options block (local dev, no /config.json) is the golden build: every option on', async () => {
    const { OPTION_NAMES, applyInstanceConfig, isOptionEnabled } = await loadInstance()
    for (const name of OPTION_NAMES) expect(isOptionEnabled(name)).toBe(true)
    applyInstanceConfig({ apiBaseUrl: 'api.example.test' })
    for (const name of OPTION_NAMES) expect(isOptionEnabled(name)).toBe(true)
  })

  it("only the literal 'true' turns an option on", async () => {
    const { applyInstanceConfig, isOptionEnabled } = await loadInstance()
    applyInstanceConfig({
      options: { payments: 'true', schools: ' true ', oauth: 'false', stream: 'TRUE', llm: '1' },
    })
    expect(isOptionEnabled('payments')).toBe(true)
    expect(isOptionEnabled('schools')).toBe(true)
    expect(isOptionEnabled('oauth')).toBe(false)
    expect(isOptionEnabled('stream')).toBe(false)
    expect(isOptionEnabled('llm')).toBe(false)
    // Absent from the block: off.
    expect(isOptionEnabled('telegram')).toBe(false)
  })

  it('an empty value and an unrendered ${OPTION_X} (the variable unset) are off', async () => {
    const { applyInstanceConfig, isOptionEnabled } = await loadInstance()
    applyInstanceConfig({
      options: { payments: '', schools: '${OPTION_SCHOOLS}', oauth: '   ' },
    })
    expect(isOptionEnabled('payments')).toBe(false)
    expect(isOptionEnabled('schools')).toBe(false)
    expect(isOptionEnabled('oauth')).toBe(false)
  })

  it('a block of placeholders only still means "the instance decides": all off', async () => {
    const { OPTION_NAMES, applyInstanceConfig, isOptionEnabled } = await loadInstance()
    applyInstanceConfig({
      options: Object.fromEntries(OPTION_NAMES.map((n) => [n, `\${OPTION_${n.toUpperCase()}}`])),
    })
    for (const name of OPTION_NAMES) expect(isOptionEnabled(name)).toBe(false)
  })

  it('an unknown option is off, whatever the block says', async () => {
    const { applyInstanceConfig, isOptionEnabled } = await loadInstance()
    applyInstanceConfig({ options: { payments: 'true', diary: 'true' } })
    // @ts-expect-error -- an option primer.yaml does not declare
    expect(isOptionEnabled('diary')).toBe(false)
  })

  it('the switched-off literal is not a flag: off, and never a value of any seam', async () => {
    const { applyInstanceConfig, isOptionEnabled } = await loadInstance()
    applyInstanceConfig({ options: { payments: 'primer-switched-off' } })
    expect(isOptionEnabled('payments')).toBe(false)
  })

  it('a malformed options block (not an object) is ignored -- golden', async () => {
    const { applyInstanceConfig, isOptionEnabled } = await loadInstance()
    applyInstanceConfig({ options: 'payments' } as never)
    expect(isOptionEnabled('payments')).toBe(true)
    applyInstanceConfig({ options: ['payments'] } as never)
    expect(isOptionEnabled('payments')).toBe(true)
  })

  it('options never leak into the other seams', async () => {
    const { INSTANCE, applyInstanceConfig } = await loadInstance()
    vi.stubEnv('VITE_API_BASE_URL', undefined)
    applyInstanceConfig({ options: { payments: 'true' } })
    expect(INSTANCE.apiBaseUrl).toBe('')
  })
})

describe('INSTANCE.currency -- one currency per instance, no default (BE-295)', () => {
  it('the runtime /config.json wins over the build env', async () => {
    vi.stubEnv('VITE_CURRENCY', 'eur')
    const { INSTANCE, applyInstanceConfig } = await loadInstance()

    applyInstanceConfig({ currency: 'uah' })

    expect(INSTANCE.currency).toBe('uah')
  })

  it('without /config.json the build env decides', async () => {
    vi.stubEnv('VITE_CURRENCY', 'uah')
    const { INSTANCE, applyInstanceConfig } = await loadInstance()

    applyInstanceConfig(null)

    expect(INSTANCE.currency).toBe('uah')
  })

  it('an empty or unrendered runtime value falls through to the build env', async () => {
    vi.stubEnv('VITE_CURRENCY', 'eur')
    const { INSTANCE, applyInstanceConfig } = await loadInstance()

    applyInstanceConfig({ currency: '${CURRENCY}' })
    expect(INSTANCE.currency).toBe('eur')

    applyInstanceConfig({ currency: '' })
    expect(INSTANCE.currency).toBe('eur')
  })

  it.each([
    ['absent', undefined],
    ['empty', ''],
    ['blank', '   '],
  ])(
    'with neither source (build env %s) reading it is a configuration error',
    async (_name, env) => {
      vi.stubEnv('VITE_CURRENCY', env)
      const { INSTANCE, applyInstanceConfig } = await loadInstance()

      applyInstanceConfig({ currency: '${CURRENCY}' })

      expect(() => INSTANCE.currency).toThrow('The instance currency is not configured')
    },
  )

  it('the rendered /config.json carries the passport variable CURRENCY', () => {
    const template = JSON.parse(
      readFileSync(resolve(REPO_ROOT, 'frontend/nginx/config.json.template'), 'utf8'),
    ) as Record<string, unknown>

    expect(template.currency).toBe('${CURRENCY}')
  })
})

describe('INSTANCE.posthog -- PostHog only with its option, key and address (FE-491)', () => {
  // Invented values: no real project key or address lives in this repository.
  const KEY = 'phc_test_not_a_key'
  const HOST = 'https://ph.example.test'

  it('the option on with a key and an https address: the target, without a trailing slash', async () => {
    const { INSTANCE, applyInstanceConfig } = await loadInstance()
    applyInstanceConfig({
      posthogKey: ` ${KEY} `,
      posthogHost: `${HOST}/`,
      options: { posthog: 'true' },
    })

    expect(INSTANCE.posthog).toEqual({ key: KEY, host: HOST })
  })

  it('a path of a proxy is kept', async () => {
    const { INSTANCE, applyInstanceConfig } = await loadInstance()
    applyInstanceConfig({
      posthogKey: KEY,
      posthogHost: `${HOST}/ingest/`,
      options: { posthog: 'true' },
    })

    expect(INSTANCE.posthog?.host).toBe(`${HOST}/ingest`)
  })

  it.each([
    ['off', 'false'],
    ['switched off by the machine', 'primer-switched-off'],
    ['unrendered', '${OPTION_POSTHOG}'],
  ])('the option %s: no PostHog, whatever the key and address say', async (_name, flag) => {
    const { INSTANCE, applyInstanceConfig } = await loadInstance()
    applyInstanceConfig({ posthogKey: KEY, posthogHost: HOST, options: { posthog: flag } })

    expect(INSTANCE.posthog).toBeNull()
  })

  it('no /config.json (local dev, the golden build): no key, so no PostHog', async () => {
    const { INSTANCE, isOptionEnabled } = await loadInstance()

    expect(isOptionEnabled('posthog')).toBe(true)
    expect(INSTANCE.posthog).toBeNull()
  })

  it.each([
    ['no key', { posthogHost: HOST }],
    ['an empty key', { posthogKey: '  ', posthogHost: HOST }],
    ['an unrendered key', { posthogKey: '${POSTHOG_KEY}', posthogHost: HOST }],
    ['no address', { posthogKey: KEY }],
    ['an unrendered address', { posthogKey: KEY, posthogHost: '${POSTHOG_HOST}' }],
    ['an address without a scheme', { posthogKey: KEY, posthogHost: 'ph.example.test' }],
    ['plain http', { posthogKey: KEY, posthogHost: 'http://ph.example.test' }],
    ['another scheme', { posthogKey: KEY, posthogHost: 'javascript:alert(1)' }],
    ['a query', { posthogKey: KEY, posthogHost: `${HOST}/?x=1` }],
    ['a fragment', { posthogKey: KEY, posthogHost: `${HOST}/#x` }],
    ['credentials', { posthogKey: KEY, posthogHost: 'https://u:p@ph.example.test' }],
  ])('the option on, %s: no PostHog', async (_name, values) => {
    const { INSTANCE, applyInstanceConfig } = await loadInstance()
    applyInstanceConfig({ ...values, options: { posthog: 'true' } })

    expect(INSTANCE.posthog).toBeNull()
  })

  it('plain http on this machine is an address (a local stand)', async () => {
    const { INSTANCE, applyInstanceConfig } = await loadInstance()
    applyInstanceConfig({
      posthogKey: KEY,
      posthogHost: 'http://127.0.0.1:8765',
      options: { posthog: 'true' },
    })

    expect(INSTANCE.posthog).toEqual({ key: KEY, host: 'http://127.0.0.1:8765' })
  })

  it('the rendered /config.json carries POSTHOG_KEY and POSTHOG_HOST', () => {
    const template = JSON.parse(
      readFileSync(resolve(REPO_ROOT, 'frontend/nginx/config.json.template'), 'utf8'),
    ) as Record<string, unknown>

    expect(template.posthogKey).toBe('${POSTHOG_KEY}')
    expect(template.posthogHost).toBe('${POSTHOG_HOST}')
    const dockerfile = readFileSync(resolve(REPO_ROOT, 'frontend/Dockerfile'), 'utf8')
    const filter = /NGINX_ENVSUBST_FILTER='\^\(([^)]*)\)\$'/.exec(dockerfile)?.[1] ?? ''
    expect(filter.split('|')).toEqual(expect.arrayContaining(['POSTHOG_KEY', 'POSTHOG_HOST']))
  })
})
