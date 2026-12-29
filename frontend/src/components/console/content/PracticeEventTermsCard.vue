<!--
  VELO Frontend -- PracticeEventTermsCard (FE-388)

  The terms of an event for a company on the practice's card in the web
  console: the company's agreed price of the whole event and the psychologist's
  agreed rate for it (BE-323). The reports bill and pay the event by them, so
  how many come changes neither.

  The screen mounts the card for a practice that can be such an event and for
  an admin who may see money. The server says whether it is one
  (`company_id`): for an answer without a company, and while the first answer
  is on its way, there is no card. A role that manages Finance and the practices
  changes the terms; another reads them.

  A save sends only what changed: an emptied field clears the term, 0 is a
  value. The price of an event inside an issued half cannot change until the
  mark is taken off (409), and then nothing of the save is written. A field
  nobody typed in follows a background refetch; a typed one keeps what was
  typed.
-->

<template>
  <ConsoleCard
    v-if="error"
    :title="t('console.practices.detail.eventTerms.title')"
    data-testid="event-terms-error"
  >
    <VEmptyState icon="warning" :title="t('common.loadFailed')" :description="error">
      <VButton size="sm" variant="outline" @click="retry">{{ t('common.retry') }}</VButton>
    </VEmptyState>
  </ConsoleCard>

  <ConsoleCard
    v-else-if="terms && terms.company_id !== null"
    :title="t('console.practices.detail.eventTerms.title')"
    data-testid="event-terms"
  >
    <form v-if="canManage" class="event-terms" novalidate @submit.prevent="submit">
      <VInput
        :model-value="price.text"
        kind="decimal"
        :label="t('console.practices.detail.eventTerms.price')"
        :error="price.error"
        data-testid="event-price"
        @update:model-value="(value: string) => type(price, value)"
      >
        <template #suffix>{{ currencySign(terms.currency) }}</template>
      </VInput>
      <VInput
        :model-value="rate.text"
        kind="decimal"
        :label="t('console.practices.detail.eventTerms.rate')"
        :error="rate.error"
        data-testid="event-rate"
        @update:model-value="(value: string) => type(rate, value)"
      >
        <template #suffix>{{ currencySign(terms.currency) }}</template>
      </VInput>
      <p class="event-terms__note">{{ t('console.practices.detail.eventTerms.note') }}</p>
      <VButton
        type="submit"
        size="sm"
        class="event-terms__save"
        :loading="saving"
        :disabled="saving || !dirty"
        data-testid="event-save"
      >
        {{ t('console.practices.detail.eventTerms.save') }}
      </VButton>
    </form>

    <dl v-else class="event-terms__facts">
      <div class="event-terms__fact">
        <dt>{{ t('console.practices.detail.eventTerms.price') }}</dt>
        <dd data-testid="event-price">{{ shown(terms.price_cents) }}</dd>
      </div>
      <div class="event-terms__fact">
        <dt>{{ t('console.practices.detail.eventTerms.rate') }}</dt>
        <dd data-testid="event-rate">{{ shown(terms.rate_cents) }}</dd>
      </div>
    </dl>
  </ConsoleCard>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed, reactive, watch } from 'vue'
import { useQuery, useQueryCache } from '@pinia/colada'
import { VButton, VEmptyState, VInput } from '@/components/ui'
import ConsoleCard from '@/components/console/ConsoleCard.vue'
import { amountDraft } from '@/utils/inputRules'
import { MAX_PRICE_CENTS, amountText, parseAmount } from '@/utils/priceInput'
import { formatReportMoney } from '@/components/console/finance/reportFormat'
import { ApiResponseError } from '@/api/client'
import { setEventTerms } from '@/api/financeEvents'
import type { EventTermsRequest, EventTermsResponse } from '@/api/types'
import { useConsoleAccess } from '@/composables/console/useConsoleAccess'
import {
  ADMIN_INVALIDATES,
  adminEventTermsQuery,
  adminFigures,
  useAdminMutation,
  writeEventTerms,
} from '@/composables/queries/admin'
import { invalidateKeys } from '@/composables/queries/invalidation'
import { extractApiError } from '@/composables/useApiError'
import { useToast } from '@/composables/useToast'
import { currencySign } from '@/utils/currency'

const props = defineProps<{
  /** The practice. */
  practiceId: string
}>()

/** One amount field: what is typed, whether it was typed, what is wrong. */
interface Field {
  text: string
  touched: boolean
  error: string
}

const toast = useToast()
const queryCache = useQueryCache()
const { manages } = useConsoleAccess()
const canManage = computed(() => manages('finance') && manages('practices'))

const {
  data: terms,
  error,
  retry,
} = adminFigures(
  useQuery(() => adminEventTermsQuery(props.practiceId)),
  (e) => toast.error(extractApiError(e, t('common.loadError'))),
)

const price = reactive<Field>({ text: '', touched: false, error: '' })
const rate = reactive<Field>({ text: '', touched: false, error: '' })

const written = (cents: number | null): string => (cents === null ? '' : amountText(cents))

function take(field: Field, cents: number | null): void {
  field.text = written(cents)
  field.touched = false
  field.error = ''
}

watch(
  terms,
  (view) => {
    if (!view) return
    if (!price.touched) take(price, view.price_cents)
    if (!rate.touched) take(rate, view.rate_cents)
  },
  { immediate: true },
)

function type(field: Field, value: string): void {
  // A minus or an "e" stays out; a refused key leaves the field as it was.
  const next = amountDraft(value, field.text)
  if (next === field.text) return
  field.text = next
  field.touched = true
  field.error = ''
}

const dirty = computed(() => {
  const view = terms.value
  if (!view) return false
  return (
    price.text.trim() !== written(view.price_cents) || rate.text.trim() !== written(view.rate_cents)
  )
})

function shown(cents: number | null): string {
  if (cents === null) return t('console.finance.unit.missing')
  return formatReportMoney(cents, terms.value?.currency ?? '')
}

/** The typed amount (null: the field is empty), or undefined with the reason next to it. */
function amountOf(field: Field): number | null | undefined {
  if (field.text.trim() === '') return null
  const cents = parseAmount(field.text)
  if (cents === null) {
    field.error = t('console.finance.prices.editor.badAmount')
    return undefined
  }
  if (cents > MAX_PRICE_CENTS) {
    field.error = t('console.finance.prices.editor.tooLarge', { amount: shown(MAX_PRICE_CENTS) })
    return undefined
  }
  return cents
}

/** What the form changes; null when a field cannot be sent. */
function changes(view: EventTermsResponse): EventTermsRequest | null {
  const priceCents = amountOf(price)
  const rateCents = amountOf(rate)
  if (priceCents === undefined || rateCents === undefined) return null
  return {
    ...(priceCents === view.price_cents ? {} : { price_cents: priceCents }),
    ...(rateCents === view.rate_cents ? {} : { rate_cents: rateCents }),
  }
}

function takeAll(view: EventTermsResponse): void {
  take(price, view.price_cents)
  take(rate, view.rate_cents)
}

const { mutateAsync, asyncStatus } = useAdminMutation(
  'setEventTerms',
  (body: EventTermsRequest) => setEventTerms(props.practiceId, body),
  { write: (view) => writeEventTerms(queryCache, view) },
)
const saving = computed(() => asyncStatus.value === 'loading')

async function submit(): Promise<void> {
  // Before the checks: a second press while the first is in flight sends nothing.
  const view = terms.value
  if (saving.value || !view) return
  const body = changes(view)
  if (!body) return
  // The same amounts written another way ("5000.00"): nothing to send.
  if (Object.keys(body).length === 0) {
    takeAll(view)
    return
  }
  try {
    takeAll(await mutateAsync(body))
    toast.success(t('console.practices.detail.eventTerms.saved'))
  } catch (e) {
    const code = e instanceof ApiResponseError ? e.code : ''
    if (code === 'price_period_closed') {
      price.error = t('console.practices.detail.eventTerms.closed')
      return
    }
    if (code === 'not_a_company_event') {
      toast.error(t('console.practices.detail.eventTerms.notAnEvent'))
      void invalidateKeys(queryCache, ADMIN_INVALIDATES.setEventTerms)
      return
    }
    toast.error(extractApiError(e, t('console.practices.detail.eventTerms.saveFailed')))
  }
}
</script>

<style scoped>
.event-terms {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.event-terms > :deep(.v-input) {
  margin-bottom: 0;
}

.event-terms__note {
  margin: 0;
  font-size: var(--velo-fs-12);
  color: var(--velo-text-secondary);
}

.event-terms__save {
  align-self: flex-start;
}

.event-terms__facts {
  display: flex;
  flex-direction: column;
  margin: 0;
}

.event-terms__fact {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-4);
  min-height: var(--velo-size-40);
  border-bottom: 1px solid var(--velo-border-light);
  font-size: var(--velo-fs-14);
}

.event-terms__fact:last-child {
  border-bottom: 0;
}

.event-terms__fact dt {
  color: var(--velo-text-secondary);
}

.event-terms__fact dd {
  margin: 0;
  color: var(--velo-text-primary);
}
</style>
