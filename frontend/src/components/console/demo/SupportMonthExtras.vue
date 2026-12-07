<!--
  VELO Frontend -- SupportMonthExtras (FE-271)

  Two more figures of the support month -- the median time to the first answer
  and the share resolved within a day (api/supportExtras.ts, BE-260, demo) --
  and the appeals per day, from the stats answer itself (`by_day`). A day's
  figure is in the column's title and in text for a screen reader; the axis
  names the first and the last day and the busiest count. Demo builds only.
-->

<template>
  <div class="month-extras" data-testid="stats-extras">
    <div class="month-extras__tiles">
      <ConsoleCard
        v-for="tile in tiles"
        :key="tile.key"
        class="month-extras__tile"
        :data-testid="`stats-tile-${tile.key}`"
      >
        <span class="month-extras__label">{{ tile.label }}</span>
        <div v-if="loading" class="month-extras__loading"><VLoader size="sm" /></div>
        <button v-else-if="error" type="button" class="month-extras__retry" @click="retry">
          {{ t('common.retry') }}
        </button>
        <span v-else class="month-extras__value">{{ tile.value }}</span>
        <span v-if="tile.note" class="month-extras__note">{{ tile.note }}</span>
        <ConsoleBadge tone="warning" class="month-extras__badge">
          {{ t('console.finance.demo.badge') }}
        </ConsoleBadge>
      </ConsoleCard>
    </div>

    <ConsoleCard
      v-if="byDay && byDay.length > 0"
      :title="t('console.support.stats.byDay')"
      data-testid="stats-by-day"
    >
      <ul class="month-extras__plot">
        <li
          v-for="day in byDay"
          :key="day.date"
          class="month-extras__day"
          :title="entry(day)"
          data-testid="stats-day"
        >
          <span class="velo-sr-only">{{ entry(day) }}</span>
          <i
            class="month-extras__bar"
            aria-hidden="true"
            :style="{ height: `${(day.tickets / busiest) * 100}%` }"
          />
        </li>
      </ul>
      <div class="month-extras__axis" aria-hidden="true">
        <span>{{ dayLabel(byDay[0]!.date) }}</span>
        <span data-testid="stats-day-max">{{ busiestLabel }}</span>
        <span>{{ dayLabel(byDay[byDay.length - 1]!.date) }}</span>
      </div>
    </ConsoleCard>
  </div>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed } from 'vue'
import { useQuery } from '@pinia/colada'
import { DateTime } from 'luxon'
import { VLoader } from '@/components/ui'
import ConsoleBadge from '@/components/console/ConsoleBadge.vue'
import ConsoleCard from '@/components/console/ConsoleCard.vue'
import type { SupportStatsDay } from '@/api/support'
import { adminFigures, adminSupportResponseQuery } from '@/composables/queries/admin'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'
import { formatDayMonth, formatDuration } from '@/utils/format'

const props = defineProps<{
  /** The window's start, inclusive, ISO with an offset. */
  createdFrom: string
  /** The window's end, exclusive. */
  createdTo: string
  /** The window's appeals: with none there is nothing to time. */
  total: number
  /** The appeals of each day, when the stats answer carries them. */
  byDay?: SupportStatsDay[] | undefined
}>()

const toast = useToast()

const {
  data: figures,
  loading,
  error,
  retry,
} = adminFigures(
  useQuery(() =>
    adminSupportResponseQuery({ createdFrom: props.createdFrom, createdTo: props.createdTo }),
  ),
  (e) => toast.error(extractApiError(e, t('common.loadError'))),
)

const tiles = computed(() => {
  const read = props.total > 0 ? figures.value : null
  const median = read?.first_response_median_minutes ?? null
  const share = read?.resolved_within_day_share ?? null
  return [
    {
      key: 'first-response',
      label: t('console.support.stats.firstResponse'),
      value: median === null ? '—' : formatDuration(median),
      note: t('console.support.stats.median'),
    },
    {
      key: 'within-day',
      label: t('console.support.stats.withinDay'),
      value: share === null ? '—' : `${Math.round(share * 100)}%`,
      note: '',
    },
  ]
})

const most = computed(() => Math.max(0, ...(props.byDay ?? []).map((d) => d.tickets)))
/** The full height of the plot; one, so a month without appeals divides. */
const busiest = computed(() => Math.max(1, most.value))
const busiestLabel = computed(() => t('console.support.stats.byDayMax', { count: most.value }))

/** `2026-12-03` as a day and month; the date is a calendar day, so it is read as UTC. */
function dayLabel(date: string): string {
  return formatDayMonth(DateTime.fromISO(date, { zone: 'UTC' }).toISO() ?? date)
}

function entry(day: SupportStatsDay): string {
  return t('console.support.stats.byDayEntry', { day: dayLabel(day.date), count: day.tickets })
}
</script>

<style scoped>
.month-extras {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

/* The columns of the tiles above, so these two line up with them. */
.month-extras__tiles {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: var(--space-4);
}

.month-extras__tile {
  gap: var(--space-1);
}

.month-extras__label {
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
}

.month-extras__value {
  font-size: var(--velo-fs-28);
  color: var(--velo-text-primary);
  -webkit-text-stroke: var(--velo-text-stroke-strong);
}

.month-extras__loading {
  display: flex;
  padding: var(--space-2) 0;
}

.month-extras__retry {
  align-self: flex-start;
  padding: var(--space-2) 0;
  border: 0;
  background: transparent;
  font: inherit;
  font-size: var(--velo-fs-14);
  color: var(--velo-text-primary);
  text-decoration: underline;
  cursor: pointer;
}

.month-extras__retry:focus-visible {
  outline: 2px solid var(--velo-primary);
  outline-offset: 2px;
}

.month-extras__note {
  font-size: var(--velo-fs-12);
  color: var(--velo-text-secondary);
}

.month-extras__badge {
  align-self: flex-start;
}

.month-extras__plot {
  display: flex;
  align-items: stretch;
  gap: var(--velo-gap-2);
  height: 120px;
  margin: 0;
  padding: 0;
  border-bottom: 1px solid var(--velo-border-light);
  list-style: none;
}

.month-extras__day {
  display: flex;
  flex: 1 1 0;
  align-items: flex-end;
  justify-content: center;
  min-width: 0;
}

.month-extras__day:hover {
  background: var(--velo-bg-subtle);
}

.month-extras__bar {
  width: 100%;
  max-width: 24px;
  border-radius: var(--velo-radius-bar-top);
  background: var(--velo-primary);
}

.month-extras__axis {
  display: flex;
  justify-content: space-between;
  gap: var(--space-3);
  font-size: var(--velo-fs-12);
  color: var(--velo-text-secondary);
}

@media (max-width: 1199px) {
  .month-extras__tiles {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
