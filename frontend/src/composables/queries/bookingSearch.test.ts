// The bounds of the booking search (FE-472); what each screen does with it is
// in the screens' own tests.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { computed, createApp, h, ref, type App } from 'vue'
import { BOOKING_SEARCH_CAP, useBookingSearch } from '@/composables/queries/bookingSearch'
import type { BookingWithPracticeResponse } from '@/api/types'

let app: App | null = null

afterEach(() => {
  app?.unmount()
  app = null
})

function rows(count: number): BookingWithPracticeResponse[] {
  return Array.from({ length: count }, () => ({ practice_id: 'other' }) as never)
}

function mountSearch(loaded: number, loadMore: () => Promise<unknown>) {
  const bookings = ref(rows(loaded))
  let search!: ReturnType<typeof useBookingSearch>
  app = createApp({
    setup() {
      search = useBookingSearch(
        {
          bookings: computed(() => bookings.value),
          settled: computed(() => true),
          hasMore: computed(() => true),
          loadMore: loadMore as never,
        },
        () => 'p1',
      )
      return () => h('div')
    },
  })
  app.mount(document.createElement('div'))
  return { bookings, search }
}

describe('useBookingSearch', () => {
  it('stops at the cap and reports the question as unresolved', async () => {
    const loadMore = vi.fn(async () => {
      await Promise.resolve() // the first call comes from the mount, before `state` is assigned
      state.bookings.value = [...state.bookings.value, ...rows(20)]
    })
    const state = mountSearch(BOOKING_SEARCH_CAP - 40, loadMore)

    await state.search.ensure()

    expect(loadMore).toHaveBeenCalledTimes(2)
    expect(state.search.searching.value).toBe(false)
    expect(state.search.unresolved.value).toBe(true)
  })

  it('does not cancel a refetch in flight', async () => {
    const loadMore = vi.fn(async () => {
      await Promise.resolve() // the first call comes from the mount, before `state` is assigned
      state.bookings.value = [...state.bookings.value, { practice_id: 'p1' } as never]
    })
    const state = mountSearch(20, loadMore)

    await state.search.ensure()

    expect(loadMore).toHaveBeenCalledWith({ cancelRefetch: false })
  })

  it('waits after a failed page and tries again only when asked', async () => {
    const loadMore = vi.fn(async (): Promise<void> => {
      throw new TypeError('offline')
    })
    const { search, bookings } = mountSearch(20, loadMore)

    await search.ensure()
    expect(loadMore).toHaveBeenCalledTimes(1)
    expect(search.unresolved.value).toBe(true)

    loadMore.mockImplementation(async () => {
      bookings.value = [...bookings.value, { practice_id: 'p1' } as never]
    })
    await search.ensure()

    expect(loadMore).toHaveBeenCalledTimes(2)
    expect(search.unresolved.value).toBe(false)
  })

  it('gives up when the calls bring no page at all', async () => {
    const loadMore = vi.fn(async () => {})
    const { search } = mountSearch(20, loadMore)

    await search.ensure()

    expect(loadMore).toHaveBeenCalledTimes(BOOKING_SEARCH_CAP)
    expect(search.unresolved.value).toBe(true)
  })
})
