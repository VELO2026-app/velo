// =============================================================================
// VELO Frontend -- the outcome helpers of the console (FE-358)
// =============================================================================

import { describe, expect, it } from 'vitest'
import { cancelNotice, type CancelNotice } from '@/utils/console/sessionOutcome'

const STARTS_AT = '2026-03-02T07:00:00Z'

describe('cancelNotice', () => {
  it.each<[string, string, CancelNotice]>([
    ['the very start', STARTS_AT, { kind: 'after' }],
    ['past the start', '2026-03-02T08:00:00Z', { kind: 'after' }],
    ['seconds before the start', '2026-03-02T06:59:30Z', { kind: 'after' }],
    ['under an hour', '2026-03-02T06:01:00Z', { kind: 'minutes', m: 59 }],
    ['a whole hour', '2026-03-02T06:00:00Z', { kind: 'hours', h: 1 }],
    // Over the 24 hours of the rule by half an hour: the words must not round it down.
    ['hours and minutes', '2026-03-01T06:30:00Z', { kind: 'hoursMinutes', h: 24, m: 30 }],
    [
      'the last minute under two days',
      '2026-02-28T07:01:00Z',
      { kind: 'hoursMinutes', h: 47, m: 59 },
    ],
    ['two days', '2026-02-28T07:00:00Z', { kind: 'days', n: 2 }],
    ['more than two days', '2026-02-20T00:00:00Z', { kind: 'days', n: 10 }],
  ])('%s', (_name, cancelledAt, expected) => {
    expect(cancelNotice(cancelledAt, STARTS_AT)).toEqual(expected)
  })
})
