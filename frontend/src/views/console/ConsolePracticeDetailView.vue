<!--
  VELO Frontend -- ConsolePracticeDetailView (FE-262, slice 3)

  One practice in the web console (route console-practices-detail): the
  figures of its booking (booked, attended, no-show, or booked and free for a
  practice still ahead), a tab with the participants, a tab with the
  attendance of its meetings, and the practice's own data and the payment rule on the right.
  Once the server counts outcomes (BE-339), their tiles take the place of the
  booking figures of a finished practice and join them on one still ahead.

  Data: `GET /admin/practices/{id}` (practice + the roster: every booking,
  cancelled ones too, each with the outcome of its session once the system has
  decided it, BE-245) and, once the attendance tab is opened,
  `GET /admin/practices/{id}/attendance` (per-booking minutes and the
  rows of the service's report nobody was recognized in). Both are Colada queries
  (composables/queries/admin.ts). The API has no price and no reviews: the
  screen shows what the answers carry.

  A role that manages the practices edits, cancels or deletes a master's one
  here (FE-492, BE-398; PracticeActs, PracticeAdminEditForm), by the master's
  rules. That needs the practice's whole record and its real status, which the
  detail above lacks (api/adminPracticeActs.ts): once read, the badge names the
  status, and `?edit=1` puts the edit form in place of the card. Nobody acts on
  his own practice here (the server refuses): he does it as its master.

  A draft (FE-506, BE-404) is found on the "Drafts" tab of the list. The detail
  gives it a status by time, as if it were published (upcoming or past); only
  the record says "draft", so a draft is not counted as a finished practice
  (no attendance figures, no reviews) and a way back leads to the drafts. The
  record is a read, so every role reads it, for the status; only a role that
  manages the practices gets the acts.

  The participants tab is PracticeRosterCard (FE-358): the status of each
  booking, or, where the outcomes are decided, the client, the outcome and the
  cancellation, a filter by whether the session is charged for, and an
  administrator's correction of an outcome
  (`PATCH /admin/bookings/{id}/outcome`). The counts, the billable mark, the
  company and the late-cancel threshold come from the answer as they are.

  A demo build also has what api/adminPracticeExtras.ts proposes (FE-370): for a
  role that may see money the price among the practice's data, and a "reviews"
  tab on a finished practice. A role that only views the practices cannot
  correct an outcome, and the title says so.

  An event for a company (FE-388, BE-323): for a practice of a kind billed per
  event an admin who may see money gets the card of its terms under "About" --
  the company's price of the whole event and the psychologist's rate for it
  (PracticeEventTermsCard); the server says whether the practice is one now.

  The service kind (FE-396, BE-318): "About" names the practice's kind, and a role
  that manages the practices changes it from the active kinds of the catalog
  (`PATCH /admin/practices/{id}/service-kind`); with no active kind there is
  nothing to choose and the line shows the kind the practice holds, if any. The
  roster card shows, under an outcome, the kind that outcome snapshotted (it can
  differ from the practice's kind); the screen gives it the name of a kind.

  The late changes (FE-519, BE-319): a booked practice its master cancelled or
  moved past the deadline has a card under "About" with who did it, when and the
  reason (PracticeLateChangesCard); with none there is no card.
-->

<template>
  <ConsolePage
    :title="practice?.title ?? t('console.modules.practices')"
    :crumbs="t('console.groups.content')"
    testid="console-practice-detail"
  >
    <template v-if="practice" #title-extra>
      <ConsoleBadge :tone="stateBadge.tone" data-testid="practice-state">{{
        stateBadge.label
      }}</ConsoleBadge>
      <ConsoleBadge v-if="reviewsOpen" tone="warning" data-testid="practice-demo-badge">{{
        t('console.finance.demo.badge')
      }}</ConsoleBadge>
      <ConsoleBadge v-if="outcomesOpen && !manages('practices')" data-testid="practice-view-only">{{
        t('console.practices.viewOnly')
      }}</ConsoleBadge>
    </template>
    <template #actions>
      <PracticeActs
        v-if="practice && record && actable && !editing"
        v-model:removing="removing"
        :record="record"
        :opening="opening"
        @edit="openEdit"
        @deleted="backToList"
      />
      <VButton
        v-else-if="practice && recordFailed && manages('practices')"
        variant="outline"
        size="sm"
        data-testid="practice-acts-retry"
        @click="retryRecord"
        >{{ t('console.practices.detail.acts.retry') }}</VButton
      >
      <VButton variant="outline" size="sm" data-testid="practice-back" @click="backToList">{{
        t('console.practices.detail.back')
      }}</VButton>
    </template>
    <template v-if="practice && !editing" #tabs>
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

    <PracticeAdminEditForm
      v-else-if="practice && record && editing"
      :record="record"
      :roster="roster"
      @close="closeEdit"
    />

    <div
      v-else-if="practice"
      class="practice-detail"
      :class="{ 'practice-detail--outcomes': outcomesOpen }"
    >
      <div class="practice-detail__main">
        <p v-if="ownPractice" class="practice-detail__note" data-testid="practice-own">
          {{ t('console.practices.detail.acts.ownPractice') }}
        </p>

        <div v-if="showBookingStats" class="practice-detail__stats">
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
          <!-- A cancelled practice has no seat to offer. -->
          <ConsoleStat
            v-else-if="record?.status !== 'cancelled'"
            :label="t('console.practices.detail.stats.free')"
            :value="freeSeats"
          />
        </div>

        <div v-if="outcomeTiles.length" class="practice-detail__stats" data-testid="outcome-counts">
          <ConsoleStat
            v-for="tile in outcomeTiles"
            :key="tile.id"
            :label="tile.label"
            :value="tile.value"
            :tone="tile.tone"
          />
        </div>

        <PracticeRosterCard
          v-if="tab === 'participants'"
          :roster="practice.roster"
          :kind-name="kindName"
          :timezone="practice.timezone"
          :company-event="practice.company_event"
        />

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
          <ConsoleLoading
            v-if="!attendance && !attendanceFailed"
            data-testid="attendance-loading"
          />
          <ConsoleCard
            v-else-if="attendanceFailed"
            :title="t('console.practices.detail.meeting.title')"
          >
            <VEmptyState icon="warning" :title="t('console.practices.detail.meeting.loadFailed')">
              <VButton size="sm" variant="outline" @click="retryAttendance">{{
                t('common.retry')
              }}</VButton>
            </VEmptyState>
          </ConsoleCard>
          <template v-else-if="attendance">
            <ConsoleCard :title="t('console.practices.detail.meeting.title')">
              <dl class="practice-detail__facts">
                <!-- Every meeting the practice had; one moved to another service has two. -->
                <div v-for="m in meetings" :key="m.key" class="practice-detail__fact">
                  <dt>{{ t('console.practices.detail.meeting.meetingStatus') }}</dt>
                  <dd>
                    <ConsoleBadge :tone="m.tone" data-testid="meeting-status">{{
                      m.label
                    }}</ConsoleBadge>
                    <!-- The service's name in the passport, as the admin wrote it. -->
                    <span v-if="m.service" data-testid="meeting-service">{{ m.service }}</span>
                  </dd>
                </div>
                <div class="practice-detail__fact">
                  <dt>{{ t('console.practices.detail.meeting.report') }}</dt>
                  <dd>
                    <ConsoleBadge :tone="attendance.report_ingested ? 'success' : 'muted'">{{
                      attendance.report_ingested
                        ? t('console.practices.detail.meeting.reportReady')
                        : t('console.practices.detail.meeting.reportWaiting')
                    }}</ConsoleBadge>
                  </dd>
                </div>
                <div class="practice-detail__fact">
                  <dt>{{ t('console.practices.detail.meeting.unmatched') }}</dt>
                  <dd>
                    <ConsoleBadge
                      :tone="attendance.unmatched_count > 0 ? 'warning' : 'muted'"
                      data-testid="attendance-unmatched-count"
                      >{{ attendance.unmatched_count }}</ConsoleBadge
                    >
                  </dd>
                </div>
                <!-- Raw text the service's connector recorded, English. -->
                <template v-for="m in meetings" :key="m.key">
                  <div v-if="m.error" class="practice-detail__fact">
                    <dt>{{ t('console.practices.detail.meeting.lastError') }}</dt>
                    <dd class="practice-detail__error" data-testid="meeting-last-error">
                      {{ m.error }}
                    </dd>
                  </div>
                </template>
              </dl>
            </ConsoleCard>

            <ConsoleCard :title="t('console.practices.detail.meeting.bookingsTitle')" flush>
              <ConsoleTable
                :columns="attendanceColumns"
                :rows="attendanceBookings"
                row-key="booking_id"
                :label="t('console.practices.detail.meeting.bookingsLabel')"
              >
                <template #cell-status="{ row }">
                  <BookingStatusBadge :status="row.status" />
                </template>
                <template #cell-minutes_present="{ row }">
                  {{ row.minutes_present === null ? '—' : minutes(row.minutes_present) }}
                </template>
                <template #cell-attendance_decided_via="{ row }">
                  {{ decidedViaLabel(row.attendance_decided_via) }}
                </template>
                <template #empty>{{
                  t('console.practices.detail.meeting.bookingsEmpty')
                }}</template>
              </ConsoleTable>
            </ConsoleCard>

            <ConsoleCard
              v-if="unmatched.length > 0"
              :title="t('console.practices.detail.meeting.unmatchedTitle')"
              flush
            >
              <ConsoleTable
                :columns="unmatchedColumns"
                :rows="unmatched"
                row-key="presence_id"
                :label="t('console.practices.detail.meeting.unmatchedLabel')"
              >
                <template #cell-contact_email="{ row }">
                  {{ row.contact_email ?? t('console.practices.detail.meeting.unknownEmail') }}
                </template>
                <template #cell-joined_at="{ row }">{{ whenOrDash(row.joined_at) }}</template>
                <template #cell-left_at="{ row }">{{ whenOrDash(row.left_at) }}</template>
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
      </div>

      <aside class="practice-detail__side">
        <ConsoleCard :title="t('console.practices.detail.about.title')">
          <!-- The price below is invented. -->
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
            <div v-if="extras && extras.facts.price !== null" class="practice-detail__fact">
              <dt>{{ t('console.practices.detail.about.price') }}</dt>
              <dd data-testid="about-price">{{ extras.facts.price }}</dd>
            </div>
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

        <PracticeLateChangesCard
          v-if="practice.late_changes.length > 0"
          :changes="practice.late_changes"
          :timezone="practice.timezone"
        />

        <PracticePaymentRuleCard
          :threshold-hours="practice.late_cancel_threshold_hours"
          :company-event="practice.company_event"
        />

        <PracticeEventTermsCard v-if="mayBeEvent" :practice-id="practiceId" />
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
import { VButton, VEmptyState, VSegment, VSelect } from '@/components/ui'
import type { SegmentOption } from '@/components/ui'
import ConsoleCard from '@/components/console/ConsoleCard.vue'
import ConsolePage from '@/components/console/ConsolePage.vue'
import ConsoleTable, { type ConsoleTableColumn } from '@/components/console/ConsoleTable.vue'
import BookingStatusBadge from '@/components/console/content/BookingStatusBadge.vue'
import ConsoleBadge from '@/components/console/ConsoleBadge.vue'
import ConsoleLoading from '@/components/console/ConsoleLoading.vue'
import ConsoleStat from '@/components/console/content/ConsoleStat.vue'
import { usePracticeExtras } from '@/components/console/content/usePracticeExtras'
import PracticeRosterCard from '@/components/console/content/PracticeRosterCard.vue'
import PracticeLateChangesCard from '@/components/console/content/PracticeLateChangesCard.vue'
import PracticePaymentRuleCard from '@/components/console/content/PracticePaymentRuleCard.vue'
import PracticeEventTermsCard from '@/components/console/content/PracticeEventTermsCard.vue'
import PracticeActs from '@/components/console/content/PracticeActs.vue'
import PracticeAdminEditForm from '@/components/console/content/PracticeAdminEditForm.vue'
import { useConsoleAccess } from '@/composables/console/useConsoleAccess'
import { useUrlSelection } from '@/composables/console/useUrlSelection'
import { ApiResponseError } from '@/api/client'
import { useConsoleWidth } from '@/composables/useConsoleWidth'
import {
  adminPracticeAttendanceQuery,
  adminPracticeQuery,
  adminPracticeRecordQuery,
  adminServiceKindsQuery,
  onFailedRequest,
  useAdminMutation,
} from '@/composables/queries/admin'
import { setPracticeServiceKind } from '@/api/serviceKinds'
import { screenQueryState } from '@/composables/queries/screenState'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'
import { useAuthStore } from '@/stores/auth'
import { formatWhen } from '@/utils/console/date'
import { CONSOLE_BASE } from '@/utils/console/modules'
import { labelOrRaw } from '@/utils/console/labelOrRaw'
import {
  SESSION_OUTCOMES,
  rosterHasOutcomes,
  type SessionOutcome,
} from '@/utils/console/sessionOutcome'
import type { ConsoleTone } from '@/utils/console/tone'
import { formatCount } from '@/utils/format'
import { useDirectionName } from '@/components/console/content/useDirectionName'
import { MEETING_TONES, isMeetingStatus } from '@/utils/meetingStatus'

/** The colour of each outcome's count on its tile. */
const TILE_TONES = {
  attended: 'good',
  late_cancel: 'warn',
  no_show: 'bad',
  not_billable: 'muted',
} as const satisfies Record<SessionOutcome, string>

/** The practices list, with or without its query: where a way back may lead. */
const LIST_PATH = new RegExp(`^${CONSOLE_BASE}/practices(\\?|$)`)

const route = useRoute()
const router = useRouter()
const toast = useToast()
const directionName = useDirectionName()
const practiceId = routeParam(route, 'id')
const { manages, maySeeMoney } = useConsoleAccess()

type Tab = 'participants' | 'attendance' | 'reviews'
const tab = ref<Tab>('participants')

// Set while a draft is being deleted: a practice that is going is not read again.
const removing = ref(false)
const practiceQuery = useQuery(() => ({
  ...adminPracticeQuery(practiceId),
  enabled: !removing.value,
}))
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

// The attendance is loaded when its tab is opened and stays cached after.
const attendanceQuery = useQuery(() => ({
  ...adminPracticeAttendanceQuery(practiceId),
  enabled: tab.value === 'attendance',
}))
const attendance = computed(() => attendanceQuery.data.value ?? null)
const { failed: attendanceFailed } = screenQueryState(attendanceQuery)

onFailedRequest(practiceQuery, (e) => {
  if (practiceQuery.data.value !== undefined)
    toast.error(extractApiError(e, t('console.practices.detail.loadFailed')))
})

// A failed refetch over attendance shown (a return to the app) is told too.
onFailedRequest(attendanceQuery, (e) => {
  if (attendanceQuery.data.value !== undefined)
    toast.error(extractApiError(e, t('console.practices.detail.meeting.loadFailed')))
})

function retry(): void {
  void practiceQuery.refetch()
}
function retryAttendance(): void {
  void attendanceQuery.refetch()
}

/** A number of minutes with the shared unit word. */
function minutes(n: number): string {
  return `${n} ${t('common.duration.min')}`
}

// -- Edit, cancel, delete (FE-492) --------------------------------------------
// The record is what the acts and the real status need. It is a read (BE-404),
// so every role reads it for the status; the acts are for a role that manages
// the practices (`actable`).
const recordQuery = useQuery(() => ({
  ...adminPracticeRecordQuery(practiceId),
  enabled: !removing.value,
}))
const record = computed(() => recordQuery.data.value ?? null)
// The detail's status is by time, a draft's too: the record's one tells a draft,
// which has not happened, past or not.
const isDraft = computed(() => record.value?.status === 'draft')
const isPast = computed(() => practice.value?.status === 'past' && !isDraft.value)
const { failed: recordFailed } = screenQueryState(recordQuery)
// Told only over a card shown: a practice that is not there is said by the card.
onFailedRequest(recordQuery, (e) => {
  if (practice.value !== null)
    toast.error(extractApiError(e, t('console.practices.detail.loadFailed')))
})
function retryRecord(): void {
  void recordQuery.refetch()
}

const authStore = useAuthStore()
const ownPractice = computed(
  () => record.value !== null && record.value.master_id === authStore.user?.id,
)
// The master's own acts by status; a finished or cancelled practice has none.
// A role that only views the practices has none either.
const actable = computed(() => {
  const status = record.value?.status
  return (
    manages('practices') &&
    !ownPractice.value &&
    (status === 'draft' || status === 'scheduled' || status === 'live')
  )
})

// What the badge names: the real status once the record is read, else the
// detail's own word (upcoming or past).
const stateBadge = computed<{ label: string; tone: ConsoleTone }>(() => {
  const status = record.value?.status
  if (status === 'cancelled')
    return { label: t('console.practices.detail.state.cancelled'), tone: 'error' }
  if (status === 'draft')
    return { label: t('console.practices.detail.state.draft'), tone: 'warning' }
  if (status === 'live') return { label: t('console.practices.detail.state.live'), tone: 'success' }
  return isPast.value
    ? { label: t('console.practices.detail.state.past'), tone: 'muted' }
    : { label: t('console.practices.detail.state.upcoming'), tone: 'info' }
})

const editChoice = useUrlSelection('edit')
const editing = computed(() => actable.value && editChoice.urlId.value !== null)
const opening = ref(false)
/**
 * Read the record again before the form takes it: it may have sat for a while.
 * A failed read opens nothing: `refetch` does not throw, and the failure is told
 * by the record's own toast above.
 */
async function openEdit(): Promise<void> {
  if (opening.value) return
  opening.value = true
  try {
    const read = await recordQuery.refetch()
    if (read.status === 'success' && actable.value) editChoice.select('1')
  } finally {
    opening.value = false
  }
}
function closeEdit(): void {
  editChoice.clear()
}

// The participants tab shows an outcome column once the system has decided any
// outcome of the practice; a role that only views the practices is told then.
const outcomesOpen = computed(
  () => tab.value === 'participants' && rosterHasOutcomes(practice.value?.roster ?? []),
)
// The price and reviews; null in a build with no source of them.
const extras = usePracticeExtras(practiceId, () => isPast.value)
// The "about" card says "demo data" only while an invented fact is on it.
const inventedFacts = computed(() => !!extras && extras.facts.price !== null)
const reviewsOpen = computed(() => !!extras?.reviews.shown && tab.value === 'reviews')

// The outcomes counted by the server: null while none is decided.
const counts = computed(() => practice.value?.outcome_counts ?? null)
/** One tile of a counted outcome, or of the billable bookings. */
interface OutcomeTile {
  id: SessionOutcome | 'billable'
  label: string
  value: number
  tone: 'neutral' | 'good' | 'warn' | 'bad' | 'muted'
}
const outcomeTiles = computed<OutcomeTile[]>(() => {
  const known = counts.value
  if (!known) return []
  const tiles: OutcomeTile[] = SESSION_OUTCOMES.map((id) => ({
    id,
    label: t(`console.practices.detail.outcomes.value.${id}`),
    value: known[id],
    tone: TILE_TONES[id],
  }))
  // An event for a company is billed whole: the server counts no billable bookings.
  if (known.billable !== null)
    tiles.push({
      id: 'billable',
      label: t('console.practices.detail.outcomes.stats.billable'),
      value: known.billable,
      tone: 'neutral',
    })
  return tiles
})
// A finished practice with outcomes shows them instead of the booking figures;
// one still ahead keeps its booked and free seats.
const showBookingStats = computed(() => !isPast.value || counts.value === null)

const roster = computed(() => practice.value?.roster ?? [])
const noShowCount = computed(() => roster.value.filter((r) => r.status === 'no_show').length)
const freeSeats = computed<string | number>(() => {
  const p = practice.value
  return p?.capacity == null ? '∞' : Math.max(0, p.capacity - p.booked)
})

const tabOptions = computed<SegmentOption[]>(() => [
  {
    value: 'participants',
    // Every booking of the roster, cancelled ones too: the rows of the tab.
    label: `${t('console.practices.detail.tabs.participants')} · ${formatCount(roster.value.length)}`,
  },
  // The attendance is the calls' own: without the option there is no tab.
  ...(isOptionEnabled('stream')
    ? [{ value: 'attendance', label: t('console.practices.detail.tabs.meeting') }]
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

// An event for a company is a practice of a kind billed per event (BE-323). With
// the catalog failed the server is asked anyway: its answer says.
const mayBeEvent = computed(() => {
  const value = practice.value?.service_kind
  if (!value || !maySeeMoney()) return false
  if (kindsQuery.data.value === undefined) return kindsQuery.error.value != null
  return kindCatalog.value.some((k) => k.value === value && k.billed_per_event)
})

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

/** One line per meeting; a practice that never asked for one has a line too. */
const meetings = computed<
  { key: number; label: string; tone: ConsoleTone; service: string | null; error: string | null }[]
>(() => {
  const all = attendance.value?.meetings ?? []
  if (all.length === 0) {
    const label = t('console.practices.detail.meeting.status.none')
    return [{ key: 0, label, tone: 'muted', service: null, error: null }]
  }
  return all.map((m) => ({
    key: m.generation,
    label: labelOrRaw(m.status, isMeetingStatus, (known) =>
      t(`console.practices.detail.meeting.status.${known}`),
    ),
    tone: isMeetingStatus(m.status) ? MEETING_TONES[m.status] : 'muted',
    service: m.connection,
    error: m.last_sync_error,
  }))
})

const attendanceBookings = computed(() => (attendance.value?.bookings ?? []).map((b) => ({ ...b })))
const unmatched = computed(() => (attendance.value?.unmatched ?? []).map((u) => ({ ...u })))

// Under 1400 px the main column is too narrow for every column of it: the
// mechanism that decided a booking, and the leave time of a stray row, go.
const { medium } = useConsoleWidth()

const attendanceColumns = computed<ConsoleTableColumn[]>(() => [
  { key: 'user_name', label: t('console.practices.detail.meeting.columns.name') },
  { key: 'status', label: t('console.practices.detail.meeting.columns.status'), width: 150 },
  {
    key: 'minutes_present',
    label: t('console.practices.detail.meeting.columns.minutes'),
    width: 130,
  },
  ...(medium.value
    ? []
    : [
        {
          key: 'attendance_decided_via',
          label: t('console.practices.detail.meeting.columns.via'),
          width: 200,
        },
      ]),
])

const unmatchedColumns = computed<ConsoleTableColumn[]>(() => [
  { key: 'contact_email', label: t('console.practices.detail.meeting.unmatchedColumns.email') },
  {
    key: 'joined_at',
    label: t('console.practices.detail.meeting.unmatchedColumns.joined'),
    width: 180,
  },
  ...(medium.value
    ? []
    : [
        {
          key: 'left_at',
          label: t('console.practices.detail.meeting.unmatchedColumns.left'),
          width: 180,
        },
      ]),
  {
    key: 'duration_seconds',
    label: t('console.practices.detail.meeting.unmatchedColumns.duration'),
    width: 100,
  },
])

type DecidedVia = 'service_report' | 'legacy_proxy'

function isDecidedVia(via: string): via is DecidedVia {
  return via === 'service_report' || via === 'legacy_proxy'
}

// Null: nothing decided the booking yet; an unknown mechanism is shown as it came.
function decidedViaLabel(via: string | null): string {
  if (via === null) return '—'
  return labelOrRaw(via, isDecidedVia, (known) =>
    t(`console.practices.detail.meeting.via.${known}`),
  )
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
    query: { scope: isDraft.value ? 'draft' : isPast.value ? 'past' : 'upcoming' },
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

.practice-detail__note {
  margin: 0;
  font-size: var(--velo-fs-14);
  color: var(--velo-text-on-bg-muted);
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
</style>
