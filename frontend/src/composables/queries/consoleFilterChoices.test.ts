// =============================================================================
// VELO Frontend -- the freshness of what the console filters offer (FE-271)
// =============================================================================
//
// The admin queries are asked again on every visit (queries/admin.ts, header):
// what these answer is moved by other people, so they follow the rule. Each one
// is read by a screen, left, and read by it again over the same cache; the data
// source must have been asked both times.
// =============================================================================

import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, type App } from 'vue'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { PiniaColada, useQuery } from '@pinia/colada'
import { coladaOptions } from '@/composables/queries/setup'
import { adminActiveSchoolsQuery, consolePracticeMastersQuery } from '@/composables/queries/admin'
import * as adminApi from '@/api/admin'

vi.mock('@/api/admin')

const apps: App[] = []

/** One visit of a screen that reads the query, over the account's cache. */
async function visit(pinia: Pinia, read: () => void): Promise<void> {
  const app = createApp(
    defineComponent({
      setup() {
        read()
        return () => h('div')
      },
    }),
  )
    .use(pinia)
    .use(PiniaColada, coladaOptions)
  app.mount(document.createElement('div'))
  apps.push(app)
  // The answer lands before the screen is left: a request still running would
  // be joined by the next visit, not repeated.
  await new Promise((resolve) => setTimeout(resolve, 0))
  app.unmount()
  apps.splice(apps.indexOf(app), 1)
}

afterEach(() => {
  apps.splice(0).forEach((app) => app.unmount())
  vi.mocked(adminApi.getMastersList).mockReset()
  vi.mocked(adminApi.getActiveSchools).mockReset()
})

describe('the choices of the console filters', () => {
  it.each([
    [
      'the masters of the practices filter',
      () => useQuery(() => consolePracticeMastersQuery()),
      () =>
        vi
          .mocked(adminApi.getMastersList)
          .mockResolvedValue({ items: [], total: 0, limit: 100, offset: 0 }),
    ],
    [
      'the schools of the masters filter',
      () => useQuery(() => adminActiveSchoolsQuery(true)),
      () => vi.mocked(adminApi.getActiveSchools).mockResolvedValue([]),
    ],
  ])('are asked again on the next visit: %s', async (_name, read, serve) => {
    const pinia = createPinia()
    setActivePinia(pinia)
    const source = serve()

    await visit(pinia, read)
    expect(source).toHaveBeenCalledTimes(1)

    await visit(pinia, read)
    expect(source).toHaveBeenCalledTimes(2)
  })
})
