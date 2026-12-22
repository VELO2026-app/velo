// =============================================================================
// VELO Frontend -- schools, companies, their employees and money on the API (FE-357)
// =============================================================================
//
// What the console asks of the backend for a company: the table of schools (a
// company is a closed school), the card, the change of the type, the employees,
// the session limit, the price and the invoices of the latest half-months, and
// the requisites (BE-365). The seam mocked is @/api/client; the demo of the
// prices is api/financePrices.test.ts. The risk closed here is the one the screen tests
// cannot see (they mock @/api/adminCompanies): a wrong URL or body, or a
// mapping of the API's answer to what the screens read.
// =============================================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiResponseError, api } from '@/api/client'
import {
  bindCompanyEmployee,
  changeCompanyInvite,
  excludeCompanyEmployee,
  getCompanyEmployees,
  getCompanyInvite,
  getCompanyInvoiceHistory,
  getCompanyLimitUsage,
  getCompanySessionLimit,
  getConsoleSchool,
  getConsoleSchoolCounts,
  getConsoleSchools,
  setCompanyEmployeeNote,
  setCompanySessionLimit,
  updateConsoleSchool,
} from '@/api/adminCompanies'
import { getCompanyPrice, setPrice } from '@/api/financePrices'
import type {
  AdminSchoolListItem,
  CompanyInvoiceDetail,
  FinancePricesResponse,
  SessionLimitUsageResponse,
} from '@/api/types'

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
    curator: { user_id: `u-${id}`, display_name: `Curator ${id}`, telegram_username: null },
    masters_count: 2,
    students_count: 30,
    is_active: true,
    is_closed: false,
    created_at: '2026-11-01T00:00:00Z',
    contact_email: null,
    contract_number: null,
    contract_date: null,
    ...over,
  }
}

const PRICES: FinancePricesResponse = {
  currency: 'UAH',
  default_practice_price: { currency: 'UAH', today: '2026-12-14', current: null, history: [] },
  default_master_rate: { currency: 'UAH', today: '2026-12-14', current: null, history: [] },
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

/** The schools list answers this page; the prices answer the table above. */
function serve(items: AdminSchoolListItem[], total = items.length): void {
  vi.mocked(api.get).mockImplementation(async (url: string) =>
    url === '/api/v1/admin/finance/prices' ? PRICES : { items, total, limit: 20, offset: 0 },
  )
}

const asked = (): string[] => vi.mocked(api.get).mock.calls.map(([url]) => url)

const FIRST_PAGE = { limit: 20, offset: 0 }

beforeEach(() => {
  vi.mocked(api.get).mockReset()
  vi.mocked(api.post).mockReset()
  vi.mocked(api.patch).mockReset()
  vi.mocked(api.put).mockReset()
  vi.mocked(api.delete).mockReset()
})

describe('the table of schools and companies', () => {
  const curator = { user_id: 'u1', display_name: 'Anna Hr', telegram_username: 'anna_hr' }
  const items = [
    school('c1', { is_closed: true, curator }),
    school('c2', { is_closed: true, is_active: false }),
    school('s3'),
  ]

  it('takes a closed school for a company and prices only the companies', async () => {
    serve(items, 41)

    const list = await getConsoleSchools(FIRST_PAGE)

    expect(list.items.map((s) => [s.id, s.kind, s.session_price_cents])).toEqual([
      ['c1', 'company', 4_500],
      ['c2', 'company', null],
      ['s3', 'school', null],
    ])
    expect(list.items[0]).toMatchObject({
      curator,
      masters_count: 2,
      students_count: 30,
      is_active: true,
    })
    expect(list.total).toBe(41)
    expect(list.currency).toBe('UAH')
  })

  it('asks the server to search, filter and page', async () => {
    serve(items)

    await getConsoleSchools({
      search: ' anna ',
      kind: 'company',
      is_active: false,
      limit: 20,
      offset: 40,
    })

    expect(asked()).toContain(
      '/api/v1/admin/schools?search=anna&kind=company&is_active=false&limit=20&offset=40',
    )
  })

  it('sends no search of blanks, and none longer than the API takes', async () => {
    serve(items)

    await getConsoleSchools({ ...FIRST_PAGE, search: '   ' })
    await getConsoleSchools({ ...FIRST_PAGE, search: 'x'.repeat(120) })

    expect(asked()).toContain('/api/v1/admin/schools?limit=20&offset=0')
    expect(asked()).toContain(`/api/v1/admin/schools?search=${'x'.repeat(100)}&limit=20&offset=0`)
  })

  it("takes each tab's number from the total of a one-row request", async () => {
    vi.mocked(api.get).mockImplementation(async (url: string) => {
      const query = new URLSearchParams(url.split('?')[1])
      if (query.get('kind') === 'school') return { items: [], total: 7 }
      if (query.get('kind') === 'company') return { items: [], total: 2 }
      return { items: [], total: query.get('is_active') === 'false' ? 1 : 9 }
    })

    expect(await getConsoleSchoolCounts()).toEqual({ all: 9, school: 7, company: 2, frozen: 1 })
    expect(asked()).toEqual([
      '/api/v1/admin/schools?limit=1&offset=0',
      '/api/v1/admin/schools?kind=school&limit=1&offset=0',
      '/api/v1/admin/schools?kind=company&limit=1&offset=0',
      '/api/v1/admin/schools?is_active=false&limit=1&offset=0',
    ])
  })

  it('fails as a whole when the schools cannot be read', async () => {
    vi.mocked(api.get).mockRejectedValue(new Error('down'))

    await expect(getConsoleSchools(FIRST_PAGE)).rejects.toThrow('down')
  })
})

describe('the card of a school or company', () => {
  // Until BE-365 a normal build read no requisites (no endpoint kept them) and
  // this test said nulls, rightly; the card now reads what the API keeps.
  it('is read by its id, with the requisites the API keeps', async () => {
    vi.mocked(api.get).mockResolvedValue(
      school('c1', {
        is_closed: true,
        contact_email: 'hr@acme.test',
        contract_number: '14/2026',
        contract_date: '2026-06-01',
      }),
    )

    const card = await getConsoleSchool('c1')

    expect(asked()).toEqual(['/api/v1/admin/schools/c1'])
    expect(card).toMatchObject({
      id: 'c1',
      kind: 'company',
      students_count: 30,
      contact_email: 'hr@acme.test',
      contract_number: '14/2026',
      contract_date: '2026-06-01',
    })
  })

  it('has null requisites where none are written down', async () => {
    vi.mocked(api.get).mockResolvedValue(school('c1', { is_closed: true }))

    expect(await getConsoleSchool('c1')).toMatchObject({
      contact_email: null,
      contract_number: null,
      contract_date: null,
    })
  })

  it('lets the refusal of an unknown id reach the screen', async () => {
    const refusal = new ApiResponseError(404, 'School not found', 'school_not_found')
    vi.mocked(api.get).mockRejectedValue(refusal)

    await expect(getConsoleSchool('nope')).rejects.toBe(refusal)
  })
})

describe('the change of the type', () => {
  it('closes a school and says how many bookings its students keep outside', async () => {
    vi.mocked(api.patch).mockResolvedValue({
      school: school('c1', { is_closed: true }),
      bookings_outside: 3,
    })

    const card = await updateConsoleSchool('c1', { kind: 'company' })

    expect(api.patch).toHaveBeenCalledWith('/api/v1/admin/schools/c1', { is_closed: true })
    expect(card).toMatchObject({ kind: 'company', bookings_outside: 3 })
    expect(api.get).not.toHaveBeenCalled()
  })

  it('opens a company again', async () => {
    vi.mocked(api.patch).mockResolvedValue({
      school: school('c1', { is_closed: false }),
      bookings_outside: 0,
    })

    const card = await updateConsoleSchool('c1', { kind: 'school' })

    expect(api.patch).toHaveBeenCalledWith('/api/v1/admin/schools/c1', { is_closed: false })
    expect(card).toMatchObject({ kind: 'school' })
  })
})

// Until BE-365 the requisites had no endpoint: a normal build refused to write
// them and sent nothing, and the test said so, rightly. They are a PUT now.
describe('the requisites', () => {
  const requisites = {
    contact_email: 'hr@acme.test',
    contract_number: '14/2026',
    contract_date: '2026-06-01',
  }

  it('are written all three at once, and the card is the answer', async () => {
    vi.mocked(api.put).mockResolvedValue(school('c1', { is_closed: true, ...requisites }))

    const card = await updateConsoleSchool('c1', requisites)

    expect(api.put).toHaveBeenCalledWith('/api/v1/admin/schools/c1/requisites', requisites)
    expect(card).toMatchObject({ kind: 'company', ...requisites })
    expect(api.patch).not.toHaveBeenCalled()
    expect(api.get).not.toHaveBeenCalled()
  })

  it('are cleared by nulls', async () => {
    const none = { contact_email: null, contract_number: null, contract_date: null }
    vi.mocked(api.put).mockResolvedValue(school('c1', { is_closed: true }))

    expect(await updateConsoleSchool('c1', none)).toMatchObject(none)
    expect(api.put).toHaveBeenCalledWith('/api/v1/admin/schools/c1/requisites', none)
  })

  it('let the refusal of an address reach the screen', async () => {
    const refusal = new ApiResponseError(422, 'This is not an email address.', 'address_invalid')
    vi.mocked(api.put).mockRejectedValue(refusal)

    await expect(updateConsoleSchool('c1', requisites)).rejects.toBe(refusal)
  })
})

describe("a company's employees", () => {
  it('are searched, filtered and paged by the server', async () => {
    vi.mocked(api.get).mockResolvedValue({ items: [], total: 0 })

    await getCompanyEmployees('c1', { limit: 20, offset: 0 })
    await getCompanyEmployees('c1', { search: ' an ', status: 'excluded', limit: 20, offset: 20 })

    expect(asked()).toEqual([
      '/api/v1/admin/schools/c1/employees?limit=20&offset=0',
      '/api/v1/admin/schools/c1/employees?search=an&status=excluded&limit=20&offset=20',
    ])
  })

  it('are bound by an email, and the answer says what happened', async () => {
    const answer = { employee: { user_id: 'u1' }, outcome: 'restored' }
    vi.mocked(api.post).mockResolvedValue(answer)

    expect(await bindCompanyEmployee('c1', 'a@b.test')).toBe(answer)

    expect(api.post).toHaveBeenCalledWith('/api/v1/admin/schools/c1/employees', {
      email: 'a@b.test',
    })
  })

  it('are excluded by their id', async () => {
    vi.mocked(api.delete).mockResolvedValue(undefined)

    await excludeCompanyEmployee('c1', 'u1')

    expect(api.delete).toHaveBeenCalledWith('/api/v1/admin/schools/c1/employees/u1')
  })

  it("take the admins' note, null erasing it, and answer with the person's row", async () => {
    const row = { user_id: 'u1', note: 'A note' }
    vi.mocked(api.put).mockResolvedValue(row)

    expect(await setCompanyEmployeeNote('c1', 'u1', 'A note')).toBe(row)
    await setCompanyEmployeeNote('c1', 'u1', null)

    expect(vi.mocked(api.put).mock.calls).toEqual([
      ['/api/v1/admin/schools/c1/employees/u1/note', { note: 'A note' }],
      ['/api/v1/admin/schools/c1/employees/u1/note', { note: null }],
    ])
  })

  it('cannot be reached by an id that is not one segment', async () => {
    await expect(async () => excludeCompanyEmployee('c1', '../u1')).rejects.toThrow(
      'unsafe path segment',
    )

    expect(api.delete).not.toHaveBeenCalled()
  })
})

/** The limit answer for the page asked: `count` employees under a limit, or none set. */
function serveLimit(count: number, sessionLimit: number | null): void {
  const all = Array.from({ length: count }, (_, i) => ({
    user_id: `u${i}`,
    display_name: `Person ${i}`,
    is_student: true,
    used: sessionLimit === null ? null : 1,
    remaining: sessionLimit === null ? null : sessionLimit - 1,
  }))
  vi.mocked(api.get).mockImplementation(async (url: string) => {
    const query = new URLSearchParams(url.split('?')[1])
    const limit = Number(query.get('limit'))
    const offset = Number(query.get('offset'))
    const answer: SessionLimitUsageResponse = {
      school_id: 'c1',
      session_limit: sessionLimit,
      period: sessionLimit === null ? null : 'month',
      period_start: sessionLimit === null ? null : '2026-12-01',
      period_end: sessionLimit === null ? null : '2026-12-31',
      employees: { items: all.slice(offset, offset + limit), total: all.length, limit, offset },
    }
    return answer
  })
}

describe("a company's session limit", () => {
  it('is read with a page of one employee', async () => {
    serveLimit(3, 4)

    expect(await getCompanySessionLimit('c1')).toMatchObject({ session_limit: 4, period: 'month' })
    expect(asked()).toEqual(['/api/v1/admin/schools/c1/session-limit?limit=1&offset=0'])
  })

  it('reads every page of its use: the API takes no list of ids', async () => {
    serveLimit(230, 4)

    const usage = await getCompanyLimitUsage('c1')

    expect(usage.employees).toHaveLength(230)
    expect(usage.employees.at(-1)).toMatchObject({ user_id: 'u229', remaining: 3 })
    expect(asked()).toEqual([
      '/api/v1/admin/schools/c1/session-limit?limit=100&offset=0',
      '/api/v1/admin/schools/c1/session-limit?limit=100&offset=100',
      '/api/v1/admin/schools/c1/session-limit?limit=100&offset=200',
    ])
  })

  it('asks once and lists nobody when there is no limit', async () => {
    serveLimit(230, null)

    const usage = await getCompanyLimitUsage('c1')

    expect(usage).toMatchObject({ session_limit: null, employees: [] })
    expect(asked()).toHaveLength(1)
  })

  it('is set and removed with both values', async () => {
    vi.mocked(api.put).mockResolvedValue({ school_id: 'c1', session_limit: 3, period: 'year' })

    await setCompanySessionLimit('c1', { session_limit: 3, period: 'year' })
    await setCompanySessionLimit('c1', { session_limit: null, period: null })

    expect(vi.mocked(api.put).mock.calls).toEqual([
      ['/api/v1/admin/schools/c1/session-limit', { session_limit: 3, period: 'year' }],
      ['/api/v1/admin/schools/c1/session-limit', { session_limit: null, period: null }],
    ])
  })
})

/** Prices answer `today`; each half-month answers its invoice, with what `over` says. */
function serveInvoices(
  today: string,
  over: Record<string, Partial<CompanyInvoiceDetail>> = {},
): void {
  vi.mocked(api.get).mockImplementation(async (url: string) => {
    if (url.endsWith('/price')) return { currency: 'UAH', today, current: null, history: [] }
    const query = new URLSearchParams(url.split('?')[1])
    const month = query.get('month') ?? ''
    const half = Number(query.get('half'))
    return {
      month,
      half,
      sessions: 0,
      events: 0,
      status: 'open',
      ...over[`${month}-${half}`],
    }
  })
}

const halves = (): string[] =>
  asked()
    .filter((url) => url.includes('/invoices/'))
    .map((url) => url.slice(url.indexOf('?') + 1))

describe("a company's invoices of the latest halves", () => {
  it("asks six half-months back from the instance's today", async () => {
    serveInvoices('2027-01-16')

    await getCompanyInvoiceHistory('c1')

    expect(asked()[0]).toBe('/api/v1/admin/finance/companies/c1/price')
    expect(asked()[1]).toBe('/api/v1/admin/finance/invoices/c1?month=2027-01&half=2')
    expect(halves()).toEqual([
      'month=2027-01&half=2',
      'month=2027-01&half=1',
      'month=2026-12&half=2',
      'month=2026-12&half=1',
      'month=2026-11&half=2',
      'month=2026-11&half=1',
    ])
  })

  it('starts from the first half on the 15th', async () => {
    serveInvoices('2026-12-15')

    await getCompanyInvoiceHistory('c1')

    expect(halves()[0]).toBe('month=2026-12&half=1')
  })

  it('keeps the halves with sessions, with events alone, and the issued ones', async () => {
    serveInvoices('2026-12-14', {
      '2026-12-1': { sessions: 3 },
      '2026-11-2': { events: 1, price_state: 'events' },
      '2026-10-1': { status: 'issued' },
    })

    const history = await getCompanyInvoiceHistory('c1')

    expect(history.currency).toBe('UAH')
    expect(history.items.map((item) => `${item.month}-${item.half}`)).toEqual([
      '2026-12-1',
      '2026-11-2',
      '2026-10-1',
    ])
  })

  it('has none in a demo build, whose invented invoices are of other companies', async () => {
    vi.stubGlobal('__FINANCE_DEMO__', true)

    const history = await getCompanyInvoiceHistory('c1')

    expect(history.items).toEqual([])
    expect(asked()).toEqual([])
    vi.unstubAllGlobals()
  })

  it('fails as a whole when one half cannot be read', async () => {
    serveInvoices('2026-12-14')
    const working = vi.mocked(api.get).getMockImplementation()
    vi.mocked(api.get).mockImplementation(async (url: string) => {
      if (url.includes('month=2026-11')) throw new Error('down')
      return working?.(url)
    })

    await expect(getCompanyInvoiceHistory('c1')).rejects.toThrow('down')
  })
})

describe("a company's invite link", () => {
  it.each([
    ['is got', getCompanyInvite, '/api/v1/admin/schools/c1/invite'],
    ['is changed', changeCompanyInvite, '/api/v1/admin/schools/c1/invite/rotate'],
  ])('%s by a POST of its own', async (_what, call, url) => {
    vi.mocked(api.post).mockResolvedValue({ invite_url: 'https://api.test/i/school__a' })

    expect(await call('c1')).toBe('https://api.test/i/school__a')
    expect(vi.mocked(api.post).mock.calls).toEqual([[url]])
  })
})

describe("a company's price", () => {
  const PRICED = { currency: 'UAH', today: '2026-12-14', current: null, history: [] }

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

  it('does not take an id that is not one segment', async () => {
    await expect(getCompanyPrice('../x')).rejects.toThrow()

    expect(api.get).not.toHaveBeenCalled()
  })
})
