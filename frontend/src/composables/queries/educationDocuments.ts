// =============================================================================
// VELO Frontend -- the master's education documents on Pinia Colada (FE-405)
// =============================================================================
//
// One entry: `GET /masters/me/documents`, read by the documents screen of the
// profile and by the document of a method change-request (FE-518). staleTime 0: an admin checks a document without telling this app,
// so every visit and every return asks again, the held list staying on screen.
// A refresh that fails over it says so (`refreshFailed`), like the sessions'.
//
// The application form does not read this entry: it holds its own drafts
// (components/shared/EducationDocuments.vue).
// =============================================================================

import { computed, toValue, type MaybeRefOrGetter } from 'vue'
import { defineQueryOptions, useQuery, type QueryCache } from '@pinia/colada'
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
 * All my documents, drafts included.
 *
 * @param enabled - off, nothing is asked for: a form that is not open yet
 */
export function useMyDocuments(enabled: MaybeRefOrGetter<boolean> = true) {
  const query = useQuery(() => ({ ...myDocumentsQuery(), enabled: toValue(enabled) }))
  return {
    ...screenQueryState(query),
    /** What the server holds; undefined until the first answer. */
    documents: computed(() => query.data.value),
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

/**
 * The documents an admin has or had to check: a draft is a file that neither
 * an application nor a method change-request (BE-258) has taken yet, and nobody
 * but its form shows it.
 */
export function useSentDocuments() {
  const mine = useMyDocuments()
  return {
    ...mine,
    /** What was sent; undefined until the first answer. */
    documents: computed(() => mine.documents.value?.filter((doc) => doc.status !== 'draft')),
  }
}

/** Ask for my documents again: a draft was sent, or one of them is gone. */
export function refetchMyDocuments(queryCache: QueryCache): void {
  void queryCache.invalidateQueries({ key: keys.masters.documents() })
}

/**
 * Write a change of mine into the held list. A read that is on its way was
 * asked for before the change (the file picker's own return of the focus starts
 * one) and would bring the old list back: it is dropped. A list not known yet
 * is asked for whole.
 */
export function patchMyDocuments(
  queryCache: QueryCache,
  update: (held: MasterDocumentResponse[]) => MasterDocumentResponse[],
): void {
  const key = keys.masters.documents()
  const held = queryCache.getQueryData<MasterDocumentResponse[]>(key)
  queryCache.cancelQueries({ key, exact: true })
  queryCache.setQueryData(key, update(held ?? []))
  if (!held) refetchMyDocuments(queryCache)
}
