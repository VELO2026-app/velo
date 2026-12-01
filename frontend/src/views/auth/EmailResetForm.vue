<!--
  VELO Frontend -- Password reset by email (FE-282)

  "Forgot the password" of the email sign-in, on the login screen
  (TelegramLoginView), while the instance option login_email is on:

    address -- the account's address -> POST /auth/email/reset/start;
    code    -- the code from the letter and the new password ->
               POST /auth/email/reset/complete (204);
    done    -- "the password is changed": no session comes of a reset (the
               server closes every session of the account and opens none), so
               the person signs in -- the button opens the email sign-in with
               the address filled in (the parent's `signIn`).

  - The start answers the same for any address (BE-271: only an active
    account's gets a letter), so the code step says "if there is an account
    at this address": the screen never tells whether there is one.
  - An account that has an address but no password yet (a Telegram account
    that added its address, BE-270) gets the code too: the reset is how it
    sets its first password and starts signing in by email.
  - The code step -- its state, its refusals, the new code behind a wait -- is
    shared with the sign-up (useEmailCodeFlow.ts); the actions under the code
    are EmailCodeActions.
  - The server checks the new password before the code, so a password it
    refuses does not spend a try of the code.
  - The password lives in this form's state only: into the request body and
    nowhere else. A hidden username field carries the address, so a password
    manager files the new password under the right account.

  No mockup (DSGN has none): the fields and look of the email sign-up.
-->

<template>
  <form
    v-if="step === 'address'"
    class="email-reset"
    method="post"
    novalidate
    data-testid="email-reset"
    @submit.prevent="onStart"
  >
    <EmailFormNote>{{ t('auth.email.resetIntro') }}</EmailFormNote>
    <VInput
      ref="addressField"
      v-model="address"
      name="email"
      type="email"
      kind="email"
      autocomplete="username"
      :maxlength="ADDRESS_MAX_CHARS"
      :label="t('auth.email.address')"
      :error="notice === 'address_invalid' ? emailNoticePhrase(notice) : ''"
      :disabled="pending"
    />
    <VButton type="submit" block :loading="pending" :disabled="address.trim() === ''">
      {{ t('auth.email.getCode') }}
    </VButton>
    <EmailFormNote v-if="formNotice" role="alert">{{ formNotice }}</EmailFormNote>
  </form>

  <form
    v-else-if="step === 'code'"
    class="email-reset"
    method="post"
    novalidate
    data-testid="email-reset-code"
    @submit.prevent="onComplete"
  >
    <EmailFormNote role="status">
      {{ t('auth.email.resetSent', { address: sentTo }) }}
    </EmailFormNote>
    <input type="email" name="username" autocomplete="username" :value="sentTo" readonly hidden />
    <EmailCodeField
      ref="codeField"
      v-model="code"
      enterkeyhint="next"
      :error="codeError"
      :disabled="pending"
    />
    <NewPasswordField
      v-model="password"
      :label="t('auth.email.newPassword')"
      :error="serverPasswordError"
      :disabled="pending"
    />
    <VButton type="submit" block :loading="pending" :disabled="!codeReady">
      {{ t('auth.email.savePassword') }}
    </VButton>
    <EmailFormNote v-if="formNotice" role="alert">{{ formNotice }}</EmailFormNote>
    <EmailFormNote v-else-if="resent" role="status">
      {{ t('auth.email.codeResent') }}
    </EmailFormNote>
    <EmailCodeActions
      :pending="pending"
      :resend-left="resendLeft"
      :edit-label="t('auth.email.editAddress')"
      @resend="resend"
      @edit="onEdit"
    />
  </form>

  <div v-else class="email-reset" data-testid="email-reset-done">
    <EmailFormNote role="status">{{ t('auth.email.resetDone') }}</EmailFormNote>
    <VButton ref="doneButton" block @click="emit('signIn', sentTo)">
      {{ t('auth.email.signInWithNew') }}
    </VButton>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onActivated, onMounted, ref } from 'vue'
import { t } from '@/locales'
import { VButton, VInput } from '@/components/ui'
import { useAuthStore } from '@/stores/auth'
import NewPasswordField from './NewPasswordField.vue'
import EmailCodeField from './EmailCodeField.vue'
import EmailCodeActions from './EmailCodeActions.vue'
import EmailFormNote from './EmailFormNote.vue'
import { useEmailCodeFlow, type StartedFlow } from './useEmailCodeFlow'
import { ADDRESS_MAX_CHARS, CODE_DIGITS, emailNoticePhrase, passwordFit } from './emailAuth'

const emit = defineEmits<{
  /** The password is changed: sign in at this address. */
  signIn: [address: string]
}>()

const authStore = useAuthStore()

const step = ref<'address' | 'code' | 'done'>('address')
const address = ref('')
const password = ref('')
const addressField = ref<{ focus: () => void } | null>(null)
const doneButton = ref<{ $el: HTMLElement } | null>(null)

const {
  pending,
  notice,
  resent,
  attempt,
  sentTo,
  code,
  codeField,
  resendLeft,
  serverPasswordError,
  codeError,
  formNotice,
  refuse,
  clearNotices,
  focusCode,
  sendCode,
  resend,
} = useEmailCodeFlow(begin)

const codeReady = computed(
  () => code.value.length === CODE_DIGITS && passwordFit(password.value) === 'ok',
)

onMounted(() => addressField.value?.focus())
// Back from another way in (the login screen keeps a started reset, FE-289):
// the focus goes where the person left off.
onActivated(() => {
  if (step.value === 'address') addressField.value?.focus()
  else if (step.value === 'code') codeField.value?.focus()
  else doneButton.value?.$el.focus()
})

/** Ask for a code; a new one starts a new flow (the old one is over). */
async function begin(): Promise<StartedFlow> {
  const to = address.value.trim()
  const started = await authStore.startPasswordReset({ address: to })
  return { attempt: started.attempt, sentTo: to }
}

async function onStart(): Promise<void> {
  if (address.value.trim() === '') return
  if (!(await sendCode())) return
  step.value = 'code'
  await focusCode()
}

async function onComplete(): Promise<void> {
  if (pending.value || !codeReady.value) return
  clearNotices()
  pending.value = true
  try {
    await authStore.completePasswordReset({
      attempt: attempt.value,
      code: code.value,
      password: password.value,
    })
  } catch (error) {
    refuse(error, 'complete')
    return
  } finally {
    pending.value = false
  }
  // Done: nothing of the flow is needed any more (the server dropped it before
  // it wrote the password; the address stays for the sign-in).
  password.value = ''
  code.value = ''
  attempt.value = ''
  step.value = 'done'
  await nextTick()
  doneButton.value?.$el.focus()
}

/** Back to the address, as typed: a typo is fixed there. */
async function onEdit(): Promise<void> {
  clearNotices()
  step.value = 'address'
  await nextTick()
  addressField.value?.focus()
}
</script>

<style scoped>
.email-reset {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  width: 100%;
  max-width: var(--velo-content-width);
  text-align: left;
}
</style>
