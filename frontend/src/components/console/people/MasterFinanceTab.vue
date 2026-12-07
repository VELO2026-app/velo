<!--
  VELO Frontend -- MasterFinanceTab (FE-369)

  The "finance" tab of a master's card: what each month accrued (sessions, rate,
  sum) and the payouts made. The tab is there only for an admin who may see the
  master's money; the rate itself is changed on the overview.

  DATA IS INVENTED until the API exists (api/adminMasterExtras.ts), and the tab
  says so. Background refetch keeps the figures; a failed one is told once.
-->

<template>
  <ConsoleLoading v-if="loading" />
  <VEmptyState
    v-else-if="error"
    icon="warning"
    :title="t('common.loadFailed')"
    :description="error"
  >
    <VButton size="sm" variant="outline" @click="retry">{{ t('common.retry') }}</VButton>
  </VEmptyState>
  <template v-else-if="money">
    <ConsoleCard :title="t('console.masters.money.months')" data-testid="master-months">
      <template #header-right>
        <ConsoleBadge tone="warning">{{ t('console.finance.demo.badge') }}</ConsoleBadge>
      </template>
      <ConsoleTable
        :columns="monthColumns"
        :rows="months"
        :label="t('console.masters.money.months')"
      >
        <template #empty>{{ t('console.masters.money.noMonths') }}</template>
      </ConsoleTable>
    </ConsoleCard>
    <ConsoleCard :title="t('console.masters.money.payouts')" data-testid="master-payouts">
      <ConsoleTable
        :columns="payoutColumns"
        :rows="payouts"
        :label="t('console.masters.money.payouts')"
      >
        <template #empty>{{ t('console.masters.money.noPayouts') }}</template>
      </ConsoleTable>
    </ConsoleCard>
  </template>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed } from 'vue'
import { useQuery } from '@pinia/colada'
import { VButton, VEmptyState } from '@/components/ui'
import ConsoleBadge from '@/components/console/ConsoleBadge.vue'
import ConsoleCard from '@/components/console/ConsoleCard.vue'
import ConsoleLoading from '@/components/console/ConsoleLoading.vue'
import ConsoleTable, { type ConsoleTableColumn } from '@/components/console/ConsoleTable.vue'
import { formatDay } from '@/components/console/finance/financeFormat'
import { formatMonth, formatReportMoney } from '@/components/console/finance/reportFormat'
import { DASH } from '@/components/console/people/peopleTable'
import type { AdminMasterDetail } from '@/api/admin'
import { adminFigures, adminMasterMoneyQuery } from '@/composables/queries/admin'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'

const props = defineProps<{
  /** The master. */
  master: AdminMasterDetail
}>()

const toast = useToast()

const {
  data: money,
  loading,
  error,
  retry,
} = adminFigures(
  useQuery(() =>
    adminMasterMoneyQuery({
      master: { id: props.master.id, master_status: props.master.master_status },
      enabled: true,
    }),
  ),
  (e) => toast.error(extractApiError(e, t('common.loadError'))),
)

const sum = (cents: number): string => formatReportMoney(cents, money.value?.currency ?? '')

const months = computed(() =>
  (money.value?.months ?? []).map((m) => ({
    id: m.month,
    month: formatMonth(m.month),
    sessions: m.sessions,
    rate: m.rate_cents === null ? DASH : sum(m.rate_cents),
    accrued: sum(m.accrued_cents),
  })),
)

const payouts = computed(() =>
  (money.value?.payouts ?? []).map((p) => ({
    id: p.id,
    date: formatDay(p.paid_on, 'UTC'),
    month: formatMonth(p.month),
    amount: sum(p.amount_cents),
  })),
)

const monthColumns = computed<ConsoleTableColumn[]>(() => [
  { key: 'month', label: t('console.masters.money.month') },
  { key: 'sessions', label: t('console.masters.money.sessions'), width: 90, align: 'end' },
  { key: 'rate', label: t('console.masters.money.rate'), width: 120, align: 'end' },
  { key: 'accrued', label: t('console.masters.money.accrued'), width: 130, align: 'end' },
])

const payoutColumns = computed<ConsoleTableColumn[]>(() => [
  { key: 'date', label: t('console.masters.money.date'), width: 130 },
  { key: 'month', label: t('console.masters.money.forMonth') },
  { key: 'amount', label: t('console.masters.money.amount'), width: 130, align: 'end' },
])
</script>
