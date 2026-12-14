// =============================================================================
// VELO Frontend -- the Excel files of the finance screens (FE-419)
// =============================================================================
//
// Four files, each built from the answer the screen already holds: the month
// report, the invoices of a half of a month, one company's invoice, the
// masters' accruals. Headers are the screen's own texts, in the admin's
// language with the brand's wording; the rows and the states of a figure come
// from financeRows.ts. Every amount is the API's: nothing is added up here.
//
// The header is the first row of a file; the period and what a table is
// missing stand under it. A company's cell holds its name alone, so a count of
// events is a column: the accounting program matches a company by that cell.
// A company's file has the screen's two tables in the screen's column order:
// its events, then its sessions -- all of them, whatever outcome the screen
// shows, and a line under the tables says so. The accruals' file has the
// screen's two tables too: the masters with their totals, then the company
// events behind them. An event is not a row among the masters: that column of
// sums would count it twice.
// =============================================================================

import {
  changeCell,
  countCell,
  dayCell,
  headerCell,
  moneyCell,
  noteRows,
  shareCell,
  type ExcelCell,
  type ExcelSheet,
} from '@/components/console/finance/excelFile'
import {
  accrualEvents,
  accrualRate,
  invoiceCompanyName,
  invoiceFormula,
  invoiceHasSessions,
  invoiceUnitPrice,
  reportGaps,
  reportLines,
  reportVersus,
  type ReportLine,
} from '@/components/console/finance/financeRows'
import { formatDay } from '@/components/console/finance/financeFormat'
import { capitalize, formatMonth, formatPeriod } from '@/components/console/finance/reportFormat'
import type { Accruals, CompanyInvoiceDetail, CompanyInvoices, MonthReport } from '@/api/types'
import { t } from '@/locales'

/** "2026-11 01-15": a half of a month as a file name writes it. */
function periodStamp(start: string, end: string): string {
  return `${start.slice(0, 7)} ${start.slice(8)}-${end.slice(8)}`
}

/** The text of a label with the count of events next to it. */
function withEvents(label: string, events: string): string {
  return events ? `${label} · ${events}` : label
}

/** The month report: item, sessions, revenue, share, change against the month before. */
export function reportSheet(report: MonthReport): ExcelSheet {
  const title = t('console.finance.tabs.report')
  const header = [
    t('console.finance.report.table.line'),
    t('console.finance.report.table.sessions'),
    t('console.finance.report.revenue'),
    t('console.finance.report.table.share'),
    capitalize(reportVersus(report.month)),
  ].map(headerCell)

  const row = (line: ReportLine): ExcelCell[] => {
    const { kind, share, change } = line
    return [
      {
        value: withEvents(line.label, line.events),
        bold: kind === 'segment' || kind === 'total' || kind === 'margin',
        indent: kind === 'service' ? 1 : 0,
      },
      line.sessions === null ? null : countCell(line.sessions),
      moneyCell(line.revenue_cents, report.currency),
      share === undefined ? null : share === null ? '—' : shareCell(share),
      change === undefined ? null : change === null ? '—' : changeCell(change),
    ]
  }
  const lines = reportLines(report).map(row)

  return {
    name: `${title} ${report.month}`,
    title,
    widths: [36, 10, 16, 10, 16],
    rows: [
      header,
      ...(lines.length > 0 ? lines : [[t('console.finance.report.empty')]]),
      ...noteRows([formatMonth(report.month), ...reportGaps(report)]),
    ],
  }
}

/** The invoices of a half of a month: company, sessions, events, price, sum, status. */
export function invoicesSheet(invoices: CompanyInvoices): ExcelSheet {
  const title = t('console.finance.tabs.invoices')
  const { currency } = invoices
  const header = [
    'columns.company',
    'columns.sessions',
    'file.events',
    'columns.price',
    'columns.amount',
    'columns.status',
  ].map((key) => headerCell(t(`console.finance.invoices.${key}`)))

  const items = invoices.items.map((item): ExcelCell[] => {
    const price = invoiceUnitPrice(item)
    return [
      invoiceCompanyName(item.company_name),
      countCell(item.sessions),
      countCell(item.events),
      typeof price === 'number' ? moneyCell(price, currency) : price,
      item.amount_cents === null ? '—' : moneyCell(item.amount_cents, currency),
      t(`console.finance.invoices.status.${item.status}`),
    ]
  })
  const total: ExcelCell[] = [
    { value: t('console.finance.invoices.total'), bold: true },
    countCell(invoices.total_sessions),
    countCell(invoices.total_events),
    null,
    moneyCell(invoices.total_amount_cents, currency),
    null,
  ]
  const missing = invoices.companies_without_price

  return {
    name: `${title} ${periodStamp(invoices.period_start, invoices.period_end)}`,
    title,
    widths: [36, 10, 14, 16, 16, 20],
    rows: [
      header,
      ...(items.length > 0 ? [...items, total] : [[t('console.finance.invoices.empty')]]),
      ...noteRows([
        formatPeriod(invoices.period_start, invoices.period_end),
        ...(missing > 0 ? [t('console.finance.invoices.withoutPrice', { n: missing })] : []),
      ]),
    ],
  }
}

/**
 * One company's invoice: its events at their agreed prices, then its sessions
 * (date, employee, session, price, outcome) and the sum under them.
 *
 * @param name - the company as the screen names it
 * @param timeZone - the admin's zone: the day of the "issued" mark is read in it
 */
export function invoiceSheet(
  invoice: CompanyInvoiceDetail,
  name: string,
  timeZone: string | undefined,
): ExcelSheet {
  const { currency } = invoice
  const column = (key: string): ExcelCell => headerCell(t(`console.finance.invoices.${key}`))
  // A line's `session_date` is the instance's day, the one its price and its half
  // are picked by: written as it is, no zone moves it.
  const day = (sessionDate: string): ExcelCell => dayCell(sessionDate, 'UTC')
  const price = (cents: number | null): ExcelCell =>
    cents === null ? t('console.finance.unit.missing') : moneyCell(cents, currency)
  const rows: ExcelCell[][] = []
  const hasSessions = invoiceHasSessions(invoice)

  if (invoice.event_lines.length > 0) {
    rows.push(['events.date', 'file.event', 'file.master', 'events.price'].map(column))
    for (const event of invoice.event_lines) {
      rows.push([
        day(event.session_date),
        event.practice_title,
        event.master_name,
        price(event.price_cents),
      ])
    }
  }

  if (hasSessions) {
    if (rows.length > 0) rows.push([])
    rows.push(
      ['lines.date', 'file.member', 'file.session', 'lines.price', 'lines.outcome'].map(column),
    )
    for (const line of invoice.lines) {
      rows.push([
        day(line.session_date),
        line.member_name,
        line.practice_title,
        price(line.price_cents),
        t(`console.finance.invoices.outcome.${line.outcome}`),
      ])
    }
    if (invoice.lines.length === 0) rows.push([t('console.finance.invoices.lines.empty')])
  }

  const period = formatPeriod(invoice.period_start, invoice.period_end)
  const issued = invoice.issued_at
    ? [t('console.finance.invoices.issuedOn', { date: formatDay(invoice.issued_at, timeZone) })]
    : []

  return {
    name: `${name} ${periodStamp(invoice.period_start, invoice.period_end)}`,
    title: name,
    widths: [12, 28, 36, 14, 18],
    rows: [
      ...rows,
      [],
      [
        { value: t('console.finance.invoices.total'), bold: true },
        null,
        null,
        invoice.amount_cents === null ? '—' : moneyCell(invoice.amount_cents, currency),
      ],
      ...noteRows([
        `${name} · ${period}`,
        ...(hasSessions ? [t('console.finance.invoices.file.allOutcomes')] : []),
        invoiceFormula(invoice),
        ...issued,
        ...(invoice.changed_since_issue ? [t('console.finance.invoices.changed')] : []),
      ]),
    ],
  }
}

/** The company events under the masters' table; nothing without events. */
function accrualEventRows(accruals: Accruals): ExcelCell[][] {
  const events = accrualEvents(accruals)
  if (events.length === 0) return []
  const header = ['columns.master', 'events.date', 'events.event', 'events.company', 'events.rate']
  return [
    [],
    header.map((key) => headerCell(t(`console.finance.accruals.${key}`))),
    ...events.map((event): ExcelCell[] => [
      event.master,
      // The instance's day, as the invoice's lines: no zone moves it.
      dayCell(event.session_date, 'UTC'),
      event.practice_title,
      event.company_name,
      event.rate_cents === null
        ? t('console.finance.unit.missing')
        : moneyCell(event.rate_cents, accruals.currency),
    ]),
  ]
}

/**
 * The accruals of a month: one row per master and the totals under them, then
 * one row per company event.
 */
export function accrualsSheet(accruals: Accruals): ExcelSheet {
  const title = t('console.finance.tabs.accruals')
  const { currency, totals } = accruals
  const header = ['master', 'attended', 'late', 'payable', 'events', 'rate', 'accrued'].map((key) =>
    headerCell(t(`console.finance.accruals.columns.${key}`)),
  )

  const items = accruals.items.map((item): ExcelCell[] => {
    const rate = accrualRate(item)
    return [
      item.name,
      countCell(item.attended),
      countCell(item.late_cancel_and_no_show),
      countCell(item.payable_sessions),
      countCell(item.events),
      typeof rate === 'number' ? moneyCell(rate, currency) : rate,
      item.accrued_cents === null ? '—' : moneyCell(item.accrued_cents, currency),
    ]
  })
  const total: ExcelCell[] = [
    { value: t('console.finance.accruals.total', { n: totals.masters }), bold: true },
    countCell(totals.attended),
    countCell(totals.late_cancel_and_no_show),
    countCell(totals.payable_sessions),
    countCell(totals.events),
    null,
    moneyCell(totals.accrued_cents, currency),
  ]
  const missing = totals.masters_without_rate

  return {
    name: `${title} ${accruals.month}`,
    title,
    // The events' table shares the columns: its title and company need the room.
    widths: [32, 12, 36, 28, 14, 14, 16],
    rows: [
      header,
      ...(items.length > 0 ? [...items, total] : [[t('console.finance.accruals.empty')]]),
      ...accrualEventRows(accruals),
      ...noteRows([
        formatMonth(accruals.month),
        ...(missing > 0 ? [t('console.finance.accruals.tiles.withoutRate', { n: missing })] : []),
      ]),
    ],
  }
}
