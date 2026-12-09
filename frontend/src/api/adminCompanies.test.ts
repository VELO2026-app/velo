// =============================================================================
// VELO Frontend -- schools, companies and a company's price on the real API (FE-357)
// =============================================================================
//
// What a normal build asks of the backend: the table of schools (a company is
// a closed school), the card, the change of the type and the price of a
// company's session. The seam mocked is @/api/client; the demo is
// api/financePrices.test.ts. The risk closed here is the one the screen tests
// cannot see (they mock @/api/adminCompanies): a wrong URL, a body key, or a
// mapping of the API's school to the table's row.
// =============================================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiResponseError, api } from '@/api/client'
import { getConsoleSchool, getConsoleSchools, updateConsoleSchool } from '@/api/adminCompanies'
import { getCompanyPrice, setPrice } from '@/api/financePrices'
import type { AdminSchoolListItem, FinancePricesResponse } from '@/api/types'

vi.mock('@/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/client')>()
  return {
    ...actual,
    api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() },
  }
})

function school(id: string, over: Partial<AdminSchoolListItem> = {}): AdminSchoolListItem {
  return {
    id,
    name: `School ${id}`,
    curator: { user_id: `u-${id}`, display_name: `Curator ${id}` },
    masters_count: 2,
    students_count: 30,
    is_active: true,
    is_closed: false,
    created_at: '2026-11-01T00:00:00Z',
    ...over,
  }
}

const PRICES: FinancePricesResponse = {
  currency: 'UAH',
  b2c_consultation: { currency: 'UAH', current: null, history: [] },
  default_master_rate: { currency: 'UAH', current: null, history: [] },
  rate_distribution: [],
  masters_without_rate: 0,
  companies: [
    {
      company_id: 'c1',
      company_name: 'School c1',
      current: {
        amount_cents: 4_500,
        effective_from: '2026-12-01',
        effective_to: null,
        changed_by_name: 'Admin',
      },
    },
    { company_id: 'c2', company_name: 'School c2', current: null },
  ],
}

/** The schools the API answers in pages of its own limit and offset. */
function serve(all: AdminSchoolListItem[]): void {
  vi.mocked(api.get).mockImplementation(async (url: string) => {
    if (url === '/api/v1/admin/finance/prices') return PRICES
    const query = new URLSearchParams(url.split('?')[1])
    const limit = Number(query.get('limit'))
    const offset = Number(query.get('offset'))
    return { items: all.slice(offset, offset + limit), total: all.length, limit, offset }
  })
}

const FIRST_PAGE = { limit: 20, offset: 0 }

beforeEach(() => {
  vi.mocked(api.get).mockReset()
  vi.mocked(api.post).mockReset()
  vi.mocked(api.patch).mockReset()
})

describe('the table of schools and companies', () => {
  const all = [
    school('c1', { is_closed: true, curator: { user_id: 'u1', display_name: 'Anna Hr' } }),
    school('c2', { is_closed: true, is_active: false }),
    school('s3'),
    school('s4', { name: 'Yoga House' }),
  ]

  it('takes a closed school for a company and prices only the companies', async () => {
    serve(all)

    const list = await getConsoleSchools(FIRST_PAGE)

    expect(list.items.map((s) => [s.id, s.kind, s.session_price_cents])).toEqual([
      ['c1', 'company', 4_500],
      ['c2', 'company', null],
      ['s3', 'school', null],
      ['s4', 'school', null],
    ])
    expect(list.currency).toBe('UAH')
    expect(list.items[0]).toMatchObject({
      curator: { user_id: 'u1', display_name: 'Anna Hr', title: null },
      masters_count: 2,
      students_count: 30,
      is_active: true,
    })
  })

  it('counts every tab whatever is searched for, and filters the rest', async () => {
    serve(all)

    const companies = await getConsoleSchools({ ...FIRST_PAGE, kind: 'company' })
    const frozen = await getConsoleSchools({ ...FIRST_PAGE, is_active: false })
    const byName = await getConsoleSchools({ ...FIRST_PAGE, search: ' YOGA ' })
    const byCurator = await getConsoleSchools({ ...FIRST_PAGE, search: 'anna' })

    expect(companies.items.map((s) => s.id)).toEqual(['c1', 'c2'])
    expect(frozen.items.map((s) => s.id)).toEqual(['c2'])
    expect(byName.items.map((s) => s.id)).toEqual(['s4'])
    expect(byCurator.items.map((s) => s.id)).toEqual(['c1'])
    expect(byName.counts).toEqual({ all: 4, school: 2, company: 2, frozen: 1 })
    expect(byName.total).toBe(1)
  })

  it('pages the filtered rows and tells their total', async () => {
    serve(all)

    const page = await getConsoleSchools({ limit: 2, offset: 2 })

    expect(page.items.map((s) => s.id)).toEqual(['s3', 's4'])
    expect(page.total).toBe(4)
  })

  it('reads every page the API has, a hundred to a page', async () => {
    const many = Array.from({ length: 230 }, (_, i) => school(`x${i}`))
    serve(many)

    const list = await getConsoleSchools({ limit: 20, offset: 220 })

    expect(vi.mocked(api.get).mock.calls.map(([url]) => url)).toEqual(
      expect.arrayContaining([
        '/api/v1/admin/schools?limit=100&offset=0',
        '/api/v1/admin/schools?limit=100&offset=100',
        '/api/v1/admin/schools?limit=100&offset=200',
      ]),
    )
    expect(list.total).toBe(230)
    expect(list.items.map((s) => s.id)).toEqual(many.slice(220).map((s) => s.id))
  })

  it('fails as a whole when the schools cannot be read', async () => {
    vi.mocked(api.get).mockRejectedValue(new Error('down'))

    await expect(getConsoleSchools(FIRST_PAGE)).rejects.toThrow('down')
  })
})

describe('the card of a school or company', () => {
  it('has what the API knows and leaves the rest empty', async () => {
    serve([school('c1', { is_closed: true }), school('s2')])

    const card = await getConsoleSchool('c1')

    expect(card).toMatchObject({
      id: 'c1',
      kind: 'company',
      session_price_cents: 4_500,
      finance_visible: true,
      contact_email: null,
      contract_number: null,
      contract_date: null,
      employees_count: null,
      active_employees_count: null,
    })
  })

  it('answers an unknown id with a 404 the screen tells from a failure', async () => {
    serve([school('s2')])

    const error = await getConsoleSchool('nope').catch((e: unknown) => e)

    expect(error).toBeInstanceOf(ApiResponseError)
    expect((error as ApiResponseError).status).toBe(404)
  })
})

describe('the change of the type', () => {
  it('closes a school and says how many bookings its students keep outside', async () => {
    vi.mocked(api.get).mockResolvedValue(PRICES)
    vi.mocked(api.patch).mockResolvedValue({
      school: school('c1', { is_closed: true }),
      bookings_outside: 3,
    })

    const card = await updateConsoleSchool('c1', { kind: 'company' })

    expect(api.patch).toHaveBeenCalledWith('/api/v1/admin/schools/c1', { is_closed: true })
    expect(card).toMatchObject({ kind: 'company', session_price_cents: 4_500, bookings_outside: 3 })
  })

  it('opens a company again', async () => {
    vi.mocked(api.get).mockResolvedValue(PRICES)
    vi.mocked(api.patch).mockResolvedValue({
      school: school('c1', { is_closed: false }),
      bookings_outside: 0,
    })

    const card = await updateConsoleSchool('c1', { kind: 'school' })

    expect(api.patch).toHaveBeenCalledWith('/api/v1/admin/schools/c1', { is_closed: false })
    expect(card).toMatchObject({ kind: 'school', session_price_cents: null })
  })

  it('keeps the answer when the prices cannot be read after the change', async () => {
    vi.mocked(api.get).mockRejectedValue(new Error('down'))
    vi.mocked(api.patch).mockResolvedValue({
      school: school('c1', { is_closed: true }),
      bookings_outside: 3,
    })

    const card = await updateConsoleSchool('c1', { kind: 'company' })

    expect(card).toMatchObject({ kind: 'company', session_price_cents: null, bookings_outside: 3 })
  })

  it('has no source for the requisites yet, and sends nothing', async () => {
    await expect(updateConsoleSchool('c1', { contact_email: 'a@b.test' })).rejects.toThrow(
      'no data source',
    )

    expect(api.patch).not.toHaveBeenCalled()
  })
})

describe("a company's price", () => {
  const PRICED = { currency: 'UAH', current: null, history: [] }

  it('is read from its own address', async () => {
    vi.mocked(api.get).mockResolvedValue(PRICED)

    expect(await getCompanyPrice('c1')).toBe(PRICED)
    expect(api.get).toHaveBeenCalledWith('/api/v1/admin/finance/companies/c1/price')
  })

  it('is set from a day on with exactly the amount and the day', async () => {
    vi.mocked(api.post).mockResolvedValue(PRICED)

    const change = { amount_cents: 5_000, effective_from: '2026-12-15' }
    expect(await setPrice({ kind: 'company', id: 'c1' }, change)).toBe(PRICED)

    expect(api.post).toHaveBeenCalledWith('/api/v1/admin/finance/companies/c1/price', change)
  })

  it('has no source for the prices that have no endpoint yet', async () => {
    const change = { amount_cents: 5_000, effective_from: '2026-12-15' }

    await expect(setPrice({ kind: 'b2c_consultation' }, change)).rejects.toThrow('no data source')
    await expect(setPrice({ kind: 'master', id: 'm1' }, change)).rejects.toThrow('no data source')

    expect(api.post).not.toHaveBeenCalled()
  })

  it('does not take an id that is not one segment', async () => {
    await expect(getCompanyPrice('../x')).rejects.toThrow()

    expect(api.get).not.toHaveBeenCalled()
  })
})
