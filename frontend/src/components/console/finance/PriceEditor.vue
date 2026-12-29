<!--
  VELO Frontend -- PriceEditor (FE-356)

  One price or rate: the new value and the day it holds from, then every value
  it has had. Used for the default practice price, the default master rate,
  a master's rate and a company's session price.

  The day may be any, a past one too: which days can no longer change is the
  server's to say (409), told, and the values are read again. The form opens on
  the instance's day (`today` of the answer), never on the browser's or the
  profile's. The value already in force on the chosen day is not a change. The
  answer of a save goes into the cache at once, so a failed read after it does
  not bring the old value back.
  An untouched form follows a background refetch; a typed one keeps what was
  typed.
-->

<template>
  <div class="price-editor" data-testid="price-editor">
    <form v-if="!readonly" class="price-editor__form" novalidate @submit.prevent="submit">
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
import { VButton, VInput } from '@/components/ui'
import ConsoleTable, { type ConsoleTableColumn } from '@/components/console/ConsoleTable.vue'
import { formatDay } from '@/components/console/finance/financeFormat'
import { amountDraft } from '@/utils/inputRules'
import { MAX_PRICE_CENTS, amountText, parseAmount } from '@/utils/priceInput'
import { formatReportMoney } from '@/components/console/finance/reportFormat'
import { currencySign } from '@/utils/currency'
import { ApiResponseError } from '@/api/client'
import { setPrice, type PriceTarget } from '@/api/financePrices'
import type { PriceChangeRequest, PricedResponse } from '@/api/types'
import { ADMIN_INVALIDATES, useAdminMutation, writePrice } from '@/composables/queries/admin'
import { invalidateKeys } from '@/composables/queries/invalidation'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'

const props = defineProps<{
  /** The value with its history. */
  priced: PricedResponse
  /** Which price or rate a save changes; the owner keys the editor by it. */
  target: PriceTarget
  /** Label of the amount field. */
  amountLabel: string
  /** Show the value and its history without the form. */
  readonly?: boolean
}>()

const toast = useToast()
const queryCache = useQueryCache()

const amount = ref('')
const from = ref('')
// What is wrong with the amount; "unchanged" depends on the day as well.
const amountProblem = ref<'bad' | 'large' | 'unchanged' | null>(null)
const fromError = ref('')
// Something was typed since the form last took the server's values.
const touched = ref(false)

/** A date without a time reads the same in every zone when written in UTC. */
const date = (day: string): string => formatDay(day, 'UTC')

function takeServerValues(priced: PricedResponse = props.priced): void {
  const current = priced.current
  amount.value = current ? amountText(current.amount_cents) : ''
  // The instance's day, from the answer: the server counts days there, not where
  // the admin is (BE-329).
  from.value = priced.today
  amountProblem.value = null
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
  // A minus or an "e" stays out; a refused key leaves the field as it was.
  const next = amountDraft(value, amount.value)
  if (next === amount.value) return
  amount.value = next
  amountProblem.value = null
  touched.value = true
}

function typeFrom(value: string): void {
  from.value = value
  fromError.value = ''
  // "Already set" is about that day: another day, another answer.
  if (amountProblem.value === 'unchanged') amountProblem.value = null
  touched.value = true
}

const money = (cents: number): string => formatReportMoney(cents, props.priced.currency)

const amountError = computed(() => {
  if (amountProblem.value === 'bad') return t('console.finance.prices.editor.badAmount')
  if (amountProblem.value === 'large')
    return t('console.finance.prices.editor.tooLarge', { amount: money(MAX_PRICE_CENTS) })
  if (amountProblem.value === 'unchanged') return t('console.finance.prices.editor.unchanged')
  return ''
})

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

const { mutateAsync, asyncStatus } = useAdminMutation(
  'setPrice',
  ({ target, change }: { target: PriceTarget; change: PriceChangeRequest }) =>
    setPrice(target, change),
  { write: (priced, { target }) => writePrice(queryCache, target, priced) },
)
const saving = computed(() => asyncStatus.value === 'loading')

/** The change the form asks for, or null with the reason next to its field. */
function change(): PriceChangeRequest | null {
  const cents = parseAmount(amount.value)
  // The history is the latest first, and `YYYY-MM-DD` strings order as the days do.
  const inForce = props.priced.history.find((p) => p.effective_from <= from.value)
  if (cents === null) amountProblem.value = 'bad'
  else if (cents > MAX_PRICE_CENTS) amountProblem.value = 'large'
  else if (cents === inForce?.amount_cents) amountProblem.value = 'unchanged'
  if (!from.value) fromError.value = t('console.finance.prices.editor.noDate')
  if (cents === null || amountProblem.value || fromError.value) return null
  return { amount_cents: cents, effective_from: from.value }
}

async function submit(): Promise<void> {
  // Before the checks: a second press while the first is in flight sends nothing.
  if (saving.value) return
  const asked = change()
  if (!asked) return
  try {
    takeServerValues(await mutateAsync({ target: props.target, change: asked }))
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
