// =============================================================================
// VELO Frontend -- invented price, format and reviews of a practice (FE-370)
// =============================================================================
//
// DEMO ONLY. Reached from api/adminPracticeExtras.ts and from the list search
// demo behind the __FINANCE_DEMO__ literal, so a normal build does not carry
// this file. It stands in for the backend: the practices are the real ones,
// what the API does not carry is invented from their ids, so a practice keeps
// its price and its reviews between visits. Prices and people are made up.
// Delete this file when the API ships.
// =============================================================================

import { INSTANCE } from '@/platform/instance'
import { getAdminPracticeDetail } from '@/api/admin'
import type { PracticeExtras } from '@/api/adminPracticeExtras'
import type { PaginatedReviewsResponse, ReviewItem, ScoreZone } from '@/api/types'
import { pageOf, seedOf } from '@/components/console/demo/demoData'

/** Starts every seed and id invented here; the build matrix looks for it. */
export const DEMO_PRACTICE = 'demo-practice:'

/** What a place costs a private client; 0 -- a free practice. */
const PRICES = [0, 10_000, 20_000, 30_000] as const
/** What a company's session costs: never free. */
const COMPANY_PRICE = 50_000

/** A number that stays the same for one fact of one practice. */
const seed = (fact: string, practiceId: string): number =>
  seedOf(`${DEMO_PRACTICE}${fact}:${practiceId}`)

/** The invented price, format and client of a practice. */
export function demoPracticeExtras(practiceId: string): PracticeExtras {
  const company = seed('segment', practiceId) % 5 === 0
  return {
    venue: seed('venue', practiceId) % 3 === 0 ? 'offline' : 'online',
    segment: company ? 'b2b' : 'b2c',
    price_cents: company
      ? COMPANY_PRICE
      : (PRICES[seed('price', practiceId) % PRICES.length] as number),
    currency: INSTANCE.currency,
    finance_visible: true,
  }
}

/** Name, zone of the rating, comment -- newest first. */
const REVIEWS: readonly (readonly [string, ScoreZone, string | null])[] = [
  ['Kseniia Morozova', 'fire', 'The pace was exactly right. I will come again.'],
  ['Pavlo Volkov', 'good', 'Clear guidance and a calm room.'],
  ['Yuliia Tytova', 'fire', null],
  ['Mykyta Bilov', 'low', 'The sound cut out twice near the end.'],
  ['Iryna Zhukova', 'good', 'I liked the breathing part most.'],
  ['Roman Akulov', 'neutral', null],
  ['Liliia Karpova', 'fire', 'Left rested for the whole evening.'],
  ['Danylo Hnatiuk', 'bad', 'Started late and ended in a hurry.'],
  ['Olena Bondar', 'good', null],
]

/** How many reviews a practice has: none up to all of the invented ones. */
export function demoReviewCount(practiceId: string): number {
  return seed('reviews', practiceId) % (REVIEWS.length + 1)
}

/**
 * One page of the invented reviews of a practice, dated after it ended.
 *
 * @param practiceId - the practice
 * @param limit - the page size
 * @param offset - how many reviews to skip
 */
export async function demoPracticeReviews(
  practiceId: string,
  limit: number,
  offset: number,
): Promise<PaginatedReviewsResponse> {
  const practice = await getAdminPracticeDetail(practiceId)
  const ended = Date.parse(practice.scheduled_at) + practice.duration_minutes * 60_000
  const count = demoReviewCount(practiceId)
  const items: ReviewItem[] = REVIEWS.slice(0, count).map(([name, rating, comment], i) => ({
    user_id: `${DEMO_PRACTICE}user-${i + 1}`,
    reviewer_name: name,
    avatar_url: null,
    rating,
    comment,
    // The first is the newest: the later in the list, the sooner after the end.
    created_at: new Date(ended + (count - i) * 45 * 60_000).toISOString(),
  }))
  return pageOf(items, limit, offset)
}
