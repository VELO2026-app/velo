// =============================================================================
// VELO Frontend -- mutation -> invalidated query keys, the one map (FE-157 4F)
// =============================================================================
//
// A mutation changes server data that other screens hold. Which ones is a
// fact about the server, not about the screen that ran the mutation, so it is
// written down here, once per mutation, instead of in each caller's success
// handler. A row lists key PREFIXES (./keys.ts); every Colada entry under a
// prefix goes stale, and the ones on screen refetch at once.
//
// The admin zone's mutations have their own map, ADMIN_INVALIDATES in
// ./admin.ts, with the same rules: the admin zone loads lazily and this module is part
// of the startup chunk (FE-181). Both maps run through invalidateKeys.
//
// While the migration runs, some of the same data still lives in Pinia
// stores. Each mutation composable refreshes those
// holders next to its `invalidateAfter()` call, marked as legacy; a line
// leaves when its store moves to Colada and its key joins the row here.
// =============================================================================

import { toValue } from 'vue'
import type { EntryKey, QueryCache, UseQueryEntry } from '@pinia/colada'
import { keys } from '@/composables/queries/keys'
import { forgetPersisted } from '@/composables/queries/persist'

/** Each mutation and the query-key prefixes it makes stale. */
export const INVALIDATES = {
  /**
   * `DELETE /bookings/{id}`: the booking turns cancelled, and its practice
   * frees a seat and loses is_booked / is_paid -- in every list that shows it
   * (school feeds, the calendar week) and in its detail. A package of
   * sessions that paid the booking gets the session back, and so does a
   * company's limit.
   */
  cancelBooking: [
    keys.bookings.root(),
    keys.practices.root(),
    keys.packages.root(),
    keys.companySessions.root(),
  ],
  /**
   * `POST /practices/{id}/purchase` or `POST /bookings`: a new booking takes a
   * seat -- every list and the detail of its practice change is_booked /
   * is_paid / seats. Not the school page: a booking makes nobody a member
   * (SchoolMember comes only from an invite, a join or a transfer). A package
   * of sessions or the person's company may have paid it.
   */
  purchaseBooking: [
    keys.bookings.root(),
    keys.practices.root(),
    keys.packages.root(),
    keys.companySessions.root(),
  ],
  /**
   * `POST /waitlist/{id}/confirm`: the waitlist spot becomes a booking, taking
   * a seat, and may spend a session of a package or of a company's limit.
   */
  confirmWaitlist: [
    keys.bookings.root(),
    keys.practices.root(),
    keys.packages.root(),
    keys.companySessions.root(),
  ],
  /**
   * Not a write: a booking's second price preview says the company no longer
   * pays (FE-387), so what the screens hold about it is out of date.
   */
  companyCoverageLost: [keys.packages.root(), keys.companySessions.root()],
  /** `POST /packages`: a new package of sessions, bought or found bought. */
  buyPackage: [keys.packages.root()],
  /** `POST /bookings/{id}/join`: sets `joined_at` on the booking. */
  joinBooking: [keys.bookings.root()],
  /** `POST /bookings/{id}/skip-checkin`: sets `checkin_skipped` on the booking. */
  skipCheckin: [keys.bookings.root()],
  /** `POST /practices/{id}/checkin`: flips `has_checkin` on the booking. */
  submitCheckin: [keys.bookings.root()],
  /** `POST /practices/{id}/feedback`: flips `has_feedback` on the booking. */
  submitFeedback: [keys.bookings.root()],
  /** `POST /practices/{id}/reflection`: flips `has_reflection` on the booking. */
  submitReflection: [keys.bookings.root()],
  /**
   * The master's own practice changed: created, edited, published, cancelled
   * or deleted (queries/master.ts, myPracticesChanged). Every list that shows
   * it -- a school feed included -- and its detail.
   */
  changePractice: [keys.practices.root()],
  /**
   * `POST /schools/join` (the token in the body): a new membership -- every school list and
   * the hub (the dock's Schools tab), the school page's relation, and the
   * practice feeds the membership opens.
   */
  joinSchool: [keys.schools.root(), keys.practices.root()],
  /**
   * `POST /schools/{id}/master-offer/accept`: a new membership (as a master)
   * -- the school lists and the hub, and the feeds it opens.
   */
  acceptSchoolMasterOffer: [keys.schools.lists(), keys.practices.root()],
  /**
   * `DELETE /schools/{id}/membership`: a membership gone (leaving) -- the school lists and the
   * hub. Not the school page: the screen that left still shows it under its
   * toast; its entries are dropped on unmount (forgetSchool, ADR).
   */
  leaveSchool: [keys.schools.lists()],
  /**
   * `POST /schools/{id}/transfer/accept`: the relation turns curator -- the
   * school lists and the hub (a curated school stops counting in the user
   * zone). The page itself is written from the answer (setQueryData).
   */
  acceptSchoolTransfer: [keys.schools.lists()],
  /** `PATCH /masters/me/groups/{id}`: a group's name / description -- the group list. */
  renameGroup: [keys.groups.list()],
  /**
   * `DELETE /masters/me/groups/{id}`: a group gone -- the list. Not the
   * members' entries: the screen that deleted the group still holds its own
   * and leaves; refetching it would only ask for a group that is gone.
   */
  deleteGroup: [keys.groups.list()],
  /**
   * `DELETE /auth/sessions/{id}`: one of the person's sessions gone -- the
   * list of sessions.
   */
  closeSession: [keys.sessions.root()],
  /**
   * `POST /auth/sessions/close-others`: every session but the current one
   * gone -- the list of sessions.
   */
  closeOtherSessions: [keys.sessions.root()],
  /**
   * `POST /users/me/password/change`: the backend closes every session but the
   * current one -- the list of sessions.
   */
  changePassword: [keys.sessions.root()],
} as const satisfies Record<string, readonly EntryKey[]>

/** Name of a mutation that has a row in `INVALIDATES`. */
export type MutationName = keyof typeof INVALIDATES

/**
 * Mark every entry under the mutation's prefixes stale and refetch the ones
 * that matter now (see `invalidateKeys`).
 */
export function invalidateAfter(queryCache: QueryCache, mutation: MutationName): Promise<void> {
  return invalidateKeys(queryCache, INVALIDATES[mutation])
}

/**
 * Mark every entry under the given prefixes stale and refetch the ones
 * that matter now: those on screen, and the persisted ones off screen (small,
 * and their copy must not outlive the change). A persisted copy of an entry
 * not on screen is dropped first (./persist.ts, forgetPersisted).
 *
 * @remarks
 * Resolves when EVERY refetch settled -- each awaited on its own, so one that
 * fails early cannot release a caller still waiting for another (the cancel
 * control waits for the bookings list). Never rejects: a failed refetch is
 * already recorded on its entry (its screen shows it), and a mutation that
 * succeeded on the server must not turn into an error because a follow-up
 * read failed. Entries off screen and not persisted only go stale: their next
 * reader refetches them.
 */
export async function invalidateKeys(
  queryCache: QueryCache,
  prefixes: readonly EntryKey[],
): Promise<void> {
  const entries = new Set<UseQueryEntry>()
  for (const key of prefixes) {
    forgetPersisted(queryCache, key)
    for (const entry of queryCache.getEntries({ key })) entries.add(entry)
  }
  const refetches: Promise<unknown>[] = []
  for (const entry of entries) {
    queryCache.invalidate(entry)
    if (!entry.options || !toValue(entry.options.enabled)) continue
    if (entry.active || entry.meta.persist === true) refetches.push(queryCache.fetch(entry))
  }
  await Promise.allSettled(refetches)
}
