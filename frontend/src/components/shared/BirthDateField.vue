<!--
  VELO Frontend -- BirthDateField (FE-449)

  The birth date row of a form: a field-styled button that opens
  BirthDateSheet, and a clear action
  (i18n:user.screens.editProfile.clearBirthDate) while a date is set. The
  plate mirrors the white VInput plate.

  v-model is an ISO 'YYYY-MM-DD' string, '' = no date. The field only holds the
  choice; the form saves it (PATCH /users/me, where '' clears the stored date).
-->

<template>
  <div class="birth-date-field">
    <div class="birth-date-field__head">
      <span :id="labelId" class="birth-date-field__label">{{
        t('auth.onboarding.birth.title')
      }}</span>
      <button
        v-if="modelValue"
        type="button"
        class="birth-date-field__clear velo-tap-target"
        @click="clear"
      >
        {{ t('user.screens.editProfile.clearBirthDate') }}
      </button>
    </div>

    <button
      ref="triggerEl"
      type="button"
      class="birth-date-field__trigger"
      :class="{ 'birth-date-field__trigger--empty': !modelValue }"
      :aria-labelledby="`${labelId} ${valueId}`"
      @click="sheetOpen = true"
    >
      <span :id="valueId">{{
        modelValue ? formatLongDate(modelValue) : t('auth.onboarding.birth.choose')
      }}</span>
    </button>

    <BirthDateSheet
      :open="sheetOpen"
      :model-value="modelValue"
      @update:model-value="emit('update:modelValue', $event)"
      @close="sheetOpen = false"
    />
  </div>
</template>

<script setup lang="ts">
import { ref, useId } from 'vue'
import { t } from '@/locales'
import BirthDateSheet from '@/components/shared/BirthDateSheet.vue'
import { formatLongDate } from '@/utils/format'

defineProps<{
  /** ISO 'YYYY-MM-DD', '' = no date. */
  modelValue: string
}>()

const emit = defineEmits<{ 'update:modelValue': [value: string] }>()

const labelId = useId()
const valueId = useId()
const sheetOpen = ref(false)
const triggerEl = ref<HTMLButtonElement | null>(null)

/** Drop the date. The clear button leaves with it, so the focus moves to the field. */
function clear(): void {
  emit('update:modelValue', '')
  triggerEl.value?.focus({ preventScroll: true })
}
</script>

<style scoped>
.birth-date-field {
  margin-bottom: var(--space-4);
}

.birth-date-field__head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--space-3);
  margin-bottom: var(--space-2);
}

.birth-date-field__label {
  font-size: var(--velo-fs-18);
  color: var(--velo-text-primary);
}

/* Text on the page background: the underline marks the action, not the primary colour, which a
   skin may paint too light for text this size. */
.birth-date-field__clear {
  background: transparent;
  border: none;
  font-family: var(--font-body);
  font-size: var(--velo-fs-16);
  color: var(--velo-text-primary);
  text-decoration: underline;
  text-underline-offset: 0.2em;
  cursor: pointer;
}

.birth-date-field__trigger {
  display: flex;
  align-items: center;
  width: 100%;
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

.birth-date-field__trigger--empty {
  color: var(--velo-text-placeholder);
}

.birth-date-field__trigger:focus-visible {
  outline: none;
  border-color: var(--velo-border-input-ring);
  box-shadow: var(--velo-shadow-field-focus);
}
</style>
