// =============================================================================
// VELO Frontend -- the names and roles the console demos join (FE-271)
// =============================================================================
//
// What lookups owns beyond lookupById (demoData.test.ts): what one session
// looked up is dropped when it ends.
// =============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as adminApi from '@/api/admin'
import { demoUsers, forgetDemoLookups } from '@/components/console/demo/lookups'
import type { PaginatedUsersResponse, UserRole } from '@/api/types'
import { notifySessionEnd } from '@/platform/session'

vi.mock('@/api/admin')

/** The users list of one person with the given role. */
const people = (role: UserRole) =>
  ({
    items: [{ id: 'u1', first_name: 'Sam', last_name: null, role }],
    total: 1,
    limit: 100,
    offset: 0,
  }) as unknown as PaginatedUsersResponse

beforeEach(() => {
  vi.mocked(adminApi.getUsersList).mockReset().mockResolvedValue(people('user'))
})

afterEach(() => {
  forgetDemoLookups()
})

describe('the demo lookups', () => {
  it('drop what they hold when the session ends', async () => {
    await demoUsers.find(['u1'])
    await demoUsers.find(['u1'])
    expect(adminApi.getUsersList).toHaveBeenCalledTimes(1)

    notifySessionEnd('logout')
    await demoUsers.find(['u1'])
    expect(adminApi.getUsersList).toHaveBeenCalledTimes(2)
  })
})
