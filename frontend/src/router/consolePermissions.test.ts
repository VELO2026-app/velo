// =============================================================================
// VELO Frontend -- the permission guard of the console (FE-270)
// =============================================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'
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

describe('consolePermissionGuard', () => {
  beforeEach(() => {
    load.mockReset()
    load.mockResolvedValue(mine(['masters']))
  })

  it('sends a module the role may not open, and a screen inside it, to "no access"', async () => {
    const closed = { name: 'console-no-access', query: { module: 'finance' }, replace: true }
    expect(await consolePermissionGuard({ name: 'console-finance' })).toEqual(closed)
    expect(await consolePermissionGuard({ name: 'console-practices-detail' })).toEqual({
      ...closed,
      query: { module: 'practices' },
    })
  })

  it('lets a module the role may open through', async () => {
    expect(await consolePermissionGuard({ name: 'console-masters-detail' })).toBe(true)
  })

  it('does not ask for a screen that is no module', async () => {
    expect(await consolePermissionGuard({ name: 'console-no-access' })).toBe(true)
    expect(await consolePermissionGuard({ name: 'user-dashboard' })).toBe(true)
    expect(load).not.toHaveBeenCalled()
  })

  it('lets the navigation on while the levels are unknown', async () => {
    load.mockResolvedValue(undefined)
    expect(await consolePermissionGuard({ name: 'console-finance' })).toBe(true)
  })
})
