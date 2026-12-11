<!--
  VELO Frontend -- MarginTile (FE-371)

  The dashboard's margin figure: what is left of a month's revenue after the
  masters' fees, as the month report gives it. The reports are monthly, so the
  tile names its month whatever window the row shows.

  DATA IS INVENTED: only a demo build has this tile (dashboardMoney.ts), and the
  tile says so. DirectionsCard reads the same report and is the one that tells
  a failed background refetch.
-->

<template>
  <FigureTile
    :label="t('console.dashboard.money.margin', { month: monthName(month) })"
    :value="value"
    data-testid="dashboard-margin"
    data-demo="demo-dashboard-money"
  >
    <template v-if="figures.error.value">
      <span class="margin-tile__line">{{ t('console.dashboard.money.loadFailed') }}</span>
      <VButton class="margin-tile__retry" size="sm" variant="outline" @click="figures.retry">{{
        t('common.retry')
      }}</VButton>
    </template>
    <span v-else class="margin-tile__line">{{ t('console.dashboard.money.marginNote') }}</span>
    <ConsoleBadge class="margin-tile__badge" tone="warning">{{
      t('console.finance.demo.badge')
    }}</ConsoleBadge>
  </FigureTile>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed } from 'vue'
import { useQuery } from '@pinia/colada'
import { VButton } from '@/components/ui'
import ConsoleBadge from '@/components/console/ConsoleBadge.vue'
import FigureTile from '@/components/console/overview/FigureTile.vue'
import { formatReportMoney } from '@/components/console/finance/reportFormat'
import { DASH, monthName } from '@/components/console/people/peopleTable'
import { adminFigures, adminFinanceReportQuery } from '@/composables/queries/admin'

const props = defineProps<{
  /** The month reported, `YYYY-MM`. */
  month: string
}>()

const figures = adminFigures(useQuery(() => adminFinanceReportQuery(props.month)))
const value = computed(() => {
  const report = figures.data.value
  return report === null ? DASH : formatReportMoney(report.margin_cents, report.currency)
})
</script>

<style scoped>
.margin-tile__line {
  font-size: var(--velo-fs-12);
  color: var(--velo-text-secondary);
}

.margin-tile__retry,
.margin-tile__badge {
  align-self: flex-start;
}
</style>
