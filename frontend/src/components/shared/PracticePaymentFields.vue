<!--
  VELO Frontend -- PracticePaymentFields (FE-420)

  Free or paid, and the price of a paid practice -- shared by create and edit.
  Presentation only: whether "paid" is offered and the starting price come from
  composables/usePracticePrice, the message from the form's validation.

  The amount is typed in the instance's currency, whose sign stands in the field.

  The two screens differ as with the other fields: create keeps the radio on a
  card and names the price field by its placeholder, edit (`labelled`) lays the
  radio flat and shows a label above the field.
-->

<template>
  <div class="practice-payment">
    <component
      :is="labelled ? 'div' : VCard"
      v-bind="labelled ? {} : { padding: 'none', class: 'practice-payment__card' }"
    >
      <VRadioGroup
        :model-value="isFree ? 'free' : 'paid'"
        :options="options"
        :disabled="locked"
        :aria-label="name"
        @update:model-value="emit('update:isFree', $event === 'free')"
      />
    </component>

    <!-- A text field with the decimal keyboard, not type=number: a comma typed
         into a number field is lost, and the cents with it. -->
    <VInput
      v-if="!isFree"
      :model-value="price"
      kind="decimal"
      :label="t('practice.price.field')"
      :hide-label="!labelled"
      :placeholder="labelled ? '' : t('practice.price.field')"
      :disabled="locked"
      :error="error"
      data-testid="practice-price"
      @update:model-value="emit('update:price', $event)"
    >
      <template #suffix>{{ currencySign(INSTANCE.currency) }}</template>
    </VInput>

    <p v-if="locked" class="practice-payment__hint" role="status">
      {{ t('practice.price.locked') }}
    </p>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { t } from '@/locales'
import { VCard, VInput, VRadioGroup } from '@/components/ui'
import { INSTANCE } from '@/platform/instance'
import { currencySign } from '@/utils/currency'

const props = defineProps<{
  isFree: boolean
  /** The price field as typed. */
  price: string
  /** The name of the choice, for assistive technology. */
  name: string
  /** Whether "paid" is on offer (usePracticePrice). */
  paidOffered: boolean
  /** Validation message of the price; '' for none. */
  error: string
  /** Lay the radio flat and label the price field (edit). */
  labelled?: boolean
  /** The price cannot change (the practice has bookings): both controls off. */
  locked?: boolean
}>()

const emit = defineEmits<{
  'update:isFree': [value: boolean]
  'update:price': [value: string]
}>()

const options = computed(() => [
  { value: 'free', label: t('common.free') },
  ...(props.paidOffered ? [{ value: 'paid', label: t('practice.price.paid') }] : []),
])
</script>

<style scoped>
.practice-payment {
  display: flex;
  flex-direction: column;
  gap: var(--velo-gap-6);
}

.practice-payment__card {
  padding: var(--space-3) var(--space-4);
}

/* The block is spaced by its own gap and by the screen around it. */
.practice-payment :deep(.v-input) {
  margin-bottom: 0;
}

.practice-payment__hint {
  margin: 0;
  padding: 0 var(--space-1);
  font-size: var(--velo-fs-14);
  line-height: 1.45;
  color: var(--velo-text-secondary);
}
</style>
