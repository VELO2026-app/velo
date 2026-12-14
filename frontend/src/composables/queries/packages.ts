// =============================================================================
// VELO Frontend -- the client's packages of sessions on Pinia Colada (FE-437)
// =============================================================================
//
// One entry for every screen that shows the client's packages: the practice
// page and the profile. What this app does to it (a purchase, a booking, a
// cancellation) is a row of ./invalidation.ts.
//
// staleTime 0: an admin returning the rest, or a session written off after it
// took place, moves the numbers without this app's own write. Every visit asks
// again; the cached answer only removes the loader. A refresh that fails over
// a cached answer leaves it and says so (`refreshFailed`), as the sessions
// list does (./sessions.ts) -- a derived line, not a toast.
// =============================================================================

import { computed, type ComputedRef } from 'vue'
import { defineQueryOptions, useQuery } from '@pinia/colada'
import { getMyPackages } from '@/api/packages'
import type { PackageResponse } from '@/api/types'
import { keys } from '@/composables/queries/keys'
import { screenQueryState, type ScreenQueryState } from '@/composables/queries/screenState'

/** Query options for the client's packages (`GET /packages/mine`). */
export const myPackagesQuery = defineQueryOptions((enabled: boolean) => ({
  key: keys.packages.mine(),
  query: (): Promise<PackageResponse[]> => getMyPackages(),
  staleTime: 0,
  enabled,
}))

/** What a screen reads from the client's packages. */
export interface MyPackages extends ScreenQueryState {
  /** The packages as the server lists them; empty until the first answer. */
  packages: ComputedRef<PackageResponse[]>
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
