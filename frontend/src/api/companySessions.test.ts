// =============================================================================
// VELO Frontend -- the company sessions call (FE-387)
// =============================================================================
//
// The one thing this module does beyond the request: an answer without a list
// reads as "no company".
// =============================================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getMyCompanySessions } from '@/api/companySessions'

const get = vi.hoisted(() => vi.fn<(path: string) => Promise<unknown>>())

vi.mock('@/api/client', () => ({ api: { get } }))

beforeEach(() => {
  get.mockReset()
})

describe('getMyCompanySessions', () => {
  it('returns the companies of the answer', async () => {
    const items = [{ school_id: 's1' }]
    get.mockResolvedValue({ items })

    await expect(getMyCompanySessions()).resolves.toEqual(items)
    expect(get).toHaveBeenCalledExactlyOnceWith('/api/v1/company-sessions/me')
  })

  it.each([
    ['an empty body', null],
    ['an answer without a list', {}],
  ])('%s is no company', async (_what, answer) => {
    get.mockResolvedValue(answer)

    await expect(getMyCompanySessions()).resolves.toEqual([])
  })
})
