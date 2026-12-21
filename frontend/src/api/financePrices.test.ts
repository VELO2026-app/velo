// =============================================================================
// VELO Frontend -- the data layer of prices (FE-356) and its demo
// =============================================================================
//
// A normal build asks the API for prices and rates (BE-246): the table below
// pins the request each function sends against the backend's router
// (backend/app/modules/admin/finance/router.py), because the screens mock this
// module whole and a wrong path or method would pass every screen test. Only a
// demo build answers with invented prices; companies and their requisites are
// the API's in every build (api/adminCompanies.test.ts; until BE-365 the demo
// kept the requisites, and this file held that). The demo stands in for the
// backend, so what the screens rely on must hold in it: a new price keeps the
// values set before it, a past day is taken unless it is settled, a change is
// seen by every read, the refusals a screen words are the ones it answers
// with, and the price screen has the API's shape. That the demo chunk is absent from a built dist/ is the
// build matrix's check.
// =============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiResponseError, api } from '@/api/client'
import {
  getCompanyPrice,
  getFinancePrices,
  getMasterRate,
  getMasterRatesToday,
  setPrice,
  type PriceTarget,
} from '@/api/financePrices'

vi.mock('@/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/client')>()
  return { ...actual, api: { get: vi.fn(), post: vi.fn() } }
})

beforeEach(() => {
  vi.mocked(api.get).mockReset()
  vi.mocked(api.post).mockReset()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-11-20T12:00:00Z'))
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('prices and rates in a normal build', () => {
  const answer = { currency: 'uah', current: null, history: [] }
  const change = { amount_cents: 2_400_00, effective_from: '2026-12-10' }

  it('reads the price screen from the API and gives its answer as it is', async () => {
    const screen = { currency: 'uah', masters_without_rate: 2 }
    vi.mocked(api.get).mockResolvedValue(screen)

    await expect(getFinancePrices()).resolves.toBe(screen)

    expect(vi.mocked(api.get).mock.calls).toEqual([['/api/v1/admin/finance/prices']])
  })

  it("reads one master's rate and one company's price by their ids", async () => {
    vi.mocked(api.get).mockResolvedValue(answer)

    await expect(getMasterRate('m1')).resolves.toBe(answer)
    await expect(getCompanyPrice('c1')).resolves.toBe(answer)

    expect(vi.mocked(api.get).mock.calls).toEqual([
      ['/api/v1/admin/finance/masters/m1/rate'],
      ['/api/v1/admin/finance/companies/c1/price'],
    ])
  })

  it("reads the rates holding today: the default and each master's own", async () => {
    const period = (cents: number) => ({
      amount_cents: cents,
      effective_from: '2026-11-01',
      effective_to: null,
      changed_by_name: 'Admin A',
    })
    vi.mocked(api.get).mockImplementation(async (url: string) => {
      if (url.endsWith('/prices'))
        return { currency: 'uah', default_master_rate: { current: period(1_000_00) } }
      if (url.includes('/m1/')) return { ...answer, current: period(1_500_00) }
      return answer
    })

    await expect(getMasterRatesToday(['m1', 'm2'])).resolves.toEqual({
      currency: 'uah',
      defaultRate: period(1_000_00),
      own: { m1: period(1_500_00), m2: null },
    })
    expect(vi.mocked(api.get).mock.calls.map(([url]) => url)).toEqual([
      '/api/v1/admin/finance/prices',
      '/api/v1/admin/finance/masters/m1/rate',
      '/api/v1/admin/finance/masters/m2/rate',
    ])
  })

  it('fails the rates as a whole when one master is not found', async () => {
    vi.mocked(api.get).mockImplementation(async (url: string) => {
      if (url.includes('/m2/')) throw new ApiResponseError(404, 'Master not found')
      return { ...answer, default_master_rate: { current: null } }
    })

    await expect(getMasterRatesToday(['m1', 'm2'])).rejects.toBeInstanceOf(ApiResponseError)
  })

  it.each([
    [{ kind: 'default_practice_price' }, '/api/v1/admin/finance/prices/default-practice-price'],
    [{ kind: 'default_master_rate' }, '/api/v1/admin/finance/prices/default-master-rate'],
    [{ kind: 'master', id: 'm1' }, '/api/v1/admin/finance/masters/m1/rate'],
    [{ kind: 'company', id: 'c1' }, '/api/v1/admin/finance/companies/c1/price'],
  ] as [PriceTarget, string][])(
    'posts a change of %o to %s with the value and the day',
    async (target, url) => {
      vi.mocked(api.post).mockResolvedValue(answer)

      await expect(setPrice(target, change)).resolves.toBe(answer)

      expect(vi.mocked(api.post).mock.calls).toEqual([[url, change]])
    },
  )

  it('does not let an id change the route it is put into', async () => {
    vi.mocked(api.get).mockResolvedValue(answer)

    await expect(getMasterRate('a/b')).rejects.toThrow('unsafe path segment')
    await expect(setPrice({ kind: 'company', id: '..' }, change)).rejects.toThrow(
      'unsafe path segment',
    )
    expect(api.get).not.toHaveBeenCalled()
    expect(api.post).not.toHaveBeenCalled()
    await getCompanyPrice('a?b')
    expect(vi.mocked(api.get).mock.calls).toEqual([['/api/v1/admin/finance/companies/a%3Fb/price']])
  })

  it('lets a refusal of the API reach the screen unchanged', async () => {
    const refusal = new ApiResponseError(409, 'closed', 'price_period_closed')
    vi.mocked(api.post).mockRejectedValue(refusal)

    await expect(setPrice({ kind: 'master', id: 'm1' }, change)).rejects.toBe(refusal)
  })
})

describe('the demo', () => {
  beforeEach(() => {
    vi.stubGlobal('__FINANCE_DEMO__', true)
  })

  it('starts a new period and closes the previous one the day before', async () => {
    const before = await getMasterRate('m_history')
    const [latest, ...older] = before.history

    const after = await setPrice(
      { kind: 'master', id: 'm_history' },
      { amount_cents: 1234_00, effective_from: '2026-11-20' },
    )

    expect(after.current).toMatchObject({ amount_cents: 1234_00, effective_from: '2026-11-20' })
    expect(after.history).toHaveLength(before.history.length + 1)
    expect(after.history[1]).toEqual({ ...latest, effective_to: '2026-11-19' })
    expect(after.history.slice(2)).toEqual(older)
  })

  it('keeps today at the old value when the new one starts later', async () => {
    const before = await getMasterRate('m_later')

    const after = await setPrice(
      { kind: 'master', id: 'm_later' },
      { amount_cents: 5_00, effective_from: '2027-01-01' },
    )

    expect(after.current?.amount_cents).toBe(before.current?.amount_cents)
    expect(after.history[0]?.amount_cents).toBe(5_00)
  })

  it('takes a day before a value already set, which then holds until that one', async () => {
    const target = { kind: 'master', id: 'm_back' } as const
    await setPrice(target, { amount_cents: 20_00, effective_from: '2026-12-01' })

    const after = await setPrice(target, { amount_cents: 10_00, effective_from: '2026-11-05' })

    expect(
      after.history.slice(0, 3).map((p) => [p.amount_cents, p.effective_from, p.effective_to]),
    ).toEqual([
      [20_00, '2026-12-01', null],
      [10_00, '2026-11-05', '2026-11-30'],
      [100_000, '2026-06-01', '2026-11-04'],
    ])
    expect(after.current?.amount_cents).toBe(10_00)
  })

  it('corrects the value of a day set again', async () => {
    const target = { kind: 'master', id: 'm_typo' } as const
    const first = await setPrice(target, { amount_cents: 99_00, effective_from: '2026-11-20' })

    const after = await setPrice(target, { amount_cents: 9_00, effective_from: '2026-11-20' })

    expect(after.history).toHaveLength(first.history.length)
    expect(after.current).toMatchObject({ amount_cents: 9_00, effective_from: '2026-11-20' })
  })

  it.each([
    // Months before this one are paid out.
    [{ kind: 'master', id: 'm_paid' } as const, '2026-10-31', '2026-11-01'],
    // The latest issued invoice of this company ends on the 15th.
    [{ kind: 'company', id: 'demo-company-3' } as const, '2026-11-15', '2026-11-16'],
    // This one still waits for the first half of November.
    [{ kind: 'company', id: 'demo-company-1' } as const, '2026-10-31', '2026-11-01'],
  ])('refuses a settled day of %o and takes the next one', async (target, settled, open) => {
    const read = () =>
      target.kind === 'master' ? getMasterRate(target.id) : getCompanyPrice(target.id)
    const before = await read()

    await expect(
      setPrice(target, { amount_cents: 1, effective_from: settled }),
    ).rejects.toMatchObject({ status: 409, code: 'price_period_closed' })
    expect(await read()).toEqual(before)

    await expect(
      setPrice(target, { amount_cents: 1, effective_from: open }),
    ).resolves.toMatchObject({ current: { amount_cents: 1 } })
  })

  it('takes any day for a private consultation', async () => {
    const after = await setPrice(
      { kind: 'default_practice_price' },
      { amount_cents: 1_00, effective_from: '2020-01-01' },
    )

    expect(after.history.at(-1)).toMatchObject({ amount_cents: 1_00, effective_from: '2020-01-01' })
  })

  it('shows a company price wherever the company is priced', async () => {
    const [company] = (await getFinancePrices()).companies
    if (!company) throw new Error('no demo company')

    await setPrice(
      { kind: 'company', id: company.company_id },
      { amount_cents: 77_00, effective_from: '2026-11-20' },
    )

    expect((await getCompanyPrice(company.company_id)).current?.amount_cents).toBe(77_00)
    const listed = (await getFinancePrices()).companies.find(
      (c) => c.company_id === company.company_id,
    )
    expect(listed?.current?.amount_cents).toBe(77_00)
  })

  it('answers the price screen in the shape of the API, with no billing rule', async () => {
    const screen = await getFinancePrices()

    expect(Object.keys(screen).sort()).toEqual([
      'companies',
      'currency',
      'default_master_rate',
      'default_practice_price',
      'masters_without_rate',
      'rate_distribution',
    ])
    expect(screen.masters_without_rate).toBeGreaterThan(0)
  })
})
