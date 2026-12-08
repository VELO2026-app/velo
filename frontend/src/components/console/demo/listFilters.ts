// =============================================================================
// VELO Frontend -- the list filters in the URL (FE-271)
// =============================================================================
//
// The filters of the console lists live in the route query, like the tabs, so
// a reload, a link and Back keep them. A value outside a closed set is read as
// "not set". Demo builds only (api/adminListSearch.ts).
// =============================================================================

import type { LocationQuery } from 'vue-router'
import {
  PRACTICE_FORMATS,
  REGISTRATION_PERIODS,
  type MasterFilters,
  type PracticeFilters,
  type UserFilters,
} from '@/api/adminListSearch'

function text(value: LocationQuery[string] | undefined): string {
  return typeof value === 'string' ? value : ''
}

function oneOf<T extends string>(
  value: LocationQuery[string] | undefined,
  allowed: readonly T[],
): T | '' {
  return allowed.find((candidate) => candidate === value) ?? ''
}

function day(value: LocationQuery[string] | undefined): string {
  const raw = text(value)
  return /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : ''
}

/** The masters filters the URL names (`?q=&dir=&school=`). */
export function masterFiltersOf(query: LocationQuery): MasterFilters {
  return { q: text(query.q), direction: text(query.dir), school: text(query.school) }
}

/** The users filters the URL names (`?q=&reg=`). */
export function userFiltersOf(query: LocationQuery): UserFilters {
  return { q: text(query.q), registered: oneOf(query.reg, REGISTRATION_PERIODS) }
}

/** The practices filters the URL names (`?q=&dir=&master=&format=&from=&to=`). */
export function practiceFiltersOf(query: LocationQuery): PracticeFilters {
  return {
    q: text(query.q),
    direction: text(query.dir),
    master: text(query.master),
    format: oneOf(query.format, PRACTICE_FORMATS),
    from: day(query.from),
    to: day(query.to),
  }
}

/** Whether any filter is set. */
export function anyFilterSet(filters: object): boolean {
  return Object.values(filters).some((value) => value !== '')
}
