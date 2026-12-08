// =============================================================================
// VELO Frontend -- which month the money blocks of the dashboard report (FE-371)
// =============================================================================

import { describe, expect, it } from 'vitest'
import { DateTime } from 'luxon'
import { moneyMonth } from '@/components/console/overview/dashboardMoney'

// Tuesday 3 Nov 2026: the week began on Monday 2 Nov.
const NOW = DateTime.fromISO('2026-11-03T10:00:00Z', { zone: 'utc' })

describe('moneyMonth', () => {
  it.each([
    { name: 'this month', window: { period: 'month', offset: 0 }, month: '2026-11' },
    { name: 'a month back', window: { period: 'month', offset: -1 }, month: '2026-10' },
    { name: 'this week', window: { period: 'week', offset: 0 }, month: '2026-11' },
    // 26 Oct - 1 Nov: it ends in November.
    { name: 'a week across two months', window: { period: 'week', offset: -1 }, month: '2026-11' },
    { name: 'a week inside one month', window: { period: 'week', offset: -2 }, month: '2026-10' },
  ] as const)('$name is $month', ({ window, month }) => {
    expect(moneyMonth(window, NOW)).toBe(month)
  })

  it('keeps the current month for a current week that ends in the next one', () => {
    // Monday 30 Nov: its week ends on 6 Dec.
    const lastDay = DateTime.fromISO('2026-11-30T10:00:00Z', { zone: 'utc' })
    expect(moneyMonth({ period: 'week', offset: 0 }, lastDay)).toBe('2026-11')
  })
})
