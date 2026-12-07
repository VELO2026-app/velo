// =============================================================================
// VELO Frontend -- the console fields without an API, in a normal build (FE-271)
// =============================================================================
//
// api/adminListSearch.ts, adminModeration.ts, supportExtras.ts and
// adminMasterExtras.ts (FE-369) have a source only in a demo build. A normal
// build refuses and reads nothing.
// =============================================================================

import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import * as adminApi from '@/api/admin'
import * as search from '@/api/adminListSearch'
import * as moderation from '@/api/adminModeration'
import * as extras from '@/api/supportExtras'
import * as masters from '@/api/adminMasterExtras'
import { DEMO_EXTRA } from '@/components/console/demo/demoData'
// @ts-expect-error -- *.mjs modules carry no type information
import { EXTRAS_DEMO_MARKER } from '../../scripts/build-matrix.mjs'

vi.mock('@/api/admin')

const MASTER = { id: 'm1', master_status: 'verified' }
const NO_FILTERS = { q: '', direction: '', school: '' }
const NO_USER_FILTERS = { q: '', registered: '' as const }
const NO_PRACTICE_FILTERS = {
  q: '',
  direction: '',
  master: '',
  format: '' as const,
  from: '',
  to: '',
}

describe('a normal build', () => {
  const unfiltered = vi.fn()

  it.each([
    ['searchMasters', () => search.searchMasters(undefined, NO_FILTERS, 1, 0)],
    ['getSchoolChoices', () => search.getSchoolChoices()],
    ['searchUsers', () => search.searchUsers(undefined, undefined, NO_USER_FILTERS, 1, 0)],
    ['searchPractices', () => search.searchPractices('all', NO_PRACTICE_FILTERS, 1, 0, unfiltered)],
    ['getPracticeMasterChoices', () => search.getPracticeMasterChoices()],
    ['searchReports', () => moderation.searchReports(undefined, '', 1, 0)],
    ['getNamedReport', () => moderation.getNamedReport('r1')],
    ['getMethodChangesWithEvidence', () => moderation.getMethodChangesWithEvidence(1, 0)],
    ['getSupportUserContext', () => extras.getSupportUserContext('u1')],
    ['getSupportResponseFigures', () => extras.getSupportResponseFigures('a', 'b')],
    ['getMasterSessions', () => masters.getMasterSessions([MASTER])],
    ['getMasterRates', () => masters.getMasterRates([MASTER])],
    ['getMasterMoney', () => masters.getMasterMoney(MASTER)],
    ['getMasterPractices', () => masters.getMasterPractices('Anna', 1, 0)],
    ['getMasterHistory', () => masters.getMasterHistory({ ...MASTER, name: 'A' }, true, 1, 0)],
    ['getMasterInvites', () => masters.getMasterInvites(1, 0)],
    ['revokeMasterInvite', () => masters.revokeMasterInvite('i1')],
  ])('has no source for %s', async (_name, call) => {
    await expect(call()).rejects.toThrow('this build has no data source')
    expect(unfiltered).not.toHaveBeenCalled()
    for (const read of Object.values(vi.mocked(adminApi)))
      if (vi.isMockFunction(read)) expect(read).not.toHaveBeenCalled()
  })
})

describe('the build matrix probe', () => {
  it('looks for a string every demo data module really uses', () => {
    expect(DEMO_EXTRA).toBe(EXTRAS_DEMO_MARKER)
    for (const name of [
      'people/listSearchDemo.ts',
      'requests/moderationDemo.ts',
      'requests/supportDemo.ts',
      'people/masterExtrasDemo.ts',
    ]) {
      const source = readFileSync(join(process.cwd(), 'src/components/console', name), 'utf8')
      expect(source, name).toContain('${DEMO_EXTRA}')
    }
  })
})
