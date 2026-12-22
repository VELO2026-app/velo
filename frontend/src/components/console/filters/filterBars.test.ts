// =============================================================================
// VELO Frontend -- the choices of the filter bars, read again in the background (FE-271)
// =============================================================================
//
// The schools of the masters bar and the masters of the practices bar are
// queries: a return to the app reads them again under a filter already chosen.
// Real Pinia Colada and router; @/api/admin and @/api/taxonomy are mocked. What
// the bars do to a list is consoleListFilters.test.ts.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Component } from 'vue'
import { mount, type VueWrapper } from '@vue/test-utils'
import { createMemoryHistory, createRouter, type Router } from 'vue-router'
import { createPinia, setActivePinia } from 'pinia'
import { PiniaColada } from '@pinia/colada'
import { coladaOptions } from '@/composables/queries/setup'
import MasterFilterBar from '@/components/console/filters/MasterFilterBar.vue'
import PracticeFilterBar from '@/components/console/filters/PracticeFilterBar.vue'
import * as adminApi from '@/api/admin'
import * as taxonomyApi from '@/api/taxonomy'
import type { AdminMasterListItem } from '@/api/admin'
import type { AdminSchoolListItem } from '@/api/types'

vi.mock('@/api/admin')
vi.mock('@/api/taxonomy')

const toastError = vi.fn()
vi.mock('@/composables/useToast', () => ({ useToast: () => ({ error: toastError }) }))

const ONE = '11111111-1111-4111-8111-111111111111'
const TWO = '22222222-2222-4222-8222-222222222222'

/** The server names these from now on, for the bar under test. */
const serveSchools = (...names: [id: string, name: string][]): void => {
  vi.mocked(adminApi.getActiveSchools).mockResolvedValue(
    names.map(([id, name]) => ({ id, name })) as AdminSchoolListItem[],
  )
}
const serveMasters = (...names: [id: string, name: string][]): void => {
  vi.mocked(adminApi.getMastersList).mockResolvedValue({
    items: names.map(([id, name]) => ({
      id,
      first_name: name,
      last_name: null,
      master_status: 'verified',
    })) as AdminMasterListItem[],
    total: names.length,
    limit: 100,
    offset: 0,
  })
}

let wrapper: VueWrapper | null = null
let router: Router

async function show(bar: Component, url: string): Promise<void> {
  router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/', component: { render: () => null } }],
  })
  await router.push(url)
  const pinia = createPinia()
  setActivePinia(pinia)
  wrapper = mount(bar, {
    attachTo: document.body,
    global: { plugins: [createTestI18n(), router, pinia, [PiniaColada, coladaOptions]] },
  })
}

const select = (key: string): HTMLSelectElement =>
  wrapper?.find(`[data-testid="filter-${key}"] select`).element as HTMLSelectElement
/** The names a select offers after "any". */
const offered = (key: string): string[] =>
  Array.from(select(key).options, (o) => o.text.trim()).slice(1)

beforeEach(() => {
  toastError.mockReset()
  vi.mocked(taxonomyApi.getActiveTaxonomy).mockReset().mockResolvedValue({ directions: [] })
  vi.mocked(taxonomyApi.getFullTaxonomy).mockReset().mockResolvedValue({ directions: [] })
  vi.mocked(adminApi.getActiveSchools).mockReset()
  vi.mocked(adminApi.getMastersList).mockReset()
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
})

describe.each([
  {
    name: 'the schools of the masters',
    bar: MasterFilterBar,
    key: 'school',
    serve: serveSchools,
    failure: 'Не удалось загрузить школы',
    read: () => vi.mocked(adminApi.getActiveSchools),
  },
  {
    name: 'the masters of the practices',
    bar: PracticeFilterBar,
    key: 'master',
    serve: serveMasters,
    failure: 'Не удалось загрузить мастеров',
    read: () => vi.mocked(adminApi.getMastersList),
  },
])('$name', ({ bar, key, serve, read, failure }) => {
  it('take a new row on a return to the app and keep the chosen one', async () => {
    serve([ONE, 'Anna'])
    await show(bar, `/?${key}=${ONE}`)
    await vi.waitFor(() => expect(offered(key)).toEqual(['Anna']))

    serve([ONE, 'Anna'], [TWO, 'Boris'])
    document.dispatchEvent(new Event('visibilitychange'))

    await vi.waitFor(() => expect(offered(key)).toEqual(['Anna', 'Boris']))
    expect(select(key).value).toBe(ONE)
    expect(router.currentRoute.value.query).toEqual({ [key]: ONE })
  })

  it('stay on offer when that read fails, which is told once', async () => {
    serve([ONE, 'Anna'])
    await show(bar, `/?${key}=${ONE}`)
    await vi.waitFor(() => expect(offered(key)).toEqual(['Anna']))
    const failed = vi.fn(async (): Promise<never> => {
      throw new Error('down')
    })
    read().mockImplementation(failed)

    document.dispatchEvent(new Event('visibilitychange'))
    await vi.waitFor(() => expect(failed).toHaveBeenCalled())
    await vi.waitFor(() => expect(toastError).toHaveBeenCalledWith(failure))
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.waitFor(() => expect(failed).toHaveBeenCalledTimes(2))
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(toastError).toHaveBeenCalledTimes(1)
    expect(offered(key)).toEqual(['Anna'])
    expect(select(key).value).toBe(ONE)
  })
})
