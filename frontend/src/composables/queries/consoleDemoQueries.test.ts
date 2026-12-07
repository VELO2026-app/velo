// =============================================================================
// VELO Frontend -- the freshness of the console's demo queries (FE-271)
// =============================================================================
//
// The admin queries are asked again on every visit (queries/admin.ts, header):
// what these three answer is moved by other people, so they follow the rule.
// =============================================================================

import { describe, expect, it } from 'vitest'
import {
  adminSupportUserContextQuery,
  consolePracticeMastersQuery,
  consoleSchoolChoicesQuery,
} from '@/composables/queries/admin'

describe('the demo queries of the console', () => {
  it.each([
    ['the person behind a ticket', () => adminSupportUserContextQuery('u1')],
    ['the masters of the practices filter', () => consolePracticeMastersQuery()],
    ['the schools of the masters filter', () => consoleSchoolChoicesQuery()],
  ])('are stale at once: %s', (_name, options) => {
    expect(options().staleTime).toBe(0)
  })
})
