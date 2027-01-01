// =============================================================================
// VELO Frontend -- the session a top-up was started for (FE-561)
// =============================================================================

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  BOOKING_TOPUP_TTL_MS,
  bookingTopupReturn,
  readBookingTopup,
  saveBookingTopup,
  setBookingTopupReturn,
} from '@/composables/bookingTopup'

const record = {
  practiceId: 'p1',
  waitlistId: null,
  invoiceId: 'inv-1',
  amountCents: 1000,
  credited: false,
  autoReturn: true,
}

beforeEach(() => {
  localStorage.clear()
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('bookingTopup', () => {
  it('leads the start of the app back to the session of the account that paid, only', () => {
    saveBookingTopup('u1', record)

    expect(bookingTopupReturn('u1')).toEqual({
      name: 'user-topup',
      query: { practice_id: 'p1', amount_cents: '1000' },
    })
    expect(bookingTopupReturn('u2')).toBeNull()
    expect(bookingTopupReturn(undefined)).toBeNull()
  })

  it('names the freed spot on the way back', () => {
    saveBookingTopup('u1', { ...record, waitlistId: 'w1' })

    expect(bookingTopupReturn('u1')).toMatchObject({ query: { waitlist_id: 'w1' } })
  })

  it('leads nowhere once the person left the wait, and keeps the record', () => {
    saveBookingTopup('u1', record)
    setBookingTopupReturn('u1', false)

    expect(bookingTopupReturn('u1')).toBeNull()
    expect(readBookingTopup('u1')?.invoiceId).toBe('inv-1')
  })

  it('is gone after its time, which turning the return on does not extend', () => {
    saveBookingTopup('u1', { ...record, autoReturn: false })
    vi.advanceTimersByTime(BOOKING_TOPUP_TTL_MS - 1)
    setBookingTopupReturn('u1', true)
    expect(readBookingTopup('u1')).not.toBeNull()

    vi.advanceTimersByTime(1)
    expect(readBookingTopup('u1')).toBeNull()
  })

  it.each(['not json', '{"practiceId":"p1"}', 'null'])('reads %s as no record', (raw) => {
    localStorage.setItem('velo:booking-topup:u1', raw)

    expect(readBookingTopup('u1')).toBeNull()
  })
})
