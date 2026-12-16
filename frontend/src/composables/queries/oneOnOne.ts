// =============================================================================
// VELO Frontend -- the invited person's side of a one-on-one session (FE-446)
// =============================================================================
//
// A person who opened a one-time link (views/user/PersonalLinkView) holds the
// practice until the master decides on their request (BE-368). The practice
// screen reads here which of its states to show:
//
//   no request   -> the book button, which sends a request
//   open         -> waiting for the master; past the start -- too late
//   accepted     -> the server made the person the addressee: the screen reads
//                   the practice again and shows its ordinary booked state. If
//                   that read fails, the person gets a retry
//   declined,
//   expired,
//   cancelled    -> the server closed the practice to the person: its read is a
//                   404, and the request is what tells the person why
//
// staleTime 0: the master decides on another device, so every visit and every
// return to the app asks again while the last answer stays on screen.
// =============================================================================

import { computed, ref, watch, type ComputedRef } from 'vue'
import { defineQueryOptions, useQuery, useQueryCache } from '@pinia/colada'
import { getMyOneOnOneRequest } from '@/api/oneOnOne'
import type { OneOnOneRequestResponse, PracticeResponse } from '@/api/types'
import { keys } from '@/composables/queries/keys'

/** Query options for the person's own request on one practice. */
export const myRequestQuery = defineQueryOptions(
  ({ practiceId, enabled }: { practiceId: string; enabled: boolean }) => ({
    key: keys.practices.myRequest(practiceId),
    query: (): Promise<OneOnOneRequestResponse | null> => getMyOneOnOneRequest(practiceId),
    staleTime: 0,
    enabled,
  }),
)

/**
 * Who the viewer is to the practice on screen:
 * - `ordinary` -- not a one-on-one session, nothing here applies;
 * - `addressee` -- the one person it is for: they book it like any practice;
 * - `holder` -- came by its link and is not its addressee: they ask first;
 * - `onlooker` -- sees it without being either (its master, the curator of its
 *   school): nothing to book.
 */
type OneOnOneRole = 'ordinary' | 'addressee' | 'holder' | 'onlooker'

/**
 * What the holder's actions on the screen show. `settling` -- the request is
 * decided and the practice is being read again, so there is nothing to press.
 * `unsettled` -- that read is over and the screen is still the holder's: it
 * failed, and the person asks for it again.
 */
export type RequestStage =
  'loading' | 'failed' | 'available' | 'waiting' | 'late' | 'settling' | 'unsettled' | 'over'

/** How a request ended without a booking, for the screen of the closed practice. */
export interface RequestEnding {
  reason: 'declined' | 'expired' | 'cancelled'
  /** Money was held at the request, so there was something to give back. */
  refunded: boolean
}

/** What the practice screen tells this composable about itself. */
export interface PracticeRequestOptions {
  /** The practice id of the route. */
  practiceId: () => string
  /** The practice on screen, or null while there is none. */
  practice: () => PracticeResponse | null
  /** The practice read answered 404/403. */
  gone: () => boolean
  /** The signed-in user's id. */
  viewerId: () => string | undefined
  /** The viewer is the practice's master or the curator of its school. */
  manages: () => boolean
  /** The viewer holds a live booking of the practice. */
  booked: () => boolean
  /** The practice's start time has passed. */
  started: () => boolean
  /** The request was decided: read the practice (and the bookings) again. Settles with the practice read. */
  onDecided: () => Promise<void>
}

/** What the practice screen reads back. */
export interface PracticeRequest {
  role: ComputedRef<OneOnOneRole>
  /** Null unless the viewer is a holder without a booking. */
  stage: ComputedRef<RequestStage | null>
  /** Money is held for the open request. */
  held: ComputedRef<boolean>
  /** The last read failed over a held answer: what is shown may be out of date. */
  refreshFailed: ComputedRef<boolean>
  /** Why the closed practice is closed, or null when no request of the viewer says. */
  ending: ComputedRef<RequestEnding | null>
  /** The practice is closed and the answer to "why" is still on its way. */
  checkingEnding: ComputedRef<boolean>
  /** Ask again now. Never rejects: a failure lands on the entry. */
  retry: () => Promise<void>
  /** Show the request the server has just answered with. */
  sent: (request: OneOnOneRequestResponse) => void
}

/** The holder's side of a one-on-one session for the practice screen. */
export function usePracticeRequest(options: PracticeRequestOptions): PracticeRequest {
  const queryCache = useQueryCache()

  const role = computed((): OneOnOneRole => {
    const practice = options.practice()
    if (practice?.practice_type !== 'one_on_one') return 'ordinary'
    if (practice.addressee_user_id) {
      return practice.addressee_user_id === options.viewerId() ? 'addressee' : 'onlooker'
    }
    return options.manages() ? 'onlooker' : 'holder'
  })

  const query = useQuery(() =>
    myRequestQuery({
      practiceId: options.practiceId(),
      enabled: role.value === 'holder' || options.gone(),
    }),
  )

  const rereading = ref(false)
  async function readDecided(): Promise<void> {
    rereading.value = true
    try {
      await options.onDecided()
    } finally {
      rereading.value = false
    }
  }

  const stage = computed((): RequestStage | null => {
    if (role.value !== 'holder' || options.booked()) return null
    const request = query.data.value
    if (request === undefined) {
      return query.error.value != null && query.asyncStatus.value === 'idle' ? 'failed' : 'loading'
    }
    if (request === null) return options.started() ? 'over' : 'available'
    if (request.status === 'open') return options.started() ? 'late' : 'waiting'
    return rereading.value ? 'settling' : 'unsettled'
  })

  // A decision changes what the practice read answers (the addressee, or a 404).
  const decided = computed(() => stage.value === 'settling' || stage.value === 'unsettled')
  watch(
    decided,
    (now) => {
      if (now) void readDecided()
    },
    { immediate: true },
  )

  // "Why is it closed" is awaited once per closing: the answer held here may
  // still say "open", so it is the read started now that counts. Later reads
  // are background ones and leave the screen as it is.
  const explaining = ref(false)
  let closing = 0
  watch(
    options.gone,
    async (gone) => {
      const mine = ++closing
      explaining.value = gone
      if (!gone) return
      await query.refetch().catch(() => {})
      if (mine === closing) explaining.value = false
    },
    { immediate: true },
  )

  const ending = computed((): RequestEnding | null => {
    const request = query.data.value
    if (!options.gone() || !request) return null
    const { status } = request
    if (status !== 'declined' && status !== 'expired' && status !== 'cancelled') return null
    return { reason: status, refunded: request.held_cents > 0 }
  })

  return {
    role,
    stage,
    held: computed(() => (query.data.value?.held_cents ?? 0) > 0),
    refreshFailed: computed(
      () =>
        query.data.value !== undefined &&
        query.error.value != null &&
        query.asyncStatus.value === 'idle',
    ),
    ending,
    checkingEnding: computed(() => explaining.value && !ending.value),
    retry: async () => {
      if (stage.value === 'unsettled') return readDecided()
      await query.refetch().catch(() => {})
    },
    sent: (request) => {
      queryCache.setQueryData(keys.practices.myRequest(request.practice_id), request)
    },
  }
}
