// =============================================================================
// VELO Frontend -- the service kinds of the practice form on Pinia Colada (FE-396)
// =============================================================================
//
// `GET /api/v1/service-kinds` lists the ACTIVE kinds a practice may take. An
// empty list is an answer, not a gap: the instance has no kinds, and then the
// practice form shows no such field and sends none. "Not asked yet" and "asked,
// nothing there" are told apart: `kinds` is null until the first answer lands.
//
// staleTime 0: the admin switches kinds on and off while a master's form is
// open, so every mount and every return to the app asks again; the cached
// copy stays on screen meanwhile.
// =============================================================================

import { computed, type ComputedRef } from 'vue'
import { defineQueryOptions, useQuery } from '@pinia/colada'
import { getActiveServiceKinds, type ServiceKindResponse } from '@/api/serviceKinds'
import { keys } from '@/composables/queries/keys'
import { screenQueryState } from '@/composables/queries/screenState'

/** Query options of the active service kinds. */
export const activeServiceKindsQuery = defineQueryOptions({
  key: keys.serviceKinds.active(),
  query: async (): Promise<ServiceKindResponse[]> => (await getActiveServiceKinds()).service_kinds,
  staleTime: 0,
})

/** What a form needs from the service kinds. */
export interface ServiceKinds {
  /** The active kinds in the catalog's order; null until the first answer lands: "unknown", never "empty". */
  kinds: ComputedRef<ServiceKindResponse[] | null>
  /** No answer yet and a request is in flight. */
  loading: ComputedRef<boolean>
  /** No answer, the last request failed and none is running. */
  failed: ComputedRef<boolean>
  /** Ask again (the retry of a failed read, or after a refusal that names a stale kind). */
  reload: () => Promise<unknown>
}

/** The active service kinds, shared by every form that offers them. */
export function useServiceKinds(): ServiceKinds {
  const query = useQuery(activeServiceKindsQuery)
  const { loading, failed } = screenQueryState(query)
  return {
    kinds: computed(() => query.data.value ?? null),
    loading,
    failed,
    reload: () => query.refetch(),
  }
}
