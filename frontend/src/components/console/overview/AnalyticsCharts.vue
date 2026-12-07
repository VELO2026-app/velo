<!--
  VELO Frontend -- AnalyticsCharts (FE-271, BE-255)

  Under the open metric of the analytics: the participant's path (from opening
  the app to paying, each step a bar against the first) and the window's
  figures by direction as a table. The screen owns the request. On an instance
  without payments the path has no paying step.

  Only a demo build mounts it (api/adminCharts.ts).
-->

<template>
  <!-- data-demo: the build matrix looks for this string (scripts/build-matrix.mjs). -->
  <div class="charts" data-demo="demo-extra-analytics" data-testid="analytics-charts">
    <ConsoleCard v-if="loading || error" class="charts__state">
      <ConsoleLoading v-if="loading" data-testid="charts-loading" />
      <OverviewEmpty
        v-else
        icon="warning"
        :title="t('console.analytics.charts.loadFailed')"
        :description="error ?? ''"
      >
        <VButton size="sm" variant="outline" @click="emit('retry')">{{
          t('common.retry')
        }}</VButton>
      </OverviewEmpty>
    </ConsoleCard>

    <template v-else-if="charts">
      <ConsoleCard :title="t('console.analytics.charts.journey.title')">
        <ol class="journey">
          <li
            v-for="step in journey"
            :key="step.step"
            class="journey__step"
            data-testid="journey-step"
          >
            <span class="journey__line">
              <span>{{ t(`console.analytics.charts.journey.${step.step}`) }}</span>
              <span class="journey__figures">
                <span class="journey__count">{{ formatCount(step.count) }}</span>
                <span class="journey__share">{{ formatRate(step.share_pct) }}</span>
              </span>
            </span>
            <span class="journey__track" aria-hidden="true">
              <span class="journey__fill" :style="{ width: `${step.share_pct}%` }" />
            </span>
          </li>
        </ol>
      </ConsoleCard>

      <ConsoleCard :title="t('console.analytics.charts.directions.title')" flush>
        <ConsoleTable
          :columns="columns"
          :rows="rows"
          row-key="direction_id"
          :label="t('console.analytics.charts.directions.title')"
        >
          <template #empty>{{ t('console.analytics.charts.directions.empty') }}</template>
        </ConsoleTable>
      </ConsoleCard>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { t } from '@/locales'
import { VButton } from '@/components/ui'
import ConsoleCard from '@/components/console/ConsoleCard.vue'
import ConsoleLoading from '@/components/console/ConsoleLoading.vue'
import ConsoleTable, { type ConsoleTableColumn } from '@/components/console/ConsoleTable.vue'
import OverviewEmpty from '@/components/console/overview/OverviewEmpty.vue'
import { formatRate } from '@/components/console/overview/engagement'
import type { AnalyticsCharts } from '@/api/adminCharts'
import { consoleHasPayments } from '@/utils/console/options'
import { formatCount } from '@/utils/format'
import { directionDisplayLabel } from '@/utils/practiceOptions'

const props = defineProps<{
  /** The window's series, or null while there is no answer. */
  charts: AnalyticsCharts | null
  loading: boolean
  /** Why they could not be read; null -- it did not fail. */
  error: string | null
}>()

const emit = defineEmits<{ retry: [] }>()

const paymentsEnabled = consoleHasPayments()
const journey = computed(() =>
  (props.charts?.journey ?? []).filter((step) => paymentsEnabled || step.step !== 'paid'),
)

const rows = computed(() =>
  (props.charts?.directions ?? []).map((row) => ({
    direction_id: row.direction_id,
    name: directionDisplayLabel(row.value, row.label),
    practices: formatCount(row.practices),
    checkin: formatRate(row.checkin_rate_pct),
    feedback: formatRate(row.feedback_rate_pct),
    returning: formatRate(row.return_rate_pct),
    score: row.average_score === null ? '—' : row.average_score.toFixed(1),
  })),
)

const columns = computed<ConsoleTableColumn[]>(() => [
  { key: 'name', label: t('console.analytics.charts.directions.name') },
  {
    key: 'practices',
    label: t('console.analytics.charts.directions.practices'),
    width: 90,
    align: 'end',
  },
  {
    key: 'checkin',
    label: t('console.analytics.charts.directions.checkin'),
    width: 80,
    align: 'end',
  },
  {
    key: 'feedback',
    label: t('console.analytics.charts.directions.feedback'),
    width: 80,
    align: 'end',
  },
  {
    key: 'returning',
    label: t('console.analytics.charts.directions.returning'),
    width: 90,
    align: 'end',
  },
  { key: 'score', label: t('console.analytics.charts.directions.score'), width: 80, align: 'end' },
])
</script>

<style scoped>
.charts {
  display: grid;
  grid-template-columns: minmax(0, 2fr) minmax(0, 3fr);
  gap: var(--space-4);
  align-items: start;
}

.charts__state {
  grid-column: 1 / -1;
}

/* Below 1400 px (CONSOLE_MEDIUM_MAX, utils/console/layout.ts) the table needs
   the whole row. */
@media (max-width: 1399px) {
  .charts {
    grid-template-columns: minmax(0, 1fr);
  }
}

.journey {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  margin: 0;
  padding: 0;
  list-style: none;
}

.journey__step {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}

.journey__line {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--space-3);
  font-size: var(--velo-fs-14);
  color: var(--velo-text-primary);
}

.journey__figures {
  display: inline-flex;
  align-items: baseline;
  gap: var(--space-2);
  white-space: nowrap;
}

.journey__count {
  -webkit-text-stroke: var(--velo-text-stroke-strong);
}

.journey__share {
  font-size: var(--velo-fs-12);
  color: var(--velo-text-secondary);
}

.journey__track {
  height: var(--space-3);
  border-radius: var(--radius-full);
  background: var(--velo-bg-subtle);
}

.journey__fill {
  display: block;
  height: 100%;
  border-radius: var(--radius-full);
  background: var(--velo-primary);
}
</style>
