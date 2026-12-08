<!--
  VELO Frontend -- DashboardCharts (FE-271, BE-255)

  The weekly series at the end of the dashboard: what was paid and accrued to
  the masters week by week as pairs of bars (with the last week's two sums in
  words, and each week's in its hover title and for a screen reader), and the
  activity lines with the last week's number and its change. The screen owns
  the request and says what the role may see.

  Only a demo build mounts it (api/adminCharts.ts).
-->

<template>
  <!-- data-demo: the build matrix looks for this string (scripts/build-matrix.mjs). -->
  <div
    class="weeks"
    :class="{ 'weeks--single': !(money && series.length > 0) }"
    data-demo="demo-extra-weeks"
    data-testid="dashboard-weeks"
  >
    <ConsoleCard v-if="loading || error" class="weeks__state">
      <ConsoleLoading v-if="loading" data-testid="weeks-loading" />
      <OverviewEmpty
        v-else
        icon="warning"
        :title="t('console.dashboard.weeks.loadFailed')"
        :description="error ?? ''"
      >
        <VButton size="sm" variant="outline" @click="emit('retry')">{{
          t('common.retry')
        }}</VButton>
      </OverviewEmpty>
    </ConsoleCard>

    <template v-else-if="charts">
      <ConsoleCard
        v-if="money"
        :title="t('console.dashboard.weeks.revenue')"
        :note="t('console.dashboard.weeks.period')"
        data-testid="weeks-money"
      >
        <template #header-right>
          <ConsoleBadge tone="warning">{{ t('console.finance.demo.badge') }}</ConsoleBadge>
        </template>
        <ul class="weeks__legend" aria-hidden="true">
          <li class="weeks__key weeks__key--paid">{{ t('console.dashboard.weeks.paid') }}</li>
          <li class="weeks__key weeks__key--accrued">
            {{ t('console.dashboard.weeks.accrued') }}
          </li>
        </ul>
        <div class="weeks__chart">
          <div class="weeks__axis" aria-hidden="true">
            <span v-for="tick in ticks" :key="tick">{{ tick }}</span>
          </div>
          <ul class="weeks__plot" :aria-label="t('console.dashboard.weeks.revenueLabel')">
            <li
              v-for="col in columns"
              :key="col.week"
              class="weeks__col"
              :title="col.text"
              data-testid="weeks-col"
            >
              <span class="weeks__bars" aria-hidden="true">
                <span class="weeks__bar weeks__bar--paid" :style="col.paid" />
                <span class="weeks__bar weeks__bar--accrued" :style="col.accrued" />
              </span>
              <span class="weeks__number" aria-hidden="true">{{ col.number }}</span>
              <span class="velo-sr-only">{{ col.text }}</span>
            </li>
          </ul>
        </div>
        <p class="weeks__last" data-testid="weeks-last">{{ lastText }}</p>
      </ConsoleCard>

      <ConsoleCard
        v-if="series.length > 0"
        :title="t('console.dashboard.weeks.activity')"
        :note="t('console.dashboard.weeks.period')"
        data-testid="weeks-activity"
      >
        <template #header-right>
          <ConsoleBadge tone="warning">{{ t('console.finance.demo.badge') }}</ConsoleBadge>
        </template>
        <ul class="lines">
          <li v-for="line in lines" :key="line.key" class="lines__row" data-testid="weeks-line">
            <span class="lines__label">{{ line.label }}</span>
            <span class="lines__value">{{ line.value }}</span>
            <DeltaLine :value="line.delta" unit="pct" />
            <Sparkline :points="line.points" :label="line.trend" :format="formatCount" />
          </li>
        </ul>
      </ConsoleCard>
    </template>
  </div>
</template>

<script setup lang="ts">
import { INSTANCE } from '@/platform/instance'
import { computed } from 'vue'
import { DateTime } from 'luxon'
import { t } from '@/locales'
import { VButton } from '@/components/ui'
import ConsoleBadge from '@/components/console/ConsoleBadge.vue'
import ConsoleCard from '@/components/console/ConsoleCard.vue'
import ConsoleLoading from '@/components/console/ConsoleLoading.vue'
import DeltaLine from '@/components/console/overview/DeltaLine.vue'
import OverviewEmpty from '@/components/console/overview/OverviewEmpty.vue'
import Sparkline from '@/components/console/overview/Sparkline.vue'
import { formatReportMoney } from '@/components/console/finance/reportFormat'
import type { DashboardCharts, WeekActivity } from '@/api/adminCharts'
import { formatCount } from '@/utils/format'

const props = defineProps<{
  /** The series, or null while there is no answer. */
  charts: DashboardCharts | null
  loading: boolean
  /** Why they could not be read; null -- it did not fail. */
  error: string | null
  /** The role may be shown the money. */
  money: boolean
  /** The activity lines the role may see. */
  series: readonly Exclude<keyof WeekActivity, 'week_start'>[]
}>()

const emit = defineEmits<{ retry: [] }>()

const sum = (cents: number): string =>
  formatReportMoney(cents, props.charts?.currency ?? INSTANCE.currency)

// The scale: the largest amount rounded up to its first digit.
const top = computed(() => {
  const largest = Math.max(
    100,
    ...(props.charts?.money ?? []).flatMap((w) => [w.paid_cents, w.accrued_cents]),
  )
  const step = 10 ** Math.floor(Math.log10(largest))
  return Math.ceil(largest / step) * step
})
const ticks = computed(() => [sum(top.value), sum(top.value / 2), sum(0)])

const height = (cents: number): { height: string } => ({
  height: `${Math.round((cents / top.value) * 100)}%`,
})

const columns = computed(() =>
  (props.charts?.money ?? []).map((week) => {
    const monday = DateTime.fromISO(week.week_start)
    return {
      week: week.week_start,
      number: monday.weekNumber,
      paid: height(week.paid_cents),
      accrued: height(week.accrued_cents),
      text: t('console.dashboard.weeks.week', {
        date: monday.toFormat('dd.MM'),
        paid: sum(week.paid_cents),
        accrued: sum(week.accrued_cents),
      }),
    }
  }),
)

const lastText = computed(() => {
  const week = props.charts?.money.at(-1)
  return week
    ? t('console.dashboard.weeks.last', {
        paid: sum(week.paid_cents),
        accrued: sum(week.accrued_cents),
      })
    : ''
})

const lines = computed(() =>
  props.series.map((key) => {
    const points = (props.charts?.activity ?? []).map((week) => week[key])
    const [before, now] = points.slice(-2)
    return {
      key,
      label: t(`console.dashboard.weeks.${key}`),
      value: formatCount(now ?? 0),
      delta: before ? Math.round((((now ?? 0) - before) / before) * 100) : null,
      points,
      trend: t('console.dashboard.weeks.trend', {
        values: points.map((n) => formatCount(n)).join(', '),
      }),
    }
  }),
)
</script>

<style scoped>
.weeks {
  display: grid;
  grid-template-columns: minmax(0, 3fr) minmax(0, 2fr);
  gap: var(--space-4);
  align-items: stretch;
}

.weeks--single,
.weeks__state {
  grid-column: 1 / -1;
}

.weeks--single {
  grid-template-columns: minmax(0, 1fr);
}

@media (max-width: 1099px) {
  .weeks {
    grid-template-columns: minmax(0, 1fr);
  }
}

/* The badge goes under the title when the card is narrow. */
.weeks :deep(.console-card__head) {
  flex-wrap: wrap;
}

.weeks__legend,
.weeks__plot,
.lines {
  margin: 0;
  padding: 0;
  list-style: none;
}

.weeks__legend {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-4);
  font-size: var(--velo-fs-12);
  color: var(--velo-text-secondary);
}

.weeks__key {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}

.weeks__key::before {
  width: var(--space-2);
  height: var(--space-2);
  border-radius: var(--radius-full);
  content: '';
}

.weeks__key--paid::before,
.weeks__bar--paid {
  background: var(--velo-primary);
}

.weeks__key--accrued::before,
.weeks__bar--accrued {
  background: var(--velo-teal-400);
}

.weeks__chart {
  display: flex;
  gap: var(--space-2);
}

/* The ticks stand at the top, the middle and the bottom of the bars' box. */
.weeks__axis {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  height: 200px;
  font-size: var(--velo-fs-12);
  color: var(--velo-text-secondary);
  text-align: end;
  white-space: nowrap;
}

.weeks__plot {
  display: flex;
  flex: 1;
  gap: var(--space-1);
  min-width: 0;
}

.weeks__col {
  display: flex;
  flex: 1 1 0;
  flex-direction: column;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
}

/* The bars' percent heights are of this box. */
.weeks__bars {
  display: flex;
  align-items: flex-end;
  justify-content: center;
  gap: var(--space-hairline);
  width: 100%;
  height: 200px;
  border-bottom: 1px solid var(--velo-border-light);
}

.weeks__bar {
  flex: 1;
  max-width: var(--space-5);
  border-radius: var(--velo-radius-4) var(--velo-radius-4) 0 0;
}

.weeks__number {
  font-size: var(--velo-fs-12);
  color: var(--velo-text-secondary);
}

.weeks__last {
  margin: 0;
  font-size: var(--velo-fs-14);
  color: var(--velo-text-primary);
}

.lines {
  display: flex;
  flex-direction: column;
}

.lines__row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 120px);
  align-items: center;
  column-gap: var(--space-3);
  padding: var(--space-3) 0;
  border-bottom: 1px solid var(--velo-border-light);
}

.lines__row:last-child {
  border-bottom: 0;
}

.lines__label {
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
}

.lines__value {
  grid-column: 1;
  font-size: var(--velo-fs-28);
  color: var(--velo-text-primary);
  -webkit-text-stroke: var(--velo-text-stroke-strong);
}

.lines__row > :deep(.delta) {
  grid-column: 1;
}

.lines__row > :deep(.sparkline) {
  grid-row: 1 / span 3;
  grid-column: 2;
  margin: 0;
}
</style>
