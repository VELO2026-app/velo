// =============================================================================
// VELO Frontend -- the list search of the demo build, its filtering (FE-271)
// =============================================================================
//
// The demo stands in for the backend: it reads the real lists whole and
// filters them here. @/api/admin is the mocked boundary.
// =============================================================================

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import * as adminApi from '@/api/admin'
import type { AdminMasterListItem, AdminPracticeListItem, AdminUserListItem } from '@/api/types'
import type { PracticeFilters } from '@/api/adminListSearch'
import {
  anyFilterSet,
  practiceFiltersOf,
  userFiltersOf,
} from '@/components/console/demo/listFilters'
import {
  demoPracticeMasterChoices,
  demoSearchMasters,
  demoSearchPractices,
  demoSearchUsers,
} from '@/components/console/people/listSearchDemo'
import { applyTaxonomyCatalog } from '@/utils/methodTaxonomy'
import { TEST_CATALOG } from '@/utils/taxonomy.test.fixture'

vi.mock('@/api/admin')

// A master's methods are stored as the labels of the directions; the catalog
// the screen's query loads first (queries/admin.ts) tells which.
const THERAPY = 'Терапия'
const MEDITATION = 'Медитация'

const master = (over: Partial<AdminMasterListItem>): AdminMasterListItem =>
  ({
    id: 'm1',
    first_name: 'Anna',
    last_name: 'Lebedeva',
    account_email: null,
    telegram_id: 111,
    methods: [],
    ...over,
  }) as AdminMasterListItem

const user = (over: Partial<AdminUserListItem>): AdminUserListItem =>
  ({
    id: 'u1',
    first_name: 'Ksenia',
    last_name: 'Morozova',
    phone: null,
    email: null,
    telegram_id: 501,
    created_at: new Date().toISOString(),
    ...over,
  }) as AdminUserListItem

const practice = (over: Partial<AdminPracticeListItem>): AdminPracticeListItem =>
  ({
    id: 'p1',
    title: 'Morning breath',
    direction: 'meditation',
    master_name: 'Anna Lebedeva',
    scheduled_at: '2026-12-10T09:00:00Z',
    timezone: 'UTC',
    ...over,
  }) as AdminPracticeListItem

/** An offset-paged server over a fixed list, one row at a time at most `cap`. */
function paged<T>(rows: T[], limit: number, offset: number, cap = 100) {
  return {
    items: rows.slice(offset, offset + Math.min(limit, cap)),
    total: rows.length,
    limit,
    offset,
  }
}

const NONE: PracticeFilters = { q: '', direction: '', master: '', format: '', from: '', to: '' }

const noUnfiltered = (): never => {
  throw new Error('the unfiltered page must not be read')
}

beforeAll(() => {
  applyTaxonomyCatalog(TEST_CATALOG)
})

beforeEach(() => {
  vi.mocked(adminApi.getMastersList).mockReset()
  vi.mocked(adminApi.getUsersList).mockReset()
  vi.mocked(adminApi.getAdminPractices).mockReset()
})

describe('demoSearchUsers', () => {
  const rows = [
    user({ id: 'u1', first_name: 'Ksenia', email: 'ksenia@example.org' }),
    user({
      id: 'u2',
      first_name: 'Anna',
      last_name: 'Lebedeva',
      phone: '+10000000002',
      created_at: '2026-01-05T10:00:00Z',
    }),
  ]

  beforeEach(() => {
    // The server caps its page below what is asked: the whole list takes two reads.
    vi.mocked(adminApi.getUsersList).mockImplementation(async (_role, limit = 20, offset = 0) =>
      paged(rows, limit, offset, 1),
    )
  })

  it('with no filter set answers the page of the server itself', async () => {
    await demoSearchUsers('master', true, { q: '  ', registered: '' }, 50, 50)
    expect(vi.mocked(adminApi.getUsersList).mock.calls).toEqual([['master', 50, 50, true]])
  })

  it.each([
    ['name', 'anna leb'],
    ['phone', '000002'],
  ])('finds by %s across every page of the list', async (_field, q) => {
    const page = await demoSearchUsers(undefined, undefined, { q, registered: '' }, 50, 0)
    expect(page.items.map((u) => u.id)).toEqual(['u2'])
    expect(page.total).toBe(1)
  })

  it('keeps the users registered within the period', async () => {
    const page = await demoSearchUsers(undefined, undefined, { q: '', registered: 'week' }, 50, 0)
    expect(page.items.map((u) => u.id)).toEqual(['u1'])
  })
})

describe('demoSearchMasters', () => {
  const rows = [
    master({ id: 'm1', methods: [THERAPY], account_email: 'anna@example.org' }),
    master({ id: 'm2', first_name: 'Boris', last_name: 'Orlov', methods: [MEDITATION] }),
    master({ id: 'm3', first_name: 'Vera', last_name: 'Sokol', methods: [MEDITATION] }),
  ]

  beforeEach(() => {
    vi.mocked(adminApi.getMastersList).mockImplementation(async (_status, limit = 20, offset = 0) =>
      paged(rows, limit, offset),
    )
  })

  it('names a school on the rows, and none where the master has none', async () => {
    const page = await demoSearchMasters('verified', { q: '', direction: '', school: '' }, 50, 0)
    expect(page.items.map((m) => m.school_name)).toEqual(['Windward', null, 'Quiet Room'])
    expect(vi.mocked(adminApi.getMastersList).mock.calls).toEqual([['verified', 50, 0]])
  })

  it('narrows by direction and school together', async () => {
    const page = await demoSearchMasters(
      undefined,
      { q: '', direction: 'meditation', school: 'demo-school-1' },
      50,
      0,
    )
    expect(page.items.map((m) => m.id)).toEqual(['m3'])
  })

  it('finds by the account email', async () => {
    const page = await demoSearchMasters(
      undefined,
      { q: 'ANNA@', direction: '', school: '' },
      50,
      0,
    )
    expect(page.items.map((m) => m.id)).toEqual(['m1'])
  })
})

describe('demoSearchPractices', () => {
  // Newest first, as the API lists them. p2 is 9 December 23:00 in UTC and
  // already the 10th where it takes place.
  const rows = [
    practice({
      id: 'p3',
      title: 'Evening flow',
      direction: 'yoga',
      scheduled_at: '2026-12-12T18:00:00Z',
    }),
    practice({
      id: 'p2',
      title: 'Quiet hour',
      master_name: 'Boris Orlov',
      scheduled_at: '2026-12-09T23:00:00Z',
      timezone: 'Europe/Kyiv',
    }),
    practice({ id: 'p1', scheduled_at: '2026-12-05T09:00:00Z' }),
  ]

  const ids = async (filters: Partial<PracticeFilters>, scope: 'upcoming' | 'past' = 'past') => {
    const page = await demoSearchPractices(scope, { ...NONE, ...filters }, 50, 0, noUnfiltered)
    return page.items.map((p) => p.id)
  }

  beforeEach(() => {
    vi.mocked(adminApi.getAdminPractices).mockImplementation(
      async (_scope, limit = 20, offset = 0) => paged(rows, limit, offset),
    )
  })

  it.each([
    ['title', { q: 'quiet' }, ['p2']],
    ['direction', { direction: 'yoga' }, ['p3']],
    ['master', { master: 'Boris Orlov' }, ['p2']],
    ['format', { format: 'live' as const }, ['p2']],
    ['first day, in the practice zone', { from: '2026-12-10' }, ['p3', 'p2']],
    ['last day, included', { to: '2026-12-05' }, ['p1']],
  ])('filters by %s', async (_name, filters, expected) => {
    expect(await ids(filters)).toEqual(expected)
  })

  it('lists matching upcoming practices nearest first, as the API does', async () => {
    vi.mocked(adminApi.getAdminPractices).mockImplementation(
      async (_scope, limit = 20, offset = 0) => paged([...rows].reverse(), limit, offset),
    )
    expect(await ids({ direction: 'meditation' }, 'upcoming')).toEqual(['p1', 'p2'])
  })

  it('with no filter set answers the page of the screen, with formats', async () => {
    const page = await demoSearchPractices('upcoming', NONE, 50, 0, async () =>
      paged([rows[2] as AdminPracticeListItem], 50, 0),
    )
    expect(page.items.map((p) => [p.id, p.practice_type])).toEqual([['p1', 'one_on_one']])
    expect(adminApi.getAdminPractices).not.toHaveBeenCalled()
  })

  it('offers each master of the list once, by name', async () => {
    expect((await demoPracticeMasterChoices()).map((m) => m.name)).toEqual([
      'Anna Lebedeva',
      'Boris Orlov',
    ])
  })
})

describe('the filters of the URL', () => {
  it('reads a value outside a closed set as not set', () => {
    expect(anyFilterSet(userFiltersOf({ reg: 'year' }))).toBe(false)
    expect(anyFilterSet(practiceFiltersOf({ format: 'group', from: '10.12', to: ['2026'] }))).toBe(
      false,
    )
    expect(practiceFiltersOf({ format: 'series', from: '2026-12-01' })).toMatchObject({
      format: 'series',
      from: '2026-12-01',
    })
  })
})
