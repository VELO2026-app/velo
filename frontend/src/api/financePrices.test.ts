// =============================================================================
// VELO Frontend -- the data layer of prices and companies (FE-356, FE-357)
// =============================================================================
//
// A normal build has no source of what the backend lacks (the prices of B2C
// and of masters, the requisites, the employees, the invoices); only a demo
// build answers, with invented ones. A company's price, the table and the type
// are real: api/adminCompanies.test.ts. The demo stands in for the backend, so
// what the screens rely on must hold in it: a new price keeps the values set
// before it, a past day is taken unless it is settled, a change is seen by every
// read, and the refusals a screen words are the ones it answers with. That the demo chunk is absent from a
// built dist/ is the build matrix's check.
// =============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  getCompanyPrice,
  getFinancePrices,
  getMasterRate,
  setBillableRule,
  setPrice,
} from '@/api/financePrices'
import {
  addCompanyEmployee,
  createCompany,
  getCompanyCandidates,
  getCompanyEmployees,
  getCompanyInvoiceHistory,
  getConsoleSchool,
  getConsoleSchools,
  removeCompanyEmployee,
  updateConsoleSchool,
  type CompanyDraft,
} from '@/api/adminCompanies'

const page = { limit: 50, offset: 0 }

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-11-20T12:00:00Z'))
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const draft = (name: string, curator: string): CompanyDraft => ({
  name,
  curator_user_id: curator,
  contact_email: null,
  contract_number: null,
  contract_date: null,
})

describe('prices and companies in a normal build', () => {
  it('have nothing to give and nothing to take', async () => {
    const change = { amount_cents: 1, effective_from: '2026-12-01' }
    const calls = [
      getFinancePrices(),
      getMasterRate('m1'),
      setPrice({ kind: 'b2c_consultation' }, change),
      setBillableRule({
        late_cancel_threshold_hours: 24,
        late_cancel_billable: true,
        no_show_billable: true,
        master_paid_late_cancel: true,
        master_paid_no_show: true,
      }),
      createCompany(draft('x', 'p1')),
      updateConsoleSchool('c1', { contact_email: 'a@b.test' }),
      getCompanyEmployees('c1', 20, 0),
      addCompanyEmployee('c1', 'p1'),
      removeCompanyEmployee('c1', 'p1'),
      getCompanyCandidates(),
      getCompanyInvoiceHistory('c1'),
    ]

    for (const call of calls) await expect(call).rejects.toThrow('no data source')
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
      { kind: 'b2c_consultation' },
      { amount_cents: 1_00, effective_from: '2020-01-01' },
    )

    expect(after.history.at(-1)).toMatchObject({ amount_cents: 1_00, effective_from: '2020-01-01' })
  })

  it('shows a company price wherever the company is shown', async () => {
    const [company] = (await getConsoleSchools({ ...page, kind: 'company' })).items
    if (!company) throw new Error('no demo company')

    await setPrice(
      { kind: 'company', id: company.id },
      { amount_cents: 77_00, effective_from: '2026-11-20' },
    )

    expect((await getConsoleSchool(company.id)).session_price_cents).toBe(77_00)
    expect((await getCompanyPrice(company.id)).current?.amount_cents).toBe(77_00)
    const listed = (await getFinancePrices()).companies.find((c) => c.company_id === company.id)
    expect(listed?.current?.amount_cents).toBe(77_00)
  })

  it('keeps the billing rule it was given', async () => {
    const { rule } = await getFinancePrices()

    await setBillableRule({ ...rule, late_cancel_threshold_hours: 6, no_show_billable: false })

    expect((await getFinancePrices()).rule).toEqual({
      ...rule,
      late_cancel_threshold_hours: 6,
      no_show_billable: false,
    })
  })

  it('filters the table by type, state and search, and counts the tabs apart from them', async () => {
    const all = await getConsoleSchools(page)
    const companies = await getConsoleSchools({ ...page, kind: 'company' })
    const frozen = await getConsoleSchools({ ...page, is_active: false })
    const name = all.items[0]?.name ?? ''
    const curator = all.items[1]?.curator.display_name ?? ''

    expect(companies.items.every((s) => s.kind === 'company')).toBe(true)
    expect(companies.total).toBe(all.counts.company)
    expect(frozen.items.map((s) => s.is_active)).toEqual([false])
    expect(companies.counts).toEqual(all.counts)
    expect((await getConsoleSchools({ ...page, search: name.toUpperCase() })).items[0]?.name).toBe(
      name,
    )
    expect((await getConsoleSchools({ ...page, search: curator })).total).toBe(1)
    expect((await getConsoleSchools({ limit: 2, offset: 2 })).items).toEqual(all.items.slice(2, 4))
  })

  it('writes a new company down once, and refuses a taken name', async () => {
    const [person] = await getCompanyCandidates()
    if (!person) throw new Error('no demo candidate')

    const made = await createCompany(draft('  Fresh Firm  ', person.user_id))

    expect(made).toMatchObject({ name: 'Fresh Firm', kind: 'company', employees_count: 0 })
    expect((await getConsoleSchools(page)).items[0]?.id).toBe(made.id)
    await expect(createCompany(draft('fresh firm', person.user_id))).rejects.toMatchObject({
      status: 409,
      code: 'name_taken',
    })
    await expect(createCompany(draft('Another', 'nobody'))).rejects.toMatchObject({ status: 404 })
  })

  it('changes what the patch names and leaves the rest', async () => {
    const [company] = (await getConsoleSchools({ ...page, kind: 'company' })).items
    if (!company) throw new Error('no demo company')
    const before = await getConsoleSchool(company.id)

    const after = await updateConsoleSchool(company.id, { contact_email: null })

    expect(after).toEqual({ ...before, contact_email: null })
    expect((await updateConsoleSchool(company.id, { kind: 'school' })).kind).toBe('school')
    await updateConsoleSchool(company.id, { kind: 'company' })
  })

  it('adds a person once and takes them out again', async () => {
    const [company] = (await getConsoleSchools({ ...page, kind: 'company' })).items
    const person = (await getCompanyCandidates())[1]
    if (!company || !person) throw new Error('no demo company or candidate')
    const before = await getCompanyEmployees(company.id, 100, 0)

    await addCompanyEmployee(company.id, person.user_id)

    expect((await getCompanyCandidates()).map((c) => c.user_id)).not.toContain(person.user_id)
    expect((await getCompanyEmployees(company.id, 1, 0)).items[0]?.user_id).toBe(person.user_id)
    await expect(addCompanyEmployee(company.id, person.user_id)).rejects.toMatchObject({
      status: 409,
    })
    await expect(addCompanyEmployee(company.id, 'nobody')).rejects.toMatchObject({ status: 404 })
    await removeCompanyEmployee(company.id, person.user_id)
    expect(await getCompanyEmployees(company.id, 100, 0)).toEqual(before)
    expect((await getCompanyCandidates()).map((c) => c.user_id)).toContain(person.user_id)
  })

  it('lists the invoices of one company, the latest first', async () => {
    const { items } = await getCompanyInvoiceHistory('demo-company-1')

    expect(items.length).toBeGreaterThan(0)
    const starts = items.map((item) => item.period_start)
    expect(starts).toEqual([...starts].sort().reverse())
  })

  it('answers 404 for a school it does not have', async () => {
    for (const call of [getConsoleSchool('nope'), getCompanyInvoiceHistory('nope')]) {
      await expect(call).rejects.toMatchObject({ status: 404 })
    }
  })
})
