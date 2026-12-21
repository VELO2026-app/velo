<!--
  VELO Frontend -- PracticeRosterCard (FE-358)

  The participants of a practice, cancelled bookings included (BE-245). While
  no outcome is decided the table is who booked and the status of each booking,
  with the time of a cancellation under it (FE-271).
  Once the system has decided any, it is who booked, the client (a company or a
  private person), the outcome of the session -- held, late cancellation,
  no-show, not billable -- and when a cancelled booking was cancelled, and it
  can be narrowed to the sessions that are charged for or the ones that are not
  (BE-339). A booking still without an outcome shows its status in that column.
  An outcome an administrator corrected says so and gives the reason. An
  administrator corrects an outcome with a reason; a role that only views the
  practices (FE-370) has no such button, and a booking with no outcome yet has
  none either: the backend refuses to decide in the system's place.

  The outcome, who decided it and why, the client, the billable mark, the time
  of a cancellation and the Telegram name come from the practice answer as they
  are (`GET /admin/practices/{id}`): the card works nothing out. An event for a
  company is paid as a whole (BE-323): its bookings carry no billable mark, so
  there is nothing to show or to narrow by.

  The service kind (FE-396, BE-318): an outcome carries the kind of service the
  practice had when the outcome was decided. It is shown under the outcome, by the
  name the screen gives it (`kindName`), and a note says it is a snapshot: the
  practice's kind can be changed later.
-->

<template>
  <div class="roster" :class="{ 'roster--outcomes': showOutcomes }" data-testid="practice-roster">
    <ConsoleCard :title="t('console.practices.detail.participants.title')" flush>
      <template v-if="showFilter" #header-right>
        <VSegment
          v-model="billing"
          compact
          :options="billingOptions"
          :aria-label="t('console.practices.detail.outcomes.filter.label')"
        />
      </template>
      <ConsoleTable
        :columns="columns"
        :rows="rows"
        row-key="booking_id"
        :label="t('console.practices.detail.participants.label')"
      >
        <template #cell-name="{ row }">
          <VAvatar
            class="roster__avatar"
            :name="row.name"
            :url="row.avatar_url ?? undefined"
            size="sm"
          />
          <span class="roster__who">
            <span class="roster__name">{{ row.name }}</span>
            <span v-if="row.telegram_username" class="roster__sub" data-testid="roster-telegram"
              >@{{ row.telegram_username }}</span
            >
          </span>
        </template>
        <template #cell-status="{ row }">
          <span class="roster__stack">
            <BookingStatusBadge :status="row.status" />
            <span v-if="row.cancelled_at" class="roster__sub" data-testid="roster-cancel">{{
              t('console.practices.detail.outcomes.cancelledOn', {
                when: formatWhen(row.cancelled_at, timezone),
              })
            }}</span>
          </span>
        </template>
        <template #cell-client="{ row }">
          <span v-if="row.segment == null" class="roster__none">—</span>
          <span v-else class="roster__stack" data-testid="roster-client">
            <span class="roster__client">{{ clientName(row.segment, row.company_name) }}</span>
            <span class="roster__sub">{{
              t(`console.practices.detail.outcomes.segment.${row.segment}`)
            }}</span>
          </span>
        </template>
        <template #cell-outcome="{ row }">
          <span class="roster__stack">
            <template v-if="row.outcome == null">
              <BookingStatusBadge :status="row.status" />
              <span class="roster__sub" data-testid="outcome-undecided">{{
                t('console.practices.detail.outcomes.undecided')
              }}</span>
            </template>
            <template v-else>
              <ConsoleBadge :tone="outcomeTone(row.outcome)" data-testid="outcome-badge">{{
                outcomeLabel(row.outcome)
              }}</ConsoleBadge>
              <!-- Not charged for is what the outcome "not billable" already says. -->
              <span
                v-if="row.billable === true"
                class="roster__sub"
                data-testid="outcome-billable"
                >{{ t('console.practices.detail.outcomes.billableMark') }}</span
              >
              <span
                v-if="row.outcome_decided_by === 'admin'"
                class="roster__sub"
                data-testid="outcome-override"
                >{{ overrideText(row.outcome_reason) }}</span
              >
              <span
                v-if="row.outcome_service_kind"
                class="roster__sub"
                data-testid="roster-service-kind"
                >{{
                  t('console.practices.detail.participants.snapshotKind', {
                    name: kindName(row.outcome_service_kind),
                  })
                }}</span
              >
            </template>
            <!-- A folded menu leaves no room for the column: it sits under the outcome. -->
            <span v-if="narrow && row.cancelled_at" class="roster__sub" data-testid="roster-cancel">
              {{
                t('console.practices.detail.outcomes.cancelledOn', {
                  when: formatWhen(row.cancelled_at, timezone),
                })
              }}
            </span>
          </span>
        </template>
        <template #cell-cancel="{ row }">
          <span v-if="!row.cancelled_at" class="roster__none">—</span>
          <span v-else data-testid="roster-cancel">{{
            formatWhen(row.cancelled_at, timezone)
          }}</span>
        </template>
        <template #cell-actions="{ row }">
          <button
            v-if="row.outcome != null"
            type="button"
            class="roster__edit"
            :aria-label="t('console.practices.detail.outcomes.edit', { name: row.name })"
            @click="editing = row"
          >
            <IconPen :size="18" aria-hidden="true" />
          </button>
        </template>
        <template #empty>{{ emptyText }}</template>
      </ConsoleTable>
      <p v-if="showSnapshotNote" class="roster__note" data-testid="roster-snapshot-note">
        {{ t('console.practices.detail.participants.snapshotNote') }}
      </p>
    </ConsoleCard>

    <OutcomeCorrectionModal
      :entry="canCorrect ? editing : null"
      :loading="saving"
      @submit="save"
      @close="editing = null"
    />
  </div>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed, ref } from 'vue'
import { VAvatar, VSegment } from '@/components/ui'
import type { SegmentOption } from '@/components/ui'
import { IconPen } from '@/components/icons'
import ConsoleBadge from '@/components/console/ConsoleBadge.vue'
import ConsoleCard from '@/components/console/ConsoleCard.vue'
import ConsoleTable, { type ConsoleTableColumn } from '@/components/console/ConsoleTable.vue'
import BookingStatusBadge from '@/components/console/content/BookingStatusBadge.vue'
import OutcomeCorrectionModal from '@/components/console/content/OutcomeCorrectionModal.vue'
import { correctBookingOutcome } from '@/api/admin'
import { ApiResponseError } from '@/api/client'
import type { AdminRosterEntry, CorrectOutcomeRequest } from '@/api/types'
import { useConsoleAccess } from '@/composables/console/useConsoleAccess'
import { useAdminMutation } from '@/composables/queries/admin'
import { extractApiError } from '@/composables/useApiError'
import { useConsoleWidth } from '@/composables/useConsoleWidth'
import { useToast } from '@/composables/useToast'
import { formatWhen } from '@/utils/console/date'
import { labelOrRaw } from '@/utils/console/labelOrRaw'
import { OUTCOME_TONES, isSessionOutcome, rosterHasOutcomes } from '@/utils/console/sessionOutcome'
import type { ConsoleTone } from '@/utils/console/tone'

const props = defineProps<{
  /** The bookings of the practice, as `GET /admin/practices/{id}` sends them. */
  roster: AdminRosterEntry[]
  /** The name of a service kind, from the catalog the screen has read. */
  kindName: (value: string) => string
  /** The practice's time zone, for the time of a cancellation. */
  timezone: string
  /** The practice is an event for a company now: its bookings carry no billable mark. */
  companyEvent: boolean
}>()

const toast = useToast()
const { manages } = useConsoleAccess()
const canCorrect = computed(() => manages('practices'))
const { narrow } = useConsoleWidth()

// A practice with no outcome decided has no columns of outcomes: they would be empty.
const showOutcomes = computed(() => rosterHasOutcomes(props.roster))

type Billing = 'all' | 'billable' | 'free'
const billing = ref<Billing>('all')
// Offered where a booking can be charged for at all: not before an outcome, not
// on an event for a company. Without the control nothing is narrowed.
const showFilter = computed(() => showOutcomes.value && !props.companyEvent)
const billingOptions = computed<SegmentOption[]>(() =>
  (['all', 'billable', 'free'] as const).map((value) => ({
    value,
    label: t(`console.practices.detail.outcomes.filter.${value}`),
  })),
)

// Spread: ConsoleTable rows are plain records, the entries are interfaces.
const rows = computed(() => {
  const wanted = showFilter.value ? billing.value : 'all'
  return props.roster
    .filter((entry) => wanted === 'all' || entry.billable === (wanted === 'billable'))
    .map((entry) => ({ ...entry }))
})
const emptyText = computed(() =>
  props.roster.length === 0
    ? t('console.practices.detail.participants.empty')
    : t('console.practices.detail.outcomes.filter.empty'),
)

// The note on the snapshot only where an outcome shows one: an instance with no
// service kinds has none, and a note about nothing would say nothing.
const showSnapshotNote = computed(() => props.roster.some((entry) => !!entry.outcome_service_kind))

// Without outcomes the table is who booked and the booking's status. With them
// the outcome says what became of the booking, so the status gives its place to
// the client and the cancellation; under 1200 px the cancellation folds under
// the outcome, so that a name keeps a line of its own at 744 px.
const columns = computed<ConsoleTableColumn[]>(() => {
  const name = { key: 'name', label: t('console.practices.detail.participants.name') }
  if (!showOutcomes.value)
    return [
      name,
      { key: 'status', label: t('console.practices.detail.participants.status'), width: 180 },
    ]
  return [
    name,
    { key: 'client', label: t('console.practices.detail.outcomes.columns.client'), width: 112 },
    { key: 'outcome', label: t('console.practices.detail.outcomes.column'), width: 168 },
    ...(narrow.value
      ? []
      : [
          {
            key: 'cancel',
            label: t('console.practices.detail.outcomes.columns.cancel'),
            width: 128,
          },
        ]),
    // No header text: each button names its participant.
    ...(canCorrect.value ? [{ key: 'actions', label: '', width: 36, align: 'end' as const }] : []),
  ]
})

/** The company of a company's booking, else the word for who booked. */
function clientName(segment: 'b2b' | 'b2c', company: string | null): string {
  return company ?? t(`console.practices.detail.outcomes.client.${segment}`)
}

/** The word of an outcome the screen knows, else the outcome as it came. */
function outcomeLabel(outcome: string): string {
  return labelOrRaw(outcome, isSessionOutcome, (known) =>
    t(`console.practices.detail.outcomes.value.${known}`),
  )
}

function outcomeTone(outcome: string): ConsoleTone {
  return isSessionOutcome(outcome) ? OUTCOME_TONES[outcome] : 'muted'
}

/** "Corrected by an administrator: <reason>"; the reason is the administrator's own words. */
function overrideText(reason: string | null): string {
  return reason
    ? t('console.practices.detail.outcomes.overridden', { reason })
    : t('console.practices.detail.outcomes.overriddenBare')
}

/** The words of a refusal the screen knows (BE-245, BE-336), else the general ones. */
function refusalText(e: unknown): string {
  const code = e instanceof ApiResponseError ? e.code : null
  if (code === 'outcome_money_refunded')
    return t('console.practices.detail.outcomes.refused.moneyRefunded')
  if (code === 'refund_exceeds_available')
    return t('console.practices.detail.outcomes.refused.exceedsAvailable')
  if (code === 'outcome_not_decided')
    return t('console.practices.detail.outcomes.refused.notDecided')
  return t('console.practices.detail.outcomes.saveFailed')
}

const editing = ref<AdminRosterEntry | null>(null)
const saving = ref(false)
const correct = useAdminMutation(
  'correctOutcome',
  ({ bookingId, correction }: { bookingId: string; correction: CorrectOutcomeRequest }) =>
    correctBookingOutcome(bookingId, correction),
)

async function save(correction: CorrectOutcomeRequest): Promise<void> {
  const entry = editing.value
  if (!entry || saving.value) return
  saving.value = true
  try {
    await correct.mutateAsync({ bookingId: entry.booking_id, correction })
    toast.success(t('console.practices.detail.outcomes.saved'))
    editing.value = null
  } catch (e) {
    // The window stays open with what the admin typed.
    toast.error(extractApiError(e, refusalText(e)))
  } finally {
    saving.value = false
  }
}
</script>

<style scoped>
.roster {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  min-width: 0;
}

/* With the outcome columns the row has more cells to keep apart. */
.roster--outcomes :deep(.console-table__row) {
  gap: var(--space-3);
}

.roster__avatar :deep(.v-avatar__initials) {
  color: var(--velo-text-primary);
}

.roster__who {
  display: flex;
  flex-direction: column;
  min-width: 0;
  padding: var(--space-2) 0;
}

.roster__name,
.roster__client {
  max-width: 100%;
  overflow-wrap: anywhere;
}

.roster__none {
  color: var(--velo-text-secondary);
}

.roster__stack {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-1);
  min-width: 0;
  padding: var(--space-2) 0;
}

.roster__sub {
  max-width: 100%;
  font-size: var(--velo-fs-12);
  color: var(--velo-text-secondary);
  overflow-wrap: anywhere;
}

.roster__note {
  margin: 0;
  padding: var(--space-3) var(--space-3) var(--space-2);
  font-size: var(--velo-fs-14);
  line-height: 1.45;
  color: var(--velo-text-secondary);
}

.roster__edit {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: var(--velo-size-36);
  height: var(--velo-size-36);
  border: 0;
  border-radius: var(--radius-full);
  background: transparent;
  color: var(--velo-primary);
  cursor: pointer;
}

.roster__edit:hover {
  background: var(--velo-bg-subtle);
}

.roster__edit:focus-visible {
  outline: 2px solid var(--velo-primary);
  outline-offset: 2px;
}
</style>
