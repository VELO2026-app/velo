<!--
  VELO Frontend -- MyBookingsView (screen 17, My reservations)

  Two sections instead of status tabs (Figma 17):
    - Upcoming (i18n:user.screens.myBookings.tabs.upcoming): active bookings
      (confirmed/pending) whose practice is not over, live first, then
      soonest. Badges (FE-332, DSGN-44): live
      (i18n:user.screens.myBookings.status.live) while it runs, tomorrow
      (i18n:user.screens.myBookings.status.tomorrow) on the next calendar day
      of the viewer's timezone; any other one shows its date and time only.
    - Past (i18n:user.screens.myBookings.tabs.past): one status badge each --
      cancelled, missed (i18n:user.screens.myBookings.status.noShow, only for
      no_show), otherwise completed (i18n:user.screens.myBookings.done).

  Bookings are fetched page by page (no status filter) and grouped on the
  client; the show-more control (i18n:common.showMore) appends the next page
  (useMyBookings: loadMore / hasMore, a Colada infinite query). Cancellation now lives
  on the detail screens (15/18), so the card is a plain link to the booking
  detail (screen 18).

  Route: /user/bookings (name: 'user-bookings')
-->

<template>
  <div class="bookings">
    <VHeader :title="t('user.screens.myBookings.title')" show-back @back="router.back()" />

    <!-- Loading (initial): skeleton cards held for a visible minimum, then
         crossfaded into whichever state lands (VLoadingSwap). -->
    <VLoadingSwap
      :pending="list.loading.value"
      memory-key="my-bookings"
      :revision="bookingsRevision"
    >
      <template #skeleton>
        <div class="bookings__loader">
          <VSkeletonPracticeCard v-for="i in skeletons" :key="i" />
        </div>
      </template>

      <!-- Error -->
      <VEmptyState
        v-if="list.failed.value"
        icon="warning"
        :title="t('common.loadError')"
        :description="listError"
      >
        <VButton size="sm" @click="list.refetch()">{{
          t('user.screens.myBookings.retry')
        }}</VButton>
      </VEmptyState>

      <!-- Empty (no bookings at all) -->
      <VEmptyState
        v-else-if="upcoming.length === 0 && past.length === 0"
        class="bookings__empty"
        icon="list"
        :title="t('user.screens.myBookings.empty.title')"
        :description="t('user.screens.myBookings.empty.text')"
      />

      <!-- Content -->
      <div v-else class="bookings__content">
        <!-- Upcoming -->
        <section v-if="upcoming.length" class="bookings__section">
          <h2 class="bookings__section-title">{{ t('user.screens.myBookings.tabs.upcoming') }}</h2>
          <div class="bookings__list">
            <BookingCard
              v-for="booking in upcoming"
              :key="booking.id"
              :booking="booking"
              :badge="badgeFor(booking)"
              @click="openDetail(booking)"
            />
          </div>
        </section>

        <!-- Past -->
        <section v-if="past.length" class="bookings__section">
          <h2 class="bookings__section-title">{{ t('user.screens.myBookings.tabs.past') }}</h2>
          <div class="bookings__list">
            <BookingCard
              v-for="booking in past"
              :key="booking.id"
              :booking="booking"
              :badge="badgeFor(booking)"
              @click="openDetail(booking)"
            />
          </div>
        </section>

        <!-- Load more (W-7): the list is paginated -- append the next page, which
             then re-groups into the two sections above. The list's fetching
             flag guards a double-tap; the button hides once every page is loaded. -->
        <div v-if="list.hasMore.value" class="bookings__more">
          <VButton variant="ghost" block :loading="list.fetching.value" @click="onLoadMore">
            {{ t('common.showMore') }}
          </VButton>
        </div>
      </div>
    </VLoadingSwap>
  </div>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { VSkeletonPracticeCard, VLoadingSwap, VEmptyState, VButton } from '@/components/ui'
import { VHeader } from '@/components/layout'
import { useMyBookings } from '@/composables/queries/bookings'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'
import BookingCard from '@/components/shared/BookingCard.vue'
import type { BookingBadge } from '@/components/shared/bookingBadge'
import { isLiveNow, hasEnded as endedByClock } from '@/utils/bookingStatus'
import { relativeDayCode } from '@/utils/format'
import { useViewerTimezone } from '@/composables/useViewerTimezone'
import { useRememberedCount } from '@/composables/useRememberedCount'
import type { BookingWithPracticeResponse } from '@/api/types'

const router = useRouter()
const toast = useToast()
const list = useMyBookings()
const bookings = list.bookings
/** The first page failed: the error rung's text (ADR: the screen words the raw error). */
const listError = computed(() => extractApiError(list.error.value, t('storeErrors.bookings.list')))
const viewerTz = useViewerTimezone()
// Skeleton in the size of the last answer (see useRememberedCount).
/** The list's shape (VLoadingSwap revision): a refresh that adds or drops a
 * booking glides the block's height instead of snapping. */
const bookingsRevision = computed(() => bookings.value.map((b) => b.id).join(','))
const skeletons = useRememberedCount(
  'my-bookings',
  () => bookings.value.length,
  () => !list.loading.value,
  { fallback: 3, max: 3 },
)

// A failed show-more tap (i18n:common.showMore) keeps the list (the error
// rung is initial-load-only, :28) -- which, until now, meant the tap did
// nothing and NOTHING said why. Toast it, as the six admin lists do.
async function onLoadMore(): Promise<void> {
  try {
    await list.loadMore()
  } catch (e) {
    toast.error(extractApiError(e, t('storeErrors.bookings.list')))
  }
}

// -- Grouping --

/** Active bookings the user is going to (or might still go to). */
const UPCOMING_STATUSES = ['confirmed', 'pending'] as const

/**
 * True once the practice has ENDED (`scheduled_at + duration < now`).
 *
 * A booking whose practice is over belongs in t('user.screens.myBookings.tabs.past') even while its status
 * is still confirmed/pending: the backend deliberately keeps that status until
 * the practice is finalized (manually by the master, or by the +24h
 * auto-finalizer) — a settlement grace window, NOT a signal the practice is
 * still upcoming. So "upcoming vs past" is a TIME question here, decided on the
 * client; the booking status drives only the past-section badge.
 */
function hasEnded(b: BookingWithPracticeResponse): boolean {
  return endedByClock(b, Date.now())
}

function isUpcoming(b: BookingWithPracticeResponse): boolean {
  return (UPCOMING_STATUSES as readonly string[]).includes(b.status) && !hasEnded(b)
}

/**
 * True if the practice is in progress — by CLIENT TIME (`start ≤ now < end`) via
 * the shared isLiveNow, in sync with the dashboard's nearest-practice card.
 * (Was practice.status==='live', which depended on the master's manual flip.)
 */
function isLive(b: BookingWithPracticeResponse): boolean {
  return isLiveNow(b, Date.now())
}

/**
 * The booking's day against today, in the VIEWER's profile timezone (SW3,
 * PROMPT №577): the same one BookingCard prints the date in -- not the
 * practice's own and not the browser's, so the badge cannot disagree with it.
 */
function dayCode(b: BookingWithPracticeResponse): 'today' | 'tomorrow' | null {
  return relativeDayCode(b.practice.scheduled_at, viewerTz.value ?? 'UTC')
}

/**
 * Sort rank for upcoming bookings: live (0) first, then today (1),
 * tomorrow (2), then everything else (3). Ties broken by time ascending.
 */
function upcomingRank(b: BookingWithPracticeResponse): number {
  if (isLive(b)) return 0
  const code = dayCode(b)
  if (code === 'today') return 1
  if (code === 'tomorrow') return 2
  return 3
}

/**
 * Upcoming bookings: live first, then today's, then tomorrow's, then the
 * rest, each group sorted by scheduled time ascending.
 */
const upcoming = computed(() => {
  const shown = bookings.value.filter(isUpcoming)
  return [...shown].sort((a, b) => {
    const rankDiff = upcomingRank(a) - upcomingRank(b)
    if (rankDiff !== 0) return rankDiff
    return new Date(a.practice.scheduled_at).getTime() - new Date(b.practice.scheduled_at).getTime()
  })
})

/** Past bookings: attended / no_show / cancelled, most recent first. */
const past = computed(() => {
  const shown = bookings.value.filter((b) => !isUpcoming(b))
  return [...shown].sort(
    (a, b) =>
      new Date(b.practice.scheduled_at).getTime() - new Date(a.practice.scheduled_at).getTime(),
  )
})

// -- Badge logic (lives here -- it depends on the section / status) --
// The matrix of DSGN-44 (FE-332): at most one badge per card.
function badgeFor(b: BookingWithPracticeResponse): BookingBadge | null {
  if (b.status === 'cancelled')
    return { label: t('user.screens.myBookings.cancelled'), variant: 'cancelled' }
  // A miss outranks "completed": one badge, even though the practice is over.
  // B30 (PROMPT №746, owner wording): the same words as PracticeDetailView's
  // status row.
  if (b.status === 'no_show')
    return { label: t('user.screens.myBookings.status.noShow'), variant: 'no_show' }
  // Over and not marked as a miss -> completed, also while the booking is still
  // confirmed and the attendance report has not ripened (bookings/service.py).
  if (b.status === 'attended' || hasEnded(b))
    return { label: t('user.screens.myBookings.done'), variant: 'done' }
  if (isLive(b)) return { label: t('user.screens.myBookings.status.live'), variant: 'live' }
  if (dayCode(b) === 'tomorrow')
    return { label: t('user.screens.myBookings.status.tomorrow'), variant: 'tomorrow' }
  return null
}

// -- Navigation: open the unified practice detail (Batch 6). The dedicated
// booking-detail screen is gone; the practice detail now carries the status
// row + the way into the call and handles past/cancelled bookings. Navigate by practice_id. --
function openDetail(b: BookingWithPracticeResponse): void {
  void router.push({ name: 'practice-detail', params: { id: b.practice_id } })
}

onMounted(() => {
  // B30: always refetch on open, not only when stale -- an ended practice reads
  // completed while its booking is still confirmed, and a cached list may hold
  // that after the attendance report marked a miss; the refetch keeps the list
  // on screen and advances the badge to the verdict.
  // A request already running (the first load, a stale entry) is that refetch.
  if (!list.fetching.value) void list.refetch()
})
</script>

<style scoped>
/* As tall as one booking card, so "nothing" vs "one booking" is not a jump. */
.bookings__empty {
  min-height: var(--velo-card-height-list);
}

.bookings {
  display: flex;
  flex-direction: column;
  min-height: 100%;
}

.bookings__loader {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.bookings__content {
  display: flex;
  flex-direction: column;
  gap: var(--space-5);
  /* F-5 sync: the horizontal padding is dropped -- MobileLayout already
   * provides var(--velo-screen-padding) (=33). This used to be var(--space-4)
   * (16) here, and the cards rendered 304 wide instead of Figma's 336.
   * The vertical padding top/bottom 16 stays (visual breathing room from the
   * header and the tab bar; Figma my-reservations.svg gap header->title is
   * about 28, ours is MobileLayout 16 + 14 (section-title margin) = 30, a
   * 2px divergence). */
  padding: var(--space-4) 0;
}

.bookings__section-title {
  font-family: var(--font-body);
  font-size: var(--velo-fs-20);
  font-weight: 400;
  color: var(--velo-text-primary);
  letter-spacing: 0.02em;
  margin: 0 0 var(--space-3);
}

.bookings__list {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

/* ===== Load more ===== */
.bookings__more {
  display: flex;
  justify-content: center;
  padding-top: var(--space-2);
}
</style>
