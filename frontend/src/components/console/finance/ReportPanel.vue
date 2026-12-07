<!--
  VELO Frontend -- ReportPanel (FE-353)

  The month report of the Finance module (Figma "Finance / month report /
  1440"): the month in the URL, four figures (revenue, the masters' fees,
  margin, billable sessions), the revenue by segment and direction, and six
  months of revenue and margin.

  Every figure arrives ready from the data layer (api/financeReports.ts); the
  panel only writes them. The Excel button stays off until the backend exports
  the file (BE-251).

  Background refetch keeps the figures on screen; a failed one is told once. A
  month with no billable sessions shows its zero figures and says so in the
  table's place.
-->

<template>
  <div class="finance-report" data-testid="finance-report">
    <div class="finance-report__bar">
      <ConsoleStepper
        :label="formatMonth(month)"
        :prev-label="t('ui.prevMonth')"
        :next-label="t('ui.nextMonth')"
        :at-end="isCurrent"
        @step="step"
      />
      <div class="finance-report__export">
        <VButton size="sm" variant="outline" disabled :aria-describedby="hintId" :title="hint">
          <span class="finance-report__export-label">
            <IconShare :size="20" aria-hidden="true" />
            {{ t('console.finance.report.export') }}
          </span>
        </VButton>
        <span :id="hintId" class="velo-sr-only">{{ hint }}</span>
      </div>
    </div>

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
      <div class="finance-report__tiles">
        <ConsoleCard
          v-for="tile in tiles"
          :key="tile.id"
          class="finance-report__tile"
          :data-testid="`report-tile-${tile.id}`"
        >
          <span class="finance-report__label">{{ tile.label }}</span>
          <span class="finance-report__value" :class="tile.tone">{{ tile.value }}</span>
          <span v-if="tile.note" class="finance-report__note">{{ tile.note }}</span>
        </ConsoleCard>
      </div>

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
                :class="[`finance-report__cell--${row.kind}`, row.tone]"
                >{{ row.label }}</span
              >
            </template>
            <template #cell-sessions="{ row }">
              <span
                class="finance-report__cell"
                :class="[`finance-report__cell--${row.kind}`, row.tone]"
                >{{ row.sessions }}</span
              >
            </template>
            <template #cell-revenue="{ row }">
              <span
                class="finance-report__cell"
                :class="[`finance-report__cell--${row.kind}`, row.tone]"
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
import { computed, useId } from 'vue'
import { useQuery } from '@pinia/colada'
import { VButton, VEmptyState } from '@/components/ui'
import { IconShare } from '@/components/icons'
import ConsoleCard from '@/components/console/ConsoleCard.vue'
import ConsoleLoading from '@/components/console/ConsoleLoading.vue'
import ConsoleStepper from '@/components/console/ConsoleStepper.vue'
import ConsoleTable, { type ConsoleTableColumn } from '@/components/console/ConsoleTable.vue'
import MonthsChart from '@/components/console/finance/MonthsChart.vue'
import {
  capitalize,
  formatChange,
  formatMonth,
  formatReportMoney,
  previousMonthNumber,
} from '@/components/console/finance/reportFormat'
import type { FinanceRevenueFigures } from '@/api/financeReports'
import { useUrlMonth } from '@/composables/console/useUrlMonth'
import { adminFigures, adminFinanceReportQuery } from '@/composables/queries/admin'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'
import { formatCount } from '@/utils/format'

/** One table row: a revenue line, or the total, the fees and the margin under them. */
interface ReportRow extends Record<string, unknown> {
  id: string
  kind: 'segment' | 'direction' | 'total' | 'costs' | 'margin'
  label: string
  sessions: string
  revenue: string
  /** undefined -- the row has no share cell; null -- no figure (a dash). */
  share: number | null | undefined
  change: number | null | undefined
  /** The colour class of the margin row; the other rows have their kind's. */
  tone?: string
}

const toast = useToast()
const { month, isCurrent, step } = useUrlMonth()

const {
  data: report,
  loading,
  error,
  retry,
} = adminFigures(
  useQuery(() => adminFinanceReportQuery(month.value)),
  (e) => toast.error(extractApiError(e, t('common.loadError'))),
)

const hintId = useId()
const hint = computed(() => t('console.finance.report.exportHint'))

/** "vs October": the month before the one on screen (i18n:console.finance.report.versus.m10). */
const versus = computed(() =>
  t(`console.finance.report.versus.m${previousMonthNumber(month.value)}`),
)

function money(cents: number): string {
  return formatReportMoney(cents, report.value?.currency ?? '')
}

function shareNote(percent: number | null): string {
  return percent === null ? '' : t('console.finance.report.ofRevenue', { percent })
}

/** A margin is coloured by its sign: gain, loss, or neither at zero. */
function marginTone(cents: number): string {
  if (cents === 0) return ''
  return cents > 0 ? 'finance-report__margin--gain' : 'finance-report__margin--loss'
}

const tiles = computed(() => {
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

function lineRow(
  id: string,
  kind: 'segment' | 'direction',
  label: string,
  line: FinanceRevenueFigures,
): ReportRow {
  return {
    id,
    kind,
    label,
    sessions: formatCount(line.sessions),
    revenue: money(line.revenue_cents),
    share: line.share_pct,
    change: line.change_pct,
  }
}

const rows = computed<ReportRow[]>(() => {
  const r = report.value
  if (!r || r.segments.length === 0) return []
  const lines = r.segments.flatMap((segment) => [
    lineRow(
      segment.segment,
      'segment',
      t(`console.finance.report.segments.${segment.segment}`),
      segment,
    ),
    ...segment.directions.map((d) =>
      lineRow(`${segment.segment}-${d.direction}`, 'direction', d.label, d),
    ),
  ])
  const blank = { sessions: '', share: undefined, change: undefined }
  return [
    ...lines,
    {
      ...blank,
      id: 'total',
      kind: 'total',
      label: t('console.finance.report.total'),
      sessions: formatCount(r.billable_sessions),
      revenue: money(r.revenue_cents),
      change: r.revenue_change_pct,
    },
    {
      ...blank,
      id: 'costs',
      kind: 'costs',
      label: t('console.finance.report.costs'),
      // Shown as money going out; `|| 0` keeps a zero from reading "-0".
      revenue: money(-r.master_costs_cents || 0),
    },
    {
      ...blank,
      id: 'margin',
      kind: 'margin',
      label: t('console.finance.report.margin'),
      revenue: money(r.margin_cents),
      change: r.margin_change_pct,
      tone: marginTone(r.margin_cents),
    },
  ]
})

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

.finance-report__bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
}

/* VButton wraps its content in an inline span: the icon needs its own row. */
.finance-report__export-label {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
}

.finance-report__tiles {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: var(--space-4);
}

.finance-report__tile {
  gap: var(--space-1);
}

.finance-report__label {
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
}

.finance-report__value {
  font-size: var(--velo-fs-28);
  color: var(--velo-text-primary);
  -webkit-text-stroke: var(--velo-text-stroke-strong);
  overflow-wrap: anywhere;
}

.finance-report__note {
  font-size: var(--velo-fs-12);
  color: var(--velo-text-secondary);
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

.finance-report__cell--direction {
  color: var(--velo-text-secondary);
}

/* The directions sit under their segment. */
:deep(.console-table__cell:first-child) .finance-report__cell--direction {
  padding-left: var(--space-3);
}

.finance-report__cell--costs {
  color: var(--velo-danger-text);
}

/* Last of the text colours: the sign beats the colour of the tile or row. */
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

/* Last, so it overrides the desktop columns above: tiles two by two and the cards one under the other on a tablet. */
@media (max-width: 1199px) {
  .finance-report__tiles {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .finance-report__cards {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
