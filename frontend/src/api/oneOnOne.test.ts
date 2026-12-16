// =============================================================================
// VELO Frontend -- one-on-one API Tests (FE-446)
// =============================================================================
//
// The one decision this module takes is what "no request" looks like: the
// endpoint says it with a 404, the screen reads null, and every other failure
// stays a failure.
// =============================================================================

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ApiResponseError } from '@/api/client'
import { api } from '@/api/client'
import { createOneOnOneRequest, getMyOneOnOneRequest, openOneOnOneLink } from '@/api/oneOnOne'

beforeEach(() => {
  vi.restoreAllMocks()
})

describe('one-on-one API', () => {
  it('opens a link with its token in the body', async () => {
    const post = vi.spyOn(api, 'post').mockResolvedValue({ practice_id: 'p1' })

    await expect(openOneOnOneLink('tok')).resolves.toEqual({ practice_id: 'p1' })
    expect(post).toHaveBeenCalledWith('/api/v1/one-on-one/open', { token: 'tok' })
  })

  it('sends a request for the practice', async () => {
    const post = vi.spyOn(api, 'post').mockResolvedValue({ id: 'r1' })

    await expect(createOneOnOneRequest('p1')).resolves.toEqual({ id: 'r1' })
    expect(post).toHaveBeenCalledWith('/api/v1/practices/p1/one-on-one/request')
  })

  it('reads the caller’s request', async () => {
    const get = vi.spyOn(api, 'get').mockResolvedValue({ id: 'r1', status: 'open' })

    await expect(getMyOneOnOneRequest('p1')).resolves.toEqual({ id: 'r1', status: 'open' })
    expect(get).toHaveBeenCalledWith('/api/v1/practices/p1/one-on-one/request')
  })

  it('a 404 is "no request"', async () => {
    vi.spyOn(api, 'get').mockRejectedValue(new ApiResponseError(404, 'none', 'not_found'))

    await expect(getMyOneOnOneRequest('p1')).resolves.toBeNull()
  })

  it.each([
    ['a server failure', new ApiResponseError(500, 'boom', 'internal_error')],
    ['a lost connection', new TypeError('Failed to fetch')],
  ])('%s is not "no request"', async (_what, failure) => {
    vi.spyOn(api, 'get').mockRejectedValue(failure)

    await expect(getMyOneOnOneRequest('p1')).rejects.toBe(failure)
  })
})
