// =============================================================================
// VELO Frontend -- Recovery from a failed chunk load (BE-149, FE-362)
// =============================================================================
//
// After a deploy the server no longer has the previous build's hashed chunks,
// and a network can drop a request of the current build too. Since FE-157 the
// service worker precaches only the app shell (owner decision R1), so this
// covers pages it controls as well, and navigations go to the network first
// (vite.config.ts): a new page always gets the CURRENT index.html.
//
// Vite dispatches `vite:preloadError` on window when a dynamic import (or a
// dependency it preloads) fails, including the app module main.ts imports.
//
// A RELOAD IS NOT ENOUGH IN WEBKIT (FE-362; Telegram on iOS and macOS). Vite
// asks for every JS file of a screen with `<link rel="modulepreload">`. When
// such a request fails -- 404, an HTML page in the file's place, a dropped
// connection -- WebKit keeps the failure for as long as the web view lives and
// answers every later page from that memory, without a request. The reload
// failed the same way; only closing the app helped. A `fetch` of the file with
// `cache: 'no-cache'` replaces what is remembered, so every reload of a
// recovery asks for the build's files first (refreshBuildFiles).
//
// Who recovers depends on who asked for the chunk. A caller that recovers by
// itself TAKES the error; this module decides a task later, after that:
//
//   the router   -> loads the screen that was asked for as a new page
//                   (router/chunkRecovery.ts);
//   a warm-up    -> nothing: nobody asked for the screen yet, and its
//                   navigation recovers when somebody does. One exception: a
//                   failed style sheet is left to "anybody else"
//                   (dropWarmupChunkError);
//   anybody else -> nobody takes it, and the page is reloaded here (the app
//                   module, a lazy component, a catalog on a language switch),
//                   at most once per RELOAD_WINDOW_MS.
//
// The router asks for every lazy screen of a route at once (a zone's shell and
// the screen inside it) and reports one failure. So while a navigation runs, a
// failure nobody took waits for its outcome (chunkNavigation): after one that
// failed on a chunk the others are its own, and reloading the page being left
// would undo the recovery.
//
// The window is the loop guard of every reload nobody asked for: a failure that
// survives it (a broken build, an offline device) is left alone, and one after
// the window (the next deploy in the same long-lived session) reloads again.
// Until FE-362 a warm-up's failure reloaded the page too, spending that one
// reload before anybody asked for the screen.
// =============================================================================

// No `./host` import: @/locales imports this module, and it is imported where
// there is no window (the node tests). The window is read inside functions.

/** sessionStorage key: when (epoch ms) this session last reloaded silently. */
export const CHUNK_RELOAD_KEY = 'velo:chunk-reload'

/** A failure within this long after a silent reload is not reloaded again. */
export const RELOAD_WINDOW_MS = 60_000

/** How long a recovery waits for the build's files before it goes on without them. */
export const REFRESH_CAP_MS = 4_000

/** Vite's own message for a style sheet it could not preload. */
const CSS_FAILURE = 'Unable to preload CSS'

/** The errors Vite reported as failed chunk loads. */
const failedChunks = new WeakSet<Error>()
/** Of those, the ones a caller recovers from itself. */
const taken = new WeakSet<Error>()

/** Where the router's navigation stands; `failed` is: on a chunk. */
export type ChunkNavigation = 'running' | 'done' | 'failed'

let navigation: ChunkNavigation = 'done'
/** Reload decisions put off until the running navigation ends. */
const waiting: (() => void)[] = []

/** The router reports where its navigation stands (see the header). */
export function chunkNavigation(state: ChunkNavigation): void {
  navigation = state
  if (state === 'running') return
  const held = waiting.splice(0)
  if (state === 'done') held.forEach((decide) => setTimeout(decide))
}

/**
 * Claim a silent reload.
 *
 * @returns True when no silent reload happened within RELOAD_WINDOW_MS;
 *  false inside the window or when storage cannot hold the mark -- without
 *  the mark a reload could not stop itself, so no mark means no reload.
 */
function claimReload(storage: () => Storage, now: number): boolean {
  try {
    const s = storage()
    // FE-157: the window replaced the once-per-session mark (the fix agreed
    // at the BE-149 gate). The mark used to be safe because a waiting service
    // worker served old chunks to controlled pages; the shell-only precache
    // ended that, so a second deploy in one long-lived session (Telegram
    // keeps its webview) must recover too. Rejected earlier and still out:
    // clearing the mark on mount (a broken INITIAL route chunk loops tight)
    // and keying it by URL (Safari's import error does not name the URL).
    // A legacy '1' mark reads as epoch 1 ms -- long expired, as intended.
    const last = Number(s.getItem(CHUNK_RELOAD_KEY) ?? Number.NaN)
    if (Number.isFinite(last) && now - last < RELOAD_WINDOW_MS) return false
    s.setItem(CHUNK_RELOAD_KEY, String(now))
    return true
  } catch {
    return false
  }
}

/**
 * Reload, at most once per RELOAD_WINDOW_MS.
 *
 * @returns False when the window is spent: nothing was reloaded.
 */
export function reloadOnce(
  storage: () => Storage,
  reload: () => void,
  now: () => number = Date.now,
): boolean {
  if (!claimReload(storage, now())) return false
  reload()
  return true
}

/**
 * Take over a failed chunk load: the caller recovers from it, so the page is
 * not reloaded for it. Call it from the rejection itself -- the reload is
 * decided one task later.
 *
 * @returns True when `error` is a failed chunk load Vite reported; false for
 *  any other error, which stays the caller's business as it was.
 */
export function takeChunkError(error: unknown): boolean {
  if (!(error instanceof Error) || !failedChunks.has(error)) return false
  taken.add(error)
  return true
}

/**
 * The same for a warm-up, which has nothing to recover: nobody waits for what
 * it loads. A failed style sheet is NOT taken: Vite never asks for it again in
 * this page, so a screen opened later would be drawn without it.
 */
export function dropWarmupChunkError(error: unknown): void {
  if (error instanceof Error && error.message.startsWith(CSS_FAILURE)) return
  takeChunkError(error)
}

/**
 * Listen for `vite:preloadError` on `target` and reload for a failure nobody
 * took and no failed navigation covers. The event is never marked handled, so
 * the import rejects and its caller learns of the failure.
 */
export function installChunkReload(
  target: EventTarget,
  storage: () => Storage,
  reload: () => void,
  now: () => number = Date.now,
): void {
  target.addEventListener('vite:preloadError', (event) => {
    const error: unknown = (event as Event & { payload?: unknown }).payload
    if (error instanceof Error) failedChunks.add(error)
    const decide = (): void => {
      if (error instanceof Error && taken.has(error)) return
      reloadOnce(storage, reload, now)
    }
    // The importer's own handlers run in microtasks after this listener.
    setTimeout(() => {
      if (navigation === 'running') waiting.push(decide)
      else if (navigation === 'done') decide()
    })
  })
}

/** The build's files this document asked for: preloaded modules and style sheets. */
export function buildFiles(doc: Document, origin: string): string[] {
  const links = doc.querySelectorAll<HTMLLinkElement>(
    'link[rel="modulepreload"], link[rel="stylesheet"]',
  )
  const assets = `${origin}/assets/`
  return [...new Set([...links].map((link) => link.href).filter((href) => href.startsWith(assets)))]
}

/**
 * Ask the server again for `files`, so that a failure the browser remembers is
 * replaced (see the header). A good file costs a 304. It only prepares a
 * reload: every failure is dropped, and it gives up after `capMs`.
 */
export async function refreshBuildFiles(
  files: readonly string[],
  // eslint-disable-next-line velo-api/no-headers-outside-api -- the build's own files: no header, not the API
  fetchImpl: typeof fetch = fetch.bind(globalThis),
  capMs: number = REFRESH_CAP_MS,
): Promise<void> {
  const asked = Promise.allSettled(
    // The body is read to the end: only a complete answer replaces the old one.
    files.map(async (file) => (await fetchImpl(file, { cache: 'no-cache' })).arrayBuffer()),
  )
  await Promise.race([asked, new Promise((resolve) => setTimeout(resolve, capMs))])
}

function refreshHostFiles(): Promise<void> {
  return refreshBuildFiles(buildFiles(window.document, window.location.origin))
}

/** Reload this page so that it really asks for its files again. */
export async function reloadFresh(stillWanted: () => boolean = () => true): Promise<void> {
  await refreshHostFiles()
  if (stillWanted()) window.location.reload()
}

/** What a recovery may do to the page (router/chunkRecovery.ts). */
export interface ChunkPage {
  /** Reload this page, once per window; false when the window is spent. */
  reloadOnce(): boolean
  /** Whether the server answers for `href`. */
  answers(href: string): Promise<boolean>
  /** Ask for the build's files again, ahead of open(). */
  refresh(): Promise<void>
  /** Load `href` as a new page. */
  open(href: string): void
}

/**
 * Whether the server answers for `href`: offline and a deploy's cut-over do
 * not, and leaving then would swap the running app for the browser's own error
 * page.
 */
export async function serverAnswers(
  href: string,
  // eslint-disable-next-line velo-api/no-headers-outside-api -- a page of the frontend's own origin: no header, not the API
  fetchImpl: typeof fetch = fetch.bind(globalThis),
): Promise<boolean> {
  try {
    return (await fetchImpl(href, { method: 'HEAD', cache: 'no-store' })).ok
  } catch {
    return false
  }
}

/** How long a person's Retry waits to learn whether the server answers. */
export const RETRY_ANSWER_TIMEOUT_MS = 5_000

/**
 * `serverAnswers` for a Retry the person waits on: a request that hangs counts
 * as no answer after `timeoutMs`. A reload towards a server that does
 * not answer trades the screen with Retry for the engine's own error page
 * (FE-474).
 */
export function serverAnswersWithin(
  href: string,
  timeoutMs: number = RETRY_ANSWER_TIMEOUT_MS,
): Promise<boolean> {
  return Promise.race([
    serverAnswers(href),
    new Promise<boolean>((resolve) => setTimeout(resolve, timeoutMs, false)),
  ])
}

/** The real window's side of a recovery. */
export const hostChunkPage: ChunkPage = {
  reloadOnce: () =>
    reloadOnce(
      () => window.sessionStorage,
      () => void reloadFresh(),
    ),
  answers: (href) => serverAnswers(href),
  refresh: refreshHostFiles,
  open: (href) => window.location.assign(href),
}

/** Wire the handler to the real window (called from main.ts). */
export function installHostChunkReload(): void {
  installChunkReload(
    window,
    () => window.sessionStorage,
    () => void reloadFresh(),
  )
}
