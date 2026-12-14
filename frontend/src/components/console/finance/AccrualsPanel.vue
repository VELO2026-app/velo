<!--
  VELO Frontend -- AccrualsPanel (FE-355)

  What the masters are owed for a month (Figma "Finance / master accruals /
  1440"): the month in the URL, the figures over all masters, then one row per
  master with the sessions held, the sessions paid for, the company events
  (BE-323), the rate of a session and the sum, and the totals under them.

  An event is paid at its own agreed rate and counted apart from the sessions.
  Each one is also a line of its own in a second table (BE-342): the master,
  the day, the event with its company and the rate agreed for it, which leads
  to the practice where that rate is set. The table is there only when a month
  has an event. A sum is missing while a session or an event has no rate; the
  totals leave such a master out and say how many such there are.

  Every count and sum arrives ready from the data layer (api/financeReports.ts);
  the panel only writes them. The Excel button saves both tables of the month on
  screen (financeSheets.ts).

  Background refetch keeps the figures on screen; a failed one is told once.
-->

<template>
  <div class="finance-accruals" data-testid="finance-accruals">
    <FinanceBar :sheet="sheet" />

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

      <ConsoleCard flush data-testid="accruals-masters">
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

      <ConsoleCard
        v-if="eventRows.length > 0"
        flush
        :title="t('console.finance.accruals.events.title')"
        data-testid="accruals-events"
      >
        <ConsoleTable
          class="finance-accruals__table finance-accruals__lines"
          :columns="eventColumns"
          :rows="eventRows"
          :label="t('console.finance.accruals.events.title')"
        >
          <template #cell-master="{ row }">
            <span class="finance-accruals__text">{{ row.master }}</span>
          </template>
          <template #cell-event="{ row }">
            <span class="finance-accruals__event">
              <RouterLink
                v-if="eventsLink"
                class="finance-accruals__link"
                :to="{ name: 'console-practices-detail', params: { id: row.practiceId } }"
                >{{ row.title }}</RouterLink
              >
              <span v-else>{{ row.title }}</span>
              <span class="finance-accruals__sub">{{ row.company }}</span>
            </span>
          </template>
        </ConsoleTable>
      </ConsoleCard>

      <p class="finance-accruals__info">{{ t('console.finance.accruals.info') }}</p>
    </template>
  </div>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed } from 'vue'
import { RouterLink } from 'vue-router'
import { useQuery } from '@pinia/colada'
import { VButton, VEmptyState } from '@/components/ui'
import ConsoleCard from '@/components/console/ConsoleCard.vue'
import ConsoleLoading from '@/components/console/ConsoleLoading.vue'
import ConsoleTable, { type ConsoleTableColumn } from '@/components/console/ConsoleTable.vue'
import FinanceBar from '@/components/console/finance/FinanceBar.vue'
import { formatDayMonth } from '@/components/console/finance/financeFormat'
import { accrualEvents, accrualRate } from '@/components/console/finance/financeRows'
import { accrualsSheet } from '@/components/console/finance/financeSheets'
import FinanceTiles, { type FinanceTile } from '@/components/console/finance/FinanceTiles.vue'
import { formatReportMoney } from '@/components/console/finance/reportFormat'
import PersonCell from '@/components/console/people/PersonCell.vue'
import type { AccrualRow } from '@/api/types'
import { useUrlMonth } from '@/composables/console/useUrlMonth'
import { adminFigures, adminFinanceAccrualsQuery } from '@/composables/queries/admin'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'
import { consoleFinanceReports } from '@/utils/console/options'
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

/** One company event as the second table writes it. */
interface EventTableRow extends Record<string, unknown> {
  id: string
  practiceId: string
  master: string
  date: string
  title: string
  company: string
  rate: string
}

const toast = useToast()
// The demo's events are invented: there is no practice to open.
const eventsLink = consoleFinanceReports() === null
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

const sheet = computed(() => {
  const a = accruals.value
  return a ? () => accrualsSheet(a) : null
})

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

function rate(item: AccrualRow): string {
  const value = accrualRate(item)
  return typeof value === 'number' ? money(value) : value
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

const eventRows = computed<EventTableRow[]>(() => {
  const a = accruals.value
  if (!a) return []
  return accrualEvents(a).map((event) => ({
    id: event.id,
    practiceId: event.practice_id,
    master: event.master,
    // A bare day of the instance: read and written in UTC, no zone moves it.
    date: formatDayMonth(event.session_date, 'UTC'),
    title: event.practice_title,
    company: event.company_name,
    rate: event.rate_cents === null ? t('console.finance.unit.missing') : money(event.rate_cents),
  }))
})

const eventColumns = computed<ConsoleTableColumn[]>(() => {
  const label = (key: string): string => t(`console.finance.accruals.events.${key}`)
  return [
    { key: 'master', label: t('console.finance.accruals.columns.master') },
    { key: 'date', label: label('date'), width: 48 },
    { key: 'event', label: label('event') },
    { key: 'rate', label: label('rate'), width: 96, align: 'end' },
  ]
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

/* An event's title wraps on a tablet: the lines keep off the row's rules. */
.finance-accruals__lines :deep(.console-table__row) {
  padding-block: var(--space-2);
}

.finance-accruals__text,
.finance-accruals__event {
  min-width: 0;
  overflow-wrap: anywhere;
}

.finance-accruals__event {
  display: flex;
  flex-direction: column;
}

.finance-accruals__sub {
  font-size: var(--velo-fs-12);
  color: var(--velo-text-secondary);
}

.finance-accruals__link {
  color: var(--velo-text-primary);
  text-decoration: underline;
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
