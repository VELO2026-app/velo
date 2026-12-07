<!--
  VELO Frontend -- PracticeOutcomesPanel (FE-358)

  The participants of a finished practice with what became of each booking
  (Figma "Practice / card, participants / 1440"): the counts, then the table
  with the client (company or private), the outcome (the cancellation notice
  and a correction under it) and whether the session is charged for, filtered
  by that flag. An administrator corrects an outcome with a reason; a role that
  only views the practices (FE-370) has no such button.

  Everything arrives ready from the data layer (api/practiceOutcomes.ts); the
  panel only writes it. Only a demo build mounts it today.
-->

<template>
  <div class="outcomes" data-testid="practice-outcomes">
    <div class="outcomes__stats">
      <ConsoleStat
        v-for="tile in tiles"
        :key="tile.id"
        :label="tile.label"
        :value="tile.value"
        :tone="tile.tone"
      />
    </div>

    <ConsoleCard :title="t('console.practices.detail.participants.title')" flush>
      <template #header-right>
        <VSegment
          v-model="filter"
          compact
          :options="filterOptions"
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
          <PersonCell
            :name="row.name"
            :url="row.avatar_url"
            :sub="row.username ? `@${row.username}` : undefined"
          />
        </template>
        <template #cell-client="{ row }">
          <span class="outcomes__stack">
            <span class="outcomes__text">{{
              row.company_name ?? t(`console.practices.detail.outcomes.client.${row.segment}`)
            }}</span>
            <span class="outcomes__sub">{{ row.segment.toUpperCase() }}</span>
          </span>
        </template>
        <template #cell-outcome="{ row }">
          <span class="outcomes__stack">
            <ConsoleBadge :tone="TONES[row.outcome]">{{
              t(`console.practices.detail.outcomes.value.${row.outcome}`)
            }}</ConsoleBadge>
            <span v-if="row.cancel_notice_minutes !== null" class="outcomes__sub">{{
              notice(row.cancel_notice_minutes)
            }}</span>
            <span v-if="row.override" class="outcomes__sub" data-testid="outcome-override">{{
              overrideText(row.override)
            }}</span>
          </span>
        </template>
        <template #cell-billable="{ row }">{{
          row.billable
            ? t('console.practices.detail.outcomes.billable.yes')
            : t('console.practices.detail.outcomes.billable.no')
        }}</template>
        <template #cell-actions="{ row }">
          <button
            type="button"
            class="outcomes__edit"
            :aria-label="t('console.practices.detail.outcomes.edit', { name: row.name })"
            @click="editing = row"
          >
            <IconPen :size="18" aria-hidden="true" />
          </button>
        </template>
        <template #empty>{{ t('console.practices.detail.outcomes.empty') }}</template>
      </ConsoleTable>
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
import { VSegment } from '@/components/ui'
import type { SegmentOption } from '@/components/ui'
import { IconPen } from '@/components/icons'
import ConsoleBadge from '@/components/console/ConsoleBadge.vue'
import ConsoleCard from '@/components/console/ConsoleCard.vue'
import ConsoleTable, { type ConsoleTableColumn } from '@/components/console/ConsoleTable.vue'
import ConsoleStat from '@/components/console/content/ConsoleStat.vue'
import OutcomeCorrectionModal from '@/components/console/content/OutcomeCorrectionModal.vue'
import PersonCell from '@/components/console/people/PersonCell.vue'
import { useConsoleAccess } from '@/composables/console/useConsoleAccess'
import {
  setPracticeOutcome,
  type BookingOutcome,
  type OutcomeCorrection,
  type OutcomeOverride,
  type PracticeOutcomeEntry,
  type PracticeOutcomes,
} from '@/api/practiceOutcomes'
import { useAdminMutation } from '@/composables/queries/admin'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'
import { formatWhen } from '@/utils/console/date'
import type { ConsoleTone } from '@/utils/console/tone'

const props = defineProps<{
  /** The practice the outcomes belong to. */
  practiceId: string
  /** The practice's time zone, for the time of a correction. */
  timezone: string
  /** The bookings with their outcomes and counts. */
  outcomes: PracticeOutcomes
}>()

const TONES: Record<BookingOutcome, ConsoleTone> = {
  attended: 'success',
  late_cancel: 'warning',
  no_show: 'error',
  cancelled_in_time: 'muted',
}

const toast = useToast()
const { manages } = useConsoleAccess()
const canCorrect = computed(() => manages('practices'))

const tiles = computed(() => {
  const counts = props.outcomes.outcome_counts
  return (
    [
      ['attended', 'good'],
      ['late_cancel', 'warn'],
      ['no_show', 'bad'],
      ['cancelled_in_time', 'neutral'],
      ['billable', 'neutral'],
    ] as const
  ).map(([id, tone]) => ({
    id,
    tone,
    label: t(`console.practices.detail.outcomes.stats.${id}`),
    value: counts[id],
  }))
})

type Filter = 'all' | 'billable' | 'free'
const filter = ref<Filter>('all')
const filterOptions = computed<SegmentOption[]>(() =>
  (['all', 'billable', 'free'] as const).map((value) => ({
    value,
    label: t(`console.practices.detail.outcomes.filter.${value}`),
  })),
)

// Spread: ConsoleTable rows are plain records, the entries are interfaces.
const rows = computed(() =>
  props.outcomes.roster
    .filter((r) => filter.value === 'all' || r.billable === (filter.value === 'billable'))
    .map((r) => ({ ...r })),
)

// The notice sits under the outcome: a column of its own leaves no room for names.
const columns = computed<ConsoleTableColumn[]>(() => [
  { key: 'name', label: t('console.practices.detail.participants.name') },
  { key: 'client', label: t('console.practices.detail.outcomes.columns.client'), width: 104 },
  { key: 'outcome', label: t('console.practices.detail.outcomes.columns.outcome'), width: 168 },
  { key: 'billable', label: t('console.practices.detail.outcomes.columns.billable'), width: 64 },
  // No header text: each button names its participant.
  ...(canCorrect.value ? [{ key: 'actions', label: '', width: 36, align: 'end' as const }] : []),
])

/** "3 h before the start", in the largest unit that reads well. */
function notice(minutes: number): string {
  if (minutes < 60) return t('console.practices.detail.outcomes.notice.minutes', { n: minutes })
  if (minutes < 48 * 60)
    return t('console.practices.detail.outcomes.notice.hours', { n: Math.floor(minutes / 60) })
  return t('console.practices.detail.outcomes.notice.days', { n: Math.floor(minutes / 1440) })
}

function overrideText(override: OutcomeOverride): string {
  return t('console.practices.detail.outcomes.overridden', {
    name: override.by_name,
    when: formatWhen(override.at, props.timezone),
    reason: override.reason,
  })
}

const editing = ref<PracticeOutcomeEntry | null>(null)
const saving = ref(false)
const correct = useAdminMutation(
  'correctOutcome',
  ({ bookingId, correction }: { bookingId: string; correction: OutcomeCorrection }) =>
    setPracticeOutcome(props.practiceId, bookingId, correction),
)

async function save(correction: OutcomeCorrection): Promise<void> {
  const entry = editing.value
  if (!entry || saving.value) return
  saving.value = true
  try {
    await correct.mutateAsync({ bookingId: entry.booking_id, correction })
    toast.success(t('console.practices.detail.outcomes.saved'))
    // The admin may have closed it and opened another row meanwhile.
    if (editing.value?.booking_id === entry.booking_id) editing.value = null
  } catch (e) {
    toast.error(extractApiError(e, t('console.practices.detail.outcomes.saveFailed')))
  } finally {
    saving.value = false
  }
}
</script>

<style scoped>
.outcomes {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  min-width: 0;
}

.outcomes__stats {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-3);
}

.outcomes :deep(.console-table__row) {
  gap: var(--space-3);
}

.outcomes__stack {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-1);
  min-width: 0;
  padding: var(--space-2) 0;
}

.outcomes__text {
  max-width: 100%;
  overflow-wrap: anywhere;
}

.outcomes__sub {
  max-width: 100%;
  font-size: var(--velo-fs-12);
  color: var(--velo-text-secondary);
  overflow-wrap: anywhere;
}

.outcomes__edit {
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

.outcomes__edit:hover {
  background: var(--velo-bg-subtle);
}

.outcomes__edit:focus-visible {
  outline: 2px solid var(--velo-primary);
  outline-offset: 2px;
}
</style>
