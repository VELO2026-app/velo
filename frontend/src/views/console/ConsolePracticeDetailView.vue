<!--
  VELO Frontend -- ConsolePracticeDetailView (FE-262, slice 3)

  One practice in the web console (route console-practices-detail): the
  figures of its booking (booked, attended, no-show, or booked and free for a
  practice still ahead), a tab with the participants and their booking status,
  a tab with the Zoom attendance, and the practice's own data on the right.

  Data: `GET /admin/practices/{id}` (practice + the roster of live bookings,
  cancelled ones are not in it) and, once the Zoom tab is opened,
  `GET /admin/practices/{id}/zoom-attendance` (per-booking minutes and the
  rows Zoom could not match to a participant). Both are Colada queries
  (composables/queries/admin.ts). The API has no late-cancellation mark, no
  price and no reviews: the screen shows what the answers carry.

  A demo build (FE-358) has a source of booking outcomes
  (api/practiceOutcomes.ts): on a finished practice the participants tab shows
  them instead of the live roster, cancelled bookings included, marked "demo
  data". A normal build has no such source: the panel and the demo are not in
  it, and the screen is as described above.

  A demo build lists the cancelled bookings too (FE-271, BE-257,
  api/practiceCancellations.ts): under the live roster and under the Zoom
  attendance. Where the outcomes are on screen, they have the cancellations
  already.

  A demo build also has what api/adminPracticeExtras.ts proposes (FE-370): the
  B2B mark of a company's session and, for a role that may see money, the price
  among the practice's data, and a "reviews" tab on a finished practice. A role that
  only views the practices cannot correct an outcome, and the title says so.

  The service kind (FE-396, BE-318): "About" names the practice's kind, and a role
  that manages the practices changes it from the active kinds of the catalog
  (`PATCH /admin/practices/{id}/service-kind`); with no active kind there is
  nothing to choose and the line shows the kind the practice holds, if any. The
  live roster has a column with the kind each booking's outcome snapshotted,
  marked as a snapshot: it can differ from the practice's kind.
-->

<template>
  <ConsolePage
    :title="practice?.title ?? t('console.modules.practices')"
    :crumbs="t('console.groups.content')"
    testid="console-practice-detail"
  >
    <template v-if="practice" #title-extra>
      <ConsoleBadge :tone="isPast ? 'muted' : 'info'" data-testid="practice-state">{{
        isPast
          ? t('console.practices.detail.state.past')
          : t('console.practices.detail.state.upcoming')
      }}</ConsoleBadge>
      <ConsoleBadge
        v-if="outcomesOpen || reviewsOpen"
        tone="warning"
        data-testid="practice-demo-badge"
        >{{ t('console.finance.demo.badge') }}</ConsoleBadge
      >
      <ConsoleBadge v-if="outcomesOpen && !manages('practices')" data-testid="practice-view-only">{{
        t('console.practices.viewOnly')
      }}</ConsoleBadge>
    </template>
    <template #actions>
      <VButton variant="outline" size="sm" data-testid="practice-back" @click="backToList">{{
        t('console.practices.detail.back')
      }}</VButton>
    </template>
    <template v-if="practice" #tabs>
      <VSegment
        v-model="tab"
        compact
        :options="tabOptions"
        :aria-label="t('console.practices.detail.tabsLabel')"
      />
    </template>

    <ConsoleLoading v-if="loading" data-testid="practice-loading" />
    <VEmptyState
      v-else-if="notFound"
      icon="warning"
      :title="t('console.practices.detail.notFound')"
      data-testid="practice-not-found"
    />
    <VEmptyState
      v-else-if="failed"
      icon="warning"
      :title="t('console.practices.detail.loadFailed')"
      :description="errorText"
    >
      <VButton size="sm" variant="outline" @click="retry">{{ t('common.retry') }}</VButton>
    </VEmptyState>

    <div
      v-else-if="practice"
      class="practice-detail"
      :class="{ 'practice-detail--outcomes': outcomesOpen }"
    >
      <div class="practice-detail__main">
        <div v-if="!outcomesOpen" class="practice-detail__stats">
          <ConsoleStat
            :label="t('console.practices.detail.stats.booked')"
            :value="practice.booked"
          />
          <template v-if="isPast">
            <ConsoleStat
              :label="t('console.practices.detail.stats.attended')"
              :value="practice.attended"
              tone="good"
            />
            <ConsoleStat
              :label="t('console.practices.detail.stats.noShow')"
              :value="noShowCount"
              tone="bad"
            />
          </template>
          <ConsoleStat
            v-else
            :label="t('console.practices.detail.stats.free')"
            :value="freeSeats"
          />
        </div>

        <template v-if="outcomesOpen && outcomes">
          <ConsoleLoading v-if="outcomes.state.loading" data-testid="outcomes-loading" />
          <ConsoleCard
            v-else-if="outcomes.state.error"
            :title="t('console.practices.detail.participants.title')"
          >
            <VEmptyState
              icon="warning"
              :title="t('console.practices.detail.outcomes.loadFailed')"
              :description="outcomes.state.error"
            >
              <VButton size="sm" variant="outline" @click="outcomes.state.retry">{{
                t('common.retry')
              }}</VButton>
            </VEmptyState>
          </ConsoleCard>
          <component
            :is="outcomes.panel"
            v-else-if="outcomes.state.data"
            :practice-id="practiceId"
            :timezone="practice.timezone"
            :outcomes="outcomes.state.data"
          />
        </template>

        <ConsoleCard
          v-else-if="tab === 'participants'"
          :title="t('console.practices.detail.participants.title')"
          flush
        >
          <ConsoleTable
            :columns="rosterColumns"
            :rows="roster"
            row-key="user_id"
            :label="t('console.practices.detail.participants.label')"
          >
            <template #cell-name="{ row }">
              <VAvatar
                class="practice-detail__avatar"
                :name="row.name"
                :url="row.avatar_url ?? undefined"
                size="sm"
              />
              <span class="practice-detail__name">{{ row.name }}</span>
            </template>
            <template #cell-status="{ row }">
              <BookingStatusBadge :status="row.status" />
            </template>
            <template #cell-outcome_service_kind="{ row }">
              <span data-testid="roster-service-kind">{{
                row.outcome_service_kind ? kindName(row.outcome_service_kind) : '—'
              }}</span>
            </template>
            <template #empty>{{ t('console.practices.detail.participants.empty') }}</template>
          </ConsoleTable>
          <p v-if="showSnapshot" class="practice-detail__note" data-testid="roster-snapshot-note">
            {{ t('console.practices.detail.participants.snapshotNote') }}
          </p>
        </ConsoleCard>

        <component
          :is="extras.reviewsPanel"
          v-else-if="extras && tab === 'reviews'"
          :reviews="extras.reviews.data"
          :loading="extras.reviews.loading"
          :error="extras.reviews.error"
          :page="extras.reviews.page"
          :page-size="extras.pageSize"
          :timezone="practice.timezone"
          @update:page="setReviewsPage"
          @retry="extras.reviews.retry"
        />

        <template v-else>
          <!-- No answer and no failure yet: the loader, also in the tick before the request starts. -->
          <ConsoleLoading v-if="!zoom && !zoomFailed" data-testid="zoom-loading" />
          <ConsoleCard v-else-if="zoomFailed" :title="t('console.practices.detail.zoom.title')">
            <VEmptyState icon="warning" :title="t('console.practices.detail.zoom.loadFailed')">
              <VButton size="sm" variant="outline" @click="retryZoom">{{
                t('common.retry')
              }}</VButton>
            </VEmptyState>
          </ConsoleCard>
          <template v-else-if="zoom">
            <ConsoleCard :title="t('console.practices.detail.zoom.title')">
              <dl class="practice-detail__facts">
                <div class="practice-detail__fact">
                  <dt>{{ t('console.practices.detail.zoom.meetingStatus') }}</dt>
                  <dd>
                    <ConsoleBadge :tone="meetingStatus.tone" data-testid="zoom-meeting-status">{{
                      meetingStatus.label
                    }}</ConsoleBadge>
                  </dd>
                </div>
                <div class="practice-detail__fact">
                  <dt>{{ t('console.practices.detail.zoom.report') }}</dt>
                  <dd>
                    <ConsoleBadge :tone="zoom.report_ingested ? 'success' : 'muted'">{{
                      zoom.report_ingested
                        ? t('console.practices.detail.zoom.reportReady')
                        : t('console.practices.detail.zoom.reportWaiting')
                    }}</ConsoleBadge>
                  </dd>
                </div>
                <div class="practice-detail__fact">
                  <dt>{{ t('console.practices.detail.zoom.unmatched') }}</dt>
                  <dd>
                    <ConsoleBadge
                      :tone="zoom.unmatched_count > 0 ? 'warning' : 'muted'"
                      data-testid="zoom-unmatched-count"
                      >{{ zoom.unmatched_count }}</ConsoleBadge
                    >
                  </dd>
                </div>
                <!-- ZoomMeeting.last_sync_error: raw text the backend recorded, English. -->
                <div v-if="zoom.last_sync_error" class="practice-detail__fact">
                  <dt>{{ t('console.practices.detail.zoom.lastError') }}</dt>
                  <dd class="practice-detail__error" data-testid="zoom-last-error">
                    {{ zoom.last_sync_error }}
                  </dd>
                </div>
              </dl>
            </ConsoleCard>

            <ConsoleCard :title="t('console.practices.detail.zoom.bookingsTitle')" flush>
              <ConsoleTable
                :columns="zoomColumns"
                :rows="zoomBookings"
                row-key="booking_id"
                :label="t('console.practices.detail.zoom.bookingsLabel')"
              >
                <template #cell-status="{ row }">
                  <BookingStatusBadge :status="row.status" />
                </template>
                <template #cell-zoom_minutes_present="{ row }">
                  {{ row.zoom_minutes_present === null ? '—' : minutes(row.zoom_minutes_present) }}
                </template>
                <template #cell-attendance_decided_via="{ row }">
                  {{ decidedViaLabel(row.attendance_decided_via) }}
                </template>
                <template #empty>{{ t('console.practices.detail.zoom.bookingsEmpty') }}</template>
              </ConsoleTable>
            </ConsoleCard>

            <ConsoleCard
              v-if="unmatched.length > 0"
              :title="t('console.practices.detail.zoom.unmatchedTitle')"
              flush
            >
              <ConsoleTable
                :columns="unmatchedColumns"
                :rows="unmatched"
                row-key="segment_id"
                :label="t('console.practices.detail.zoom.unmatchedLabel')"
              >
                <template #cell-user_email="{ row }">
                  {{ row.user_email ?? t('console.practices.detail.zoom.unknownEmail') }}
                </template>
                <template #cell-join_time="{ row }">{{ whenOrDash(row.join_time) }}</template>
                <template #cell-leave_time="{ row }">{{ whenOrDash(row.leave_time) }}</template>
                <template #cell-duration_seconds="{ row }">
                  {{
                    row.duration_seconds === null
                      ? '—'
                      : minutes(Math.round(row.duration_seconds / 60))
                  }}
                </template>
              </ConsoleTable>
            </ConsoleCard>
          </template>
        </template>

        <component
          :is="cancellations.panel"
          v-if="cancellations && cancellationsOpen"
          :cancelled="cancellations.state.data"
          :loading="cancellations.state.loading"
          :error="cancellations.state.error"
          :timezone="practice.timezone"
          @retry="cancellations.state.retry"
        />
      </div>

      <aside class="practice-detail__side">
        <ConsoleCard :title="t('console.practices.detail.about.title')">
          <!-- The client and the price below are invented. -->
          <template v-if="inventedFacts" #header-right>
            <ConsoleBadge tone="warning" data-testid="about-demo-badge">{{
              t('console.finance.demo.badge')
            }}</ConsoleBadge>
          </template>
          <dl class="practice-detail__facts">
            <div class="practice-detail__fact">
              <dt>{{ t('console.practices.detail.about.when') }}</dt>
              <dd data-testid="about-when">
                {{ formatWhen(practice.scheduled_at, practice.timezone) }}
              </dd>
            </div>
            <div class="practice-detail__fact">
              <dt>{{ t('console.practices.detail.about.duration') }}</dt>
              <dd>{{ minutes(practice.duration_minutes) }}</dd>
            </div>
            <div class="practice-detail__fact">
              <dt>{{ t('console.practices.detail.about.master') }}</dt>
              <dd>{{ practice.master_name }}</dd>
            </div>
            <div v-if="practice.direction" class="practice-detail__fact">
              <dt>{{ t('console.practices.detail.about.direction') }}</dt>
              <dd>{{ directionName(practice.direction) }}</dd>
            </div>
            <template v-if="extras">
              <div v-if="extras.facts.data?.segment === 'b2b'" class="practice-detail__fact">
                <dt>{{ t('console.practices.detail.about.client') }}</dt>
                <dd data-testid="about-client"><component :is="extras.b2bMark" /></dd>
              </div>
              <div v-if="extras.facts.price !== null" class="practice-detail__fact">
                <dt>{{ t('console.practices.detail.about.price') }}</dt>
                <dd data-testid="about-price">{{ extras.facts.price }}</dd>
              </div>
            </template>
            <div
              v-if="practice.service_kind || canSetKind"
              class="practice-detail__fact"
              :class="{ 'practice-detail__fact--control': canSetKind }"
            >
              <dt>{{ t('console.practices.detail.about.serviceKind') }}</dt>
              <dd data-testid="about-service-kind">
                <VSelect
                  v-if="canSetKind"
                  flush
                  outlined
                  :model-value="practice.service_kind ?? ''"
                  :options="kindOptions"
                  :placeholder="t('console.practices.detail.serviceKind.none')"
                  :aria-label="t('console.practices.detail.serviceKind.changeLabel')"
                  :disabled="savingKind"
                  @update:model-value="changeKind"
                />
                <template v-else>{{ kindName(practice.service_kind) }}</template>
              </dd>
            </div>
            <div class="practice-detail__fact">
              <dt>{{ t('console.practices.detail.about.seats') }}</dt>
              <dd>{{ practice.capacity ?? '∞' }}</dd>
            </div>
          </dl>
        </ConsoleCard>

        <ConsoleCard
          v-if="outcomesOpen && outcomes?.state.data"
          :title="t('console.practices.detail.outcomes.rule.title')"
        >
          <p class="practice-detail__rule" data-testid="outcomes-rule">
            {{
              t('console.practices.detail.outcomes.rule.text', {
                hours: outcomes.state.data.late_cancel_threshold_hours,
              })
            }}
          </p>
        </ConsoleCard>
      </aside>
    </div>
  </ConsolePage>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useQuery } from '@pinia/colada'
import { routeParam } from '@/router/routeParam'
import { isOptionEnabled } from '@/platform/instance'
import { VAvatar, VButton, VEmptyState, VSegment, VSelect } from '@/components/ui'
import type { SegmentOption } from '@/components/ui'
import ConsoleCard from '@/components/console/ConsoleCard.vue'
import ConsolePage from '@/components/console/ConsolePage.vue'
import ConsoleTable, { type ConsoleTableColumn } from '@/components/console/ConsoleTable.vue'
import BookingStatusBadge from '@/components/console/content/BookingStatusBadge.vue'
import ConsoleBadge from '@/components/console/ConsoleBadge.vue'
import ConsoleLoading from '@/components/console/ConsoleLoading.vue'
import ConsoleStat from '@/components/console/content/ConsoleStat.vue'
import { usePracticeCancellations } from '@/components/console/content/usePracticeCancellations'
import { usePracticeExtras } from '@/components/console/content/usePracticeExtras'
import { usePracticeOutcomes } from '@/components/console/content/usePracticeOutcomes'
import { useConsoleAccess } from '@/composables/console/useConsoleAccess'
import { ApiResponseError } from '@/api/client'
import { useConsoleWidth } from '@/composables/useConsoleWidth'
import {
  adminPracticeAttendanceQuery,
  adminPracticeQuery,
  adminServiceKindsQuery,
  onFailedRequest,
  useAdminMutation,
} from '@/composables/queries/admin'
import { setPracticeServiceKind } from '@/api/serviceKinds'
import { screenQueryState } from '@/composables/queries/screenState'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'
import { formatWhen } from '@/utils/console/date'
import { CONSOLE_BASE } from '@/utils/console/modules'
import { labelOrRaw } from '@/utils/console/labelOrRaw'
import type { ConsoleTone } from '@/utils/console/tone'
import { formatCount } from '@/utils/format'
import { useDirectionName } from '@/components/console/content/useDirectionName'
import { ZOOM_MEETING_TONES, isZoomMeetingStatus } from '@/utils/zoomMeetingStatus'

/** The practices list, with or without its query: where a way back may lead. */
const LIST_PATH = new RegExp(`^${CONSOLE_BASE}/practices(\\?|$)`)

const route = useRoute()
const router = useRouter()
const toast = useToast()
const directionName = useDirectionName()
const practiceId = routeParam(route, 'id')

type Tab = 'participants' | 'zoom' | 'reviews'
const tab = ref<Tab>('participants')

const practiceQuery = useQuery(() => adminPracticeQuery(practiceId))
const practice = computed(() => practiceQuery.data.value ?? null)
const { loading, failed } = screenQueryState(practiceQuery)
const errorText = computed(() => extractApiError(practiceQuery.error.value, t('common.loadError')))
// A 404 is "not found"; any other failure is a load error with Retry. Only a
// first load that failed shows either: a refetch over a practice shown keeps it.
const notFound = computed(
  () =>
    failed.value &&
    practiceQuery.error.value instanceof ApiResponseError &&
    practiceQuery.error.value.status === 404,
)

// The Zoom answer is loaded when its tab is opened and stays cached after.
const attendanceQuery = useQuery(() => ({
  ...adminPracticeAttendanceQuery(practiceId),
  enabled: tab.value === 'zoom',
}))
const zoom = computed(() => attendanceQuery.data.value ?? null)
const { failed: zoomFailed } = screenQueryState(attendanceQuery)

onFailedRequest(practiceQuery, (e) => {
  if (practiceQuery.data.value !== undefined)
    toast.error(extractApiError(e, t('console.practices.detail.loadFailed')))
})

// A failed refetch over Zoom data shown (a return to the app) is told too.
onFailedRequest(attendanceQuery, (e) => {
  if (attendanceQuery.data.value !== undefined)
    toast.error(extractApiError(e, t('console.practices.detail.zoom.loadFailed')))
})

function retry(): void {
  void practiceQuery.refetch()
}
function retryZoom(): void {
  void attendanceQuery.refetch()
}

/** A number of minutes with the shared unit word. */
function minutes(n: number): string {
  return `${n} ${t('common.duration.min')}`
}

const isPast = computed(() => practice.value?.status === 'past')

// The outcomes of a finished practice; null in a build with no source of them.
const outcomes = usePracticeOutcomes(practiceId, () => isPast.value)
// The demo mark goes with the tab that shows the invented bookings.
const outcomesOpen = computed(() => !!outcomes?.state.shown && tab.value === 'participants')
// The cancelled bookings; null in a build with no source of them. They go with
// the live roster and the Zoom attendance, not with the outcomes, which list
// the cancellations themselves.
const cancellationsOpen = computed(
  () => tab.value === 'zoom' || (tab.value === 'participants' && !outcomesOpen.value),
)
const cancellations = usePracticeCancellations(
  practiceId,
  () => practice.value !== null && cancellationsOpen.value,
)
// The price, client and reviews; null in a build with no source of them.
const extras = usePracticeExtras(practiceId, () => isPast.value)
// The "about" card says "demo data" only while an invented fact is on it.
const inventedFacts = computed(
  () => !!extras && (extras.facts.price !== null || extras.facts.data?.segment === 'b2b'),
)
const reviewsOpen = computed(() => !!extras?.reviews.shown && tab.value === 'reviews')
const { manages } = useConsoleAccess()

// Spread: ConsoleTable rows are plain records, the API items are interfaces.
const roster = computed(() => (practice.value?.roster ?? []).map((entry) => ({ ...entry })))
const noShowCount = computed(() => roster.value.filter((r) => r.status === 'no_show').length)
const freeSeats = computed<string | number>(() => {
  const p = practice.value
  return p?.capacity == null ? '∞' : Math.max(0, p.capacity - p.booked)
})

// The participants the tab will show; unknown while the outcomes are loading.
const participantCount = computed(() =>
  outcomes?.state.shown ? outcomes.state.data?.roster.length : roster.value.length,
)

const tabOptions = computed<SegmentOption[]>(() => [
  {
    value: 'participants',
    label:
      participantCount.value === undefined
        ? t('console.practices.detail.tabs.participants')
        : `${t('console.practices.detail.tabs.participants')} · ${formatCount(participantCount.value)}`,
  },
  // The Zoom attendance is the zoom option's: without it there is no tab.
  ...(isOptionEnabled('zoom')
    ? [{ value: 'zoom', label: t('console.practices.detail.tabs.zoom') }]
    : []),
  // Only a finished practice has reviews.
  ...(extras?.reviews.shown
    ? [{ value: 'reviews', label: reviewsLabel(extras.reviews.total) }]
    : []),
])

function setReviewsPage(next: number): void {
  if (extras) extras.reviews.page = next
}

function reviewsLabel(count: number | undefined): string {
  const label = t('console.practices.detail.tabs.reviews')
  return count === undefined ? label : `${label} · ${formatCount(count)}`
}

// The kind each booking's outcome snapshotted (BE-318): a column only where the
// roster carries one -- an instance without kinds has none, and a column of dashes
// would say nothing.
const showSnapshot = computed(() => roster.value.some((r) => !!r.outcome_service_kind))

const rosterColumns = computed<ConsoleTableColumn[]>(() => [
  { key: 'name', label: t('console.practices.detail.participants.name') },
  { key: 'status', label: t('console.practices.detail.participants.status'), width: 180 },
  ...(showSnapshot.value
    ? [
        {
          key: 'outcome_service_kind',
          label: t('console.practices.detail.participants.serviceKind'),
          width: 200,
        },
      ]
    : []),
])

// -- The service kind of the practice (BE-318) --------------------------------
// The catalog holds retired kinds too: the name of a kind a practice or an
// outcome still carries is read from it. While the catalog is not read (not yet,
// or it failed) a name is a dash: the value is a machine code (custom_xxxxxxxx),
// not a word to show an admin. A value the read catalog does not list is shown as
// it came.
const kindsQuery = useQuery(adminServiceKindsQuery)
const kindCatalog = computed(() => kindsQuery.data.value ?? [])
const activeKinds = computed(() => kindCatalog.value.filter((k) => k.is_active))

function kindName(value: string | null | undefined): string {
  if (!value) return ''
  if (kindsQuery.data.value === undefined) return '—'
  return kindCatalog.value.find((k) => k.value === value)?.label ?? value
}

/** The admin may set the kind, and there is a kind to set. */
const canSetKind = computed(() => manages('practices') && activeKinds.value.length > 0)

// The active kinds, and the practice's own when it is switched off: the select
// must show what is stored, and it stays unchanged until the admin picks another.
const kindOptions = computed(() => {
  const options = activeKinds.value.map((k) => ({ value: k.value, label: k.label }))
  const stored = practice.value?.service_kind
  if (stored && !options.some((o) => o.value === stored)) {
    options.push({
      value: stored,
      label: t('console.practices.detail.serviceKind.retired', { name: kindName(stored) }),
    })
  }
  return options
})

const setKind = useAdminMutation('setPracticeServiceKind', (value: string) =>
  setPracticeServiceKind(practiceId, value),
)
const savingKind = ref(false)

async function changeKind(value: string): Promise<void> {
  if (savingKind.value || value === '' || value === practice.value?.service_kind) return
  savingKind.value = true
  try {
    await setKind.mutateAsync(value)
    toast.success(t('console.practices.detail.serviceKind.changed'))
  } catch (e) {
    toast.error(extractApiError(e, t('console.practices.detail.serviceKind.changeFailed')))
    // A refusal names a kind that was switched off meanwhile: the list on screen is stale.
    void kindsQuery.refetch()
  } finally {
    savingKind.value = false
  }
}

// null: no ZoomMeeting row was ever made for the practice (backend router docstring).
const meetingStatus = computed<{ label: string; tone: ConsoleTone }>(() => {
  const status = zoom.value?.zoom_meeting_status
  if (status == null)
    return { label: t('console.practices.detail.zoom.status.none'), tone: 'muted' }
  return {
    label: labelOrRaw(status, isZoomMeetingStatus, (known) =>
      t(`console.practices.detail.zoom.status.${known}`),
    ),
    tone: isZoomMeetingStatus(status) ? ZOOM_MEETING_TONES[status] : 'muted',
  }
})

const zoomBookings = computed(() => (zoom.value?.bookings ?? []).map((b) => ({ ...b })))
const unmatched = computed(() => (zoom.value?.unmatched ?? []).map((u) => ({ ...u })))

// Under 1400 px the main column is too narrow for every Zoom column: the
// mechanism that decided a booking, and the leave time of a stray row, go.
const { medium } = useConsoleWidth()

const zoomColumns = computed<ConsoleTableColumn[]>(() => [
  { key: 'user_name', label: t('console.practices.detail.zoom.columns.name') },
  { key: 'status', label: t('console.practices.detail.zoom.columns.status'), width: 150 },
  {
    key: 'zoom_minutes_present',
    label: t('console.practices.detail.zoom.columns.minutes'),
    width: 130,
  },
  ...(medium.value
    ? []
    : [
        {
          key: 'attendance_decided_via',
          label: t('console.practices.detail.zoom.columns.via'),
          width: 200,
        },
      ]),
])

const unmatchedColumns = computed<ConsoleTableColumn[]>(() => [
  { key: 'user_email', label: t('console.practices.detail.zoom.unmatchedColumns.email') },
  {
    key: 'join_time',
    label: t('console.practices.detail.zoom.unmatchedColumns.joined'),
    width: 180,
  },
  ...(medium.value
    ? []
    : [
        {
          key: 'leave_time',
          label: t('console.practices.detail.zoom.unmatchedColumns.left'),
          width: 180,
        },
      ]),
  {
    key: 'duration_seconds',
    label: t('console.practices.detail.zoom.unmatchedColumns.duration'),
    width: 100,
  },
])

type DecidedVia = 'zoom_report' | 'legacy_proxy'

function isDecidedVia(via: string): via is DecidedVia {
  return via === 'zoom_report' || via === 'legacy_proxy'
}

// Null: nothing decided the booking yet; an unknown mechanism is shown as it came.
function decidedViaLabel(via: string | null): string {
  if (via === null) return '—'
  return labelOrRaw(via, isDecidedVia, (known) => t(`console.practices.detail.zoom.via.${known}`))
}

function whenOrDash(iso: string | null): string {
  return iso === null ? '—' : formatWhen(iso, practice.value?.timezone ?? 'UTC')
}

// Back to the list the admin came from, with its tab and page; after a deep
// link (no list before this screen) to the tab the practice belongs to.
function backToList(): void {
  const from = router.options.history.state.back
  if (typeof from === 'string' && LIST_PATH.test(from)) {
    router.back()
    return
  }
  void router.push({
    name: 'console-practices',
    query: { scope: isPast.value ? 'past' : 'upcoming' },
  })
}
</script>

<style scoped>
.practice-detail {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 340px;
  gap: var(--space-4);
  align-items: start;
}

.practice-detail__main {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  min-width: 0;
}

.practice-detail__side {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.practice-detail__stats {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-3);
}

/* Below 1200 px (CONSOLE_NARROW_MAX, utils/console/layout.ts) the menu is
   folded: the practice data goes under the main column. */
@media (max-width: 1199px) {
  .practice-detail {
    grid-template-columns: minmax(0, 1fr);
  }
}

/* The outcomes table is wider than the live roster: under 1400 px
   (CONSOLE_MEDIUM_MAX) it takes the whole row too. */
@media (max-width: 1399px) {
  .practice-detail--outcomes {
    grid-template-columns: minmax(0, 1fr);
  }
}

.practice-detail__avatar :deep(.v-avatar__initials) {
  color: var(--velo-text-primary);
}

.practice-detail__name {
  overflow-wrap: anywhere;
}

.practice-detail__facts {
  display: flex;
  flex-direction: column;
  margin: 0;
}

.practice-detail__fact {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-4);
  min-height: var(--velo-size-40);
  border-bottom: 1px solid var(--velo-border-light);
  font-size: var(--velo-fs-14);
}

.practice-detail__fact:last-child {
  border-bottom: 0;
}

.practice-detail__fact dt {
  color: var(--velo-text-secondary);
}

.practice-detail__fact dd {
  margin: 0;
  text-align: right;
  color: var(--velo-text-primary);
  overflow-wrap: anywhere;
}

.practice-detail__error {
  color: var(--velo-error-text);
}

/* The kind's select takes what the label leaves of the row. */
.practice-detail__fact--control {
  align-items: center;
  padding: var(--space-1) 0;
}

.practice-detail__fact--control dd {
  flex: 1;
  min-width: 0;
  text-align: start;
}

/* The select reads at the size of the row it sits in, not at the form size of
   the kit (18 px); the 44 px height stays, it is the tap target. */
.practice-detail__fact--control :deep(.v-select__field) {
  font-size: var(--velo-fs-14);
}

.practice-detail__note {
  margin: 0;
  padding: var(--space-3) var(--space-3) var(--space-2);
  font-size: var(--velo-fs-14);
  line-height: 1.45;
  color: var(--velo-text-secondary);
}

.practice-detail__rule {
  margin: 0;
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
}
</style>
