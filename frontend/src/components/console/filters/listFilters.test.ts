// =============================================================================
// VELO Frontend -- what a URL can mean as a list filter (FE-271)
// =============================================================================
//
// A value the API answers with a 422 must not reach it: the screen would show
// an error instead of a list. Each refusal stands beside the value that passes.
// =============================================================================

import { describe, expect, it } from 'vitest'
import {
  anyFilterSet,
  masterFiltersOf,
  practiceFiltersOf,
  reportReasonOf,
  userFiltersOf,
} from '@/components/console/filters/listFilters'

const ID = '3f2504e0-4f89-41d3-9a0c-0305e82c3301'

describe('the filters of a URL', () => {
  it('reads every filter of each list', () => {
    expect(masterFiltersOf({ q: 'anna', dir: 'yoga', school: ID })).toEqual({
      q: 'anna',
      direction: 'yoga',
      school: ID,
    })
    expect(userFiltersOf({ q: 'anna', reg: 'month' })).toEqual({ q: 'anna', registered: 'month' })
    expect(
      practiceFiltersOf({
        q: 'hour',
        dir: 'yoga',
        master: ID,
        format: 'series',
        from: '2026-12-01',
        to: '2026-12-31',
      }),
    ).toEqual({
      q: 'hour',
      direction: 'yoga',
      master: ID,
      format: 'series',
      from: '2026-12-01',
      to: '2026-12-31',
    })
    expect(reportReasonOf({ reason: 'spam' })).toBe('spam')
  })

  it('takes what no list knows as not set', () => {
    expect(anyFilterSet(masterFiltersOf({ school: 'windward' }))).toBe(false)
    expect(anyFilterSet(userFiltersOf({ reg: 'year', q: ['a', 'b'] }))).toBe(false)
    expect(anyFilterSet(practiceFiltersOf({ master: 'Boris Orlov', format: 'offline' }))).toBe(
      false,
    )
    expect(reportReasonOf({ reason: 'boredom' })).toBe('')
  })

  it.each([
    ['1999-12-31', ''],
    ['2000-01-01', '2000-01-01'],
    ['2100-12-31', '2100-12-31'],
    ['2101-01-01', ''],
    ['2026-02-30', ''],
    ['2026-13-01', ''],
    ['01.12.2026', ''],
  ])('reads the day %s as "%s"', (value, expected) => {
    expect(practiceFiltersOf({ from: value }).from).toBe(expected)
  })

  it('trims the text and cuts it and the direction to what the API takes', () => {
    expect(userFiltersOf({ q: `  ${'a'.repeat(120)}` }).q).toBe('a'.repeat(100))
    expect(masterFiltersOf({ dir: 'd'.repeat(60) }).direction).toBe('d'.repeat(50))
  })
})
