// =============================================================================
// VELO Frontend -- the brand's legal documents on Pinia Colada (FE-194)
// =============================================================================
//
// Two entries: the index of the documents in force and one text. A list of
// documents and the viewer opened from it read the same index entry, so the
// version a person sees in the list is the version they read.
//
// Freshness: the index has the default window and is asked again on a return
// to the app, since a rollout may bring a new version. A text never changes
// under its version (the brand's rule), so it is read once.
// =============================================================================

import { computed, type ComputedRef } from 'vue'
import { defineQueryOptions, useQuery } from '@pinia/colada'
import {
  getLegalDocuments,
  getLegalText,
  LegalTextMissingError,
  type LegalDocument,
} from '@/platform/legal'
import { keys } from '@/composables/queries/keys'
import { screenQueryState, type ScreenQueryState } from '@/composables/queries/screenState'

/** Query options of the index of the documents in force. */
export const legalDocumentsQuery = defineQueryOptions({
  key: keys.legal.index(),
  query: getLegalDocuments,
})

/** What a screen reads of the documents in force. */
export interface LegalDocuments extends ScreenQueryState {
  /** Both sets, in the brand's order; undefined until the first answer. An empty
   *  list is no leave to go on past a consent (platform/legal.ts). */
  documents: ComputedRef<LegalDocument[] | undefined>
  /** Ask again now. Never rejects: a failure lands on the entry. */
  reload: () => Promise<void>
}

/**
 * The documents in force, with the loading and error flags of a screen.
 *
 * @param enabled - Whether anything is asked for now.
 */
export function useLegalDocuments(enabled: () => boolean = () => true): LegalDocuments {
  const query = useQuery(() => ({ ...legalDocumentsQuery, enabled: enabled() }))
  return {
    ...screenQueryState(query),
    documents: computed(() => query.data.value),
    reload: async () => {
      await query.refetch().catch(() => {})
    },
  }
}

/** What the viewer reads of one text. */
export interface LegalText extends ScreenQueryState {
  /** The Markdown; undefined until it is read. */
  text: ComputedRef<string | undefined>
  /** The read said there is no such text, rather than failed. */
  missing: ComputedRef<boolean>
  /** Ask again after a failure. Never rejects: a failure lands on the entry. */
  reload: () => Promise<void>
}

/**
 * The text of a document in one language, in the version its index entry names.
 *
 * @param document - The document to read; null asks for nothing.
 */
export function useLegalText(
  document: () => LegalDocument | null,
  language: () => string,
): LegalText {
  const query = useQuery(() => {
    const { id, version } = document() ?? { id: '', version: '' }
    const lang = language()
    return {
      key: keys.legal.text(id, version, lang),
      query: () => getLegalText(id, version, lang),
      enabled: id !== '',
      staleTime: Infinity,
    }
  })
  const state = screenQueryState(query)
  return {
    ...state,
    text: computed(() => query.data.value),
    missing: computed(
      () => state.failed.value && query.error.value instanceof LegalTextMissingError,
    ),
    // refresh, not refetch: a version that has just come is already on its way.
    reload: async () => {
      await query.refresh().catch(() => {})
    },
  }
}
