<!--
  VELO Frontend -- PromoCreateModal (FE-267)

  The form for a company promo code: the code, the discount, an optional use
  limit, first and last day, and whether it works for a first purchase only.
  The company pays for the discount, so this is the admin's own promo (a
  master's promos are made by the master). Sends `POST /admin/promos`; the
  server uppercases the code. An empty first day is not sent and the server
  starts the promo now; a chosen one (`valid_from`) is the start of that day
  in the admin's zone, and the last day may not be before it. Validation shows
  next to the field; a refusal of the server (a code that already exists, a
  discount it does not allow) is one toast and the form stays as it was.
-->

<template>
  <VModal
    :open="open"
    :dismissible="guard.dismissible.value"
    @dismiss-attempt="guard.ask"
    @close="onClose"
  >
    <form ref="formEl" class="promo-form" novalidate @submit.prevent="onSubmit">
      <h2 class="promo-form__title">{{ t('console.finance.promos.createModal.title') }}</h2>
      <VInput
        v-model="code"
        :label="t('console.finance.promos.createModal.code')"
        :placeholder="t('console.finance.promos.createModal.codePlaceholder')"
        :error="codeError"
        :maxlength="CODE_MAX"
        required
        autocomplete="off"
        autocapitalize="characters"
        autocorrect="off"
        spellcheck="false"
      />
      <div class="promo-form__pair">
        <VSelect
          v-model="discountValue"
          :label="t('console.finance.promos.createModal.discount')"
          :options="DISCOUNT_OPTIONS"
          :error="discountError"
        />
        <!-- Not type=number: a mistype there reads '' and goes as "no limit". -->
        <VInput
          :model-value="maxUses"
          kind="numeric"
          data-testid="promo-max-uses"
          :label="t('console.finance.promos.createModal.maxUses')"
          :placeholder="t('console.finance.promos.createModal.maxUsesPlaceholder')"
          :error="maxUsesError"
          @update:model-value="onMaxUses"
        />
      </div>
      <div class="promo-form__pair">
        <VInput
          v-model="from"
          type="date"
          data-date="from"
          :min="today"
          :label="t('console.finance.promos.createModal.from')"
          :error="fromError"
        />
        <VInput
          v-model="until"
          type="date"
          data-date="until"
          :min="from || today"
          :label="t('console.finance.promos.createModal.until')"
          :error="untilError"
        />
      </div>
      <p class="promo-form__hint">
        {{ t('console.finance.promos.createModal.fromHint') }}
      </p>
      <VCheckbox
        v-model="firstPurchaseOnly"
        :label="t('console.finance.promos.createModal.firstPurchaseOnly')"
      />
      <div class="promo-form__actions">
        <VButton type="button" variant="ghost" @click="guard.leave">
          {{ t('console.finance.promos.createModal.cancel') }}
        </VButton>
        <VButton type="submit" variant="primary" :loading="creating">
          {{ t('console.finance.promos.createModal.submit') }}
        </VButton>
      </div>
    </form>
  </VModal>

  <DiscardChangesDialog
    :open="guard.confirming.value"
    @discard="guard.discard"
    @keep-editing="guard.keepEditing"
  />
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed, ref, watch } from 'vue'
import { VButton, VCheckbox, VInput, VModal, VSelect } from '@/components/ui'
import { endOfDayIso, startOfDayIso, todayIn } from '@/components/console/finance/financeFormat'
import DiscardChangesDialog from '@/components/shared/DiscardChangesDialog.vue'
import { createCompanyPromo } from '@/api/admin'
import { ApiResponseError } from '@/api/client'
import type { CreateCompanyPromoRequest } from '@/api/types'
import { useAdminMutation } from '@/composables/queries/admin'
import { useAllowedDiscount } from '@/composables/queries/appSettings'
import { extractApiError } from '@/composables/useApiError'
import { useDiscardGuard } from '@/composables/useDiscardGuard'
import { useToast } from '@/composables/useToast'
import { useViewerTimezone } from '@/composables/useViewerTimezone'
import { charCount, countDraft, isDateCutShort } from '@/utils/inputRules'

const props = defineProps<{
  open: boolean
}>()

const emit = defineEmits<{
  /** The promo was created. */
  created: []
  close: []
}>()

const toast = useToast()
const zone = useViewerTimezone()

// The discounts the server accepts are the instance's setting (FE-436). The
// form opens with the second of them (25 of the start list).
const {
  value: discountValue,
  allowed: discounts,
  changed: discountChanged,
  withdrawn: withdrawnDiscount,
  reset: resetDiscount,
} = useAllowedDiscount((allowed) => allowed[1] ?? allowed[0] ?? 100)
// A picked one that the server takes away is not swapped for another.
const discountError = computed(() =>
  withdrawnDiscount.value === null
    ? ''
    : t('console.finance.promos.createModal.errors.discount', { n: withdrawnDiscount.value }),
)
const DISCOUNT_OPTIONS = computed(() =>
  discounts.value.map((n) => ({
    value: String(n),
    label: t('console.finance.promos.percent', { n }),
  })),
)

const CODE_MIN = 3
const CODE_MAX = 50

const formEl = ref<HTMLFormElement | null>(null)
const code = ref('')
const maxUses = ref('')
const from = ref('')
const until = ref('')
const firstPurchaseOnly = ref(false)
const codeError = ref('')
const maxUsesError = ref('')
const fromError = ref('')
const untilError = ref('')
const creating = ref(false)
// The earliest last day is today (the admin's): a date before it is a promo
// that ended already. Set on every opening.
const today = ref('')

// Every opening starts a clean form.
watch(
  () => props.open,
  (open) => {
    if (!open) return
    code.value = ''
    resetDiscount()
    maxUses.value = ''
    from.value = ''
    until.value = ''
    firstPurchaseOnly.value = false
    codeError.value = ''
    maxUsesError.value = ''
    fromError.value = ''
    untilError.value = ''
    today.value = todayIn(zone.value)
  },
  { immediate: true },
)

function onMaxUses(typed: string): void {
  maxUses.value = countDraft(typed, maxUses.value)
}

// A field's error goes as soon as the field is fixed; typing never adds one.
watch(code, (v) => {
  if (codeError.value && validCode(v)) codeError.value = ''
})
watch(maxUses, (v) => {
  if (maxUsesError.value && validMaxUses(v)) maxUsesError.value = ''
})
watch(from, (v) => {
  if (fromError.value && validFrom(v)) fromError.value = ''
})
// The last day is judged against the first one: either change can mend it.
watch([from, until], () => {
  if (untilError.value && untilProblem() === null) untilError.value = ''
})

function validCode(value: string): boolean {
  const n = charCount(value.trim())
  return n >= CODE_MIN && n <= CODE_MAX
}
/** An empty limit is no limit; otherwise a whole number from 1. */
function validMaxUses(value: string): boolean {
  const text = value.trim()
  return text === '' || (/^\d+$/.test(text) && Number(text) >= 1)
}
/** An empty first day is "now"; otherwise today or later (`YYYY-MM-DD` compares as text). */
function validFrom(value: string): boolean {
  return value === '' || value >= today.value
}
/** What is wrong with the last day; an empty one is no end. */
function untilProblem(): 'until' | 'beforeFrom' | null {
  if (until.value === '') return null
  if (until.value < today.value) return 'until'
  return until.value < from.value ? 'beforeFrom' : null
}

const mutation = useAdminMutation('createPromo', (body: CreateCompanyPromoRequest) =>
  createCompanyPromo(body),
)

function onClose(): void {
  // A request in flight keeps its window: the outcome would go unseen.
  if (creating.value) return
  emit('close')
}

// Anything filled in beyond the opening defaults is unsaved work: leaving asks
// first (FE-233). While the request is in flight the window stays, as above.
const guard = useDiscardGuard({
  dirty: () =>
    !creating.value &&
    (code.value.trim() !== '' ||
      discountChanged.value ||
      maxUses.value !== '' ||
      from.value !== '' ||
      until.value !== '' ||
      firstPurchaseOnly.value),
  onDiscard: onClose,
  open: () => props.open,
})

/**
 * The words for a failed creation. The server answers 400 (code "bad_request")
 * for a code that exists, a discount it does not allow and an end date that
 * is not after the start; the shared "bad request" phrase says none of them.
 * Only the date has a name in the server's message (`valid_until`), so it is
 * the one 400 told apart, next to the field.
 */
function refusalText(error: unknown): string {
  if (!(error instanceof ApiResponseError) || error.status !== 400) {
    return extractApiError(error, t('console.finance.promos.createModal.failed'))
  }
  if (error.detail.includes('valid_until')) {
    untilError.value = t('console.finance.promos.createModal.refusedDate')
    return untilError.value
  }
  return t('console.finance.promos.createModal.refused')
}

async function onSubmit(): Promise<void> {
  // The guard comes before the input check: a second press while the first
  // request is in flight must neither validate nor send.
  if (creating.value) return
  // The form may have stood open past midnight: read "today" now, not at the opening.
  today.value = todayIn(zone.value)
  codeError.value = validCode(code.value) ? '' : t('console.finance.promos.createModal.errors.code')
  maxUsesError.value = validMaxUses(maxUses.value)
    ? ''
    : t('console.finance.promos.createModal.errors.maxUses')
  // A date typed in part reads as empty: that would be "from now", "no end".
  const noDate = t('console.finance.prices.editor.noDate')
  fromError.value = validFrom(from.value) ? '' : t('console.finance.promos.createModal.errors.from')
  if (isDateCutShort(formEl.value, 'from')) fromError.value = noDate
  const problem = untilProblem()
  untilError.value =
    problem === null ? '' : t(`console.finance.promos.createModal.errors.${problem}`)
  if (isDateCutShort(formEl.value, 'until')) untilError.value = noDate
  if (codeError.value || discountError.value || maxUsesError.value) return
  if (fromError.value || untilError.value) return

  const body: CreateCompanyPromoRequest = {
    code: code.value.trim(),
    discount_percent: Number(discountValue.value),
    first_purchase_only: firstPurchaseOnly.value,
  }
  if (maxUses.value.trim() !== '') body.max_uses = Number(maxUses.value)
  if (from.value !== '') body.valid_from = startOfDayIso(from.value, zone.value)
  if (until.value !== '') body.valid_until = endOfDayIso(until.value, zone.value)

  creating.value = true
  try {
    await mutation.mutateAsync(body)
    toast.success(t('console.finance.promos.createModal.created'))
    emit('created')
  } catch (e) {
    toast.error(refusalText(e))
  } finally {
    creating.value = false
  }
}
</script>

<style scoped>
.promo-form {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.promo-form__title {
  margin: 0 0 var(--space-2);
  font-size: var(--velo-fs-20);
  font-weight: inherit;
  color: var(--velo-text-primary);
}

.promo-form__pair {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: var(--space-4);
}

.promo-form__hint {
  margin: 0;
  font-size: var(--velo-fs-12);
  color: var(--velo-text-secondary);
}

.promo-form__actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--space-3);
  margin-top: var(--space-3);
}
</style>
