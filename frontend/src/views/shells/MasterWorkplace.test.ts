// =============================================================================
// VELO Frontend -- MasterWorkplace tests (FE-411)
// =============================================================================
//
// What the computer workplace decides: where it opens (a browser with a large
// window) and where the phone shell stays (Telegram, a small window), what its
// menu offers -- the switch to the console and sign-out, no student mode --
// and what it leaves behind when it goes. Plus the build switch that mounts it at all (router/routes/master.ts).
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
import { t } from '@/locales'
import { masterWebWide } from '@/utils/masterWeb'
import type { UserResponse } from '@/api/types'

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
      { path: '/', name: 'root', component: StubChild },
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
  allowed: ('user' | 'master' | 'admin')[] = ['user', 'master'],
  application: string | null = 'verified',
): Promise<HTMLElement> {
  router = buildRouter()
  await router.push(path)
  useAuthStore(pinia).user = {
    id: 'u1',
    role,
    first_name: 'Test',
    role_switch: { allowed_roles: allowed },
    master_application: application === null ? null : { status: application },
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

  it('offers no student mode, and the console only to an account with that role', async () => {
    await mount()

    expect(byTestId('master-web-student-mode')).toBeNull()
    expect(byTestId('master-web-switch-role')).toBeNull()
    expect(byTestId('master-web-sign-out')).not.toBeNull()
  })

  // An admin who switched to the master role keeps the way back.
  it('switches an admin in the master role to the console in one press', async () => {
    useUiStore().setUiMode('user')
    await mount('/master/dashboard', 'master', ['user', 'master', 'admin'])
    const switchRole = vi
      .spyOn(useAuthStore(pinia), 'switchRole')
      .mockResolvedValue({} as UserResponse)

    byTestId('master-web-switch-role')?.click()
    await flush()

    expect(switchRole.mock.calls).toEqual([['admin']])
    expect(router.currentRoute.value.name).toBe('console-dashboard')
    expect(useUiStore().uiMode).toBe('default')
  })

  it('asks before it signs out, then goes to the root', async () => {
    await mount()
    const logout = vi.spyOn(useAuthStore(pinia), 'logout').mockResolvedValue(undefined)
    const answer = (nth: number): void =>
      document.querySelectorAll<HTMLElement>('.v-confirm__actions button')[nth]?.click()

    byTestId('master-web-sign-out')?.click()
    await flush()
    answer(0)
    await flush()
    expect(logout).not.toHaveBeenCalled()

    byTestId('master-web-sign-out')?.click()
    await flush()
    answer(1)
    await flush()

    expect(logout).toHaveBeenCalledTimes(1)
    expect(router.currentRoute.value.name).toBe('root')
  })

  it('leaves nothing of itself behind when it goes', async () => {
    await mount()
    expect(rootHasClass()).toBe(true)

    unmount()

    vi.stubGlobal('__MASTER_WEB__', true)
    expect(masterWebWide()).toBe(false)
    expect(rootHasClass()).toBe(false)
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

// FE-549: the server answers every master request to role=master only, so to
// an admin the cabinet is a wall of refusals. They get the switch instead.
describe('MasterWorkplace for an account in the admin role', () => {
  const ADMIN = ['user', 'master', 'admin'] as ('user' | 'master' | 'admin')[]

  /** The account's role changes, as GET /users/me reports it. */
  function setRole(role: 'master' | 'admin'): void {
    const auth = useAuthStore(pinia)
    auth.user = { ...auth.user, role } as UserResponse
  }

  function expectNoCabinet(): void {
    expect(byTestId('master-web-sidebar')).toBeNull()
    expect(root?.querySelector('.v-tabbar')).toBeNull()
    expect(root?.querySelector('.stub-child')).toBeNull()
    expect(byTestId('admin-cabinet')).not.toBeNull()
  }

  it.each([
    { where: 'at a computer', name: 'standalone' as const, large: true },
    { where: 'inside Telegram', name: 'telegram' as const, large: false },
    { where: 'in a small browser window', name: 'standalone' as const, large: false },
  ])('$where: no menu and no screen, the two ways on instead', async ({ name, large }) => {
    env.name = name
    env.large = large

    await mount('/master/dashboard', 'admin', ADMIN)

    expectNoCabinet()
    expect(byTestId('admin-cabinet')?.textContent).toContain(t('auth.web.cabinet'))
    expect(byTestId('admin-cabinet')?.textContent).toContain(t('roleSwitch.admin'))
    expect(byTestId('admin-cabinet-master')).not.toBeNull()
    expect(byTestId('admin-cabinet-console')).not.toBeNull()
  })

  it.each([null, 'pending', 'rejected', 'suspended'])(
    'a master application %s: only the way to the console',
    async (application) => {
      await mount('/master/dashboard', 'admin', ADMIN, application)

      expectNoCabinet()
      expect(byTestId('admin-cabinet-master')).toBeNull()
      expect(byTestId('admin-cabinet-console')).not.toBeNull()
    },
  )

  it('switches to the master role in one press and opens the cabinet', async () => {
    await mount('/master/groups/g1', 'admin', ADMIN)
    const switchRole = vi.spyOn(useAuthStore(pinia), 'switchRole').mockImplementation(async () => {
      setRole('master')
      return {} as UserResponse
    })

    byTestId('admin-cabinet-master')?.click()
    await flush()

    expect(switchRole.mock.calls).toEqual([['master']])
    expect(router.currentRoute.value.name).toBe('master-dashboard')
    expect(byTestId('admin-cabinet')).toBeNull()
    expect(byTestId('master-web-sidebar')).not.toBeNull()
  })

  it('opens the console without changing the role', async () => {
    await mount('/master/dashboard', 'admin', ADMIN)
    const switchRole = vi.spyOn(useAuthStore(pinia), 'switchRole')

    byTestId('admin-cabinet-console')?.click()
    await flush()

    expect(switchRole).not.toHaveBeenCalled()
    expect(router.currentRoute.value.name).toBe('console-dashboard')
  })

  /** A role switch whose answer the test gives when it wants to. */
  function slowSwitch(): { answer: () => void; refuse: () => void } {
    const reply = { answer: () => {}, refuse: () => {} }
    vi.spyOn(useAuthStore(pinia), 'switchRole').mockImplementation(
      () =>
        new Promise<UserResponse>((resolve, reject) => {
          reply.answer = () => {
            setRole('master')
            resolve({} as UserResponse)
          }
          reply.refuse = () => reject(new Error('offline'))
        }),
    )
    return reply
  }

  function button(id: string): HTMLButtonElement {
    const el = byTestId(id)
    expect(el).toBeInstanceOf(HTMLButtonElement)
    return el as HTMLButtonElement
  }

  // A cabinet drawn before the answer would send its requests as an admin.
  it('holds the cabinet back until the server has changed the role', async () => {
    await mount('/master/dashboard', 'admin', ADMIN)
    const reply = slowSwitch()

    button('admin-cabinet-master').click()
    await flush()

    expectNoCabinet()
    expect(button('admin-cabinet-master').getAttribute('data-velo-loading')).toBe('true')
    expect(button('admin-cabinet-console').disabled).toBe(true)

    reply.answer()
    await flush()

    expect(byTestId('admin-cabinet')).toBeNull()
    expect(byTestId('master-web-sidebar')).not.toBeNull()
  })

  it('stays on the notice when the switch fails', async () => {
    await mount('/master/dashboard', 'admin', ADMIN)
    const reply = slowSwitch()

    button('admin-cabinet-master').click()
    await flush()
    reply.refuse()
    await flush()

    expectNoCabinet()
    expect(button('admin-cabinet-console').disabled).toBe(false)
  })

  it('drops the notice as soon as the role is master again', async () => {
    await mount('/master/dashboard', 'admin', ADMIN)

    setRole('master')
    await flush()

    expect(byTestId('admin-cabinet')).toBeNull()
    expect(byTestId('master-web-sidebar')).not.toBeNull()
  })

  // A role poll must not tear down a live call or a half-filled form: the
  // notice comes with the next screen.
  it.each([
    { open: '/master/practice-live/p1', next: '/master/dashboard' },
    { open: '/master/groups/g1', next: '/master/dashboard' },
  ])('keeps $open when the role changes elsewhere', async ({ open, next }) => {
    await mount(open, 'master', ADMIN)
    const input = root?.querySelector<HTMLInputElement>('.stub-child input')
    if (!input) throw new Error('no field on the screen')
    input.value = 'not saved yet'

    setRole('admin')
    await flush()
    // The same screen with another query, as a tab of it, is not a new one.
    await router.push({ path: open, query: { tab: 'other' } })
    await flush()

    expect(byTestId('admin-cabinet')).toBeNull()
    expect(root?.querySelector('.stub-child input')).toBe(input)
    expect(input.value).toBe('not saved yet')

    await router.push(next)
    await flush()

    expectNoCabinet()
  })

  // The role is the new one before the console has loaded: the notice must not
  // flash on the way out.
  it('keeps the cabinet until the console opens after the menu switch', async () => {
    await mount('/master/dashboard', 'master', ADMIN)
    vi.spyOn(useAuthStore(pinia), 'switchRole').mockImplementation(async () => {
      setRole('admin')
      return {} as UserResponse
    })
    let open: () => void = () => {}
    router.beforeEach(() => new Promise<void>((resolve) => (open = resolve)))

    byTestId('master-web-switch-role')?.click()
    await flush()

    expect(byTestId('admin-cabinet')).toBeNull()
    expect(byTestId('master-web-sidebar')).not.toBeNull()

    open()
    await flush()
    expect(router.currentRoute.value.name).toBe('console-dashboard')
    // Once the switch is over, an admin back in the cabinet gets the notice.
    expectNoCabinet()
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

  it('mounts the workplace in a normal build', async () => {
    expect(await shellOfMaster()).toBe(MasterWorkplace)
  })

  it('mounts the phone shell with the switch off (VITE_MASTER_WEB=false)', async () => {
    vi.stubGlobal('__MASTER_WEB__', false)

    expect(await shellOfMaster()).toBe(MasterShell)
  })
})
