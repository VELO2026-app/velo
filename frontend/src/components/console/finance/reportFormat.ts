// =============================================================================
// VELO Frontend -- how the finance reports write money, changes and periods
// =============================================================================
//
// Formatting only. Every figure arrives ready from the data layer
// (api/financeReports.ts); nothing here adds, subtracts or compares amounts.
// =============================================================================

import { DateTime } from 'luxon'
import { getLocale } from '@/locales'

/**
 * An amount in minor units with its currency sign: whole when there are no
 * minor units ("736 800 ₴"), with two digits when there are. A negative one
 * takes the same minus sign as a negative change.
 *
 * @param cents - minor units of `currency`
 * @param currency - ISO 4217 code, from the data
 */
export function formatReportMoney(
  cents: number,
  currency: string,
  locale: string = getLocale(),
): string {
  const digits = cents % 100 === 0 ? 0 : 2
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency,
    currencyDisplay: 'narrowSymbol',
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })
    .format(cents / 100)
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

/** The sign of a currency as the amounts are written, from the data's ISO 4217 code. */
export function currencySign(currency: string, locale: string = getLocale()): string {
  const parts = new Intl.NumberFormat(locale, {
    style: 'currency',
    currency,
    currencyDisplay: 'narrowSymbol',
  }).formatToParts(0)
  return parts.find((part) => part.type === 'currency')?.value ?? currency
}
