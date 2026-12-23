// =============================================================================
// VELO Frontend -- closedPractice.ts Unit Tests (FE-447)
// =============================================================================

import { describe, it, expect } from 'vitest'
import { ApiResponseError } from '@/api/client'
import { closedPracticeOf, closedPracticeText } from '@/utils/closedPractice'

const MASTER = { master_id: 'm1', master_name: 'Анна' }

function refusal(status: number, code: string, extra: Record<string, unknown>): ApiResponseError {
  const error = new ApiResponseError(status, 'refused', code)
  error.extra = extra
  return error
}

describe('closedPracticeOf', () => {
  it.each([
    ['not_a_student', 'students'],
    ['not_in_audience', 'group'],
  ] as const)('%s: whose practice it is, for %s', (code, audience) => {
    expect(closedPracticeOf(refusal(403, code, MASTER))).toEqual({
      audience,
      masterId: 'm1',
      masterName: 'Анна',
    })
  })

  it.each([
    ['a plain 404: a one-on-one session, a block', refusal(404, 'not_found', {})],
    ['a 403 for another reason', refusal(403, 'blocked_by_master', MASTER)],
    ['no master in the answer', refusal(403, 'not_a_student', {})],
    ['not an answer at all', new Error('boom')],
  ])('%s: not a closed practice', (_, error) => {
    expect(closedPracticeOf(error)).toBeNull()
  })
})

describe('closedPracticeText', () => {
  // The words live in the brand packages: with no package the key shows.
  it.each(['students', 'group'] as const)('has its own words for %s', (audience) => {
    expect(closedPracticeText({ audience, masterId: 'm1', masterName: 'Анна' })).toBe(
      `user.screens.practiceClosed.${audience}`,
    )
  })
})
