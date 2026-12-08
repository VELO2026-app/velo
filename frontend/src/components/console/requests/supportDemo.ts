// =============================================================================
// VELO Frontend -- the support extras of the demo build (FE-271)
// =============================================================================
//
// DEMO ONLY. Reached from api/supportExtras.ts behind the __FINANCE_DEMO__
// literal, so a normal build does not carry this file. It stands in for the
// backend of BE-259 and BE-260. The person's role and number of appeals are
// read from the real lists; practices, the next booking, payments and the
// answer times are invented. Delete this file when the API ships.
// =============================================================================

import { DateTime } from 'luxon'
import { listAdminTickets } from '@/api/support'
import type { SupportResponseFigures, SupportUserContext } from '@/api/supportExtras'
import { DEMO_EXTRA, readEveryByCursor, seedOf } from '@/components/console/demo/demoData'
import { demoUsers } from '@/components/console/demo/lookups'

/** The currency of the invented amounts, the finance demo's one. */
const DEMO_CURRENCY = 'UAH'

/** The invented price of one attended practice, minor units. */
const DEMO_PRICE_CENTS = 45_000

/** The person who wrote: real role and appeals, invented practices and money. */
export async function demoUserContext(userId: string): Promise<SupportUserContext> {
  const [users, tickets] = await Promise.all([
    // The role is on screen next to the person's words: read again each time.
    demoUsers.find([userId], { fresh: true }),
    readEveryByCursor(async (cursor) => {
      const page = await listAdminTickets({ limit: 100, ...(cursor ? { cursor } : {}) })
      return { rows: page.tickets, next: page.next_cursor }
    }),
  ])
  const seed = seedOf(`${DEMO_EXTRA}${userId}`)
  const practices = seed % 20
  return {
    role: users.get(userId)?.role ?? null,
    practices_count: practices,
    next_practice_at:
      seed % 3 === 0
        ? null
        : DateTime.utc()
            .plus({ days: (seed % 9) + 1 })
            .set({ hour: 10, minute: 0, second: 0, millisecond: 0 })
            .toISO(),
    paid_cents: practices * DEMO_PRICE_CENTS,
    currency: DEMO_CURRENCY,
    tickets_count: tickets.filter((ticket) => ticket.opener?.user_id === userId).length,
  }
}

/** Invented answer times; the same month answers the same. */
export function demoResponseFigures(
  createdFrom: string,
  createdTo: string,
): SupportResponseFigures {
  const seed = seedOf(`${DEMO_EXTRA}${createdFrom}${createdTo}`)
  return {
    first_response_median_minutes: 45 + (seed % 200),
    resolved_within_day_share: (60 + (seed % 35)) / 100,
  }
}
