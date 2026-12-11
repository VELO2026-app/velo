<!--
  VELO Frontend -- ReportPanel (FE-353)

  The month report of the Finance module (Figma "Finance / month report /
  1440"): the month in the URL, four figures (revenue, the masters' fees,
  margin, billable sessions), the revenue by segment -- the private clients'
  split by service kind -- and six months of revenue and margin.

  Every figure arrives ready from the data layer (api/financeReports.ts); the
  panel only writes them. The two segments are counted differently (BE-250):
  the companies' from sessions and prices, the private clients' from the money
  paid in the app, so a kind may carry money with no billable session. A company
  event is not a session: the companies' line counts events apart.

  A company with no price, or a master with no rate, leaves the revenue or the
  fees incomplete: a notice over the figures says how many. The Excel button
  saves the table of the month on screen (financeSheets.ts).

  Background refetch keeps the figures on screen; a failed one is told once. A
  month with nothing in it shows its zero figures and says so in the table's
  place.
-->

<template>
  <div class="finance-report" data-testid="finance-report">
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

    <template v-else-if="report">
      <ul v-if="gaps.length" class="finance-report__gaps" data-testid="report-gaps">
        <li v-for="gap in gaps" :key="gap">{{ gap }}</li>
      </ul>

      <FinanceTiles :tiles="tiles" testid="report-tile" />

      <div class="finance-report__cards">
        <ConsoleCard
          :title="t('console.finance.report.table.title')"
          :note="t('console.finance.report.table.note')"
        >
          <ConsoleTable
            :columns="columns"
            :rows="rows"
            :label="t('console.finance.report.table.title')"
          >
            <template #cell-label="{ row }">
              <span
                class="finance-report__cell"
                :class="[`finance-report__cell--${row.kind}`, toneClass(row.tone)]"
                >{{ row.label
                }}<span v-if="row.events" class="finance-report__events">{{
                  row.events
                }}</span></span
              >
            </template>
            <template #cell-sessions="{ row }">
              <span
                class="finance-report__cell"
                :class="[`finance-report__cell--${row.kind}`, toneClass(row.tone)]"
                >{{ row.sessions }}</span
              >
            </template>
            <template #cell-revenue="{ row }">
              <span
                class="finance-report__cell"
                :class="[`finance-report__cell--${row.kind}`, toneClass(row.tone)]"
                >{{ row.revenue }}</span
              >
            </template>
            <template #cell-share="{ row }">
              <span v-if="row.share !== undefined" class="finance-report__share">
                <span class="finance-report__track" aria-hidden="true">
                  <span class="finance-report__fill" :style="{ width: `${row.share ?? 0}%` }" />
                </span>
                <span class="finance-report__percent">{{
                  row.share === null ? '—' : `${row.share}%`
                }}</span>
              </span>
            </template>
            <template #cell-change="{ row }">
              <span
                v-if="row.change !== undefined"
                class="finance-report__change"
                :class="changeClass(row.change)"
                >{{ row.change === null ? '—' : formatChange(row.change) }}</span
              >
            </template>
            <template #empty>{{ t('console.finance.report.empty') }}</template>
          </ConsoleTable>
        </ConsoleCard>

        <ConsoleCard :title="t('console.finance.report.chart.title')">
          <MonthsChart :series="report.series" :currency="report.currency" />
          <p class="finance-report__info">{{ t('console.finance.report.info') }}</p>
        </ConsoleCard>
      </div>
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
import {
  reportGaps,
  reportLines,
  reportVersus,
  type ReportLine,
} from '@/components/console/finance/financeRows'
import { reportSheet } from '@/components/console/finance/financeSheets'
import FinanceTiles, { type FinanceTile } from '@/components/console/finance/FinanceTiles.vue'
import MonthsChart from '@/components/console/finance/MonthsChart.vue'
import {
  capitalize,
  formatChange,
  formatReportMoney,
} from '@/components/console/finance/reportFormat'
import { useUrlMonth } from '@/composables/console/useUrlMonth'
import { adminFigures, adminFinanceReportQuery } from '@/composables/queries/admin'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'
import { formatCount } from '@/utils/format'

/** One table row: a revenue line, or the total, the fees and the margin under them. */
interface ReportRow extends Record<string, unknown> {
  id: string
  kind: ReportLine['kind']
  label: string
  /** "2 events" under the label; empty -- the line has none. */
  events: string
  sessions: string
  revenue: string
  /** undefined -- the row has no share cell; null -- no figure (a dash). */
  share: number | null | undefined
  change: number | null | undefined
  /** The margin row's gain or loss colour; the other rows have their kind's. */
  tone?: 'gain' | 'loss' | undefined
}

const toast = useToast()
const { month } = useUrlMonth()

const {
  data: report,
  loading,
  error,
  retry,
} = adminFigures(
  useQuery(() => adminFinanceReportQuery(month.value)),
  (e) => toast.error(extractApiError(e, t('common.loadError'))),
)

const sheet = computed(() => {
  const r = report.value
  return r ? () => reportSheet(r) : null
})

/** "vs October": the month before the one on screen. */
const versus = computed(() => reportVersus(month.value))

function money(cents: number): string {
  return formatReportMoney(cents, report.value?.currency ?? '')
}

/** "43% of revenue"; a loss takes the same minus sign as the amounts. */
function shareNote(percent: number | null): string {
  if (percent === null) return ''
  return t('console.finance.report.ofRevenue', { percent: String(percent).replace('-', '−') })
}

const gaps = computed<string[]>(() => (report.value ? reportGaps(report.value) : []))

/** A margin is coloured by its sign: gain, loss, or neither at zero. */
function marginTone(cents: number): 'gain' | 'loss' | undefined {
  if (cents === 0) return undefined
  return cents > 0 ? 'gain' : 'loss'
}

function toneClass(tone: ReportRow['tone']): string {
  return tone === undefined ? '' : `finance-report__margin--${tone}`
}

const tiles = computed<FinanceTile[]>(() => {
  const r = report.value
  if (!r) return []
  return [
    {
      id: 'revenue',
      label: t('console.finance.report.revenue'),
      value: money(r.revenue_cents),
      note:
        r.revenue_change_pct === null
          ? ''
          : `${formatChange(r.revenue_change_pct)} ${versus.value}`,
    },
    {
      id: 'costs',
      label: t('console.finance.report.costs'),
      value: money(r.master_costs_cents),
      note: shareNote(r.master_costs_share_pct),
    },
    {
      id: 'margin',
      label: t('console.finance.report.margin'),
      value: money(r.margin_cents),
      tone: marginTone(r.margin_cents),
      note: shareNote(r.margin_share_pct),
    },
    {
      id: 'sessions',
      label: t('console.finance.report.sessions'),
      value: formatCount(r.billable_sessions),
      note: t('console.finance.report.lateOfThem', { n: r.late_cancel_and_no_show_sessions }),
    },
  ]
})

function toRow(line: ReportLine): ReportRow {
  return {
    id: line.id,
    kind: line.kind,
    label: line.label,
    events: line.events,
    sessions: line.sessions === null ? '' : formatCount(line.sessions),
    revenue: money(line.revenue_cents),
    share: line.share,
    change: line.change,
    tone: line.kind === 'margin' ? marginTone(line.revenue_cents) : undefined,
  }
}

const rows = computed<ReportRow[]>(() => (report.value ? reportLines(report.value).map(toRow) : []))

const columns = computed<ConsoleTableColumn[]>(() => {
  return [
    { key: 'label', label: t('console.finance.report.table.line') },
    { key: 'sessions', label: t('console.finance.report.table.sessions'), width: 64, align: 'end' },
    { key: 'revenue', label: t('console.finance.report.revenue'), width: 112, align: 'end' },
    { key: 'share', label: t('console.finance.report.table.share'), width: 132, secondary: true },
    { key: 'change', label: capitalize(versus.value), width: 92, align: 'end' },
  ]
})

function changeClass(change: number | null): string {
  if (change === null || change === 0) return 'finance-report__change--flat'
  return change > 0 ? 'finance-report__change--up' : 'finance-report__change--down'
}
</script>

<style scoped>
.finance-report {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.finance-report__cards {
  display: grid;
  grid-template-columns: minmax(0, 2fr) minmax(0, 1fr);
  gap: var(--space-4);
  align-items: start;
}

.finance-report__cards :deep(.console-table__row) {
  gap: var(--space-3);
  min-height: var(--velo-size-46);
}

/* The table head is secondary text on the grey strip, under 4.5:1: primary. */
.finance-report__cards :deep(.console-table__row--head) {
  min-height: var(--velo-size-36);
  color: var(--velo-text-primary);
}

.finance-report__cell--segment,
.finance-report__cell--total,
.finance-report__cell--margin {
  font-weight: var(--velo-fw-medium);
}

.finance-report__cell--service {
  color: var(--velo-text-secondary);
}

/* The service kinds sit under their segment. */
:deep(.console-table__cell:first-child) .finance-report__cell--service {
  padding-left: var(--space-3);
}

.finance-report__events {
  display: block;
  font-size: var(--velo-fs-12);
  font-weight: var(--velo-fw-body);
  color: var(--velo-text-secondary);
}

/* The notice of the incomplete figures, as the console's other notices. */
.finance-report__gaps {
  margin: 0;
  padding: var(--space-3) var(--space-4);
  border-radius: var(--radius-md);
  background: var(--velo-warning-bg);
  font-size: var(--velo-fs-14);
  line-height: 1.5;
  list-style: none;
  color: var(--velo-text-primary);
}

.finance-report__cell--costs {
  color: var(--velo-danger-text);
}

/* Last of the text colours: the sign beats the colour of the row. */
.finance-report__margin--gain {
  color: var(--velo-success-text);
}

.finance-report__margin--loss {
  color: var(--velo-danger-text);
}

.finance-report__share {
  display: flex;
  flex: 1 1 auto;
  align-items: center;
  gap: var(--space-2);
}

.finance-report__track {
  position: relative;
  flex: 1 1 auto;
  height: var(--space-2);
  overflow: hidden;
  border-radius: var(--velo-radius-badge);
  background: var(--velo-glass-blue-15);
}

.finance-report__fill {
  position: absolute;
  inset: 0 auto 0 0;
  border-radius: var(--velo-radius-badge);
  background: var(--velo-teal-400);
}

.finance-report__percent {
  min-width: 32px;
  font-size: var(--velo-fs-12);
  color: var(--velo-text-secondary);
}

.finance-report__change--flat {
  color: var(--velo-text-secondary);
}

.finance-report__change--up {
  color: var(--velo-success-text);
}

.finance-report__change--down {
  color: var(--velo-danger-text);
}

.finance-report__info {
  margin: 0;
  padding: var(--space-3) var(--space-4);
  border-radius: var(--velo-radius-10);
  background: var(--velo-glass-blue-15);
  font-size: var(--velo-fs-12);
  color: var(--velo-text-primary);
}

/* Last, so it overrides the desktop columns above: the cards one under the other on a tablet. */
@media (max-width: 1199px) {
  .finance-report__cards {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
