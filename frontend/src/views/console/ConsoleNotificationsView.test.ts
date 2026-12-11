// The admin's own notification settings in the web console (FE-428). What the
// switches do is the shared block's, tested through the phone's screen
// (views/user/NotificationsView.test.ts); here: the console screen reads the
// person's own settings and a press on it is written.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import ConsoleNotificationsView from '@/views/console/ConsoleNotificationsView.vue'
import { createTestI18n } from '@/locales/testing'

const prefsGet = vi.fn()
const prefsPut = vi.fn()
vi.mock('@/api/notifications', () => ({
  getNotificationPrefs: (...a: unknown[]) => prefsGet(...a),
  updateNotificationPrefs: (...a: unknown[]) => prefsPut(...a),
}))
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: vi.fn(), info: vi.fn(), success: vi.fn() }),
}))

let app: App | null = null
let host: HTMLElement | null = null

async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0))
  await nextTick()
}

afterEach(() => {
  app?.unmount()
  host?.remove()
  app = null
  host = null
})

describe('ConsoleNotificationsView', () => {
  it('unsubscribes the admin from e-mail', async () => {
    prefsGet.mockResolvedValue({
      categories: { reminders: true },
      channels: { email: true },
      schedule: null,
      timezone: null,
    })
    prefsPut.mockResolvedValue(undefined)
    host = document.createElement('div')
    document.body.appendChild(host)
    app = createApp(ConsoleNotificationsView).use(createTestI18n())
    app.mount(host)
    await flush()

    expect(host.querySelector('h1')?.textContent).toBe('Мои уведомления')
    host.querySelector<HTMLElement>('[data-testid="channel-email"]')?.click()
    await flush()

    expect(prefsPut.mock.calls).toEqual([[{ channels: { email: false } }]])
  })
})
