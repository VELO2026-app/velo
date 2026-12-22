// =============================================================================
// VELO Frontend -- the admin's whole record of a practice (FE-492)
// =============================================================================
//
// The record is one read on the admin's route (BE-404): no failure, a 404
// included, turns it into a write request. Also the students page a personal
// practice picks from and the groups of the master (BE-404).
// =============================================================================

import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  getAdminPracticeRecord,
  getMasterGroupsForAdmin,
  getMasterStudentsForAdmin,
} from '@/api/adminPracticeActs'
import { api, ApiResponseError } from '@/api/client'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('getAdminPracticeRecord', () => {
  it('reads the record on the admin’s route and writes nothing', async () => {
    const get = vi.spyOn(api, 'get').mockResolvedValue({ id: 'p_1', status: 'draft' })
    const patch = vi.spyOn(api, 'patch')

    await expect(getAdminPracticeRecord('p_1')).resolves.toEqual({ id: 'p_1', status: 'draft' })

    expect(get).toHaveBeenCalledWith('/api/v1/admin/practices/p_1/record')
    expect(patch).not.toHaveBeenCalled()
  })

  it('a deleted or unknown practice (404) stays a failure, with no edit sent', async () => {
    vi.spyOn(api, 'get').mockRejectedValue(new ApiResponseError(404, 'Practice not found'))
    const patch = vi.spyOn(api, 'patch')

    await expect(getAdminPracticeRecord('p_1')).rejects.toMatchObject({ status: 404 })

    expect(patch).not.toHaveBeenCalled()
  })
})

describe('getMasterStudentsForAdmin', () => {
  it('reads a page of that master’s students, droppable by the caller’s signal', async () => {
    const request = vi.spyOn(api, 'request').mockResolvedValue({ items: [] })
    const { signal } = new AbortController()

    await getMasterStudentsForAdmin('m_1', 100, 0, signal)

    expect(request).toHaveBeenCalledWith(
      'GET',
      '/api/v1/admin/masters/m_1/students?limit=100&offset=0',
      { signal },
    )
  })
})

describe('getMasterGroupsForAdmin', () => {
  it('reads the groups of that master on the admin’s route, not the caller’s own', async () => {
    const get = vi.spyOn(api, 'get').mockResolvedValue({ items: [] })

    await expect(getMasterGroupsForAdmin('m_1')).resolves.toEqual({ items: [] })

    expect(get).toHaveBeenCalledWith('/api/v1/admin/masters/m_1/groups')
  })

  it('a person who is no verified master (404) stays a failure', async () => {
    vi.spyOn(api, 'get').mockRejectedValue(new ApiResponseError(404, 'Master not found'))

    await expect(getMasterGroupsForAdmin('m_1')).rejects.toMatchObject({ status: 404 })
  })
})
