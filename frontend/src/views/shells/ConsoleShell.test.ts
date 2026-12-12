// =============================================================================
// VELO Frontend -- ConsoleShell tests (guard-adjacent, like the other shells' tests)
// =============================================================================
//
// What the console's shell decides: where the console opens (the stub
// inside Telegram and in a small window, the menu otherwise), which menu
// item is current, the live counters on the menu and their failure toast,
// and the two ways out to the user mode. Real Pinia + Pinia Colada with
// @/api/admin mocked underneath; a small real router with the route names
// the shell links to. The platform, the window size and the clipboard are
// the mocked boundaries.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick, ref, type App } from 'vue'
import { createMemoryHistory, createRouter, type Router } from 'vue-router'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { PiniaColada, useQueryCache } from '@pinia/colada'
import { adminKeys } from '@/composables/queries/adminKeys'
import { loadMyAdminAccess } from '@/composables/queries/admin'
import { coladaOptions } from '@/composables/queries/setup'
import ConsoleShell from '@/views/shells/ConsoleShell.vue'
import * as accessApi from '@/api/adminAccess'
import * as adminApi from '@/api/admin'
import type { AdminStatsResponse, UserResponse } from '@/api/types'
import { useAuthStore } from '@/stores/auth'
import { useUiStore } from '@/stores/ui'
import { CONSOLE_MODULES } from '@/utils/console/modules'
import { mockRoleLevels, roleLevelsReceived } from '@/composables/console/useConsoleAccess.testing'

vi.mock('@/api/admin')

// The instance options: the payout queue is the payments option's.
const options = vi.hoisted(() => ({ payments: true }))
vi.mock('@/platform/instance', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/platform/instance')>()
  return {
    ...actual,
    isOptionEnabled: (name: Parameters<typeof actual.isOptionEnabled>[0]) =>
      name === 'payments' ? options.payments : actual.isOptionEnabled(name),
  }
})

const env = vi.hoisted(() => ({ name: 'standalone' as 'standalone' | 'telegram', large: true }))
vi.mock('@/platform', () => ({
  platform: {
    get name() {
      return env.name
    },
    openLink: vi.fn(),
  },
}))
vi.mock('@/composables/useMediaQuery', () => ({ useMediaQuery: () => ref(env.large) }))

const toastError = vi.fn()
vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ error: toastError, success: vi.fn(), info: vi.fn() }),
}))

const StubChild = { template: '<div class="stub-child" />' }

function buildRouter(): Router {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      ...CONSOLE_MODULES.map((m) => ({
        path: `/admin/${m.key}`,
        name: `console-${m.key}`,
        component: StubChild,
      })),
      { path: '/admin/notifications', name: 'console-notifications', component: StubChild },
      { path: '/', name: 'user-dashboard', component: StubChild },
      { path: '/master/dashboard', name: 'master-dashboard', component: StubChild },
    ],
  })
}

function stats(overrides: Partial<AdminStatsResponse> = {}): AdminStatsResponse {
  return {
    users_count: 100,
    masters_count: 10,
    practices_count: 50,
    pending_verifications: 0,
    pending_method_changes: 0,
    ...overrides,
  }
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
  routeName: string,
  beforeMount?: () => Promise<unknown>,
): Promise<HTMLElement> {
  router = buildRouter()
  await router.push({ name: routeName })
  root = document.createElement('div')
  document.body.appendChild(root)
  app = createApp(ConsoleShell).use(createTestI18n())
  app.use(pinia)
  app.use(PiniaColada, coladaOptions)
  app.use(router)
  if (beforeMount) await app.runWithContext(beforeMount)
  app.mount(root)
  await flush()
  return root
}

function byTestId(id: string): HTMLElement | null {
  return root?.querySelector<HTMLElement>(`[data-testid="${id}"]`) ?? null
}

function countOn(key: string): string | null {
  return (
    byTestId(`console-nav-${key}`)
      ?.querySelector('[data-testid="console-nav-count"]')
      ?.textContent?.trim() ?? null
  )
}

beforeEach(() => {
  env.name = 'standalone'
  env.large = true
  options.payments = true
  vi.mocked(adminApi.getAdminWithdrawals)
    .mockReset()
    .mockResolvedValue({ items: [], total: 4, limit: 1, offset: 0 })
  pinia = createPinia()
  setActivePinia(pinia)
  vi.mocked(adminApi.getAdminStats).mockReset().mockResolvedValue(stats())
  vi.mocked(adminApi.getReports)
    .mockReset()
    .mockResolvedValue({ items: [], total: 0, limit: 1, offset: 0 })
  toastError.mockReset()
})

afterEach(() => {
  app?.unmount()
  root?.remove()
  app = null
  root = null
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('ConsoleShell: where the console opens', () => {
  it('shows the Telegram stub inside Telegram and asks the server for nothing', async () => {
    env.name = 'telegram'
    await mount('console-dashboard')

    expect(byTestId('console-stub')?.getAttribute('data-reason')).toBe('telegram')
    expect(byTestId('console-shell')).toBeNull()
    expect(adminApi.getAdminStats).not.toHaveBeenCalled()
  })

  it('shows the small-window stub in a browser window smaller than a tablet', async () => {
    env.large = false
    await mount('console-dashboard')

    expect(byTestId('console-stub')?.getAttribute('data-reason')).toBe('narrow')
  })

  it('shows the menu with the current module marked in a large browser window', async () => {
    await mount('console-masters')

    expect(byTestId('console-shell')).not.toBeNull()
    expect(byTestId('console-nav-masters')?.getAttribute('aria-current')).toBe('page')
    expect(byTestId('console-nav-dashboard')?.getAttribute('aria-current')).toBeNull()
  })
})

describe('ConsoleShell: the account card', () => {
  it('opens the admin own notification settings and is the current item there', async () => {
    await mount('console-dashboard')
    const card = byTestId('console-me')
    expect(card?.textContent).toContain('Мои уведомления')
    expect(card?.getAttribute('aria-current')).toBeNull()

    card?.click()
    await flush()

    expect(router.currentRoute.value.name).toBe('console-notifications')
    expect(byTestId('console-me')?.getAttribute('aria-current')).toBe('page')
    expect(root?.querySelectorAll('[data-testid^="console-nav-"][aria-current]')).toHaveLength(0)
  })
})

describe('ConsoleShell: menu counters', () => {
  it('puts the live counters on Masters and Moderation', async () => {
    vi.mocked(adminApi.getAdminStats).mockResolvedValue(stats({ pending_verifications: 3 }))
    vi.mocked(adminApi.getReports).mockResolvedValue({ items: [], total: 7, limit: 1, offset: 0 })
    await mount('console-dashboard')

    expect(countOn('masters')).toBe('3')
    expect(countOn('moderation')).toBe('7')
  })

  it('shows no counter at zero', async () => {
    await mount('console-dashboard')

    expect(countOn('masters')).toBeNull()
    expect(countOn('moderation')).toBeNull()
  })

  it('tells of failing counters once per run of failures, until an answer arrives', async () => {
    vi.mocked(adminApi.getAdminStats).mockImplementation(() => Promise.reject(new Error('down')))
    await mount('console-dashboard')
    const askAgain = async () => {
      useQueryCache()
        .invalidateQueries({ key: adminKeys.stats() })
        .catch(() => {})
      await flush()
    }
    await askAgain()
    expect(adminApi.getAdminStats).toHaveBeenCalledTimes(2)
    expect(toastError).toHaveBeenCalledTimes(1)

    vi.mocked(adminApi.getAdminStats).mockResolvedValue(stats())
    await askAgain()
    vi.mocked(adminApi.getAdminStats).mockImplementation(() => Promise.reject(new Error('again')))
    await askAgain()

    expect(toastError).toHaveBeenCalledTimes(2)
  })
})

// FE-371: the count of payouts waiting is on invented data's side of the build.
describe('ConsoleShell: the payouts counter', () => {
  it('puts the payouts waiting on Finance in a demo build', async () => {
    vi.stubGlobal('__FINANCE_DEMO__', true)
    mockRoleLevels()
    await mount('console-dashboard')

    await vi.waitFor(() => expect(countOn('finance')).toBe('4'))
    expect(adminApi.getAdminWithdrawals).toHaveBeenCalledWith('pending', 1, 0)
  })

  it('has no such counter and asks for none in a normal build', async () => {
    await mount('console-dashboard')

    expect(countOn('finance')).toBeNull()
    expect(adminApi.getAdminWithdrawals).not.toHaveBeenCalled()
  })

  // FE-397: the prices and rates are Finance's own, whatever the instance pays with.
  it('keeps Finance in the menu on an instance without payments, with no counter', async () => {
    options.payments = false
    await mount('console-dashboard')
    await flush()

    expect(byTestId('console-nav-finance')).not.toBeNull()
    expect(countOn('finance')).toBeNull()
    expect(adminApi.getAdminWithdrawals).not.toHaveBeenCalled()
  })

  it('asks for none on an instance without payments', async () => {
    vi.stubGlobal('__FINANCE_DEMO__', true)
    options.payments = false
    mockRoleLevels()
    await mount('console-dashboard')
    await roleLevelsReceived()
    await flush()

    expect(countOn('finance')).toBeNull()
    expect(adminApi.getAdminWithdrawals).not.toHaveBeenCalled()
  })

  it('asks for none for a role without Finance', async () => {
    vi.stubGlobal('__FINANCE_DEMO__', true)
    mockRoleLevels({ finance: 'none' })
    // The router reads the role before a console screen mounts.
    await mount('console-dashboard', () => loadMyAdminAccess())

    expect(byTestId('console-nav-finance')).toBeNull()
    expect(adminApi.getAdminWithdrawals).not.toHaveBeenCalled()
  })

  // The menu shows every module until the levels say otherwise; the number of
  // payouts waits for them, as money does (maySeeMoney).
  it.each([
    ['are not received yet', () => new Promise<never>(() => {})],
    ['could not be read', () => Promise.reject(new Error('down'))],
  ])('shows and asks for none while the levels %s', async (_when, answer) => {
    vi.stubGlobal('__FINANCE_DEMO__', true)
    vi.spyOn(accessApi, 'getMyAdminAccess').mockImplementation(answer)
    await mount('console-dashboard')
    // The dashboard's queue shares the entry and may have filled it.
    useQueryCache().setQueryData(adminKeys.withdrawalsPending(), 4)
    await flush()

    expect(byTestId('console-nav-finance')).not.toBeNull()
    expect(countOn('finance')).toBeNull()
    expect(adminApi.getAdminWithdrawals).not.toHaveBeenCalled()
  })
})

describe('ConsoleShell: the way to the user mode', () => {
  // A computer of a normal build has none (below): the menu's entry is left to a
  // build without the master workplace.
  it('switches the UI to the user mode from the menu, then opens the user home', async () => {
    vi.stubGlobal('__MASTER_WEB__', false)
    await mount('console-dashboard')

    byTestId('console-user-mode')?.click()
    await flush()

    expect(useUiStore().uiMode).toBe('user')
    expect(router.currentRoute.value.name).toBe('user-dashboard')
  })

  it('switches the UI to the user mode from the stub, then opens the user home', async () => {
    env.name = 'telegram'
    await mount('console-dashboard')

    expect(byTestId('console-stub-sign-out')).toBeNull()
    byTestId('console-stub-user-mode')?.click()
    await flush()

    expect(useUiStore().uiMode).toBe('user')
    expect(router.currentRoute.value.name).toBe('user-dashboard')
  })
})

describe('ConsoleShell: a computer, with the master workplace (FE-411)', () => {
  async function mountBuilt(allowed: string[]): Promise<void> {
    vi.stubGlobal('__MASTER_WEB__', true)
    await mount('console-dashboard', async () => {
      useAuthStore().user = {
        id: 'u1',
        role: 'admin',
        first_name: 'Test',
        role_switch: { allowed_roles: allowed },
      } as never
    })
  }

  it('has no user mode, and the cabinet only for an account with that role', async () => {
    await mountBuilt(['user', 'admin'])

    expect(byTestId('console-user-mode')).toBeNull()
    expect(byTestId('console-switch-role')).toBeNull()
    expect(byTestId('console-sign-out')).not.toBeNull()
  })

  it('switches to the master cabinet in one press', async () => {
    await mountBuilt(['user', 'master', 'admin'])
    const switchRole = vi.spyOn(useAuthStore(), 'switchRole').mockResolvedValue({} as UserResponse)

    byTestId('console-switch-role')?.click()
    await flush()

    expect(switchRole.mock.calls).toEqual([['master']])
    expect(router.currentRoute.value.name).toBe('master-dashboard')
  })

  it('signs out after the question', async () => {
    await mountBuilt(['user', 'master', 'admin'])
    const logout = vi.spyOn(useAuthStore(), 'logout').mockResolvedValue(undefined)

    byTestId('console-sign-out')?.click()
    await flush()
    expect(logout).not.toHaveBeenCalled()
    document.querySelectorAll<HTMLElement>('.v-confirm__actions button')[1]?.click()
    await flush()

    expect(logout).toHaveBeenCalledTimes(1)
  })

  it('signs out from the stub of a narrowed window, which has no user mode', async () => {
    env.large = false
    await mountBuilt(['user', 'master', 'admin'])
    const logout = vi.spyOn(useAuthStore(), 'logout').mockResolvedValue(undefined)
    expect(byTestId('console-stub-user-mode')).toBeNull()

    byTestId('console-stub-sign-out')?.click()
    await flush()
    expect(logout).not.toHaveBeenCalled()
    document.querySelectorAll<HTMLElement>('.v-confirm__actions button')[1]?.click()
    await flush()

    expect(logout).toHaveBeenCalledTimes(1)
  })

  it('leaves the stub inside Telegram as it was: user mode, no sign-out', async () => {
    env.name = 'telegram'
    await mountBuilt(['user', 'master', 'admin'])

    expect(byTestId('console-stub-user-mode')).not.toBeNull()
    expect(byTestId('console-stub-sign-out')).toBeNull()
  })
})

describe('ConsoleShell: copying the console link on the stub', () => {
  function stubWithClipboard(writeText: () => Promise<void>): void {
    env.large = false
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
  }

  it('copies the address asked for and says so, then reads «copy» again', async () => {
    const writeText = vi.fn(() => Promise.resolve())
    stubWithClipboard(writeText)
    await mount('console-dashboard')
    vi.useFakeTimers()

    byTestId('console-stub-copy')?.click()
    await vi.waitFor(() =>
      expect(byTestId('console-stub-copy')?.textContent?.trim()).toBe('Ссылка скопирована'),
    )
    expect(writeText).toHaveBeenCalledWith(`${location.origin}/admin/dashboard`)

    await vi.advanceTimersByTimeAsync(3000)
    expect(byTestId('console-stub-copy')?.textContent?.trim()).toBe('Скопировать ссылку')
  })

  it('says the copy failed when the clipboard refuses', async () => {
    stubWithClipboard(() => Promise.reject(new Error('denied')))
    await mount('console-dashboard')

    byTestId('console-stub-copy')?.click()

    await vi.waitFor(() =>
      expect(byTestId('console-stub-copy')?.textContent?.trim()).toBe('Не удалось скопировать'),
    )
  })
})
