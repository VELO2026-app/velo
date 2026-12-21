// =============================================================================
// VELO Frontend -- the admin's whole record of a practice (FE-492)
// =============================================================================
//
// The record read falls back to the admin's empty edit on 404 alone: any other
// failure must not turn a read into a write request. Also the students page a
// personal practice picks from.
// =============================================================================

import { afterEach, describe, expect, it, vi } from 'vitest'
import { getAdminPracticeRecord, getMasterStudentsForAdmin } from '@/api/adminPracticeActs'
import { api, ApiResponseError } from '@/api/client'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('getAdminPracticeRecord', () => {
  it('reads a practice the admin may see and writes nothing', async () => {
    const get = vi.spyOn(api, 'get').mockResolvedValue({ id: 'p_1' })
    const patch = vi.spyOn(api, 'patch')

    await expect(getAdminPracticeRecord('p_1')).resolves.toEqual({ id: 'p_1' })

    expect(get).toHaveBeenCalledWith('/api/v1/practices/p_1')
    expect(patch).not.toHaveBeenCalled()
  })

  it('a closed practice or a draft (404) is answered by the empty edit', async () => {
    vi.spyOn(api, 'get').mockRejectedValue(new ApiResponseError(404, 'Practice not found'))
    const patch = vi.spyOn(api, 'patch').mockResolvedValue({ id: 'p_1', status: 'draft' })

    await expect(getAdminPracticeRecord('p_1')).resolves.toEqual({ id: 'p_1', status: 'draft' })

    expect(patch).toHaveBeenCalledWith('/api/v1/admin/practices/p_1', {})
  })

  it('another failure stays a failure', async () => {
    vi.spyOn(api, 'get').mockRejectedValue(new ApiResponseError(500, 'down'))
    const patch = vi.spyOn(api, 'patch')

    await expect(getAdminPracticeRecord('p_1')).rejects.toMatchObject({ status: 500 })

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
