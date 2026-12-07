// =============================================================================
// VELO Frontend -- the list search of the demo build (FE-271)
// =============================================================================
//
// DEMO ONLY. Reached from api/adminListSearch.ts behind the __FINANCE_DEMO__
// literal, so a normal build does not carry this file. It stands in for the
// backend of BE-254: the rows are the real ones, filtered here. Facts the
// admin lists do not carry are invented from the row id -- a master's school
// (one of the schools of the console's schools demo, FE-357), a practice's
// format and what practiceExtrasDemo.ts adds to it (FE-370). Delete this file
// when the API ships.
// =============================================================================

import { DateTime } from 'luxon'
import { getAdminPractices, getMastersList, getUsersList } from '@/api/admin'
import type { AdminPracticeScope } from '@/api/admin'
import {
  PRACTICE_FORMATS,
  type FilterChoice,
  type MasterFilters,
  type PracticeFilters,
  type PracticeFormat,
  type RegistrationPeriod,
  type SearchedMaster,
  type SearchedPage,
  type SearchedPractice,
  type UserFilters,
} from '@/api/adminListSearch'
import type {
  AdminMasterListItem,
  AdminPracticeListItem,
  PaginatedUsersResponse,
  UserRole,
} from '@/api/types'
import {
  DEMO_EXTRA,
  pageOf,
  readEveryRow,
  seedOf,
  textMatches,
} from '@/components/console/demo/demoData'
import { demoPracticeExtras } from '@/components/console/content/practiceExtrasDemo'
import { demoSchools } from '@/components/console/finance/financeCompaniesDemo'
import { parseMethods } from '@/utils/methodTaxonomy'

/** The invented schools of the demo, the same the schools table lists. */
export function demoSchoolChoices(): FilterChoice[] {
  const { items } = demoSchools({ kind: 'school', limit: 100, offset: 0 })
  return items.map(({ id, name }) => ({ id, name }))
}

/** One of the demo schools for a master, or none. */
function schoolOf(masterId: string): FilterChoice | undefined {
  const schools = demoSchoolChoices()
  return schools[seedOf(`${DEMO_EXTRA}${masterId}`) % (schools.length + 1)]
}

/** The invented format of a practice. */
export function demoPracticeFormat(practiceId: string): PracticeFormat {
  // A recording is rare in the lists, so it is not invented.
  const offered = PRACTICE_FORMATS.filter((format) => format !== 'replay')
  return offered[seedOf(practiceId) % offered.length] as PracticeFormat
}

const fullName = (first?: string | null, last?: string | null): string =>
  [first, last].filter(Boolean).join(' ')

function withSchool(master: AdminMasterListItem): SearchedMaster {
  return { ...master, school_name: schoolOf(master.id)?.name ?? null }
}

/** Masters of one status that match; with no filter set, the server's own page. */
export async function demoSearchMasters(
  status: 'pending' | 'verified' | 'rejected' | undefined,
  filters: MasterFilters,
  limit: number,
  offset: number,
): Promise<SearchedPage<SearchedMaster>> {
  if (!filters.q.trim() && !filters.direction && !filters.school) {
    const page = await getMastersList(status, limit, offset)
    return { ...page, items: page.items.map(withSchool) }
  }
  const all = await readEveryRow((l, o) => getMastersList(status, l, o))
  const found = all.filter(
    (m) =>
      textMatches(filters.q, fullName(m.first_name, m.last_name), m.account_email, m.telegram_id) &&
      (!filters.direction ||
        parseMethods(m.methods ?? []).directions.some((d) => d === filters.direction)) &&
      (!filters.school || schoolOf(m.id)?.id === filters.school),
  )
  return pageOf(found.map(withSchool), limit, offset)
}

const PERIOD_DAYS: Record<RegistrationPeriod, number> = { week: 7, month: 30, quarter: 90 }

/** Users of one role and activity that match; with no filter set, the server's own page. */
export async function demoSearchUsers(
  role: UserRole | undefined,
  isActive: boolean | undefined,
  filters: UserFilters,
  limit: number,
  offset: number,
): Promise<PaginatedUsersResponse> {
  if (!filters.q.trim() && !filters.registered) return getUsersList(role, limit, offset, isActive)
  const all = await readEveryRow((l, o) => getUsersList(role, l, o, isActive))
  const since = filters.registered
    ? DateTime.now().minus({ days: PERIOD_DAYS[filters.registered] })
    : null
  const found = all.filter(
    (u) =>
      textMatches(
        filters.q,
        fullName(u.first_name, u.last_name),
        u.phone,
        u.email,
        u.telegram_id,
      ) &&
      (since === null || DateTime.fromISO(u.created_at) >= since),
  )
  return pageOf(found, limit, offset)
}

function withFormat(practice: AdminPracticeListItem): SearchedPractice {
  return {
    ...practice,
    ...demoPracticeExtras(practice.id),
    practice_type: demoPracticeFormat(practice.id),
  }
}

/** The day a practice falls on in its own time zone, as the table dates it. */
const dayOf = (practice: AdminPracticeListItem): string =>
  DateTime.fromISO(practice.scheduled_at, { zone: practice.timezone }).toFormat('yyyy-MM-dd')

function practiceMatches(practice: SearchedPractice, filters: PracticeFilters): boolean {
  if (!textMatches(filters.q, practice.title)) return false
  if (filters.direction && practice.direction !== filters.direction) return false
  // The list names the master and carries no id: the demo's id is the name.
  if (filters.master && practice.master_name !== filters.master) return false
  if (filters.format && practice.practice_type !== filters.format) return false
  const day = dayOf(practice)
  if (filters.from && day < filters.from) return false
  return !filters.to || day <= filters.to
}

/** Practices of one scope that match; with no filter set, the screen's own page. */
export async function demoSearchPractices(
  scope: AdminPracticeScope,
  filters: PracticeFilters,
  limit: number,
  offset: number,
  unfiltered: () => Promise<SearchedPage<AdminPracticeListItem>>,
): Promise<SearchedPage<SearchedPractice>> {
  const set = Object.values(filters).some((value) => String(value).trim() !== '')
  if (!set) {
    const page = await unfiltered()
    return { ...page, items: page.items.map(withFormat) }
  }
  const all = await readEveryRow((l, o) => getAdminPractices(scope, l, o))
  // The API lists newest first; upcoming practices are shown nearest first.
  if (scope === 'upcoming') all.reverse()
  const found = all.map(withFormat).filter((practice) => practiceMatches(practice, filters))
  return pageOf(found, limit, offset)
}

/** The masters who have a practice in the list. */
export async function demoPracticeMasterChoices(): Promise<FilterChoice[]> {
  const all = await readEveryRow((l, o) => getAdminPractices('all', l, o))
  const names = [...new Set(all.map((practice) => practice.master_name))]
  return names.sort((a, b) => a.localeCompare(b)).map((name) => ({ id: name, name }))
}
