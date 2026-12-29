<!--
  VELO Frontend -- MasterNewPromocodeView (create-promocode form, 2026-06-13)

  Route /master/promocodes/new, built to the «5 New promo code» design. WIRED
  (PC1, 2026-07-12): POST /api/v1/masters/me/promos has been live since E10 --
  this form just never called it. Reuses the Phase-3 required-seal pattern
  (`required` prop on VInput/VSelect + legend).
-->

<template>
  <div class="new-promo">
    <VHeader :title="t('masterScreens.masterNewPromocode.title')" show-back @back="router.back()" />

    <div class="new-promo__content">
      <!-- Required-fields legend: HIDDEN for now (owner 2026-10-01) -- the
           per-label asterisk reads without an explanation. Restore the block
           below when an explanation is needed again. -->
      <!--
      <div class="new-promo__legend">
        <IconRequired class="new-promo__legend-seal" :size="22" />
        <span>— {{ t('ui.legendRequired') }}</span>
      </div>
      -->

      <!-- .cp-req-label injects the red * after the field's visible label
           (owner 2026-10-01 canon, see the CSS below). -->
      <div class="cp-req-label">
        <VInput
          v-model="form.code"
          :label="t('masterScreens.masterNewPromocode.fields.code')"
          :placeholder="t('masterScreens.masterNewPromocode.fields.codePlaceholder')"
          :maxlength="CODE_MAX_CHARS"
          autocomplete="off"
          autocapitalize="characters"
          autocorrect="off"
          spellcheck="false"
          :aria-invalid="!!codeError || undefined"
          :aria-describedby="codeError ? 'err-code' : undefined"
        />
        <VFieldError id="err-code" :message="codeError" />
      </div>
      <div class="cp-req-label">
        <VSelect
          v-model="discountValue"
          :label="t('masterScreens.masterNewPromocode.fields.discount')"
          :options="DISCOUNT_OPTIONS"
          :error="discountError"
        />
      </div>
      <!-- The valid-until field (i18n:masterScreens.masterNewPromocode.fields.validUntil):
           opens the shared DatePickerSheet (consistent in-app picker;
           future-only via :min) instead of the OS-native date input. -->
      <div class="cp-req-label">
        <div class="new-promo__field">
          <label class="new-promo__label">{{
            t('masterScreens.masterNewPromocode.fields.validUntil')
          }}</label>
          <div class="new-promo__field-row">
            <button
              type="button"
              class="new-promo__picker velo-field-trigger"
              :class="{ 'new-promo__picker--empty': !form.until }"
              :aria-invalid="!!untilError || undefined"
              :aria-describedby="untilError ? 'err-until' : undefined"
              @click="openDate"
            >
              {{ form.until ? untilDisplay : t('ui.pickerChooseDate') }}
            </button>
          </div>
          <VFieldError id="err-until" :message="untilError" />
        </div>
      </div>
      <VInput
        :model-value="form.limit"
        kind="numeric"
        data-testid="promo-limit"
        :label="t('masterScreens.masterNewPromocode.fields.usageLimit')"
        placeholder="10"
        @update:model-value="onLimit"
        @focus="onFieldFocus"
      />

      <VButton
        variant="primary"
        block
        class="new-promo__submit"
        :loading="creating"
        @click="onCreate"
      >
        {{ t('masterScreens.masterNewPromocode.submit') }}
      </VButton>
    </div>

    <DatePickerSheet
      :open="showDate"
      :model-value="form.until"
      :min="todayISO"
      :title="t('masterScreens.masterNewPromocode.fields.validUntil')"
      @update:model-value="form.until = $event"
      @close="showDate = false"
    />
  </div>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { reactive, computed, ref, watch, nextTick } from 'vue'
import { useRouter } from 'vue-router'
import { VHeader } from '@/components/layout'
import { VFieldError, VInput, VSelect, VButton } from '@/components/ui'
import DatePickerSheet from '@/components/shared/DatePickerSheet.vue'
import { useToast } from '@/composables/useToast'
import { useKeyboardFieldScroll } from '@/composables/useKeyboardFieldScroll'
import { formatShortDate, todayLocalISO } from '@/utils/format'
import { focusPressedTrigger } from '@/utils/focusPressedTrigger'
import { createPromo } from '@/api/promos'
import { useAllowedDiscount } from '@/composables/queries/appSettings'
import { extractApiError } from '@/composables/useApiError'
import { charCount, countDraft } from '@/utils/inputRules'
import { queryDocument } from '@/platform/dom'

const router = useRouter()
const toast = useToast()

/* Inline field errors through VFieldError rows (owner 2026-10-01 canon, now
   animated per owner TZ 2026-11-01): 0px while closed; the scroll brings the
   failing field into view. */
const codeError = ref('')
const untilError = ref('')

async function showFieldError(setter: () => void): Promise<void> {
  setter()
  await nextTick()
  queryDocument('.v-field-error--open')?.scrollIntoView({
    behavior: 'smooth',
    block: 'center',
  })
}

// Lift the focused field above the soft keyboard once it settles (shared M5
// composable — replaces the bespoke racing vv.resize→scrollIntoView listener, K3).
const { onFieldFocus } = useKeyboardFieldScroll()

// The discounts the server accepts are the instance's setting (FE-436). The
// form opens with 100 while it is allowed, else with the largest one.
// A picked one that the server takes away is not swapped for another: the field
// empties, says why and waits for a new pick.
const {
  value: discountValue,
  allowed: discounts,
  withdrawn: withdrawnDiscount,
} = useAllowedDiscount((allowed) => (allowed.includes(100) ? 100 : Math.max(...allowed)))
const discountError = computed(() =>
  withdrawnDiscount.value === null
    ? ''
    : t('masterScreens.masterNewPromocode.validation.discountWithdrawn', {
        n: withdrawnDiscount.value,
      }),
)
const DISCOUNT_OPTIONS = computed(() =>
  discounts.value.map((n) => ({ value: String(n), label: `${n}%` })),
)

/** The code's lengths (masters CreateMasterPromoRequest.code, 3..50). */
const CODE_MIN_CHARS = 3
const CODE_MAX_CHARS = 50

const form = reactive({
  code: '',
  until: '',
  limit: '',
})

function onLimit(typed: string): void {
  form.limit = countDraft(typed, form.limit)
}

/** What is wrong with a code; '' when it may be sent. */
function codeProblem(code: string): string {
  // The server checks the length before it trims: "  a" would pass and be
  // saved as "A". Counted trimmed here.
  const length = charCount(code.trim())
  if (length === 0) return t('masterScreens.masterNewPromocode.validation.enterCode')
  if (length < CODE_MIN_CHARS) {
    return t('masterScreens.masterNewPromocode.validation.codeTooShort', { min: CODE_MIN_CHARS })
  }
  return ''
}

// The valid-until date (i18n:masterScreens.masterNewPromocode.fields.validUntil)
// must be in the future — DatePickerSheet :min = today disables the
// earlier days (B6; replaces the OS-native min attribute). Local-time date floor
// (not UTC) so it doesn't drift a day near midnight for east/west-of-UTC testers.
const todayISO = computed((): string => todayLocalISO())

// Shared calendar sheet state + the friendly trigger label, e.g. the catalog's calendar-trigger label.
const showDate = ref(false)

function openDate(event: MouseEvent): void {
  focusPressedTrigger(event)
  showDate.value = true
}
const untilDisplay = computed((): string =>
  form.until ? `${formatShortDate(`${form.until}T12:00:00`)} ${form.until.slice(0, 4)}` : '',
)

// Usage limit starts at 1 — clamp away 0 / negatives the number spinner allows (B1).
watch(
  () => form.limit,
  (v) => {
    if (v !== '' && Number(v) < 1) form.limit = '1'
  },
)

// Owner TZ 2026-11-01 §6: once a field shows its error, fixing it clears the
// error immediately; typing never ADDS errors before a submit attempt.
watch(
  () => form.code,
  (v) => {
    if (codeError.value && codeProblem(v) !== codeError.value) codeError.value = ''
  },
)
watch(
  () => form.until,
  (v) => {
    if (untilError.value && v) untilError.value = ''
  },
)

const creating = ref(false)

async function onCreate(): Promise<void> {
  if (creating.value) return
  const badCode = codeProblem(form.code)
  if (badCode) {
    await showFieldError(() => {
      codeError.value = badCode
    })
    toast.error(badCode)
    return
  }
  if (discountError.value) {
    await showFieldError(() => {})
    toast.error(discountError.value)
    return
  }
  if (!form.until) {
    await showFieldError(() => {
      untilError.value = t('masterScreens.masterNewPromocode.validation.enterEndDate')
    })
    toast.error(t('masterScreens.masterNewPromocode.validation.enterEndDate'))
    return
  }
  creating.value = true
  try {
    await createPromo({
      code: form.code.trim(),
      discount_percent: Number(discountValue.value),
      // FE-78.3: the promo list renders valid_until in UTC, so the chosen
      // day is anchored to UTC end-of-day EXPLICITLY. The previous local
      // parse (`new Date('YYYY-MM-DDT23:59:59')`) drifted a full day for a
      // master west of Greenwich: their local 23:59 is already the next
      // day in UTC, and the list showed the wrong date.
      valid_until: new Date(`${form.until}T23:59:59+00:00`).toISOString(),
      max_uses: form.limit ? Number(form.limit) : null,
    })
    toast.success(t('masterScreens.masterNewPromocode.toast.created'))
    void router.push({ name: 'master-promocodes' })
  } catch (e) {
    toast.error(extractApiError(e, t('masterScreens.masterNewPromocode.toast.createFailed')))
  } finally {
    creating.value = false
  }
}
</script>

<style scoped>
.new-promo {
  display: flex;
  flex-direction: column;
}

.new-promo__content {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  padding: var(--space-4) 0 var(--space-8);
}

/* Per-label required asterisk (owner 2026-10-01 canon): the rosette is gone.
   Error lines are VFieldError rows (owner TZ 2026-11-01): 0px while closed,
   expanding smoothly; VInput's red border still marks a failing field. */
.new-promo :deep(.cp-req-label .v-input__label)::after,
.new-promo :deep(.cp-req-label .v-select__label)::after,
.cp-req-label .new-promo__label::after {
  content: ' *';
  color: var(--velo-error);
}

.new-promo__submit {
  margin-top: var(--space-4);
}

/* Valid-until date trigger — same box as a VInput field (tokens match
   .v-input__field / CreatePractice's picker), opens DatePickerSheet. */
.new-promo__field {
  margin-bottom: 0;
}

.new-promo__label {
  display: block;
  font-size: var(--velo-fs-18);
  color: var(--velo-text-primary);
  margin-bottom: var(--space-2);
}

.new-promo__field-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}

.new-promo__picker {
  flex: 1;
  min-width: 0;
  /* A field: the VInput height and rim (FE-249). */
  height: var(--velo-size-44);
  text-align: left;
  padding: 0 calc(var(--space-4) + var(--velo-border-width));
  font-family: var(--font-body);
  font-size: var(--velo-fs-18);
  color: var(--velo-text-primary);
  background: var(--velo-bg-card-solid);
  border: var(--velo-border-width) solid var(--velo-border-input-rest);
  border-radius: var(--velo-radius-badge);
  cursor: pointer;
}

.new-promo__picker--empty {
  color: var(--velo-text-muted);
}
</style>
