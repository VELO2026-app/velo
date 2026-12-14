// =============================================================================
// VELO Frontend -- how the finance reports write money, changes and periods
// =============================================================================
//
// Presentation only. Every figure arrives ready from the data layer
// (api/financeReports.ts); nothing here adds, subtracts or compares amounts.
// =============================================================================

import { DateTime } from 'luxon'
import type { KindFigures, SegmentFigures } from '@/api/types'
import { getLocale } from '@/locales'

/**
 * The service-kind lines to write under a segment of the month report. A single
 * line without a kind (an instance with no catalog) would only repeat the
 * segment's own, so the segment stays whole.
 */
export function kindLines(segment: SegmentFigures): KindFigures[] {
  const lines = segment.service_kinds
  return lines.length === 1 && lines[0]?.service_kind === null ? [] : lines
}

/**
 * The currencies whose minor unit is not a hundredth (ISO 4217); every other
 * one has two decimals. Not Intl's own digits: CLDR rounds several two-decimal
 * currencies (HUF, IDR) to whole units, which would misread their minor units.
 */
const MINOR_DIGITS: Record<string, number> = {
  ...Object.fromEntries(
    'BIF CLP DJF GNF ISK JPY KMF KRW PYG RWF UGX UYI VND VUV XAF XOF XPF'
      .split(' ')
      .map((code) => [code, 0]),
  ),
  ...Object.fromEntries('BHD IQD JOD KWD LYD OMR TND'.split(' ').map((code) => [code, 3])),
  CLF: 4,
  UYW: 4,
}

/** The decimals of a currency's minor unit (ISO 4217), for the screens and the files. */
export function minorDigits(currency: string): number {
  return MINOR_DIGITS[currency.toUpperCase()] ?? 2
}

/**
 * An amount in minor units with its currency sign: whole when there are no
 * minor units ("736 800 ₴"), with the currency's decimals when there are. A
 * negative one takes the same minus sign as a negative change.
 *
 * @param cents - minor units of `currency`
 * @param currency - ISO 4217 code, from the data
 */
export function formatReportMoney(
  cents: number,
  currency: string,
  locale: string = getLocale(),
): string {
  const decimals = minorDigits(currency)
  const unit = 10 ** decimals
  const digits = cents % unit === 0 ? 0 : decimals
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency,
    currencyDisplay: 'narrowSymbol',
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })
    .format(cents / unit)
    .replace('-', '−')
}

/** A change in whole percent with its sign: "+18%", "−4%", "0%". */
export function formatChange(percent: number): string {
  const sign = percent > 0 ? '+' : percent < 0 ? '−' : ''
  return `${sign}${Math.abs(percent)}%`
}

/** The first letter in upper case: a month name or a phrase that opens a header. */
export function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1)
}

const monthOf = (month: string): DateTime => DateTime.fromFormat(month, 'yyyy-MM')

/** A month as the stepper names it: "November 2026". */
export function formatMonth(month: string, locale: string = getLocale()): string {
  return capitalize(monthOf(month).toFormat('LLLL yyyy', { locale }))
}

/** A month under a chart column: the first three letters of its name. */
export function formatMonthShort(month: string, locale: string = getLocale()): string {
  return monthOf(month).toFormat('LLLL', { locale }).slice(0, 3)
}

/**
 * A billing period as words: "1-15 November", in the locale's order and case.
 *
 * @param start - first day, `YYYY-MM-DD`
 * @param end - last day, `YYYY-MM-DD`
 */
export function formatPeriod(start: string, end: string, locale: string = getLocale()): string {
  const day = (date: string): Date => DateTime.fromISO(date, { zone: 'utc' }).toJSDate()
  return new Intl.DateTimeFormat(locale, {
    day: 'numeric',
    month: 'long',
    timeZone: 'UTC',
  }).formatRange(day(start), day(end))
}

/** The number (1-12) of the month before `month`. */
export function previousMonthNumber(month: string): number {
  return monthOf(month).minus({ months: 1 }).month
}
