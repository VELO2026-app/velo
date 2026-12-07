import { describe, expect, it, vi } from 'vitest'
import { createApp } from 'vue'
import { createPinia } from 'pinia'
import { PiniaColada } from '@pinia/colada'
import * as accessApi from '@/api/adminAccess'
import { loadMyAdminAccess } from '@/composables/queries/admin'
import { coladaOptions } from '@/composables/queries/setup'

describe('loadMyAdminAccess', () => {
  it('answers "unknown" on a failed first request instead of failing the navigation', async () => {
    vi.spyOn(accessApi, 'getMyAdminAccess').mockRejectedValue(new Error('offline'))
    const app = createApp({}).use(createPinia()).use(PiniaColada, coladaOptions)

    await expect(app.runWithContext(() => loadMyAdminAccess())).resolves.toBeUndefined()
  })
})
