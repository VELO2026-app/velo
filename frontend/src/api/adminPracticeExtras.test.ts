// =============================================================================
// VELO Frontend -- price, format and reviews of a practice (FE-370)
// =============================================================================
//
// api/adminPracticeExtras.ts has a source only in a demo build: a normal build
// refuses and reads nothing, a demo build invents the same facts for the same
// practice.
// =============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { applyInstanceConfig } from '@/platform/instance'
import * as adminApi from '@/api/admin'
import { getAdminPracticeReviews, getPracticeExtras } from '@/api/adminPracticeExtras'
import type { AdminPracticeDetailResponse } from '@/api/types'
import { demoReviewCount } from '@/components/console/content/practiceExtrasDemo'

vi.mock('@/api/admin')

beforeEach(() => {
  vi.unstubAllGlobals()
  vi.mocked(adminApi.getAdminPracticeDetail)
    .mockReset()
    .mockResolvedValue({
      scheduled_at: '2026-03-02T07:00:00Z',
      duration_minutes: 60,
    } as AdminPracticeDetailResponse)
})

describe('a normal build', () => {
  it.each([
    ['getPracticeExtras', () => getPracticeExtras('p1')],
    ['getAdminPracticeReviews', () => getAdminPracticeReviews('p1', 20, 0)],
  ])('has no source for %s', async (_name, call) => {
    await expect(call()).rejects.toThrow('this build has no data source')
    expect(adminApi.getAdminPracticeDetail).not.toHaveBeenCalled()
  })
})

describe('a demo build', () => {
  const IDS = Array.from({ length: 200 }, (_, i) => `practice-${i}`)

  beforeEach(() => {
    vi.stubGlobal('__FINANCE_DEMO__', true)
    // BE-295: the demo's currency was a fixed UAH; it is the instance's now.
    applyInstanceConfig({ currency: 'uah' })
  })

  afterEach(() => {
    applyInstanceConfig(null)
  })

  it('invents the same facts for a practice each time, a company session never free', async () => {
    const facts = await Promise.all(IDS.map((id) => getPracticeExtras(id)))

    expect(await Promise.all(IDS.map((id) => getPracticeExtras(id)))).toEqual(facts)
    expect(new Set(facts.map((f) => f.venue))).toEqual(new Set(['online', 'offline']))
    expect(new Set(facts.map((f) => f.segment))).toEqual(new Set(['b2b', 'b2c']))
    expect(new Set(facts.filter((f) => f.segment === 'b2c').map((f) => f.price_cents))).toEqual(
      new Set([0, 10_000, 20_000, 30_000]),
    )
    expect(new Set(facts.filter((f) => f.segment === 'b2b').map((f) => f.price_cents))).toEqual(
      new Set([50_000]),
    )
    expect(facts.every((f) => f.currency === 'uah' && f.finance_visible)).toBe(true)
  })

  it('pages the reviews of a practice, newest first and all after it ended', async () => {
    const id = IDS.find((candidate) => demoReviewCount(candidate) >= 5) as string
    const total = demoReviewCount(id)

    const first = await getAdminPracticeReviews(id, 3, 0)
    const rest = await getAdminPracticeReviews(id, 100, 3)

    expect(first).toMatchObject({ total, limit: 3, offset: 0 })
    expect(first.items).toHaveLength(3)
    expect(rest.items).toHaveLength(total - 3)
    const moments = [...first.items, ...rest.items].map((r) => Date.parse(r.created_at))
    expect(moments).toEqual([...moments].sort((a, b) => b - a))
    expect(Math.min(...moments)).toBeGreaterThan(Date.parse('2026-03-02T08:00:00Z'))
    expect(adminApi.getAdminPracticeDetail).toHaveBeenCalledWith(id)
  })

  it('has practices without a review', async () => {
    const id = IDS.find((candidate) => demoReviewCount(candidate) === 0) as string

    expect(await getAdminPracticeReviews(id, 20, 0)).toMatchObject({ items: [], total: 0 })
  })
})
