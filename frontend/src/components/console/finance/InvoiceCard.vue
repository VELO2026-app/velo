<!--
  VELO Frontend -- InvoiceCard (FE-354)

  One company's invoice of a half of a month, next to the list of companies:
  the sum and what it is made of, the sessions behind it (all, or one outcome),
  the "issued" mark and the company's Excel file.

  The card is how a sum is checked: the sessions are the billable ones, and
  where one price does not cover them each carries its own. Sums and counts
  arrive ready (api/financeReports.ts). The mark is off while the period runs;
  the API answers 409 to it then.

  The caller keys the card by company and period, so the filter and a running
  mark belong to one invoice. Background refetch keeps the sessions on screen;
  a failed one is told once.
-->

<template>
  <ConsoleCard :title="`${name} · ${period}`" class="invoice-card" data-testid="invoice-card">
    <ConsoleLoading v-if="loading" />

    <VEmptyState
      v-else-if="error"
      icon="warning"
      :title="t('common.loadFailed')"
      :description="error"
    >
      <VButton size="sm" variant="outline" @click="retry">{{ t('common.retry') }}</VButton>
    </VEmptyState>

    <template v-else-if="invoice">
      <div class="invoice-card__sum" data-testid="invoice-sum">
        <span class="invoice-card__formula">{{ formula }}</span>
        <span class="invoice-card__amount">{{ amount }}</span>
      </div>
      <p v-if="invoice.issued_at" class="invoice-card__note" data-testid="invoice-issued">
        {{ t('console.finance.invoices.issuedOn', { date: formatDay(invoice.issued_at, zone) }) }}
      </p>

      <VSegment
        compact
        scrollable
        :model-value="outcome"
        :options="outcomeOptions"
        :aria-label="t('console.finance.invoices.filterLabel')"
        @update:model-value="setOutcome"
      />

      <ConsoleTable
        class="invoice-card__lines"
        :columns="columns"
        :rows="rows"
        :label="t('console.finance.invoices.lines.label')"
      >
        <template #cell-who="{ row }">
          <span class="invoice-card__who">
            <span>{{ row.member }}</span>
            <span class="invoice-card__sub">{{ row.practice }}</span>
          </span>
        </template>
        <template #cell-outcome="{ row }">
          <ConsoleBadge :tone="OUTCOME_TONES[row.outcome]">
            {{ t(`console.finance.invoices.outcome.${row.outcome}`) }}
          </ConsoleBadge>
        </template>
        <template #empty>{{ t('console.finance.invoices.lines.empty') }}</template>
      </ConsoleTable>

      <div class="invoice-card__actions">
        <VButton
          v-if="canManage && invoice.status === 'issued'"
          size="sm"
          variant="outline"
          :loading="marking"
          data-testid="invoice-unmark"
          @click="mark(false)"
        >
          {{ t('console.finance.invoices.unmark') }}
        </VButton>
        <VButton
          v-else-if="canManage"
          size="sm"
          :disabled="invoice.status === 'open'"
          :loading="marking"
          :aria-describedby="invoice.status === 'open' ? hintId : undefined"
          data-testid="invoice-mark"
          @click="mark(true)"
        >
          {{ t('console.finance.invoices.mark') }}
        </VButton>
        <ExportButton :label="t('console.finance.invoices.exportCompany')" />
        <p v-if="canManage && invoice.status === 'open'" :id="hintId" class="invoice-card__note">
          {{ t('console.finance.invoices.openHint') }}
        </p>
      </div>
    </template>
  </ConsoleCard>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed, ref, useId } from 'vue'
import { useQuery, useQueryCache } from '@pinia/colada'
import { VButton, VEmptyState, VSegment } from '@/components/ui'
import type { SegmentOption } from '@/components/ui'
import ConsoleBadge from '@/components/console/ConsoleBadge.vue'
import ConsoleCard from '@/components/console/ConsoleCard.vue'
import ConsoleLoading from '@/components/console/ConsoleLoading.vue'
import ConsoleTable, { type ConsoleTableColumn } from '@/components/console/ConsoleTable.vue'
import ExportButton from '@/components/console/finance/ExportButton.vue'
import { formatDay, formatDayMonth } from '@/components/console/finance/financeFormat'
import { formatReportMoney } from '@/components/console/finance/reportFormat'
import { ApiResponseError } from '@/api/client'
import {
  setFinanceInvoiceIssued,
  type FinanceHalf,
  type FinanceSessionOutcome,
} from '@/api/financeReports'
import { useConsoleAccess } from '@/composables/console/useConsoleAccess'
import {
  ADMIN_INVALIDATES,
  adminFigures,
  adminFinanceInvoiceQuery,
  useAdminMutation,
} from '@/composables/queries/admin'
import { invalidateKeys } from '@/composables/queries/invalidation'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'
import { useViewerTimezone } from '@/composables/useViewerTimezone'
import type { ConsoleTone } from '@/utils/console/tone'
import { formatCount } from '@/utils/format'

const props = defineProps<{
  /** The company. */
  companyId: string
  /** Its name, for the title while the invoice loads. */
  name: string
  /** The month, `YYYY-MM`. */
  month: string
  /** Which half of it. */
  half: FinanceHalf
  /** The period in words. */
  period: string
}>()

const OUTCOMES: readonly FinanceSessionOutcome[] = ['attended', 'late_cancel', 'no_show']
const OUTCOME_TONES: Record<FinanceSessionOutcome, ConsoleTone> = {
  attended: 'success',
  late_cancel: 'warning',
  no_show: 'error',
}

type OutcomeFilter = 'all' | FinanceSessionOutcome

/** One billable session as the table writes it. */
interface LineRow extends Record<string, unknown> {
  id: string
  date: string
  member: string
  practice: string
  outcome: FinanceSessionOutcome
  price: string
}

const toast = useToast()
const zone = useViewerTimezone()
const queryCache = useQueryCache()
// A role that only views Finance reads the invoice: no "issued" mark.
const { manages } = useConsoleAccess()
const canManage = computed(() => manages('finance'))

const {
  data: invoice,
  loading,
  error,
  retry,
} = adminFigures(
  useQuery(() =>
    adminFinanceInvoiceQuery({
      companyId: props.companyId,
      month: props.month,
      half: props.half,
    }),
  ),
  (e) => toast.error(extractApiError(e, t('common.loadError'))),
)

function money(cents: number): string {
  return formatReportMoney(cents, invoice.value?.currency ?? '')
}

/** "64 sessions x 40" -- the price once, or why there is no single one. */
const formula = computed(() => {
  const i = invoice.value
  if (!i) return ''
  return t(`console.finance.invoices.sum.${i.price_state}`, {
    n: i.sessions,
    price: i.unit_price_cents === null ? '—' : money(i.unit_price_cents),
  })
})

const amount = computed(() => {
  const cents = invoice.value?.amount_cents
  return cents == null ? '—' : money(cents)
})

const outcome = ref<OutcomeFilter>('all')

const outcomeOptions = computed<SegmentOption[]>(() => {
  const i = invoice.value
  if (!i) return []
  const option = (value: OutcomeFilter, count: number) => ({
    value,
    label: `${t(`console.finance.invoices.filter.${value}`)} · ${formatCount(count)}`,
  })
  return [option('all', i.sessions), ...OUTCOMES.map((value) => option(value, i.counts[value]))]
})

function setOutcome(value: string): void {
  outcome.value = value as OutcomeFilter
}

const rows = computed<LineRow[]>(() =>
  (invoice.value?.lines ?? [])
    .filter((line) => outcome.value === 'all' || line.outcome === outcome.value)
    .map((line) => ({
      id: line.booking_id,
      date: formatDayMonth(line.scheduled_at, zone.value),
      member: line.member_name,
      practice: line.practice_title,
      outcome: line.outcome,
      price: line.price_cents === null ? '—' : money(line.price_cents),
    })),
)

const columns = computed<ConsoleTableColumn[]>(() => {
  const label = (key: string): string => t(`console.finance.invoices.lines.${key}`)
  // One price is in the line over the table; several are checked session by session.
  const ownPrices = invoice.value !== null && invoice.value.price_state !== 'single'
  return [
    { key: 'date', label: label('date'), width: 48 },
    { key: 'who', label: label('who') },
    ...(ownPrices
      ? [{ key: 'price', label: label('price'), width: 72, align: 'end' as const }]
      : []),
    { key: 'outcome', label: label('outcome'), width: 150 },
  ]
})

const hintId = useId()

const { mutateAsync, asyncStatus } = useAdminMutation('setInvoiceIssued', (issued: boolean) =>
  setFinanceInvoiceIssued(props.companyId, props.month, props.half, issued),
)
const marking = computed(() => asyncStatus.value === 'loading')

async function mark(issued: boolean): Promise<void> {
  if (marking.value) return
  try {
    await mutateAsync(issued)
    toast.success(
      issued ? t('console.finance.invoices.marked') : t('console.finance.invoices.unmarked'),
    )
  } catch (e) {
    if (e instanceof ApiResponseError && e.status === 409) {
      // The period still runs on the server: show the statuses it has.
      toast.error(t('console.finance.invoices.periodOpen'))
      void invalidateKeys(queryCache, ADMIN_INVALIDATES.setInvoiceIssued)
      return
    }
    toast.error(extractApiError(e, t('console.finance.invoices.markFailed')))
  }
}
</script>

<style scoped>
.invoice-card {
  flex: 0 0 auto;
}

.invoice-card__sum {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  padding: var(--space-3) var(--space-4);
  border-radius: var(--velo-radius-10);
  background: var(--velo-bg-subtle);
}

.invoice-card__formula {
  font-size: var(--velo-fs-14);
  color: var(--velo-text-primary);
}

.invoice-card__amount {
  font-size: var(--velo-fs-22);
  color: var(--velo-text-primary);
  -webkit-text-stroke: var(--velo-text-stroke-strong);
}

.invoice-card__note {
  margin: 0;
  font-size: var(--velo-fs-12);
  color: var(--velo-text-secondary);
}

/* Four outcomes with their counts: tighter pills keep them next to the list. */
.invoice-card :deep(.v-segment--compact .v-segment__item) {
  padding-inline: var(--space-2);
}

.invoice-card__lines :deep(.console-table__row) {
  gap: var(--space-3);
}

/* The table head is secondary text on the grey strip, under 4.5:1: primary. */
.invoice-card__lines :deep(.console-table__row--head) {
  color: var(--velo-text-primary);
}

.invoice-card__who {
  display: flex;
  flex-direction: column;
  min-width: 0;
  overflow-wrap: anywhere;
}

.invoice-card__sub {
  font-size: var(--velo-fs-12);
  color: var(--velo-text-secondary);
}

/* A period can hold dozens of sessions: the mark stays in reach under them.
   The pane's bottom padding (the room for the card shadow, ConsoleSplit) holds
   a sticky box up by as much, so the offset takes it back: no rows under the bar. */
.invoice-card__actions {
  position: sticky;
  bottom: calc(-1 * var(--split-room-bottom));
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-3);
  margin-bottom: calc(-1 * var(--space-5));
  padding: var(--space-3) 0 var(--space-5);
  background: var(--velo-bg-card-solid);
}

/* In a low window the bar would take most of the pane: it stays at the end. */
@media (max-height: 639px) {
  .invoice-card__actions {
    position: static;
  }
}
</style>
