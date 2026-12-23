// =============================================================================
// VELO Frontend -- the brand's legal documents on Pinia Colada (FE-194, FE-195)
// =============================================================================
//
// Two entries: the index of the documents in force and one text. A list of
// documents and the viewer opened from it read the same index entry, so the
// version a person sees in the list is the version they read.
//
// Freshness: the index has the default window and is asked again on a return
// to the app, since a rollout may bring a new version. A text never changes
// under its version (the brand's rule), so it is read once.
//
// The person's consents (FE-195) are the backend's (api/legal.ts): one entry of
// the account, written from the answer of an accept.
// =============================================================================

import { computed, type ComputedRef } from 'vue'
import {
  defineQueryOptions,
  useMutation,
  useQuery,
  useQueryCache,
  type QueryCache,
} from '@pinia/colada'
import {
  acceptLegalDocuments,
  getLegalConsents,
  type AcceptedDocument,
  type LegalConsentsRequest,
} from '@/api/legal'
import {
  getLegalDocuments,
  getLegalText,
  LegalTextMissingError,
  type LegalDocument,
  type LegalSet,
} from '@/platform/legal'
import { keys } from '@/composables/queries/keys'
import { screenQueryState, type ScreenQueryState } from '@/composables/queries/screenState'
import { useQueryScopeStore } from '@/composables/queries/setup'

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

/**
 * Read the documents in force now, however fresh the held list is: a rollout
 * may bring a version with no return to the app. Rejects when they cannot be
 * read; the held list then says nothing about the version in force.
 */
export async function readLegalDocumentsNow(queryCache: QueryCache): Promise<void> {
  await queryCache.fetch(queryCache.ensure(legalDocumentsQuery))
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

/** Query options of the person's consents. */
export const legalConsentsQuery = defineQueryOptions({
  key: keys.legal.consents(),
  query: async (): Promise<AcceptedDocument[]> => (await getLegalConsents()).consents,
})

/** What a form reads of the person's consents. */
export interface LegalConsents {
  /** Every version accepted; undefined until the first answer. */
  consents: ComputedRef<AcceptedDocument[] | undefined>
  /** Whether the first answer is still to come. A failure ends the wait: a form
   *  then asks for the consent as for the first time, and the backend keeps the
   *  first record of a version accepted before. */
  waiting: ComputedRef<boolean>
}

/**
 * What the person has accepted.
 *
 * @param enabled - Whether there is a person to ask about: nobody before a sign-in.
 */
export function useLegalConsents(enabled: () => boolean = () => true): LegalConsents {
  const query = useQuery(() => ({ ...legalConsentsQuery, enabled: enabled() }))
  return {
    consents: computed(() => query.data.value),
    waiting: computed(() => enabled() && query.status.value === 'pending'),
  }
}

/**
 * Whether the person has accepted every document of a set in the version in
 * force. False while it is not known, and for an empty set: that one is no leave
 * to go on (platform/legal.ts).
 */
export function useLegalSetAccepted(set: LegalSet): ComputedRef<boolean> {
  const { documents } = useLegalDocuments()
  const { consents } = useLegalConsents()
  return computed(() => {
    const asked = documents.value?.filter((doc) => doc.set === set) ?? []
    return asked.length > 0 && asked.every((doc) => isAccepted(consents.value, doc))
  })
}

/** Whether this version of the document is among the consents. */
export function isAccepted(
  consents: readonly AcceptedDocument[] | undefined,
  { id, version }: LegalDocument,
): boolean {
  return consents?.some((seen) => seen.document === id && seen.version === version) ?? false
}

/** Mutation that records a consent. Rejects with the raw API error; nothing is recorded then. */
export function useAcceptLegalDocuments() {
  const queryCache = useQueryCache()
  const scope = useQueryScopeStore()
  return useMutation({
    // The session the consent was given in (queries/setup.ts, useQueryScopeStore).
    onMutate: () => ({ sessionGeneration: scope.generation() }),
    mutation: (body: LegalConsentsRequest) => acceptLegalDocuments(body),
    onSuccess({ consents }, _body, { sessionGeneration }) {
      if (sessionGeneration !== scope.generation()) return
      // A read still in flight was asked before the accept: it must not land over it.
      queryCache.cancelQueries({ key: keys.legal.consents() })
      queryCache.setQueryData(keys.legal.consents(), consents)
    },
  })
}
