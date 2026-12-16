// =============================================================================
// VELO Frontend -- the requests by a personal practice's link, on Pinia Colada (FE-445)
// =============================================================================
//
// One entry per practice: its requests, newest first. staleTime 0: a request
// is sent by another person at any moment, so every visit and every return to
// the app asks again while the held list stays on screen. A refresh that fails
// over a held list is `refreshFailed`, derived and not a toast (as
// ./sessions.ts, and for the same reason: onFailedRequest lives in the admin
// chunk).
//
// The key is under `practices`, so myPracticesChanged() refetches it together
// with the lists an answer changes. An answer to a request is written into the
// list first (writePersonalRequest): a read that started before it must not
// bring the open request back.
//
// The link itself is not server data. The server keeps a hash and shows a url
// once, so the url is held here, in memory, for the session that issued it.
// It stops being offered when a request the master had not seen appears (the
// link was followed), and it never crosses a session end (`generation`).
// =============================================================================

import { computed, shallowReactive, toValue, type ComputedRef, type MaybeRefOrGetter } from 'vue'
import { defineQueryOptions, useQuery, type QueryCache } from '@pinia/colada'
import { ApiResponseError } from '@/api/client'
import { getOneOnOneRequests } from '@/api/oneOnOneMaster'
import type { OneOnOneRequestResponse } from '@/api/types'
import { keys } from '@/composables/queries/keys'
import { screenQueryState, type ScreenQueryState } from '@/composables/queries/screenState'

/** Query options for the requests of one personal practice. */
export const personalRequestsQuery = defineQueryOptions((practiceId: string) => ({
  key: keys.practices.oneOnOneRequests(practiceId),
  query: (): Promise<OneOnOneRequestResponse[]> => getOneOnOneRequests(practiceId),
  staleTime: 0,
}))

/** What a screen reads from the requests of one personal practice. */
export interface PersonalRequests extends ScreenQueryState {
  /** The requests, newest first; undefined until the first answer. */
  requests: ComputedRef<OneOnOneRequestResponse[] | undefined>
  /** The server answered 404: the reader does not manage this practice. */
  notManaged: ComputedRef<boolean>
  /** The last request failed over a held list and none is running: the state may be out of date. */
  refreshFailed: ComputedRef<boolean>
  /** Ask again now. Never rejects: a failure lands on the entry. */
  retry: () => Promise<void>
}

/** The requests of one personal practice for a screen, with its loading and error flags. */
export function usePersonalRequests(practiceId: MaybeRefOrGetter<string>): PersonalRequests {
  const query = useQuery(() => personalRequestsQuery(toValue(practiceId)))
  return {
    ...screenQueryState(query),
    requests: computed(() => query.data.value),
    notManaged: computed(
      () => query.error.value instanceof ApiResponseError && query.error.value.status === 404,
    ),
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

/** Put the server's answer about one request into the held list of its practice. */
export function writePersonalRequest(
  queryCache: QueryCache,
  request: OneOnOneRequestResponse,
): void {
  const key = keys.practices.oneOnOneRequests(request.practice_id)
  const held = queryCache.getQueryData<OneOnOneRequestResponse[]>(key)
  if (held === undefined) return
  queryCache.setQueryData(
    key,
    held.map((r) => (r.id === request.id ? request : r)),
  )
}

interface HeldLink {
  url: string
  /** The session the link was issued in. */
  generation: number
  /** The requests that already existed when the link was issued. */
  seen: readonly string[]
}

const heldLinks = shallowReactive(new Map<string, HeldLink>())

/** Keep the url of a link just issued. `requests` are the ones known before it. */
export function holdPersonalLink(
  practiceId: string,
  url: string,
  requests: readonly OneOnOneRequestResponse[],
  generation: number,
): void {
  heldLinks.set(practiceId, { url, generation, seen: requests.map((r) => r.id) })
}

/** Drop the held url of a practice (a new issue failed in a way that may have stopped it). */
export function forgetPersonalLink(practiceId: string): void {
  heldLinks.delete(practiceId)
}

/**
 * The url this session may still offer for the practice: null when none was
 * issued in this session, and when a request has come since (the link is spent).
 */
export function heldPersonalLink(
  practiceId: string,
  requests: readonly OneOnOneRequestResponse[],
  generation: number,
): string | null {
  const link = heldLinks.get(practiceId)
  if (!link || link.generation !== generation) return null
  return requests.every((r) => link.seen.includes(r.id)) ? link.url : null
}
