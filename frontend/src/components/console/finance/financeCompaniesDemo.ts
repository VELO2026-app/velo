// =============================================================================
// VELO Frontend -- invented prices, rates and companies (FE-356, FE-357)
// =============================================================================
//
// DEMO ONLY. Reached from api/financePrices.ts and api/adminCompanies.ts behind
// the __FINANCE_DEMO__ literal, so a normal build does not carry this file. It
// stands in for the backend: it owns the price history, the billing rule, the
// schools and companies with their people, and every change made to them, until
// the page reloads. Names, prices and the commission are invented; the companies
// and their prices are the ones of the invoice demo. A change here does not
// recount the invented invoices and reports.
// Delete this file when the API ships.
// =============================================================================

import { DateTime } from 'luxon'
import { t } from '@/locales'
import { ApiResponseError } from '@/api/client'
import type {
  CompanyDraft,
  CompanyEmployee,
  CompanyEmployeesPage,
  CompanyInvoiceHistory,
  CompanyInvoicePeriod,
  ConsoleSchoolDetail,
  ConsoleSchoolRow,
  ConsoleSchoolsList,
  ConsoleSchoolsQuery,
  PersonOption,
  SchoolKind,
  SchoolPatch,
} from '@/api/adminCompanies'
import type {
  BillableRule,
  FinancePrices,
  PriceChange,
  PricePeriod,
  PriceTarget,
  Priced,
} from '@/api/financePrices'
import { DEMO_MASTER_RATES } from '@/components/console/finance/financeAccrualsDemo'
import { DEMO_COMPANIES, demoInvoices } from '@/components/console/finance/financeInvoicesDemo'
import { DEMO_CURRENCY } from '@/components/console/finance/financeReportsDemo'

const AUTHOR = 'Olena Kovalchuk'

const isoDay = (date: DateTime): string => date.toFormat('yyyy-MM-dd')
const today = (): string => isoDay(DateTime.utc())
const refuse = (status: number, code: string): never => {
  throw new ApiResponseError(status, `companies demo: ${code}`, code)
}

// -- prices and rates ---------------------------------------------------------

/** A target's key to its periods, the latest first. */
const ledger = new Map<string, PricePeriod[]>()

const keyOf = (target: PriceTarget): string =>
  'id' in target ? `demo-price:${target.kind}:${target.id}` : `demo-price:${target.kind}`

/** Two periods: the value of the invented reports, and a lower one before it. */
function seededPeriods(amount: number, before: number): PricePeriod[] {
  // The reports cover six months at one price: the current one starts before them.
  const from = DateTime.utc().startOf('month').minus({ months: 5 })
  const period = (cents: number, first: DateTime, last: string | null): PricePeriod => ({
    amount_cents: cents * 100,
    effective_from: isoDay(first),
    effective_to: last,
    changed_by_name: AUTHOR,
  })
  return [
    period(amount, from, null),
    period(before, from.minus({ months: 12 }), isoDay(from.minus({ days: 1 }))),
  ]
}

function seedOf(target: PriceTarget): PricePeriod[] {
  if (target.kind === 'b2c_consultation') return seededPeriods(2400, 2200)
  if (target.kind === 'default_master_rate') return seededPeriods(900, 850)
  // Every master of the real list shows the same invented rate.
  if (target.kind === 'master') return seededPeriods(1000, 900)
  const company = DEMO_COMPANIES.find((c) => c.id === target.id)
  return company ? seededPeriods(company.price, company.price - 100) : []
}

function periodsOf(target: PriceTarget): PricePeriod[] {
  const key = keyOf(target)
  const held = ledger.get(key)
  if (held) return held
  const seeded = seedOf(target)
  ledger.set(key, seeded)
  return seeded
}

/** The value that holds today, with the whole history. */
export function demoPriced(target: PriceTarget): Priced {
  const periods = periodsOf(target)
  const current = periods.find((p) => p.effective_from <= today())
  return {
    currency: DEMO_CURRENCY,
    current: current ? { ...current } : null,
    history: periods.map((p) => ({ ...p })),
  }
}

/**
 * The last day the demo treats as settled for a target, empty for none: the end
 * of a company's latest issued invoice, or of the month before this one for a
 * master's rate. A private consultation has neither.
 */
function settledThrough(target: PriceTarget): string {
  if (target.kind === 'b2c_consultation') return ''
  if (target.kind === 'company') {
    const { items } = demoInvoiceHistory(target.id)
    return items.find((item) => item.status === 'issued')?.period_end ?? ''
  }
  return isoDay(DateTime.utc().startOf('month').minus({ days: 1 }))
}

const dayBefore = (day: string): string =>
  isoDay(DateTime.fromISO(day, { zone: 'utc' }).minus({ days: 1 }))

/**
 * A new value from a day on, a past day too; it holds until the next one
 * starts. The same day again corrects that value. A settled day is refused.
 */
export function demoSetPrice(target: PriceTarget, change: PriceChange): Priced {
  if (change.effective_from <= settledThrough(target)) refuse(409, 'price_period_closed')
  const periods = [
    { ...change, effective_to: null, changed_by_name: AUTHOR },
    ...periodsOf(target).filter((p) => p.effective_from !== change.effective_from),
  ].sort((a, b) => b.effective_from.localeCompare(a.effective_from))
  ledger.set(
    keyOf(target),
    periods.map((period, i) => {
      const next = periods[i - 1]
      return { ...period, effective_to: next ? dayBefore(next.effective_from) : null }
    }),
  )
  return demoPriced(target)
}

// -- the billing rule and the whole price screen ------------------------------

let rule: BillableRule = {
  late_cancel_threshold_hours: 24,
  late_cancel_billable: true,
  no_show_billable: true,
  master_paid_late_cancel: true,
  master_paid_no_show: true,
}

/** Replace the billing rule, for as long as the page lives. */
export function demoSetRule(next: BillableRule): BillableRule {
  rule = { ...next }
  return { ...rule }
}

/** Everything the price screen shows. */
export function demoPrices(): FinancePrices {
  const atRate = new Map<number, number>()
  for (const rate of DEMO_MASTER_RATES) atRate.set(rate, (atRate.get(rate) ?? 0) + 1)
  return {
    currency: DEMO_CURRENCY,
    b2c_consultation: demoPriced({ kind: 'b2c_consultation' }),
    default_master_rate: demoPriced({ kind: 'default_master_rate' }),
    rate_distribution: [...atRate]
      .sort(([a], [b]) => b - a)
      .map(([rate, masters]) => ({ rate_cents: rate * 100, masters })),
    companies: schools
      .filter((school) => school.kind === 'company')
      .map((school) => ({
        company_id: school.id,
        company_name: school.name,
        current: demoPriced({ kind: 'company', id: school.id }).current,
      })),
    rule: { ...rule },
    platform_commission_pct: 10,
  }
}

// -- schools, companies and their people --------------------------------------

interface DemoSchool {
  id: string
  name: string
  kind: SchoolKind
  curator: ConsoleSchoolRow['curator']
  masters: number
  /** Members of a school; a company counts its employees. */
  members: number
  active: boolean
  email: string | null
  contractNumber: string | null
  contractDate: string | null
  employees: CompanyEmployee[]
}

const FIRST = ['Pavlo', 'Iryna', 'Liliia', 'Oleh', 'Anna', 'Taras', 'Marta', 'Denys', 'Olena']
const LAST = ['Volkov', 'Zhukova', 'Karpova', 'Martynov', 'Sydorova', 'Bondar', 'Koval']
// Not in any company at the start: the people to add.
const SPARE = [
  'Sofiia Rudenko',
  'Yurii Savchenko',
  'Kateryna Moroz',
  'Bohdan Tkach',
  'Vira Honchar',
]

const candidates: readonly PersonOption[] = SPARE.map((name, i) => ({
  user_id: `demo-person-spare-${i + 1}`,
  display_name: name,
}))

function employees(company: number, count: number): CompanyEmployee[] {
  return Array.from({ length: count }, (_, i) => {
    const id = `${company}-${i + 1}`
    const first = FIRST[(i + company) % FIRST.length] ?? ''
    const last = LAST[(i * 3 + company) % LAST.length] ?? ''
    return {
      user_id: `demo-person-${id}`,
      display_name: `${first} ${last}`,
      email: `person${id}@example.com`,
      added_at: DateTime.utc().startOf('month').minus({ days: i }).toISO(),
    }
  })
}

/** Curator, masters and employees of the invoice demo's companies, in their order. */
const COMPANY_PEOPLE = [
  { curator: 'Iryna Somova', masters: 4, staff: 24 },
  { curator: 'Maksym Husiev', masters: 2, staff: 11 },
  { curator: 'Tetiana Lysenko', masters: 1, staff: 8 },
  { curator: 'Andrii Bilyk', masters: 3, staff: 14 },
]

function seededCompanies(): DemoSchool[] {
  return DEMO_COMPANIES.map((company, i) => {
    const people = COMPANY_PEOPLE[i] ?? { curator: '', masters: 0, staff: 0 }
    return {
      id: company.id,
      name: company.name,
      kind: 'company',
      curator: { user_id: `demo-person-hr-${i + 1}`, display_name: people.curator, title: 'HR' },
      masters: people.masters,
      members: 0,
      active: true,
      email: `hr${i + 1}@example.com`,
      contractNumber: `${i + 14}/2026`,
      contractDate: isoDay(DateTime.utc().startOf('month').minus({ months: 5 })),
      employees: employees(i + 1, people.staff),
    }
  })
}

function school(
  n: number,
  name: string,
  curator: string,
  masters: number,
  members: number,
  active = true,
): DemoSchool {
  return {
    id: `demo-school-${n}`,
    name,
    kind: 'school',
    curator: { user_id: `demo-person-curator-${n}`, display_name: curator, title: null },
    masters,
    members,
    active,
    email: null,
    contractNumber: null,
    contractDate: null,
    employees: [],
  }
}

function seededSchools(): DemoSchool[] {
  const companies = seededCompanies()
  const studios = [
    school(1, 'Quiet Room', 'Anna Lebedeva', 3, 214),
    school(2, 'Colour Studio', 'Svitlana Rybak', 1, 58),
    school(3, 'Harbour', 'Oleh Kim', 2, 41),
    school(4, 'Windward', 'Dmytro Hnatiuk', 0, 19, false),
  ]
  // One of each in turn, so both kinds are on the first screen.
  return companies.flatMap((company, i) => {
    const studio = studios[i]
    return studio ? [company, studio] : [company]
  })
}

const schools: DemoSchool[] = seededSchools()
let created = 0

const findSchool = (id: string): DemoSchool =>
  schools.find((s) => s.id === id) ?? refuse(404, 'not_found')

function rowOf(school: DemoSchool): ConsoleSchoolRow {
  const price =
    school.kind === 'company' ? demoPriced({ kind: 'company', id: school.id }).current : null
  return {
    id: school.id,
    name: school.name,
    kind: school.kind,
    // A curator without a part of their own is a master, written in the language read.
    curator: {
      ...school.curator,
      title: school.curator.title ?? t('console.companies.curatorMaster'),
    },
    masters_count: school.masters,
    students_count: school.kind === 'company' ? school.employees.length : school.members,
    session_price_cents: price?.amount_cents ?? null,
    is_active: school.active,
    created_at: DateTime.utc().startOf('month').minus({ months: 6 }).toISO(),
  }
}

/** One page of the table, filtered as asked; the tab counts ignore the filters. */
export function demoSchools(query: ConsoleSchoolsQuery): ConsoleSchoolsList {
  const needle = (query.search ?? '').trim().toLowerCase()
  const found = schools.filter(
    (s) =>
      (query.kind === undefined || s.kind === query.kind) &&
      (query.is_active === undefined || s.active === query.is_active) &&
      `${s.name}\n${s.curator.display_name}`.toLowerCase().includes(needle),
  )
  return {
    items: found.slice(query.offset, query.offset + query.limit).map(rowOf),
    total: found.length,
    currency: DEMO_CURRENCY,
    finance_visible: true,
    counts: {
      all: schools.length,
      school: schools.filter((s) => s.kind === 'school').length,
      company: schools.filter((s) => s.kind === 'company').length,
      frozen: schools.filter((s) => !s.active).length,
    },
  }
}

/** The card of one school or company. */
export function demoSchool(id: string): ConsoleSchoolDetail {
  const found = findSchool(id)
  return {
    ...rowOf(found),
    finance_visible: true,
    contact_email: found.email,
    contract_number: found.contractNumber,
    contract_date: found.contractDate,
    employees_count: found.employees.length,
    active_employees_count: Math.ceil(found.employees.length * 0.7),
  }
}

/** A new company at the top of the table, without employees and without a price. */
export function demoCreateCompany(draft: CompanyDraft): ConsoleSchoolDetail {
  const name = draft.name.trim()
  if (schools.some((s) => s.name.toLowerCase() === name.toLowerCase())) refuse(409, 'name_taken')
  const curator = candidates.find((c) => c.user_id === draft.curator_user_id)
  if (!curator) refuse(404, 'not_found')
  created += 1
  const id = `demo-company-new-${created}`
  schools.unshift({
    id,
    name,
    kind: 'company',
    curator: {
      user_id: draft.curator_user_id,
      display_name: curator?.display_name ?? '',
      title: 'HR',
    },
    masters: 0,
    members: 0,
    active: true,
    email: draft.contact_email,
    contractNumber: draft.contract_number,
    contractDate: draft.contract_date,
    employees: [],
  })
  return demoSchool(id)
}

/** Change the type or the requisites; a field left out stays. */
export function demoUpdateSchool(id: string, patch: SchoolPatch): ConsoleSchoolDetail {
  const found = findSchool(id)
  if (patch.kind !== undefined) found.kind = patch.kind
  if (patch.contact_email !== undefined) found.email = patch.contact_email
  if (patch.contract_number !== undefined) found.contractNumber = patch.contract_number
  if (patch.contract_date !== undefined) found.contractDate = patch.contract_date
  return demoSchool(id)
}

/** One page of a company's employees. */
export function demoEmployees(id: string, limit: number, offset: number): CompanyEmployeesPage {
  const all = findSchool(id).employees
  return { items: all.slice(offset, offset + limit).map((e) => ({ ...e })), total: all.length }
}

/** Add one of the spare people. */
export function demoAddEmployee(id: string, userId: string): CompanyEmployee {
  const found = findSchool(id)
  if (found.employees.some((e) => e.user_id === userId)) refuse(409, 'already_member')
  const person = candidates.find((c) => c.user_id === userId)
  if (!person) refuse(404, 'not_found')
  const employee: CompanyEmployee = {
    user_id: userId,
    display_name: person?.display_name ?? '',
    email: null,
    added_at: DateTime.utc().toISO(),
  }
  found.employees.unshift(employee)
  return { ...employee }
}

/** Take a person out; one who is not there changes nothing. */
export function demoRemoveEmployee(id: string, userId: string): void {
  const found = findSchool(id)
  found.employees = found.employees.filter((e) => e.user_id !== userId)
}

/** The people who can be made a curator or added: those in no company yet. */
export function demoCandidates(): PersonOption[] {
  const taken = new Set(schools.flatMap((s) => s.employees.map((e) => e.user_id)))
  return candidates.filter((c) => !taken.has(c.user_id)).map((c) => ({ ...c }))
}

/** How many months back a company's card lists its invoices. */
const HISTORY_MONTHS = 3

/** The invoices of the invoice demo that belong to one company, the latest first. */
export function demoInvoiceHistory(id: string): CompanyInvoiceHistory {
  findSchool(id)
  const items: CompanyInvoicePeriod[] = []
  for (let back = 0; back < HISTORY_MONTHS; back += 1) {
    const month = DateTime.utc().startOf('month').minus({ months: back }).toFormat('yyyy-MM')
    for (const half of [2, 1] as const) {
      const period = demoInvoices(month, half)
      const row = period.items.find((item) => item.company_id === id)
      if (!row) continue
      items.push({
        month,
        half,
        period_start: period.period_start,
        period_end: period.period_end,
        sessions: row.sessions,
        amount_cents: row.amount_cents,
        status: row.status,
      })
    }
  }
  return { currency: DEMO_CURRENCY, items }
}
