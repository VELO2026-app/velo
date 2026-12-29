// =============================================================================
// VELO Frontend -- day keys (FE-302)
// =============================================================================
//
// A day key is a calendar day as 'YYYY-MM-DD'. Keys sort as dates, so "not
// before" is a string comparison. The helpers do calendar arithmetic (luxon),
// never 24-hour steps: a day with a DST change is still one day.
// =============================================================================

import { DateTime } from 'luxon'

const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/

/** True for a real calendar day in the 'YYYY-MM-DD' form (not '2026-02-30', not a date-time). */
export function isDayKey(value: string): boolean {
  return DAY_KEY.test(value) && DateTime.fromISO(value).isValid
}

/** The key `delta` calendar days from `key`. */
export function shiftDayKey(key: string, delta: number): string {
  return DateTime.fromISO(key).plus({ days: delta }).toFormat('yyyy-MM-dd')
}

/** Whole calendar days from `from` to `to` (negative when `to` is earlier). */
export function daysBetweenKeys(from: string, to: string): number {
  return Math.round(DateTime.fromISO(to).diff(DateTime.fromISO(from), 'days').days)
}

/** `key`, or today when `key` is earlier: the one rule "never before today". */
export function clampToToday(key: string, todayKey: string): string {
  return key < todayKey ? todayKey : key
}

/** Day pills a WeekStrip shows besides its month button (six columns in all). */
export const STRIP_VISIBLE_DAYS = 5

/**
 * The first pill of a strip brought to `key`: the day sits in the middle of the
 * five pills, or nearer the left edge when that would start the strip in the past.
 */
export function stripAnchorFor(key: string, todayKey: string): string {
  return clampToToday(shiftDayKey(key, -Math.floor(STRIP_VISIBLE_DAYS / 2)), todayKey)
}
