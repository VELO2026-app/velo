<!--
  VELO Frontend -- The code from the letter (FE-282)

  The code field of the email sign-up and of the password reset: six digits
  (anything else typed is dropped), the numeric keyboard, and the browser
  asked not to fill it in.
-->

<template>
  <VInput
    ref="field"
    :model-value="modelValue"
    name="one-time-code"
    inputmode="numeric"
    autocomplete="off"
    :maxlength="CODE_DIGITS"
    :label="t('auth.email.code')"
    :error="error"
    :disabled="disabled"
    @update:model-value="onInput"
  />
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { t } from '@/locales'
import { VInput } from '@/components/ui'
import { CODE_DIGITS } from './emailAuth'

withDefaults(
  defineProps<{
    modelValue: string
    /** The refusal of the code, already worded; '' for none. */
    error?: string
    disabled?: boolean
  }>(),
  { error: '', disabled: false },
)

const emit = defineEmits<{ 'update:modelValue': [value: string] }>()

const field = ref<{ focus: () => void } | null>(null)

/** Focus the field (the code step opens on it). */
function focus(): void {
  field.value?.focus()
}

defineExpose({ focus })

function onInput(value: string): void {
  emit('update:modelValue', value.replace(/\D/g, '').slice(0, CODE_DIGITS))
}
</script>
