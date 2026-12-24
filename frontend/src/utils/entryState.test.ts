// =============================================================================
// VELO Frontend -- utils/entryState.ts Unit Tests (BE-422)
// =============================================================================
//
// Until BE-422 this file proved how a state was put together from the first
// service's three flags. The server says the word itself now
// (backend/tests/test_be422_entry.py), so what is left here is what the front
// adds to it.
// =============================================================================

import { describe, it, expect } from 'vitest'
import type { BookingWithPracticeResponse } from '@/api/types'
import { bookingEntryState, meetingMoved, type BookingEntryState } from '@/utils/entryState'

const booking = (entry_state: BookingEntryState, meeting_fallback?: boolean) =>
  ({ entry_state, practice: { meeting_fallback } }) as BookingWithPracticeResponse

const STATES: BookingEntryState[] = ['ready', 'pending', 'failed', 'unavailable', 'none']

describe('bookingEntryState', () => {
  it.each(STATES)('says "%s" as the server does', (state) => {
    expect(bookingEntryState(booking(state))).toBe(state)
    expect(bookingEntryState(booking(state, false))).toBe(state)
  })

  it('a moved practice is open while the new service still registers the person', () => {
    expect(bookingEntryState(booking('pending', true))).toBe('ready')
  })

  it.each(STATES.filter((s) => s !== 'pending'))('the move does not open "%s"', (state) => {
    expect(bookingEntryState(booking(state, true))).toBe(state)
  })
})

describe('meetingMoved', () => {
  it('only the word of the server says it', () => {
    expect(meetingMoved({ meeting_fallback: true })).toBe(true)
    expect(meetingMoved({ meeting_fallback: false })).toBe(false)
    expect(meetingMoved({})).toBe(false)
  })
})
