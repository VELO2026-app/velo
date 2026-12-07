// =============================================================================
// VELO Frontend -- the names and roles the console demos join (FE-271)
// =============================================================================
//
// What lookups owns beyond lookupById (demoData.test.ts): what one session
// looked up is dropped when it ends, and the person of a ticket has their role
// read again each time (supportDemo).
// =============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as adminApi from '@/api/admin'
import * as supportApi from '@/api/support'
import { demoUsers, forgetDemoLookups } from '@/components/console/demo/lookups'
import { demoUserContext } from '@/components/console/requests/supportDemo'
import type { PaginatedUsersResponse, UserRole } from '@/api/types'
import { notifySessionEnd } from '@/platform/session'

vi.mock('@/api/admin')
vi.mock('@/api/support')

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
  vi.mocked(supportApi.listAdminTickets)
    .mockReset()
    .mockResolvedValue({ tickets: [], next_cursor: null } as never)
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

  it('tell the ticket panel the role as it is now', async () => {
    expect((await demoUserContext('u1')).role).toBe('user')

    vi.mocked(adminApi.getUsersList).mockResolvedValue(people('master'))
    expect((await demoUserContext('u1')).role).toBe('master')
  })
})
