// =============================================================================
// VELO Frontend -- the permission guard of the console (FE-270)
// =============================================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import type { MyAdminAccess } from '@/api/adminAccess'
import { consolePermissionGuard } from '@/router/consolePermissions'
import { CONSOLE_MODULES } from '@/utils/console/modules'

const load = vi.fn()
vi.mock('@/composables/queries/admin', () => ({
  loadMyAdminAccess: () => load(),
}))

function mine(open: readonly string[]): MyAdminAccess {
  return {
    role: { id: 'r', name: 'Support', is_owner: false },
    access: Object.fromEntries(
      CONSOLE_MODULES.map((m) => [m.key, open.includes(m.key) ? 'view' : 'none']),
    ) as MyAdminAccess['access'],
  }
}

/** A navigation inside the running app. */
const IN_APP = { matched: [{}] as never }
const guard = (to: { name: string }) =>
  consolePermissionGuard({ ...to, redirectedFrom: undefined }, IN_APP)

/** A page opening at `url`, through a real router: where it lands. */
async function pageAt(url: string): Promise<string> {
  const Stub = { render: () => null }
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      {
        path: '/admin',
        component: Stub,
        children: [
          { path: 'dashboard', name: 'console-dashboard', component: Stub },
          { path: 'masters', name: 'console-masters', component: Stub },
          { path: 'no-access', name: 'console-no-access', component: Stub },
          { path: '', redirect: { name: 'console-dashboard' } },
        ],
      },
    ],
  })
  router.beforeEach((to, from) => consolePermissionGuard(to, from))
  await router.push(url)
  return router.currentRoute.value.fullPath
}

describe('consolePermissionGuard', () => {
  beforeEach(() => {
    load.mockReset()
    load.mockResolvedValue(mine(['masters']))
  })

  it('sends a module the role may not open, and a screen inside it, to "no access"', async () => {
    const closed = { name: 'console-no-access', query: { module: 'finance' }, replace: true }
    expect(await guard({ name: 'console-finance' })).toEqual(closed)
    expect(await guard({ name: 'console-practices-detail' })).toEqual({
      ...closed,
      query: { module: 'practices' },
    })
  })

  it('lets a module the role may open through', async () => {
    expect(await guard({ name: 'console-masters-detail' })).toBe(true)
  })

  it('does not ask for a screen that is no module', async () => {
    expect(await guard({ name: 'console-no-access' })).toBe(true)
    expect(await guard({ name: 'user-dashboard' })).toBe(true)
    expect(load).not.toHaveBeenCalled()
  })

  it('lets the navigation on while the levels are unknown', async () => {
    load.mockResolvedValue(undefined)
    expect(await guard({ name: 'console-finance' })).toBe(true)
  })

  it('takes a role without the dashboard from a bare /admin to its first module', async () => {
    expect(await pageAt('/admin')).toBe('/admin/masters')
  })

  it('does the same for the role switch inside the running app', async () => {
    expect(await guard({ name: 'console-dashboard' })).toEqual({
      name: 'console-masters',
      replace: true,
    })
  })

  it('says "no access" to the dashboard address opened as the page', async () => {
    expect(await pageAt('/admin/dashboard')).toBe('/admin/no-access?module=dashboard')
  })

  it('says "no access" at /admin too when the role may open nothing', async () => {
    load.mockResolvedValue(mine([]))
    expect(await pageAt('/admin')).toBe('/admin/no-access?module=dashboard')
  })
})
