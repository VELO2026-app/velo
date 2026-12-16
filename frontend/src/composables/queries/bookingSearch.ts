// =============================================================================
// VELO Frontend -- finding the viewer's booking for one practice (FE-472)
// =============================================================================
//
// `GET /bookings/me` is paginated, newest booked first, and has no practice
// filter. A screen that reads "my booking for this practice" off the list
// therefore has to load further pages until the booking shows up: a booking
// made before the newest page is otherwise invisible to it.
// =============================================================================

import { computed, onMounted, ref, watch } from 'vue'
import { type useMyBookings } from '@/composables/queries/bookings'

/** The search gives up once this many bookings are loaded. */
export const BOOKING_SEARCH_CAP = 500

/** What the search needs from `useMyBookings()`. */
type BookingList = Pick<
  ReturnType<typeof useMyBookings>,
  'bookings' | 'settled' | 'hasMore' | 'loadMore'
>

/**
 * Loads further pages of the bookings list until it holds a booking for
 * `target()`, the list ends, a page fails or BOOKING_SEARCH_CAP is reached.
 *
 * @remarks
 * `target` returning null means the screen has no booking to look for, and no
 * page is requested. The first booking met is the newest one of the practice
 * (the list is ordered newest booked first), so any status ends the search.
 */
export function useBookingSearch(list: BookingList, target: () => string | null) {
  const pageFailed = ref(false)

  const missing = computed(() => {
    const id = target()
    return id !== null && !list.bookings.value.some((b) => b.practice_id === id)
  })
  const canGoOn = computed(
    () => missing.value && list.hasMore.value && list.bookings.value.length < BOOKING_SEARCH_CAP,
  )

  let running: Promise<void> | null = null

  async function run(): Promise<void> {
    try {
      // A call that joins a refetch already in flight brings no new page, so
      // the calls are bounded too, not only the loaded bookings.
      for (let calls = 0; canGoOn.value; calls++) {
        if (calls === BOOKING_SEARCH_CAP) throw new Error('booking search made no progress')
        await list.loadMore({ cancelRefetch: false })
      }
    } catch {
      pageFailed.value = true
    } finally {
      running = null
    }
  }

  /** Search now (again, after a failed page). Resolves once the search has stopped. */
  function ensure(): Promise<void> {
    if (running) return running
    pageFailed.value = false
    if (!canGoOn.value) return Promise.resolve()
    running = run()
    return running
  }

  // Started from `onMounted`, and hooks run in registration order: a screen
  // that refetches the list on open calls this AFTER its own `onMounted`, so
  // the search joins that refetch. Called before it, the search's request is
  // the one in flight and such a screen may skip its refetch.
  onMounted(() => {
    watch(
      canGoOn,
      (go) => {
        if (go && !pageFailed.value) void ensure()
      },
      { immediate: true },
    )
  })

  return {
    /** Pages are still to be read before the screen can say there is no booking. */
    searching: computed(() => canGoOn.value && !pageFailed.value),
    /** The search stopped short: no booking among the loaded pages, but the list has more. */
    unresolved: computed(
      () => missing.value && list.settled.value && list.hasMore.value && !searching(),
    ),
    ensure,
  }

  function searching(): boolean {
    return canGoOn.value && !pageFailed.value
  }
}
