// =============================================================================
// VELO Frontend -- warm-ups and a chunk that failed to load (FE-362)
// =============================================================================
//
// A warm-up loads what nobody asked for yet. Its failure must not spend the one
// silent reload (platform/chunk-reload.ts): every warm-up of the app hands the
// failure to dropWarmupChunkError.
// =============================================================================

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import { defineComponent, h } from 'vue'
import { USER_TABS } from '@/router/tabs'

const dropped = vi.hoisted(() => vi.fn<(error: unknown) => void>())
vi.mock('@/platform/chunk-reload', () => ({ dropWarmupChunkError: dropped }))

const lost = new TypeError('Importing a module script failed.')
const Screen = defineComponent({ render: () => h('div') })

beforeEach(() => {
  vi.resetModules()
  dropped.mockClear()
})

/** The diary tab's data warmer fails as it would with a lost chunk. */
function loseDiaryWarmer(): void {
  vi.doMock('@/stores/auth', () => ({ useAuthStore: () => ({ token: 't', user: null }) }))
  vi.doMock('@/composables/queries/diary', () => ({ prefetchDiaryFeed: vi.fn() }))
  vi.doMock('@/stores/diary', () => ({
    useDiaryStore: () => {
      throw lost
    },
  }))
}

describe('a failed chunk in a warm-up', () => {
  it('the tab screens warmed at idle (router/prefetch)', async () => {
    vi.doMock('@/router/dataPrefetch', () => ({ warmTabData: vi.fn() }))
    const { warmRoute } = await import('@/router/prefetch')
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/user/diary', component: () => Promise.reject(lost) }],
    })

    warmRoute(router, '/user/diary')

    await vi.waitFor(() => expect(dropped).toHaveBeenCalledWith(lost))
    vi.doUnmock('@/router/dataPrefetch')
  })

  it('the tab data warmed after the first screen (router/dataPrefetch)', async () => {
    loseDiaryWarmer()
    const { warmTabsData } = await import('@/router/dataPrefetch')

    await warmTabsData(
      USER_TABS.filter((tab) => tab.to === '/user/diary'),
      '',
    )

    expect(dropped).toHaveBeenCalledWith(lost)
  })

  it('the tab data warmed on a finger-down (router/dataPrefetch)', async () => {
    loseDiaryWarmer()
    const { warmTabData } = await import('@/router/dataPrefetch')

    warmTabData('/user/diary')

    await vi.waitFor(() => expect(dropped).toHaveBeenCalledWith(lost))
  })

  it('what the splash loads for the first screen (router/firstScreen)', async () => {
    loseDiaryWarmer()
    vi.doMock('@/composables/queries/schools', () => ({
      ensureSchoolsHub: () => Promise.reject(lost),
    }))
    vi.doMock('@/platform/telegram-sdk', () => ({ viewportSettled: () => Promise.resolve() }))
    const { firstScreenReady } = await import('@/router/firstScreen')
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/user/diary', component: Screen }],
    })
    await router.push('/user/diary')

    await firstScreenReady(router)

    await vi.waitFor(() => expect(dropped).toHaveBeenCalledTimes(2))
    vi.doUnmock('@/composables/queries/schools')
    vi.doUnmock('@/platform/telegram-sdk')
  })

  it('the catalog asked for ahead of a navigation (router/catalogs)', async () => {
    vi.doMock('@/locales', () => ({ ensureCatalogs: () => Promise.reject(lost) }))
    const { installRouteCatalogs } = await import('@/router/catalogs')
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/master', component: Screen, meta: { catalogs: ['master'] } }],
    })
    router.onError(() => undefined)
    installRouteCatalogs(router)

    await expect(router.push('/master')).rejects.toBe(lost)

    expect(dropped).toHaveBeenCalledWith(lost)
    vi.doUnmock('@/locales')
  })

  it('the locale warmed from the language switcher (locales)', async () => {
    vi.doMock('@/locales/uk/common.json', () => {
      throw lost
    })
    const { warmLocale } = await import('@/locales')

    warmLocale('uk')

    await vi.waitFor(() => expect(dropped).toHaveBeenCalledTimes(1))
    vi.doUnmock('@/locales/uk/common.json')
  })
})
