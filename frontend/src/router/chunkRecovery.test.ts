// =============================================================================
// VELO Frontend -- router/chunkRecovery.ts tests (FE-362)
// =============================================================================
//
// A real router, real lazy records and the real chunk-reload listener on a test
// target: a loader that rejects does what Vite's preload helper does -- reports
// `vite:preloadError`, then rejects with the same error.
// =============================================================================

import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest'
import { createMemoryHistory, createRouter, type Router } from 'vue-router'
import { defineComponent, h } from 'vue'
import { chunkNavigation, installChunkReload, type ChunkPage } from '@/platform/chunk-reload'
import {
  firstScreenFailed,
  installChunkRecovery,
  unreachableNavigations,
} from '@/router/chunkRecovery'

const Screen = defineComponent({ render: () => h('div') })

const events = new EventTarget()
const pageReload = vi.fn<() => void>()
// The unclaimed-failure reload of main.ts, watched: a navigation must not reach it.
installChunkReload(events, () => sessionStorage, pageReload)

/** What Vite does when a chunk of a lazy screen fails. */
function lostChunk(): Promise<never> {
  const error = new TypeError('Importing a module script failed.')
  const event = new Event('vite:preloadError', { cancelable: true })
  events.dispatchEvent(Object.assign(event, { payload: error }))
  return Promise.reject(error)
}

/** A lazy screen whose outcome the test decides, when it decides. */
function pendingScreen() {
  const screen = {
    fail: (): void => undefined,
    open: (): void => undefined,
    load: () => {
      const loading = new Promise<typeof Screen>((resolve, reject) => {
        screen.fail = () => void lostChunk().catch(reject)
        screen.open = () => resolve(Screen)
      })
      // The router abandons the other screens of a route after the first failure.
      loading.catch(() => undefined)
      return loading
    },
  }
  return screen
}

let shell: ReturnType<typeof pendingScreen>
let inner: ReturnType<typeof pendingScreen>
let slow: ReturnType<typeof pendingScreen>

let page: {
  reloadOnce: Mock<ChunkPage['reloadOnce']>
  answers: Mock<ChunkPage['answers']>
  refresh: Mock<ChunkPage['refresh']>
  open: Mock<ChunkPage['open']>
}
let router: Router

afterEach(() => {
  vi.useRealTimers()
})

beforeEach(() => {
  vi.useFakeTimers()
  sessionStorage.clear()
  pageReload.mockClear()
  chunkNavigation('done')
  shell = pendingScreen()
  inner = pendingScreen()
  slow = pendingScreen()
  firstScreenFailed.value = false
  unreachableNavigations.value = 0
  page = {
    reloadOnce: vi.fn<ChunkPage['reloadOnce']>().mockReturnValue(true),
    answers: vi.fn<ChunkPage['answers']>().mockResolvedValue(true),
    refresh: vi.fn<ChunkPage['refresh']>().mockResolvedValue(),
    open: vi.fn<ChunkPage['open']>(),
  }
  router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/home', component: Screen },
      { path: '/other', component: Screen },
      { path: '/diary', component: lostChunk },
      { path: '/broken', component: () => Promise.reject(new Error('not a chunk')) },
      { path: '/slow', component: () => slow.load() },
      {
        path: '/zone',
        component: () => shell.load(),
        children: [{ path: 'screen', component: () => inner.load() }],
      },
    ],
  })
  // The router logs an error nobody listens for; this suite reads the page.
  router.onError(() => undefined)
  installChunkRecovery(router, page)
})

/** Let the failure's deferred reload decision and the server's answer run. */
async function settle(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0)
}

describe('a navigation inside the app', () => {
  beforeEach(async () => {
    await router.push('/home')
  })

  it('loads the screen that was asked for as a new page, and reloads nothing else', async () => {
    await expect(router.push('/diary?entry=7')).rejects.toThrow()
    await settle()

    expect(page.open).toHaveBeenCalledTimes(1)
    expect(page.open).toHaveBeenCalledWith('/diary?entry=7')
    expect(page.answers).toHaveBeenCalledWith('/diary?entry=7')
    // The build's files are asked for again BEFORE the new page: WebKit.
    expect(page.refresh.mock.invocationCallOrder[0]).toBeLessThan(
      page.open.mock.invocationCallOrder[0] as number,
    )
    expect(pageReload).not.toHaveBeenCalled()
    expect(page.reloadOnce).not.toHaveBeenCalled()
  })

  it('the person went elsewhere while the files were refreshed: no new page', async () => {
    let done: () => void = () => undefined
    page.refresh.mockReturnValue(new Promise((resolve) => (done = resolve)))
    await expect(router.push('/diary')).rejects.toThrow()
    await settle()
    expect(page.refresh).toHaveBeenCalledTimes(1)

    await router.push('/other')
    done()
    await settle()

    expect(page.open).not.toHaveBeenCalled()
  })

  it('asked for again: loads again (the person asked, no window applies)', async () => {
    await expect(router.push('/diary')).rejects.toThrow()
    await settle()
    await expect(router.push('/diary')).rejects.toThrow()
    await settle()

    expect(page.open).toHaveBeenCalledTimes(2)
  })

  it('server silent: stays, and counts it for the toast', async () => {
    page.answers.mockResolvedValue(false)

    await expect(router.push('/diary')).rejects.toThrow()
    await settle()

    expect(page.open).not.toHaveBeenCalled()
    expect(unreachableNavigations.value).toBe(1)
    expect(router.currentRoute.value.path).toBe('/home')
  })

  it('server silent: the app stays, and a later failure of this screen is heard again', async () => {
    page.answers.mockResolvedValue(false)
    await expect(router.push('/diary')).rejects.toThrow()
    await settle()

    // A lazy component of the screen the person stayed on.
    await lostChunk().catch(() => undefined)
    await settle()

    expect(pageReload).toHaveBeenCalledTimes(1)
  })

  it('the person went elsewhere while the server was asked: the old answer is dropped', async () => {
    let answer: (value: boolean) => void = () => undefined
    page.answers.mockReturnValue(new Promise((resolve) => (answer = resolve)))
    await expect(router.push('/diary')).rejects.toThrow()

    await router.push('/other')
    // Silence about a screen nobody waits for any more would be a toast about nothing.
    answer(false)
    await settle()

    expect(page.open).not.toHaveBeenCalled()
    expect(unreachableNavigations.value).toBe(0)
  })

  it('the server answers while a newer navigation loads: that one is still under way', async () => {
    let answer: (value: boolean) => void = () => undefined
    page.answers.mockReturnValue(new Promise((resolve) => (answer = resolve)))
    await expect(router.push('/diary')).rejects.toThrow()
    const newer = router.push('/slow')
    await settle()

    answer(true)
    await settle()
    // Its failures are still its own to decide.
    await lostChunk().catch(() => undefined)
    await settle()
    expect(pageReload).not.toHaveBeenCalled()

    slow.open()
    await newer
  })

  it('an error that is no chunk failure is left alone', async () => {
    await expect(router.push('/broken')).rejects.toThrow('not a chunk')
    await settle()

    expect(page.answers).not.toHaveBeenCalled()
    expect(page.open).not.toHaveBeenCalled()
  })
})

describe('a route of two lazy screens (a zone shell and the screen inside it)', () => {
  beforeEach(async () => {
    await router.push('/home')
  })

  it.each([
    ['the shell fails first', () => [shell, inner]],
    ['the screen inside fails first', () => [inner, shell]],
  ])('%s: one recovery, the page being left is not reloaded', async (_case, order) => {
    const navigation = router.push('/zone/screen').catch(() => 'failed')
    await settle()

    for (const screen of order()) {
      screen.fail()
      await settle()
    }
    await expect(navigation).resolves.toBe('failed')
    await settle()

    expect(page.open).toHaveBeenCalledTimes(1)
    expect(page.open).toHaveBeenCalledWith('/zone/screen')
    expect(pageReload).not.toHaveBeenCalled()
  })

  it('a failure that is not the route own, in a navigation that succeeds: still reloads', async () => {
    const navigation = router.push('/slow')
    await settle()
    await lostChunk().catch(() => undefined)
    await settle()
    expect(pageReload).not.toHaveBeenCalled()

    slow.open()
    await navigation
    await settle()

    expect(pageReload).toHaveBeenCalledTimes(1)
  })

  it('a navigation cancelled by a newer one does not end the newer one', async () => {
    const first = router.push('/slow')
    await settle()
    const second = router.push('/zone/screen').catch(() => 'failed')
    await settle()
    inner.fail()
    slow.open()
    await first
    await settle()
    expect(pageReload).not.toHaveBeenCalled()

    shell.fail()
    await second
    await settle()
    expect(pageReload).not.toHaveBeenCalled()
    expect(page.open).toHaveBeenCalledTimes(1)
  })

  it('an older navigation that fails late is dropped: the person has gone elsewhere', async () => {
    const first = router.push('/slow').catch(() => 'failed')
    await settle()
    await router.push('/other')

    slow.fail()
    await first
    await settle()

    expect(page.answers).not.toHaveBeenCalled()
    expect(pageReload).not.toHaveBeenCalled()
    expect(router.currentRoute.value.path).toBe('/other')
  })
})

describe('an older navigation fails while a newer one loads', () => {
  it('does not end the newer one', async () => {
    await router.push('/home')
    const older = router.push('/slow').catch(() => 'failed')
    await settle()
    const newer = router.push('/zone/screen')
    await settle()

    slow.fail()
    await older
    // The newer one's own, or anybody's: it waits for the newer one's end.
    await lostChunk().catch(() => undefined)
    await settle()
    expect(pageReload).not.toHaveBeenCalled()

    shell.open()
    inner.open()
    await newer
  })
})

describe('the screen the person is on is asked for again', () => {
  beforeEach(async () => {
    await router.push('/home')
  })

  it('while another loads: that one is abandoned, and does not open when it fails', async () => {
    const first = router.push('/slow').catch(() => 'failed')
    await settle()
    await router.push('/home')

    // Still under way: an unrelated failure waits, as during any navigation.
    await lostChunk().catch(() => undefined)
    await settle()
    expect(pageReload).not.toHaveBeenCalled()

    slow.fail()
    await first
    await settle()

    expect(page.answers).not.toHaveBeenCalled()
    expect(page.open).not.toHaveBeenCalled()
    // Over: what waited belonged to it, what fails from now on does not.
    await lostChunk().catch(() => undefined)
    await settle()
    expect(pageReload).toHaveBeenCalledTimes(1)
  })

  it('while another loads, which then succeeds: it is cancelled and the end is seen', async () => {
    const first = router.push('/slow')
    await settle()
    await router.push('/home')
    slow.open()
    await first
    await settle()

    await lostChunk().catch(() => undefined)
    await settle()

    expect(pageReload).toHaveBeenCalledTimes(1)
  })

  it('while the server is asked: the answer for the abandoned screen is dropped', async () => {
    let answer: (value: boolean) => void = () => undefined
    page.answers.mockReturnValue(new Promise((resolve) => (answer = resolve)))
    await expect(router.push('/diary')).rejects.toThrow()

    await router.push('/home')
    answer(true)
    await settle()

    expect(page.open).not.toHaveBeenCalled()
    await lostChunk().catch(() => undefined)
    await settle()
    expect(pageReload).toHaveBeenCalledTimes(1)
  })

  it('by a guard that redirects back to it: the redirected navigation is over', async () => {
    router.beforeEach((to) => (to.path === '/other' ? '/home' : true))

    await router.push('/other')
    await lostChunk().catch(() => undefined)
    await settle()

    expect(pageReload).toHaveBeenCalledTimes(1)
  })
})

describe('the first navigation of a page', () => {
  it('reloads the page once, without asking the server first', async () => {
    await expect(router.push('/diary')).rejects.toThrow()
    await settle()

    expect(page.reloadOnce).toHaveBeenCalledTimes(1)
    expect(page.answers).not.toHaveBeenCalled()
    expect(page.open).not.toHaveBeenCalled()
    expect(pageReload).not.toHaveBeenCalled()
    expect(firstScreenFailed.value).toBe(false)
  })

  it('reload already spent: says the first screen failed, until a screen opens', async () => {
    page.reloadOnce.mockReturnValue(false)

    await expect(router.push('/diary')).rejects.toThrow()
    expect(firstScreenFailed.value).toBe(true)

    await router.push('/home')
    expect(firstScreenFailed.value).toBe(false)
  })
})
