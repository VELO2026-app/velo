// =============================================================================
// VELO Frontend -- invented company invoices of the finance demo (FE-354)
// =============================================================================
//
// DEMO ONLY. Reached from api/financeReports.ts behind the __FINANCE_DEMO__
// literal, so a normal build does not carry this file. It stands in for the
// backend: it owns every count and sum. Companies, people and prices are
// invented; the two halves of a month add up to the companies' line of the
// month report (financeReportsDemo.ts). One company has an event in a half
// (BE-323): it is billed as a whole instead of some of its sessions, so the sum
// stays the report's. The "issued" mark lives in memory and a reload forgets it.
// A normal build runs on the API (api/financeReports.ts).
// =============================================================================

import { INSTANCE } from '@/platform/instance'
import { DateTime } from 'luxon'
import { t } from '@/locales'
import { demoMonthFigures, demoMonthsBack } from '@/components/console/finance/financeReportsDemo'
import type { FinanceHalf, FinanceInvoiceStatus, FinanceSessionOutcome } from '@/api/financeReports'
import type {
  CompanyInvoiceDetail,
  CompanyInvoiceEventLine,
  CompanyInvoiceLine,
  CompanyInvoiceRow,
  CompanyInvoices,
} from '@/api/types'

// The second and the fourth company get the same number of sessions, so their
// prices, one under and one over the others', cancel out in the month's sum.
// The prices and companies demo (financeCompaniesDemo.ts) seeds from this list.
export const DEMO_COMPANIES = [
  { id: 'demo-company-1', name: 'Northwind', price: 1600 },
  { id: 'demo-company-2', name: 'Lab 42', price: 1400 },
  { id: 'demo-company-3', name: 'Bridges', price: 1600 },
  { id: 'demo-company-4', name: 'Atlas Logistics', price: 1800 },
] as const

type Company = (typeof DEMO_COMPANIES)[number]

/** The company that orders an event, and the sessions its price stands for. */
const EVENT_COMPANY = 'demo-company-3'
export const DEMO_EVENT_SESSIONS = 5

const PEOPLE = [
  'Pavlo Volkov',
  'Iryna Zhukova',
  'Liliia Karpova',
  'Oleh Martynov',
  'Anna Sydorova',
  'Taras Bondar',
  'Marta Koval',
  'Denys Hryshko',
  'Olena Rudenko',
  'Yurii Savchenko',
  'Kateryna Moroz',
]

// Invented practice titles (i18n:console.finance.demo.practices).
const PRACTICES = ['morning', 'evening', 'review', 'workshop'] as const

// "month:half:company" -> when it was marked issued, or null once unmarked.
const marks = new Map<string, string | null>()

const monthStart = (month: string): DateTime =>
  DateTime.fromFormat(month, 'yyyy-MM', { zone: 'utc' })

/** The day of `month` the demo has reached: today in it, or its last day once it is over. */
function reachedDay(month: string): number {
  const start = monthStart(month)
  const today = DateTime.utc()
  if (today.hasSame(start, 'month')) return today.day
  // A month the viewer is already in while UTC is not: its first day.
  return start > today ? 1 : (start.daysInMonth ?? 28)
}

function periodDays(month: string, half: FinanceHalf): [first: number, last: number] {
  return half === 1 ? [1, 15] : [16, monthStart(month).daysInMonth ?? 28]
}

function periodStatus(month: string, half: FinanceHalf): FinanceInvoiceStatus {
  const back = demoMonthsBack(month)
  if (back > 0) return 'due'
  return half === 1 && reachedDay(month) > 15 ? 'due' : 'open'
}

/** Whether this closed half is the latest one: some of its invoices still wait. */
function isLatestClosed(month: string, half: FinanceHalf): boolean {
  const back = demoMonthsBack(month)
  const secondHalfRuns = DateTime.utc().day > 15
  return secondHalfRuns ? back === 0 && half === 1 : back === 1 && half === 2
}

/** Billable sessions of each company in the period, in the order of DEMO_COMPANIES. */
function sessionsByCompany(month: string, half: FinanceHalf): number[] {
  const monthly = demoMonthFigures(month)?.b2bSessions ?? 0
  const secondStarted = reachedDay(month) >= 16
  const first = secondStarted ? Math.ceil(monthly / 2) : monthly
  const total = half === 1 ? first : monthly - first
  const paired = Math.round(total * 0.2)
  const third = Math.round(total * 0.17)
  return [total - 2 * paired - third, paired, third, paired]
}

function invoiceRow(
  company: Company,
  index: number,
  billable: number,
  month: string,
  half: FinanceHalf,
): CompanyInvoiceRow {
  let status = periodStatus(month, half)
  let issuedAt: string | null = null
  if (status === 'due' && !(isLatestClosed(month, half) && index < 2)) {
    const [, last] = periodDays(month, half)
    const planned = monthStart(month).set({ day: last, hour: 12 }).plus({ days: 2 })
    status = 'issued'
    issuedAt = DateTime.min(planned, DateTime.utc()).toISO()
  }
  const mark = marks.get(`${month}:${half}:${company.id}`)
  if (mark !== undefined) {
    status = mark === null ? 'due' : 'issued'
    issuedAt = mark
  }
  // A half with too few sessions has no event: the company keeps sessions.
  const events = company.id === EVENT_COMPANY && billable > DEMO_EVENT_SESSIONS ? 1 : 0
  const sessions = billable - events * DEMO_EVENT_SESSIONS
  return {
    company_id: company.id,
    company_name: company.name,
    sessions,
    events,
    price_state: 'single',
    unit_price_cents: company.price * 100,
    events_amount_cents: events * DEMO_EVENT_SESSIONS * company.price * 100,
    amount_cents: billable * company.price * 100,
    status,
    issued_at: issuedAt,
    changed_since_issue: false,
  }
}

function rows(month: string, half: FinanceHalf): CompanyInvoiceRow[] {
  const sessions = sessionsByCompany(month, half)
  return DEMO_COMPANIES.flatMap((company, index) => {
    const count = sessions[index] ?? 0
    return count > 0 ? [invoiceRow(company, index, count, month, half)] : []
  })
}

/** The invented invoices of one half of a month. */
export function demoInvoices(month: string, half: FinanceHalf): CompanyInvoices {
  const [first, last] = periodDays(month, half)
  const day = (n: number): string => monthStart(month).set({ day: n }).toFormat('yyyy-MM-dd')
  const items = rows(month, half)
  return {
    month,
    half,
    period_start: day(first),
    period_end: day(last),
    currency: INSTANCE.currency,
    items,
    total_sessions: items.reduce((total, row) => total + row.sessions, 0),
    total_events: items.reduce((total, row) => total + row.events, 0),
    total_amount_cents: items.reduce((total, row) => total + (row.amount_cents ?? 0), 0),
    companies_without_price: 0,
  }
}

function outcomeAt(index: number): FinanceSessionOutcome {
  if (index % 16 === 0) return 'late_cancel'
  return index % 31 === 12 ? 'no_show' : 'attended'
}

/**
 * The last day of the period that has passed: nothing is held in the future.
 * The accruals demo dates its event by it too (financeAccrualsDemo.ts).
 */
export function lastHeldDay(month: string, half: FinanceHalf): number {
  const [first, last] = periodDays(month, half)
  return Math.max(first, Math.min(last, reachedDay(month) - 1))
}

function lines(
  company: Company,
  month: string,
  half: FinanceHalf,
  count: number,
): CompanyInvoiceLine[] {
  const [first] = periodDays(month, half)
  const reached = lastHeldDay(month, half)
  const days = reached - first + 1
  const shift = DEMO_COMPANIES.indexOf(company)
  return Array.from({ length: count }, (_, i) => {
    const practice = PRACTICES[(i * 3 + shift) % PRACTICES.length] ?? 'morning'
    const day = reached - Math.floor((i * days) / count)
    const at = monthStart(month).set({ day, hour: 15 - (i % 8) })
    return {
      booking_id: `${company.id}-${month}-${half}-${i}`,
      practice_id: `demo-practice-${practice}`,
      practice_title: t(`console.finance.demo.practices.${practice}`),
      scheduled_at: at.toISO() as string,
      session_date: at.toFormat('yyyy-MM-dd'),
      member_name: PEOPLE[(i * 5 + shift) % PEOPLE.length] ?? '',
      outcome: outcomeAt(i),
      price_cents: company.price * 100,
    }
  })
}

/** The invented event behind a row, if it has one. */
function eventLines(
  row: CompanyInvoiceRow,
  month: string,
  half: FinanceHalf,
): CompanyInvoiceEventLine[] {
  if (row.events === 0) return []
  const at = monthStart(month).set({ day: lastHeldDay(month, half), hour: 12 })
  return [
    {
      practice_id: 'demo-practice-webinar',
      practice_title: t('console.finance.demo.practices.webinar'),
      scheduled_at: at.toISO() as string,
      session_date: at.toFormat('yyyy-MM-dd'),
      service_kind: 'webinar',
      master_name: 'Anna Lebedeva',
      price_cents: row.events_amount_cents,
    },
  ]
}

/** The invented invoice of one company, with its sessions and events. */
export function demoInvoice(
  companyId: string,
  month: string,
  half: FinanceHalf,
): CompanyInvoiceDetail {
  const company = DEMO_COMPANIES.find((c) => c.id === companyId)
  const row = rows(month, half).find((r) => r.company_id === companyId)
  if (!company || !row) throw new Error('finance demo: no such invoice')
  const sessions = lines(company, month, half, row.sessions)
  const counted = (outcome: FinanceSessionOutcome): number =>
    sessions.filter((line) => line.outcome === outcome).length
  const [first, last] = periodDays(month, half)
  const day = (n: number): string => monthStart(month).set({ day: n }).toFormat('yyyy-MM-dd')
  return {
    ...row,
    month,
    half,
    period_start: day(first),
    period_end: day(last),
    currency: INSTANCE.currency,
    counts: {
      attended: counted('attended'),
      late_cancel: counted('late_cancel'),
      no_show: counted('no_show'),
    },
    lines: sessions,
    event_lines: eventLines(row, month, half),
  }
}

/** Set or take back the "issued" mark, for as long as the page lives. */
export function demoSetIssued(
  companyId: string,
  month: string,
  half: FinanceHalf,
  issued: boolean,
): CompanyInvoiceRow {
  marks.set(`${month}:${half}:${companyId}`, issued ? DateTime.utc().toISO() : null)
  const row = rows(month, half).find((r) => r.company_id === companyId)
  if (!row) throw new Error('finance demo: no such invoice')
  return row
}
