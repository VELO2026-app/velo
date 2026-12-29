<!--
  VELO Frontend -- BirthDateField (FE-449)

  The birth date row of a form: a field-styled button that opens
  BirthDateSheet. The plate mirrors the white VInput plate.

  v-model is an ISO 'YYYY-MM-DD' string, '' = no date yet. A date can be set and
  changed but not cleared (FE-449, PM-44). The field only holds the choice; the
  form saves it (PATCH /users/me).
-->

<template>
  <div class="birth-date-field">
    <span :id="labelId" class="birth-date-field__label">{{
      t('auth.onboarding.birth.title')
    }}</span>

    <button
      type="button"
      class="birth-date-field__trigger velo-field-trigger"
      :class="{ 'birth-date-field__trigger--empty': !modelValue }"
      :aria-labelledby="`${labelId} ${valueId}`"
      @click="onPress"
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
import { focusPressedTrigger } from '@/utils/focusPressedTrigger'

defineProps<{
  /** ISO 'YYYY-MM-DD', '' = no date. */
  modelValue: string
}>()

const emit = defineEmits<{ 'update:modelValue': [value: string] }>()

const labelId = useId()
const valueId = useId()
const sheetOpen = ref(false)

function onPress(event: MouseEvent): void {
  focusPressedTrigger(event)
  sheetOpen.value = true
}
</script>

<style scoped>
.birth-date-field {
  margin-bottom: var(--space-4);
}

.birth-date-field__label {
  display: block;
  margin-bottom: var(--space-2);
  font-size: var(--velo-fs-18);
  color: var(--velo-text-primary);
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
</style>
