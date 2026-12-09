// =============================================================================
// VELO Frontend -- schools and companies of the web console: the data layer (FE-357)
// =============================================================================
//
// A company is a closed school (BE-247): `GET /admin/schools` carries
// `is_closed`, `PATCH /admin/schools/{id}` sets it, and the price of a company's
// session lives in `GET, POST /admin/finance/companies/{id}/price`
// (api/financePrices.ts). In a normal build the table, the card, the change of
// type and the price run on those; a demo build answers all of them from
// invented data.
//
// What the API has no endpoint for yet is a PROPOSED CONTRACT, not an existing
// API: a new company with its requisites, the employees with their limit and
// mail domains (BE-315, BE-317), the invoices by half-months (BE-248). Those
// types are the frontend's proposal and are not part of generated.ts. When the
// backend ships one, the generated types replace its proposal and its function
// becomes an HTTP request; the screens do not change. Until then only a demo
// build answers (VITE_FINANCE_DEMO=true at build time): invented schools,
// companies and people from a lazy module that a normal build does not
// contain. A change in the demo lives in memory and a reload forgets it.
// utils/console/companyCapabilities.ts says which parts a build shows.
// The proposal for the finance screens (Linear):
// https://linear.app/velo-space/document/goodo-finansy-predlozhennyj-kontrakt-api-6-ekranov-f24c1d6312db
//
// There is no `GET /admin/schools/{id}`, no search and no filter by type: the
// real table reads every school once (100 to a page) and filters, counts and
// pages on the client. A company's price comes from `GET /admin/finance/prices`.
// =============================================================================

import { ApiResponseError, api } from '@/api/client'
import type { FinanceHalf, FinanceInvoiceStatus } from '@/api/financeReports'
import { path } from '@/api/path'
import { getAdminSchools } from '@/api/schools'
import type {
  AdminSchoolListItem,
  FinancePricesResponse,
  SetSchoolClosedRequest,
  SetSchoolClosedResponse,
} from '@/api/types'

/** A school of masters, or a company whose employees are billed to it. */
export type SchoolKind = 'school' | 'company'

/** One row of the table. */
export interface ConsoleSchoolRow {
  id: string
  name: string
  kind: SchoolKind
  /** Who runs it; `title` is their part ("HR"), ready to show. */
  curator: { user_id: string; display_name: string; title: string | null }
  masters_count: number
  students_count: number
  /** A company's price of one session today, minor units; null -- none, or not to be seen. */
  session_price_cents: number | null
  is_active: boolean
  created_at: string
}

/** What the table is asked for. */
export interface ConsoleSchoolsQuery {
  kind?: SchoolKind
  is_active?: boolean
  /** Part of a name or of the curator's name. */
  search?: string
  limit: number
  offset: number
}

/** One page of the table. */
export interface ConsoleSchoolsList {
  items: ConsoleSchoolRow[]
  total: number
  /** ISO 4217 code of the prices. */
  currency: string
  /** Whether this admin may see money: without it no price is shown. */
  finance_visible: boolean
  /** Rows behind each tab, whatever is searched for. */
  counts: { all: number; school: number; company: number; frozen: number }
}

/** What the card of one school or company shows. */
export interface ConsoleSchoolDetail extends ConsoleSchoolRow {
  finance_visible: boolean
  contact_email: string | null
  contract_number: string | null
  /** `YYYY-MM-DD`. */
  contract_date: string | null
  /** Null -- the API gives no list of people yet. */
  employees_count: number | null
  /** Of those, the ones who come; what "active" means is the backend's. Null as above. */
  active_employees_count: number | null
  /**
   * The confirmed future bookings of the school's students outside it, which
   * stay when a school is made a company; set only by that answer.
   */
  bookings_outside?: number
}

/** The requisites a company is written down with. */
export interface SchoolRequisites {
  contact_email: string | null
  contract_number: string | null
  /** `YYYY-MM-DD`. */
  contract_date: string | null
}

/** A new company. */
export interface CompanyDraft extends SchoolRequisites {
  name: string
  curator_user_id: string
}

/** A change of the type or of the requisites. */
export type SchoolPatch = Partial<SchoolRequisites> & { kind?: SchoolKind }

/** One employee of a company. */
export interface CompanyEmployee {
  user_id: string
  display_name: string
  email: string | null
  added_at: string
}

/** One page of a company's employees. */
export interface CompanyEmployeesPage {
  items: CompanyEmployee[]
  total: number
}

/** A person who can be made a curator or added as an employee. */
export interface PersonOption {
  user_id: string
  display_name: string
}

/** One half-month invoice of a company, as its card lists them. */
export interface CompanyInvoicePeriod {
  /** `YYYY-MM`. */
  month: string
  half: FinanceHalf
  period_start: string
  period_end: string
  sessions: number
  /** Minor units; null when a price is missing. */
  amount_cents: number | null
  status: FinanceInvoiceStatus
}

/** A company's invoices, the latest first. */
export interface CompanyInvoiceHistory {
  currency: string
  items: CompanyInvoicePeriod[]
}

/** A normal build has no source of what the API lacks. */
function noSource(): never {
  throw new Error('companies: this build has no data source')
}

/** The most `GET /admin/schools` gives on one page. */
const SCHOOLS_PAGE = 100

/** Every school of the instance, the newest first: page after page. */
async function readEverySchool(): Promise<AdminSchoolListItem[]> {
  const items: AdminSchoolListItem[] = []
  for (let offset = 0; ; offset += SCHOOLS_PAGE) {
    const page = await getAdminSchools(SCHOOLS_PAGE, offset)
    items.push(...page.items)
    if (page.items.length < SCHOOLS_PAGE || items.length >= page.total) return items
  }
}

/** The price of a session each company holds today, minor units, and the currency. */
async function readCompanyPrices(): Promise<{
  currency: string
  byCompany: Map<string, number | null>
}> {
  const prices = await api.get<FinancePricesResponse>('/api/v1/admin/finance/prices')
  return {
    currency: prices.currency,
    byCompany: new Map(
      prices.companies.map((c) => [c.company_id, c.current?.amount_cents ?? null]),
    ),
  }
}

/** A school of the API as a row of the table; a company is a closed school. */
function rowOf(school: AdminSchoolListItem, prices: Map<string, number | null>): ConsoleSchoolRow {
  const kind: SchoolKind = school.is_closed ? 'company' : 'school'
  return {
    id: school.id,
    name: school.name,
    kind,
    curator: {
      user_id: school.curator.user_id,
      display_name: school.curator.display_name,
      title: null,
    },
    masters_count: school.masters_count,
    students_count: school.students_count,
    session_price_cents: kind === 'company' ? (prices.get(school.id) ?? null) : null,
    is_active: school.is_active,
    created_at: school.created_at,
  }
}

/** A row as the card of a school: what the API does not know is empty. */
function detailOf(row: ConsoleSchoolRow): ConsoleSchoolDetail {
  return {
    ...row,
    // Every admin sees the finance (owner, 09.12): nothing to withhold.
    finance_visible: true,
    contact_email: null,
    contract_number: null,
    contract_date: null,
    employees_count: null,
    active_employees_count: null,
  }
}

/** One page of schools and companies. */
export async function getConsoleSchools(query: ConsoleSchoolsQuery): Promise<ConsoleSchoolsList> {
  // The literal guards each import: a normal build drops the demo chunk.
  if (__FINANCE_DEMO__) {
    const { demoSchools } = await import('@/components/console/finance/financeCompaniesDemo')
    return demoSchools(query)
  }
  const [schools, prices] = await Promise.all([readEverySchool(), readCompanyPrices()])
  const rows = schools.map((school) => rowOf(school, prices.byCompany))
  const needle = (query.search ?? '').trim().toLowerCase()
  const found = rows.filter(
    (row) =>
      (query.kind === undefined || row.kind === query.kind) &&
      (query.is_active === undefined || row.is_active === query.is_active) &&
      `${row.name}\n${row.curator.display_name}`.toLowerCase().includes(needle),
  )
  return {
    items: found.slice(query.offset, query.offset + query.limit),
    total: found.length,
    currency: prices.currency,
    finance_visible: true,
    counts: {
      all: rows.length,
      school: rows.filter((row) => row.kind === 'school').length,
      company: rows.filter((row) => row.kind === 'company').length,
      frozen: rows.filter((row) => !row.is_active).length,
    },
  }
}

/** One school or company; unknown id -- a 404 like the API's. */
export async function getConsoleSchool(id: string): Promise<ConsoleSchoolDetail> {
  if (__FINANCE_DEMO__) {
    const { demoSchool } = await import('@/components/console/finance/financeCompaniesDemo')
    return demoSchool(id)
  }
  const [schools, prices] = await Promise.all([readEverySchool(), readCompanyPrices()])
  const found = schools.find((school) => school.id === id)
  if (!found) throw new ApiResponseError(404, 'School not found', 'school_not_found')
  return detailOf(rowOf(found, prices.byCompany))
}

/** Write a new company down; the API answers 409 when the name is taken. */
export async function createCompany(draft: CompanyDraft): Promise<ConsoleSchoolDetail> {
  if (__FINANCE_DEMO__) {
    const { demoCreateCompany } = await import('@/components/console/finance/financeCompaniesDemo')
    return demoCreateCompany(draft)
  }
  return noSource()
}

/**
 * Change the type or the requisites. The type is real: a company is a closed
 * school, and the answer says how many future bookings outside it its students
 * keep. The requisites have no endpoint yet.
 */
export async function updateConsoleSchool(
  id: string,
  patch: SchoolPatch,
): Promise<ConsoleSchoolDetail> {
  if (__FINANCE_DEMO__) {
    const { demoUpdateSchool } = await import('@/components/console/finance/financeCompaniesDemo')
    return demoUpdateSchool(id, patch)
  }
  if (patch.kind === undefined) return noSource()
  const body: SetSchoolClosedRequest = { is_closed: patch.kind === 'company' }
  const answer = await api.patch<SetSchoolClosedResponse>(path`/api/v1/admin/schools/${id}`, body)
  // The type is changed by now: a price that cannot be read must not turn the
  // answer into a failure. The card does not show it, the table asks again.
  const prices = await readCompanyPrices().catch(() => null)
  return {
    ...detailOf(rowOf(answer.school, prices?.byCompany ?? new Map<string, number | null>())),
    bookings_outside: answer.bookings_outside,
  }
}

/** One page of a company's employees. */
export async function getCompanyEmployees(
  id: string,
  limit: number,
  offset: number,
): Promise<CompanyEmployeesPage> {
  if (__FINANCE_DEMO__) {
    const { demoEmployees } = await import('@/components/console/finance/financeCompaniesDemo')
    return demoEmployees(id, limit, offset)
  }
  return noSource()
}

/** Add a person to a company. */
export async function addCompanyEmployee(id: string, userId: string): Promise<CompanyEmployee> {
  if (__FINANCE_DEMO__) {
    const { demoAddEmployee } = await import('@/components/console/finance/financeCompaniesDemo')
    return demoAddEmployee(id, userId)
  }
  return noSource()
}

/** Take a person out of a company. */
export async function removeCompanyEmployee(id: string, userId: string): Promise<void> {
  if (__FINANCE_DEMO__) {
    const { demoRemoveEmployee } = await import('@/components/console/finance/financeCompaniesDemo')
    return demoRemoveEmployee(id, userId)
  }
  return noSource()
}

/**
 * The people a company can take: its curator or an employee. The proposal has
 * no endpoint for this yet.
 */
export async function getCompanyCandidates(): Promise<PersonOption[]> {
  if (__FINANCE_DEMO__) {
    const { demoCandidates } = await import('@/components/console/finance/financeCompaniesDemo')
    return demoCandidates()
  }
  return noSource()
}

/** A company's invoices by half-months. */
export async function getCompanyInvoiceHistory(id: string): Promise<CompanyInvoiceHistory> {
  if (__FINANCE_DEMO__) {
    const { demoInvoiceHistory } = await import('@/components/console/finance/financeCompaniesDemo')
    return demoInvoiceHistory(id)
  }
  return noSource()
}
