// =============================================================================
// VELO Frontend -- TEST-ONLY: the role a console screen test looks as (FE-368)
// =============================================================================
//
// Roles exist in a demo build only: the test stubs __FINANCE_DEMO__ itself and
// takes the spy back with vi.restoreAllMocks.
// =============================================================================

import { vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import * as accessApi from '@/api/adminAccess'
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
 * Wait for the faked answer to the levels request and for the screen to take
 * it: something found absent before that says nothing about the role.
 *
 * @remarks
 * Needs `mockRoleLevels`. It does not look into a query cache:
 * `useQueryCache()` reads the ACTIVE Pinia, and a late answer to a request of
 * an earlier test makes that test's Pinia the active one again. The levels then
 * never "arrive", however long the wait (FE-408).
 */
export async function roleLevelsReceived(): Promise<void> {
  const asked = vi.mocked(accessApi.getMyAdminAccess)
  await vi.waitFor(() => {
    if (asked.mock.calls.length === 0) throw new Error('the levels are not asked for yet')
  })
  await asked.mock.results.at(-1)?.value
  await flushPromises()
}
