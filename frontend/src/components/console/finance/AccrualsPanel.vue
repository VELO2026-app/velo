<!--
  VELO Frontend -- AccrualsPanel (FE-355)

  What the masters are owed for a month (Figma "Finance / master accruals /
  1440"): the month in the URL, the figures over all masters, then one row per
  master with the sessions held, the sessions paid for, the company events
  (BE-323), the rate of a session and the sum, and the totals under them.

  An event is paid at its own agreed rate and counted apart from the sessions.
  The API gives the events of a master as a count: no line of its own per
  event. A sum is missing while a session or an event has no rate; the totals
  leave such a master out and say how many such there are.

  Every count and sum arrives ready from the data layer (api/financeReports.ts);
  the panel only writes them. The Excel button stays off until the backend
  exports the file (BE-251).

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
import ConsoleCard from '@/components/console/ConsoleCard.vue'
import ConsoleLoading from '@/components/console/ConsoleLoading.vue'
import ConsoleTable, { type ConsoleTableColumn } from '@/components/console/ConsoleTable.vue'
import FinanceBar from '@/components/console/finance/FinanceBar.vue'
import FinanceTiles, { type FinanceTile } from '@/components/console/finance/FinanceTiles.vue'
import { formatReportMoney } from '@/components/console/finance/reportFormat'
import PersonCell from '@/components/console/people/PersonCell.vue'
import { isAccrualRateState } from '@/api/financeReports'
import type { AccrualRow } from '@/api/types'
import { useUrlMonth } from '@/composables/console/useUrlMonth'
import { adminFigures, adminFinanceAccrualsQuery } from '@/composables/queries/admin'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'
import { formatCount } from '@/utils/format'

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
  events: string
  rate: string
  accrued: string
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

const tiles = computed<FinanceTile[]>(() => {
  const a = accruals.value
  if (!a) return []
  const { totals } = a
  const masters = t('console.finance.accruals.tiles.masters', { n: totals.masters })
  return [
    {
      id: 'accrued',
      label: t('console.finance.accruals.tiles.accrued'),
      value: money(totals.accrued_cents),
      note:
        totals.masters_without_rate > 0
          ? `${masters} · ${t('console.finance.accruals.tiles.withoutRate', {
              n: totals.masters_without_rate,
            })}`
          : masters,
    },
    {
      id: 'payable',
      label: t('console.finance.accruals.tiles.payable'),
      value: formatCount(totals.payable_sessions),
      note: t('console.finance.accruals.tiles.allMasters'),
    },
    {
      id: 'average',
      label: t('console.finance.accruals.tiles.average'),
      value: totals.average_rate_cents === null ? '—' : money(totals.average_rate_cents),
      note: t('console.finance.accruals.tiles.perSession'),
    },
    {
      id: 'events',
      label: t('console.finance.accruals.tiles.events'),
      value: formatCount(totals.events),
      note: t('console.finance.accruals.tiles.eventsNote'),
    },
  ]
})

/** The rate of one session; events alone and nothing at all have none. */
function rate(item: AccrualRow): string {
  const state = item.rate_state
  // A state a newer backend sends and the screen has no word for.
  if (!isAccrualRateState(state)) return '—'
  if (state === 'mixed' || state === 'missing') return t(`console.finance.unit.${state}`)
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
    events: formatCount(item.events),
    rate: rate(item),
    accrued: item.accrued_cents === null ? '—' : money(item.accrued_cents),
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
    events: formatCount(totals.events),
    rate: '',
    accrued: money(totals.accrued_cents),
  }
})

// On a tablet the two columns of session outcomes go; "payable" stays.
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
    number('events', 104),
    number('rate', 88),
    number('accrued', 104),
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
