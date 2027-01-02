// =============================================================================
// VELO Frontend -- the client's packages of sessions on Pinia Colada (FE-437)
// =============================================================================
//
// One entry for every screen that shows the client's packages: the practice
// page and the profile. What this app does to it (a purchase, a booking, a
// cancellation) is a row of ./invalidation.ts.
//
// Beside it, who would pay a booking of one practice (FE-459): a booking or a
// cancellation moves a company's limit, so the entry sits under the packages
// prefix and the same rows reach it.
//
// staleTime 0: an admin returning the rest, or a session written off after it
// took place, moves the numbers without this app's own write. Every visit asks
// again; the cached answer only removes the loader. A refresh that fails over
// a cached answer leaves it and says so (`refreshFailed`), as the sessions
// list does (./sessions.ts) -- a derived line, not a toast.
// =============================================================================

import { computed, type ComputedRef } from 'vue'
import { defineQueryOptions, useQuery } from '@pinia/colada'
import { previewPurchase } from '@/api/bookings'
import { getMyPackages } from '@/api/packages'
import type { PackageResponse, PreviewPurchaseResponse } from '@/api/types'
import { keys } from '@/composables/queries/keys'
import { screenQueryState, type ScreenQueryState } from '@/composables/queries/screenState'

/** Query options for the client's packages (`GET /packages/mine`). */
export const myPackagesQuery = defineQueryOptions((enabled: boolean) => ({
  key: keys.packages.mine(),
  query: (): Promise<PackageResponse[]> => getMyPackages(),
  staleTime: 0,
  enabled,
}))

/** Query options for who would pay a booking of one practice (preview-purchase). */
export const practicePayerQuery = defineQueryOptions(
  ({ practiceId, enabled }: { practiceId: string; enabled: boolean }) => ({
    key: keys.packages.payer(practiceId),
    query: () => previewPurchase(practiceId),
    staleTime: 0,
    enabled,
  }),
)

/** What a screen reads about who would pay a booking of one practice. */
export interface PracticePayer {
  /**
   * Whether the client would pay the booking themselves (FE-459). False until
   * the first answer, so what depends on it does not appear and vanish, and
   * where the server names a company. True when no answer came: the server
   * still refuses a company's client at the purchase (`company_pays`).
   */
  selfPays: ComputedRef<boolean>
  /** The server's answer; undefined while none is held, a failed request included. */
  quote: ComputedRef<PreviewPurchaseResponse | undefined>
}

/**
 * Who would pay a booking of the practice.
 *
 * @param practiceId - the practice asked about
 * @param enabled - whether this screen has anything to ask about
 */
export function usePracticePayer(practiceId: () => string, enabled: () => boolean): PracticePayer {
  const query = useQuery(() => practicePayerQuery({ practiceId: practiceId(), enabled: enabled() }))
  return {
    selfPays: computed(() => {
      const answer = query.data.value
      return answer === undefined ? query.error.value != null : !answer.company_school_id
    }),
    quote: computed(() => query.data.value),
  }
}

/** What a screen reads from the client's packages. */
export interface MyPackages extends ScreenQueryState {
  /** The packages as the server lists them; empty until the first answer. */
  packages: ComputedRef<PackageResponse[]>
  /** An answer is held: only then does an empty list mean "no packages". */
  known: ComputedRef<boolean>
  /** The last request failed over a held answer and none is running: it may be out of date. */
  refreshFailed: ComputedRef<boolean>
  /** Ask again now. Never rejects: a failure lands on the entry. */
  retry: () => Promise<void>
}

/**
 * The client's packages for a screen. `failed` is about having NOTHING to
 * show (screenQueryState) and is not "no packages".
 *
 * @param enabled - whether this screen has anything to ask about
 */
export function useMyPackages(enabled: () => boolean): MyPackages {
  const query = useQuery(() => myPackagesQuery(enabled()))
  return {
    ...screenQueryState(query),
    packages: computed(() => query.data.value ?? []),
    known: computed(() => query.data.value !== undefined),
    refreshFailed: computed(
      () =>
        query.data.value !== undefined &&
        query.error.value != null &&
        query.asyncStatus.value === 'idle',
    ),
    retry: async () => {
      await query.refetch().catch(() => {})
    },
  }
}
