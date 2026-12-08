// =============================================================================
// VELO Frontend -- schools and companies of the web console: the data layer (FE-357)
// =============================================================================
//
// PROPOSED CONTRACT, NOT AN EXISTING API. `GET /admin/schools` knows no
// companies: no type, no requisites, no employees, no price. The types below
// are the frontend's proposal and are not part of generated.ts. When the
// backend ships them, the generated types replace these and the functions here
// become HTTP requests; the screens do not change.
// The proposal for all the finance screens (Linear):
// https://linear.app/velo-space/document/goodo-finansy-predlozhennyj-kontrakt-api-6-ekranov-f24c1d6312db
//
// Until then only a demo build answers (VITE_FINANCE_DEMO=true at build time):
// invented schools, companies and people from a lazy module that a normal build
// does not contain. A change in the demo lives in memory and a reload forgets
// it. A normal build keeps the real, read-only schools table
// (views/console/people/ConsoleSchoolsView.vue).
// =============================================================================

import type { FinanceHalf, FinanceInvoiceStatus } from '@/api/financeReports'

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
  employees_count: number
  /** Of those, the ones who come; what "active" means is the backend's. */
  active_employees_count: number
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

/** A normal build has no source of companies. */
function noSource(): never {
  throw new Error('companies: this build has no data source')
}

/** One page of schools and companies. */
export async function getConsoleSchools(query: ConsoleSchoolsQuery): Promise<ConsoleSchoolsList> {
  // The literal guards each import: a normal build drops the demo chunk.
  if (__FINANCE_DEMO__) {
    const { demoSchools } = await import('@/components/console/finance/financeCompaniesDemo')
    return demoSchools(query)
  }
  return noSource()
}

/** One school or company; the API answers 404 for an unknown id. */
export async function getConsoleSchool(id: string): Promise<ConsoleSchoolDetail> {
  if (__FINANCE_DEMO__) {
    const { demoSchool } = await import('@/components/console/finance/financeCompaniesDemo')
    return demoSchool(id)
  }
  return noSource()
}

/** Write a new company down; the API answers 409 when the name is taken. */
export async function createCompany(draft: CompanyDraft): Promise<ConsoleSchoolDetail> {
  if (__FINANCE_DEMO__) {
    const { demoCreateCompany } = await import('@/components/console/finance/financeCompaniesDemo')
    return demoCreateCompany(draft)
  }
  return noSource()
}

/** Change the type or the requisites. */
export async function updateConsoleSchool(
  id: string,
  patch: SchoolPatch,
): Promise<ConsoleSchoolDetail> {
  if (__FINANCE_DEMO__) {
    const { demoUpdateSchool } = await import('@/components/console/finance/financeCompaniesDemo')
    return demoUpdateSchool(id, patch)
  }
  return noSource()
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
