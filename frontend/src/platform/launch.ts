// =============================================================================
// VELO Frontend -- Host preparation before the app starts (BE-149, FE-474)
// =============================================================================
//
// Runs from main.ts BEFORE the application module graph is imported. Two jobs,
// both decided by ONE question -- did Telegram launch this page?
//
//   Telegram   -> load telegram-web-app.js and WAIT for it, so that
//                 platform/index.ts (which picks the platform from
//                 window.Telegram.WebApp.initData at module evaluation) sees
//                 the SDK exactly as it did when the script was a blocking tag
//                 in index.html. The viewport tag is left untouched.
//   otherwise  -> no request to telegram.org at all; append viewport-fit=cover
//                 so the installed app draws edge to edge and
//                 env(safe-area-inset-*) carries the real insets.
//
// WHY THE APP IS IMPORTED AFTER THIS, NOT BESIDE IT: platform/index.ts decides
// at import time. A static import chain from main.ts would evaluate it before
// any line of main.ts runs, i.e. before the script could have loaded. Hence
// main.ts -> prepareHost() -> startApp(import('./app')).
//
// NOTHING IS STARTED ON A GUESS (FE-474). An app imported without its
// /config.json is another instance (every option on, another language, no
// currency), and an app imported in Telegram without the script is a browser
// (the web sign-in, inside the Mini App). So a request that failed or does not
// come holds the start on the screen of platform/boot-screen.ts, with a retry,
// until it succeeds. The app is not imported meanwhile, so the router has not
// touched the address: the launch parameters in it are still there for the
// script when it does load.
//
// WHY viewport-fit ONLY OUTSIDE TELEGRAM: the bottom clearance of the tab bars
// already reads env(safe-area-inset-bottom) everywhere, Telegram included.
// Without viewport-fit=cover iOS reports those insets as 0 inside Telegram;
// with it, the bars would move. Telegram keeps its viewport byte-for-byte.
//
// DETECTION. Telegram passes its launch parameters (tgWebAppData,
// tgWebAppVersion, tgWebAppPlatform, ...) in the URL -- the hash, and the
// query on some clients. The URL loses them as soon as the router navigates,
// so a reload inside Telegram (its "Reload" menu item, or platform/
// chunk-reload.ts) would look like a plain browser. The first detection is
// therefore remembered in sessionStorage, which a reload keeps and which is
// private to the Telegram webview's tab. @tma.js/bridge resolves its launch
// params the same way (URL query+hash, then session storage).
// =============================================================================

import type { BootProblem, BootScreen, StillWanted } from './boot-screen'
import { hostChunkPage, reloadFresh, serverAnswersWithin, takeChunkError } from './chunk-reload'
import { host } from './host'
import { INSTANCE, applyInstanceConfig, type InstanceConfig } from './instance'

/** Canonical URL of the Telegram WebApp script, loaded only inside Telegram. */
export const TELEGRAM_SCRIPT_URL = 'https://telegram.org/js/telegram-web-app.js'

/** sessionStorage key remembering that Telegram launched this tab. */
export const TELEGRAM_LAUNCH_KEY = 'velo:telegram-launch'

/** Prefix shared by every Telegram Mini App launch parameter. */
const LAUNCH_PARAM_PREFIX = 'tgWebApp'

/** How long the Telegram script may download before the person is told. */
export const TELEGRAM_SLOW_MS = 10_000

/** The pause before the one retry of a failed script that nobody is asked about. */
export const TELEGRAM_SILENT_RETRY_MS = 1_000

/** How long the app's own code may download before the person is told. */
export const APP_SLOW_MS = 15_000

/** One try at /config.json: the pause before it and how long it may take, in ms. */
export type ConfigAttempt = readonly [pauseMs: number, timeoutMs: number]

/**
 * The tries at /config.json before the person is asked. The file is tiny and
 * sits on the app's own origin, so the first limit is short; the last one
 * leaves room for a slow mobile network.
 */
export const CONFIG_ATTEMPTS: readonly ConfigAttempt[] = [
  [0, 3_000],
  [500, 5_000],
  [1_000, 8_000],
]

/** True when the URL's query or hash carries any Telegram launch parameter. */
export function hasLaunchParams(href: string): boolean {
  // Query and hash are read as ONE parameter list ("?a=1#b=2" -> "a=1&b=2"),
  // because clients differ in which of the two they use.
  const tail = href.replace(/^[^?#]*[?#]/, '').replace(/[?#]/g, '&')
  if (tail === href) return false
  for (const key of new URLSearchParams(tail).keys()) {
    if (key.startsWith(LAUNCH_PARAM_PREFIX)) return true
  }
  return false
}

/**
 * Did Telegram launch this tab? URL parameters first; when the URL has lost
 * them (navigation, then reload), the mark left by the first detection.
 * Storage that throws (blocked, private mode) reads as "no mark".
 */
export function isTelegramLaunch(href: string, storage: () => Storage): boolean {
  if (hasLaunchParams(href)) {
    try {
      storage().setItem(TELEGRAM_LAUNCH_KEY, '1')
    } catch {
      // Unwritable storage: this load is still detected from the URL; only a
      // later reload in this tab would not be.
    }
    return true
  }
  try {
    return storage().getItem(TELEGRAM_LAUNCH_KEY) === '1'
  } catch {
    return false
  }
}

let telegramLaunch = false

/**
 * Whether Telegram launched this page, as prepareHost() found it. With
 * `platform.name` still `standalone` it means a launch without initData (a
 * reply-keyboard button, an empty script answer): App.vue sends such a person
 * back to the bot and offers no browser sign-in.
 */
export function launchedByTelegram(): boolean {
  return telegramLaunch
}

function after(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * Ask for telegram-web-app.js with a new <script>.
 *
 * @returns resolves true when the script has loaded and false when it failed.
 *   A download that hangs resolves neither way for as long as it hangs.
 */
export function loadTelegramScript(doc: Document): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const script = doc.createElement('script')
    script.src = TELEGRAM_SCRIPT_URL
    script.onload = () => resolve(true)
    script.onerror = () => {
      script.remove()
      resolve(false)
    }
    doc.head.appendChild(script)
  })
}

/** Append viewport-fit=cover to the viewport tag (idempotent). */
export function applyStandaloneViewport(doc: Document): void {
  const meta = doc.querySelector<HTMLMetaElement>('meta[name="viewport"]')
  if (!meta || meta.content.includes('viewport-fit')) return
  meta.content = `${meta.content}, viewport-fit=cover`
}

/** The runtime instance config the container's nginx renders (FE-129). */
export const INSTANCE_CONFIG_URL = '/config.json'

/**
 * Whether an answer that is not the config may stand for "this instance has
 * none". In production only a 404 does. The dev server has no such file and
 * answers for it with index.html, so there anything but "not now" does.
 */
function meansNoConfig(status: number): boolean {
  return status === 404 || (import.meta.env.DEV && status < 500 && status !== 408 && status !== 429)
}

/** One try. False = neither the config nor word that there is none: worth asking again. */
async function askForInstanceConfig(fetchImpl: typeof fetch, timeoutMs: number): Promise<boolean> {
  // Not AbortSignal.timeout: older iOS webviews do not have it.
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  let body: string
  try {
    const response = await fetchImpl(INSTANCE_CONFIG_URL, {
      cache: 'no-store',
      signal: controller.signal,
    })
    const json = (response.headers.get('content-type') ?? '').includes('application/json')
    if (!response.ok || !json) return meansNoConfig(response.status)
    // Read inside the try: a connection dropped mid-body is a failed try too.
    body = await response.text()
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
  try {
    applyInstanceConfig(JSON.parse(body) as InstanceConfig)
  } catch {
    // A broken render: in production another attempt, on the dev server the defaults.
    return import.meta.env.DEV
  }
  return true
}

/**
 * Apply the runtime /config.json (FE-129): under the deploy machine the
 * container's nginx renders it from its environment at start, and the app
 * module graph is imported only AFTER this, so the snapshot seams (locales,
 * brand, default locale) see it.
 *
 * In production the defaults (build-time VITE_* and golden values) stand in for
 * a 404 alone. Anything else that is not the config is tried again and then
 * reported to the caller: a network error, a timeout, any other status, HTML
 * in the file's place (nginx's SPA fallback, a captive portal), a broken
 * render. On the dev server, which has no such file, HTML, a 4xx and a broken
 * file mean the defaults too.
 *
 * @returns false when no attempt brought the config or a 404
 */
export async function loadInstanceConfig(
  // eslint-disable-next-line velo-api/no-headers-outside-api -- a static file of the frontend's own origin: no header, not the API
  fetchImpl: typeof fetch = fetch.bind(globalThis),
  attempts: readonly ConfigAttempt[] = CONFIG_ATTEMPTS,
): Promise<boolean> {
  for (const [pauseMs, timeoutMs] of attempts) {
    if (pauseMs > 0) await after(pauseMs)
    if (await askForInstanceConfig(fetchImpl, timeoutMs)) return true
  }
  return false
}

/** What the start may do to the page. Both resolve false when nothing was reloaded. */
export interface StartPage {
  /** Load this page anew, if the server answers for it and `stillWanted` holds until then. */
  reload(stillWanted: StillWanted): Promise<boolean>
  /** The same as the one silent reload of a lost chunk (platform/chunk-reload.ts). */
  reloadOnce(): Promise<boolean>
}

const hostStartPage: StartPage = {
  async reload(stillWanted) {
    if (!(await serverAnswersWithin(host.location.href))) return false
    void reloadFresh(stillWanted)
    return true
  },
  async reloadOnce() {
    return (await serverAnswersWithin(host.location.href)) && hostChunkPage.reloadOnce()
  },
}

/**
 * Keep `problem` on screen until a retry has a new page on its way, or until
 * the retry is overtaken: what was missing arrived while it waited.
 */
async function askUntilReloading(
  problem: BootProblem,
  screen: BootScreen,
  page: StartPage,
  botUrl: string | null = null,
): Promise<void> {
  let stillWanted: StillWanted
  do stillWanted = await screen.ask(problem, botUrl)
  while (!(await page.reload(stillWanted)) && stillWanted())
}

/**
 * Wait until telegram-web-app.js has loaded. A script that failed is asked for
 * once more, unprompted. One that failed twice, or has not come for
 * TELEGRAM_SLOW_MS, puts up the screen with Retry and the way back to the bot.
 * Retry is a new page (the address still carries the launch parameters, and no
 * second <script> goes beside one that may yet run); a script that arrives
 * while the screen is up ends the wait by itself.
 */
async function requireTelegramScript(
  doc: Document,
  first: Promise<boolean>,
  screen: BootScreen,
  page: StartPage,
): Promise<void> {
  const ask = (): void =>
    void askUntilReloading(
      'telegram',
      screen,
      page,
      INSTANCE.hasTelegramBot ? INSTANCE.telegramBotUrl : null,
    )
  const slow = setTimeout(ask, TELEGRAM_SLOW_MS)
  let loaded = await first
  if (!loaded) {
    await after(TELEGRAM_SILENT_RETRY_MS)
    loaded = await loadTelegramScript(doc)
  }
  clearTimeout(slow)
  if (loaded) return screen.wait()
  ask()
  // Never resolves: without the script only a new page goes on from here.
  await new Promise(() => undefined)
}

/** Prepare the host for the platform main.ts is about to start. */
export async function prepareHost(
  screen: BootScreen,
  page: StartPage = hostStartPage,
): Promise<void> {
  const doc = host.document
  telegramLaunch = isTelegramLaunch(host.location.href, () => host.sessionStorage)
  // Asked for first: the script downloads beside the config.
  const script = telegramLaunch ? loadTelegramScript(doc) : null
  if (!telegramLaunch) applyStandaloneViewport(doc)
  while (!(await loadInstanceConfig())) await screen.ask('network')
  if (script) await requireTelegramScript(doc, script, screen, page)
}

/**
 * Import and mount the app, then take the start's screen down. Code that does
 * not come gets Retry; code that failed to load gets the one silent reload
 * first, as any lost chunk does.
 *
 * @param load - imports the app module, which mounts the app as it evaluates
 * @throws what `load` rejected with, once the screen with Retry is up
 */
export async function startApp(
  load: () => Promise<unknown>,
  screen: BootScreen,
  page: StartPage = hostStartPage,
): Promise<void> {
  const slow = setTimeout(() => void askUntilReloading('slow', screen, page), APP_SLOW_MS)
  try {
    await load()
  } catch (error) {
    clearTimeout(slow)
    if (takeChunkError(error) && (await page.reloadOnce())) return
    void askUntilReloading('network', screen, page)
    throw error
  }
  clearTimeout(slow)
  screen.done()
}
