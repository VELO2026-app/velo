// =============================================================================
// VELO Frontend -- the freshness of the console's demo queries (FE-271)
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
import {
  adminSupportUserContextQuery,
  consolePracticeMastersQuery,
  consoleSchoolChoicesQuery,
} from '@/composables/queries/admin'
import * as listSearchApi from '@/api/adminListSearch'
import * as supportExtrasApi from '@/api/supportExtras'

vi.mock('@/api/adminListSearch')
vi.mock('@/api/supportExtras')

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
  vi.mocked(supportExtrasApi.getSupportUserContext).mockReset()
  vi.mocked(listSearchApi.getPracticeMasterChoices).mockReset()
  vi.mocked(listSearchApi.getSchoolChoices).mockReset()
})

describe('the demo queries of the console', () => {
  it.each([
    [
      'the person behind a ticket',
      () => useQuery(() => adminSupportUserContextQuery('u1')),
      () => vi.mocked(supportExtrasApi.getSupportUserContext),
    ],
    [
      'the masters of the practices filter',
      () => useQuery(() => consolePracticeMastersQuery()),
      () => vi.mocked(listSearchApi.getPracticeMasterChoices),
    ],
    [
      'the schools of the masters filter',
      () => useQuery(() => consoleSchoolChoicesQuery()),
      () => vi.mocked(listSearchApi.getSchoolChoices),
    ],
  ])('are asked again on the next visit: %s', async (_name, read, source) => {
    const pinia = createPinia()
    setActivePinia(pinia)
    source().mockResolvedValue([] as never)

    await visit(pinia, read)
    expect(source()).toHaveBeenCalledTimes(1)

    await visit(pinia, read)
    expect(source()).toHaveBeenCalledTimes(2)
  })
})
