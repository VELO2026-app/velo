<!--
  VELO Frontend -- AccrualsPanel (FE-355)

  What the masters are owed for a month (Figma "Finance / master accruals /
  1440"): the month in the URL, the figures over all masters, then one row per
  master with the sessions held, the sessions paid for, the rate and the sum,
  and the totals under them.

  Every count and sum arrives ready from the data layer (api/financeReports.ts);
  the panel only writes them. The payout column and tile show only while the
  data has payouts (`totals.paid_cents` is not null). The Excel button stays
  off until the backend exports the file (BE-251).

  Background refetch keeps the figures on screen; a failed one is told once.
-->

<template>
  <div class="finance-accruals" data-testid="finance-accruals">
    <FinanceBar />

    <ConsoleLoading v-if="loading" />

    <VEmptyState
      v-else-if="error"
      icon="warning"
      :title="t('common.loadFailed')"
      :description="error"
    >
      <VButton size="sm" variant="outline" @click="retry">{{ t('common.retry') }}</VButton>
    </VEmptyState>

    <template v-else-if="accruals">
      <FinanceTiles :tiles="tiles" testid="accruals-tile" />

      <ConsoleCard flush>
        <ConsoleTable
          class="finance-accruals__table"
          :columns="columns"
          :rows="rows"
          :footer="footer"
          :label="t('console.finance.accruals.tableLabel')"
        >
          <template #cell-master="{ row }">
            <PersonCell v-if="row.master" :name="row.master.name" :sub="row.master.methods" />
            <span v-else>{{ row.title }}</span>
          </template>
          <template #cell-accrued="{ row }">
            <span class="finance-accruals__sum">{{ row.accrued }}</span>
          </template>
          <template #cell-payout="{ row }">
            <template v-if="row.master">
              <ConsoleBadge v-if="row.payout" :tone="PAYOUT_TONES[row.payout]">
                {{ t(`console.finance.accruals.payout.${row.payout}`) }}
              </ConsoleBadge>
              <span v-else>—</span>
            </template>
          </template>
          <template #empty>{{ t('console.finance.accruals.empty') }}</template>
        </ConsoleTable>
      </ConsoleCard>

      <p class="finance-accruals__info">{{ t('console.finance.accruals.info') }}</p>
    </template>
  </div>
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
import FinanceBar from '@/components/console/finance/FinanceBar.vue'
import FinanceTiles, { type FinanceTile } from '@/components/console/finance/FinanceTiles.vue'
import { formatReportMoney } from '@/components/console/finance/reportFormat'
import PersonCell from '@/components/console/people/PersonCell.vue'
import type { FinanceAccrualRow, FinancePayoutStatus } from '@/api/financeReports'
import { useUrlMonth } from '@/composables/console/useUrlMonth'
import { adminFigures, adminFinanceAccrualsQuery } from '@/composables/queries/admin'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'
import type { ConsoleTone } from '@/utils/console/tone'
import { formatCount } from '@/utils/format'

const PAYOUT_TONES: Record<FinancePayoutStatus, ConsoleTone> = {
  paid: 'success',
  partial: 'warning',
  due: 'info',
}

/** One table row: a master, or the totals under them. */
interface AccrualTableRow extends Record<string, unknown> {
  id: string
  /** The master of the row; null -- the totals. */
  master: { name: string; methods: string } | null
  /** The totals row's caption. */
  title: string
  attended: string
  late: string
  payable: string
  rate: string
  accrued: string
  payout: FinancePayoutStatus | null
}

const toast = useToast()
const { month } = useUrlMonth()

const {
  data: accruals,
  loading,
  error,
  retry,
} = adminFigures(
  useQuery(() => adminFinanceAccrualsQuery(month.value)),
  (e) => toast.error(extractApiError(e, t('common.loadError'))),
)

function money(cents: number): string {
  return formatReportMoney(cents, accruals.value?.currency ?? '')
}

const hasPayouts = computed(() => accruals.value?.totals.paid_cents != null)

const tiles = computed<FinanceTile[]>(() => {
  const a = accruals.value
  if (!a) return []
  const { totals } = a
  const paid =
    totals.paid_cents === null
      ? []
      : [
          {
            id: 'paid',
            label: t('console.finance.accruals.tiles.paid'),
            value: money(totals.paid_cents),
            note:
              totals.remaining_cents === null
                ? ''
                : t('console.finance.accruals.tiles.remaining', {
                    amount: money(totals.remaining_cents),
                  }),
          },
        ]
  return [
    {
      id: 'accrued',
      label: t('console.finance.accruals.tiles.accrued'),
      value: money(totals.accrued_cents),
      note: t('console.finance.accruals.tiles.masters', { n: totals.masters }),
    },
    {
      id: 'payable',
      label: t('console.finance.accruals.tiles.payable'),
      value: formatCount(totals.payable_sessions),
      note: t('console.finance.accruals.tiles.split', {
        attended: formatCount(totals.attended),
        late: formatCount(totals.late_cancel_and_no_show),
      }),
    },
    {
      id: 'average',
      label: t('console.finance.accruals.tiles.average'),
      value: totals.average_rate_cents === null ? '—' : money(totals.average_rate_cents),
      note: t('console.finance.accruals.tiles.perSession'),
    },
    ...paid,
  ]
})

function rate(item: FinanceAccrualRow): string {
  if (item.rate_state !== 'single') return t(`console.finance.unit.${item.rate_state}`)
  return item.rate_cents === null ? '—' : money(item.rate_cents)
}

const rows = computed<AccrualTableRow[]>(() =>
  (accruals.value?.items ?? []).map((item) => ({
    id: item.master_id,
    master: { name: item.name, methods: item.methods.join(', ') },
    title: '',
    attended: formatCount(item.attended),
    late: formatCount(item.late_cancel_and_no_show),
    payable: formatCount(item.payable_sessions),
    rate: rate(item),
    accrued: money(item.accrued_cents),
    payout: item.payout_status,
  })),
)

const footer = computed<AccrualTableRow | undefined>(() => {
  const totals = accruals.value?.totals
  if (!totals) return undefined
  return {
    id: 'total',
    master: null,
    title: t('console.finance.accruals.total', { n: totals.masters }),
    attended: formatCount(totals.attended),
    late: formatCount(totals.late_cancel_and_no_show),
    payable: formatCount(totals.payable_sessions),
    rate: '',
    accrued: money(totals.accrued_cents),
    payout: null,
  }
})

// On a tablet the two columns that make up "payable" go; the tile keeps their sums.
const columns = computed<ConsoleTableColumn[]>(() => {
  const label = (key: string): string => t(`console.finance.accruals.columns.${key}`)
  const number = (key: string, width: number) => ({
    key,
    label: label(key),
    width,
    align: 'end' as const,
  })
  return [
    { key: 'master', label: label('master') },
    { ...number('attended', 88), secondary: true },
    { ...number('late', 176), secondary: true },
    number('payable', 96),
    number('rate', 72),
    number('accrued', 104),
    ...(hasPayouts.value ? [{ key: 'payout', label: label('payout'), width: 120 }] : []),
  ]
})
</script>

<style scoped>
.finance-accruals {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.finance-accruals__table :deep(.console-table__row) {
  gap: var(--space-3);
}

/* The table head is secondary text on the grey strip, under 4.5:1: primary. */
.finance-accruals__table :deep(.console-table__row--head) {
  color: var(--velo-text-primary);
}

/* A tablet leaves the name little room: it wraps instead of being cut. */
.finance-accruals__table :deep(.person-cell__name) {
  white-space: normal;
}

@media (max-width: 899px) {
  .finance-accruals__table :deep(.console-table__row) {
    gap: var(--space-2);
  }
}

.finance-accruals__sum {
  font-weight: var(--velo-fw-medium);
}

.finance-accruals__info {
  margin: 0;
  padding: var(--space-3) var(--space-4);
  border-radius: var(--velo-radius-10);
  background: var(--velo-glass-blue-15);
  font-size: var(--velo-fs-12);
  color: var(--velo-text-primary);
}
</style>
