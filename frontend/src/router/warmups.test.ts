// =============================================================================
// VELO Frontend -- warm-ups and a chunk that failed to load (FE-362)
// =============================================================================
//
// A warm-up loads what nobody asked for yet. Its failure must not spend the one
// silent reload: every warm-up of the app, under the real listener of
// platform/chunk-reload.ts, fails a chunk and nothing is reloaded.
// =============================================================================

import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import { defineComponent, h } from 'vue'
import { USER_TABS } from '@/router/tabs'

const Screen = defineComponent({ render: () => h('div') })

let reload: Mock<() => void>
/** A chunk that fails as under Vite: reported as `vite:preloadError`, then thrown. */
let lose: () => never
let losses: number

beforeEach(async () => {
  vi.resetModules()
  sessionStorage.clear()
  // The listener main.ts installs, on this test's own target and module instance.
  const { installChunkReload } = await import('@/platform/chunk-reload')
  const events = new EventTarget()
  reload = vi.fn<() => void>()
  installChunkReload(events, () => sessionStorage, reload)
  losses = 0
  lose = () => {
    const error = new TypeError('Importing a module script failed.')
    const event = new Event('vite:preloadError', { cancelable: true })
    events.dispatchEvent(Object.assign(event, { payload: error }))
    losses += 1
    throw error
  }
})

/**
 * The task after the one the reload decision was queued in (timers run in order).
 * Real timers: `vi.waitFor` under fake ones would run the decision before the
 * warm-up's own `catch` had its turn.
 */
function nextTask(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve))
}

/** The chunk was lost `times` times, and the page was not reloaded for it. */
async function expectNoReload(times: number): Promise<void> {
  await vi.waitFor(() => expect(losses).toBe(times))
  // The reload is decided one task after the report.
  await nextTask()
  expect(reload).not.toHaveBeenCalled()
}

/** The diary tab's data warmer fails as it would with a lost chunk. */
function loseDiaryWarmer(): void {
  vi.doMock('@/stores/auth', () => ({ useAuthStore: () => ({ token: 't', user: null }) }))
  vi.doMock('@/composables/queries/diary', () => ({ prefetchDiaryFeed: vi.fn() }))
  vi.doMock('@/stores/diary', () => ({ useDiaryStore: () => lose() }))
}

describe('a failed chunk in a warm-up', () => {
  it('the control: a lost chunk nobody takes does reload', async () => {
    expect(() => lose()).toThrow()
    await nextTask()

    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('the tab screens warmed at idle (router/prefetch)', async () => {
    vi.doMock('@/router/dataPrefetch', () => ({ warmTabData: vi.fn() }))
    const { warmRoute } = await import('@/router/prefetch')
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/user/diary', component: async () => lose() }],
    })

    warmRoute(router, '/user/diary')

    await expectNoReload(1)
    vi.doUnmock('@/router/dataPrefetch')
  })

  it('the tab data warmed after the first screen (router/dataPrefetch)', async () => {
    loseDiaryWarmer()
    const { warmTabsData } = await import('@/router/dataPrefetch')

    await warmTabsData(
      USER_TABS.filter((tab) => tab.to === '/user/diary'),
      '',
    )

    await expectNoReload(1)
  })

  it('the tab data warmed on a finger-down (router/dataPrefetch)', async () => {
    loseDiaryWarmer()
    const { warmTabData } = await import('@/router/dataPrefetch')

    warmTabData('/user/diary')

    await expectNoReload(1)
  })

  it('what the splash loads for the first screen (router/firstScreen)', async () => {
    loseDiaryWarmer()
    vi.doMock('@/composables/queries/schools', () => ({
      ensureSchoolsHub: async () => lose(),
    }))
    vi.doMock('@/platform/telegram-sdk', () => ({ viewportSettled: () => Promise.resolve() }))
    const { firstScreenReady } = await import('@/router/firstScreen')
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/user/diary', component: Screen }],
    })
    await router.push('/user/diary')

    await firstScreenReady(router)

    await expectNoReload(2)
    vi.doUnmock('@/composables/queries/schools')
    vi.doUnmock('@/platform/telegram-sdk')
  })

  it('the catalog asked for ahead of a navigation (router/catalogs)', async () => {
    // One load for the early call and the awaited one, as locales/index.ts shares it.
    let load: Promise<never> | undefined
    vi.doMock('@/locales', () => ({ ensureCatalogs: () => (load ??= (async () => lose())()) }))
    const { installRouteCatalogs } = await import('@/router/catalogs')
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/master', component: Screen, meta: { catalogs: ['master'] } }],
    })
    router.onError(() => undefined)
    installRouteCatalogs(router)

    await expect(router.push('/master')).rejects.toThrow('module script')

    await expectNoReload(1)
    vi.doUnmock('@/locales')
  })

  it('the locale warmed from the language switcher (locales)', async () => {
    // A getter: vitest would wrap an error thrown by the factory itself.
    vi.doMock('@/locales/uk/common.json', () => ({
      get default() {
        return lose()
      },
    }))
    const { warmLocale } = await import('@/locales')

    warmLocale('uk')

    await expectNoReload(1)
    vi.doUnmock('@/locales/uk/common.json')
  })
})
