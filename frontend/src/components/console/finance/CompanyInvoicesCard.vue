<!--
  VELO Frontend -- CompanyInvoicesCard (FE-357)

  The invoices of a company by half-months, on its card. A row and the "all
  invoices" link lead to the Finance screen with this company open. It exists
  only in a build that has the invoices (utils/console/companyCapabilities.ts):
  the query is asked when this card is mounted. A background refetch keeps what
  is shown; a failed one is told once.
-->

<template>
  <ConsoleCard :title="t('console.companies.card.invoices')" data-testid="company-invoices">
    <template #header-right>
      <ConsoleCardLink
        :to="{ name: 'console-finance', query: { tab: 'invoices', company: companyId } }"
      >
        {{ t('console.companies.card.allInvoices') }}
      </ConsoleCardLink>
    </template>
    <ConsoleLoading v-if="invoicesLoading" />
    <VEmptyState
      v-else-if="invoicesError"
      icon="warning"
      :title="t('common.loadFailed')"
      :description="invoicesError"
    >
      <VButton size="sm" variant="outline" @click="retryInvoices">{{ t('common.retry') }}</VButton>
    </VEmptyState>
    <ConsoleTable
      v-else
      class="company-invoices__table"
      :columns="columns"
      :rows="rows"
      :label="t('console.companies.card.invoices')"
      clickable
      @row-click="open"
    >
      <template #cell-status="{ row }">
        <ConsoleBadge :tone="INVOICE_STATUS_TONES[row.status]">
          {{ t(`console.finance.invoices.status.${row.status}`) }}
        </ConsoleBadge>
      </template>
      <template #empty>{{ t('console.companies.card.noInvoices') }}</template>
    </ConsoleTable>
  </ConsoleCard>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed } from 'vue'
import { useRouter } from 'vue-router'
import { useQuery } from '@pinia/colada'
import { VButton, VEmptyState } from '@/components/ui'
import ConsoleBadge from '@/components/console/ConsoleBadge.vue'
import ConsoleCard from '@/components/console/ConsoleCard.vue'
import ConsoleCardLink from '@/components/console/ConsoleCardLink.vue'
import ConsoleLoading from '@/components/console/ConsoleLoading.vue'
import ConsoleTable, { type ConsoleTableColumn } from '@/components/console/ConsoleTable.vue'
import { formatPeriod, formatReportMoney } from '@/components/console/finance/reportFormat'
import { INVOICE_STATUS_TONES } from '@/components/console/finance/invoiceStatus'
import type { FinanceInvoiceStatus } from '@/api/financeReports'
import { adminFigures, consoleCompanyInvoicesQuery } from '@/composables/queries/admin'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'

const props = defineProps<{
  /** The company. */
  companyId: string
}>()

const router = useRouter()
const toast = useToast()
const tell = (e: unknown): void => {
  toast.error(extractApiError(e, t('common.loadError')))
}

const {
  data: history,
  loading: invoicesLoading,
  error: invoicesError,
  retry: retryInvoices,
} = adminFigures(
  useQuery(() => consoleCompanyInvoicesQuery(props.companyId)),
  tell,
)

interface InvoiceRow extends Record<string, unknown> {
  id: string
  month: string
  half: number
  period: string
  sessions: number
  amount: string
  status: FinanceInvoiceStatus
}

const rows = computed<InvoiceRow[]>(() =>
  (history.value?.items ?? []).map((item) => ({
    id: `${item.month}-${item.half}`,
    month: item.month,
    half: item.half,
    period: formatPeriod(item.period_start, item.period_end),
    sessions: item.sessions,
    amount:
      item.amount_cents === null
        ? t('console.finance.unit.missing')
        : formatReportMoney(item.amount_cents, history.value?.currency ?? ''),
    status: item.status,
  })),
)

const columns = computed<ConsoleTableColumn[]>(() => {
  const label = (key: string): string => t(`console.companies.card.columns.${key}`)
  return [
    { key: 'period', label: label('period') },
    { key: 'sessions', label: label('sessions'), width: 80, align: 'end', secondary: true },
    { key: 'amount', label: label('amount'), width: 110, align: 'end' },
    // Wide enough for the longest status badge.
    { key: 'status', label: label('status'), width: 144 },
  ]
})

function open(row: InvoiceRow): void {
  void router.push({
    name: 'console-finance',
    query: { tab: 'invoices', month: row.month, half: String(row.half), company: props.companyId },
  })
}
</script>

<style scoped>
/* The table head is secondary text on the grey strip, under 4.5:1: primary. */
.company-invoices__table :deep(.console-table__row--head) {
  color: var(--velo-text-primary);
}
</style>
