<!--
  VELO Frontend -- MonthsChart (FE-353)

  Revenue and margin month by month as pairs of bars, scaled to the largest
  amount in the series (the scale is drawing, not arithmetic on the figures).
  A negative margin draws no bar; its amount is still in the column's text,
  which a screen reader and the hover title say.
-->

<template>
  <div class="months-chart">
    <ul class="months-chart__legend" aria-hidden="true">
      <li class="months-chart__key months-chart__key--revenue">
        {{ t('console.finance.report.chart.revenue') }}
      </li>
      <li class="months-chart__key months-chart__key--margin">
        {{ t('console.finance.report.chart.margin') }}
      </li>
    </ul>
    <ul class="months-chart__plot" :aria-label="t('console.finance.report.chart.label')">
      <li
        v-for="col in columns"
        :key="col.month"
        class="months-chart__col"
        :title="col.text"
        data-testid="months-chart-col"
      >
        <span class="months-chart__bars" aria-hidden="true">
          <span class="months-chart__bar months-chart__bar--revenue" :style="col.revenue" />
          <span class="months-chart__bar months-chart__bar--margin" :style="col.margin" />
        </span>
        <span class="months-chart__label" aria-hidden="true">{{ col.label }}</span>
        <span class="velo-sr-only">{{ col.text }}</span>
      </li>
    </ul>
  </div>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed } from 'vue'
import type { FinanceMonthPoint } from '@/api/financeReports'
import {
  formatMonth,
  formatMonthShort,
  formatReportMoney,
} from '@/components/console/finance/reportFormat'

const props = defineProps<{
  /** The months, oldest first. */
  series: readonly FinanceMonthPoint[]
  /** ISO 4217 code of the amounts. */
  currency: string
}>()

const largest = computed(() =>
  Math.max(1, ...props.series.flatMap((p) => [p.revenue_cents, p.margin_cents])),
)

const height = (cents: number): { height: string } => ({
  height: `${Math.round((Math.max(0, cents) / largest.value) * 100)}%`,
})

const columns = computed(() =>
  props.series.map((point) => ({
    month: point.month,
    label: formatMonthShort(point.month),
    revenue: height(point.revenue_cents),
    margin: height(point.margin_cents),
    text: t('console.finance.report.chart.column', {
      month: formatMonth(point.month),
      revenue: formatReportMoney(point.revenue_cents, props.currency),
      margin: formatReportMoney(point.margin_cents, props.currency),
    }),
  })),
)
</script>

<style scoped>
.months-chart {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.months-chart__legend,
.months-chart__plot {
  margin: 0;
  padding: 0;
  list-style: none;
}

.months-chart__legend {
  display: flex;
  gap: var(--space-4);
  font-size: var(--velo-fs-12);
  color: var(--velo-text-secondary);
}

.months-chart__key {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}

.months-chart__key::before {
  width: var(--space-2);
  height: var(--space-2);
  border-radius: var(--radius-full);
  content: '';
}

.months-chart__key--revenue::before,
.months-chart__bar--revenue {
  background: var(--velo-primary);
}

.months-chart__key--margin::before,
.months-chart__bar--margin {
  background: var(--velo-teal-400);
}

.months-chart__plot {
  display: flex;
  gap: var(--space-2);
}

.months-chart__col {
  display: flex;
  flex: 1 1 0;
  flex-direction: column;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
}

/* The bars' percent heights are of this box. */
.months-chart__bars {
  display: flex;
  align-items: flex-end;
  justify-content: center;
  gap: var(--space-1);
  width: 100%;
  height: 216px;
  border-bottom: 1px solid var(--velo-border-light);
}

.months-chart__bar {
  width: 22px;
  max-width: 45%;
  border-radius: var(--velo-radius-10) var(--velo-radius-10) 0 0;
}

.months-chart__label {
  font-size: var(--velo-fs-12);
  color: var(--velo-text-secondary);
}
</style>
