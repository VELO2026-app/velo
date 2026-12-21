<!--
  VELO Frontend -- SupportByDay (FE-271, BE-260)

  The appeals of each day of the support month, from the stats answer itself
  (`by_day` of `GET /support/stats`: every day of the window in the admin's
  zone, oldest first, spam not counted; the days add up to `total`). One
  column per day; the screen counts nothing. A day's figure is in the
  column's title and in text for a screen reader; the axis names the first and
  the last day and the busiest count. An answer without days draws nothing.
-->

<template>
  <ConsoleCard
    v-if="byDay && byDay.length > 0"
    :title="t('console.support.stats.byDay')"
    data-testid="stats-by-day"
  >
    <ul class="by-day__plot">
      <li
        v-for="day in byDay"
        :key="day.date"
        class="by-day__day"
        :title="entry(day)"
        data-testid="stats-day"
      >
        <span class="velo-sr-only">{{ entry(day) }}</span>
        <i
          class="by-day__bar"
          aria-hidden="true"
          :style="{ height: `${(day.tickets / busiest) * 100}%` }"
        />
      </li>
    </ul>
    <div class="by-day__axis" aria-hidden="true">
      <span>{{ dayLabel(byDay[0]!.date) }}</span>
      <span data-testid="stats-day-max">{{ busiestLabel }}</span>
      <span>{{ dayLabel(byDay[byDay.length - 1]!.date) }}</span>
    </div>
  </ConsoleCard>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed } from 'vue'
import { DateTime } from 'luxon'
import ConsoleCard from '@/components/console/ConsoleCard.vue'
import type { SupportStatsDay } from '@/api/support'
import { formatDayMonth } from '@/utils/format'

const props = defineProps<{
  /** The appeals of each day, as the stats answer carries them. */
  byDay?: SupportStatsDay[] | undefined
}>()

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
.by-day__plot {
  display: flex;
  align-items: stretch;
  gap: var(--velo-gap-2);
  height: 120px;
  margin: 0;
  padding: 0;
  border-bottom: 1px solid var(--velo-border-light);
  list-style: none;
}

.by-day__day {
  display: flex;
  flex: 1 1 0;
  align-items: flex-end;
  justify-content: center;
  min-width: 0;
}

.by-day__day:hover {
  background: var(--velo-bg-subtle);
}

.by-day__bar {
  width: 100%;
  max-width: 24px;
  border-radius: var(--velo-radius-bar-top);
  background: var(--velo-primary);
}

.by-day__axis {
  display: flex;
  justify-content: space-between;
  gap: var(--space-3);
  font-size: var(--velo-fs-12);
  color: var(--velo-text-secondary);
}
</style>
