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
    <p class="email-reset__text">{{ t('auth.email.resetIntro') }}</p>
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
    <p v-if="formNotice" class="email-reset__text" role="alert">{{ formNotice }}</p>
  </form>

  <form
    v-else-if="step === 'code'"
    class="email-reset"
    method="post"
    novalidate
    data-testid="email-reset-code"
    @submit.prevent="onComplete"
  >
    <p class="email-reset__text" role="status">
      {{ t('auth.email.resetSent', { address: sentTo }) }}
    </p>
    <input type="email" name="username" autocomplete="username" :value="sentTo" readonly hidden />
    <EmailCodeField
      ref="codeField"
      v-model="code"
      enterkeyhint="next"
      :error="notice === 'code_wrong' ? emailNoticePhrase(notice, refusal) : ''"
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
    <p v-if="formNotice" class="email-reset__text" role="alert">{{ formNotice }}</p>
    <p v-else-if="resent" class="email-reset__text" role="status">
      {{ t('auth.email.codeResent') }}
    </p>
    <div class="email-reset__actions">
      <button
        type="button"
        class="email-reset__action"
        :disabled="pending || resendActive"
        @click="onResend"
      >
        {{
          resendActive ? t('auth.email.resendIn', { seconds: resendLeft }) : t('auth.email.resend')
        }}
      </button>
      <button type="button" class="email-reset__action" :disabled="pending" @click="onEdit">
        {{ t('auth.email.editAddress') }}
      </button>
    </div>
  </form>

  <div v-else class="email-reset" data-testid="email-reset-done">
    <p class="email-reset__text" role="status">{{ t('auth.email.resetDone') }}</p>
    <VButton ref="doneButton" block @click="emit('signIn', sentTo)">
      {{ t('auth.email.signInWithNew') }}
    </VButton>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue'
import { t } from '@/locales'
import { VButton, VInput } from '@/components/ui'
import { useAuthStore } from '@/stores/auth'
import { useResendCooldown } from '@/composables/useResendCooldown'
import NewPasswordField from './NewPasswordField.vue'
import EmailCodeField from './EmailCodeField.vue'
import {
  ADDRESS_MAX_CHARS,
  CODE_DIGITS,
  emailCodeFlowNoticeFor,
  emailNoticePhrase,
  passwordFit,
  type EmailCodeFlowNotice,
  type EmailFlowRequest,
} from './emailAuth'

const emit = defineEmits<{
  /** The password is changed: sign in at this address. */
  signIn: [address: string]
}>()

/** Notices worded under a field, not in the form's alert line. */
const FIELD_NOTICES: ReadonlySet<EmailCodeFlowNotice> = new Set([
  'address_invalid',
  'password_too_short',
  'password_too_long',
  'password_too_common',
  'code_wrong',
])

const authStore = useAuthStore()

const step = ref<'address' | 'code' | 'done'>('address')
const address = ref('')
const code = ref('')
const password = ref('')
const pending = ref(false)
const notice = ref<EmailCodeFlowNotice | null>(null)
// The refusal behind the notice: the wait of a 429 and the tries left after
// a wrong code are worded from it.
const refusal = ref<unknown>(null)
const resent = ref(false)
// The flow's handle from the start, and the address it went to (as sent).
const attempt = ref('')
const sentTo = ref('')
const addressField = ref<{ focus: () => void } | null>(null)
const codeField = ref<{ focus: () => void } | null>(null)
const doneButton = ref<{ $el: HTMLElement } | null>(null)

// A new code can be asked for once the wait is over (useResendCooldown).
const { left: resendLeft, active: resendActive, start: startResendWait } = useResendCooldown()

const codeReady = computed(
  () => code.value.length === CODE_DIGITS && passwordFit(password.value) === 'ok',
)

/** The server's verdict on the password, worded for its field; '' for none. */
const serverPasswordError = computed((): string =>
  notice.value?.startsWith('password_') ? emailNoticePhrase(notice.value, refusal.value) : '',
)

/** The form-level line: every notice not worded under a field. */
const formNotice = computed((): string | null =>
  notice.value && !FIELD_NOTICES.has(notice.value)
    ? emailNoticePhrase(notice.value, refusal.value)
    : null,
)

onMounted(() => addressField.value?.focus())

/** Word a refusal of `request`: the start sends a letter, the completion does not. */
function refuse(error: unknown, request: EmailFlowRequest): void {
  notice.value = emailCodeFlowNoticeFor(error, request)
  refusal.value = error
}

/** Ask for a code; a new one starts a new flow (the old one is over). */
async function sendCode(): Promise<void> {
  const to = address.value.trim()
  const started = await authStore.startPasswordReset({ address: to })
  attempt.value = started.attempt
  sentTo.value = to
  code.value = ''
  startResendWait()
}

async function onStart(): Promise<void> {
  if (pending.value || address.value.trim() === '') return
  notice.value = null
  pending.value = true
  try {
    await sendCode()
  } catch (error) {
    refuse(error, 'start')
    return
  } finally {
    pending.value = false
  }
  resent.value = false
  step.value = 'code'
  await nextTick()
  codeField.value?.focus()
}

async function onComplete(): Promise<void> {
  if (pending.value || !codeReady.value) return
  notice.value = null
  resent.value = false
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
  // Done: the password is not needed any more.
  password.value = ''
  step.value = 'done'
  await nextTick()
  doneButton.value?.$el.focus()
}

async function onResend(): Promise<void> {
  if (pending.value) return
  notice.value = null
  resent.value = false
  pending.value = true
  try {
    await sendCode()
  } catch (error) {
    refuse(error, 'start')
    // The limit is spent: asking again at once ends the same way.
    if (notice.value === 'code_limit') startResendWait()
    return
  } finally {
    pending.value = false
  }
  resent.value = true
  await nextTick()
  codeField.value?.focus()
}

/** Back to the address, as typed: a typo is fixed there. */
async function onEdit(): Promise<void> {
  notice.value = null
  resent.value = false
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

.email-reset__text {
  font-family: var(--font-body);
  font-size: var(--velo-fs-16);
  color: var(--velo-text-primary);
  margin: 0;
  line-height: 1.4;
  text-align: center;
  overflow-wrap: anywhere;
}

.email-reset__actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: var(--space-2) var(--space-4);
}

.email-reset__action {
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

.email-reset__action:disabled {
  opacity: 0.6;
  cursor: default;
}
</style>
