// =============================================================================
// VELO Frontend -- platform/launch.ts tests (BE-149)
// =============================================================================
//
// The launch decision is the one question everything in launch.ts hangs on:
// did Telegram launch this page? A wrong "no" boots the Telegram Mini App as a
// standalone page (the "Open in Telegram" stub INSIDE Telegram); a wrong "yes"
// sends a browser to telegram.org and leaves the installed app without
// viewport-fit=cover. Both directions are pinned here, along the three twin
// axes: REPEAT (params twice, loader called twice), EMPTY (empty values, bare
// separators, empty mark), SHORTAGE (only some params, storage that throws).
//
// The second question is what the start does when an answer does not come
// (FE-474): nothing is imported on a guess. /config.json is asked again and
// then held behind a retry, so is the Telegram script, and the app's code gets
// a retry when it fails or hangs.
//
// The script element is never really inserted: a real <script src> in
// happy-dom would try the network. Tests capture it at appendChild and fire
// its onload/onerror by hand -- which is exactly the contract loadTelegramScript
// relies on.
// =============================================================================

import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest'
import {
  APP_SLOW_MS,
  CONFIG_ATTEMPTS,
  INSTANCE_CONFIG_URL,
  TELEGRAM_LAUNCH_KEY,
  TELEGRAM_SCRIPT_URL,
  TELEGRAM_SILENT_RETRY_MS,
  TELEGRAM_SLOW_MS,
  applyStandaloneViewport,
  hasLaunchParams,
  isTelegramLaunch,
  launchedByTelegram,
  loadInstanceConfig,
  loadTelegramScript,
  prepareHost,
  startApp,
  type ConfigAttempt,
  type StartPage,
} from '@/platform/launch'
import {
  BOOT_SCREEN_ID,
  createBootScreen,
  type BootProblem,
  type BootScreen,
} from '@/platform/boot-screen'
import { installChunkReload } from '@/platform/chunk-reload'
import { INSTANCE, applyInstanceConfig } from '@/platform/instance'

const BASE_VIEWPORT =
  'width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no, interactive-widget=resizes-visual'

/** In-memory Storage double; `failGet` / `failSet` make it throw like a blocked one. */
function memoryStorage(
  init: Record<string, string> = {},
  opts: { failGet?: boolean; failSet?: boolean } = {},
): Storage {
  const data = new Map(Object.entries(init))
  return {
    get length() {
      return data.size
    },
    clear: () => data.clear(),
    key: (i: number) => [...data.keys()][i] ?? null,
    getItem: (k: string) => {
      if (opts.failGet) throw new Error('SecurityError')
      return data.get(k) ?? null
    },
    setItem: (k: string, v: string) => {
      if (opts.failSet) throw new Error('QuotaExceededError')
      data.set(k, v)
    },
    removeItem: (k: string) => {
      data.delete(k)
    },
  }
}

/** Minimal Document double for the loader: records created scripts. */
function fakeDoc(): { doc: Document; scripts: HTMLScriptElement[] } {
  const scripts: HTMLScriptElement[] = []
  const doc = {
    createElement: () => {
      const s = {
        src: '',
        onload: null,
        onerror: null,
        remove: vi.fn(),
      } as unknown as HTMLScriptElement
      scripts.push(s)
      return s
    },
    head: { appendChild: vi.fn() },
  } as unknown as Document
  return { doc, scripts }
}

function viewportMeta(): HTMLMetaElement {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="viewport"]')
  if (!meta) throw new Error('the page has no viewport tag')
  return meta
}

/** The n-th script that was appended; fails the test when there is none. */
function scriptAt(scripts: readonly HTMLScriptElement[], index: number): HTMLScriptElement {
  const script = scripts[index]
  if (!script) throw new Error(`no script #${index} was appended`)
  return script
}

/** The first script that was appended. */
function appendedScript(scripts: readonly HTMLScriptElement[]): HTMLScriptElement {
  return scriptAt(scripts, 0)
}

/** Fire the script's `load` the way the browser does. */
function finishLoad(script: HTMLScriptElement): void {
  if (!script.onload) throw new Error('the script has no onload handler')
  script.onload(new Event('load'))
}

/** Fire the script's `error` the way the browser does. */
function failLoad(script: HTMLScriptElement): void {
  if (!script.onerror) throw new Error('the script has no onerror handler')
  script.onerror(new Event('error'))
}

/** Capture what the start appends to the real <head> instead of inserting it. */
function captureScripts(): HTMLScriptElement[] {
  const appended: HTMLScriptElement[] = []
  vi.spyOn(document.head, 'appendChild').mockImplementation(<T extends Node>(node: T): T => {
    appended.push(node as unknown as HTMLScriptElement)
    return node
  })
  return appended
}

/**
 * The start's screen as a double: what it was asked to say, and a `retry()`
 * that answers the question standing now, as a tap on Retry does.
 */
function fakeScreen() {
  const asked: { problem: BootProblem; botUrl: string | null | undefined }[] = []
  let standing: (() => void) | null = null
  let removed = false
  const screen: BootScreen = {
    ask: (problem, botUrl) => {
      asked.push({ problem, botUrl })
      return new Promise((resolve) => {
        standing = () => {
          standing = null
          resolve(() => true)
        }
      })
    },
    wait: () => {
      standing = null
    },
    done: () => {
      standing = null
      removed = true
    },
  }
  return {
    screen,
    asked,
    /** What the person is being asked now, or null behind the spinner. */
    asking: () => (standing ? (asked.at(-1)?.problem ?? null) : null),
    removed: () => removed,
    retry: () => {
      if (!standing) throw new Error('nothing is being asked')
      standing()
    },
  }
}

function fakePage(
  answers: { reload?: boolean; reloadOnce?: boolean } = {},
): StartPage & { reload: ReturnType<typeof vi.fn>; reloadOnce: ReturnType<typeof vi.fn> } {
  return {
    reload: vi.fn(async () => answers.reload ?? true),
    reloadOnce: vi.fn(async () => answers.reloadOnce ?? true),
  }
}

/** A /config.json answer. */
function configAnswer(body: string = '{}'): Response {
  return new Response(body, { headers: { 'content-type': 'application/json' } })
}

beforeEach(() => {
  sessionStorage.clear()
  document.head.innerHTML = `<meta name="viewport" content="${BASE_VIEWPORT}" />`
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  applyInstanceConfig(null)
  window.history.replaceState(null, '', '/')
})

describe('hasLaunchParams -- Telegram launch parameters in the URL', () => {
  it.each([
    ['hash, full launch', 'https://x.test/#tgWebAppData=query_id%3D1&tgWebAppVersion=8.0'],
    ['query (some clients)', 'https://x.test/?tgWebAppStartParam=open_practice__1'],
    ['reply-keyboard launch: version only, no data', 'https://x.test/#tgWebAppVersion=8.0'],
    ['REPEAT: in both query and hash', 'https://x.test/?tgWebAppData=a#tgWebAppData=a'],
    ['EMPTY value: key present, nothing after "="', 'https://x.test/#tgWebAppData='],
    ['after a route path', 'https://x.test/practices/7#tgWebAppPlatform=ios'],
  ])('%s -> true', (_label, href) => {
    expect(hasLaunchParams(href)).toBe(true)
  })

  it.each([
    ['no query, no hash', 'https://x.test/practices/7'],
    ['EMPTY: bare "#"', 'https://x.test/#'],
    ['EMPTY: bare "?"', 'https://x.test/?'],
    ['an app hash, not Telegram', 'https://x.test/diary#entry-42'],
    ['an unrelated query', 'https://x.test/?utm_source=tg'],
    ['the prefix only inside a VALUE', 'https://x.test/?ref=tgWebAppData'],
  ])('%s -> false', (_label, href) => {
    expect(hasLaunchParams(href)).toBe(false)
  })
})

describe('isTelegramLaunch -- URL first, then the session mark', () => {
  it('URL params -> true AND the mark is left for a later reload', () => {
    const storage = memoryStorage()

    expect(isTelegramLaunch('https://x.test/#tgWebAppData=a', () => storage)).toBe(true)
    expect(storage.getItem(TELEGRAM_LAUNCH_KEY)).toBe('1')
  })

  it('reload after in-app navigation: URL lost its params, the mark answers', () => {
    // The state a Telegram "Reload" (or chunk-reload.ts) produces: without the
    // mark the Mini App would come back up as the standalone stub.
    const storage = memoryStorage({ [TELEGRAM_LAUNCH_KEY]: '1' })

    expect(isTelegramLaunch('https://x.test/practices/7', () => storage)).toBe(true)
  })

  it('plain browser: no params, no mark -> false, and nothing is written', () => {
    const storage = memoryStorage()

    expect(isTelegramLaunch('https://x.test/', () => storage)).toBe(false)
    expect(storage.length).toBe(0)
  })

  it.each([
    ['EMPTY mark', ''],
    ['foreign value', 'true'],
  ])('%s -> false (only the exact mark counts)', (_label, value) => {
    const storage = memoryStorage({ [TELEGRAM_LAUNCH_KEY]: value })

    expect(isTelegramLaunch('https://x.test/', () => storage)).toBe(false)
  })

  it('SHORTAGE: storage that throws on read -> false, not an exception', () => {
    const storage = memoryStorage({}, { failGet: true })

    expect(isTelegramLaunch('https://x.test/', () => storage)).toBe(false)
  })

  it('SHORTAGE: unwritable storage still detects THIS load from the URL', () => {
    const storage = memoryStorage({}, { failSet: true })

    expect(isTelegramLaunch('https://x.test/#tgWebAppData=a', () => storage)).toBe(true)
  })

  it('SHORTAGE: storage getter itself throws -> false', () => {
    expect(
      isTelegramLaunch('https://x.test/', () => {
        throw new Error('SecurityError')
      }),
    ).toBe(false)
  })
})

describe('loadTelegramScript', () => {
  it('appends ONE script with the CDN url and resolves true on load', async () => {
    const { doc, scripts } = fakeDoc()
    let settled = false

    const p = loadTelegramScript(doc).then((loaded) => {
      settled = true
      return loaded
    })
    await Promise.resolve()
    expect(settled).toBe(false) // waits for the script, does not race it

    expect(scripts).toHaveLength(1)
    expect(appendedScript(scripts).src).toBe(TELEGRAM_SCRIPT_URL)
    expect(doc.head.appendChild).toHaveBeenCalledWith(scripts[0])
    finishLoad(appendedScript(scripts))
    await expect(p).resolves.toBe(true)
  })

  it('a failed load resolves false and takes its <script> out of the page', async () => {
    const { doc, scripts } = fakeDoc()

    const p = loadTelegramScript(doc)
    failLoad(appendedScript(scripts))

    await expect(p).resolves.toBe(false)
    expect(appendedScript(scripts).remove).toHaveBeenCalledTimes(1)
  })
})

describe('applyStandaloneViewport', () => {
  it('appends viewport-fit=cover and keeps everything that was there', () => {
    applyStandaloneViewport(document)

    expect(viewportMeta().content).toBe(`${BASE_VIEWPORT}, viewport-fit=cover`)
  })

  it('REPEAT: idempotent -- applied twice, appended once', () => {
    applyStandaloneViewport(document)
    applyStandaloneViewport(document)

    expect(viewportMeta().content.match(/viewport-fit/g)).toHaveLength(1)
  })
})

describe('prepareHost -- the decision applied to the real host', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => configAnswer()),
    )
  })

  it('browser / installed app: NO telegram.org request, viewport gets cover', async () => {
    window.history.replaceState(null, '', '/practices/7')
    const append = vi.spyOn(document.head, 'appendChild')

    await prepareHost(fakeScreen().screen, fakePage())

    // "no script" paired with "the standalone branch really ran".
    expect(append).not.toHaveBeenCalled()
    expect(document.querySelector('script')).toBeNull()
    expect(viewportMeta().content).toContain('viewport-fit=cover')
    expect(launchedByTelegram()).toBe(false)
  })

  it('Telegram launch: loads the script, WAITS for it, viewport stays byte-identical', async () => {
    window.history.replaceState(null, '', '/#tgWebAppData=a&tgWebAppVersion=8.0')
    const appended = captureScripts()
    let done = false

    const p = prepareHost(fakeScreen().screen, fakePage()).then(() => {
      done = true
    })
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
    expect(done).toBe(false)
    expect(appendedScript(appended).src).toBe(TELEGRAM_SCRIPT_URL)

    finishLoad(appendedScript(appended))
    await p
    expect(done).toBe(true)
    expect(viewportMeta().content).toBe(BASE_VIEWPORT)
    expect(launchedByTelegram()).toBe(true)
  })

  it('reload inside Telegram (params gone, mark set): still the Telegram branch', async () => {
    sessionStorage.setItem(TELEGRAM_LAUNCH_KEY, '1')
    window.history.replaceState(null, '', '/practices/7')
    const appended = captureScripts()

    const p = prepareHost(fakeScreen().screen, fakePage())
    finishLoad(appendedScript(appended))
    await p

    expect(appendedScript(appended).src).toBe(TELEGRAM_SCRIPT_URL)
    expect(viewportMeta().content).toBe(BASE_VIEWPORT)
    expect(launchedByTelegram()).toBe(true)
  })

  it('a reply-keyboard launch (params, no data) is a Telegram launch too', async () => {
    window.history.replaceState(null, '', '/#tgWebAppVersion=8.0&tgWebAppPlatform=ios')
    const appended = captureScripts()

    const p = prepareHost(fakeScreen().screen, fakePage())
    finishLoad(appendedScript(appended))
    await p

    expect(launchedByTelegram()).toBe(true)
  })

  it('the config did not come: the start is held behind "network" until a retry gets it', async () => {
    vi.useFakeTimers()
    let online = false
    const fetchMock = vi.fn(async () => {
      if (!online) throw new TypeError('network down')
      return configAnswer('{"apiBaseUrl":"https://api.school.example"}')
    })
    vi.stubGlobal('fetch', fetchMock)
    const ui = fakeScreen()
    let done = false

    const p = prepareHost(ui.screen, fakePage()).then(() => {
      done = true
    })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(fetchMock).toHaveBeenCalledTimes(CONFIG_ATTEMPTS.length)
    expect(ui.asking()).toBe('network')
    expect(done).toBe(false)

    online = true
    ui.retry()
    await vi.advanceTimersByTimeAsync(0)
    await p
    expect(done).toBe(true)
    expect(INSTANCE.apiBaseUrl).toBe('https://api.school.example')
  })

  it('a retry that fails too asks again', async () => {
    vi.useFakeTimers()
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('network down')
      }),
    )
    const ui = fakeScreen()

    void prepareHost(ui.screen, fakePage())
    await vi.advanceTimersByTimeAsync(5_000)
    ui.retry()
    await vi.advanceTimersByTimeAsync(5_000)

    expect(ui.asked.map((q) => q.problem)).toEqual(['network', 'network'])
    expect(ui.asking()).toBe('network')
  })
})

describe('prepareHost -- the Telegram script does not come', () => {
  const BOT = 'https://t.me/school_bot'

  beforeEach(() => {
    vi.useFakeTimers()
    window.history.replaceState(null, '', '/#tgWebAppData=a&tgWebAppVersion=8.0')
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => configAnswer(JSON.stringify({ telegramBotUrl: BOT }))),
    )
  })

  function start(page: StartPage = fakePage()) {
    const appended = captureScripts()
    const ui = fakeScreen()
    let done = false
    void prepareHost(ui.screen, page).then(() => {
      done = true
    })
    return { appended, ui, done: () => done }
  }

  it('failed once: asked again after a pause, nobody is bothered', async () => {
    const { appended, ui, done } = start()
    await vi.advanceTimersByTimeAsync(0)
    failLoad(appendedScript(appended))
    await vi.advanceTimersByTimeAsync(TELEGRAM_SILENT_RETRY_MS - 1)
    expect(appended).toHaveLength(1)

    await vi.advanceTimersByTimeAsync(1)
    expect(appended).toHaveLength(2)
    finishLoad(scriptAt(appended, 1))
    await vi.advanceTimersByTimeAsync(0)

    expect(done()).toBe(true)
    expect(ui.asked).toEqual([])
  })

  it('failed twice: "telegram" with the way to the instance bot; Retry is a new page', async () => {
    const page = fakePage({ reload: true })
    const { appended, ui, done } = start(page)
    await vi.advanceTimersByTimeAsync(0)
    failLoad(appendedScript(appended))
    await vi.advanceTimersByTimeAsync(TELEGRAM_SILENT_RETRY_MS)
    failLoad(scriptAt(appended, 1))
    await vi.advanceTimersByTimeAsync(0)

    expect(ui.asked).toEqual([{ problem: 'telegram', botUrl: BOT }])
    expect(done()).toBe(false)
    expect(appended).toHaveLength(2)

    expect(page.reload).not.toHaveBeenCalled()

    ui.retry()
    await vi.advanceTimersByTimeAsync(0)

    expect(page.reload).toHaveBeenCalledTimes(1)
    expect(appended).toHaveLength(2)
    expect(done()).toBe(false)
  })

  it('an instance that names no bot: "telegram" without a link', async () => {
    vi.stubEnv('VITE_TELEGRAM_BOT_URL', '')
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => configAnswer()),
    )
    try {
      const { appended, ui } = start()
      await vi.advanceTimersByTimeAsync(0)
      failLoad(appendedScript(appended))
      await vi.advanceTimersByTimeAsync(TELEGRAM_SILENT_RETRY_MS)
      failLoad(scriptAt(appended, 1))
      await vi.advanceTimersByTimeAsync(0)

      expect(ui.asked).toEqual([{ problem: 'telegram', botUrl: null }])
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('hangs: the person is told after TELEGRAM_SLOW_MS, and a late load ends the wait by itself', async () => {
    const { appended, ui, done } = start()
    await vi.advanceTimersByTimeAsync(TELEGRAM_SLOW_MS - 1)
    expect(ui.asked).toEqual([])

    await vi.advanceTimersByTimeAsync(1)
    expect(ui.asking()).toBe('telegram')
    expect(done()).toBe(false)

    finishLoad(appendedScript(appended))
    await vi.advanceTimersByTimeAsync(0)
    expect(done()).toBe(true)
    expect(ui.asking()).toBeNull()
  })

  it('hangs: Retry is a new page, never a second <script> beside the first', async () => {
    const page = fakePage({ reload: true })
    const { appended, ui } = start(page)
    await vi.advanceTimersByTimeAsync(TELEGRAM_SLOW_MS)

    ui.retry()
    await vi.advanceTimersByTimeAsync(0)

    expect(page.reload).toHaveBeenCalledTimes(1)
    expect(appended).toHaveLength(1)
    // The page is leaving: nothing is asked again meanwhile.
    expect(ui.asked).toHaveLength(1)
  })

  it('hangs, no network for the new page: the screen stays with its Retry', async () => {
    const page = fakePage({ reload: false })
    const { ui } = start(page)
    await vi.advanceTimersByTimeAsync(TELEGRAM_SLOW_MS)

    ui.retry()
    await vi.advanceTimersByTimeAsync(0)

    expect(page.reload).toHaveBeenCalledTimes(1)
    expect(ui.asked.map((q) => q.problem)).toEqual(['telegram', 'telegram'])
    expect(ui.asking()).toBe('telegram')
  })

  it('hangs and then fails: treated as a failure, a new <script> is asked for', async () => {
    const { appended, done } = start()
    await vi.advanceTimersByTimeAsync(TELEGRAM_SLOW_MS)
    failLoad(appendedScript(appended))
    await vi.advanceTimersByTimeAsync(TELEGRAM_SILENT_RETRY_MS)

    expect(appended).toHaveLength(2)
    finishLoad(scriptAt(appended, 1))
    await vi.advanceTimersByTimeAsync(0)
    expect(done()).toBe(true)
  })
})

describe('Retry that the start has overtaken', () => {
  // The person taps Retry, the server takes its time, and meanwhile what was
  // missing arrives. From that moment the tap may neither put the question
  // back nor reload the page. The real screen and the real page, on purpose:
  // the race is between the two.

  /** A server whose answers to HEAD the test gives by hand. */
  function slowServer(files: () => Promise<Response> = async () => new Response()) {
    const heads: { answer: () => void; fail: () => void }[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn((input: string, init?: RequestInit) => {
        if (init?.method === 'HEAD')
          return new Promise<Response>((resolve, reject) => {
            heads.push({
              answer: () => resolve(new Response()),
              fail: () => reject(new TypeError('network down')),
            })
          })
        return input.includes('/assets/') ? files() : Promise.resolve(configAnswer())
      }),
    )
    function head(): { answer: () => void; fail: () => void } {
      const [only] = heads
      if (!only) throw new Error('the server was not asked')
      return only
    }
    return { asked: () => heads.length, head }
  }

  function tapRetry(): Promise<unknown> {
    const retry = document.querySelector<HTMLButtonElement>('[data-boot="retry"]')
    if (!retry) throw new Error('the page has no Retry')
    retry.click()
    return vi.advanceTimersByTimeAsync(0)
  }

  const screenState = (): string | null | undefined =>
    document.getElementById(BOOT_SCREEN_ID)?.getAttribute('data-state')

  let reload: MockInstance<() => void>

  beforeEach(() => {
    vi.useFakeTimers()
    document.body.innerHTML = `
      <div id="${BOOT_SCREEN_ID}" data-state="waiting">
        <div data-boot="card">
          <button data-boot="retry" type="button"></button>
          <a data-boot="bot" hidden></a>
        </div>
      </div>`
    reload = vi.spyOn(window.location, 'reload').mockImplementation(() => undefined)
  })

  afterEach(() => {
    document.body.replaceChildren()
  })

  /** The app's code is late, the person has tapped Retry, the server is silent. */
  async function tappedOnSlowApp() {
    let arrive = (): void => undefined
    const started = startApp(
      () =>
        new Promise<void>((resolve) => {
          arrive = resolve
        }),
      createBootScreen(),
    )
    await vi.advanceTimersByTimeAsync(APP_SLOW_MS)
    expect(screenState()).toBe('asking')
    await tapRetry()
    return async (): Promise<void> => {
      arrive()
      await started
    }
  }

  it('nothing arrived: the answer is a new page', async () => {
    const server = slowServer()
    await tappedOnSlowApp()

    server.head().answer()
    await vi.advanceTimersByTimeAsync(0)

    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('the code arrived, then no answer: nobody listens for the network any more', async () => {
    const server = slowServer()
    const arrive = await tappedOnSlowApp()
    await arrive()

    server.head().fail()
    await vi.advanceTimersByTimeAsync(0)
    window.dispatchEvent(new Event('online'))
    await vi.advanceTimersByTimeAsync(0)

    expect(server.asked()).toBe(1)
    expect(reload).not.toHaveBeenCalled()
  })

  it('the code arrived, then the answer: the open app is not reloaded', async () => {
    const server = slowServer()
    const arrive = await tappedOnSlowApp()
    await arrive()

    server.head().answer()
    await vi.advanceTimersByTimeAsync(5_000)

    expect(reload).not.toHaveBeenCalled()
  })

  it('the code arrived while the files of the new page were fetched: no reload either', async () => {
    const link = document.createElement('link')
    link.rel = 'modulepreload'
    link.href = `${window.location.origin}/assets/app-test.js`
    document.head.append(link)
    let fetching = 0
    const server = slowServer(() => {
      fetching += 1
      return new Promise<Response>(() => undefined)
    })
    const arrive = await tappedOnSlowApp()

    server.head().answer()
    await vi.advanceTimersByTimeAsync(0)
    expect(fetching).toBe(1)
    await arrive()
    await vi.advanceTimersByTimeAsync(10_000)

    expect(reload).not.toHaveBeenCalled()
  })

  it.each([
    ['no answer', 'fail'],
    ['an answer', 'answer'],
  ] as const)(
    'the Telegram script arrived, then %s: the card stays down, no reload',
    async (_name, outcome) => {
      window.history.replaceState(null, '', '/#tgWebAppData=a&tgWebAppVersion=8.0')
      const appended = captureScripts()
      const server = slowServer()
      const ready = prepareHost(createBootScreen())
      await vi.advanceTimersByTimeAsync(TELEGRAM_SLOW_MS)
      expect(screenState()).toBe('asking')
      await tapRetry()

      finishLoad(appendedScript(appended))
      await ready
      server.head()[outcome]()
      await vi.advanceTimersByTimeAsync(5_000)

      expect(screenState()).toBe('waiting')
      expect(reload).not.toHaveBeenCalled()
    },
  )
})

describe('loadInstanceConfig -- the runtime /config.json (FE-129)', () => {
  const ONE: readonly ConfigAttempt[] = [[0, 3_000]]

  it('requests exactly /config.json, without caching', async () => {
    const fetchMock = vi.fn(async () => configAnswer())
    vi.stubGlobal('fetch', fetchMock)

    await loadInstanceConfig()

    expect(fetchMock).toHaveBeenCalledWith(
      INSTANCE_CONFIG_URL,
      expect.objectContaining({ cache: 'no-store' }),
    )
  })

  it('a rendered config reaches the instance seams', async () => {
    const fetchImpl = vi.fn(async () => configAnswer('{"apiBaseUrl":"https://api.school.example"}'))

    await expect(loadInstanceConfig(fetchImpl)).resolves.toBe(true)

    expect(INSTANCE.apiBaseUrl).toBe('https://api.school.example')
  })

  describe('an answer that is not the config', () => {
    const answers = [
      [
        'HTML in its place',
        () => new Response('<!doctype html>', { headers: { 'content-type': 'text/html' } }),
      ],
      ['no content type at all', () => new Response(new Blob(['?']))],
      ['a 403', () => new Response('nope', { status: 403 })],
      ['a broken render', () => configAnswer('{oops')],
    ] as const

    afterEach(() => {
      vi.unstubAllEnvs()
    })

    it.each(answers)(
      'in production %s is a failed attempt: the next one gets the config',
      async (_name, answer) => {
        vi.stubEnv('DEV', false)
        vi.useFakeTimers()
        const fetchImpl = vi
          .fn<typeof fetch>()
          .mockImplementationOnce(async () => answer())
          .mockImplementation(async () =>
            configAnswer('{"apiBaseUrl":"https://api.school.example"}'),
          )

        const loaded = loadInstanceConfig(fetchImpl)
        await vi.advanceTimersByTimeAsync(5_000)

        await expect(loaded).resolves.toBe(true)
        expect(fetchImpl).toHaveBeenCalledTimes(2)
        expect(INSTANCE.apiBaseUrl).toBe('https://api.school.example')
      },
    )

    it.each(answers)(
      'on the dev server %s is "no config": build-time defaults, asked once',
      async (_name, answer) => {
        vi.stubEnv('DEV', true)
        const fetchImpl = vi.fn(async () => answer())

        await expect(loadInstanceConfig(fetchImpl)).resolves.toBe(true)

        expect(fetchImpl).toHaveBeenCalledTimes(1)
        expect(INSTANCE.apiBaseUrl).toBe('')
      },
    )

    it.each([
      ['in production', false],
      ['on the dev server', true],
    ])('a 404 %s is "no config": build-time defaults, asked once', async (_name, dev) => {
      vi.stubEnv('DEV', dev)
      const fetchImpl = vi.fn(async () => new Response('nope', { status: 404 }))

      await expect(loadInstanceConfig(fetchImpl)).resolves.toBe(true)

      expect(fetchImpl).toHaveBeenCalledTimes(1)
      expect(INSTANCE.apiBaseUrl).toBe('')
    })
  })

  it.each([
    ['a network error', () => Promise.reject(new TypeError('network down'))],
    ['a 500', () => Promise.resolve(new Response('', { status: 500 }))],
    ['a 502 of a cut-over', () => Promise.resolve(new Response('', { status: 502 }))],
    ['a 408', () => Promise.resolve(new Response('', { status: 408 }))],
    ['a 429', () => Promise.resolve(new Response('', { status: 429 }))],
    [
      'a connection dropped mid-body',
      () =>
        Promise.resolve(
          Object.assign(configAnswer(), {
            text: () => Promise.reject(new TypeError('network error')),
          }),
        ),
    ],
  ])('%s is no answer: the next attempt gets the config', async (_name, failure) => {
    vi.useFakeTimers()
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(failure)
      .mockImplementation(async () => configAnswer('{"apiBaseUrl":"https://api.school.example"}'))

    const loaded = loadInstanceConfig(fetchImpl)
    await vi.advanceTimersByTimeAsync(5_000)

    await expect(loaded).resolves.toBe(true)
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(INSTANCE.apiBaseUrl).toBe('https://api.school.example')
  })

  it('no answer to any attempt: false, after exactly the attempts there are', async () => {
    vi.useFakeTimers()
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockImplementation(() => Promise.reject(new TypeError('network down')))

    const loaded = loadInstanceConfig(fetchImpl)
    await vi.advanceTimersByTimeAsync(60_000)

    await expect(loaded).resolves.toBe(false)
    expect(fetchImpl).toHaveBeenCalledTimes(CONFIG_ATTEMPTS.length)
  })

  it('pauses between the attempts', async () => {
    vi.useFakeTimers()
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockImplementation(() => Promise.reject(new TypeError('network down')))

    void loadInstanceConfig(fetchImpl, [
      [0, 3_000],
      [500, 3_000],
    ])
    await vi.advanceTimersByTimeAsync(499)
    expect(fetchImpl).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(1)
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('a request that hangs is given up at its timeout', async () => {
    vi.useFakeTimers()
    const fetchImpl = vi.fn(
      (_url: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError')),
          )
        }),
    )
    let outcome: boolean | null = null

    void loadInstanceConfig(fetchImpl, ONE).then((loaded) => {
      outcome = loaded
    })
    await vi.advanceTimersByTimeAsync(2_999)
    expect(outcome).toBeNull()

    await vi.advanceTimersByTimeAsync(1)
    expect(outcome).toBe(false)
  })
})

describe('startApp -- the code of the app itself', () => {
  /** An error the way Vite reports a chunk it could not load. */
  function lostChunk(): Error {
    const error = new TypeError('Failed to fetch dynamically imported module')
    const target = new EventTarget()
    installChunkReload(target, () => memoryStorage({}, { failSet: true }), vi.fn())
    target.dispatchEvent(Object.assign(new Event('vite:preloadError'), { payload: error }))
    return error
  }

  beforeEach(() => {
    vi.useFakeTimers()
  })

  it('loaded: the screen goes, nobody is asked, and no timer is left behind', async () => {
    const ui = fakeScreen()

    await startApp(async () => undefined, ui.screen, fakePage())

    expect(ui.removed()).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
    expect(ui.asked).toEqual([])
  })

  it('hangs: "slow" after APP_SLOW_MS, and a late arrival still takes the screen down', async () => {
    const ui = fakeScreen()
    let arrive = (): void => undefined
    const started = startApp(
      () =>
        new Promise<void>((resolve) => {
          arrive = resolve
        }),
      ui.screen,
      fakePage(),
    )

    await vi.advanceTimersByTimeAsync(APP_SLOW_MS - 1)
    expect(ui.asked).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(ui.asking()).toBe('slow')
    expect(ui.removed()).toBe(false)

    arrive()
    await started
    expect(ui.removed()).toBe(true)
  })

  it('hangs: Retry reloads, and without network asks again instead', async () => {
    const ui = fakeScreen()
    const page = fakePage()
    page.reload.mockResolvedValueOnce(false)
    void startApp(() => new Promise<void>(() => undefined), ui.screen, page)
    await vi.advanceTimersByTimeAsync(APP_SLOW_MS)

    ui.retry()
    await vi.advanceTimersByTimeAsync(0)
    expect(ui.asking()).toBe('slow')

    ui.retry()
    await vi.advanceTimersByTimeAsync(0)
    expect(page.reload).toHaveBeenCalledTimes(2)
    expect(ui.asked).toHaveLength(2)
  })

  it('a lost chunk, the server answers: the one silent reload, no question', async () => {
    const ui = fakeScreen()
    const page = fakePage({ reloadOnce: true })
    const error = lostChunk()

    await startApp(() => Promise.reject(error), ui.screen, page)

    expect(page.reloadOnce).toHaveBeenCalledTimes(1)
    expect(ui.asked).toEqual([])
    // Past the listener's own decision, the only other timer: none is left.
    await vi.advanceTimersByTimeAsync(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a lost chunk and no silent reload to have: "network" with Retry, the error rethrown', async () => {
    const ui = fakeScreen()
    const page = fakePage({ reloadOnce: false })
    const error = lostChunk()

    await expect(startApp(() => Promise.reject(error), ui.screen, page)).rejects.toBe(error)

    expect(ui.asking()).toBe('network')
    ui.retry()
    await vi.advanceTimersByTimeAsync(0)
    expect(page.reload).toHaveBeenCalledTimes(1)
  })

  it('an app that throws as it starts is not a chunk: no silent reload, "network" with Retry', async () => {
    const ui = fakeScreen()
    const page = fakePage()
    const error = new Error('boom')

    await expect(startApp(() => Promise.reject(error), ui.screen, page)).rejects.toBe(error)

    expect(page.reloadOnce).not.toHaveBeenCalled()
    expect(ui.asking()).toBe('network')
  })
})
