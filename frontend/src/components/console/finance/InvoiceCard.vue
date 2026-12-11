<!--
  VELO Frontend -- InvoiceCard (FE-354)

  One company's invoice of a half of a month, next to the list of companies:
  the sum and what it is made of, the events and the sessions behind it (all
  sessions, or one outcome), the "issued" mark and the company's Excel file.

  The card is how a sum is checked. An event for a company (BE-323) is a line
  of its own at its agreed price, whoever came; its bookings are not among the
  sessions. The sessions are the billable ones, and where one price does not
  cover them each carries its own. An event line leads to the practice, where
  its price is agreed. Sums and counts arrive ready (api/financeReports.ts).

  Every line is dated by `session_date`, the instance's day, the one its price
  and its half are picked by: the zones of the admin and of the device do not
  move a line out of its period.

  The mark is off while the period runs and while a price is missing; the API
  answers 409 to both, and 404 to a mark of an invoice with nothing left to
  bill or of a company it no longer knows. Each of them means the invoice on
  screen is old: the list and the card are read again. An invoice marked issued
  says when its lines or its sum have changed since.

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
      <p
        v-if="invoice.changed_since_issue"
        class="invoice-card__note"
        data-testid="invoice-changed"
      >
        <ConsoleBadge tone="warning">{{ t('console.finance.invoices.changed') }}</ConsoleBadge>
      </p>

      <ConsoleTable
        v-if="eventRows.length > 0"
        class="invoice-card__events"
        :columns="eventColumns"
        :rows="eventRows"
        :label="t('console.finance.invoices.events.label')"
      >
        <template #cell-event="{ row }">
          <span class="invoice-card__who">
            <RouterLink
              v-if="eventsLink"
              class="invoice-card__link"
              :to="{ name: 'console-practices-detail', params: { id: row.id } }"
              >{{ row.title }}</RouterLink
            >
            <span v-else>{{ row.title }}</span>
            <span class="invoice-card__sub">{{ row.master }}</span>
          </span>
        </template>
      </ConsoleTable>

      <template v-if="hasSessions">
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
      </template>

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
          :disabled="blocked !== null"
          :loading="marking"
          :aria-describedby="blocked ? hintId : undefined"
          data-testid="invoice-mark"
          @click="mark(true)"
        >
          {{ t('console.finance.invoices.mark') }}
        </VButton>
        <ExportButton :label="t('console.finance.invoices.exportCompany')" />
        <p v-if="canManage && blocked" :id="hintId" class="invoice-card__note">
          {{ blocked }}
        </p>
      </div>
    </template>
  </ConsoleCard>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed, ref, useId } from 'vue'
import { RouterLink } from 'vue-router'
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
import { consoleFinanceReports } from '@/utils/console/options'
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

/** One event behind the invoice as the table writes it. */
interface EventRow extends Record<string, unknown> {
  /** The practice of the event. */
  id: string
  date: string
  title: string
  master: string
  price: string
}

const toast = useToast()
const zone = useViewerTimezone()
const queryCache = useQueryCache()
// The demo's events are invented: there is no practice to open.
const eventsLink = consoleFinanceReports() === null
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

/** A line's `session_date` is a bare day: read and written in UTC, no zone moves it. */
function lineDay(sessionDate: string): string {
  return formatDayMonth(sessionDate, 'UTC')
}

/** The price of one line, or that none is set. */
function linePrice(cents: number | null): string {
  return cents === null ? t('console.finance.unit.missing') : money(cents)
}

/**
 * "64 sessions x 40 + 2 events for 900" -- the price once, or why there is no
 * single one, and the events' own sum beside it.
 */
const formula = computed(() => {
  const i = invoice.value
  if (!i) return ''
  const state = i.price_state
  if (state === 'missing') return t('console.finance.invoices.sum.noPrice')
  if (state === 'empty') return t('console.finance.invoices.sum.nothing')
  const events =
    i.events > 0 && i.events_amount_cents !== null
      ? t('console.finance.invoices.sum.events', {
          n: i.events,
          amount: money(i.events_amount_cents),
        })
      : ''
  if (state === 'events') return events
  const sessions = t(`console.finance.invoices.sum.${state}`, {
    n: i.sessions,
    price: i.unit_price_cents === null ? '—' : money(i.unit_price_cents),
  })
  return events ? `${sessions} + ${events}` : sessions
})

/** Why the invoice cannot be marked issued, or null: it can, or it already is. */
const blocked = computed<string | null>(() => {
  const i = invoice.value
  if (i?.status === 'open') return t('console.finance.invoices.openHint')
  if (i?.status === 'due' && i.price_state === 'missing')
    return t('console.finance.invoices.priceMissingHint')
  return null
})

// An invoice of events alone has no session to filter or list.
const hasSessions = computed(() => {
  const i = invoice.value
  return i !== null && (i.sessions > 0 || i.events === 0)
})

const eventRows = computed<EventRow[]>(() =>
  (invoice.value?.event_lines ?? []).map((event) => ({
    id: event.practice_id,
    date: lineDay(event.session_date),
    title: event.practice_title,
    master: event.master_name,
    price: linePrice(event.price_cents),
  })),
)

const eventColumns = computed<ConsoleTableColumn[]>(() => {
  const label = (key: string): string => t(`console.finance.invoices.events.${key}`)
  return [
    { key: 'date', label: label('date'), width: 48 },
    { key: 'event', label: label('event') },
    { key: 'price', label: label('price'), width: 96, align: 'end' },
  ]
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
      date: lineDay(line.session_date),
      member: line.member_name,
      practice: line.practice_title,
      outcome: line.outcome,
      price: linePrice(line.price_cents),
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

/** Why the server refused because its invoice differs from the one on screen, or null. */
function outdatedReason(e: unknown): string | null {
  if (!(e instanceof ApiResponseError)) return null
  // Its last session or event left the half after the card was read; or the
  // company is gone (a deleted school takes its events with it).
  if (e.code === 'invoice_not_found' || e.code === 'company_not_found')
    return t('console.finance.invoices.notInPeriod')
  if (e.status !== 409) return null
  return e.code === 'price_missing'
    ? t('console.finance.invoices.priceMissingHint')
    : t('console.finance.invoices.periodOpen')
}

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
    const outdated = outdatedReason(e)
    if (outdated !== null) {
      toast.error(outdated)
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

.invoice-card__events :deep(.console-table__row),
.invoice-card__lines :deep(.console-table__row) {
  gap: var(--space-3);
}

/* The table head is secondary text on the grey strip, under 4.5:1: primary. */
.invoice-card__events :deep(.console-table__row--head),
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

.invoice-card__link {
  color: var(--velo-text-primary);
  text-decoration: underline;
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
