<!--
  VELO Frontend -- The code from the letter (FE-282)

  The code field of the email sign-up and of the password reset: six digits
  (anything else typed is dropped), the numeric keyboard, and the browser
  asked not to fill it in. No native maxlength: the browser would cut a
  pasted "123 456" to six characters before the space is dropped (FE-550).

  The label of the keyboard's Enter key is the caller's (FE-289): the field
  does not know what follows it. The sign-up's code is its last field ("go");
  the reset's code is followed by the new password ("next"). It is required,
  so a caller cannot forget it, as the first extraction of this field did.
-->

<template>
  <VInput
    ref="field"
    :model-value="modelValue"
    name="one-time-code"
    inputmode="numeric"
    autocomplete="off"
    :enterkeyhint="enterkeyhint"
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
import { digitsOnly } from '@/utils/inputRules'
import { CODE_DIGITS } from './emailAuth'

withDefaults(
  defineProps<{
    modelValue: string
    /** The label of the keyboard's Enter key: "go" on the last field, "next" before another. */
    enterkeyhint: 'go' | 'next'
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
  emit('update:modelValue', digitsOnly(value, CODE_DIGITS))
}
</script>
