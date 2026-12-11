// =============================================================================
// VELO Frontend -- the support answer times of the demo build (FE-271)
// =============================================================================
//
// DEMO ONLY. Reached from api/supportExtras.ts behind the __FINANCE_DEMO__
// literal, so a normal build does not carry this file. It stands in for the
// answer times of BE-260 (first answer, resolved within a day). The figures
// are invented. Delete this file when the API ships.
// =============================================================================

import type { SupportResponseFigures } from '@/api/supportExtras'
import { DEMO_EXTRA, seedOf } from '@/components/console/demo/demoData'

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
