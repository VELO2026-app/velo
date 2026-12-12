// =============================================================================
// VELO Frontend -- what the support console waits for from the API (FE-271)
// =============================================================================
//
// PROPOSED CONTRACT, NOT AN EXISTING API (the support routes answer untyped
// dicts, api/support.ts types them by hand):
//   BE-260  `GET /support/stats` tells how fast the appeals were answered
// The rest of BE-259 and BE-260 exists and lives in api/support.ts: the "held
// by me" filter, the tickets per day, and since FE-391 the tab totals
// (`counts`) and the person's panel (`opener_context`).
//
// Until the API ships only a demo build answers (VITE_FINANCE_DEMO=true at
// build time) from a lazy module that a normal build does not contain.
// =============================================================================

/** How fast the appeals of a period were answered. */
export interface SupportResponseFigures {
  /** Median time to the first answer; null -- nothing was answered. */
  first_response_median_minutes: number | null
  /** Share of the appeals resolved within a day, 0..1; null -- nothing to share. */
  resolved_within_day_share: number | null
}

/** A normal build has no source of these figures. */
function noSource(): never {
  throw new Error('support extras: this build has no data source')
}

/**
 * How fast the appeals created in the window were answered.
 *
 * @param createdFrom - inclusive, ISO with an offset
 * @param createdTo - exclusive, ISO with an offset
 */
export async function getSupportResponseFigures(
  createdFrom: string,
  createdTo: string,
): Promise<SupportResponseFigures> {
  if (__FINANCE_DEMO__) {
    const { demoResponseFigures } = await import('@/components/console/requests/supportDemo')
    return demoResponseFigures(createdFrom, createdTo)
  }
  return noSource()
}
