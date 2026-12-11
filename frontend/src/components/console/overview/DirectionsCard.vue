<!--
  VELO Frontend -- DirectionsCard (FE-371)

  The dashboard's "by service type" block: the month's revenue as a ring with
  the total inside and a legend with every share. A segment the report splits by
  service kind shows its kinds, another one stands as itself. The link opens
  the month report.

  DATA IS INVENTED: only a demo build has this block (dashboardMoney.ts), and
  the card says so. Amounts and shares come ready; the ring only draws them. A
  background refetch keeps the figures, a failed one is told once.
-->

<template>
  <ConsoleCard
    class="directions-card"
    :title="t('console.dashboard.money.directions')"
    :note="formatMonth(month)"
    data-testid="dashboard-directions"
    data-demo="demo-dashboard-money"
  >
    <template #header-right>
      <ConsoleBadge tone="warning">{{ t('console.finance.demo.badge') }}</ConsoleBadge>
      <ConsoleCardLink :to="{ name: consoleRouteName('finance'), query: { tab: 'report', month } }">
        {{ t('console.dashboard.money.report') }}
      </ConsoleCardLink>
    </template>

    <ConsoleLoading v-if="figures.loading.value" />
    <OverviewEmpty
      v-else-if="figures.error.value"
      icon="warning"
      :title="t('console.dashboard.money.loadFailed')"
      :description="figures.error.value"
    >
      <VButton size="sm" variant="outline" @click="figures.retry">{{ t('common.retry') }}</VButton>
    </OverviewEmpty>
    <OverviewEmpty
      v-else-if="slices.length === 0"
      :title="t('console.dashboard.money.noRevenue')"
    />
    <div v-else class="directions">
      <div class="directions__ring">
        <svg class="directions__svg" viewBox="0 0 36 36" aria-hidden="true">
          <circle class="directions__track" cx="18" cy="18" :r="RADIUS" />
          <circle
            v-for="slice in slices"
            :key="slice.key"
            :class="['directions__arc', `directions__tone--${slice.tone}`]"
            cx="18"
            cy="18"
            :r="RADIUS"
            :stroke-dasharray="`${slice.share ?? 0} ${100 - (slice.share ?? 0)}`"
            :stroke-dashoffset="25 - slice.start"
          />
        </svg>
        <span class="directions__total">{{ total }}</span>
      </div>
      <ul class="directions__legend">
        <li v-for="slice in slices" :key="slice.key" class="directions__item">
          <span
            :class="['directions__dot', `directions__tone--${slice.tone}`]"
            aria-hidden="true"
          />
          <span class="directions__name">{{ slice.label }}</span>
          <span class="directions__share">{{
            slice.share === null ? DASH : `${slice.share}%`
          }}</span>
        </li>
      </ul>
    </div>
  </ConsoleCard>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed } from 'vue'
import { useQuery } from '@pinia/colada'
import { VButton } from '@/components/ui'
import ConsoleBadge from '@/components/console/ConsoleBadge.vue'
import ConsoleCard from '@/components/console/ConsoleCard.vue'
import ConsoleCardLink from '@/components/console/ConsoleCardLink.vue'
import ConsoleLoading from '@/components/console/ConsoleLoading.vue'
import OverviewEmpty from '@/components/console/overview/OverviewEmpty.vue'
import {
  formatMonth,
  formatReportMoney,
  kindLines,
} from '@/components/console/finance/reportFormat'
import { DASH } from '@/components/console/people/peopleTable'
import type { MonthReport } from '@/api/types'
import { adminFigures, adminFinanceReportQuery } from '@/composables/queries/admin'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'
import { consoleRouteName } from '@/utils/console/modules'

const props = defineProps<{
  /** The month reported, `YYYY-MM`. */
  month: string
}>()

// A circle of this radius is 100 long, so a share is its own arc length.
const RADIUS = 15.9155
// How many colours the ring has before it starts over.
const TONES = 5

const toast = useToast()
const figures = adminFigures(
  useQuery(() => adminFinanceReportQuery(props.month)),
  (error) => toast.error(extractApiError(error, t('console.dashboard.money.loadFailed'))),
)

interface Slice {
  key: string
  label: string
  share: number | null
  /** Where its arc begins, percent of the ring. */
  start: number
  tone: number
}

function slicesOf(report: MonthReport): Slice[] {
  // The two segments always arrive: no revenue, no ring.
  if (report.revenue_cents === 0) return []
  const lines = report.segments.flatMap((segment) => {
    const kinds = kindLines(segment)
    return kinds.length === 0
      ? [
          {
            key: segment.segment,
            label: t(`console.finance.report.segments.${segment.segment}`),
            share: segment.share_pct,
          },
        ]
      : kinds.map((line) => ({
          key: `${segment.segment}:${line.service_kind ?? ''}`,
          label: line.label ?? t('console.finance.report.noKind'),
          share: line.share_pct,
        }))
  })
  let start = 0
  return lines.map((line, index) => {
    const slice = { ...line, start, tone: index % TONES }
    start += line.share ?? 0
    return slice
  })
}

const slices = computed(() => (figures.data.value ? slicesOf(figures.data.value) : []))
const total = computed(() => {
  const report = figures.data.value
  return report === null ? DASH : formatReportMoney(report.revenue_cents, report.currency)
})
</script>

<style scoped>
/* The badge and the link go under the title when the card is narrow. */
.directions-card :deep(.console-card__head) {
  flex-wrap: wrap;
}

.directions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-5);
}

.directions__ring {
  display: grid;
  flex: none;
  place-items: center;
  width: 160px;
  height: 160px;
}

.directions__svg,
.directions__total {
  grid-area: 1 / 1;
}

.directions__svg {
  width: 100%;
  height: 100%;
}

.directions__track,
.directions__arc {
  fill: none;
  stroke-width: 4;
}

.directions__track {
  stroke: var(--velo-border-light);
}

.directions__total {
  font-size: var(--velo-fs-14);
  color: var(--velo-text-primary);
  -webkit-text-stroke: var(--velo-text-stroke-strong);
}

.directions__legend {
  display: flex;
  flex: 1 1 200px;
  flex-direction: column;
  gap: var(--space-2);
  min-width: 0;
  margin: 0;
  padding: 0;
  list-style: none;
}

.directions__item {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  font-size: var(--velo-fs-14);
  color: var(--velo-text-primary);
}

.directions__dot {
  flex: none;
  width: var(--space-2);
  height: var(--space-2);
  border-radius: var(--radius-full);
  background: currentcolor;
}

.directions__name {
  min-width: 0;
  overflow-wrap: anywhere;
}

.directions__share {
  margin-left: auto;
  color: var(--velo-text-secondary);
}

/* One colour for an arc and its dot: the arc strokes it, the dot fills with it. */
.directions__arc {
  stroke: currentcolor;
}

.directions__tone--0 {
  color: var(--velo-primary);
}

.directions__tone--1 {
  color: var(--velo-teal-400);
}

.directions__tone--2 {
  color: var(--velo-peach-300);
}

.directions__tone--3 {
  color: var(--velo-pink-300);
}

.directions__tone--4 {
  color: var(--velo-blue-200);
}
</style>
