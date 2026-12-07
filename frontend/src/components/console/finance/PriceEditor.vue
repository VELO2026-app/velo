<!--
  VELO Frontend -- PriceEditor (FE-356)

  One price or rate: the new value and the day it holds from, then every value
  it has had. Used for the private consultation price, the default master rate,
  a master's rate and a company's session price.

  A change adds a period and leaves the earlier ones alone: the day must come
  after the start of the latest period, and the same value again is not a
  change. A server refusal for the day (409) is told and the history is read
  again. An untouched form follows a background refetch; a typed one keeps what
  was typed.
-->

<template>
  <div class="price-editor" data-testid="price-editor">
    <form class="price-editor__form" novalidate @submit.prevent="submit">
      <VInput
        :model-value="amount"
        kind="decimal"
        :label="amountLabel"
        :error="amountError"
        @update:model-value="typeAmount"
      >
        <template #suffix>{{ currencySign(priced.currency) }}</template>
      </VInput>
      <VInput
        :model-value="from"
        type="date"
        :min="earliest || undefined"
        :label="t('console.finance.prices.editor.from')"
        :error="fromError"
        @update:model-value="typeFrom"
      />
      <div class="price-editor__submit">
        <!-- An empty line as high as a field's label: the button stands level with the fields. -->
        <span class="price-editor__spacer" aria-hidden="true">&nbsp;</span>
        <VButton type="submit" variant="primary" :loading="saving" :disabled="saving">
          {{ t('console.finance.prices.editor.save') }}
        </VButton>
      </div>
    </form>

    <p class="price-editor__now" data-testid="price-current">{{ now }}</p>

    <ConsoleTable
      v-if="rows.length > 0"
      class="price-editor__history"
      :columns="columns"
      :rows="rows"
      :label="t('console.finance.prices.editor.history')"
    />
  </div>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed, ref, watch } from 'vue'
import { useQueryCache } from '@pinia/colada'
import { DateTime } from 'luxon'
import { VButton, VInput } from '@/components/ui'
import ConsoleTable, { type ConsoleTableColumn } from '@/components/console/ConsoleTable.vue'
import { formatDay, todayIn } from '@/components/console/finance/financeFormat'
import { amountText, parseAmount } from '@/components/console/finance/priceInput'
import { currencySign, formatReportMoney } from '@/components/console/finance/reportFormat'
import { ApiResponseError } from '@/api/client'
import { setPrice, type PriceChange, type PriceTarget, type Priced } from '@/api/financePrices'
import { ADMIN_INVALIDATES, useAdminMutation } from '@/composables/queries/admin'
import { invalidateKeys } from '@/composables/queries/invalidation'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'
import { useViewerTimezone } from '@/composables/useViewerTimezone'

const props = defineProps<{
  /** The value with its history. */
  priced: Priced
  /** Which price or rate a save changes; the owner keys the editor by it. */
  target: PriceTarget
  /** Label of the amount field. */
  amountLabel: string
}>()

const toast = useToast()
const queryCache = useQueryCache()
const zone = useViewerTimezone()

const amount = ref('')
const from = ref('')
const amountError = ref('')
const fromError = ref('')
// Something was typed since the form last took the server's values.
const touched = ref(false)

/** A date without a time reads the same in every zone when written in UTC. */
const date = (day: string): string => formatDay(day, 'UTC')

/** The first day a new value can start on: after the latest period; empty -- any day. */
const earliest = computed(() => {
  const latest = props.priced.history[0]
  if (!latest) return ''
  return DateTime.fromISO(latest.effective_from, { zone: 'utc' })
    .plus({ days: 1 })
    .toFormat('yyyy-MM-dd')
})

function takeServerValues(): void {
  const current = props.priced.current
  amount.value = current ? amountText(current.amount_cents) : ''
  const today = todayIn(zone.value)
  // `YYYY-MM-DD` strings order as the days do.
  from.value = today > earliest.value ? today : earliest.value
  amountError.value = ''
  fromError.value = ''
  touched.value = false
}

watch(
  () => props.priced,
  () => {
    if (!touched.value) takeServerValues()
  },
  { immediate: true },
)

function typeAmount(value: string): void {
  amount.value = value
  amountError.value = ''
  touched.value = true
}

function typeFrom(value: string): void {
  from.value = value
  fromError.value = ''
  touched.value = true
}

const money = (cents: number): string => formatReportMoney(cents, props.priced.currency)

const now = computed(() => {
  const current = props.priced.current
  if (!current) return t('console.finance.prices.editor.none')
  return t('console.finance.prices.editor.now', {
    amount: money(current.amount_cents),
    date: date(current.effective_from),
  })
})

const rows = computed(() =>
  props.priced.history.map((period) => ({
    id: period.effective_from,
    period:
      period.effective_to === null
        ? t('console.finance.prices.editor.since', { date: date(period.effective_from) })
        : `${date(period.effective_from)} — ${date(period.effective_to)}`,
    amount: money(period.amount_cents),
    by: period.changed_by_name,
  })),
)

const columns = computed<ConsoleTableColumn[]>(() => [
  { key: 'period', label: t('console.finance.prices.editor.period') },
  { key: 'amount', label: t('console.finance.prices.editor.amount'), width: 96, align: 'end' },
  { key: 'by', label: t('console.finance.prices.editor.by'), width: 160, secondary: true },
])

const { mutateAsync, asyncStatus } = useAdminMutation('setPrice', (change: PriceChange) =>
  setPrice(props.target, change),
)
const saving = computed(() => asyncStatus.value === 'loading')

/** The change the form asks for, or null with the reason next to its field. */
function change(): PriceChange | null {
  const cents = parseAmount(amount.value)
  if (cents === null) amountError.value = t('console.finance.prices.editor.badAmount')
  else if (cents === props.priced.history[0]?.amount_cents)
    amountError.value = t('console.finance.prices.editor.unchanged')
  if (!from.value || from.value < earliest.value)
    fromError.value = earliest.value
      ? t('console.finance.prices.editor.tooEarly', { date: date(earliest.value) })
      : t('console.finance.prices.editor.noDate')
  if (cents === null || amountError.value || fromError.value) return null
  return { amount_cents: cents, effective_from: from.value }
}

async function submit(): Promise<void> {
  // Before the checks: a second press while the first is in flight sends nothing.
  if (saving.value) return
  const asked = change()
  if (!asked) return
  try {
    await mutateAsync(asked)
    takeServerValues()
    toast.success(t('console.finance.prices.editor.saved'))
  } catch (e) {
    if (e instanceof ApiResponseError && e.status === 409) {
      toast.error(t('console.finance.prices.editor.closed'))
      void invalidateKeys(queryCache, ADMIN_INVALIDATES.setPrice)
      return
    }
    toast.error(extractApiError(e, t('console.finance.prices.editor.saveFailed')))
  }
}
</script>

<style scoped>
.price-editor {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.price-editor__form {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  gap: var(--space-4);
}

.price-editor__form > :deep(.v-input) {
  flex: 1 1 180px;
  max-width: 220px;
  margin-bottom: 0;
}

.price-editor__submit {
  display: flex;
  flex-direction: column;
  margin-left: auto;
}

.price-editor__spacer {
  margin-bottom: var(--space-2);
  font-size: var(--velo-fs-12);
}

.price-editor__now {
  margin: 0;
  font-size: var(--velo-fs-14);
  color: var(--velo-text-primary);
}

/* The table head is secondary text on the grey strip, under 4.5:1: primary. */
.price-editor__history :deep(.console-table__row--head) {
  color: var(--velo-text-primary);
}
</style>
