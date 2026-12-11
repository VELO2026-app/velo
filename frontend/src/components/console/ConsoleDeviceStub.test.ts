// The device stub's link: the console address that was asked for (a bot's
// ticket link opens that ticket in the browser), without the hash Telegram
// may put its signed launch data in; the console's home for anything else.
// Its buttons: the master mode for an admin with a master profile (FE-415),
// the user mode, copy; at a computer with the master workplace built (FE-411)
// the master mode, copy, sign-out.
import { createTestI18n } from '@/locales/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, type App } from 'vue'
import { createMemoryHistory, createRouter, RouterView, type Router } from 'vue-router'
import { createPinia, setActivePinia } from 'pinia'
import ConsoleDeviceStub from '@/components/console/ConsoleDeviceStub.vue'
import { useAuthStore } from '@/stores/auth'
import { useUiStore } from '@/stores/ui'
import { switchRole } from '@/api/users'
import type { MasterApplicationInfo, UserResponse } from '@/api/types'

// Telegram or a browser: happy-dom's window is a computer's (FE-411).
const env = vi.hoisted(() => ({ name: 'standalone' as 'standalone' | 'telegram' }))
vi.mock('@/platform', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/platform')>()
  return {
    ...actual,
    platform: {
      ...actual.platform,
      get name() {
        return env.name
      },
    },
  }
})

vi.mock('@/api/users', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/users')>()),
  switchRole: vi.fn(),
}))

let app: App | null = null
let root: HTMLElement | null = null
let router: Router

// An admin as GET /users/me answers it: «master» is among the allowed roles
// with or without a master profile.
function admin(application: MasterApplicationInfo | null): UserResponse {
  return {
    id: 'u1',
    role: 'admin',
    role_switch: { allowed_roles: ['user', 'master', 'admin'] },
    master_application: application,
  } as UserResponse
}

async function linkAt(path: string, user: UserResponse | null = null): Promise<string | undefined> {
  const stub = { render: () => h(ConsoleDeviceStub, { reason: 'telegram' }) }
  router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/admin/:rest(.*)*', component: stub },
      { path: '/user/dashboard', name: 'user-dashboard', component: stub },
      { path: '/master/dashboard', name: 'master-dashboard', component: stub },
    ],
  })
  await router.push(path)
  const pinia = createPinia()
  setActivePinia(pinia)
  useAuthStore().user = user
  root = document.createElement('div')
  document.body.appendChild(root)
  app = createApp({ render: () => h(RouterView) })
    .use(createTestI18n())
    .use(pinia)
    .use(router)
  app.mount(root)
  await nextTick()
  return root.querySelector('[data-testid="console-stub-link"]')?.textContent?.trim()
}

function button(testid: string): HTMLButtonElement | null | undefined {
  return root?.querySelector<HTMLButtonElement>(`[data-testid="${testid}"]`)
}

function buttons(): [string | undefined, string | undefined][] {
  return [...(root?.querySelectorAll('button') ?? [])].map((b) => [
    b.dataset.testid,
    b.dataset.veloVariant,
  ])
}

beforeEach(() => {
  env.name = 'standalone'
  vi.mocked(switchRole).mockReset()
})

afterEach(() => {
  app?.unmount()
  root?.remove()
  app = null
  root = null
  vi.unstubAllGlobals()
})

describe('ConsoleDeviceStub: the console link', () => {
  it('is the console address asked for, with its query', async () => {
    expect(await linkAt('/admin/support?ticket=t1')).toBe(
      `${location.origin}/admin/support?ticket=t1`,
    )
  })

  it('drops the hash', async () => {
    expect(await linkAt('/admin/support?ticket=t1#tgWebAppData=signed')).toBe(
      `${location.origin}/admin/support?ticket=t1`,
    )
  })

  it('is the console home for an address outside the console', async () => {
    expect(await linkAt('/user/dashboard')).toBe(`${location.origin}/admin`)
  })
})

describe('ConsoleDeviceStub: the buttons inside Telegram', () => {
  beforeEach(() => {
    env.name = 'telegram'
  })

  it('are the master mode (primary), the user mode and copy for an admin-master', async () => {
    await linkAt('/admin', admin({ status: 'verified' }))

    expect(buttons()).toEqual([
      ['console-stub-master-mode', 'primary'],
      ['console-stub-user-mode', 'secondary'],
      ['console-stub-copy', 'secondary'],
    ])
    expect(button('console-stub-master-mode')?.textContent?.trim()).toBe('Перейти в режим мастера')
  })

  it.each([
    ['no master profile', null],
    ['an unverified one', { status: 'pending' }],
  ])('are the user mode (primary) and copy for an admin with %s', async (_, application) => {
    await linkAt('/admin', admin(application))

    expect(buttons()).toEqual([
      ['console-stub-user-mode', 'primary'],
      ['console-stub-copy', 'secondary'],
    ])
  })
})

describe('ConsoleDeviceStub: the master mode', () => {
  it('switches the role and opens the master dashboard', async () => {
    await linkAt('/admin', admin({ status: 'verified' }))
    vi.mocked(switchRole).mockResolvedValue({ ...admin({ status: 'verified' }), role: 'master' })
    useUiStore().setUiMode('user')

    button('console-stub-master-mode')?.click()

    await vi.waitFor(() => expect(router.currentRoute.value.name).toBe('master-dashboard'))
    expect(switchRole).toHaveBeenCalledWith('master')
    expect(useAuthStore().role).toBe('master')
    expect(useUiStore().uiMode).toBe('default')
  })

  // happy-dom is a browser with a large window: a computer, which has a user
  // mode only in a build without the master workplace.
  it.each([
    ['the user mode', false, 'console-stub-user-mode'],
    ['sign-out', true, 'console-stub-sign-out'],
  ])('shows the switch running and holds %s meanwhile', async (_, masterWeb, held) => {
    vi.stubGlobal('__MASTER_WEB__', masterWeb)
    await linkAt('/admin', admin({ status: 'verified' }))
    vi.mocked(switchRole).mockReturnValue(new Promise<UserResponse>(() => {}))

    button('console-stub-master-mode')?.click()
    await nextTick()

    expect(button('console-stub-master-mode')?.dataset.veloLoading).toBe('true')
    expect(button(held)?.disabled).toBe(true)
  })
})

describe('ConsoleDeviceStub: a computer, with the master workplace', () => {
  it.each([
    [
      'a master profile',
      { status: 'verified' },
      [
        ['console-stub-master-mode', 'primary'],
        ['console-stub-copy', 'secondary'],
        ['console-stub-sign-out', 'secondary'],
      ],
    ],
    [
      'no master profile',
      null,
      [
        ['console-stub-copy', 'primary'],
        ['console-stub-sign-out', 'secondary'],
      ],
    ],
  ])('never makes sign-out the primary button: an admin with %s', async (_, application, shown) => {
    vi.stubGlobal('__MASTER_WEB__', true)

    await linkAt('/admin', admin(application))

    expect(buttons()).toEqual(shown)
  })
})
