// =============================================================================
// VELO Frontend -- day key helpers tests (FE-302)
// =============================================================================
//
// Pure calendar arithmetic on 'YYYY-MM-DD' keys. The DST case uses a key pair
// that spans the European spring-forward night (29 March 2026): a 24-hour step
// would land a day short or long.
// =============================================================================

import { describe, it, expect } from 'vitest'
import { clampToToday, daysBetweenKeys, isDayKey, shiftDayKey, stripAnchorFor } from './dayKeys'

describe('isDayKey', () => {
  it.each(['2026-07-20', '2026-02-28', '2028-02-29'])('accepts %s', (key) => {
    expect(isDayKey(key)).toBe(true)
  })

  it.each([
    '',
    'tomorrow',
    '2026-7-20',
    '2026-13-01',
    '2026-02-30',
    '2026-07-20T10:00',
    '20260720',
  ])('refuses %j', (key) => {
    expect(isDayKey(key)).toBe(false)
  })
})

describe('shiftDayKey', () => {
  it('moves by calendar days across a month and a year', () => {
    expect(shiftDayKey('2026-07-30', 3)).toBe('2026-08-02')
    expect(shiftDayKey('2026-12-30', 3)).toBe('2027-01-02')
    expect(shiftDayKey('2026-03-01', -1)).toBe('2026-02-28')
  })

  it('a DST night is still one day', () => {
    expect(shiftDayKey('2026-03-28', 1)).toBe('2026-03-29')
    expect(shiftDayKey('2026-03-29', 1)).toBe('2026-03-30')
  })
})

describe('daysBetweenKeys', () => {
  it('counts whole days, signed', () => {
    expect(daysBetweenKeys('2026-07-20', '2026-07-25')).toBe(5)
    expect(daysBetweenKeys('2026-07-25', '2026-07-20')).toBe(-5)
    expect(daysBetweenKeys('2026-07-20', '2026-07-20')).toBe(0)
  })

  it('a DST night is still one day', () => {
    expect(daysBetweenKeys('2026-03-28', '2026-03-30')).toBe(2)
  })
})

describe('clampToToday', () => {
  it('lifts an earlier day to today and leaves today and later alone', () => {
    expect(clampToToday('2026-07-19', '2026-07-20')).toBe('2026-07-20')
    expect(clampToToday('2026-07-20', '2026-07-20')).toBe('2026-07-20')
    expect(clampToToday('2026-07-21', '2026-07-20')).toBe('2026-07-21')
  })
})

describe('stripAnchorFor', () => {
  it('puts the day in the middle of the five pills', () => {
    expect(stripAnchorFor('2027-01-01', '2026-12-20')).toBe('2026-12-30')
  })

  it('never starts the strip in the past', () => {
    expect(stripAnchorFor('2026-12-21', '2026-12-20')).toBe('2026-12-20')
    expect(stripAnchorFor('2026-12-20', '2026-12-20')).toBe('2026-12-20')
  })
})
