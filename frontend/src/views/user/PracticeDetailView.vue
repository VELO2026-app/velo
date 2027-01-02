<!--
  VELO Frontend -- PracticeDetailView (Phase F3.2, updated F4.1, F5, F9.1, DS-sprint)

  Full practice detail screen. Matches design Dashboard 2 / booked-practice layout:
    - Hero: white card with IconMeditation SVG + title + meta + the paid
      badge (i18n:user.screens.userDashboard.paidBadge)
    - Accordions: about the practice
      (i18n:user.screens.practiceDetail.aboutSection, description), what to
      prepare (i18n:user.screens.practiceDetail.prepareSection,
      what_to_prepare)
    - Master card: avatar + name + check + methods tags (VTag) + arrow
      and under it the write-to-master button (FE-468, owner 2026-12-16)
    - Contraindications banner (if practice.contraindications)
    - Sticky footer: price + action button + cancel booking

  F4.1: BookingPopup (purchase flow with promo).
  F5 review fix:
    W-21: booked state derived from the bookings list instead of local ref.
  FE-413: the way into the call leads the footer for a confirmed booking until the session
  ends -- the dashboard card's button (it opens the live screen).
  FE-437: under the actions, the packages of this master at this price and
  the purchase of one (views/user/packages/PracticePackages).
  F9.1: Sticky footer action is now context-aware:
    - Not booked + available  -> book (i18n:user.screens.practiceDetail.cta.book)
                                 / book free
                                 (i18n:user.screens.practiceDetail.cta.bookFree)
    - Booked + in check-in window  -> check-in
                                 (i18n:user.screens.practiceDetail.checkinCta)
    - Booked + check-in sent, not started -> the sent note in its place
                                 (i18n:user.screens.checkin.sentNote)
    - Booked + in feedback window  -> leave feedback
                                 (i18n:user.screens.practiceDetail.feedbackCta)
    - Booked + outside any window  -> the booked status
                                 (i18n:user.screens.practiceDetail.state.booked)
    - Booked (cancellable)         -> cancel booking
                                 (i18n:user.screens.practiceDetail.cancelBooking)
  BE-108: a no_show booking without a reflection also gets the share-mood
    control (i18n:user.screens.practiceDetail.shareMood, secondary), after
    the watch-recording CTA (i18n:user.screens.practiceDetail.recordingCta)
    when a recording exists.
  DS-sprint: accordions, master methods tags, contraindications banner.

  Route: /user/practices/:id
  Param: id (practice UUID)
-->

<template>
  <!-- Loading: only for a practice nothing is known about yet (a revisit or
       a practice from the calendar list renders at once -- stores/practices).
       The header is real so the back button and title never pop in; the
       skeleton keeps the hero + section geometry. Once seen, the loader is
       held for a visible minimum (useLoadingHold) and the page then fades in
       (.velo-reveal); no grid crossfade here -- both branches teleport a
       VHeader into the island, two at once would stack. -->
  <div v-if="detailSkeleton || oneOnOne.checkingEnding.value" class="detail__loader">
    <VHeader :title="t('user.screens.practiceDetail.titlePlain')" show-back @back="goBack" />
    <!-- 172px = PracticeHeroCard's catalog height (icon + title + meta + dots). -->
    <VSkeleton class="detail__hero" shape="rect" height="172px" />
    <div class="detail__body">
      <VSkeleton v-for="i in 3" :key="i" shape="pill" />
    </div>
  </div>

  <!-- FE-446: closed because the person's request by a one-time link ended
       without a booking -- the request says how. -->
  <VEmptyState
    v-else-if="endedRequest"
    icon="calendar"
    :title="endedRequest.title"
    :description="endedRequest.description"
  >
    <VButton size="sm" variant="secondary" @click="goBack">{{ t('ui.back') }}</VButton>
  </VEmptyState>

  <!-- Closed to this viewer, and the server says whose it is (FE-447). -->
  <VEmptyState
    v-else-if="store.selectedClosed"
    icon="group"
    :title="t('user.screens.practiceClosed.title')"
    :description="closedPracticeText(store.selectedClosed)"
  >
    <div class="detail__closed-actions">
      <WriteToMasterButton
        :master-id="store.selectedClosed.masterId"
        :name="store.selectedClosed.masterName"
        variant="primary"
      />
      <VButton size="lg" block variant="secondary" @click="goBack">{{ t('ui.back') }}</VButton>
    </div>
  </VEmptyState>

  <!-- Unavailable (FE-447): a plain 404 -- gone, a one-on-one session, a block,
       or closed on an instance that does not say so (BE-374). The text names
       none for sure (i18n:user.screens.practiceUnavailable.text). Not an
       error state. -->
  <VEmptyState
    v-else-if="store.selectedGone"
    icon="group"
    :title="t('user.screens.practiceUnavailable.title')"
    :description="t('user.screens.practiceUnavailable.text')"
  >
    <VButton size="sm" variant="secondary" @click="goBack">{{ t('ui.back') }}</VButton>
  </VEmptyState>

  <!-- Error -->
  <VEmptyState
    v-else-if="store.selectedError"
    icon="warning"
    :title="t('common.loadError')"
    :description="store.selectedError"
  >
    <VButton size="sm" @click="retryLoad">{{ t('common.retry') }}</VButton>
    <VButton size="sm" variant="secondary" @click="goBack">{{ t('ui.back') }}</VButton>
  </VEmptyState>

  <!-- Content -->
  <div v-else-if="practice" class="detail" :class="{ 'velo-reveal': detailReveal }">
    <!-- Back button header (contextual: catalog vs booked). The «…» kebab
         (BE-63) is shown to the practice's master OR the curator of the school
         it belongs to -- the two managers the backend accepts on PATCH -- and
         routes them straight to the master-zone edit screen. Editable statuses
         only, mirroring the master hub; see canManage below. -->
    <VHeader
      :title="
        hasAnyBooking
          ? t('user.screens.practiceDetail.titleBooked')
          : t('user.screens.practiceDetail.titlePlain')
      "
      show-back
      @back="goBack"
    >
      <template v-if="canManage" #action>
        <VMenu :aria-label="t('user.screens.practiceDetail.menuAria')">
          <template #default="{ close }">
            <VMenuItem
              :icon="IconPen"
              :ariaLabel="t('ui.edit')"
              @click="
                () => {
                  goEdit()
                  close()
                }
              "
            />
          </template>
        </VMenu>
      </template>
    </VHeader>

    <!-- Single unified scroll: the whole screen scrolls in MobileLayout's
         __main (no nested scroll/pinned footer). Hero + body + actions flow. -->
    <!-- Hero card (shared component) -->
    <div class="detail__hero">
      <PracticeHeroCard
        :title="practice.title"
        :date="formattedDate"
        :duration="formattedDuration"
        :participants="!booked ? formattedParticipants : null"
        :direction="practice.direction"
        :difficulty-dots="difficultyDots"
        :difficulty-label="difficultyLabel"
      />
    </div>

    <!-- Body -->
    <div class="detail__body">
      <!-- Status row (Batch 6: ported from BookingDetailView). Shown when
             the viewer holds a booking for this practice in any status. -->
      <VCard v-if="myAnyBooking" class="detail__status-row" padding="none">
        <span class="detail__status-label">{{
          t('user.screens.practiceDetail.fields.status')
        }}</span>
        <VBadge :variant="statusVariant">
          <component :is="statusIcon" v-if="statusIcon" :size="12" />
          {{ statusLabel }}
        </VBadge>
      </VCard>

      <!-- About accordion (i18n:user.screens.practiceDetail.aboutSection) -->
      <VAccordion
        v-if="practice.description"
        :title="t('user.screens.practiceDetail.aboutSection')"
      >
        <p class="detail__accordion-text">{{ practice.description }}</p>
      </VAccordion>

      <!-- What-to-prepare accordion (i18n:user.screens.practiceDetail.prepareSection) -->
      <VAccordion
        v-if="practice.what_to_prepare"
        :title="t('user.screens.practiceDetail.prepareSection')"
      >
        <p class="detail__accordion-text">{{ practice.what_to_prepare }}</p>
      </VAccordion>

      <!-- Master card (shared component) -->
      <section class="detail__section">
        <h2 class="detail__section-title">{{ t('user.screens.practiceDetail.fields.master') }}</h2>
        <MasterCard
          :master-name="practice.master_name"
          :methods="practice.master_methods"
          :avatar-url="practice.master_avatar_url"
          :master-id="practice.master_id"
        />
        <WriteToMasterButton
          class="detail__write"
          :master-id="practice.master_id"
          :name="practice.master_name"
          :variant="hasPrimaryAction ? 'secondary' : 'primary'"
        />
      </section>

      <!-- Contraindications (shared Banner) -->
      <Banner
        v-if="practice.contraindications"
        variant="warning"
        :title="t('user.screens.practiceDetail.contraindications')"
        :body="practice.contraindications"
        class="detail__contraindications"
      >
        <template #icon><IconWarning :size="22" /></template>
      </Banner>
    </div>

    <!-- Footer: price + action (flows at the end of the unified scroll) -->
    <div class="detail__actions">
      <!-- Price row: only for the catalog (not-booked) view. In the booked
           view (i18n:user.screens.practiceDetail.titleBooked, Figma 15) the
           practice is already paid for,
           so the price row is hidden. -->
      <!-- FE-387: what a company changes about the price replaces the price row:
           the company pays, or its limit is used up and the person does. -->
      <VCard v-if="companyDue" class="detail__due" padding="none" data-testid="company-due">
        <span class="detail__due-label">{{ t('user.screens.companyDue.label') }}</span>
        <span class="detail__due-value">{{ dueAmount }}</span>
        <span class="detail__due-title">
          {{
            companyDue === 'covered'
              ? t('user.screens.companyDue.covered')
              : t('user.screens.companyDue.spent')
          }}
        </span>
        <span class="detail__due-note">
          {{
            companyDue === 'covered'
              ? t('user.screens.companyDue.coveredNote')
              : t('user.screens.companyDue.spentNote')
          }}
        </span>
      </VCard>
      <VCard
        v-else-if="!booked && !bookingClosedByPayments"
        class="detail__price-row"
        padding="none"
      >
        <span class="detail__price-label">{{ t('user.screens.practiceDetail.fields.price') }}</span>
        <span
          class="detail__price-value"
          :class="{ 'detail__price-value--free': practice.is_free }"
        >
          {{ formattedPrice }}
        </span>
      </VCard>

      <!-- FE-413: the way into the session, as the dashboard card's:
           the same bookings are eligible (utils/nearestBookings) and the same
           states disable it. The reminder's link lands on this screen. A
           practice with no call (FE-163) has a plain note in its place. -->
      <template v-if="entryBooking">
        <Banner
          v-if="meetingMoved(entryBooking.practice)"
          :title="t('user.screens.practiceMove.moved.title')"
        />
        <VButton
          v-if="entryState !== 'none'"
          variant="secondary"
          size="lg"
          block
          :disabled="entryState !== 'ready'"
          @click="onEnter(entryBooking)"
        >
          {{ t('user.screens.practiceLive.join') }}
        </VButton>
        <p v-else class="detail__online-unavailable">{{ t('common.onlineUnavailable') }}</p>
        <VBadge v-if="entryState === 'failed'" variant="error" class="detail__entry-note">
          {{ t('user.screens.userDashboard.meetingFailed') }}
        </VBadge>
        <VBadge
          v-else-if="entryState === 'unavailable'"
          variant="warning"
          class="detail__entry-note"
        >
          {{ t('user.screens.userDashboard.entryUnavailable') }}
        </VBadge>
      </template>

      <!-- FE-546: once sent, the check-in button's place says so. Above the
           ladder below, not between its rungs: a v-if there would cut it. -->
      <CheckinSentNote v-if="checkinSent" />

      <!-- F9.1: Check-in button (confirmed booking in check-in window) -->
      <VButton
        v-if="booked && inCheckinWindow"
        variant="primary"
        size="lg"
        block
        @click="onCheckin"
      >
        {{ t('user.screens.practiceDetail.checkinCta') }}
      </VButton>

      <!-- F9.1: Feedback button (attended booking in feedback window) -->
      <VButton
        v-else-if="booked && inFeedbackWindow"
        variant="primary"
        size="lg"
        block
        @click="onFeedback"
      >
        {{ t('user.screens.practiceDetail.feedbackCta') }}
      </VButton>

      <!-- REC-1: watch-recording button. Shown ONLY when the API has
           confirmed a recording exists (recordingUrl is non-null) -- no
           disabled/placeholder state, no cutoff date, nothing stored: a
           practice that ran before recording was switched on shows nothing
           here, by construction (owner ruling, PROMPT №620). Sits after the
           feedback branch on purpose: while the feedback window is open,
           that CTA wins (rating the practice is the more time-limited ask);
           recording outlives it (7 days) and takes over once feedback's
           window closes, or immediately for a no_show, which never has one.
           Gated on recordingUrl ALONE, deliberately not `booked` too --
           `booked` (line ~262) excludes no_show on purpose for the
           book/check-in/feedback ladder, and reusing it here would silently
           hide this button for exactly the no_show case the owner's ruling
           requires ("no_show gets the same access as attended"). refreshRecording
           already re-derives its own eligibility before ever setting this ref. -->
      <template v-else-if="recordingUrl">
        <VButton variant="primary" size="lg" block @click="onWatchRecording">
          {{ t('user.screens.practiceDetail.recordingCta') }}
        </VButton>
        <!-- Proposal only -- NOT owner-approved (PROMPT №620 task d). 7 days
             is the real retention at the call service (owner-set in the console);
             phrased as a fact about the recording, not a promise from us --
             our backend does not control when the service deletes the file. -->
        <p class="detail__recording-caption">
          {{ t('user.screens.practiceDetail.bookingWindow') }}
        </p>
      </template>

      <!-- BE-108: no-show reflection. OUTSIDE the v-if/else-if ladder above
           on purpose: for a no_show booking the only rung that can fire is
           the recording, and the owner wants both buttons -- recording
           first, this one second. -->
      <VButton v-if="canReflect" variant="secondary" size="lg" block @click="onReflect">
        {{ t('user.screens.practiceDetail.shareMood') }}
      </VButton>

      <!-- Booked but no active window: NO CTA here. The booked state is
           shown in the status row
           (i18n:user.screens.practiceDetail.state.booked); the old disabled
           button was
           dead weight and ate vertical space (operator, 2026-06-04). -->

      <!-- FE-446: a person who came by a one-time link asks the master first. -->
      <PracticeRequestActions
        v-else-if="requestStage"
        :stage="requestStage"
        :master-name="practice.master_name"
        :held="oneOnOne.held.value"
        :refresh-failed="oneOnOne.refreshFailed.value"
        @book="onBook"
        @retry="oneOnOne.retry"
      />

      <!-- Not booked: book button. Hidden for the practice owner, for a
           finished booking (attended/no_show — no re-booking), for a
           one-on-one session that is somebody else's (FE-446), and once the
           practice has started (practiceStarted) — a started practice can no
           longer be booked (backend enforces the same). A cancelled booking
           on a not-yet-started practice still may re-book. When hidden for a
           started practice we simply show no CTA. -->
      <p
        v-else-if="
          bookingClosedByPayments && !isMaster && !onlooker && !isPastBooking && !practiceStarted
        "
        class="detail__booking-closed"
      >
        {{ t('user.screens.practiceDetail.state.bookingUnavailable') }}
      </p>
      <VButton
        v-else-if="offersBooking"
        variant="primary"
        size="lg"
        block
        :disabled="full"
        @click="onBook"
      >
        {{ bookButtonText }}
      </VButton>
      <!-- FE-472: booked by the server's flag, but the booking itself could not
           be read: without it there is no cancel, so say so and offer a retry. -->
      <LoadErrorState v-if="booked && bookingSearch.unresolved.value" @retry="retryBookingSearch" />

      <!-- Cancel booking button (visible when booked and cancellable).
           Per Figma booked-practice.svg — solid pink (#F795A2 = velo-pink-300),
           that's `variant="danger"` (already exists in VButton). -->
      <VButton
        v-if="booked && canCancel"
        variant="danger"
        size="lg"
        block
        :loading="cancelling"
        @click="onCancelBooking"
      >
        {{ t('user.screens.practiceDetail.cancelBooking') }}
      </VButton>

      <!-- FE-437: what a package of this master covers, and buying one. Not for
           the holder of a one-time link until the master decides (FE-446): the
           money would stay in a package of a master who may decline. -->
      <PracticePackages
        v-if="oneOnOne.role.value !== 'holder'"
        :key="practice.id"
        :practice="practice"
        :booked="booked"
      />
    </div>

    <!-- Booking popup; for a person who came by a one-time link it sends a request -->
    <BookingPopup
      :practice="practice"
      :open="showBookingPopup"
      :request="oneOnOne.role.value === 'holder'"
      :company-limit-spent="companyDue === 'spent'"
      :topped-up-cents="toppedUpCents"
      @close="onBookingClose"
      @purchased="onPurchased"
      @sold-out="onSoldOut"
      @requested="onRequested"
      @stale="onRequestStale"
    />

    <!-- FE-470: the cancel question. A paid booking hears the refund rule
         before the cancel (a late cancel keeps the money with the master). -->
    <VConfirmDialog
      :open="confirmingCancel"
      :title="t('user.screens.practiceDetail.cancelConfirm.title')"
      :message="cancelConfirmMessage"
      :confirm-label="t('user.screens.practiceDetail.cancelBooking')"
      :cancel-label="t('user.screens.practiceDetail.cancelConfirm.keep')"
      danger
      :loading="cancelling"
      @confirm="onConfirmCancel"
      @cancel="confirmingCancel = false"
    />

    <!-- Full-screen sold-out state (i18n:shared.soldOut.title; the race:
         the spots filled up while the user was reading/booking). Overlays
         the frame, like .form-shell-success. -->
    <PracticeSoldOut
      v-if="soldOut"
      :text="soldOutText"
      @find-other="onFindOther"
      @close="soldOut = false"
    />
  </div>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed, ref, onMounted, watch, type Component } from 'vue'
import { useNow } from '@/composables/useNow'
import { useRoute, useRouter } from 'vue-router'
import { backOrHome } from '@/router/backOrHome'
import { optionalRouteParam, routeParam } from '@/router/routeParam'
import { usePracticesStore } from '@/stores/practices'
import { useMyBookings } from '@/composables/queries/bookings'
import { useBookingSearch } from '@/composables/queries/bookingSearch'
import { useCompanyDue } from '@/composables/queries/companySessions'
import {
  VSkeleton,
  VEmptyState,
  VButton,
  VBadge,
  VAccordion,
  VCard,
  VMenu,
  VMenuItem,
  VConfirmDialog,
} from '@/components/ui'
import { VHeader } from '@/components/layout'
import { useAuthStore } from '@/stores/auth'
import { useMySchools } from '@/composables/queries/schools'
import { useToast } from '@/composables/useToast'
import { useCancelBooking } from '@/composables/queries/bookings'
import { extractApiError } from '@/composables/useApiError'
import { useLoadingHold } from '@/composables/useLoadingHold'
import BookingPopup from '@/components/shared/BookingPopup.vue'
import LoadErrorState from '@/components/shared/LoadErrorState.vue'
import PracticeRequestActions from '@/components/shared/PracticeRequestActions.vue'
import { usePracticeRequest, type RequestStage } from '@/composables/queries/oneOnOne'
import PracticeSoldOut from '@/components/shared/PracticeSoldOut.vue'
import { clearBookingTopup, readBookingTopup, type BookingTopup } from '@/composables/bookingTopup'
import PracticeHeroCard from '@/components/shared/PracticeHeroCard.vue'
import MasterCard from '@/components/shared/MasterCard.vue'
import WriteToMasterButton from '@/components/shared/WriteToMasterButton.vue'
import PracticePackages from '@/views/user/packages/PracticePackages.vue'
import Banner from '@/components/shared/Banner.vue'
import CheckinSentNote from '@/components/shared/CheckinSentNote.vue'
import { formatDate, formatDuration, formatMoney, formatParticipants, isFull } from '@/utils/format'
import { IconCheck, IconClose, IconWarning, IconPen } from '@/components/icons'
import { DIFFICULTY_DOTS, DIFFICULTY_LABEL } from '@/utils/displayHelpers'
import { hasEnded } from '@/utils/bookingStatus'
import { closedPracticeText } from '@/utils/closedPractice'
import { selectActionableBookings } from '@/utils/nearestBookings'
import { bookingEntryState, meetingMoved } from '@/utils/entryState'
import { useViewerTimezone } from '@/composables/useViewerTimezone'
import { usePracticeWindows } from '@/composables/usePracticeWindows'
import { platform } from '@/platform'
import { isOptionEnabled } from '@/platform/instance'
import { getBookingRecording } from '@/api/bookings'
import type {
  BookingStatus,
  BookingWithPracticeResponse,
  OneOnOneRequestResponse,
  PracticeDifficulty,
} from '@/api/types'

const route = useRoute()
const router = useRouter()
// The check-in and feedback windows the buttons are judged by.
const { isInCheckinWindow, isInFeedbackWindow } = usePracticeWindows()
const store = usePracticesStore()
const { showSkeleton: detailSkeleton, reveal: detailReveal } = useLoadingHold(
  () => store.selectedLoading,
)
const myBookings = useMyBookings()
const bookings = myBookings.bookings

const practice = computed(() => store.selected)

function retryBookingSearch(): void {
  void bookingSearch.ensure()
}

/** Retry after a transient load failure (a gone practice offers only Back). */
function retryLoad(): void {
  void store.fetchPractice(route.params.id as string)
}

// -- Difficulty indicator (Calendar iteration) --
// Filled-dot count (0 hides the block) + human label, from data.taxonomy.
const difficultyDots = computed<number>(() => {
  const d = practice.value?.difficulty
  return d ? DIFFICULTY_DOTS[d as PracticeDifficulty] : 0
})
const difficultyLabel = computed<string>(() => {
  const d = practice.value?.difficulty
  return d ? DIFFICULTY_LABEL[d as PracticeDifficulty] : ''
})

// -- Booking state --
const showBookingPopup = ref(false)
// The fullscreen sold-out state (i18n:shared.soldOut.title) for the
// practice_full race during booking.
const soldOut = ref(false)
/** FE-561: a top-up for this session has just been credited; the popup says so. */
const toppedUpCents = ref<number | null>(null)
/** After a top-up the sold-out state says where the money is instead. */
const soldOutText = ref('')
const authStore = useAuthStore()
const toast = useToast()

// Prevent master from booking their own practice (backend also enforces this,
// but we hide the button entirely to avoid a pointless UX dead-end).
const isMaster = computed(() => !!practice.value && practice.value.master_id === authStore.user?.id)

// =========================================================================
// BE-63 on this screen: the practice's master OR the curator of the school it
// belongs to manages it. School-surface taps (school page feed, calendar,
// the general feed) land here for BOTH of them, and neither had an edit entry
// on this read-only user-zone screen. The kebab routes them straight to the
// master-zone edit screen -- never to the master hub, whose attendance fetch
// is owner-only and would 404 a curator.
//
// Visibility mirrors the master hub: editable statuses only. The session must
// already be in the master role -- roleGuard('master') on the /master shell
// silently bounces any other role to /user/dashboard, and auth.switchRole is
// a tester-only tool, never a navigation step. My schools (relation per
// school) are the shells' own hub entry (useMySchools); a probe still in
// flight keeps the kebab hidden and lets it appear once the data lands --
// fail-closed, the same contract the schools tab (i18n:tabs.schools) follows.
// =========================================================================
const mySchools = useMySchools()
const isCuratorOfSchool = computed((): boolean => {
  const schoolId = practice.value?.school_id
  if (!schoolId) return false
  return mySchools.value.some((g) => g.relation === 'curator' && g.id === schoolId)
})
const isEditableStatus = computed((): boolean => {
  const status = practice.value?.status
  return status === 'draft' || status === 'scheduled' || status === 'live'
})
const canManage = computed(
  (): boolean =>
    authStore.role === 'master' &&
    isEditableStatus.value &&
    (isMaster.value || isCuratorOfSchool.value),
)
function goEdit(): void {
  const id = practice.value?.id
  if (!id) return
  void router.push({ name: 'master-practice-edit', params: { id } })
}

// W-21: Derive booked state from the bookings list (survives navigation).
// Falls back to local flag for immediate feedback after purchase.
const justPurchased = ref(false)

const booked = computed(() => {
  if (justPurchased.value) return true
  if (!practice.value) return false
  const mine = bookings.value.filter((b) => b.practice_id === practice.value?.id)
  // No row loaded for the practice: the server's flag answers (FE-472). A
  // loaded row outranks it -- the flag is stale right after a cancellation.
  if (mine.length === 0) return !!practice.value.is_booked
  return mine.some(
    (b) => b.status === 'confirmed' || b.status === 'pending' || b.status === 'attended',
  )
})

// =========================================================================
// F9.1: Time window helpers
// =========================================================================

// Reactive clock -- updated every 60s so window computeds re-evaluate
// without requiring a page reload (C-1 fix).
const now = useNow(60_000)

/**
 * Returns the booking matching this practice (any active-ish status).
 * Used to read status for window checks.
 */
const myBooking = computed(() => {
  const current = practice.value
  if (!current) return null
  return bookings.value.find((b) => b.practice_id === current.id) ?? null
})

// =========================================================================
// Batch 6: merged the booking screen (i18n:booking.title). The dedicated
// BookingDetailView is gone; its unique pieces (a status row + a card of the call,
// since FE-413 a button) live here now.
//
// `myAnyBooking` is ANY booking the viewer holds for this practice, in ANY
// status (including cancelled / no_show) -- so the history (status row, the
// booked title, i18n:user.screens.practiceDetail.titleBooked) survives for
// past/cancelled bookings. This is separate
// from `booked` / `myBooking` above (active-status semantics), which keep
// driving price / t('user.screens.practiceDetail.cta.book') / t('user.screens.practiceDetail.state.booked') / check-in / feedback and
// must NOT change. Selection: an active booking
// (confirmed/pending/attended) wins; otherwise the latest by created_at.
// =========================================================================
const _ACTIVE_BOOKING_STATUSES = ['confirmed', 'pending', 'attended'] as const

const myAnyBooking = computed((): BookingWithPracticeResponse | null => {
  if (!practice.value) return null
  const pid = practice.value.id
  const mine = bookings.value.filter((b) => b.practice_id === pid)
  if (mine.length === 0) return null
  const active = mine.find((b) =>
    (_ACTIVE_BOOKING_STATUSES as readonly string[]).includes(b.status),
  )
  if (active) return active
  // No active booking -> the most recent one (cancelled / no_show history).
  // `?? null` satisfies noUncheckedIndexedAccess; mine is non-empty here.
  return (
    [...mine].sort(
      (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime(),
    )[0] ?? null
  )
})

/** `Any booking exists (any status) -> show the booked framing`
 *  (i18n:user.screens.practiceDetail.titleBooked). */
const hasAnyBooking = computed((): boolean => myAnyBooking.value !== null)

/** `A finished booking (attended / no_show) -> hide` the t('user.screens.practiceDetail.cta.book') CTA. */
const isPastBooking = computed((): boolean => {
  const b = myAnyBooking.value
  return !!b && (b.status === 'attended' || b.status === 'no_show')
})

/**
 * True once the practice has started (`scheduled_at <= now`). The booking
 * endpoint rejects a started practice (backend create_booking time guard);
 * we hide the t('user.screens.practiceDetail.cta.book') CTA so it never dangles on a past practice
 * opened from history / a deep link. Uses the reactive `now` (60s tick) so
 * the button disappears live when the start time passes. The backend stays
 * the source of truth (direct API call / the start-while-open race).
 */
const practiceStarted = computed((): boolean => {
  if (!practice.value) return false
  return new Date(practice.value.scheduled_at).getTime() <= now.value
})

// -- A one-on-one session and the request by its one-time link (FE-446) --
// Below everything it reads: its stage is evaluated at once.
const oneOnOne = usePracticeRequest({
  practiceId: () => optionalRouteParam(route, 'id') ?? '',
  practice: () => practice.value,
  gone: () => store.selectedGone,
  viewerId: () => authStore.user?.id,
  manages: () => isMaster.value || isCuratorOfSchool.value,
  booked: () => booked.value,
  started: () => practiceStarted.value,
  onDecided: () => {
    void myBookings.refetch()
    return store.fetchPractice(routeParam(route, 'id'))
  },
})

/** A one-on-one session that is neither for the viewer nor theirs to ask for. */
const onlooker = computed((): boolean => oneOnOne.role.value === 'onlooker')

/** What the actions show for a person who came by the link, or null. With
 *  payments off a paid session takes no new request: the closed note below. */
const requestStage = computed((): RequestStage | null => {
  const stage = oneOnOne.stage.value
  return stage === 'available' && bookingClosedByPayments.value ? null : stage
})

/** The words for a session closed because the person's request ended, or null. */
const endedRequest = computed((): { title: string; description: string } | null => {
  const ending = oneOnOne.ending.value
  if (!ending) return null
  const words = {
    declined: {
      title: t('user.screens.practiceRequest.declined.title'),
      text: t('user.screens.practiceRequest.declined.text'),
    },
    expired: {
      title: t('user.screens.practiceRequest.expired.title'),
      text: t('user.screens.practiceRequest.expired.text'),
    },
    cancelled: {
      title: t('user.screens.practiceRequest.cancelled.title'),
      text: t('user.screens.practiceRequest.cancelled.text'),
    },
  }[ending.reason]
  return {
    title: words.title,
    description: ending.refunded
      ? `${words.text} ${t('user.screens.practiceRequest.refunded')}`
      : words.text,
  }
})

// -- Status row (ported from BookingDetailView; driven by myAnyBooking) --
// NB: confirmed -> the booked label
// (i18n:user.screens.practiceDetail.state.booked) ONLY on this screen (the
// status row replaces the former disabled button). The global confirmed
// label (My bookings and the other screens) lives in its own places and is
// not touched.
const STATUS_LABEL: Record<BookingStatus, string> = {
  pending: t('user.screens.practiceDetail.state.pending'),
  confirmed: t('user.screens.practiceDetail.state.booked'),
  attended: t('user.screens.practiceDetail.state.completed'),
  // B30 (PROMPT №746, owner wording): was the old no-show label, inconsistent
  // with MyBookingsView's did-not-take-place label for the same status --
  // now identical to it there too.
  no_show: t('user.screens.practiceDetail.state.noShow'),
  cancelled: t('user.screens.practiceDetail.state.cancelled'),
}

const STATUS_VARIANT: Record<BookingStatus, 'success' | 'warning' | 'error' | 'info'> = {
  pending: 'warning',
  confirmed: 'success',
  attended: 'success',
  no_show: 'error',
  cancelled: 'error',
}

/**
 * The status the row shows (FE-332, DSGN-44): once the practice is over, a
 * booking not marked as a miss reads completed, as in My bookings. The backend
 * keeps it CONFIRMED until the attendance report ripens or the deadline
 * fallback fires (bookings/service.py), so it must not stay "booked" (AT-2).
 * no_show and cancelled keep their own words.
 */
const shownStatus = computed((): BookingStatus | null => {
  const b = myAnyBooking.value
  if (!b) return null
  const open = b.status === 'confirmed' || b.status === 'pending'
  return open && hasEnded(b, now.value) ? 'attended' : b.status
})

const statusLabel = computed(() => (shownStatus.value ? STATUS_LABEL[shownStatus.value] : ''))
const statusVariant = computed(() =>
  shownStatus.value ? STATUS_VARIANT[shownStatus.value] : 'info',
)
const STATUS_ICON: Record<BookingStatus, Component | null> = {
  confirmed: IconCheck,
  attended: IconCheck,
  cancelled: IconClose,
  no_show: IconClose,
  pending: null,
}
const statusIcon = computed(() => (shownStatus.value ? STATUS_ICON[shownStatus.value] : null))

// -- The way into the call (FE-413) --

/** The booking it is offered for: confirmed, its session not over -- the
 *  dashboard's own candidate rule (utils/nearestBookings). */
const entryBooking = computed((): BookingWithPracticeResponse | null => {
  const mine = bookings.value.filter((b) => b.practice_id === practice.value?.id)
  return selectActionableBookings(mine, now.value)[0] ?? null
})

const entryState = computed(() =>
  entryBooking.value ? bookingEntryState(entryBooking.value) : null,
)

/** The call runs inside VELO: the live screen asks the server for the entry. */
function onEnter(b: BookingWithPracticeResponse): void {
  void router.push({ name: 'practice-live', params: { practiceId: b.practice_id } })
}

/**
 * True when now is in the check-in window and booking is confirmed.
 */
const inCheckinWindow = computed((): boolean => {
  if (!practice.value || !myBooking.value) return false
  if (myBooking.value.status !== 'confirmed') return false
  // One check-in per booking: once done, drop back to the t('user.screens.practiceDetail.state.booked') state.
  if (myBooking.value.has_checkin) return false
  const scheduledMs = new Date(practice.value.scheduled_at).getTime()
  return isInCheckinWindow(scheduledMs, now.value)
})

/** The booking has its check-in and the practice has not started (FE-546). */
const checkinSent = computed((): boolean => {
  const b = myAnyBooking.value
  return !!b && b.status === 'confirmed' && b.has_checkin && !practiceStarted.value
})

/**
 * True when now is in the feedback window and booking is attended.
 */
const inFeedbackWindow = computed((): boolean => {
  if (!practice.value || !myBooking.value) return false
  if (myBooking.value.status !== 'attended') return false
  // One feedback per booking: once left, drop back to the t('user.screens.practiceDetail.state.booked') state.
  if (myBooking.value.has_feedback) return false
  const scheduledMs = new Date(practice.value.scheduled_at).getTime()
  return isInFeedbackWindow(scheduledMs, practice.value.duration_minutes, now.value)
})

/**
 * BE-108: `a no_show booking without a reflection -> the share-mood CTA`
 * (i18n:user.screens.practiceDetail.shareMood).
 * Reads `myAnyBooking`, not `myBooking`: the latter is the first booking of
 * this practice in list order and can be a cancelled earlier one, while
 * `myAnyBooking` falls back to the latest -- the no_show, since a practice
 * that has started can no longer be booked. The flag is the server's.
 */
const canReflect = computed((): boolean => {
  const b = myAnyBooking.value
  return !!b && b.status === 'no_show' && !b.has_reflection
})

// =========================================================================
// REC-1 (PROMPT №620): watch-recording
// =========================================================================

// Mirrors the backend's RECORDING_ELIGIBLE_BOOKING_STATUSES
// (bookings/service.py) -- entitlement is the BOOKING, never attendance, so
// no_show gets the same access as attended. Deliberately NOT the same set
// as _ACTIVE_BOOKING_STATUSES above (that one excludes no_show/attended-
// after-window for OTHER reasons -- see its own comment).
const _RECORDING_ELIGIBLE_STATUSES = ['confirmed', 'attended', 'no_show'] as const

// null = nothing to show (not fetched yet, not eligible, or the API said
// unavailable/error -- PROMPT №620 owner ruling: error renders exactly like
// unavailable, no button either way, since a button that fails on click is
// worse than an absent one and the state is transient).
const recordingUrl = ref<string | null>(null)

// Bumps on every refreshRecording() call; a superseded answer is dropped.
let recordingEpoch = 0

/** Fetch the recording link once per (booking, "has it ended") change --
 * NOT a poll, NOT a retry loop. hasEnded() only gates WHETHER to call: a
 * premature call is free (the backend just 404s and nothing renders), so
 * this never needs a second, correctness-grade notion of "ended" -- that
 * job stays entirely with the backend's Practice.status == COMPLETED gate
 * (owner ruling, PROMPT №620, retracting half of the №619 clock-vs-worker
 * flag: the other half -- never re-derive "ended" for a correctness
 * decision -- still holds, and this design honours it by never trying). */
async function refreshRecording(): Promise<void> {
  // Every call (including one that bails out below) supersedes the previous
  // one: a slow answer for an OLD booking must not surface its link.
  const epoch = ++recordingEpoch
  recordingUrl.value = null
  const b = myAnyBooking.value
  if (!b) return
  if (!(_RECORDING_ELIGIBLE_STATUSES as readonly string[]).includes(b.status)) return
  if (!hasEnded(b, now.value)) return
  try {
    const res = await getBookingRecording(b.id)
    if (epoch !== recordingEpoch) return
    // B27 (PROMPT №724): the generated type has url as optional
    // (string | null | undefined), the old hand-typed one required it
    // (string | null) -- ?? null keeps recordingUrl's own ref<string | null>
    // contract exactly as it was; the backend never actually omits `url` on
    // an 'available' response, this only guards the wider generated type.
    recordingUrl.value = res.status === 'available' ? (res.url ?? null) : null
  } catch {
    // Network/auth/unexpected failure -- same rendering as 'error' above:
    // no button. Never a toast; this is a silent "don't show", not a
    // user-facing action that failed.
    if (epoch === recordingEpoch) recordingUrl.value = null
  }
}

// immediate: true matters beyond mount-time convenience -- it also covers
// the case where the bookings list already held this booking BEFORE this
// component was created (e.g. arriving from a list that fetched it first).
// Without it, the watch would never see a CHANGE to diff against and would
// never fire at all for an already-cached booking.
watch(
  myAnyBooking,
  () => {
    void refreshRecording()
  },
  { immediate: true },
)

function onWatchRecording(): void {
  if (!recordingUrl.value) return
  platform.openLink(recordingUrl.value)
}

// =========================================================================
// Formatted fields
// =========================================================================

// F5: render the date in the viewer's own profile timezone (the profile decides).
const viewerTz = useViewerTimezone()

const formattedDate = computed(() => {
  if (!practice.value) return ''
  return formatDate(practice.value.scheduled_at, viewerTz.value)
})

const formattedDuration = computed(() => {
  if (!practice.value) return ''
  return formatDuration(practice.value.duration_minutes)
})

const formattedParticipants = computed(() => {
  if (!practice.value) return ''
  return formatParticipants(practice.value.current_participants, practice.value.max_participants)
})

const formattedPrice = computed(() => {
  if (!practice.value) return ''
  return formatMoney(practice.value.price_cents, practice.value.currency)
})

// -- The company's part in the price (FE-387) --
// Below everything it reads: its queries ask at once. The same request as
// PracticePackages' who-pays (one cache entry).
const { due: companyDue, quote: companyQuote } = useCompanyDue(
  () => practice.value,
  () => {
    const p = practice.value
    return (
      isOptionEnabled('payments') &&
      !!p &&
      !p.is_free &&
      p.price_cents > 0 &&
      (p.status === 'scheduled' || p.status === 'live') &&
      !booked.value &&
      !isMaster.value &&
      !onlooker.value &&
      !isPastBooking.value &&
      !practiceStarted.value
    )
  },
)

/** The server's figure, a zero written out: "0" is the point of the company's block. */
const dueAmount = computed(() => {
  const quote = companyQuote.value
  return quote ? formatMoney(quote.paid_cents, quote.currency, undefined, true) : ''
})

/** PM-22 p.2: payments are off and the practice is paid: a viewer who has
 *  no booking cannot book it and sees no price. A viewer who already booked
 *  (and paid) sees no change: `booked` keeps the view, check-in and cancel. */
const bookingClosedByPayments = computed(
  () => !isOptionEnabled('payments') && practice.value?.is_free === false && !booked.value,
)

/** Nothing but a full house keeps this viewer from booking it themselves: the
 *  book button, and the confirmation after a top-up (FE-561). */
const offersBooking = computed(
  () =>
    !booked.value &&
    !bookingClosedByPayments.value &&
    !isMaster.value &&
    !onlooker.value &&
    !isPastBooking.value &&
    !practiceStarted.value,
)

/** True while the actions below render a primary button: check-in, feedback, recording or book. */
const hasPrimaryAction = computed(() => {
  if (booked.value && (inCheckinWindow.value || inFeedbackWindow.value)) return true
  if (recordingUrl.value) return true
  if (requestStage.value) return ['loading', 'settling', 'available'].includes(requestStage.value)
  return !full.value && offersBooking.value
})

const full = computed(() => {
  if (!practice.value) return false
  return isFull(practice.value.current_participants, practice.value.max_participants)
})

const bookButtonText = computed(() => {
  if (full.value) return t('user.screens.practiceDetail.state.soldOut')
  if (companyDue.value === 'spent') return t('user.screens.companyDue.payCta')
  if (practice.value?.is_free || companyDue.value === 'covered') {
    return t('user.screens.practiceDetail.cta.bookFree')
  }
  return t('user.screens.practiceDetail.cta.book')
})

// =========================================================================
// Actions
// =========================================================================

const cancelling = ref(false)
/** FE-470: the cancel question is open. */
const confirmingCancel = ref(false)

/** The question's text: the refund rule when the booking may have been paid
 *  (i18n:user.screens.practiceDetail.cancelConfirm.messagePaid). Not by the
 *  `payments` option: a booking paid before the option went off stays paid.
 *  A booking a company paid (`company_school_id`) gets the neutral text. The
 *  deadline itself is not sent to the client, so the rule names no hours. */
const cancelConfirmMessage = computed(() =>
  practice.value?.is_free === false && !myBooking.value?.company_school_id
    ? t('user.screens.practiceDetail.cancelConfirm.messagePaid')
    : t('user.screens.practiceDetail.cancelConfirm.messageFree'),
)

/**
 * Booking is cancellable when status is confirmed or pending AND the practice
 * has not yet ended. attended/no_show/cancelled are not cancellable.
 *
 * G4: the backend keeps a booking `confirmed` until the practice is finalized
 * (now automatic — the lifecycle worker at scheduled_at + duration), so a
 * held-but-not-finalized practice would otherwise still
 * show the cancel-booking CTA (i18n:user.screens.practiceDetail.cancelBooking)
 * on an already-over practice. Gate additionally on
 * hasEnded (scheduled_at + duration ≤ now) using the reactive `now` (60s tick),
 * so the action hides live the moment the practice ends. FE-hide only — the
 * backend late-cancel/no-refund path stays sanctioned (operator).
 */
const canCancel = computed((): boolean => {
  if (!myBooking.value) return false
  const activeStatus =
    myBooking.value.status === 'confirmed' || myBooking.value.status === 'pending'
  return activeStatus && !hasEnded(myBooking.value, now.value)
})

function onBook(): void {
  showBookingPopup.value = true
}

function onBookingClose(): void {
  showBookingPopup.value = false
  toppedUpCents.value = null
}

function onPurchased(): void {
  onBookingClose()
  justPurchased.value = true
  const id = routeParam(route, 'id')
  // No fetchPractice here: BookingConfirmedView loads the practice itself,
  // and this detail view reloads via its own onMounted when the user returns
  // (routes are not kept alive). The bookings list is refetched by the
  // purchase itself (INVALIDATES.purchaseBooking), so the booked state is
  // correct on return.
  // Frame 5: go to the dedicated booking-confirmed screen.
  void router.push({ name: 'user-booking-confirmed', params: { practiceId: id } })
}

function onRequested(request: OneOnOneRequestResponse): void {
  onBookingClose()
  oneOnOne.sent(request)
}

/** The server refused the request as no longer possible: show what it says now. */
function onRequestStale(): void {
  void store.fetchPractice(routeParam(route, 'id'))
  void oneOnOne.retry()
}

/**
 * Handle the sold-out race (BookingPopup caught practice_full): raise the
 * fullscreen sold-out state (i18n:shared.soldOut.title) and refresh the
 * practice/bookings so the screen under the overlay already reflects the
 * fill state (the button becomes the sold-out label,
 * i18n:user.screens.practiceDetail.state.soldOut).
 */
function onSoldOut(): void {
  soldOut.value = true
  soldOutText.value = ''
  void store.fetchPractice(routeParam(route, 'id'))
  void myBookings.refetch()
}

/** The find-another-practice action (i18n:shared.soldOut.findOther) `->`
 *  the Calendar (the booking showcase). */
function onFindOther(): void {
  soldOut.value = false
  void router.push({ name: 'user-calendar' })
}

function onCheckin(): void {
  if (!practice.value) return
  void router.push({ name: 'user-checkin', params: { practiceId: practice.value.id } })
}

function onFeedback(): void {
  if (!practice.value) return
  void router.push({ name: 'user-feedback', params: { practiceId: practice.value.id } })
}

function onReflect(): void {
  if (!practice.value) return
  void router.push({ name: 'user-reflection', params: { practiceId: practice.value.id } })
}

// FE-157 4F: a Pinia Colada mutation -- it refreshes every screen that showed
// the booking (composables/queries/invalidation.ts), and resolves once the
// bookings list above holds the cancelled status.
const cancelBooking = useCancelBooking()

/** The red button only asks (FE-470): a stray tap must not cancel. */
function onCancelBooking(): void {
  confirmingCancel.value = true
}

async function onConfirmCancel(): Promise<void> {
  if (cancelling.value) return
  // The booking left or stopped being cancellable while the question was
  // open (a background refetch): close the question, send nothing.
  if (!myBooking.value || !canCancel.value) {
    confirmingCancel.value = false
    return
  }
  cancelling.value = true
  try {
    await cancelBooking.mutateAsync({
      bookingId: myBooking.value.id,
      practiceId: myBooking.value.practice_id,
    })
  } catch (e) {
    // The mutation rejects with the API error; the text is made here, where
    // it is shown.
    toast.error(extractApiError(e, t('storeErrors.bookings.cancel')))
    return
  } finally {
    cancelling.value = false
    confirmingCancel.value = false
  }
  toast.success(t('user.screens.practiceDetail.cancelledToast'))
  justPurchased.value = false
}

// =========================================================================
// FE-561: back from a top-up made for this session
// =========================================================================

/** The credited top-up that waits for the screen to know where the booking stands. */
const creditedTopup = ref<BookingTopup | null>(null)

/** Whether a booking (or a request) can still be made: the CTA's own rules. */
const canStillBook = computed((): boolean => {
  if (oneOnOne.role.value === 'holder') return requestStage.value === 'available'
  const status = practice.value?.status
  return (status === 'scheduled' || status === 'live') && offersBooking.value
})

/** A request already with the master (sent from another device, say): the money
 *  is held for it, and the screen says so itself. */
const requestSent = computed((): boolean => {
  const stage = requestStage.value
  return stage !== null && stage !== 'available' && stage !== 'over'
})

/** Open the confirmation of the booking, or say why there is none to open. */
function finishTopup(topup: BookingTopup): void {
  creditedTopup.value = null
  clearBookingTopup(authStore.user?.id)
  // The screen is the booked session, or the sent request, already.
  if (booked.value || requestSent.value) return
  if (full.value) {
    soldOutText.value = t('user.screens.topup.booking.kept')
    soldOut.value = true
  } else if (canStillBook.value) {
    toppedUpCents.value = topup.amountCents
    showBookingPopup.value = true
  } else {
    toast.info(t('user.screens.topup.booking.closed'))
  }
}

watch(
  () => {
    const topup = creditedTopup.value
    if (!topup || topup.practiceId !== optionalRouteParam(route, 'id')) return null
    // Gone or closed to this viewer: there is no card to wait for, and that
    // is the answer.
    if (store.selectedGone) return topup
    // A one-on-one session first learns whether a request is open already; a
    // failed read of it decides nothing.
    const ready =
      practice.value?.id === topup.practiceId &&
      requestStage.value !== 'loading' &&
      requestStage.value !== 'failed'
    return ready ? topup : null
  },
  (topup) => {
    if (topup) finishTopup(topup)
  },
)

// =========================================================================
// Lifecycle
// =========================================================================

onMounted(() => {
  const id = routeParam(route, 'id')
  const opened = store.openPractice(id)
  const topup = readBookingTopup(authStore.user?.id)
  if (topup?.credited && topup.waitlistId === null) {
    // After the fresh read: a cached card may not know the session has filled.
    void opened.then(() => {
      creditedTopup.value = topup
    })
  }
  // B30: always refetch on open, not only when stale -- the list may already
  // be cached from a screen visited earlier in the session, taken BEFORE the
  // attendance verdict, and the status row would keep reading completed
  // (shownStatus above) for a booking now marked as a miss. The refetch keeps
  // the status row / the way into the call on screen. A request already running (the first
  // load) is that refetch.
  if (!myBookings.fetching.value) void myBookings.refetch()
})

// FE-472: the booking the server says exists may be older than the loaded pages.
// Below the hook above on purpose: the search joins that hook's refetch.
const bookingSearch = useBookingSearch(myBookings, () =>
  practice.value?.is_booked ? practice.value.id : null,
)

// F-01: Vue Router may reuse this component instance when navigating between
// practices (e.g. from search results). onMounted won't fire again, so watch
// the route param and re-fetch when it changes.
watch(
  () => optionalRouteParam(route, 'id'),
  (newId, oldId) => {
    if (newId && newId !== oldId) {
      store.clearSelected()
      void store.openPractice(newId)
      justPurchased.value = false
      // REC-1: drop the previous practice's recording link immediately --
      // myAnyBooking's watch will refetch for the new one, but that resolves
      // async and this component instance is reused (not remounted).
      recordingUrl.value = null
    }
  },
)

function goBack(): void {
  backOrHome(router, 'user-dashboard')
}
</script>

<style scoped>
.detail__loader {
  display: flex;
  flex-direction: column;
}

/* Outer container: a plain block — the whole screen scrolls in MobileLayout's
 * single __main scroll. No nested scroll / no pinned footer (operator fix:
 * scroll on the block, not a page-level one). Hero + body + actions flow
 * top-to-bottom. */
.detail {
  display: flex;
  flex-direction: column;
}

/* ===== Hero (shared PracticeHeroCard wrapper) =====
 * The horizontal screen padding comes from MobileLayout
 * (--velo-screen-padding=33); only the vertical top margin is set here, so
 * there is no double spacing. */
.detail__hero {
  margin-top: var(--space-4);
}

/* ===== Body =====
 * Same here — the horizontal padding comes from MobileLayout, only the
 * vertical one is local. */
.detail__body {
  padding: var(--space-4) 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

/* Difficulty indicator (Calendar iteration) */
/* Accordion text body */
.detail__accordion-text {
  font-family: var(--font-body);
  font-size: var(--velo-fs-16);
  color: var(--velo-text-secondary);
  line-height: 1.6;
}

/* Override VAccordion: white card style matching design */
:deep(.v-accordion) {
  background: var(--velo-bg-card-solid);
  border-radius: var(--radius-md);
  border-bottom: none;
  overflow: hidden;
}

:deep(.v-accordion__header) {
  padding: var(--space-3) var(--space-4);
  font-family: var(--font-body);
  font-size: var(--velo-fs-18);
  font-weight: 400;
  color: var(--velo-text-primary);
}

:deep(.v-accordion__body) {
  padding: 0 var(--space-4) var(--space-3);
}

:deep(.v-accordion__arrow) {
  font-size: var(--velo-fs-20);
  color: var(--velo-text-primary);
}

/* ===== Section (master) ===== */
/* ===== Status row (Batch 6: ported from BookingDetailView) ===== */
.detail__status-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  /* Match the accordion cards' padding for one cohesive card language. */
  padding: var(--space-3) var(--space-4);
}

.detail__status-label {
  font-family: var(--font-body);
  font-size: var(--velo-fs-18);
  color: var(--velo-text-primary);
}

/* A section = a label (the master label,
 * i18n:user.screens.practiceDetail.fields.master) above the card.
 * Divider lines are gone — foreign to the white design system; one card
 * language + the gap from __body
 * (operator: tidy it up through the design system, 2026-06-04). */
.detail__section {
  display: flex;
  flex-direction: column;
}

/* The two ways on from a closed practice, one under the other. */
.detail__closed-actions {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.detail__write {
  margin-top: var(--space-3);
}

.detail__section-title {
  font-family: var(--font-body);
  font-size: var(--velo-fs-14);
  font-weight: 400;
  color: var(--velo-text-on-bg-secondary);
  letter-spacing: var(--velo-card-letter-spacing-meta);
  margin-bottom: var(--space-2);
}

/* ===== Contraindications banner (shared Banner) =====
 * All the styling lives in Banner.vue (variant="warning"); only the
 * surrounding spacing is set here. */
.detail__contraindications {
  margin-top: var(--space-2);
}

/* ===== Footer =====
 * Figma booked-practice.svg: the buttons sit directly on the screen's
 * mandala background, no glass plate. background/backdrop-filter/border-top
 * removed. */
.detail__actions {
  padding: var(--space-4) 0 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.detail__booking-closed {
  margin: 0;
  text-align: center;
  color: var(--velo-text-secondary, inherit);
}

.detail__price-row {
  /* F-5.4 sync: in Figma practice-booked.svg the price-row is a white card
   * 336×48, rx=15 (the same style as the accordion and the status row), not
   * a bare flex-row. */
  padding: var(--space-3) var(--space-4);
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.detail__price-label {
  font-family: var(--font-body);
  font-size: var(--velo-fs-16);
  color: var(--velo-text-secondary);
}

.detail__price-value {
  font-family: var(--font-body);
  font-size: var(--velo-fs-20);
  color: var(--velo-text-primary);
}

.detail__due {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-1);
  padding: var(--space-3) var(--space-4);
  font-family: var(--font-body);
  color: var(--velo-text-primary);
}

.detail__due-label,
.detail__due-note {
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
}

.detail__due-value {
  font-size: var(--velo-fs-20);
}

.detail__due-title {
  font-size: var(--velo-fs-16);
}

.detail__price-value--free {
  color: var(--velo-success-text);
}

/* ===== The notes on the call (FE-413) =====
 * The states under the button, as on the dashboard card. */
.detail__entry-note {
  align-self: center;
  /* The long text wraps on a narrow screen (the kit's VBadge is nowrap). */
  max-width: 100%;
  white-space: normal;
  text-align: center;
}

.detail__online-unavailable {
  margin: 0;
  text-align: center;
  font-family: var(--font-body);
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
}

/* ===== Recording caption (REC-1) =====
 * Secondary text, existing tokens only, no new variant minted. Centered under
 * the full-width button it follows. */
.detail__recording-caption {
  font-family: var(--font-body);
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
  line-height: 1.5;
  text-align: center;
  margin: 0;
}
</style>
