import { describe, expect, it } from 'vitest'
import { daysInMonth, monthGrid } from './calendarMath'

describe('daysInMonth', () => {
  it('counts the days of a real month, leap February included', () => {
    expect(daysInMonth(2025, 2)).toBe(28)
    expect(daysInMonth(2024, 2)).toBe(29)
    expect(daysInMonth(2025, 12)).toBe(31)
  })

  it('is NaN for a month that does not exist', () => {
    expect(daysInMonth(2025, 13)).toBeNaN()
  })
})

describe('monthGrid', () => {
  it('holds whole Monday-first weeks, the neighbours filling the ends', () => {
    // December 2026 opens on a Tuesday and closes on a Thursday.
    const cells = monthGrid(2026, 12)

    expect(cells).toHaveLength(35)
    expect(cells[0]).toEqual({ key: '2026-11-30', day: 30, inMonth: false })
    expect(cells[1]).toEqual({ key: '2026-12-01', day: 1, inMonth: true })
    expect(cells.at(-1)).toEqual({ key: '2027-01-03', day: 3, inMonth: false })
  })

  it('adds no empty week to a month that fits four', () => {
    // February 2027: 28 days from a Monday.
    const cells = monthGrid(2027, 2)

    expect(cells).toHaveLength(28)
    expect(cells.every((c) => c.inMonth)).toBe(true)
  })
})
