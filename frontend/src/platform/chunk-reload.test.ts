// =============================================================================
// VELO Frontend -- platform/chunk-reload.ts tests (BE-149, FE-362)
// =============================================================================
//
// Contract: a `vite:preloadError` nobody took reloads one task later, at most
// once per RELOAD_WINDOW_MS, and only when the mark can be held; inside the
// window nothing happens, so a failure that survives a reload cannot become a
// reload loop. A failure a caller took (the router, a warm-up) reloads nothing
// and spends nothing. The event is never marked handled: the import rejects.
// Twin axes: REPEAT (second event, two events in one tick -- both without a
// payload, which covers that case too), SHORTAGE (storage that throws),
// WINDOW, TAKEN (who asked for the chunk).
// =============================================================================

import { Window } from 'happy-dom'
import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest'
import {
  buildFiles,
  CHUNK_RELOAD_KEY,
  chunkNavigation,
  dropWarmupChunkError,
  installChunkReload,
  refreshBuildFiles,
  REFRESH_CAP_MS,
  RELOAD_WINDOW_MS,
  serverAnswers,
  serverAnswersWithin,
  takeChunkError,
} from '@/platform/chunk-reload'

function preloadError(payload?: unknown): Event {
  const e = new Event('vite:preloadError', { cancelable: true })
  if (payload !== undefined) (e as Event & { payload: unknown }).payload = payload
  return e
}

/** Dispatch a failure and let the deferred decision run. */
function fail(on: EventTarget, e: Event = preloadError()): Event {
  on.dispatchEvent(e)
  vi.runAllTimers()
  return e
}

let target: EventTarget
let reload: Mock<() => void>

beforeEach(() => {
  vi.useFakeTimers()
  sessionStorage.clear()
  chunkNavigation('done')
  target = new EventTarget()
  reload = vi.fn<() => void>()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('installChunkReload', () => {
  it('first failure nobody took: one reload, a task later; the import still rejects', () => {
    installChunkReload(target, () => sessionStorage, reload)
    const e = preloadError(new TypeError('Failed to fetch dynamically imported module'))

    target.dispatchEvent(e)
    // Not yet: the importer's own handlers run first and may take the error.
    expect(reload).not.toHaveBeenCalled()
    vi.runAllTimers()

    expect(reload).toHaveBeenCalledTimes(1)
    expect(e.defaultPrevented).toBe(false)
    expect(Number(sessionStorage.getItem(CHUNK_RELOAD_KEY))).toBeGreaterThan(0)
  })

  it('REPEAT: the failure survives the reload -> no second reload', () => {
    // The state right after the reload: same session, mark set a moment ago.
    sessionStorage.setItem(CHUNK_RELOAD_KEY, String(Date.now() - 2_000))
    installChunkReload(target, () => sessionStorage, reload)

    fail(target, preloadError(new TypeError('x')))

    expect(reload).not.toHaveBeenCalled()
  })

  it('REPEAT: two failures in one tick (two lazy chunks) -> ONE reload', () => {
    installChunkReload(target, () => sessionStorage, reload)

    target.dispatchEvent(preloadError())
    target.dispatchEvent(preloadError())
    vi.runAllTimers()

    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('SHORTAGE: storage that cannot hold the mark -> no reload (a loop could not stop)', () => {
    const blocked = {
      getItem: () => null,
      setItem: () => {
        throw new Error('QuotaExceededError')
      },
    } as unknown as Storage
    installChunkReload(target, () => blocked, reload)

    fail(target)

    expect(reload).not.toHaveBeenCalled()
  })

  it('SHORTAGE: storage getter throws -> no reload', () => {
    installChunkReload(
      target,
      () => {
        throw new Error('SecurityError')
      },
      reload,
    )

    fail(target)

    expect(reload).not.toHaveBeenCalled()
  })

  it('other errors are not its business', () => {
    installChunkReload(target, () => sessionStorage, reload)

    fail(target, new Event('error', { cancelable: true }))

    expect(reload).not.toHaveBeenCalled()
    expect(sessionStorage.getItem(CHUNK_RELOAD_KEY)).toBeNull()
  })

  it('WINDOW: the next deploy in the same session reloads again once the window passed', () => {
    let clock = 1_000_000
    installChunkReload(
      target,
      () => sessionStorage,
      reload,
      () => clock,
    )

    fail(target)
    clock += RELOAD_WINDOW_MS - 1
    fail(target)
    expect(reload).toHaveBeenCalledTimes(1)
    clock += 2
    fail(target)

    expect(reload).toHaveBeenCalledTimes(2)
  })

  it('WINDOW: a legacy once-per-session mark ("1") does not block a reload', () => {
    sessionStorage.setItem(CHUNK_RELOAD_KEY, '1')
    installChunkReload(target, () => sessionStorage, reload)

    fail(target)

    expect(reload).toHaveBeenCalledTimes(1)
  })
})

describe('who asked for the chunk (FE-362)', () => {
  beforeEach(() => {
    installChunkReload(target, () => sessionStorage, reload)
  })

  it('TAKEN: a failure its caller takes reloads nothing and spends no reload', () => {
    const error = new TypeError('Importing a module script failed.')
    target.dispatchEvent(preloadError(error))

    expect(takeChunkError(error)).toBe(true)
    vi.runAllTimers()

    expect(reload).not.toHaveBeenCalled()
    expect(sessionStorage.getItem(CHUNK_RELOAD_KEY)).toBeNull()
  })

  it('an error Vite never reported is not a chunk failure', () => {
    expect(takeChunkError(new TypeError('Importing a module script failed.'))).toBe(false)
    expect(takeChunkError('boom')).toBe(false)
  })

  it('a warm-up drops a failed module', () => {
    const error = new TypeError('Failed to fetch dynamically imported module')
    target.dispatchEvent(preloadError(error))

    dropWarmupChunkError(error)
    vi.runAllTimers()

    expect(reload).not.toHaveBeenCalled()
  })

  it('a warm-up leaves a failed style sheet to the reload: Vite would not ask for it again', () => {
    const error = new Error('Unable to preload CSS for /assets/DiaryFeedView-abc.css')
    target.dispatchEvent(preloadError(error))

    dropWarmupChunkError(error)
    vi.runAllTimers()

    expect(reload).toHaveBeenCalledTimes(1)
  })
})

describe('a failure while the router navigates (FE-362)', () => {
  beforeEach(() => {
    installChunkReload(target, () => sessionStorage, reload)
    chunkNavigation('running')
  })

  it('waits for the outcome: a navigation that succeeds leaves it to be reloaded', () => {
    fail(target, preloadError(new TypeError('x')))
    expect(reload).not.toHaveBeenCalled()

    // Superseded by another navigation (or redirected): it still waits.
    chunkNavigation('running')
    chunkNavigation('done')
    vi.runAllTimers()

    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('a navigation that failed on a chunk covers it, and what fails after it', () => {
    fail(target, preloadError(new TypeError('x')))

    chunkNavigation('failed')
    fail(target, preloadError(new TypeError('late')))
    // The next navigation does not bring them back.
    chunkNavigation('running')
    chunkNavigation('done')
    vi.runAllTimers()

    expect(reload).not.toHaveBeenCalled()
  })
})

describe('serverAnswers', () => {
  it('asks the page itself with HEAD, past every cache; true on a 2xx', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 200 }))

    await expect(serverAnswers('/user/diary', fetchImpl)).resolves.toBe(true)

    expect(fetchImpl).toHaveBeenCalledWith('/user/diary', { method: 'HEAD', cache: 'no-store' })
  })

  it.each([
    ['offline', () => Promise.reject(new TypeError('Load failed'))],
    ['a deploy cut-over (502)', () => Promise.resolve(new Response(null, { status: 502 }))],
  ])('false: %s', async (_case, answer) => {
    await expect(serverAnswers('/user/diary', answer)).resolves.toBe(false)
  })
})

describe('serverAnswersWithin', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it.each([
    ['a 200', () => Promise.resolve(new Response(null, { status: 200 })), true],
    ['a 502', () => Promise.resolve(new Response(null, { status: 502 })), false],
    ['no network', () => Promise.reject(new TypeError('network down')), false],
  ])('%s -> %s', async (_name, answer, expected) => {
    vi.stubGlobal('fetch', vi.fn(answer))

    await expect(serverAnswersWithin('/user/diary')).resolves.toBe(expected)
  })

  it('a request that hangs is no answer at the timeout, not before', async () => {
    vi.useFakeTimers()
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise<Response>(() => {})),
    )
    let outcome: boolean | null = null

    void serverAnswersWithin('/user/diary', 5_000).then((answers) => {
      outcome = answers
    })
    await vi.advanceTimersByTimeAsync(4_999)
    expect(outcome).toBeNull()

    await vi.advanceTimersByTimeAsync(1)
    expect(outcome).toBe(false)
  })
})

describe('refreshing the build files before a reload (FE-362, WebKit)', () => {
  it('collects the preloaded modules and style sheets of the build, once each', () => {
    // Its own window: the default one reports every style sheet it cannot load.
    const page = new Window({
      settings: { disableCSSFileLoading: true, handleDisabledFileLoadingAsSuccess: true },
    })
    page.document.head.innerHTML = `
      <link rel="modulepreload" href="https://app.test/assets/DiaryFeedView-a.js">
      <link rel="modulepreload" href="https://app.test/assets/DiaryFeedView-a.js">
      <link rel="stylesheet" href="https://app.test/assets/DiaryFeedView-b.css">
      <link rel="modulepreload" href="https://telegram.org/assets/sdk.js">
      <link rel="stylesheet" href="https://app.test/skin/fonts.css">
      <link rel="icon" href="https://app.test/assets/icon.png">
    `
    const doc = page.document as unknown as Document

    expect(buildFiles(doc, 'https://app.test')).toEqual([
      'https://app.test/assets/DiaryFeedView-a.js',
      'https://app.test/assets/DiaryFeedView-b.css',
    ])
  })

  it('asks the server for each (revalidation) and reads it; a failure stops nothing', async () => {
    const read = vi.fn<() => Promise<ArrayBuffer>>().mockResolvedValue(new ArrayBuffer(0))
    const fetchImpl = vi.fn<typeof fetch>((url) =>
      url === '/assets/gone.js'
        ? Promise.reject(new TypeError('Load failed'))
        : Promise.resolve({ arrayBuffer: read } as unknown as Response),
    )

    await refreshBuildFiles(['/assets/gone.js', '/assets/a.js'], fetchImpl)

    expect(fetchImpl).toHaveBeenCalledWith('/assets/a.js', { cache: 'no-cache' })
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(read).toHaveBeenCalledTimes(1)
  })

  it('a request that never answers does not hold the reload past the cap', async () => {
    const done = vi.fn()
    const never: typeof fetch = () => new Promise(() => undefined)

    void refreshBuildFiles(['/assets/a.js'], never).then(done)
    await vi.advanceTimersByTimeAsync(REFRESH_CAP_MS - 1)
    expect(done).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)

    expect(done).toHaveBeenCalledTimes(1)
  })
})
