// =============================================================================
// VELO Frontend -- useDayStrip tests (FE-302)
// =============================================================================
//
// The state behind the day strip of the master's practice list: the ribbon's
// start, the selected day, the back limit. Days are LOCAL calendar days, so the
// clock is built from local parts (`new Date(y, m, d, h)`) and the keys read the
// same on every runner's timezone. The clock is a plain ref: the composable
// takes the screen's `useNow` value, never Date.now().
// =============================================================================

import { describe, it, expect } from 'vitest'
import { ref } from 'vue'
import { useDayStrip } from './useDayStrip'

// Mon 20 July 2026, midday: today's key is 2026-07-20 wherever the tests run.
const noon = (day: number): number => new Date(2026, 6, day, 12).getTime()

function strip(initialDay: string | null = null, today = 20) {
  const now = ref(noon(today))
  return { now, strip: useDayStrip(now, initialDay) }
}
const keysOf = (days: Date[]): string[] =>
  days.map(
    (d) =>
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`,
  )

describe('useDayStrip', () => {
  it('opens on today with the ribbon starting at today', () => {
    const { strip: s } = strip()

    expect(s.todayKey.value).toBe('2026-07-20')
    expect(s.selectedDate.value).toBe('2026-07-20')
    expect(s.maxBackDays.value).toBe(0)
    expect(keysOf(s.days.value)).toEqual([
      '2026-07-20',
      '2026-07-21',
      '2026-07-22',
      '2026-07-23',
      '2026-07-24',
      '2026-07-25',
      '2026-07-26',
    ])
    expect(s.visibleEndKey.value).toBe('2026-07-24')
  })

  it('a day inside the first five pills keeps today first', () => {
    const { strip: s } = strip('2026-07-24')

    expect(s.selectedDate.value).toBe('2026-07-24')
    expect(s.maxBackDays.value).toBe(0)
  })

  it('a farther day opens as the first pill, so it is on screen', () => {
    const { strip: s } = strip('2026-07-25')

    expect(s.selectedDate.value).toBe('2026-07-25')
    expect(keysOf(s.days.value)[0]).toBe('2026-07-25')
    expect(s.maxBackDays.value).toBe(5)
    expect(s.visibleEndKey.value).toBe('2026-07-29')
  })

  it.each([
    '2026-07-19',
    '2025-01-01',
    'tomorrow',
    '2026-13-45',
    '2026-02-30',
    '2026-7-21',
    '2026-07-21T10:00',
    '',
  ])('ignores the initial day %j: it opens on today', (bad) => {
    const { strip: s } = strip(bad)

    expect(s.selectedDate.value).toBe('2026-07-20')
    expect(s.maxBackDays.value).toBe(0)
  })

  it('selecting a day changes the selection and not the ribbon', () => {
    const { strip: s } = strip()

    s.selectDay('2026-07-23')

    expect(s.selectedDate.value).toBe('2026-07-23')
    expect(keysOf(s.days.value)[0]).toBe('2026-07-20')
  })

  it('shifting moves the ribbon by whole days and keeps the selection', () => {
    const { strip: s } = strip()

    s.shiftDays(9)

    expect(keysOf(s.days.value)[0]).toBe('2026-07-29')
    expect(s.maxBackDays.value).toBe(9)
    expect(s.visibleEndKey.value).toBe('2026-08-02')
    expect(s.selectedDate.value).toBe('2026-07-20')
  })

  it('shifting back stops at today', () => {
    const { strip: s } = strip()
    s.shiftDays(3)

    s.shiftDays(-10)

    expect(keysOf(s.days.value)[0]).toBe('2026-07-20')
    expect(s.maxBackDays.value).toBe(0)

    // The next shift starts from TODAY, not from where the overshoot would have been.
    s.shiftDays(2)

    expect(keysOf(s.days.value)[0]).toBe('2026-07-22')
  })

  it('a shift across a month and a DST border still moves by calendar days', () => {
    // 29 March 2026 is the European spring-forward night: 24-hour steps would
    // land a day short or long.
    const now = ref(new Date(2026, 2, 27, 12).getTime())
    const s = useDayStrip(now)

    s.shiftDays(4)

    expect(keysOf(s.days.value)[0]).toBe('2026-03-31')
    expect(s.maxBackDays.value).toBe(4)
  })

  it('the clock passing midnight moves today on and drags a past selection with it', () => {
    const { now, strip: s } = strip()
    s.selectDay('2026-07-20')

    now.value = noon(21)

    expect(s.todayKey.value).toBe('2026-07-21')
    expect(s.selectedDate.value).toBe('2026-07-21')
    expect(keysOf(s.days.value)[0]).toBe('2026-07-21')
    expect(s.maxBackDays.value).toBe(0)
  })

  it('a later selection survives the clock', () => {
    const { now, strip: s } = strip()
    s.selectDay('2026-07-24')

    now.value = noon(21)

    expect(s.selectedDate.value).toBe('2026-07-24')
  })

  it('a day picked outside the strip is selected, in the middle of the pills', () => {
    const { strip: s } = strip()

    s.showDay('2026-08-05')

    expect(s.selectedDate.value).toBe('2026-08-05')
    expect(keysOf(s.days.value)[0]).toBe('2026-08-03')
    expect(s.maxBackDays.value).toBe(14)
  })
})
