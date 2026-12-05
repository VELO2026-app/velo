// =============================================================================
// VELO Frontend -- the person's sessions on Pinia Colada (FE-286)
// =============================================================================
//
// One entry: the list of the person's live sessions (BE-275), read by the
// security screen's "where you are signed in" block, and the two mutations
// that shorten it: close one session, close every session but the current.
//
// Freshness: staleTime 0. Another device signs in or out without telling this
// one, so every visit and every return to the app asks again, while the cached
// list stays on screen. A refresh that fails over a cached list leaves the
// list and says so (`refreshFailed`): the rows may be out of date. The words
// belong to the block; this module only tells that it happened. It is not
// onFailedRequest of ./admin.ts, which would pull the admin chunk into this
// screen -- and it is derived, not a toast, so a return to the app while the
// server is down does not repeat it.
//
// A mutation writes its answer into the list before the refetch: the closed
// rows leave at once, and a read that started before the mutation cannot
// bring them back (the same rule as the other lists, "the answer of the
// mutation outranks the older read").
// =============================================================================

import { computed, type ComputedRef } from 'vue'
import {
  defineQueryOptions,
  useMutation,
  useQuery,
  useQueryCache,
  type QueryCache,
} from '@pinia/colada'
import { closeOtherSessions, closeSession, listSessions } from '@/api/sessions'
import { ApiResponseError } from '@/api/client'
import type { SessionItem } from '@/api/types'
import { invalidateAfter } from '@/composables/queries/invalidation'
import { keys } from '@/composables/queries/keys'
import { screenQueryState, type ScreenQueryState } from '@/composables/queries/screenState'
import { useQueryScopeStore } from '@/composables/queries/setup'

/** Code of the 404 that says the session is not one of the person's live ones. */
const SESSION_GONE_CODE = 'session_not_found'

/** Query options for the person's live sessions (`GET /auth/sessions`). */
export const sessionsQuery = defineQueryOptions(() => ({
  key: keys.sessions.list(),
  query: (): Promise<SessionItem[]> => listSessions(),
  staleTime: 0,
}))

/** What the sessions block reads from the list. */
export interface SessionsList extends ScreenQueryState {
  /** The sessions, most recently used first; empty until the first answer. */
  sessions: ComputedRef<SessionItem[]>
  /** An answer is held (a first load landed), so an empty `sessions` is a real empty list. */
  loaded: ComputedRef<boolean>
  /** The last request failed over a held list and none is running: the rows may be out of date. */
  refreshFailed: ComputedRef<boolean>
  /** Ask again now (the retry button). Never rejects: a failure lands on the entry. */
  retry: () => Promise<void>
}

/**
 * The person's sessions for a screen: the list and its loading and error
 * flags. `loading` / `failed` are about having NOTHING to show
 * (screenQueryState); a refresh over a held list is `refreshFailed` at most.
 */
export function useSessions(): SessionsList {
  const query = useQuery(() => sessionsQuery())
  return {
    ...screenQueryState(query),
    sessions: computed(() => query.data.value ?? []),
    loaded: computed(() => query.data.value !== undefined),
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

/** Keep the sessions of the held list that `keep` accepts; no held list, nothing to write. */
function keepSessions(queryCache: QueryCache, keep: (session: SessionItem) => boolean): void {
  const key = keys.sessions.list()
  const held = queryCache.getQueryData<SessionItem[]>(key)
  if (held !== undefined) queryCache.setQueryData(key, held.filter(keep))
}

/**
 * Mutation that closes one of the person's sessions, then refetches the list.
 * Resolves with nothing; a refusal rejects (the block words it).
 *
 * @remarks
 * A 404 `session_not_found` means the session is already gone (closed on
 * another device, or expired): the list is refetched before the refusal
 * reaches the caller, so the row the person tapped is gone either way.
 */
export function useCloseSession() {
  const queryCache = useQueryCache()
  const scope = useQueryScopeStore()
  return useMutation({
    // The session the close was started in (queries/setup.ts, useQueryScopeStore).
    onMutate: () => ({ sessionGeneration: scope.generation() }),
    mutation: (sessionId: string): Promise<void> => closeSession(sessionId),
    async onSuccess(_data, sessionId, { sessionGeneration }) {
      if (sessionGeneration !== scope.generation()) return
      keepSessions(queryCache, (session) => session.id !== sessionId)
      await invalidateAfter(queryCache, 'closeSession')
    },
    async onError(error, _sessionId, context) {
      if (context?.sessionGeneration !== scope.generation()) return
      if (error instanceof ApiResponseError && error.code === SESSION_GONE_CODE) {
        await invalidateAfter(queryCache, 'closeSession')
      }
    },
  })
}

/**
 * Mutation that closes every session of the person but the current one, then
 * refetches the list. Resolves with how many the server closed.
 */
export function useCloseOtherSessions() {
  const queryCache = useQueryCache()
  const scope = useQueryScopeStore()
  return useMutation({
    onMutate: () => ({ sessionGeneration: scope.generation() }),
    async mutation(): Promise<number> {
      return (await closeOtherSessions()).closed
    },
    async onSuccess(_closed, _vars, { sessionGeneration }) {
      if (sessionGeneration !== scope.generation()) return
      keepSessions(queryCache, (session) => session.current)
      await invalidateAfter(queryCache, 'closeOtherSessions')
    },
  })
}
