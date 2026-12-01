<!--
  VELO Frontend -- The actions under a code field (FE-289)

  The two text buttons under the code of the email sign-up and of the password
  reset: "send the code again" and the way back to what the letter went to.
  While the wait before a new code runs, the first one counts the seconds
  down and is shut (composables/useResendCooldown.ts). Every action is shut
  while a request is out.
-->

<template>
  <div class="email-code-actions">
    <button
      type="button"
      class="email-code-actions__action"
      :disabled="pending || resendLeft > 0"
      @click="emit('resend')"
    >
      {{
        resendLeft > 0 ? t('auth.email.resendIn', { seconds: resendLeft }) : t('auth.email.resend')
      }}
    </button>
    <button
      type="button"
      class="email-code-actions__action"
      :disabled="pending"
      @click="emit('edit')"
    >
      {{ editLabel }}
    </button>
  </div>
</template>

<script setup lang="ts">
import { t } from '@/locales'

defineProps<{
  /** A request is out: both actions are shut. */
  pending: boolean
  /** Whole seconds until a new code can be asked for; 0 when it can be. */
  resendLeft: number
  /** The second action's label: what the person goes back to change. */
  editLabel: string
}>()

const emit = defineEmits<{
  /** Send the code again. */
  resend: []
  /** Go back to what the letter went to. */
  edit: []
}>()
</script>

<style scoped>
.email-code-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: var(--space-2) var(--space-4);
}

.email-code-actions__action {
  padding: var(--space-2) var(--space-1);
  border: none;
  background: none;
  font-family: var(--font-body);
  font-size: var(--velo-fs-16);
  color: var(--velo-text-secondary);
  text-decoration: underline;
  text-underline-offset: 3px;
  cursor: pointer;
}

.email-code-actions__action:disabled {
  opacity: 0.6;
  cursor: default;
}
</style>
