// =============================================================================
// VELO Frontend -- search and filters of the console lists (FE-271)
// =============================================================================
//
// PROPOSED CONTRACT, NOT AN EXISTING API (BE-254). `GET /admin/masters/list`,
// `/admin/users` and `/admin/practices` filter by status, role, activity and
// scope only. The frontend's proposal, not part of generated.ts:
//   masters:   ?q= &direction= &school_id=     rows carry `school_name`
//   users:     ?q= &registered_from=
//   practices: ?q= &direction= &master_id= &practice_type= &date_from= &date_to=
//              rows carry `practice_type` and the facts of api/adminPracticeExtras.ts
// BE-254 also asks `q` to match a phone and a @username: master rows would need
// `phone` and `username`, user rows `username`. The lists carry neither today,
// so the demo matches names, emails and Telegram ids (and a user's phone).
// When the backend ships it, the functions here become HTTP requests and the
// screens stay as they are.
//
// Until then only a demo build answers (VITE_FINANCE_DEMO=true at build time):
// a lazy module reads the real lists whole and filters them in the browser. A
// normal build does not contain it and its screens have no search.
// =============================================================================

import type { AdminPracticeScope } from '@/api/admin'
import type { PracticeExtras } from '@/api/adminPracticeExtras'
import type {
  AdminMasterListItem,
  AdminPracticeListItem,
  PaginatedUsersResponse,
  UserRole,
} from '@/api/types'

/** The session formats of the catalog (backend `PracticeType`). */
export const PRACTICE_FORMATS = ['live', 'series', 'one_on_one', 'replay'] as const

/** One session format. */
export type PracticeFormat = (typeof PRACTICE_FORMATS)[number]

/** How far back a registration may lie; none -- any time. */
export const REGISTRATION_PERIODS = ['week', 'month', 'quarter'] as const

/** One registration period of the users filter. */
export type RegistrationPeriod = (typeof REGISTRATION_PERIODS)[number]

/** The masters filters; an empty string is "not set". */
export interface MasterFilters {
  q: string
  /** A direction value of the practice catalog. */
  direction: string
  /** A school id. */
  school: string
}

/** The users filters; an empty string is "not set". */
export interface UserFilters {
  q: string
  registered: RegistrationPeriod | ''
}

/** The practices filters; an empty string is "not set". */
export interface PracticeFilters {
  q: string
  direction: string
  /** A master id. */
  master: string
  format: PracticeFormat | ''
  /** First day, `YYYY-MM-DD`, included. */
  from: string
  /** Last day, `YYYY-MM-DD`, included. */
  to: string
}

/** A choice of a filter: its value and its name. */
export interface FilterChoice {
  id: string
  name: string
}

/** A masters row as the search answers it. */
export type SearchedMaster = AdminMasterListItem & { school_name: string | null }

/** A practices row as the search answers it. */
export type SearchedPractice = AdminPracticeListItem &
  PracticeExtras & { practice_type: PracticeFormat }

/** One page of a searched list. */
export interface SearchedPage<T> {
  items: T[]
  total: number
  limit: number
  offset: number
}

/** A normal build has no source of searched lists. */
function noSource(): never {
  throw new Error('list search: this build has no data source')
}

/**
 * One page of the masters of one verification status that match the filters.
 *
 * @returns the page; a normal build has no source and rejects (its screens
 *   never ask)
 */
export async function searchMasters(
  status: 'pending' | 'verified' | 'rejected' | undefined,
  filters: MasterFilters,
  limit: number,
  offset: number,
): Promise<SearchedPage<SearchedMaster>> {
  // The literal guards each import: a normal build drops the demo chunk.
  if (__FINANCE_DEMO__) {
    const { demoSearchMasters } = await import('@/components/console/people/listSearchDemo')
    return demoSearchMasters(status, filters, limit, offset)
  }
  return noSource()
}

/** The schools the masters filter offers. */
export async function getSchoolChoices(): Promise<FilterChoice[]> {
  if (__FINANCE_DEMO__) {
    const { demoSchoolChoices } = await import('@/components/console/people/listSearchDemo')
    return demoSchoolChoices()
  }
  return noSource()
}

/** One page of the users of one role and activity that match the filters. */
export async function searchUsers(
  role: UserRole | undefined,
  isActive: boolean | undefined,
  filters: UserFilters,
  limit: number,
  offset: number,
): Promise<PaginatedUsersResponse> {
  if (__FINANCE_DEMO__) {
    const { demoSearchUsers } = await import('@/components/console/people/listSearchDemo')
    return demoSearchUsers(role, isActive, filters, limit, offset)
  }
  return noSource()
}

/**
 * One page of the practices of one scope that match the filters.
 *
 * @param unfiltered - the page of the scope as the screen reads it today;
 *   asked when no filter is set
 */
export async function searchPractices(
  scope: AdminPracticeScope,
  filters: PracticeFilters,
  limit: number,
  offset: number,
  unfiltered: () => Promise<SearchedPage<AdminPracticeListItem>>,
): Promise<SearchedPage<SearchedPractice>> {
  if (__FINANCE_DEMO__) {
    const { demoSearchPractices } = await import('@/components/console/people/listSearchDemo')
    return demoSearchPractices(scope, filters, limit, offset, unfiltered)
  }
  return noSource()
}

/** The masters the practices filter offers. */
export async function getPracticeMasterChoices(): Promise<FilterChoice[]> {
  if (__FINANCE_DEMO__) {
    const { demoPracticeMasterChoices } = await import('@/components/console/people/listSearchDemo')
    return demoPracticeMasterChoices()
  }
  return noSource()
}
