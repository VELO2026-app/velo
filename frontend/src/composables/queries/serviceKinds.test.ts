// =============================================================================
// VELO Frontend -- the active service kinds query (FE-396)
// =============================================================================
//
// The forms' suites mock useServiceKinds; this is the wiring they stand on:
// "not asked yet" is told from "asked, none", a failed read is a failure and not
// an empty list, and a return to the app asks again while what is on screen stays.
// =============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, type App } from 'vue'
import { createPinia } from 'pinia'
import { PiniaColada } from '@pinia/colada'
import * as serviceKindsApi from '@/api/serviceKinds'
import { coladaOptions } from '@/composables/queries/setup'
import { useServiceKinds, type ServiceKinds } from '@/composables/queries/serviceKinds'

vi.mock('@/api/serviceKinds')

const getActiveServiceKinds = vi.mocked(serviceKindsApi.getActiveServiceKinds)

const kind = (value: string, label: string) => ({
  id: `id-${value}`,
  value,
  label,
  display_order: 1,
  is_active: true,
  billed_per_event: false,
})

let app: App | null = null

beforeEach(() => {
  getActiveServiceKinds.mockReset()
})

afterEach(() => {
  app?.unmount()
  app = null
})

function mountKinds(): ServiceKinds {
  let held!: ServiceKinds
  const Host = defineComponent({
    setup() {
      held = useServiceKinds()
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

describe('useServiceKinds', () => {
  it('is unknown while loading, then holds the kinds in the answer order', async () => {
    getActiveServiceKinds.mockResolvedValue({
      service_kinds: [kind('consultation', 'Консультация'), kind('webinar', 'Вебинар')],
    })
    const state = mountKinds()

    expect(state.kinds.value).toBeNull()
    expect(state.loading.value).toBe(true)
    expect(state.failed.value).toBe(false)

    await vi.waitFor(() =>
      expect(state.kinds.value?.map((k) => k.value)).toEqual(['consultation', 'webinar']),
    )
    expect(state.loading.value).toBe(false)
  })

  it('an empty answer is an empty list, not unknown', async () => {
    getActiveServiceKinds.mockResolvedValue({ service_kinds: [] })
    const state = mountKinds()

    await vi.waitFor(() => expect(state.kinds.value).toEqual([]))
    expect(state.failed.value).toBe(false)
  })

  it('a failed read is a failure, not an empty list; reload brings the kinds', async () => {
    getActiveServiceKinds.mockRejectedValueOnce(new Error('boom'))
    const state = mountKinds()

    await vi.waitFor(() => expect(state.failed.value).toBe(true))
    expect(state.kinds.value).toBeNull()

    getActiveServiceKinds.mockResolvedValue({ service_kinds: [kind('training', 'Тренинг')] })
    await state.reload()

    await vi.waitFor(() => expect(state.kinds.value?.map((k) => k.label)).toEqual(['Тренинг']))
    expect(state.failed.value).toBe(false)
  })

  it('a return to the app asks again; a failed refresh keeps the kinds on screen', async () => {
    getActiveServiceKinds.mockResolvedValueOnce({ service_kinds: [kind('webinar', 'Вебинар')] })
    const state = mountKinds()
    await vi.waitFor(() => expect(state.kinds.value).toHaveLength(1))

    getActiveServiceKinds.mockRejectedValueOnce(new Error('offline'))
    returnToApp()

    await vi.waitFor(() => expect(getActiveServiceKinds).toHaveBeenCalledTimes(2))
    expect(state.kinds.value?.map((k) => k.value)).toEqual(['webinar'])
    expect(state.failed.value).toBe(false)
  })
})
