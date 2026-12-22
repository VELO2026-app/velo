// =============================================================================
// VELO Frontend -- the console fields without an API, in a normal build (FE-271)
// =============================================================================
//
// api/supportExtras.ts and adminMasterExtras.ts (FE-369) have a source only in
// a demo build: a normal build refuses and reads nothing. api/adminModeration.ts
// adds to a real answer: a normal build gives it back as it came.
// =============================================================================

import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import * as adminApi from '@/api/admin'
import * as moderation from '@/api/adminModeration'
import * as extras from '@/api/supportExtras'
import * as masters from '@/api/adminMasterExtras'
import { DEMO_EXTRA } from '@/components/console/demo/demoData'
// @ts-expect-error -- *.mjs modules carry no type information
import { EXTRAS_DEMO_MARKER } from '../../scripts/build-matrix.mjs'

vi.mock('@/api/admin')

const MASTER = { id: 'm1', master_status: 'verified' }

describe('a normal build', () => {
  it.each([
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
    for (const read of Object.values(vi.mocked(adminApi)))
      if (vi.isMockFunction(read)) expect(read).not.toHaveBeenCalled()
  })

  it('adds no file to a method-change request', async () => {
    const page = { items: [], total: 0, limit: 20, offset: 0 }
    expect(await moderation.withAttachments(page)).toBe(page)
  })
})

describe('the build matrix probe', () => {
  it('looks for a string every demo data module really uses', () => {
    expect(DEMO_EXTRA).toBe(EXTRAS_DEMO_MARKER)
    for (const name of [
      'requests/moderationDemo.ts',
      'requests/supportDemo.ts',
      'people/masterExtrasDemo.ts',
    ]) {
      const source = readFileSync(join(process.cwd(), 'src/components/console', name), 'utf8')
      expect(source, name).toContain('${DEMO_EXTRA}')
    }
  })
})
