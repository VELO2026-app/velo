<!--
  VELO Frontend -- MasterPracticeDetailView (Phase-3 Master DS)

  Master's practice detail at /master/practices/:id/detail (masterStatusGuard;
  rendered inside MasterShell, no tab bar). Reached by tapping a practice card in
  MasterPracticesView (both tabs). R1=A: ONE route, status-branched.

    - PAST branch (completed / cancelled): read-only review — hero + attendance
      stats + participant reviews + Check-ins / Attendance CTAs
      (i18n:masterScreens.masterPracticeDetail.sections.attendance).
    - UPCOMING branch (draft / scheduled / live) = WI-B hub: PracticeHeroCard +
      «Zoom» (FE-413) + enrolled/capacity stat cards
      (i18n:masterScreens.masterPracticeDetail.stats.enrolled /
      .stats.capacity; the price card was removed, operator 2026-06-18) +
      the booked roster (i18n:masterScreens.masterPracticeDetail.bookedCount,
      read-only rows; under a name the address and the client's request, FE-483) + description/contraindications accordions + Check-ins,
      with a "…" menu (edit i18n:ui.edit / cancel|delete). Replaces the former redirect
      to the edit screen. EditPracticeView is untouched (reached via "…" → edit).
      NB: there is deliberately NO start-practice button. Going live is
      AUTOMATIC (backend lifecycle worker flips scheduled -> live at scheduled_at,
      and -> completed at scheduled_at + duration). PATCH status='live' is rejected
      by the backend (422), so never wire such a button here. «Zoom» is not
      one: it is the dashboard card's entry (useMasterZoomEntry) -- it opens the
      live screen and touches no status. Shown on the master's own scheduled or
      live practice until it ends.

  Decisions (operator, WI-B, all G=A):
    FORK1 — REMOVED (PROMPT post-№280): the per-participant cancel-booking X was a
            stub (no master-removes-participant endpoint — cancelBooking is self-only)
            so the operator asked to drop it entirely until the backend exists. The
            roster rows are now read-only. Re-add the X when the remove-participant
            endpoint ships (E11, master-ds-zod-roadmap). FORK2 — the recurrence-days
            hero line is HIDDEN (no recurrence model). FORK3 — NO publish CTA
            (i18n:masterScreens.editPractice.actions.publish) on the hub
            (draft→scheduled stays in EditPracticeView). FORK4 — the hub hero
            reuses the shared PracticeHeroCard.

  Data reality:
    REAL: header (getPractice) · enrolled/capacity stats + roster (getAttendance) ·
          cancel (cancelPractice) · delete draft (deletePractice). PAST rating
          badges + stats as before (getAttendance + anonymous insights).
          Status transitions scheduled -> live -> completed are NOT driven from
          here -- the backend lifecycle worker does them by the clock, so the PAST
          branch starts rendering on its own once the practice's duration elapses.
    STUB → Zod: remove-one-participant (no endpoint) → the X was REMOVED (not faked).
-->

<template>
  <div class="practice-detail">
    <VHeader
      :title="headerTitle"
      :wrap-title="web"
      show-back
      @back="backOrHome(router, 'master-dashboard')"
    >
      <!-- The workplace draws the edit and cancel actions as buttons (MasterWebPracticeDetail). -->
      <template v-if="isUpcoming && !web" #action>
        <VMenu :aria-label="t('masterScreens.masterPracticeDetail.menuAria')">
          <template #default="{ close }">
            <!-- Pencil → edit, trash → delete/cancel (Q1=A,
                 openDestructive is contextual: a draft deletes, a scheduled
                 practice cancels, both with confirmation). -->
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
            <VMenuItem
              :icon="IconTrash"
              danger
              :ariaLabel="destructiveLabel"
              @click="
                () => {
                  openDestructive()
                  close()
                }
              "
            />
          </template>
        </VMenu>
      </template>
    </VHeader>

    <!-- Loading -->
    <div v-if="loading" class="practice-detail__loader">
      <VLoader size="lg" />
    </div>

    <!-- Error -->
    <div v-else-if="error" class="practice-detail__content">
      <VEmptyState icon="warning" :title="t('practice.loadFailed')" :description="error">
        <VButton size="sm" variant="outline" @click="load">{{ t('common.retry') }}</VButton>
      </VEmptyState>
    </div>

    <template v-else-if="practice">
      <!-- ===================== THE COMPUTER WORKPLACE (FE-433) =====================
           The practice as the console writes one: the state and the actions, the figures, a table
           of the participants (and the reviews of a finished practice), the practice's own data
           on the right. Loaded on demand: a phone never fetches it. This view keeps the data,
           the requests and the navigation and hands them down. -->
      <MasterWebPracticeDetail
        v-if="web"
        :practice="practice"
        :is-past="isPast"
        :attendance="attendance"
        :attendance-failed="attendanceError"
        :when-label="whenLabel"
        :duration-label="durationLabel"
        :direction-name="directionName"
        :difficulty-label="difficultyLabel"
        :recurrence-label="recurrenceLabel"
        :rating-pcts="ratingPcts"
        :reviews="webReviews"
        :zoom="webZoom"
        :public-link="publicLink"
        :addressee-label="addresseeLabel"
        :copying="copyingShared"
        :destructive-label="destructiveLabel"
        @zoom="onWebZoom"
        @retry-zoom="onWebRetryZoom"
        @move-to-zoom="move.ask(practice.id, 'choice')"
        @edit="goEdit"
        @destructive="openDestructive"
        @check-ins="goCheckins"
        @attendance="goRoster"
        @retry-attendance="loadAttendance"
        @retry-reviews="loadReviews"
        @expand-reviews="expandReviews"
        @more-reviews="loadMoreReviews"
        @copy-link="onCopySharedLink"
      >
        <template v-if="isUpcoming && isPersonal" #personal>
          <PersonalLinkPanel
            :practice="practice"
            :attendance="attendance"
            @changed="onPersonalChanged"
          />
        </template>
      </MasterWebPracticeDetail>

      <!-- ===================== UPCOMING hub (WI-B) ===================== -->
      <div v-else-if="isUpcoming" class="practice-detail__content">
        <!-- FE-24 (GT P5): the school audience stopped matching this master
             (they left or were removed from the practice's school, the school
             froze, or schools are switched off). Nobody but the master and the
             already-booked can see the practice; existing bookings stay valid.
             The school's name still arrives filled -- on purpose, so the master
             knows WHAT went dark. BE-74: the banner offers no action. A flagged
             practice always belongs to a school (the flag is set only for
             'schools', and the CHECK forbids that audience without a
             school), and a school practice's audience and school are read-only
             on the edit screen -- so there is nothing there to change. -->
        <div v-if="practice.audience_unavailable" class="pd-audience-warn">
          <span class="pd-audience-warn__text">
            {{ t('masterScreens.masterPracticeDetail.audienceUnavailable') }}
          </span>
        </div>

        <!-- Hero (shared PracticeHeroCard — FORK4). Recurrence-days line is
             intentionally NOT shown (FORK2: no recurrence model). -->
        <PracticeHeroCard
          :title="practice.title"
          :date="whenLabel"
          :duration="durationLabel"
          :recurrence="recurrenceLabel"
          :direction="practice.direction"
          :difficulty-dots="difficultyDots"
          :difficulty-label="difficultyLabel"
        >
          <!-- FE-478: who a personal practice is for. -->
          <template v-if="personalLine" #extra>
            <p class="pd-personal" data-testid="practice-addressee">{{ personalLine }}</p>
          </template>
        </PracticeHeroCard>

        <!-- FE-445: the one-time link and the request by it. Right under the hero: a
             notification about a request opens this screen for these buttons. -->
        <PersonalLinkPanel
          v-if="isPersonal"
          :practice="practice"
          :attendance="attendance"
          @changed="onPersonalChanged"
        />

        <!-- FE-413: «Zoom» as on the dashboard card, with the same states: a
             meeting still being created disables it, a failed one turns it
             into the retry (i18n:common.retry). Right under the hero: the
             roster and the open accordions below run long. -->
        <div v-if="zoomPractice && zoomEnabled" class="pd-zoom">
          <template v-if="zoomStateFor(zoomPractice) === 'failed'">
            <VButton
              variant="primary"
              size="lg"
              block
              :loading="retryingId === zoomPractice.id"
              :disabled="retryingId === zoomPractice.id"
              @click="onRetryZoom(zoomPractice)"
            >
              {{ t('common.retry') }}
            </VButton>
            <VBadge variant="error" class="pd-zoom__note">
              {{ t('masterScreens.masterDashboard.zoomCreateFailed') }}
            </VBadge>
          </template>
          <VButton
            v-else
            variant="secondary"
            size="lg"
            block
            :disabled="zoomStateFor(zoomPractice) !== 'ready'"
            @click="onZoom(zoomPractice)"
          >
            {{ zoomLabelFor(zoomPractice) }}
          </VButton>
          <template v-if="offersMove(zoomPractice)">
            <VBadge variant="warning" class="pd-zoom__note">
              {{ t('user.screens.meetCall.end.unavailable.title') }}
            </VBadge>
            <VButton
              variant="secondary"
              size="lg"
              block
              @click="move.ask(zoomPractice.id, 'choice')"
            >
              {{ t('user.screens.meetCall.move.action') }}
            </VButton>
          </template>
        </div>

        <!-- T-35: THE link for this practice -- ours, not Zoom's. It used to
             copy the raw shared Zoom URL (zoom_shared_join_url), which is
             precisely what put a guest link into channels where booked
             students also sit: they clicked it, joined unmatchable, and were
             recorded NO_SHOW. No raw Zoom URL leaves the API any more, so
             that mistake is not available to make.
             Shown WITHOUT waiting for a meeting to exist, unlike the old
             block: this link resolves at CLICK time, so it is already valid
             for a practice whose Zoom meeting is still being created -- and
             it keeps working after a reschedule, because it names the
             practice, never the meeting. -->
        <div v-if="publicLink" class="pd-shared-link">
          <span class="pd-shared-link__label">{{ practiceLinkHint(practice) }}</span>
          <VButton size="sm" variant="outline" :loading="copyingShared" @click="onCopySharedLink">
            {{ t('masterScreens.masterPracticeDetail.copy') }}
          </VButton>
        </div>

        <!-- Enrolled / capacity stat cards (i18n:masterScreens.masterPracticeDetail.stats.enrolled /
             .stats.capacity; the price card was removed — operator 2026-06-18) -->
        <div class="practice-detail__stats">
          <VStatCard
            :value="enrolledStat"
            :label="t('masterScreens.masterPracticeDetail.stats.enrolled')"
          />
          <VStatCard
            :value="capacityStat"
            :label="t('masterScreens.masterPracticeDetail.stats.capacity')"
          />
        </div>

        <!-- Attendance has its own failure state: the screen stays up, the
             stat cards keep their dash placeholders and offer a retry. -->
        <VEmptyState
          v-if="attendanceError"
          icon="warning"
          :title="t('masterScreens.masterPracticeDetail.attendanceLoadFailed')"
        >
          <template #action>
            <VButton size="sm" variant="outline" @click="loadAttendance">{{
              t('common.retry')
            }}</VButton>
          </template>
        </VEmptyState>

        <!-- Booked roster (i18n:masterScreens.masterPracticeDetail.bookedCount;
             first 5 + expander — operator 2026-06-18) -->
        <section v-if="rosterItems.length > 0" class="practice-detail__section">
          <h2 class="velo-section-title">
            {{ t('masterScreens.masterPracticeDetail.bookedCount') }}
          </h2>
          <div v-for="item in visibleRoster" :key="item.booking_id" class="pd-prow">
            <span class="pd-prow__ava">
              <img
                v-if="item.user_avatar_url && !brokenAvatars.has(item.booking_id)"
                :src="item.user_avatar_url"
                alt=""
                class="pd-prow__ava-img"
                loading="lazy"
                decoding="async"
                @error="brokenAvatars.add(item.booking_id)"
              />
              <template v-else>{{ initials(item) }}</template>
            </span>
            <div class="pd-prow__who">
              <span class="pd-prow__name">{{ displayName(item) }}</span>
              <ClientEmail :email="item.email" />
              <ClientRequest :request="item.request" class="pd-prow__request" />
            </div>
          </div>
          <VShowMore
            v-if="!rosterExpanded && hiddenRosterCount > 0"
            plus
            :label="t('masterScreens.masterPracticeDetail.moreParticipants', hiddenRosterCount)"
            @click="rosterExpanded = true"
          />
        </section>

        <!-- Description / contraindications / what to bring — separate cards
             (i18n:masterScreens.masterPracticeDetail.sections.description /
             .contraindications / .whatToBring; bold headers, big chevron —
             PROMPT №158). -->
        <section
          v-if="practice.description || practice.contraindications || practice.what_to_prepare"
          class="practice-detail__section"
        >
          <div v-if="practice.description" class="pd-acc" :class="{ 'pd-acc--open': descOpen }">
            <button class="pd-acc__hd" :aria-expanded="descOpen" @click="descOpen = !descOpen">
              <span class="pd-acc__title">{{
                t('masterScreens.masterPracticeDetail.sections.description')
              }}</span>
              <svg
                class="pd-acc__chev"
                viewBox="0 0 24 24"
                width="22"
                height="22"
                aria-hidden="true"
              >
                <path d="M6 9l6 6 6-6" />
              </svg>
            </button>
            <div v-if="descOpen" class="pd-acc__body">{{ practice.description }}</div>
          </div>

          <div
            v-if="practice.contraindications"
            class="pd-acc"
            :class="{ 'pd-acc--open': contraOpen }"
          >
            <button
              class="pd-acc__hd"
              :aria-expanded="contraOpen"
              @click="contraOpen = !contraOpen"
            >
              <span class="pd-acc__title">{{
                t('masterScreens.masterPracticeDetail.sections.contraindications')
              }}</span>
              <svg
                class="pd-acc__chev"
                viewBox="0 0 24 24"
                width="22"
                height="22"
                aria-hidden="true"
              >
                <path d="M6 9l6 6 6-6" />
              </svg>
            </button>
            <div v-if="contraOpen" class="pd-acc__body">{{ practice.contraindications }}</div>
          </div>

          <div v-if="practice.what_to_prepare" class="pd-acc" :class="{ 'pd-acc--open': prepOpen }">
            <button class="pd-acc__hd" :aria-expanded="prepOpen" @click="prepOpen = !prepOpen">
              <span class="pd-acc__title">{{
                t('masterScreens.masterPracticeDetail.sections.whatToBring')
              }}</span>
              <svg
                class="pd-acc__chev"
                viewBox="0 0 24 24"
                width="22"
                height="22"
                aria-hidden="true"
              >
                <path d="M6 9l6 6 6-6" />
              </svg>
            </button>
            <div v-if="prepOpen" class="pd-acc__body">{{ practice.what_to_prepare }}</div>
          </div>
        </section>

        <!-- Bottom buttons removed (operator 2026-06-18): going live is
             automatic by schedule (Zod), check-in lives on the dashboard
             within 24h of the start. Entering the meeting is «Zoom» under the
             hero. -->
      </div>

      <!-- ===================== PAST detail (read-only) ===================== -->
      <div v-else class="practice-detail__content practice-detail__content--past">
        <!-- Hero (shared PracticeHeroCard; titleSize base canon, icon-46;
             rating-distribution badges via the additive #extra slot) -->
        <PracticeHeroCard
          :title="practice.title"
          title-size="base"
          :date="whenLabel"
          :duration="durationLabel"
          :direction="practice.direction"
        >
          <template v-if="personalLine || ratingPcts" #extra>
            <div class="pd-hero-extra">
              <p v-if="personalLine" class="pd-personal" data-testid="practice-addressee">
                {{ personalLine }}
              </p>
              <VRatingBadges v-if="ratingPcts" size="lg" :pcts="ratingPcts" />
            </div>
          </template>
        </PracticeHeroCard>

        <!-- Stats -->
        <div class="practice-detail__stats">
          <VStatCard
            :value="attendedValue"
            :label="t('masterScreens.masterPracticeDetail.rosterStats.attended')"
            value-tone="teal"
          />
          <VStatCard
            :value="noShowValue"
            :label="t('masterScreens.masterPracticeDetail.rosterStats.noShow')"
            value-tone="rose"
          />
        </div>

        <!-- Attendance has its own failure state: the screen stays up, the
             stat cards keep their dash placeholders and offer a retry. -->
        <VEmptyState
          v-if="attendanceError"
          icon="warning"
          :title="t('masterScreens.masterPracticeDetail.attendanceLoadFailed')"
        >
          <template #action>
            <VButton size="sm" variant="outline" @click="loadAttendance">{{
              t('common.retry')
            }}</VButton>
          </template>
        </VEmptyState>

        <!-- Participant reviews (i18n:masterScreens.masterPracticeDetail.sections.reviews;
             E1 named reviews — getPracticeReviews) -->
        <section class="practice-detail__section">
          <h2 class="velo-section-title">
            {{ t('masterScreens.masterPracticeDetail.sections.reviews') }}
          </h2>
          <div v-if="reviewsLoading && reviews.length === 0" class="practice-detail__rloader">
            <VLoader />
          </div>
          <template v-else-if="reviews.length > 0">
            <div v-for="(r, i) in visibleReviews" :key="i" class="practice-detail__review">
              <div class="practice-detail__review-top">
                <span class="practice-detail__review-ic">
                  <component :is="MOOD_SCALE_ICON[r.rating]" :size="28" />
                </span>
                <span class="practice-detail__review-name">{{ r.reviewer_name }}</span>
              </div>
              <div v-if="r.comment" class="practice-detail__review-quote">«{{ r.comment }}»</div>
            </div>
            <!-- First 10 + the show-more expander
                 (i18n:masterScreens.masterPracticeDetail.common.showMoreLower,
                 operator PROMPT №160). -->
            <VShowMore
              v-if="!reviewsExpanded && hiddenReviewsCount > 0"
              :label="t('masterScreens.masterPracticeDetail.common.showMoreLower')"
              @click="expandReviews"
            />
            <div v-else-if="reviewsExpanded && hasMoreReviews" class="practice-detail__more">
              <VButton variant="ghost" @click="loadMoreReviews">{{ t('common.showMore') }}</VButton>
            </div>
          </template>
          <!-- A failed read is not "no reviews yet" (FE-242). -->
          <VEmptyState v-else-if="reviewsFailed" icon="warning" :title="t('common.loadError')">
            <VButton size="sm" variant="outline" @click="loadReviews">{{
              t('common.retry')
            }}</VButton>
          </VEmptyState>
          <VEmptyState
            v-else
            variant="note"
            :title="t('masterScreens.masterPracticeDetail.noReviewsYet')"
          />
        </section>

        <!-- CTAs -->
        <div class="practice-detail__actions">
          <VButton variant="primary" block @click="goCheckins">Check-ins</VButton>
          <VButton variant="outline" block @click="goRoster">{{
            t('masterScreens.masterPracticeDetail.sections.attendance')
          }}</VButton>
        </div>
      </div>
    </template>

    <!-- Cancel the whole practice (scheduled/live) — reuses CancelPracticeDialog. -->
    <CancelPracticeDialog
      :open="showCancel"
      :practice="practice"
      :loading="cancelling"
      :late="lateCancel"
      @confirm="doCancel"
      @cancel="showCancel = false"
    />

    <MoveToZoomDialog :move="move" />

    <!-- Delete a draft practice. -->
    <VConfirmDialog
      :open="showDelete"
      :message="t('masterScreens.masterPracticeDetail.draft.deleteConfirm')"
      :confirm-label="t('ui.delete')"
      :loading="deleting"
      @confirm="doDelete"
      @cancel="showDelete = false"
    />
  </div>
</template>

<script setup lang="ts">
import { backOrHome } from '@/router/backOrHome'
import { t } from '@/locales'
import { ref, computed, defineAsyncComponent, onMounted } from 'vue'
import { useNow } from '@/composables/useNow'
import { useRoute, useRouter } from 'vue-router'
import { routeParam } from '@/router/routeParam'
import { usePracticeInsights } from '@/composables/queries/diary'
import { cachedMyPractice, myPracticesChanged } from '@/composables/queries/master'
import { useQueryCache } from '@pinia/colada'
import {
  getPractice,
  getAttendance,
  deletePractice,
  cancelPractice,
  getPracticeReviews,
} from '@/api/practices'
import { extractApiError } from '@/composables/useApiError'
import {
  VStatCard,
  VButton,
  VLoader,
  VEmptyState,
  VConfirmDialog,
  VMenu,
  VMenuItem,
  VRatingBadges,
  VBadge,
} from '@/components/ui'
import { VHeader } from '@/components/layout'
import PracticeHeroCard from '@/components/shared/PracticeHeroCard.vue'
import ClientEmail from '@/components/shared/ClientEmail.vue'
import ClientRequest from '@/components/shared/ClientRequest.vue'
import VShowMore from '@/components/shared/VShowMore.vue'
import CancelPracticeDialog from '@/components/shared/CancelPracticeDialog.vue'
import { useLateChange } from '@/composables/useLateChange'
import { IconPen } from '@/components/icons'
import { MOOD_SCALE_ICON } from '@/utils/ratingIcons'
import { zonePercents, zoneTotal, type MoodScaleKey } from '@/utils/moodScale'
// IconTrash is not re-exported from the icons barrel; import the component
// directly (same as EntryView).
import { IconTrash } from '@/components/icons'
import { DIFFICULTY_DOTS, DIFFICULTY_LABEL, recurrenceDaysLabel } from '@/utils/displayHelpers'
import { directionLabel } from '@/utils/methodTaxonomy'
import { masterWebFrame } from '@/utils/masterWeb'
import type {
  PracticeDetailReviews,
  PracticeDetailZoom,
} from '@/components/masterWeb/MasterWebPracticeDetail.vue'
import { formatDateShort, formatTime } from '@/utils/format'
import { practiceLinkHint, practiceShareMessage } from '@/utils/shareMessage'
import { useToast } from '@/composables/useToast'
import { useMasterZoomEntry } from '@/composables/useMasterZoomEntry'
import MoveToZoomDialog from '@/components/shared/MoveToZoomDialog.vue'
import { useAuthStore } from '@/stores/auth'
import { practiceHasEnded } from '@/utils/practiceStatus'
import type {
  PracticeResponse,
  AttendanceResponse,
  AttendanceItemResponse,
  PracticeDifficulty,
  ReviewItem,
} from '@/api/types'

// The computer workplace's practice (FE-433) is its own chunk: it holds the console's components,
// which only a computer draws. Not a static import, so a phone never fetches it.
const MasterWebPracticeDetail = defineAsyncComponent(
  () => import('@/components/masterWeb/MasterWebPracticeDetail.vue'),
)

// FE-445: only a personal practice draws it, so it is loaded on demand.
const PersonalLinkPanel = defineAsyncComponent(() => import('@/views/master/PersonalLinkPanel.vue'))

const route = useRoute()
const router = useRouter()
const toast = useToast()
// True while the workplace is on screen (set by MasterWorkplace, so it follows the window): the
// screen's title and its blocks are the computer's then, the data and the actions the same.
const web = masterWebFrame
const queryCache = useQueryCache()

const practiceId = routeParam(route, 'id')

// -- Data --
const practice = ref<PracticeResponse | null>(null)
const attendance = ref<AttendanceResponse | null>(null)
// Attendance fails independently of the practice: the roster/stat blocks show
// a retry note instead of replacing the whole screen with the load error.
const attendanceError = ref(false)
const loading = ref(false)
const error = ref<string | null>(null)

// -- Status branch --
const isPast = computed(
  (): boolean => practice.value?.status === 'completed' || practice.value?.status === 'cancelled',
)
const isUpcoming = computed((): boolean => practice.value != null && !isPast.value)
const isDraft = computed((): boolean => practice.value?.status === 'draft')
const isPersonal = computed((): boolean => practice.value?.practice_type === 'one_on_one')
// The workplace names the screen by the practice, as the console's page does; a title that is
// still unknown is the phone's word.
const headerTitle = computed((): string => {
  if (web.value && practice.value) return practice.value.title
  return isPast.value
    ? t('masterScreens.masterPracticeDetail.pastTitle')
    : t('masterScreens.masterPracticeDetail.practiceWord')
})
const destructiveLabel = computed((): string =>
  isDraft.value ? t('ui.delete') : t('masterScreens.masterPracticeDetail.cancelCta'),
)

// -- «Zoom» (FE-413) --
const {
  enabled: zoomEnabled,
  retryingId,
  stateFor: zoomStateFor,
  enter: onZoom,
  labelFor: zoomLabelFor,
  retry: onRetryZoom,
  offersMove,
  move,
} = useMasterZoomEntry(refreshPractice)
const authStore = useAuthStore()
const now = useNow(60_000)

/** The practice «Zoom» is offered for: the master's own, scheduled or live,
 *  not over yet -- the dashboard card's rule. Ownership is asked here because
 *  a link can open this screen on anybody's practice. */
const zoomPractice = computed((): PracticeResponse | null => {
  const p = practice.value
  if (!p || p.master_id !== authStore.user?.id) return null
  if (p.status !== 'scheduled' && p.status !== 'live') return null
  return practiceHasEnded(p, now.value) ? null : p
})

/** The practice on screen is the server's own answer, not a row of a list loaded earlier. */
const confirmed = ref(false)
let practiceReads = 0
let appliedRead = 0

/**
 * Re-reads the practice under the screen: a list row may be old, a meeting gets made, a personal
 * practice changes its addressee. An answer older than the one on screen is dropped. Never
 * rejects: the screen keeps what it has.
 */
async function refreshPractice(): Promise<void> {
  const epoch = loadEpoch
  const read = ++practiceReads
  try {
    const fresh = await getPractice(practiceId)
    if (epoch !== loadEpoch || read < appliedRead) return
    appliedRead = read
    const wasPast = isPast.value
    practice.value = fresh
    confirmed.value = true
    // It ended since the row was read: its past blocks have not been asked for.
    if (!wasPast && isPast.value) {
      void insightsCache.load(practiceId)
      void loadReviews()
    }
  } catch {
    // What is on screen stays.
  }
}

// -- A personal practice (FE-445) --

function onPersonalChanged(): void {
  void loadAttendance()
  void refreshPractice()
}

// Practices' insights in the Colada cache, shared with Analytics / Practices
// -- often warm (composables/queries/diary.ts).
const insightsCache = usePracticeInsights(queryCache)
const insights = computed(() => insightsCache.get(practiceId) ?? null)

// -- Hero meta (shared) --
const whenLabel = computed((): string => {
  if (!practice.value) return ''
  const day = formatDateShort(practice.value.scheduled_at, practice.value.timezone)
  const time = formatTime(practice.value.scheduled_at, practice.value.timezone)
  return `${day}, ${time}`
})

const durationLabel = computed((): string =>
  practice.value ? t('practice.durationMinutes', { n: practice.value.duration_minutes }) : '',
)

// -- Upcoming hero extras --
// Recurrence chip (Q2=B): mirrors MasterPracticesView — the weekday list
// (via `recurrenceDaysLabel(practice.recurrence_days)`, e.g. "Mon, Wed, Fri")
// or "Daily" (i18n:display.recurrenceDaily) for a series, "Regular"
// (i18n:masterScreens.masterPracticeDetail.regular) when the day list is
// empty; null hides the chip.
const recurrenceLabel = computed((): string | null => {
  if (practice.value?.practice_type !== 'series') return null
  return (
    recurrenceDaysLabel(practice.value.recurrence_days) ??
    t('masterScreens.masterPracticeDetail.regular')
  )
})

// T-35: OUR public link for this practice ({PUBLIC_LINK_BASE}/z/{code}),
// built server-side and returned owner-only. The hand-typed
// PracticeWithSharedLink interface that used to stand here is gone -- the
// field is native in generated.ts after the T-35 regen, exactly as that
// interface's own comment asked of the first person to touch this file.
// FE-454: none for a draft (its link answers 404) and none for a past or
// cancelled practice (nothing to invite to).
const publicLink = computed((): string | null => {
  if (isDraft.value || isPast.value) return null
  // FE-444: a personal practice is secret and is never shared.
  if (practice.value?.practice_type === 'one_on_one') return null
  return practice.value?.zoom_public_link ?? null
})
/** Who a personal practice is for (FE-444); empty for the other formats. */
const addresseeLabel = computed((): string => {
  if (practice.value?.practice_type !== 'one_on_one') return ''
  return practice.value.addressee_name || t('masterScreens.personal.nobody')
})
/** The line under the date in the hero card (FE-478); empty for the other formats. */
const personalLine = computed((): string => {
  if (practice.value?.practice_type !== 'one_on_one') return ''
  const name = practice.value.addressee_name
  return name
    ? t('masterScreens.personal.heroFor', { name })
    : t('masterScreens.personal.heroNobody')
})
const copyingShared = ref(false)
// FE-454: the clipboard gets a message that says what the link is, not the bare link.
async function onCopySharedLink(): Promise<void> {
  if (copyingShared.value || !practice.value || !publicLink.value) return
  copyingShared.value = true
  try {
    // Clipboard needs no backend -- same pattern as MasterGroupDetailView's
    // group-invite copy.
    // Until the server confirms whom the link lets in, the title stays out of the message: an old
    // list row may call an own-only practice open. Nothing is awaited here: WebKit writes to the
    // clipboard only inside the tap.
    const shared = confirmed.value
      ? practice.value
      : { ...practice.value, link_access: 'own' as const }
    await navigator.clipboard.writeText(practiceShareMessage(shared, publicLink.value))
    toast.success(t('masterScreens.shareMessage.copied'))
  } catch (e) {
    toast.error(extractApiError(e, t('masterScreens.shareMessage.copyFailed')))
  } finally {
    copyingShared.value = false
  }
}

// -- The computer workplace's blocks (FE-433): the same state, handed to MasterWebPracticeDetail --
const directionName = computed((): string | null =>
  practice.value?.direction ? directionLabel(practice.value.direction) : null,
)

const webZoom = computed((): PracticeDetailZoom => {
  const p = zoomPractice.value
  if (!p || !zoomEnabled) {
    return { shown: false, state: 'pending', retrying: false, label: '', movable: false }
  }
  return {
    shown: true,
    state: zoomStateFor(p),
    retrying: retryingId.value === p.id,
    label: zoomLabelFor(p),
    movable: offersMove(p),
  }
})
function onWebZoom(): void {
  if (zoomPractice.value) void onZoom(zoomPractice.value)
}
function onWebRetryZoom(): void {
  if (zoomPractice.value) void onRetryZoom(zoomPractice.value)
}

// Accordion open state (local per-screen cards, was VAccordion — PROMPT №158).
// All three open by default (operator PD-C1: contraindications also expanded).
const descOpen = ref(true)
const contraOpen = ref(true)
const prepOpen = ref(true)

const difficultyDots = computed((): number => {
  const d = practice.value?.difficulty
  return d ? DIFFICULTY_DOTS[d as PracticeDifficulty] : 0
})
const difficultyLabel = computed((): string => {
  const d = practice.value?.difficulty
  return d ? DIFFICULTY_LABEL[d as PracticeDifficulty] : ''
})

// -- Upcoming stat cards --
const enrolledStat = computed((): string | number =>
  attendance.value ? attendance.value.total : '—',
)
const capacityStat = computed((): string | number => {
  const cap = practice.value?.max_participants
  return cap != null ? cap : '∞'
})

// -- Roster (i18n:masterScreens.masterPracticeDetail.bookedCount): first 5,
//    the rest behind the "+ N more participants" expander
//    (i18n:masterScreens.masterPracticeDetail.moreParticipants) --
const ROSTER_PREVIEW = 5
const rosterItems = computed((): AttendanceItemResponse[] => attendance.value?.items ?? [])
const rosterExpanded = ref(false)
const visibleRoster = computed((): AttendanceItemResponse[] =>
  rosterExpanded.value ? rosterItems.value : rosterItems.value.slice(0, ROSTER_PREVIEW),
)
const hiddenRosterCount = computed((): number =>
  Math.max(0, rosterItems.value.length - ROSTER_PREVIEW),
)

function displayName(item: AttendanceItemResponse): string {
  return item.user_display_name || `#${item.user_id.slice(0, 8)}`
}
function initials(item: AttendanceItemResponse): string {
  const name = (item.user_display_name || item.user_id).trim()
  return (name.charAt(0) || '?').toUpperCase()
}

// 2026-07-14: this roster paints <img> directly instead of going through
// VAvatar, so it needs its own broken-image guard. A dead avatar host (t.me was
// pulled at the registry level, taking every Telegram userpic with it) would
// otherwise render a broken glyph while initials() sits right there, unused.
// Keyed by booking_id -- one bad avatar must not blank out the whole roster.
const brokenAvatars = ref(new Set<string>())

// -- Past: rating distribution badges (REAL, anonymous insights) --
const totalFeedbacks = computed((): number => {
  const f = insights.value?.feedbacks
  return f ? zoneTotal(f) : 0
})
// The badges' data, or null while there is no feedback to show.
const ratingPcts = computed((): Record<MoodScaleKey, number> | null => {
  const data = insights.value
  return data && totalFeedbacks.value > 0 ? zonePercents(data.feedbacks) : null
})

// -- Past: stats (REAL via getAttendance; "—" until loaded) --
const attendedValue = computed((): string | number =>
  attendance.value ? attendance.value.attended : '—',
)
const noShowValue = computed((): string | number =>
  attendance.value ? attendance.value.no_show : '—',
)

// -- Past: participant reviews
//    (i18n:masterScreens.masterPracticeDetail.sections.reviews; E1 named
//    reviews — getPracticeReviews, paginated) --
const REVIEWS_PAGE = 20
const REVIEWS_PREVIEW = 10
const reviews = ref<ReviewItem[]>([])
const reviewsTotal = ref(0)
const reviewsLoading = ref(false)
const reviewsFailed = ref(false)
const hasMoreReviews = computed((): boolean => reviews.value.length < reviewsTotal.value)

// First 10 + the show-more expander
// (i18n:masterScreens.masterPracticeDetail.common.showMoreLower,
// operator PROMPT №160).
const reviewsExpanded = ref(false)
const visibleReviews = computed((): ReviewItem[] =>
  reviewsExpanded.value ? reviews.value : reviews.value.slice(0, REVIEWS_PREVIEW),
)
const hiddenReviewsCount = computed((): number => Math.max(0, reviewsTotal.value - REVIEWS_PREVIEW))
function expandReviews(): void {
  reviewsExpanded.value = true
  if (hasMoreReviews.value) void loadMoreReviews()
}

/** The reviews block of the workplace: the rows to show now and which "more" button is due. */
const webReviews = computed((): PracticeDetailReviews => ({
  items: visibleReviews.value,
  total: reviewsTotal.value,
  loading: reviewsLoading.value,
  failed: reviewsFailed.value,
  more:
    !reviewsExpanded.value && hiddenReviewsCount.value > 0
      ? 'expand'
      : hasMoreReviews.value
        ? 'next'
        : null,
}))

async function loadReviews(): Promise<void> {
  reviewsLoading.value = true
  reviewsFailed.value = false
  try {
    const res = await getPracticeReviews(practiceId, REVIEWS_PAGE, 0)
    reviews.value = res.items
    reviewsTotal.value = res.total
  } catch {
    // Non-fatal: the rest of the detail view stays usable; the section shows an error with Retry.
    reviewsFailed.value = true
  } finally {
    reviewsLoading.value = false
  }
}

async function loadMoreReviews(): Promise<void> {
  if (reviewsLoading.value || !hasMoreReviews.value) return
  reviewsLoading.value = true
  try {
    const res = await getPracticeReviews(practiceId, REVIEWS_PAGE, reviews.value.length)
    reviews.value = [...reviews.value, ...res.items]
    reviewsTotal.value = res.total
  } catch {
    // Keep the loaded page; the show-more button (i18n:common.showMore)
    // stays for a retry.
  } finally {
    reviewsLoading.value = false
  }
}

// -- Navigation --
function goCheckins(): void {
  void router.push({ name: 'master-attendance', params: { id: practiceId } })
}
function goRoster(): void {
  void router.push({ name: 'master-attendance-roster', params: { id: practiceId } })
}
function goEdit(): void {
  void router.push({ name: 'master-practice-edit', params: { id: practiceId } })
}

// -- "…" destructive: cancel (scheduled/live) or delete (draft) --
const showCancel = ref(false)
const showDelete = ref(false)
const cancelling = ref(false)
// FE-385: the word a late cancellation of a booked practice needs.
const lateCancel = useLateChange()
const deleting = ref(false)

function openDestructive(): void {
  if (isDraft.value) {
    showDelete.value = true
    return
  }
  if (practice.value) {
    lateCancel.ask(practice.value.current_participants, [practice.value.scheduled_at])
  }
  showCancel.value = true
}

async function doCancel(scope: 'this' | 'this_and_future'): Promise<void> {
  if (cancelling.value) return
  cancelling.value = true
  try {
    await cancelPractice(practiceId, scope, lateCancel.confirmation.value)
    showCancel.value = false
    toast.success(t('masterScreens.masterPracticeDetail.toast.cancelled'))
    await myPracticesChanged(queryCache)
    backOrHome(router, 'master-dashboard')
  } catch (e) {
    // The dialog asks for what the server wants to hear. It is opened anew: the
    // master may have closed it before the answer came. After any other failure
    // it stays as it is, with the reason already written.
    if (lateCancel.demanded(e)) {
      showCancel.value = true
      return
    }
    toast.error(extractApiError(e, t('masterScreens.masterPracticeDetail.toast.cancelFailed')))
  } finally {
    cancelling.value = false
  }
}

async function doDelete(): Promise<void> {
  if (deleting.value) return
  deleting.value = true
  try {
    await deletePractice(practiceId)
    toast.success(t('masterScreens.masterPracticeDetail.toast.draftDeleted'))
    await myPracticesChanged(queryCache)
    backOrHome(router, 'master-dashboard')
  } catch (e) {
    toast.error(extractApiError(e, t('masterScreens.masterPracticeDetail.toast.deleteFailed')))
  } finally {
    deleting.value = false
    showDelete.value = false
  }
}

// -- Load --
// Bumps on every load()/loadAttendance() call; a superseded answer is a no-op.
let loadEpoch = 0
let attendanceEpoch = 0

/** Fetches attendance into its own state; never rejects. */
async function loadAttendance(): Promise<void> {
  const epoch = ++attendanceEpoch
  attendanceError.value = false
  try {
    const data = await getAttendance(practiceId)
    if (epoch === attendanceEpoch) attendance.value = data
  } catch {
    if (epoch === attendanceEpoch) attendanceError.value = true
  }
}

async function load(): Promise<void> {
  const epoch = ++loadEpoch
  loading.value = true
  error.value = null
  // Both branches need attendance (roster / stats): it leaves in parallel with
  // the practice read and fails on its own (attendanceError), not as a
  // screen-level error.
  const attendanceDone = loadAttendance()
  try {
    // A personal practice is read itself: only that answer names its addressee
    // (a list row carries null there, FE-444).
    const row = cachedMyPractice(queryCache, practiceId)
    const cached = row?.practice_type === 'one_on_one' ? undefined : row
    const loaded = cached ?? (await getPractice(practiceId))
    if (epoch !== loadEpoch) return
    practice.value = loaded
    confirmed.value = !cached
    const past = isPast.value

    // The row paints the screen at once; the practice may have changed since the list was read
    // (its audience, its meeting), so the server's answer replaces it.
    if (cached) void refreshPractice()

    // Insights (anonymous rating distribution) only feed the PAST hero badges
    // -- load them lazily there.
    if (past) await insightsCache.load(practiceId)
    await attendanceDone
    if (epoch !== loadEpoch) return

    // Named reviews only exist for finished practices; non-fatal alongside the load.
    if (past) void loadReviews()
  } catch (e) {
    if (epoch !== loadEpoch) return
    error.value = extractApiError(e, t('common.loadError'))
  } finally {
    if (epoch === loadEpoch) loading.value = false
  }
}

onMounted(load)
</script>

<style scoped>
.practice-detail {
  min-height: 100%;
  display: flex;
  flex-direction: column;
}

.practice-detail__loader {
  display: flex;
  justify-content: center;
  padding: var(--space-10) 0;
}

.practice-detail__content {
  flex: 1;
  /* F-5 rail sync: ride MobileLayout's 24px rail (no local h-padding). */
  padding: var(--space-4) 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

/* Past detail: drop the content's top padding so the hero card sits closer to the
   floating header (operator PP-D1; the fog top-gap keeps the breathing room).
   Upcoming keeps the default spacing. */
.practice-detail__content--past {
  padding-top: 0;
}

/* ===== FE-478: who a personal practice is for, a line of the hero card ===== */
.pd-personal {
  min-width: 0;
  max-width: 100%;
  margin: 0;
  font-family: var(--font-body);
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
  overflow-wrap: anywhere;
}

.pd-hero-extra {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
  max-width: 100%;
}

/* ===== T24-38 (PROMPT №642): shared guest link ===== */
/* See the template block's own comment (above the markup) for the full
   liftability note -- this rule + its sibling below are part of that same
   removable unit. */
/* FE-24: the audience-unavailable warning -- the same white card plate as
   the shared-link row above, but the peach attention pair of tokens (a
   "something needs a decision" tone, not an error red). */
.pd-audience-warn {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  background: var(--velo-bg-card-solid);
  border: 1px solid var(--velo-border-card);
  border-radius: var(--radius-md);
  padding: var(--space-4);
}

.pd-audience-warn__text {
  font-size: var(--velo-fs-16);
  color: var(--velo-peach-700);
  line-height: 1.5;
}

.pd-shared-link {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  background: var(--velo-bg-card-solid);
  border: 1px solid var(--velo-border-card);
  border-radius: var(--radius-md);
  padding: var(--space-4);
}

.pd-shared-link__label {
  font-family: var(--font-body);
  font-size: var(--velo-fs-16);
  color: var(--velo-text-secondary);
  line-height: 1.4;
}

/* ===== «Zoom» (FE-413) ===== */
.pd-zoom {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.pd-zoom__note {
  align-self: center;
  /* The long error wraps on a narrow screen (the kit's VBadge is nowrap). */
  max-width: 100%;
  white-space: normal;
  text-align: center;
}

/* ===== Stats ===== */
.practice-detail__stats {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: var(--space-3);
}

/* ===== Section ===== */
.practice-detail__section {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

/* Description / contraindications / what to bring — separate cards
   (bold header + big chevron, screen-local; PROMPT №158). */
.pd-acc {
  background: var(--velo-bg-card-solid);
  border: 1px solid var(--velo-border-card);
  border-radius: var(--radius-md);
  padding: 0 var(--space-4);
}

.pd-acc__hd {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  gap: var(--space-3);
  padding: var(--space-4) 0;
  font-family: var(--font-body);
  font-size: var(--velo-fs-18);
  font-weight: var(--velo-fw-medium);
  color: var(--velo-text-primary);
  text-align: left;
}

.pd-acc__chev {
  flex-shrink: 0;
  stroke: var(--velo-primary);
  stroke-width: 2;
  fill: none;
  transition: transform var(--transition-fast);
}

.pd-acc--open .pd-acc__chev {
  transform: rotate(180deg);
}

.pd-acc__body {
  padding: var(--space-3) 0 var(--space-4);
  border-top: 1px solid var(--velo-border-light);
  font-family: var(--font-body);
  font-size: var(--velo-fs-16);
  color: var(--velo-text-secondary);
  line-height: 1.5;
}

/* ===== Booked roster rows (upcoming) ===== */
.pd-prow {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  background: var(--velo-bg-card-solid);
  border: 1px solid var(--velo-border-card);
  border-radius: var(--radius-md);
  padding: var(--velo-gap-11) var(--space-4);
}

.pd-prow__ava {
  width: 42px;
  height: 42px;
  flex-shrink: 0;
  border-radius: var(--radius-full);
  background: var(--velo-glass-blue-60);
  color: var(--velo-text-secondary);
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  font-family: var(--font-body);
  font-size: var(--velo-fs-16);
}

.pd-prow__ava-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.pd-prow__who {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
}

/* The client's request (FE-483) under the name and the address. */
.pd-prow__request {
  margin-top: var(--space-1);
}

.pd-prow__name {
  font-size: var(--velo-fs-16);
  color: var(--velo-text-primary);
  /* A name with no break wraps inside the row instead of panning the screen
     (FE-352). */
  overflow-wrap: anywhere;
}

/* ===== Review card (PAST) ===== */
.practice-detail__review {
  background: var(--velo-bg-card-solid);
  border: 1px solid var(--velo-border-card);
  border-radius: var(--radius-md);
  padding: var(--velo-card-padding-y) var(--velo-card-padding-x);
  display: flex;
  flex-direction: column;
  gap: var(--velo-gap-6);
  /* A reviewer's name or comment with no break wraps inside the card (FE-352). */
  overflow-wrap: anywhere;
}

.practice-detail__review-top {
  display: flex;
  align-items: center;
  gap: var(--velo-card-meta-row-gap);
}

/* Identifier icon (the rating the student chose) — replaces the avatar, left. */
.practice-detail__review-ic {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
}

.practice-detail__review-name {
  font-size: var(--velo-fs-18);
  color: var(--velo-text-primary);
  letter-spacing: 0.02em;
}

.practice-detail__review-quote {
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
  line-height: 1.45;
}

.practice-detail__rloader {
  display: flex;
  justify-content: center;
  padding: var(--space-4) 0;
}

.practice-detail__more {
  display: flex;
  justify-content: center;
  padding-top: var(--space-2);
}

/* ===== CTAs ===== */
.practice-detail__actions {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  margin-top: var(--space-1);
}
</style>
