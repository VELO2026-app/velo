// =============================================================================
// VELO Frontend -- MasterWorkplace tests (FE-411)
// =============================================================================
//
// What the computer workplace decides: where it opens (a browser with a large
// window) and where the phone shell stays (Telegram, a small window), what its
// menu offers, the way to the student mode, and what it leaves behind when it
// goes. Plus the build switch that mounts it at all (router/routes/master.ts).
// Real MasterShell, menu, router and Pinia Colada; the platform, the window
// size, the instance options and the API are the mocked boundaries.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick, ref, type App } from 'vue'
import { createMemoryHistory, createRouter, type Router } from 'vue-router'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { PiniaColada } from '@pinia/colada'
import { coladaOptions } from '@/composables/queries/setup'
import MasterWorkplace from '@/views/shells/MasterWorkplace.vue'
import MasterShell from '@/views/shells/MasterShell.vue'
import { masterRoutes } from '@/router/routes/master'
import { useAuthStore } from '@/stores/auth'
import { useUiStore } from '@/stores/ui'
import { masterWebWide } from '@/utils/masterWeb'

const env = vi.hoisted(() => ({
  name: 'standalone' as 'standalone' | 'telegram',
  large: true,
  payments: true,
}))
vi.mock('@/platform', () => ({
  platform: {
    get name() {
      return env.name
    },
  },
}))
const media = vi.hoisted(() => ({ ref: null as { value: boolean } | null }))
vi.mock('@/composables/useMediaQuery', async () => {
  const { ref: vueRef } = await import('vue')
  return { useMediaQuery: () => (media.ref ??= vueRef(env.large)) }
})
vi.mock('@/platform/instance', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/platform/instance')>()
  return {
    ...actual,
    isOptionEnabled: (name: Parameters<typeof actual.isOptionEnabled>[0]) =>
      name === 'payments' ? env.payments : name === 'schools',
  }
})

const schoolsMock = vi.hoisted(() => ({ getSchools: vi.fn(), getMySchools: vi.fn() }))
vi.mock('@/api/schools', () => schoolsMock)
vi.mock('@/api/masters')

vi.mock('@/composables/useKeyboardOpen', () => ({
  useKeyboardOpen: () => ({ keyboardOpen: ref(false) }),
}))

const StubChild = { template: '<div class="stub-child"><input /></div>' }

function buildRouter(): Router {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/master/dashboard', name: 'master-dashboard', component: StubChild },
      {
        path: '/master/groups/:id',
        name: 'master-group-detail',
        meta: { hideTabBar: true },
        component: StubChild,
      },
      {
        path: '/master/practice-live/:practiceId',
        name: 'master-practice-live',
        component: StubChild,
      },
      { path: '/user/dashboard', name: 'user-dashboard', component: StubChild },
      { path: '/admin/dashboard', name: 'console-dashboard', component: StubChild },
    ],
  })
}

let app: App | null = null
let root: HTMLElement | null = null
let pinia: Pinia
let router: Router

async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) await nextTick()
  await new Promise((resolve) => setTimeout(resolve, 0))
  await nextTick()
}

async function mount(
  path = '/master/dashboard',
  role: 'master' | 'admin' = 'master',
): Promise<HTMLElement> {
  router = buildRouter()
  await router.push(path)
  useAuthStore(pinia).user = {
    id: 'u1',
    role,
    first_name: 'Test',
    role_switch: { allowed_roles: ['user', 'master'] },
  } as never
  root = document.createElement('div')
  document.body.appendChild(root)
  app = createApp(MasterWorkplace).use(createTestI18n())
  app.use(pinia)
  app.use(PiniaColada, coladaOptions)
  app.use(router)
  app.mount(root)
  await flush()
  return root
}

function byTestId(id: string): HTMLElement | null {
  return root?.querySelector<HTMLElement>(`[data-testid="${id}"]`) ?? null
}

/** The menu's section keys, top to bottom. */
function sections(): string[] {
  return Array.from(root?.querySelectorAll('[data-testid^="master-web-nav-"]') ?? []).map((el) =>
    (el.getAttribute('data-testid') ?? '').replace('master-web-nav-', ''),
  )
}

function rootHasClass(): boolean {
  return document.documentElement.classList.contains('velo-master-web')
}

function unmount(): void {
  app?.unmount()
  root?.remove()
  app = null
  root = null
}

beforeEach(() => {
  media.ref = null
  env.name = 'standalone'
  env.large = true
  env.payments = true
  pinia = createPinia()
  setActivePinia(pinia)
  schoolsMock.getMySchools.mockResolvedValue({ items: [] })
  schoolsMock.getSchools.mockResolvedValue({ items: [], can_create_schools: true })
})

afterEach(() => {
  unmount()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

describe('MasterWorkplace on a computer', () => {
  it('shows every master section on the left instead of the tab bar, frame full width', async () => {
    await mount()

    expect(byTestId('master-web-shell')).not.toBeNull()
    expect(sections()).toEqual([
      'dashboard',
      'practices',
      'groups',
      'students',
      'messages',
      'analytics',
      'schools',
      'inbox',
      'finance',
      'promocodes',
      'support',
    ])
    expect(byTestId('master-web-me')?.getAttribute('href')).toBe('/master/profile')
    expect(root?.querySelector('.mobile-layout')).not.toBeNull()
    expect(root?.querySelector('.v-tabbar')).toBeNull()
    expect(rootHasClass()).toBe(true)
    vi.stubGlobal('__MASTER_WEB__', true)
    expect(masterWebWide()).toBe(true)
  })

  it('keeps the section current on its inner screens', async () => {
    await mount('/master/groups/g1')

    expect(byTestId('master-web-nav-groups')?.getAttribute('aria-current')).toBe('page')
    expect(byTestId('master-web-nav-dashboard')?.getAttribute('aria-current')).toBeNull()
  })

  it('drops the money sections without payments and Schools without a reason to show it', async () => {
    env.payments = false
    schoolsMock.getSchools.mockResolvedValue({ items: [], can_create_schools: false })

    await mount()

    expect(sections()).not.toContain('finance')
    expect(sections()).not.toContain('promocodes')
    expect(sections()).not.toContain('schools')
    expect(sections()).toContain('students')
  })

  it('goes to the student mode and leaves nothing of itself behind', async () => {
    await mount()

    byTestId('master-web-student-mode')?.click()
    await flush()

    expect(useUiStore().uiMode).toBe('user')
    expect(router.currentRoute.value.name).toBe('user-dashboard')

    unmount()
    vi.stubGlobal('__MASTER_WEB__', true)
    expect(masterWebWide()).toBe(false)
    expect(rootHasClass()).toBe(false)
  })

  it('offers the instance admin to an admin only', async () => {
    await mount()
    expect(byTestId('master-web-console')).toBeNull()
    unmount()

    await mount('/master/dashboard', 'admin')
    byTestId('master-web-console')?.click()
    await flush()

    expect(router.currentRoute.value.name).toBe('console-dashboard')
  })

  it('runs the live meeting without the menu', async () => {
    await mount('/master/practice-live/p1')

    expect(byTestId('master-web-sidebar')).toBeNull()
    expect(root?.querySelector('.stub-child')).not.toBeNull()
  })
})

describe('MasterWorkplace where the phone shell stays', () => {
  it.each([
    { where: 'inside Telegram', name: 'telegram' as const, large: true },
    { where: 'in a small browser window', name: 'standalone' as const, large: false },
  ])('$where: the tab bar, no menu, the phone column', async ({ name, large }) => {
    env.name = name
    env.large = large

    await mount()

    expect(byTestId('master-web-shell')).toBeNull()
    expect(byTestId('master-web-sidebar')).toBeNull()
    expect(root?.querySelector('.v-tabbar')).not.toBeNull()
    expect(rootHasClass()).toBe(false)
    vi.stubGlobal('__MASTER_WEB__', true)
    expect(masterWebWide()).toBe(false)
  })
})

describe('MasterWorkplace when the window crosses the rule', () => {
  function resize(large: boolean): void {
    if (!media.ref) throw new Error('nothing asked for the window size')
    media.ref.value = large
  }

  it('keeps the open screen and what is typed in it, both ways', async () => {
    const host = await mount('/master/groups/new-draft')
    const input = (): HTMLInputElement =>
      host.querySelector('.stub-child input') as HTMLInputElement
    const typed = input()
    typed.value = 'a draft'

    resize(false)
    await nextTick()
    expect(host.querySelector('[data-testid="master-web-shell"]')).toBeNull()
    expect(masterWebWide()).toBe(false)
    expect(input()).toBe(typed)

    resize(true)
    await nextTick()
    expect(host.querySelector('[data-testid="master-web-shell"]')).not.toBeNull()
    expect(input()).toBe(typed)
    expect(input().value).toBe('a draft')
  })
})

describe('the /master record and the build switch', () => {
  async function shellOfMaster(): Promise<unknown> {
    const record = masterRoutes().find((route) => route.path === '/master')
    const load = record?.component as () => Promise<{ default: unknown }>
    return (await load()).default
  }

  it('mounts the phone shell without the switch, as every build did', async () => {
    expect(await shellOfMaster()).toBe(MasterShell)
  })

  it('mounts the workplace with the switch', async () => {
    vi.stubGlobal('__MASTER_WEB__', true)

    expect(await shellOfMaster()).toBe(MasterWorkplace)
  })
})
