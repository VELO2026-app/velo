// =============================================================================
// VELO Frontend -- ConsoleInstanceSettingsView: Settings in a normal build
// (FE-436)
// =============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, type App } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { PiniaColada } from '@pinia/colada'
import { createTestI18n } from '@/locales/testing'
import { coladaOptions } from '@/composables/queries/setup'
import ConsoleInstanceSettingsView from '@/views/console/ConsoleInstanceSettingsView.vue'
import { ADMIN_SETTINGS } from '@/components/console/settings/settingFields.testing'
import { applyInstanceConfig } from '@/platform/instance'

const getStreamServices = vi.hoisted(() => vi.fn())
vi.mock('@/api/adminSettings', () => ({
  getAdminSettings: () => Promise.resolve(ADMIN_SETTINGS),
  changeAdminSettings: () => new Promise(() => {}),
  getAdminStreamServices: getStreamServices,
}))

let app: App | null = null

beforeEach(() => {
  getStreamServices.mockReset().mockResolvedValue({ services: [], problems: [] })
})

afterEach(() => {
  app?.unmount()
  app = null
  document.body.innerHTML = ''
  applyInstanceConfig(null)
})

async function mount(): Promise<HTMLElement> {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const pinia = createPinia()
  setActivePinia(pinia)
  app = createApp(ConsoleInstanceSettingsView)
    .use(createTestI18n())
    .use(pinia)
    .use(PiniaColada, coladaOptions)
  app.mount(host)
  await vi.waitFor(() =>
    expect(host.querySelector('[data-testid="save-practices"]')).not.toBeNull(),
  )
  return host
}

describe('ConsoleInstanceSettingsView', () => {
  it('shows the values to change and the passport, with no demo parts', async () => {
    const host = await mount()

    expect(host.querySelector('[data-testid="instance-general"]')).not.toBeNull()
    expect(host.querySelector('[role="tab"]')).toBeNull()
    expect(host.querySelector('[data-testid="settings-demo-badge"]')).toBeNull()
  })

  it('FE-522: with the option `stream` shows the connected services', async () => {
    applyInstanceConfig({ options: { stream: 'true' } })
    const host = await mount()

    expect(host.querySelector('[data-testid="instance-streams"]')).not.toBeNull()
    expect(getStreamServices).toHaveBeenCalledOnce()
  })

  it('FE-522: without the option `stream` neither shows nor asks for them', async () => {
    applyInstanceConfig({ options: { stream: 'false' } })
    const host = await mount()

    expect(host.querySelector('[data-testid="instance-streams"]')).toBeNull()
    expect(getStreamServices).not.toHaveBeenCalled()
  })
})
