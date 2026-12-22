// =============================================================================
// VELO Frontend -- the master's education documents on Pinia Colada (FE-405)
// =============================================================================
//
// One entry: `GET /masters/me/documents`, read by the documents screen of the
// profile. staleTime 0: an admin checks a document without telling this app,
// so every visit and every return asks again, the held list staying on screen.
// A refresh that fails over it says so (`refreshFailed`), like the sessions'.
//
// The application form does not read this entry: it holds its own drafts
// (components/shared/EducationDocuments.vue).
// =============================================================================

import { computed } from 'vue'
import { defineQueryOptions, useQuery } from '@pinia/colada'
import { getMyDocuments } from '@/api/masters'
import type { MasterDocumentResponse } from '@/api/types'
import { keys } from '@/composables/queries/keys'
import { screenQueryState } from '@/composables/queries/screenState'

/** Query options for my education documents, the oldest first. */
export const myDocumentsQuery = defineQueryOptions(() => ({
  key: keys.masters.documents(),
  query: async (): Promise<MasterDocumentResponse[]> => (await getMyDocuments()).documents,
  staleTime: 0,
}))

/**
 * The documents an admin has or had to check: a draft is a file that neither
 * an application nor a method change-request (BE-258) has taken yet, and nobody
 * but its form shows it.
 */
export function useSentDocuments() {
  const query = useQuery(() => myDocumentsQuery())
  return {
    ...screenQueryState(query),
    /** What was sent; undefined until the first answer. */
    documents: computed(() => query.data.value?.filter((doc) => doc.status !== 'draft')),
    /** The last request failed over a held list: the statuses may be out of date. */
    refreshFailed: computed(
      () =>
        query.data.value !== undefined &&
        query.error.value != null &&
        query.asyncStatus.value === 'idle',
    ),
    /** Ask again now. Never rejects: a failure lands on the entry. */
    retry: () => void query.refetch(),
  }
}
