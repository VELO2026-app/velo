// =============================================================================
// VELO Frontend -- WebStubAccount tests (FE-411)
// =============================================================================
//
// What a signed-in visitor can do from the web stub: leave the account, see the
// master application, switch to the master or the admin role the account has. A
// guest sees nothing of it.
// =============================================================================

import { createTestI18n } from '@/locales/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createMemoryHistory, createRouter, type Router } from 'vue-router'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import WebStubAccount from '@/views/auth/WebStubAccount.vue'
import { useAuthStore } from '@/stores/auth'
import { useUiStore } from '@/stores/ui'
import { masterApprovedSeenKey } from '@/utils/constants'
import type { UserResponse } from '@/api/types'

vi.mock('@/platform', () => ({
  platform: { name: 'standalone', readSessionToken: () => null, writeSessionToken: () => {} },
}))

const Screen = { template: '<div />' }
let pinia: Pinia
let router: Router
let wrapper: VueWrapper | null = null

async function mountAs(user: Partial<UserResponse> | null): Promise<VueWrapper> {
  const auth = useAuthStore()
  auth.token = user ? 'tok' : null
  auth.user = user ? ({ id: 'u1', first_name: 'Test', ...user } as UserResponse) : null
  await router.push('/user/dashboard')
  wrapper = mount(WebStubAccount, { global: { plugins: [pinia, router, createTestI18n()] } })
  return wrapper
}

const has = (w: VueWrapper, id: string): boolean => w.find(`[data-testid="${id}"]`).exists()

beforeEach(() => {
  pinia = createPinia()
  setActivePinia(pinia)
  router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', name: 'root', component: Screen },
      { path: '/user/dashboard', name: 'user-dashboard', component: Screen },
      { path: '/master/pending', name: 'master-pending', component: Screen },
      { path: '/master/dashboard', name: 'master-dashboard', component: Screen },
      { path: '/admin', name: 'console-dashboard', component: Screen },
    ],
  })
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  localStorage.clear()
})

describe('WebStubAccount', () => {
  it('shows nothing to a guest', async () => {
    const w = await mountAs(null)

    expect(has(w, 'web-stub-account')).toBe(false)
  })

  it('a student: the account name and sign-out only', async () => {
    const w = await mountAs({ role: 'user' })

    expect(w.text()).toContain('Test')
    expect(has(w, 'web-stub-sign-out')).toBe(true)
    expect(has(w, 'web-stub-application')).toBe(false)
    expect(has(w, 'web-stub-cabinet')).toBe(false)
    expect(has(w, 'web-stub-console')).toBe(false)
  })

  it.each(['pending', 'rejected'] as const)(
    'a %s applicant reaches the application',
    async (status) => {
      const w = await mountAs({ role: 'user', master_application: { status } } as never)

      await w.find('[data-testid="web-stub-application"]').trigger('click')
      await flushPromises()

      expect(router.currentRoute.value.name).toBe('master-pending')
    },
  )

  it.each([
    { target: 'master', button: 'web-stub-cabinet', screen: 'master-dashboard' },
    { target: 'admin', button: 'web-stub-console', screen: 'console-dashboard' },
  ] as const)(
    'switches to the $target role only on a press, out of the user mode',
    async ({ target, button, screen }) => {
      useUiStore().setUiMode('user')
      // Seen the approval already: no detour through the application screen.
      localStorage.setItem(masterApprovedSeenKey('u1'), '1')
      const switchRole = vi
        .spyOn(useAuthStore(), 'switchRole')
        .mockResolvedValue({} as UserResponse)
      const w = await mountAs({
        role: 'user',
        role_switch: { allowed_roles: ['user', 'master', 'admin'] },
      } as never)
      expect(switchRole).not.toHaveBeenCalled()

      await w.find(`[data-testid="${button}"]`).trigger('click')
      await flushPromises()

      expect(switchRole.mock.calls).toEqual([[target]])
      expect(router.currentRoute.value.name).toBe(screen)
      expect(useUiStore().uiMode).toBe('default')
    },
  )

  it('signs out once, however often it is pressed, and goes to the root', async () => {
    const w = await mountAs({ role: 'user' })
    let done: () => void = () => {}
    const logout = vi
      .spyOn(useAuthStore(), 'logout')
      .mockReturnValue(new Promise<void>((resolve) => (done = resolve)))

    const button = w.find('[data-testid="web-stub-sign-out"]')
    await button.trigger('click')
    await button.trigger('click')
    done()
    await flushPromises()

    expect(logout).toHaveBeenCalledTimes(1)
    expect(router.currentRoute.value.name).toBe('root')
  })
})
