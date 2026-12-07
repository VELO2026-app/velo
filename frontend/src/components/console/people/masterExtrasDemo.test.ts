// =============================================================================
// VELO Frontend -- the invented figures of a master (FE-369)
// =============================================================================
//
// The rules the demo holds in the server's place: who has sessions and a rate,
// when a month is paid, which actions are about money, which link can be
// revoked. What the screens do with the answers is tested on the screens.
// =============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { __resetAdminDemoForTest } from '@/components/console/settings/adminAccessDemo'
import {
  __resetMasterExtrasDemoForTest,
  demoMasterHistory,
  demoMasterInvites,
  demoMasterMoney,
  demoMasterRates,
  demoMasterSessions,
  demoRevokeInvite,
} from '@/components/console/people/masterExtrasDemo'

const master = (status: string) => ({ id: 'm1', master_status: status })

beforeEach(() => {
  sessionStorage.clear()
  __resetAdminDemoForTest()
  __resetMasterExtrasDemoForTest()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('who has sessions and a rate', () => {
  it.each([
    ['verified', 'some', 'some', true],
    ['suspended', 'zero', 'some', false],
    ['pending', 'none', 'none', false],
    ['rejected', 'none', 'none', false],
  ])('answers for a %s master', (status, now, before, rated) => {
    const read = (n: number | null | undefined) => (n === null ? 'none' : n === 0 ? 'zero' : 'some')
    const { items } = demoMasterSessions([master(status)])

    expect(read(items.m1?.current)).toBe(now)
    expect(read(items.m1?.previous)).toBe(before)
    expect(demoMasterRates([master(status)]).items.m1 !== null).toBe(rated)
  })
})

describe('the money of a master', () => {
  it('accrues sessions by the rate and sums what was paid', () => {
    vi.useFakeTimers({ now: new Date('2026-12-08T12:00:00Z') })
    const money = demoMasterMoney(master('verified'))

    expect(money.months.map((m) => m.month)).toEqual([
      '2026-12',
      '2026-11',
      '2026-10',
      '2026-09',
      '2026-08',
      '2026-07',
    ])
    for (const m of money.months) expect(m.accrued_cents).toBe(m.sessions * (m.rate_cents ?? 0))
    // This month is not paid yet; each earlier one on the 2nd of the next.
    expect(money.payouts.map((p) => [p.month, p.paid_on])).toEqual([
      ['2026-11', '2026-12-02'],
      ['2026-10', '2026-11-02'],
      ['2026-09', '2026-10-02'],
      ['2026-08', '2026-09-02'],
      ['2026-07', '2026-08-02'],
    ])
    expect(money.paid_total_cents).toBe(
      money.months.slice(1).reduce((sum, m) => sum + m.accrued_cents, 0),
    )
  })

  it('does not call a month paid before the day it is paid on', () => {
    vi.useFakeTimers({ now: new Date('2026-12-01T12:00:00Z') })

    expect(demoMasterMoney(master('verified')).payouts[0]?.month).toBe('2026-10')
  })

  it('is empty for an application that was never admitted', () => {
    const money = demoMasterMoney(master('pending'))

    expect([money.months, money.payouts, money.paid_total_cents]).toEqual([[], [], 0])
  })
})

describe('the history of a master', () => {
  const read = (status: string, money: boolean) =>
    demoMasterHistory({ ...master(status), name: 'Anna' }, money, 20, 0)

  it('leaves the actions about money out when they are not asked for', () => {
    expect(read('verified', false).items.map((e) => e.action)).toEqual(['profile_verified'])
    expect(read('verified', true).items.some((e) => e.module === 'finance')).toBe(true)
  })

  it('is empty for an application that was never admitted', () => {
    expect(read('pending', true)).toEqual({ items: [], total: 0 })
  })
})

describe('revoking a link', () => {
  const first = () => demoMasterInvites(20, 0).items

  it('closes an unused one, once', () => {
    const open = first().find((i) => i.used_at === null && i.revoked_at === null)

    expect(demoRevokeInvite(open?.id ?? '').revoked_at).not.toBeNull()
    expect(() => demoRevokeInvite(open?.id ?? '')).toThrow('invite is closed')
  })

  it('refuses a used one and one that is not there', () => {
    const used = first().find((i) => i.used_at !== null)

    expect(() => demoRevokeInvite(used?.id ?? '')).toThrow('invite is closed')
    expect(() => demoRevokeInvite('nothing')).toThrow('no such invite')
  })
})
