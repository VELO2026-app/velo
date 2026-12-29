// =============================================================================
// VELO Frontend -- the list filters in the URL (FE-271)
// =============================================================================
//
// The filters of the console lists live in the route query, like the tabs, so
// a reload, a link and Back keep them. A value the API would refuse (outside a
// closed set, no id, no date of 2000-2100, a text too long) is read as "not
// set" or cut, so a mistyped link shows a list and not an error.
// =============================================================================

import type { LocationQuery } from 'vue-router'
import {
  PRACTICE_FORMATS,
  REGISTRATION_PERIODS,
  SEARCH_TEXT_MAX,
  type MasterFilters,
  type PracticeFilters,
  type UserFilters,
} from '@/api/adminListFilters'
import { REASON_CODES, type ReportReasonCode } from '@/utils/reportReasons'

function text(value: LocationQuery[string] | undefined): string {
  return typeof value === 'string' ? value : ''
}

function oneOf<T extends string>(
  value: LocationQuery[string] | undefined,
  allowed: readonly T[],
): T | '' {
  return allowed.find((candidate) => candidate === value) ?? ''
}

/** The first and last day the API filters by (admin/practices/router.py _FilterDay). */
export const FILTER_DAY_MIN = '2000-01-01'
export const FILTER_DAY_MAX = '2100-12-31'

/** Whether the text is a day the API filters by: `YYYY-MM-DD`, 2000 to 2100. */
export function isFilterDay(value: string): boolean {
  if (!/^(20\d{2}|2100)-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(`${value}T00:00:00Z`)
  // 30 February parses as 1 March in some engines: the day must come back.
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value)
}

function day(value: LocationQuery[string] | undefined): string {
  const raw = text(value)
  return isFilterDay(raw) ? raw : ''
}

function search(value: LocationQuery[string] | undefined): string {
  return text(value).trim().slice(0, SEARCH_TEXT_MAX)
}

/** The longest direction value the API takes. */
const DIRECTION_MAX = 50

function direction(value: LocationQuery[string] | undefined): string {
  return text(value).slice(0, DIRECTION_MAX)
}

function id(value: LocationQuery[string] | undefined): string {
  const raw = text(value)
  return /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i.test(raw) ? raw : ''
}

/** The masters filters the URL names (`?q=&dir=&school=`). */
export function masterFiltersOf(query: LocationQuery): MasterFilters {
  return { q: search(query.q), direction: direction(query.dir), school: id(query.school) }
}

/** The users filters the URL names (`?q=&reg=`). */
export function userFiltersOf(query: LocationQuery): UserFilters {
  return { q: search(query.q), registered: oneOf(query.reg, REGISTRATION_PERIODS) }
}

/** The practices filters the URL names (`?q=&dir=&master=&format=&from=&to=`). */
export function practiceFiltersOf(query: LocationQuery): PracticeFilters {
  return {
    q: search(query.q),
    direction: direction(query.dir),
    master: id(query.master),
    format: oneOf(query.format, PRACTICE_FORMATS),
    from: day(query.from),
    to: day(query.to),
  }
}

/** The complaint reason the URL names (`?reason=`). */
export function reportReasonOf(query: LocationQuery): ReportReasonCode | '' {
  return oneOf(query.reason, REASON_CODES)
}

/** Whether any filter is set. */
export function anyFilterSet(filters: object): boolean {
  return Object.values(filters).some((value) => value !== '')
}
