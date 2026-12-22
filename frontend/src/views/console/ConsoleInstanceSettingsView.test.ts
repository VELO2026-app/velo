// =============================================================================
// VELO Frontend -- ConsoleInstanceSettingsView: Settings in a normal build
// (FE-436)
// =============================================================================

import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, type App } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { PiniaColada } from '@pinia/colada'
import { createTestI18n } from '@/locales/testing'
import { coladaOptions } from '@/composables/queries/setup'
import ConsoleInstanceSettingsView from '@/views/console/ConsoleInstanceSettingsView.vue'
import { ADMIN_SETTINGS } from '@/components/console/settings/settingFields.testing'

vi.mock('@/api/adminSettings', () => ({
  getAdminSettings: () => Promise.resolve(ADMIN_SETTINGS),
  changeAdminSettings: () => new Promise(() => {}),
  getMeetingPlatform: () =>
    Promise.resolve({ start: 'meet', scheduled: { meet: 0, zoom: 0 }, transferring: 0 }),
  changeMeetingPlatform: () => new Promise(() => {}),
}))

let app: App | null = null

afterEach(() => {
  app?.unmount()
  app = null
  document.body.innerHTML = ''
})

describe('ConsoleInstanceSettingsView', () => {
  it('shows the values to change and the passport, with no demo parts', async () => {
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
    expect(host.querySelector('[data-testid="instance-general"]')).not.toBeNull()
    // The switch of the platform is the one strip here: the screen has no tabs.
    await vi.waitFor(() =>
      expect(host.querySelector('[data-testid="platform-switch"]')).not.toBeNull(),
    )
    expect(host.querySelectorAll('[role="tablist"]')).toHaveLength(1)
    expect(host.querySelector('[data-testid="settings-demo-badge"]')).toBeNull()
  })
})
