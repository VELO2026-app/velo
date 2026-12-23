<!--
  VELO Frontend -- MasterWebPracticeDetail (FE-433)

  The master's practice at the computer workplace, written the way the web console writes one
  practice (ConsolePracticeDetailView.vue): a bar with the state and the practice's actions, the
  figures of its booking, a card with a table of the participants and -- on a finished practice --
  the reviews, and on the right a card of the practice's own data ("About") with the link and the
  text blocks under it.

  A part of MasterPracticeDetailView, which owns the data, the queries and the navigation and
  hands them down; the phone and Telegram keep the view's own blocks, this one is mounted only
  while the workplace is on screen (the view loads it lazily, so a phone never fetches it).
  Nothing here asks the API: no new request, no new figure. The title of the screen is the view's
  own header (it stands where every cabinet title stands, FE-429); this component is what is
  under it.

  The participants are the attendance list the phone reads for its stat cards, so the table adds
  no request: a booking's status, and on a finished practice the mood of its check-in. Under the
  name, the client's address (FE-489) and what he comes with (FE-483), where the instance's
  settings let the master see them.

  Slots: `personal` -- the link and request card of a personal practice (FE-445), above the figures.
-->

<template>
  <div class="master-web-practice" data-testid="master-web-practice">
    <!-- FE-24: the school audience stopped matching this master; the phone's banner, in words. -->
    <p
      v-if="isUpcoming && practice.audience_unavailable"
      class="master-web-practice__warn"
      role="status"
      data-testid="master-web-practice-audience"
    >
      {{ t('masterScreens.masterPracticeDetail.audienceUnavailable') }}
    </p>

    <div class="master-web-practice__bar">
      <ConsoleBadge :tone="stateTone" data-testid="master-web-practice-state">{{
        stateLabel
      }}</ConsoleBadge>

      <div class="master-web-practice__actions">
        <template v-if="isUpcoming">
          <!-- FE-413: «Zoom» as on the dashboard row; a meeting that failed to be created is the retry. -->
          <template v-if="zoom.shown">
            <VButton
              v-if="zoom.state === 'failed'"
              size="sm"
              variant="primary"
              :loading="zoom.retrying"
              :disabled="zoom.retrying"
              @click="emit('retry-zoom')"
            >
              {{ t('common.retry') }}
            </VButton>
            <VButton
              v-else
              size="sm"
              variant="secondary"
              :disabled="zoom.state !== 'ready'"
              @click="emit('zoom')"
            >
              {{ zoom.label }}
            </VButton>
            <VButton
              v-if="zoom.movable"
              size="sm"
              variant="secondary"
              @click="emit('move-to-zoom')"
            >
              {{ t('user.screens.meetCall.move.action') }}
            </VButton>
          </template>
          <VButton size="sm" variant="secondary" @click="emit('edit')">{{ t('ui.edit') }}</VButton>
          <VButton size="sm" variant="danger" @click="emit('destructive')">
            {{ destructiveLabel }}
          </VButton>
        </template>
        <template v-else>
          <VButton size="sm" variant="primary" @click="emit('check-ins')">Check-ins</VButton>
          <VButton size="sm" variant="secondary" @click="emit('attendance')">
            {{ t('masterScreens.masterPracticeDetail.sections.attendance') }}
          </VButton>
        </template>
      </div>
    </div>

    <p
      v-if="isUpcoming && zoom.shown && zoom.state === 'failed'"
      class="master-web-practice__zoom-note"
      data-testid="master-web-practice-zoom-failed"
    >
      {{ t('masterScreens.masterDashboard.zoomCreateFailed') }}
    </p>
    <p v-else-if="isUpcoming && zoom.movable" class="master-web-practice__zoom-note">
      {{ t('user.screens.meetCall.end.unavailable.title') }}
    </p>

    <div class="master-web-practice__grid">
      <div class="master-web-practice__main">
        <slot name="personal" />

        <div class="master-web-practice__stats">
          <ConsoleStat
            :label="t('masterScreens.masterPracticeDetail.stats.enrolled')"
            :value="bookedValue"
          />
          <template v-if="isUpcoming">
            <ConsoleStat
              :label="t('masterScreens.masterPracticeDetail.web.stats.free')"
              :value="freeValue"
            />
          </template>
          <template v-else>
            <ConsoleStat
              :label="t('masterScreens.masterPracticeDetail.rosterStats.attended')"
              :value="attendedValue"
              tone="good"
            />
            <ConsoleStat
              :label="t('masterScreens.masterPracticeDetail.rosterStats.noShow')"
              :value="noShowValue"
              tone="bad"
            />
          </template>
        </div>

        <ConsoleCard
          :title="t('masterScreens.masterPracticeDetail.web.participants.title')"
          :note="attendance ? String(members.length) : undefined"
          flush
          data-testid="master-web-practice-participants"
        >
          <!-- A failed read is not an empty roster: the figures keep their dashes and offer a retry. -->
          <OverviewEmpty
            v-if="attendanceFailed"
            icon="warning"
            :title="t('masterScreens.masterPracticeDetail.attendanceLoadFailed')"
            data-testid="master-web-practice-attendance-failed"
          >
            <VButton size="sm" variant="outline" @click="emit('retry-attendance')">
              {{ t('common.retry') }}
            </VButton>
          </OverviewEmpty>
          <ConsoleLoading v-else-if="attendance === null" />
          <ConsoleTable
            v-else
            :columns="columns"
            :rows="rows"
            :label="t('masterScreens.masterPracticeDetail.web.participants.title')"
          >
            <template #cell-name="{ row }">
              <PersonCell :name="row.name" :url="row.avatarUrl">
                <ClientEmail :email="row.email" />
                <ClientRequest :request="row.request" class="master-web-practice__request" />
              </PersonCell>
            </template>
            <template #cell-checkin="{ row }">
              <MoodAvatar v-if="row.mood !== null" :mood="row.mood" :size="28" />
              <template v-else>—</template>
            </template>
            <template #cell-status="{ row }">
              <ConsoleBadge :tone="bookingTone(row.status)">{{
                bookingLabel(row.status)
              }}</ConsoleBadge>
            </template>
            <template #empty>
              {{ t('masterScreens.masterPracticeDetail.web.participants.empty') }}
            </template>
          </ConsoleTable>
        </ConsoleCard>

        <!-- Participant reviews: the named list of a finished practice (E1, getPracticeReviews). -->
        <ConsoleCard
          v-if="!isUpcoming"
          :title="t('masterScreens.masterPracticeDetail.sections.reviews')"
          :note="reviews.total > 0 ? String(reviews.total) : undefined"
          data-testid="master-web-practice-reviews"
        >
          <VRatingBadges v-if="ratingPcts" size="lg" :pcts="ratingPcts" />
          <ConsoleLoading v-if="reviews.loading && reviews.items.length === 0" />
          <ul v-else-if="reviews.items.length > 0" class="master-web-practice__reviews">
            <li
              v-for="(review, i) in reviews.items"
              :key="i"
              class="master-web-practice__review"
              data-testid="master-web-practice-review"
            >
              <span class="master-web-practice__mood">
                <component :is="MOOD_SCALE_ICON[review.rating]" :size="28" />
              </span>
              <span class="master-web-practice__review-text">
                <span class="master-web-practice__review-name">{{ review.reviewer_name }}</span>
                <span v-if="review.comment" class="master-web-practice__review-quote"
                  >«{{ review.comment }}»</span
                >
              </span>
            </li>
          </ul>
          <!-- A failed read is not "no reviews yet" (FE-242). -->
          <OverviewEmpty
            v-else-if="reviews.failed"
            icon="warning"
            :title="t('common.loadError')"
            data-testid="master-web-practice-reviews-failed"
          >
            <VButton size="sm" variant="outline" @click="emit('retry-reviews')">
              {{ t('common.retry') }}
            </VButton>
          </OverviewEmpty>
          <p v-else class="master-web-practice__muted" data-testid="master-web-practice-no-reviews">
            {{ t('masterScreens.masterPracticeDetail.noReviewsYet') }}
          </p>
          <div v-if="reviews.more" class="master-web-practice__more">
            <VButton
              size="sm"
              variant="secondary"
              :loading="reviews.loading"
              @click="onMoreReviews"
            >
              {{
                reviews.more === 'expand'
                  ? t('masterScreens.masterPracticeDetail.common.showMoreLower')
                  : t('common.showMore')
              }}
            </VButton>
          </div>
        </ConsoleCard>
      </div>

      <aside class="master-web-practice__side">
        <ConsoleCard
          :title="t('masterScreens.masterPracticeDetail.web.about.title')"
          data-testid="master-web-practice-about"
        >
          <dl class="master-web-practice__facts">
            <div class="master-web-practice__fact">
              <dt>{{ t('masterScreens.masterPracticeDetail.web.about.when') }}</dt>
              <dd data-testid="master-web-practice-when">{{ whenLabel }}</dd>
            </div>
            <div class="master-web-practice__fact">
              <dt>{{ t('masterScreens.masterPracticeDetail.web.about.duration') }}</dt>
              <dd>{{ durationLabel }}</dd>
            </div>
            <div v-if="directionName" class="master-web-practice__fact">
              <dt>{{ t('masterScreens.masterPracticeDetail.web.about.direction') }}</dt>
              <dd>{{ directionName }}</dd>
            </div>
            <div v-if="difficultyShown && difficultyLabel" class="master-web-practice__fact">
              <dt>{{ t('masterScreens.masterPracticeDetail.web.about.difficulty') }}</dt>
              <dd>{{ difficultyLabel }}</dd>
            </div>
            <div v-if="recurrenceLabel" class="master-web-practice__fact">
              <dt>{{ t('masterScreens.masterPracticeDetail.web.about.recurrence') }}</dt>
              <dd>{{ recurrenceLabel }}</dd>
            </div>
            <div v-if="addresseeLabel" class="master-web-practice__fact">
              <dt>{{ t('masterScreens.personal.forWhom') }}</dt>
              <dd data-testid="master-web-practice-addressee">{{ addresseeLabel }}</dd>
            </div>
            <div class="master-web-practice__fact">
              <dt>{{ t('masterScreens.masterPracticeDetail.stats.capacity') }}</dt>
              <dd>{{ practice.max_participants ?? '∞' }}</dd>
            </div>
          </dl>
        </ConsoleCard>

        <!-- T-35: OUR public link for the practice, not Zoom's; shown without waiting for a meeting. -->
        <ConsoleCard
          v-if="publicLink"
          :title="t('masterScreens.masterPracticeDetail.web.link.title')"
          data-testid="master-web-practice-link"
        >
          <p class="master-web-practice__muted">
            {{ practiceLinkHint(practice) }}
          </p>
          <div>
            <VButton size="sm" variant="secondary" :loading="copying" @click="emit('copy-link')">
              {{ t('masterScreens.masterPracticeDetail.copy') }}
            </VButton>
          </div>
        </ConsoleCard>

        <ConsoleCard
          v-for="block in textBlocks"
          :key="block.key"
          :title="block.title"
          :data-testid="`master-web-practice-${block.key}`"
        >
          <p class="master-web-practice__text">{{ block.text }}</p>
        </ConsoleCard>
      </aside>
    </div>
  </div>
</template>

<script setup lang="ts">
import { isDifficultyShown } from '@/utils/sessionDifficulty'
import { t } from '@/locales'
import { computed } from 'vue'
import { VButton, VRatingBadges } from '@/components/ui'
import ConsoleBadge from '@/components/console/ConsoleBadge.vue'
import ConsoleCard from '@/components/console/ConsoleCard.vue'
import ConsoleLoading from '@/components/console/ConsoleLoading.vue'
import ConsoleTable, { type ConsoleTableColumn } from '@/components/console/ConsoleTable.vue'
import ConsoleStat from '@/components/console/content/ConsoleStat.vue'
import OverviewEmpty from '@/components/console/overview/OverviewEmpty.vue'
import PersonCell from '@/components/console/people/PersonCell.vue'
import ClientEmail from '@/components/shared/ClientEmail.vue'
import ClientRequest from '@/components/shared/ClientRequest.vue'
import MoodAvatar from '@/components/shared/MoodAvatar.vue'
import { MOOD_SCALE_ICON } from '@/utils/ratingIcons'
import { practiceLinkHint } from '@/utils/shareMessage'
import type { ConsoleTone } from '@/utils/console/tone'
import type { MoodScaleKey } from '@/utils/moodScale'
import type { ZoomEntryStateKind } from '@/utils/zoomEntryState'
import type {
  AttendanceItemResponse,
  AttendanceResponse,
  PracticeResponse,
  ReviewItem,
} from '@/api/types'

/** The Zoom entry of the master's own practice (composables/useMasterZoomEntry.ts). */
export interface PracticeDetailZoom {
  /** «Zoom» is offered: the option is on and the practice is the master's own, not over yet. */
  shown: boolean
  /** The meeting's state. */
  state: ZoomEntryStateKind
  /** The meeting's retry is in flight. */
  retrying: boolean
  /** The word on the way in. */
  label: string
  /** The call did not open: the move (i18n:user.screens.meetCall.move.action) stands beside the way in (FE-505). */
  movable: boolean
}

/**
 * The reviews block of a finished practice, as the view pages them: the rows to show now, the
 * count of all of them, and which "more" button is due -- `expand` opens the rest of the page
 * already read, `next` asks for the next page, none when everything is shown.
 */
export interface PracticeDetailReviews {
  items: readonly ReviewItem[]
  total: number
  loading: boolean
  failed: boolean
  more: 'expand' | 'next' | null
}

const difficultyShown = isDifficultyShown()

const props = defineProps<{
  practice: PracticeResponse
  /** Completed or cancelled: the read-only branch. */
  isPast: boolean
  /** The attendance read (the totals); null until it arrives. */
  attendance: AttendanceResponse | null
  /** The attendance could not be read. */
  attendanceFailed: boolean
  /** The date and the time, written as the phone's hero writes them. */
  whenLabel: string
  /** The duration, written as the phone's hero writes it. */
  durationLabel: string
  /** The direction's name; null when the practice has none. */
  directionName: string | null
  /** The difficulty's word; '' when the practice has none. */
  difficultyLabel: string
  /** The weekdays of a series, or "regular"; null for a single practice. */
  recurrenceLabel: string | null
  /** The anonymous rating shares of a finished practice; null while there is none. */
  ratingPcts: Record<MoodScaleKey, number> | null
  reviews: PracticeDetailReviews
  zoom: PracticeDetailZoom
  /** OUR public link of the practice (T-35); null when there is none to offer. */
  publicLink: string | null
  /** Who a personal practice is for (FE-444); '' or absent for the other formats. */
  addresseeLabel?: string
  /** The link is being copied. */
  copying: boolean
  /** The word of the destructive button: «Delete» for a draft, «Cancel the practice» otherwise. */
  destructiveLabel: string
}>()

const emit = defineEmits<{
  zoom: []
  'retry-zoom': []
  'move-to-zoom': []
  edit: []
  destructive: []
  'check-ins': []
  attendance: []
  'retry-attendance': []
  'retry-reviews': []
  'expand-reviews': []
  'more-reviews': []
  'copy-link': []
}>()

const isUpcoming = computed((): boolean => !props.isPast)

/** The practice's lifecycle state, as the badge says it. */
const STATES = {
  draft: { key: 'draft', tone: 'muted' },
  live: { key: 'live', tone: 'success' },
  completed: { key: 'past', tone: 'muted' },
  cancelled: { key: 'cancelled', tone: 'error' },
} as const satisfies Record<string, { key: string; tone: ConsoleTone }>

function stateOf(status: string): { key: string; tone: ConsoleTone } {
  return Object.hasOwn(STATES, status)
    ? STATES[status as keyof typeof STATES]
    : { key: 'upcoming', tone: 'info' }
}

const stateTone = computed((): ConsoleTone => stateOf(props.practice.status).tone)
const stateLabel = computed((): string =>
  t(`masterScreens.masterPracticeDetail.web.state.${stateOf(props.practice.status).key}`),
)

// -- The figures of the booking: a dash until the attendance arrives (and when it failed) --
const bookedValue = computed((): string | number => props.attendance?.total ?? '—')
const attendedValue = computed((): string | number => props.attendance?.attended ?? '—')
const noShowValue = computed((): string | number => props.attendance?.no_show ?? '—')
const freeValue = computed((): string | number => {
  const capacity = props.practice.max_participants
  if (capacity == null) return '∞'
  return props.attendance ? Math.max(0, capacity - props.attendance.total) : '—'
})

// -- The participants --
const members = computed((): readonly AttendanceItemResponse[] => props.attendance?.items ?? [])

const rows = computed(() =>
  members.value.map((item) => ({
    id: item.booking_id,
    name: item.user_display_name || `#${item.user_id.slice(0, 8)}`,
    avatarUrl: item.user_avatar_url,
    email: item.email,
    request: item.request,
    status: item.status,
    mood: item.checkin?.mood ?? null,
  })),
)

const columns = computed<ConsoleTableColumn[]>(() => [
  { key: 'name', label: t('masterScreens.masterPracticeDetail.web.participants.columns.name') },
  ...(props.isPast
    ? [
        {
          key: 'checkin',
          label: t('masterScreens.masterPracticeDetail.web.participants.columns.checkin'),
          width: 110,
          secondary: true,
        },
      ]
    : []),
  {
    key: 'status',
    label: t('masterScreens.masterPracticeDetail.web.participants.columns.status'),
    width: 150,
  },
])

const BOOKING_TONES = {
  confirmed: 'info',
  attended: 'success',
  no_show: 'error',
  pending: 'warning',
  cancelled: 'muted',
} as const satisfies Record<string, ConsoleTone>

type BookingStatus = keyof typeof BOOKING_TONES

function isBookingStatus(status: string): status is BookingStatus {
  return Object.hasOwn(BOOKING_TONES, status)
}

/** The reviews button asks for its own step: show the hidden ones, then the next page. */
function onMoreReviews(): void {
  if (props.reviews.more === 'expand') emit('expand-reviews')
  else emit('more-reviews')
}

function bookingTone(status: string): ConsoleTone {
  return isBookingStatus(status) ? BOOKING_TONES[status] : 'muted'
}

/** A status the screen has no word for is shown as it came. */
function bookingLabel(status: string): string {
  return isBookingStatus(status)
    ? t(`masterScreens.masterPracticeDetail.web.booking.${status}`)
    : status
}

// -- The text blocks under "About" --
const textBlocks = computed(() =>
  [
    {
      key: 'description',
      title: t('masterScreens.masterPracticeDetail.sections.description'),
      text: props.practice.description,
    },
    {
      key: 'contraindications',
      title: t('masterScreens.masterPracticeDetail.sections.contraindications'),
      text: props.practice.contraindications,
    },
    {
      key: 'what-to-bring',
      title: t('masterScreens.masterPracticeDetail.sections.whatToBring'),
      text: props.practice.what_to_prepare,
    },
  ].filter((block): block is typeof block & { text: string } => !!block.text),
)
</script>

<style scoped>
.master-web-practice {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.master-web-practice__warn {
  margin: 0;
  padding: var(--space-4) var(--space-5);
  border-radius: var(--velo-radius-22);
  background: var(--velo-bg-card-solid);
  box-shadow: var(--velo-shadow-glass);
  font-size: var(--velo-fs-14);
  color: var(--velo-peach-700);
  line-height: 1.5;
}

/* The state on the left, the actions on the right; a narrow window lets the actions wrap. */
.master-web-practice__bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3) var(--space-5);
}

.master-web-practice__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: var(--space-2);
  margin-inline-start: auto;
}

/* Under the buttons it explains, at their edge. */
.master-web-practice__zoom-note {
  margin: 0;
  font-size: var(--velo-fs-14);
  color: var(--velo-error-text);
  text-align: end;
}

/* Main column and the practice's own data on the right, as the console's practice. */
.master-web-practice__grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 340px;
  gap: var(--space-4);
  align-items: start;
}

.master-web-practice__main,
.master-web-practice__side {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  min-width: 0;
}

.master-web-practice__stats {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-3);
}

/* Below 1200 px (the menu is folded) the practice's data goes under the main column. */
@media (max-width: 1199px) {
  .master-web-practice__grid {
    grid-template-columns: minmax(0, 1fr);
  }
}

.master-web-practice__facts {
  display: flex;
  flex-direction: column;
  margin: 0;
}

.master-web-practice__fact {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-4);
  min-height: var(--velo-size-40);
  border-bottom: 1px solid var(--velo-border-light);
  font-size: var(--velo-fs-14);
}

.master-web-practice__fact:last-child {
  border-bottom: 0;
}

.master-web-practice__fact dt {
  color: var(--velo-text-secondary);
}

.master-web-practice__fact dd {
  margin: 0;
  text-align: right;
  color: var(--velo-text-primary);
  overflow-wrap: anywhere;
}

.master-web-practice__muted {
  margin: 0;
  font-size: var(--velo-fs-14);
  /* Secondary, not muted: the muted text is 2.14:1 on a white card in gold. */
  color: var(--velo-text-secondary);
}

.master-web-practice__text {
  margin: 0;
  font-size: var(--velo-fs-14);
  line-height: 1.5;
  color: var(--velo-text-primary);
  white-space: pre-line;
  overflow-wrap: anywhere;
}

.master-web-practice__reviews {
  display: flex;
  flex-direction: column;
  margin: 0;
  padding: 0;
  list-style: none;
}

.master-web-practice__review {
  display: flex;
  align-items: flex-start;
  gap: var(--space-3);
  padding-block: var(--space-3);
  border-bottom: 1px solid var(--velo-border-light);
  /* A reviewer's name or comment with no break wraps inside the row (FE-352). */
  overflow-wrap: anywhere;
}

.master-web-practice__review:last-child {
  border-bottom: 0;
}

.master-web-practice__request {
  margin-top: var(--space-1);
}

.master-web-practice__mood {
  display: inline-flex;
  flex-shrink: 0;
}

.master-web-practice__review-text {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  min-width: 0;
  font-size: var(--velo-fs-14);
}

.master-web-practice__review-name {
  color: var(--velo-text-primary);
}

.master-web-practice__review-quote {
  color: var(--velo-text-secondary);
  line-height: 1.45;
}

.master-web-practice__more {
  display: flex;
  justify-content: center;
}
</style>
