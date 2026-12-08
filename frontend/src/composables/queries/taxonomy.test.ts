// =============================================================================
// VELO Frontend -- the active catalog query (FE-374)
// =============================================================================
//
// The screens' suites mock useTaxonomyCatalog; this is the wiring they stand
// on: the answer reaches utils/methodTaxonomy, a failed read is a failure and
// not an empty catalog, and a return to the app asks again while what is on
// screen stays.
// =============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, type App } from 'vue'
import { createPinia } from 'pinia'
import { PiniaColada } from '@pinia/colada'
import * as taxonomyApi from '@/api/taxonomy'
import { coladaOptions } from '@/composables/queries/setup'
import { useTaxonomyCatalog, type TaxonomyCatalog } from '@/composables/queries/taxonomy'
import { directionLabel } from '@/utils/methodTaxonomy'
import { catalogOf } from '@/utils/taxonomy.test.fixture'

vi.mock('@/api/taxonomy')

const getActiveTaxonomy = vi.mocked(taxonomyApi.getActiveTaxonomy)

let app: App | null = null

beforeEach(() => {
  getActiveTaxonomy.mockReset()
})

afterEach(() => {
  app?.unmount()
  app = null
})

function mountCatalog(): TaxonomyCatalog {
  let held!: TaxonomyCatalog
  const Host = defineComponent({
    setup() {
      held = useTaxonomyCatalog()
      return () => h('div')
    },
  })
  app = createApp(Host).use(createPinia()).use(PiniaColada, coladaOptions)
  app.mount(document.createElement('div'))
  return held
}

/** The app comes back to the foreground. */
function returnToApp(): void {
  document.dispatchEvent(new Event('visibilitychange'))
}

function names(state: TaxonomyCatalog): string[] | undefined {
  return state.catalog.value?.directions.map((d) => d.label)
}

describe('useTaxonomyCatalog', () => {
  it('is unknown while loading, then holds the rows and names their values', async () => {
    getActiveTaxonomy.mockResolvedValue(catalogOf(['own-first', 'Первое своё']))
    const state = mountCatalog()

    expect(state.catalog.value).toBeNull()
    expect(state.loading.value).toBe(true)
    expect(state.failed.value).toBe(false)

    await vi.waitFor(() => expect(names(state)).toEqual(['Первое своё']))
    expect(state.loading.value).toBe(false)
    expect(directionLabel('own-first')).toBe('Первое своё')
  })

  it('a failed read is a failure, not an empty catalog; reload brings the rows', async () => {
    getActiveTaxonomy.mockRejectedValueOnce(new Error('boom'))
    const state = mountCatalog()

    await vi.waitFor(() => expect(state.failed.value).toBe(true))
    expect(state.catalog.value).toBeNull()

    getActiveTaxonomy.mockResolvedValue(catalogOf(['yoga', 'Йога']))
    await state.reload()

    expect(state.failed.value).toBe(false)
    expect(names(state)).toEqual(['Йога'])
  })

  it('a return to the app asks again, keeps the rows meanwhile, and takes the new ones', async () => {
    getActiveTaxonomy.mockResolvedValue(catalogOf(['own-second', 'Было']))
    const state = mountCatalog()
    await vi.waitFor(() => expect(names(state)).toEqual(['Было']))

    let answer!: () => void
    getActiveTaxonomy.mockReturnValue(
      new Promise((resolve) => {
        answer = () => resolve(catalogOf(['own-second', 'Стало']))
      }),
    )
    returnToApp()

    await vi.waitFor(() => expect(getActiveTaxonomy).toHaveBeenCalledTimes(2))
    expect(names(state)).toEqual(['Было'])
    expect(state.loading.value).toBe(false)

    answer()
    await vi.waitFor(() => expect(names(state)).toEqual(['Стало']))
    expect(directionLabel('own-second')).toBe('Стало')
  })

  it('a failed refresh keeps the rows and is not the failed state', async () => {
    getActiveTaxonomy.mockResolvedValue(catalogOf(['yoga', 'Йога']))
    const state = mountCatalog()
    await vi.waitFor(() => expect(names(state)).toEqual(['Йога']))

    getActiveTaxonomy.mockRejectedValue(new Error('boom'))
    await state.reload()

    expect(names(state)).toEqual(['Йога'])
    expect(state.failed.value).toBe(false)
  })
})
