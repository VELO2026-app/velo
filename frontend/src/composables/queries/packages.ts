// =============================================================================
// VELO Frontend -- the client's packages of sessions on Pinia Colada (FE-437)
// =============================================================================
//
// One entry for every screen that shows the client's packages: the practice
// page and the profile. Its key is built here and not in ./keys.ts: that
// module is part of the startup chunk every user pays for, and only lazy
// screens read this one (the rule of ./adminKeys.ts).
//
// staleTime 0 and no row in ./invalidation.ts: a booking takes a session of a
// package, a cancellation gives it back and an admin's correction moves the
// numbers, all without this app's own writes. Every visit asks again; the
// cached answer only removes the loader.
// =============================================================================

import { defineQueryOptions } from '@pinia/colada'
import { getMyPackages } from '@/api/packages'
import type { PackageResponse } from '@/api/types'

/** Query-key factory of the client's packages. */
export const packageKeys = {
  /** `GET /packages/mine`. */
  mine: () => ['packages', 'mine'] as const,
}

/** Query options for the client's packages (`GET /packages/mine`). */
export const myPackagesQuery = defineQueryOptions((enabled: boolean) => ({
  key: packageKeys.mine(),
  query: (): Promise<PackageResponse[]> => getMyPackages(),
  staleTime: 0,
  enabled,
}))
