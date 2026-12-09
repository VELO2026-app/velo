<!--
  VELO Frontend -- PracticeRosterCard (FE-358)

  The participants of a practice with the status of each booking, cancelled
  ones included (BE-245), and, once the system has decided them, the outcome of
  each session: held, late cancellation, no-show, or not billable. An outcome an
  administrator corrected says so and gives the reason. An administrator
  corrects an outcome with a reason; a role that only views the practices
  (FE-370) has no such button, and a booking with no outcome yet has none
  either: the backend refuses to decide in the system's place.

  The outcome, who decided it and why come from the practice answer as they
  are (`GET /admin/practices/{id}`): the card shows them and works out nothing.
  Not in that answer, so not here: whether the session is charged for, a
  company or a private client, and the counts.

  The service kind (FE-396, BE-318): an outcome carries the kind of service the
  practice had when the outcome was decided. It is shown under the outcome, by the
  name the screen gives it (`kindName`), and a note says it is a snapshot: the
  practice's kind can be changed later.
-->

<template>
  <div class="roster" :class="{ 'roster--outcomes': showOutcomes }" data-testid="practice-roster">
    <ConsoleCard :title="t('console.practices.detail.participants.title')" flush>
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
          <span class="roster__name">{{ row.name }}</span>
        </template>
        <template #cell-status="{ row }">
          <BookingStatusBadge :status="row.status" />
        </template>
        <template #cell-outcome="{ row }">
          <span v-if="row.outcome == null" class="roster__none">—</span>
          <span v-else class="roster__stack">
            <ConsoleBadge :tone="outcomeTone(row.outcome)" data-testid="outcome-badge">{{
              outcomeLabel(row.outcome)
            }}</ConsoleBadge>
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
          </span>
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
        <template #empty>{{ t('console.practices.detail.participants.empty') }}</template>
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
import { VAvatar } from '@/components/ui'
import { IconPen } from '@/components/icons'
import ConsoleBadge from '@/components/console/ConsoleBadge.vue'
import ConsoleCard from '@/components/console/ConsoleCard.vue'
import ConsoleTable, { type ConsoleTableColumn } from '@/components/console/ConsoleTable.vue'
import BookingStatusBadge from '@/components/console/content/BookingStatusBadge.vue'
import OutcomeCorrectionModal from '@/components/console/content/OutcomeCorrectionModal.vue'
import { correctBookingOutcome } from '@/api/admin'
import type { AdminRosterEntry, CorrectOutcomeRequest } from '@/api/types'
import { useConsoleAccess } from '@/composables/console/useConsoleAccess'
import { useAdminMutation } from '@/composables/queries/admin'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'
import { labelOrRaw } from '@/utils/console/labelOrRaw'
import { OUTCOME_TONES, isSessionOutcome, rosterHasOutcomes } from '@/utils/console/sessionOutcome'
import type { ConsoleTone } from '@/utils/console/tone'

const props = defineProps<{
  /** The bookings of the practice, as `GET /admin/practices/{id}` sends them. */
  roster: AdminRosterEntry[]
  /** The name of a service kind, from the catalog the screen has read. */
  kindName: (value: string) => string
}>()

const toast = useToast()
const { manages } = useConsoleAccess()
const canCorrect = computed(() => manages('practices'))

// Spread: ConsoleTable rows are plain records, the entries are interfaces.
const rows = computed(() => props.roster.map((entry) => ({ ...entry })))

// A practice with no outcome decided has no outcome column: it would be empty.
const showOutcomes = computed(() => rosterHasOutcomes(props.roster))

// The note on the snapshot only where an outcome shows one: an instance with no
// service kinds has none, and a note about nothing would say nothing.
const showSnapshotNote = computed(() => props.roster.some((entry) => !!entry.outcome_service_kind))

// Without outcomes the table is the one the practice card always had (the
// status column is 180 px wide). With them the status and outcome columns are
// narrower, so that a long name keeps a line of its own at 744 px.
const columns = computed<ConsoleTableColumn[]>(() => [
  { key: 'name', label: t('console.practices.detail.participants.name') },
  {
    key: 'status',
    label: t('console.practices.detail.participants.status'),
    width: showOutcomes.value ? 140 : 180,
  },
  ...(showOutcomes.value
    ? [{ key: 'outcome', label: t('console.practices.detail.outcomes.column'), width: 200 }]
    : []),
  // No header text: each button names its participant.
  ...(showOutcomes.value && canCorrect.value
    ? [{ key: 'actions', label: '', width: 36, align: 'end' as const }]
    : []),
])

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
    toast.error(extractApiError(e, t('console.practices.detail.outcomes.saveFailed')))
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

/* With the outcome column the row has more cells to keep apart; without it the
   table is the one the practice card always had. */
.roster--outcomes :deep(.console-table__row) {
  gap: var(--space-3);
}

.roster__avatar :deep(.v-avatar__initials) {
  color: var(--velo-text-primary);
}

.roster__name {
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
