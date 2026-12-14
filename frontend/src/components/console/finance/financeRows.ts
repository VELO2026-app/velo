// =============================================================================
// VELO Frontend -- what a finance table says, for the screen and the file (FE-419)
// =============================================================================
//
// The words of a row, its order and the states a figure can be in. The panels
// and the Excel files (financeSheets.ts) both read these, so the file cannot
// say something else than the screen. Nothing here adds up or multiplies:
// figures pass through as they arrived.
// =============================================================================

import {
  formatReportMoney,
  kindLines,
  previousMonthNumber,
} from '@/components/console/finance/reportFormat'
import { isAccrualRateState } from '@/api/financeReports'
import type {
  AccrualRow,
  Accruals,
  CompanyInvoiceDetail,
  CompanyInvoiceRow,
  MonthReport,
  SegmentFigures,
} from '@/api/types'
import { t } from '@/locales'

/** One line of the month report's table: a revenue line, the total, the fees or the margin. */
export interface ReportLine {
  id: string
  kind: 'segment' | 'service' | 'total' | 'costs' | 'margin'
  label: string
  /** "2 events" next to the label; empty -- the line has none. */
  events: string
  /** null -- the line has no count of sessions. */
  sessions: number | null
  /** Minor units; the fees are negative, money going out. */
  revenue_cents: number
  /** undefined -- the line has no share; null -- no figure (a dash). */
  share: number | null | undefined
  change: number | null | undefined
}

/** "2 events", or empty when there is none. */
export function eventsNote(count: number): string {
  return count > 0 ? t('console.finance.invoices.eventsCount', { n: count }) : ''
}

/** "vs October": the month before `month` (i18n:console.finance.report.versus.m10). */
export function reportVersus(month: string): string {
  return t(`console.finance.report.versus.m${previousMonthNumber(month)}`)
}

/** What the revenue or the fees are missing: companies with no price, masters with no rate. */
export function reportGaps(report: MonthReport): string[] {
  const gaps: string[] = []
  if (report.companies_without_price > 0) {
    gaps.push(t('console.finance.report.withoutPrice', { n: report.companies_without_price }))
  }
  if (report.masters_without_rate > 0) {
    gaps.push(t('console.finance.report.withoutRate', { n: report.masters_without_rate }))
  }
  return gaps
}

function segmentLines(segment: SegmentFigures): ReportLine[] {
  return [
    {
      id: segment.segment,
      kind: 'segment',
      label: t(`console.finance.report.segments.${segment.segment}`),
      events: eventsNote(segment.events),
      sessions: segment.sessions,
      revenue_cents: segment.revenue_cents,
      share: segment.share_pct,
      change: segment.change_pct,
    },
    ...kindLines(segment).map((line): ReportLine => ({
      // A kind's value is never empty: the line without one cannot collide.
      id: `${segment.segment}:${line.service_kind ?? ''}`,
      kind: 'service',
      label: line.label ?? t('console.finance.report.noKind'),
      events: '',
      sessions: line.sessions,
      revenue_cents: line.revenue_cents,
      share: line.share_pct,
      change: line.change_pct,
    })),
  ]
}

/** The two segments always arrive, so an empty month is told by its figures. */
function isEmptyReport(r: MonthReport): boolean {
  return (
    r.billable_sessions === 0 &&
    r.revenue_cents === 0 &&
    r.master_costs_cents === 0 &&
    r.segments.every((segment) => segment.events === 0)
  )
}

/** The lines of the month report's table, top to bottom; none for an empty month. */
export function reportLines(report: MonthReport): ReportLine[] {
  if (isEmptyReport(report)) return []
  const blank = { events: '', share: undefined }
  return [
    ...report.segments.flatMap(segmentLines),
    {
      ...blank,
      id: 'total',
      kind: 'total',
      label: t('console.finance.report.total'),
      sessions: report.billable_sessions,
      revenue_cents: report.revenue_cents,
      change: report.revenue_change_pct,
    },
    {
      ...blank,
      id: 'costs',
      kind: 'costs',
      label: t('console.finance.report.costs'),
      sessions: null,
      // Shown as money going out; `|| 0` keeps a zero from reading "-0".
      revenue_cents: -report.master_costs_cents || 0,
      change: undefined,
    },
    {
      ...blank,
      id: 'margin',
      kind: 'margin',
      label: t('console.finance.report.margin'),
      sessions: null,
      revenue_cents: report.margin_cents,
      change: report.margin_change_pct,
    },
  ]
}

/** A deleted school has no name left unless an invoice of it was marked. */
export function invoiceCompanyName(name: string | null): string {
  return name ?? t('console.finance.invoices.deletedCompany')
}

/**
 * The price of one session in the list of companies: minor units, or the words
 * where there is no single one (events alone and an empty row have none).
 */
export function invoiceUnitPrice(item: CompanyInvoiceRow): number | string {
  const state = item.price_state
  if (state === 'mixed' || state === 'missing') return t(`console.finance.unit.${state}`)
  return item.unit_price_cents ?? '—'
}

/**
 * "64 sessions x 40 + 2 events for 900" -- the price once, or why there is no
 * single one, and the events' own sum beside it.
 */
export function invoiceFormula(invoice: CompanyInvoiceDetail): string {
  const money = (cents: number): string => formatReportMoney(cents, invoice.currency)
  const state = invoice.price_state
  if (state === 'missing') return t('console.finance.invoices.sum.noPrice')
  if (state === 'empty') return t('console.finance.invoices.sum.nothing')
  const events =
    invoice.events > 0 && invoice.events_amount_cents !== null
      ? t('console.finance.invoices.sum.events', {
          n: invoice.events,
          amount: money(invoice.events_amount_cents),
        })
      : ''
  if (state === 'events') return events
  const sessions = t(`console.finance.invoices.sum.${state}`, {
    n: invoice.sessions,
    price: invoice.unit_price_cents === null ? '—' : money(invoice.unit_price_cents),
  })
  return events ? `${sessions} + ${events}` : sessions
}

/** An invoice of events alone has no session to filter or list. */
export function invoiceHasSessions(invoice: CompanyInvoiceDetail): boolean {
  return invoice.sessions > 0 || invoice.events === 0
}

/** A company event as the accruals list it: the API's line and whose it is. */
export type AccrualEvent = AccrualRow['event_lines'][number] & {
  /** Unique over the list: the master and the practice. */
  id: string
  /** The name of the master the rate is owed to. */
  master: string
}

/**
 * The company events of a month, one per line of a master's row (BE-342):
 * the masters in their table's order, each one's events as they arrived.
 */
export function accrualEvents(accruals: Accruals): AccrualEvent[] {
  return accruals.items.flatMap((item) =>
    item.event_lines.map((event) => ({
      ...event,
      id: `${item.master_id}:${event.practice_id}`,
      master: item.name,
    })),
  )
}

/**
 * The rate of one session of a master: minor units, or the words where there is
 * no single one (events alone and nothing at all have none).
 */
export function accrualRate(item: AccrualRow): number | string {
  const state = item.rate_state
  // A state a newer backend sends and the screen has no word for.
  if (!isAccrualRateState(state)) return '—'
  if (state === 'mixed' || state === 'missing') return t(`console.finance.unit.${state}`)
  return item.rate_cents ?? '—'
}
