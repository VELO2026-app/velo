// =============================================================================
// VELO Frontend -- the session a top-up was started for (FE-561)
// =============================================================================
//
// A top-up started from a booking outlives the screen that started it: the
// person pays in an agent's page outside the app, and the webview may be
// reloaded or the Mini App started anew before the payment is confirmed. The
// device remembers which session the money was for and which invoice carries
// it, one record per account:
//
//   - TopupView writes it when the invoice is issued, and resumes the wait
//     from it instead of drawing the amount form again;
//   - once the top-up is credited, the booking screen reads it, opens the
//     confirmation of the same booking and removes it;
//   - while `autoReturn` is on, the start of the app leads back to the wait
//     (router/guards.ts, roleRedirect).
//
// It holds ids and an amount only -- nothing here is money or a booking: both
// are read from the backend. A record older than BOOKING_TOPUP_TTL_MS is not
// there: a person is not led back to yesterday's session.
// =============================================================================

import type { RouteLocationRaw } from 'vue-router'
import { host } from '@/platform/host'

/** One top-up made for a booking. */
export interface BookingTopup {
  /** The session being booked. */
  practiceId: string
  /** Set when a freed spot was being confirmed: the way back is that screen. */
  waitlistId: string | null
  /** The invoice issued for it. */
  invoiceId: string
  /** The invoice's amount, minor units. */
  amountCents: number
  /** The backend credited it: the booking screen still owes its confirmation. */
  credited: boolean
  /** Lead back at the next start. Off once the person left the wait themselves. */
  autoReturn: boolean
  savedAt: number
}

/** The booking a top-up is for: a session, or a freed spot in it. */
export type BookingSession = Pick<BookingTopup, 'practiceId' | 'waitlistId'>

/** How long a record lives. */
export const BOOKING_TOPUP_TTL_MS = 60 * 60 * 1000

function storageKey(userId: string): string {
  return `velo:booking-topup:${userId}`
}

/** Whether what storage holds is a record this build can act on. */
function isRecord(value: unknown): value is BookingTopup {
  if (typeof value !== 'object' || value === null) return false
  const r = value as Record<string, unknown>
  return (
    typeof r['practiceId'] === 'string' &&
    (r['waitlistId'] === null || typeof r['waitlistId'] === 'string') &&
    typeof r['invoiceId'] === 'string' &&
    typeof r['amountCents'] === 'number' &&
    typeof r['credited'] === 'boolean' &&
    typeof r['autoReturn'] === 'boolean' &&
    typeof r['savedAt'] === 'number'
  )
}

/** The account's record, or null: none, unreadable, too old, or nobody signed in. */
export function readBookingTopup(userId: string | undefined): BookingTopup | null {
  if (!userId) return null
  try {
    const raw = host.localStorage.getItem(storageKey(userId))
    if (raw === null) return null
    const record: unknown = JSON.parse(raw)
    if (!isRecord(record) || Date.now() - record.savedAt >= BOOKING_TOPUP_TTL_MS) return null
    return record
  } catch {
    return null
  }
}

function write(userId: string, record: BookingTopup): void {
  try {
    host.localStorage.setItem(storageKey(userId), JSON.stringify(record))
  } catch {
    // No storage: the top-up still works, only the way back is not remembered.
  }
}

/** Remember the account's top-up for a booking; replaces the previous one. */
export function saveBookingTopup(
  userId: string | undefined,
  record: Omit<BookingTopup, 'savedAt'>,
): void {
  if (userId) write(userId, { ...record, savedAt: Date.now() })
}

/** Turn leading back at the start of the app on or off; the record keeps its age. */
export function setBookingTopupReturn(userId: string | undefined, autoReturn: boolean): void {
  const record = readBookingTopup(userId)
  if (userId && record && record.autoReturn !== autoReturn) {
    write(userId, { ...record, autoReturn })
  }
}

/** Forget the account's record. */
export function clearBookingTopup(userId: string | undefined): void {
  if (!userId) return
  try {
    host.localStorage.removeItem(storageKey(userId))
  } catch {
    // Nothing was stored either.
  }
}

/** The top-up screen of a session: its address carries the session across a reload. */
export function bookingTopupTarget(
  session: BookingSession,
  amountCents: number | null,
): RouteLocationRaw {
  return {
    name: 'user-topup',
    query: {
      practice_id: session.practiceId,
      ...(session.waitlistId !== null ? { waitlist_id: session.waitlistId } : {}),
      ...(amountCents !== null && amountCents > 0 ? { amount_cents: String(amountCents) } : {}),
    },
  }
}

/** Where the booking of a record is confirmed. */
export function bookingScreenTarget(session: BookingSession): RouteLocationRaw {
  return session.waitlistId !== null
    ? { name: 'waitlist-confirm', params: { id: session.waitlistId } }
    : { name: 'practice-detail', params: { id: session.practiceId } }
}

/** Where the start of the app leads while a booking's top-up is not settled, or null. */
export function bookingTopupReturn(userId: string | undefined): RouteLocationRaw | null {
  const record = readBookingTopup(userId)
  return record?.autoReturn ? bookingTopupTarget(record, record.amountCents) : null
}
