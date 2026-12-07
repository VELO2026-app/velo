// =============================================================================
// VELO Frontend -- the "no access" screen, the demo banner and the menu (FE-270)
// =============================================================================
//
// The console around a role that may not open everything, in a demo build over
// the real demo layer: the menu lists what the role may open, the "no access"
// screen names the closed module, and the banner leads back to the owner --
// after which the screen goes where the link pointed.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, type App } from 'vue'
import { createMemoryHistory, createRouter, type Router } from 'vue-router'
import { createPinia, setActivePinia } from 'pinia'
import { PiniaColada } from '@pinia/colada'
import { coladaOptions } from '@/composables/queries/setup'
import ConsoleSidebar from '@/components/console/ConsoleSidebar.vue'
import DemoRoleBanner from '@/components/console/settings/DemoRoleBanner.vue'
import ConsoleNoAccessView from '@/views/console/ConsoleNoAccessView.vue'
import * as accessApi from '@/api/adminAccess'
import { __resetAdminDemoForTest } from '@/components/console/settings/adminAccessDemo'
import { CONSOLE_MODULES } from '@/utils/console/modules'

vi.mock('@/api/admin', () => ({
  getAdminStats: () => Promise.resolve({ pending_verifications: 0, pending_method_changes: 0 }),
  getReports: () => Promise.resolve({ items: [], total: 0 }),
}))
vi.mock('@/platform/instance', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/platform/instance')>()),
  isOptionEnabled: () => true,
}))
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: vi.fn(), info: vi.fn(), success: vi.fn() }),
}))

const Console = defineComponent({
  render: () => [h(ConsoleSidebar), h(ConsoleNoAccessView), h(DemoRoleBanner)],
})

let app: App | null = null
let router: Router

async function mount(url: string): Promise<void> {
  router = createRouter({
    history: createMemoryHistory(),
    routes: [...CONSOLE_MODULES.map((m) => m.key), 'no-access'].map((key) => ({
      path: `/admin/${key}`,
      name: `console-${key}`,
      component: { render: () => null },
    })),
  })
  await router.push(url)
  await router.isReady()
  const host = document.createElement('div')
  document.body.appendChild(host)
  const pinia = createPinia()
  setActivePinia(pinia)
  app = createApp(Console)
    .use(createTestI18n())
    .use(router)
    .use(pinia)
    .use(PiniaColada, coladaOptions)
  app.mount(host)
}

const text = (selector: string): string =>
  (document.querySelector(selector)?.textContent ?? '').replace(/\s+/g, ' ').trim()
const menu = (): string[] =>
  Array.from(document.querySelectorAll('[data-testid^="console-nav-"]'))
    .map((el) => el.getAttribute('data-testid') ?? '')
    .filter((id) => id !== 'console-nav-count')
    .map((id) => id.replace('console-nav-', ''))
const button = (label: string): HTMLButtonElement | undefined =>
  Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === label)

describe('the console of a role that may not open everything', () => {
  beforeEach(async () => {
    vi.stubGlobal('__FINANCE_DEMO__', true)
    sessionStorage.clear()
    __resetAdminDemoForTest()
    await accessApi.previewAdminRole('demo-role-support')
  })

  afterEach(() => {
    app?.unmount()
    app = null
    document.body.innerHTML = ''
    vi.unstubAllGlobals()
  })

  it('lists only the modules of the role and names the closed one', async () => {
    await mount('/admin/no-access?module=finance')

    await vi.waitFor(() =>
      expect(text('[data-testid="console-no-access"]')).toContain(
        'У роли «Поддержка» нет прав на модуль «Финансы».',
      ),
    )
    expect(menu()).toEqual(['dashboard', 'masters', 'users', 'practices', 'support'])
    expect(text('.console-sidebar__me-role')).toBe('Поддержка')

    button('Открыть «Дашборд»')?.click()
    await vi.waitFor(() => expect(router.currentRoute.value.name).toBe('console-dashboard'))
  })

  it('goes back to the owner from the banner and opens the asked module', async () => {
    await mount('/admin/no-access?module=finance')
    await vi.waitFor(() =>
      expect(text('[data-testid="demo-role-banner"]')).toContain('«Поддержка»'),
    )

    // The demo says what it does not enforce yet.
    expect(text('[data-testid="demo-role-banner"]')).toContain(
      '«Просмотр» пока не действует в «Практиках» и «Каталоге»',
    )

    button('Вернуться к владельцу')?.click()

    await vi.waitFor(() => expect(router.currentRoute.value.name).toBe('console-finance'))
    expect(document.querySelector('[data-testid="demo-role-banner"]')).toBeNull()
    expect(menu()).toContain('settings')
  })
})
