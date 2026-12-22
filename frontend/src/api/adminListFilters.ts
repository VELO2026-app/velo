// =============================================================================
// VELO Frontend -- the filters of the console lists (FE-271, BE-254)
// =============================================================================
//
// What the masters, users and practices lists of the admin filter by, and the
// query parameters each filter becomes. The lists and their tab counters
// (`/counts`) take the same ones, so both build them here. An empty string is
// "not set" and sends nothing: a list without filters asks what it always asked.
// =============================================================================

import type { PracticeType } from '@/api/types'

/** The practice types the filter offers (backend `PracticeType`). */
export const PRACTICE_FORMATS = [
  'live',
  'series',
  'one_on_one',
  'replay',
] as const satisfies readonly PracticeType[]

/** How far back a registration may lie; none -- any time. */
export const REGISTRATION_PERIODS = ['week', 'month', 'quarter'] as const

/** One registration period of the users filter. */
export type RegistrationPeriod = (typeof REGISTRATION_PERIODS)[number]

/** The longest search text the lists take; a longer one is a 422. */
export const SEARCH_TEXT_MAX = 100

/** The masters filters; an empty string is "not set". */
export interface MasterFilters {
  /** A part of a name, email, phone, Telegram username or id. */
  q: string
  /** A direction value of the practice catalog. */
  direction: string
  /** A school id. */
  school: string
}

/** The users filters; an empty string is "not set". */
export interface UserFilters {
  /** As for the masters. */
  q: string
  registered: RegistrationPeriod | ''
}

/** The practices filters; an empty string is "not set". */
export interface PracticeFilters {
  /** A part of the title. */
  q: string
  direction: string
  /** A master id. */
  master: string
  format: PracticeType | ''
  /** First day of the instance, `YYYY-MM-DD`, included. */
  from: string
  /** Last day of the instance, `YYYY-MM-DD`, included. */
  to: string
}

/** The masters list and its counters without a filter. */
export const NO_MASTER_FILTERS: MasterFilters = { q: '', direction: '', school: '' }

/** The users list and its counters without a filter. */
export const NO_USER_FILTERS: UserFilters = { q: '', registered: '' }

/** The practices list and its counters without a filter. */
export const NO_PRACTICE_FILTERS: PracticeFilters = {
  q: '',
  direction: '',
  master: '',
  format: '',
  from: '',
  to: '',
}

/** An unset filter as buildQuery skips it. */
const orUnset = (value: string): string | undefined => value || undefined

/** The query parameters of the masters filters. */
export function masterFilterParams(filters: MasterFilters) {
  return {
    q: orUnset(filters.q),
    direction: orUnset(filters.direction),
    school_id: orUnset(filters.school),
  }
}

/** The query parameters of the users filters. */
export function userFilterParams(filters: UserFilters) {
  return { q: orUnset(filters.q), registered: orUnset(filters.registered) }
}

/** The query parameters of the practices filters. */
export function practiceFilterParams(filters: PracticeFilters) {
  return {
    q: orUnset(filters.q),
    direction: orUnset(filters.direction),
    master_id: orUnset(filters.master),
    practice_type: orUnset(filters.format),
    date_from: orUnset(filters.from),
    date_to: orUnset(filters.to),
  }
}
