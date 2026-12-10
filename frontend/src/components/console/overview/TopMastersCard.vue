<!--
  VELO Frontend -- TopMastersCard (FE-371)

  The dashboard's "masters of the month" block: the masters with the largest
  accruals of the month, with the sessions behind them. The link opens the
  month's accruals. A row opens nothing: the demo's masters have no card.

  DATA IS INVENTED: only a demo build has the card (dashboardMoney.ts), and the
  card says so. A background refetch keeps the rows, a failed one is told once.
-->

<template>
  <ConsoleCard
    class="top-masters-card"
    :title="t('console.dashboard.money.topMasters')"
    :note="formatMonth(month)"
    data-testid="dashboard-masters"
    data-demo="demo-dashboard-money"
  >
    <template #header-right>
      <ConsoleBadge tone="warning">{{ t('console.finance.demo.badge') }}</ConsoleBadge>
      <ConsoleCardLink
        :to="{ name: consoleRouteName('finance'), query: { tab: 'accruals', month } }"
      >
        {{ t('console.dashboard.money.accruals') }}
      </ConsoleCardLink>
    </template>

    <ConsoleLoading v-if="figures.loading.value" />
    <OverviewEmpty
      v-else-if="figures.error.value"
      icon="warning"
      :title="t('console.dashboard.money.mastersLoadFailed')"
      :description="figures.error.value"
    >
      <VButton size="sm" variant="outline" @click="figures.retry">{{ t('common.retry') }}</VButton>
    </OverviewEmpty>
    <OverviewEmpty v-else-if="rows.length === 0" :title="t('console.dashboard.money.noAccruals')" />
    <ol v-else class="top-masters">
      <li v-for="row in rows" :key="row.id" class="top-masters__row">
        <VAvatar :name="row.name" size="sm" />
        <span class="top-masters__who">
          <span class="top-masters__name">{{ row.name }}</span>
          <span class="top-masters__sessions">{{
            t('console.dashboard.money.sessions', row.sessions)
          }}</span>
        </span>
        <span class="top-masters__money">{{ row.money }}</span>
      </li>
    </ol>
  </ConsoleCard>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed } from 'vue'
import { useQuery } from '@pinia/colada'
import { VAvatar, VButton } from '@/components/ui'
import ConsoleBadge from '@/components/console/ConsoleBadge.vue'
import ConsoleCard from '@/components/console/ConsoleCard.vue'
import ConsoleCardLink from '@/components/console/ConsoleCardLink.vue'
import ConsoleLoading from '@/components/console/ConsoleLoading.vue'
import OverviewEmpty from '@/components/console/overview/OverviewEmpty.vue'
import { formatMonth, formatReportMoney } from '@/components/console/finance/reportFormat'
import { adminFigures, adminFinanceAccrualsQuery } from '@/composables/queries/admin'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'
import { consoleRouteName } from '@/utils/console/modules'

const props = defineProps<{
  /** The month reported, `YYYY-MM`. */
  month: string
}>()

const SHOWN = 4

const toast = useToast()
const figures = adminFigures(
  useQuery(() => adminFinanceAccrualsQuery(props.month)),
  (error) => toast.error(extractApiError(error, t('console.dashboard.money.mastersLoadFailed'))),
)

const rows = computed(() => {
  const accruals = figures.data.value
  if (accruals === null) return []
  return [...accruals.items]
    .sort((a, b) => (b.accrued_cents ?? -1) - (a.accrued_cents ?? -1))
    .slice(0, SHOWN)
    .map((item) => ({
      id: item.master_id,
      name: item.name,
      sessions: item.payable_sessions,
      // No sum while a rate is missing.
      money:
        item.accrued_cents === null
          ? '—'
          : formatReportMoney(item.accrued_cents, accruals.currency),
    }))
})
</script>

<style scoped>
/* The badge and the link go under the title when the card is narrow. */
.top-masters-card :deep(.console-card__head) {
  flex-wrap: wrap;
}

.top-masters {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  margin: 0;
  padding: 0;
  list-style: none;
}

.top-masters__row {
  display: flex;
  align-items: center;
  gap: var(--space-3);
}

.top-masters__who {
  display: flex;
  flex-direction: column;
  gap: var(--space-hairline);
  min-width: 0;
}

.top-masters__name {
  font-size: var(--velo-fs-14);
  color: var(--velo-text-primary);
  overflow-wrap: anywhere;
}

.top-masters__sessions {
  font-size: var(--velo-fs-12);
  color: var(--velo-text-secondary);
}

.top-masters__money {
  margin-left: auto;
  white-space: nowrap;
  font-size: var(--velo-fs-14);
  color: var(--velo-text-primary);
}
</style>
