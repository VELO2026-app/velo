<!--
  VELO Frontend -- A new password, with its rule on screen (FE-282)

  The password field of the email sign-up and of the password reset: the
  rule (10 to 256 characters, counted as the backend counts them -- see
  emailAuth.ts) is on screen BEFORE the submit and tied to the field; a
  password over the limit is said under the field at once. Whether it is too
  common only the server knows: its verdict comes in as `error` and wins.

  The browser is told this is a new password (autocomplete new-password), so
  a password manager offers to make and keep one.
-->

<template>
  <div class="new-password">
    <VInput
      :model-value="modelValue"
      name="new-password"
      type="password"
      autocomplete="new-password"
      :label="label"
      :error="shownError"
      v-bind="shownError ? {} : { 'aria-describedby': ruleId }"
      :disabled="disabled"
      @update:model-value="emit('update:modelValue', $event)"
    />
    <p :id="ruleId" class="new-password__rule">
      {{ t('auth.email.passwordRule', { min: PASSWORD_MIN_CHARS, max: PASSWORD_MAX_CHARS }) }}
    </p>
  </div>
</template>

<script setup lang="ts">
import { computed, useId } from 'vue'
import { t } from '@/locales'
import { VInput } from '@/components/ui'
import { PASSWORD_MAX_CHARS, PASSWORD_MIN_CHARS, emailNoticePhrase, passwordFit } from './emailAuth'

const props = withDefaults(
  defineProps<{
    modelValue: string
    /** The field's label. */
    label: string
    /** The server's verdict on the password, already worded; '' for none. */
    error?: string
    disabled?: boolean
  }>(),
  { error: '', disabled: false },
)

const emit = defineEmits<{ 'update:modelValue': [value: string] }>()

const ruleId = useId()

/** The server's verdict, else a password over the limit. */
const shownError = computed((): string => {
  if (props.error) return props.error
  return passwordFit(props.modelValue) === 'long' ? emailNoticePhrase('password_too_long') : ''
})
</script>

<style scoped>
.new-password__rule {
  font-family: var(--font-body);
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
  margin: var(--space-1) 0 0 0;
  line-height: 1.4;
}
</style>
