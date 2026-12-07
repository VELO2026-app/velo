<!--
  VELO Frontend -- InvoicesPanel (FE-354)

  What to invoice the companies for a half of a month (Figma "Finance /
  invoices / 1440"): the companies with their sessions, price, sum and status,
  the totals under them, and the open company's invoice (InvoiceCard) next to
  the list.

  The month, the half and the open company ride the URL (`?month=`, `?half=1|2`,
  `?company=<id>`). Without a half: the one that runs now in the current month,
  the first one otherwise. Without a company, or with one the period does not
  have, a wide window opens the first; a narrow one shows the list until a
  company is picked.

  Every sum arrives ready from the data layer (api/financeReports.ts).
  Background refetch keeps the list on screen; a failed one is told once.
-->

<template>
  <div class="finance-invoices" data-testid="finance-invoices">
    <FinanceBar>
      <VSegment
        compact
        :model-value="String(half)"
        :options="halfOptions"
        :aria-label="t('console.finance.invoices.halfLabel')"
        @update:model-value="setHalf"
      />
    </FinanceBar>

    <ConsoleLoading v-if="loading" />

    <VEmptyState
      v-else-if="error"
      icon="warning"
      :title="t('common.loadFailed')"
      :description="error"
    >
      <VButton size="sm" variant="outline" @click="retry">{{ t('common.retry') }}</VButton>
    </VEmptyState>

    <ConsoleSplit v-else-if="invoices" :list-width="listWidth" :pane="pane">
      <template #list>
        <ConsoleCard :title="t('console.finance.invoices.title')" :note="period">
          <ConsoleTable
            class="finance-invoices__table"
            clickable
            :columns="columns"
            :rows="rows"
            :footer="footer"
            :selected="selected?.company_id"
            :label="t('console.finance.invoices.tableLabel')"
            @row-click="open"
          >
            <template #cell-company="{ row }">
              <span class="finance-invoices__company">
                <span>{{ row.company }}</span>
                <ConsoleBadge v-if="medium && row.status" :tone="STATUS_TONES[row.status]">
                  {{ t(`console.finance.invoices.status.${row.status}`) }}
                </ConsoleBadge>
              </span>
            </template>
            <template #cell-amount="{ row }">
              <span class="finance-invoices__amount">{{ row.amount }}</span>
            </template>
            <template #cell-status="{ row }">
              <ConsoleBadge v-if="row.status" :tone="STATUS_TONES[row.status]">
                {{ t(`console.finance.invoices.status.${row.status}`) }}
              </ConsoleBadge>
            </template>
            <template #empty>{{ t('console.finance.invoices.empty') }}</template>
          </ConsoleTable>
        </ConsoleCard>
      </template>

      <template #detail>
        <VButton
          v-if="layout.single.value"
          class="finance-invoices__back"
          variant="ghost"
          size="sm"
          data-testid="invoices-back"
          @click="companyInUrl.clear"
        >
          ‹ {{ t('console.finance.invoices.back') }}
        </VButton>
        <InvoiceCard
          v-if="selected"
          :key="`${selected.company_id}:${month}:${half}`"
          :company-id="selected.company_id"
          :name="selected.company_name"
          :month="month"
          :half="half"
          :period="period"
        />
        <ConsoleCard v-else>
          <VEmptyState icon="empty" :title="t('console.finance.invoices.notInPeriod')" />
        </ConsoleCard>
      </template>
    </ConsoleSplit>
  </div>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useQuery } from '@pinia/colada'
import { DateTime } from 'luxon'
import { VButton, VEmptyState, VSegment } from '@/components/ui'
import type { SegmentOption } from '@/components/ui'
import ConsoleBadge from '@/components/console/ConsoleBadge.vue'
import ConsoleCard from '@/components/console/ConsoleCard.vue'
import ConsoleLoading from '@/components/console/ConsoleLoading.vue'
import ConsoleSplit from '@/components/console/ConsoleSplit.vue'
import ConsoleTable, { type ConsoleTableColumn } from '@/components/console/ConsoleTable.vue'
import FinanceBar from '@/components/console/finance/FinanceBar.vue'
import InvoiceCard from '@/components/console/finance/InvoiceCard.vue'
import { formatPeriod, formatReportMoney } from '@/components/console/finance/reportFormat'
import { useSplitLayout } from '@/components/console/requests/useSplitLayout'
import type { FinanceHalf, FinanceInvoiceRow, FinanceInvoiceStatus } from '@/api/financeReports'
import { useUrlMonth } from '@/composables/console/useUrlMonth'
import { useUrlSelection } from '@/composables/console/useUrlSelection'
import { adminFigures, adminFinanceInvoicesQuery } from '@/composables/queries/admin'
import { extractApiError } from '@/composables/useApiError'
import { useConsoleWidth } from '@/composables/useConsoleWidth'
import { useToast } from '@/composables/useToast'
import { useViewerTimezone } from '@/composables/useViewerTimezone'
import type { ConsoleTone } from '@/utils/console/tone'
import { formatCount } from '@/utils/format'

const STATUS_TONES: Record<FinanceInvoiceStatus, ConsoleTone> = {
  open: 'muted',
  due: 'warning',
  issued: 'success',
}

/** One table row: a company, or the totals under them. */
interface CompanyRow extends Record<string, unknown> {
  id: string
  company: string
  sessions: string
  price: string
  amount: string
  /** null -- the totals row. */
  status: FinanceInvoiceStatus | null
}

const route = useRoute()
const router = useRouter()
const toast = useToast()
const zone = useViewerTimezone()
const { month, isCurrent } = useUrlMonth()

const half = computed<FinanceHalf>(() => {
  const asked = route.query.half
  if (asked === '1') return 1
  if (asked === '2') return 2
  return isCurrent.value && DateTime.now().setZone(zone.value).day > 15 ? 2 : 1
})

function setHalf(next: string): void {
  void router.replace({ query: { ...route.query, half: next } })
}

const halfOptions = computed<SegmentOption[]>(() => {
  const lastDay = DateTime.fromFormat(month.value, 'yyyy-MM').daysInMonth
  return [
    { value: '1', label: '1–15' },
    { value: '2', label: `16–${lastDay}` },
  ]
})

const {
  data: invoices,
  loading,
  error,
  retry,
} = adminFigures(
  useQuery(() => adminFinanceInvoicesQuery({ month: month.value, half: half.value })),
  (e) => toast.error(extractApiError(e, t('common.loadError'))),
)

const period = computed(() =>
  invoices.value ? formatPeriod(invoices.value.period_start, invoices.value.period_end) : '',
)

const companyInUrl = useUrlSelection('company')
const layout = useSplitLayout(() => companyInUrl.urlId.value !== null)
const { medium } = useConsoleWidth()

// An empty period has no invoice to put next to the list.
const pane = computed(() => (invoices.value?.items.length === 0 ? 'list' : layout.pane.value))
// The list is the wider column where there is room for its five columns; the
// open invoice keeps room for its outcome filter.
const listWidth = computed(() => (medium.value ? layout.listWidth(430, 390) : 560))

const selected = computed<FinanceInvoiceRow | null>(() => {
  const items = invoices.value?.items ?? []
  const asked = items.find((item) => item.company_id === companyInUrl.urlId.value)
  if (asked) return asked
  return layout.single.value ? null : (items[0] ?? null)
})

function open(row: CompanyRow): void {
  companyInUrl.select(row.id)
}

function money(cents: number): string {
  return formatReportMoney(cents, invoices.value?.currency ?? '')
}

function price(item: FinanceInvoiceRow): string {
  if (item.price_state !== 'single') return t(`console.finance.unit.${item.price_state}`)
  return item.unit_price_cents === null ? '—' : money(item.unit_price_cents)
}

const rows = computed<CompanyRow[]>(() =>
  (invoices.value?.items ?? []).map((item) => ({
    id: item.company_id,
    company: item.company_name,
    sessions: formatCount(item.sessions),
    price: price(item),
    amount: item.amount_cents === null ? '—' : money(item.amount_cents),
    status: item.status,
  })),
)

const footer = computed<CompanyRow | undefined>(() => {
  const i = invoices.value
  if (!i) return undefined
  return {
    id: 'total',
    company: t('console.finance.invoices.total'),
    sessions: formatCount(i.total_sessions),
    price: '',
    amount: money(i.total_amount_cents),
    status: null,
  }
})

// Under 1400 px the price is read in the open invoice and the status goes under the name.
const columns = computed<ConsoleTableColumn[]>(() => {
  const label = (key: string): string => t(`console.finance.invoices.columns.${key}`)
  const number = (key: string, width: number) => ({
    key,
    label: label(key),
    width,
    align: 'end' as const,
  })
  return [
    { key: 'company', label: label('company') },
    number('sessions', 44),
    ...(medium.value ? [] : [number('price', 64)]),
    number('amount', 88),
    ...(medium.value ? [] : [{ key: 'status', label: label('status'), width: 144 }]),
  ]
})
</script>

<style scoped>
.finance-invoices {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  gap: var(--space-4);
  min-height: 0;
}

.finance-invoices__table :deep(.console-table__row) {
  gap: var(--space-3);
}

/* The table head is secondary text on the grey strip, under 4.5:1: primary. */
.finance-invoices__table :deep(.console-table__row--head) {
  color: var(--velo-text-primary);
}

/* The folded menu's list is narrow: the status badge under the name needs the room. */
@media (max-width: 1199px) {
  .finance-invoices__table :deep(.console-table__row) {
    gap: var(--space-2);
  }
}

.finance-invoices__company {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-1);
  min-width: 0;
  overflow-wrap: anywhere;
}

.finance-invoices__amount {
  font-weight: var(--velo-fw-medium);
}

.finance-invoices__back {
  align-self: flex-start;
  flex-shrink: 0;
  margin-bottom: var(--space-3);
}
</style>
