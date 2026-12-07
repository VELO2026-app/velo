// =============================================================================
// VELO Frontend -- TEST-ONLY: the role a console screen test looks as (FE-368)
// =============================================================================
//
// Roles exist in a demo build only: the test stubs __FINANCE_DEMO__ itself and
// takes the spy back with vi.restoreAllMocks.
// =============================================================================

import { vi } from 'vitest'
import { useQueryCache } from '@pinia/colada'
import * as accessApi from '@/api/adminAccess'
import { adminKeys } from '@/composables/queries/adminKeys'
import { CONSOLE_MODULES, type ConsoleModuleKey, type ModuleAccess } from '@/utils/console/modules'

/**
 * Answer "what may I do" with every module managed except the levels given.
 *
 * @param levels - the modules whose level differs; a value no build knows may
 *   be given too, and `undefined` stands for a module the answer leaves out
 */
export function mockRoleLevels(levels: Partial<Record<ConsoleModuleKey, unknown>> = {}): void {
  const access = Object.fromEntries(
    CONSOLE_MODULES.map((m) => [m.key, m.key in levels ? levels[m.key] : 'manage']),
  ) as ModuleAccess
  vi.spyOn(accessApi, 'getMyAdminAccess').mockResolvedValue({
    role: { id: 'r1', name: 'Role one', is_owner: false },
    access,
  })
}

/**
 * Wait until the mounted screen has the levels: something found absent before
 * that says nothing about the role.
 */
export async function roleLevelsReceived(): Promise<void> {
  await vi.waitFor(() => {
    if (useQueryCache().getQueryData(adminKeys.myAccess()) === undefined)
      throw new Error('the levels are not here yet')
  })
}
