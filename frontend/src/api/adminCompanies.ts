// =============================================================================
// VELO Frontend -- schools and companies of the web console: the data layer (FE-357)
// =============================================================================
//
// A company is a closed school (BE-247), and its employees are the school's
// students (BE-317). Everything here runs on the API, in every build:
//
//   GET    /api/v1/admin/schools?search=&kind=&is_active=   the table (BE-331)
//   GET    /api/v1/admin/schools/{id}                       the card (BE-331)
//   PATCH  /api/v1/admin/schools/{id}                       the type (BE-247)
//   PUT    /api/v1/admin/schools/{id}/requisites            the contact and
//                                                           contract (BE-365)
//   GET    /api/v1/admin/schools/{id}/employees             the people (BE-315)
//   POST   /api/v1/admin/schools/{id}/employees             bind by email
//   DELETE /api/v1/admin/schools/{id}/employees/{user_id}   exclude
//   PUT    /api/v1/admin/schools/{id}/employees/{user_id}/note   the admins'
//                                                           note (BE-392)
//   POST   /api/v1/admin/schools/{id}/invite                the invite link and
//   POST   /api/v1/admin/schools/{id}/invite/rotate         its change (BE-375)
//   GET    /api/v1/admin/schools/{id}/session-limit         the limit and its
//   PUT    /api/v1/admin/schools/{id}/session-limit         use (BE-317)
//   GET    /api/v1/admin/finance/prices                     prices in the table
//   GET    /api/v1/admin/finance/invoices/{id}?month=&half= the invoices (BE-248)
//
// The API gives one half-month of a company's invoice at a time, so the card
// asks for the latest halves one by one.
//
// Nothing here counts or sums: every figure is the server's.
// =============================================================================

import { api } from '@/api/client'
import { getCompanyPrice } from '@/api/financePrices'
import { getFinanceInvoice, type FinanceHalf } from '@/api/financeReports'
import { path } from '@/api/path'
import { buildQuery } from '@/api/utils'
import type {
  AdminCompanyEmployee,
  AdminEmployeeStatus,
  AdminSchoolCuratorRef,
  AdminSchoolKind,
  AdminSchoolListItem,
  BindEmployeeRequest,
  BindEmployeeResponse,
  CompanyInvoiceDetail,
  FinancePricesResponse,
  PaginatedAdminCompanyEmployees,
  PaginatedAdminSchoolsResponse,
  SchoolInviteResponse,
  SchoolSessionLimitResponse,
  SessionLimitEmployee,
  SessionLimitUsageResponse,
  SetEmployeeNoteRequest,
  SetSchoolClosedRequest,
  SetSchoolClosedResponse,
  SetSchoolRequisitesRequest,
  SetSchoolSessionLimitRequest,
} from '@/api/types'

export type {
  AdminEmployeeStatus,
  SessionLimitEmployee,
  SetSchoolRequisitesRequest,
  SetSchoolSessionLimitRequest,
}

/** One employee of a company. */
export type CompanyEmployee = AdminCompanyEmployee

/** A school of masters, or a company whose employees are billed to it. */
export type SchoolKind = AdminSchoolKind

/** One school or company. */
export interface ConsoleSchool {
  id: string
  name: string
  kind: SchoolKind
  /** Who runs it, with their Telegram when the account has one. */
  curator: AdminSchoolCuratorRef
  masters_count: number
  /** The students of a school; the employees of a company. */
  students_count: number
  is_active: boolean
  created_at: string
}

/** One row of the table. */
export interface ConsoleSchoolRow extends ConsoleSchool {
  /** A company's price of one session today, minor units; null -- none set. */
  session_price_cents: number | null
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
}

/** Rows behind each tab of the table, whatever is searched for. */
export interface ConsoleSchoolCounts {
  all: number
  school: number
  company: number
  frozen: number
}

/** What the card of one school or company shows, with its requisites (`contract_date` -- `YYYY-MM-DD`). */
export interface ConsoleSchoolDetail extends ConsoleSchool, SetSchoolRequisitesRequest {
  /**
   * The confirmed future bookings of the school's students outside it, which
   * stay when a school is made a company; set only by that answer.
   */
  bookings_outside?: number
}

/** A change of the type, or the requisites written down, all three at once. */
export type SchoolPatch = { kind: SchoolKind } | SetSchoolRequisitesRequest

/** What a company's employees are asked for. */
export interface CompanyEmployeesQuery {
  /** Part of a name, of an email address or of the admins' note. */
  search?: string
  status?: AdminEmployeeStatus
  limit: number
  offset: number
}

/** A company's session limit and every employee's use of it today. */
export interface CompanyLimitUsage extends Omit<SessionLimitUsageResponse, 'employees'> {
  /** Empty without a limit: there is nothing to count against. */
  employees: SessionLimitEmployee[]
}

/** A company's invoices of the latest half-months, the latest first. */
export interface CompanyInvoiceHistory {
  currency: string
  items: CompanyInvoiceDetail[]
}

const SCHOOLS = '/api/v1/admin/schools'

/** The longest search the API takes; a longer one is a 422. */
export const SEARCH_MAX_LENGTH = 100

/** The most sessions of a limit the API takes. */
export const SESSION_LIMIT_MAX = 1000

/** The longest contact address the API keeps (BE-365); a longer one is a 422. */
export const CONTACT_EMAIL_MAX_LENGTH = 254

/** The longest contract number the API keeps (BE-365); a longer one is a 422. */
export const CONTRACT_NUMBER_MAX_LENGTH = 100

/** The longest note about an employee the API keeps (BE-392); a longer one is a 422. */
export const EMPLOYEE_NOTE_MAX_LENGTH = 500

/** The most one page of an admin list gives. */
const PAGE_LIMIT_MAX = 100

/** How many half-months back a company's card lists its invoices: three months. */
const HISTORY_HALVES = 6

/** The search as the API takes it; undefined -- no search. */
function searchParam(search: string | undefined): string | undefined {
  return search?.trim().slice(0, SEARCH_MAX_LENGTH) || undefined
}

/** A school of the API as the screens name it; a company is a closed school. */
function schoolOf(school: AdminSchoolListItem): ConsoleSchool {
  return {
    id: school.id,
    name: school.name,
    kind: school.is_closed ? 'company' : 'school',
    curator: school.curator,
    masters_count: school.masters_count,
    students_count: school.students_count,
    is_active: school.is_active,
    created_at: school.created_at,
  }
}

/** A school as its card, with its requisites. */
function detailOf(school: AdminSchoolListItem): ConsoleSchoolDetail {
  return {
    ...schoolOf(school),
    contact_email: school.contact_email,
    contract_number: school.contract_number,
    contract_date: school.contract_date,
  }
}

/** One page of the schools list under the API's own filters. */
function readSchools(filters: {
  search?: string | undefined
  kind?: SchoolKind | undefined
  is_active?: boolean | undefined
  limit: number
  offset: number
}): Promise<PaginatedAdminSchoolsResponse> {
  const { search, kind, is_active, limit, offset } = filters
  return api.get<PaginatedAdminSchoolsResponse>(
    `${SCHOOLS}${buildQuery({ search, kind, is_active, limit, offset })}`,
  )
}

/** One page of schools and companies, each company with its price today. */
export async function getConsoleSchools(query: ConsoleSchoolsQuery): Promise<ConsoleSchoolsList> {
  const [page, prices] = await Promise.all([
    readSchools({ ...query, search: searchParam(query.search) }),
    api.get<FinancePricesResponse>('/api/v1/admin/finance/prices'),
  ])
  const byCompany = new Map(
    prices.companies.map((c) => [c.company_id, c.current?.amount_cents ?? null]),
  )
  return {
    items: page.items.map((school) => ({
      ...schoolOf(school),
      session_price_cents: school.is_closed ? (byCompany.get(school.id) ?? null) : null,
    })),
    total: page.total,
    currency: prices.currency,
  }
}

/** The totals behind the tabs: the list has none, so each is a one-row request. */
export async function getConsoleSchoolCounts(): Promise<ConsoleSchoolCounts> {
  const total = async (filters: { kind?: SchoolKind; is_active?: boolean }): Promise<number> =>
    (await readSchools({ ...filters, limit: 1, offset: 0 })).total
  const [all, school, company, frozen] = await Promise.all([
    total({}),
    total({ kind: 'school' }),
    total({ kind: 'company' }),
    total({ is_active: false }),
  ])
  return { all, school, company, frozen }
}

/**
 * One school or company.
 *
 * @throws ApiResponseError 404 `school_not_found`; 422 for an id that is no id
 */
export async function getConsoleSchool(id: string): Promise<ConsoleSchoolDetail> {
  return detailOf(await api.get<AdminSchoolListItem>(path`/api/v1/admin/schools/${id}`))
}

/**
 * Change the type, or write the requisites down. A company is a closed school,
 * and the answer to a change of type says how many future bookings outside it
 * its students keep. The requisites go all three at once; null clears one.
 *
 * @throws ApiResponseError 404 `school_not_found`; 422 `address_invalid` -- the
 *   contact is not an address
 */
export async function updateConsoleSchool(
  id: string,
  patch: SchoolPatch,
): Promise<ConsoleSchoolDetail> {
  if ('kind' in patch) {
    const body: SetSchoolClosedRequest = { is_closed: patch.kind === 'company' }
    const answer = await api.patch<SetSchoolClosedResponse>(path`/api/v1/admin/schools/${id}`, body)
    return { ...detailOf(answer.school), bookings_outside: answer.bookings_outside }
  }
  return detailOf(
    await api.put<AdminSchoolListItem>(path`/api/v1/admin/schools/${id}/requisites`, patch),
  )
}

/** One page of a company's employees, members and excluded, newest first. */
export function getCompanyEmployees(
  id: string,
  query: CompanyEmployeesQuery,
): Promise<PaginatedAdminCompanyEmployees> {
  const { status, limit, offset } = query
  const search = searchParam(query.search)
  return api.get<PaginatedAdminCompanyEmployees>(
    `${path`/api/v1/admin/schools/${id}/employees`}${buildQuery({ search, status, limit, offset })}`,
  )
}

/**
 * Bind the person with this confirmed email to a company; an excluded employee
 * comes back.
 *
 * @throws ApiResponseError 422 `address_invalid`; 404 `email_not_registered`;
 *   409 `own_school`, `already_master`, `blocked_as_master`, `school_not_closed`
 */
export function bindCompanyEmployee(id: string, email: string): Promise<BindEmployeeResponse> {
  const body: BindEmployeeRequest = { email }
  return api.post<BindEmployeeResponse>(path`/api/v1/admin/schools/${id}/employees`, body)
}

/**
 * Exclude an employee: their future bookings of the company's practices are
 * cancelled and what they paid themselves is refunded.
 *
 * @throws ApiResponseError 404 `employee_not_found`; 409 `cannot_block_curator`
 */
export async function excludeCompanyEmployee(id: string, userId: string): Promise<void> {
  await api.delete(path`/api/v1/admin/schools/${id}/employees/${userId}`)
}

/**
 * Write or change the admins' note about an employee, a member or an excluded
 * one; null erases it. The answer is the employee's row. The note is personal
 * data only admins see: it goes into this request and nowhere else.
 *
 * @throws ApiResponseError 404 `employee_not_found`; 409 `school_not_closed`
 */
export function setCompanyEmployeeNote(
  id: string,
  userId: string,
  note: string | null,
): Promise<CompanyEmployee> {
  const body: SetEmployeeNoteRequest = { note }
  return api.put<CompanyEmployee>(path`/api/v1/admin/schools/${id}/employees/${userId}/note`, body)
}

/** One page of the use of a company's limit, in the period of the instance's today. */
function readLimit(id: string, limit: number, offset: number): Promise<SessionLimitUsageResponse> {
  return api.get<SessionLimitUsageResponse>(
    `${path`/api/v1/admin/schools/${id}/session-limit`}${buildQuery({ limit, offset })}`,
  )
}

/** A company's session limit, both null -- none, and the period it holds in today. */
export function getCompanySessionLimit(id: string): Promise<SessionLimitUsageResponse> {
  return readLimit(id, 1, 0)
}

/**
 * A company's limit with every employee's use of it. The API pages the
 * employees by name and takes no list of ids, so a limited company is read to
 * the end; without a limit one request answers.
 */
export async function getCompanyLimitUsage(id: string): Promise<CompanyLimitUsage> {
  const first = await readLimit(id, PAGE_LIMIT_MAX, 0)
  const employees: SessionLimitEmployee[] = []
  if (first.session_limit !== null) {
    employees.push(...first.employees.items)
    let page = first
    while (page.employees.items.length > 0 && employees.length < page.employees.total) {
      page = await readLimit(id, PAGE_LIMIT_MAX, employees.length)
      employees.push(...page.employees.items)
    }
  }
  const { school_id, session_limit, period, period_start, period_end } = first
  return { school_id, session_limit, period, period_start, period_end, employees }
}

/**
 * Set, change (`session_limit`, `period`) or remove (both null) the sessions a
 * company pays per employee. It reaches the bookings made from now on.
 */
export function setCompanySessionLimit(
  id: string,
  body: SetSchoolSessionLimitRequest,
): Promise<SchoolSessionLimitResponse> {
  return api.put<SchoolSessionLimitResponse>(path`/api/v1/admin/schools/${id}/session-limit`, body)
}

/**
 * A company's one invite link, the same its curator copies in the app. A POST,
 * because a company without a link gets one here; asked again, it answers the
 * link that lives now.
 *
 * @throws ApiResponseError 404 `school_not_found`; 409 `school_not_closed`;
 *   503 `bot_url_not_configured`
 */
export async function getCompanyInvite(id: string): Promise<string> {
  return (await api.post<SchoolInviteResponse>(path`/api/v1/admin/schools/${id}/invite`)).invite_url
}

/**
 * Put a new link in the place of a company's old one, which opens nothing from
 * now on; whoever joined by it stays. Every call is a change.
 *
 * @throws ApiResponseError as `getCompanyInvite`; a refusal leaves the old link
 *   working
 */
export async function changeCompanyInvite(id: string): Promise<string> {
  return (await api.post<SchoolInviteResponse>(path`/api/v1/admin/schools/${id}/invite/rotate`))
    .invite_url
}

/** The half-months from the one that holds `day` (`YYYY-MM-DD`) backwards. */
function halvesBack(day: string, count: number): { month: string; half: FinanceHalf }[] {
  const year = Number(day.slice(0, 4))
  const month = Number(day.slice(5, 7))
  // Half-months since year 0: month 1, days 1-15, of a year is year * 24.
  const last = year * 24 + (month - 1) * 2 + (Number(day.slice(8, 10)) > 15 ? 1 : 0)
  return Array.from({ length: count }, (_, back) => {
    const n = last - back
    const monthOfYear = Math.floor((n % 24) / 2) + 1
    return {
      month: `${Math.floor(n / 24)}-${String(monthOfYear).padStart(2, '0')}`,
      half: n % 2 === 0 ? 1 : 2,
    }
  })
}

/**
 * A company's invoices of the latest half-months: those with a billable session
 * or an event, and those marked issued. "Today" is the instance's day, which the
 * price answer carries (BE-329).
 */
export async function getCompanyInvoiceHistory(id: string): Promise<CompanyInvoiceHistory> {
  const { today, currency } = await getCompanyPrice(id)
  // A demo build's invoices are invented for its own companies, none of which
  // the API has: a company of a card has none there.
  if (__FINANCE_DEMO__) return { currency, items: [] }
  const halves = await Promise.all(
    halvesBack(today, HISTORY_HALVES).map(({ month, half }) => getFinanceInvoice(id, month, half)),
  )
  return {
    currency,
    items: halves.filter(
      (item) => item.sessions > 0 || item.events > 0 || item.status === 'issued',
    ),
  }
}
