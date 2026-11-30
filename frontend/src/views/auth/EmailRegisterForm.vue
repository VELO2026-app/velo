<!--
  VELO Frontend -- Sign-up by email (FE-282)

  The email way to a new account, on the login screen (TelegramLoginView),
  while the instance option login_email is on. Two steps in one place, so the
  address the person came from (loginDestination) is never lost:

    details -- name, address, password -> POST /auth/email/register/start;
               the language is the interface's (signed out: the browser's,
               when the instance offers it -- locales/index.ts), the time
               zone the device's (utils/deviceTimezone.ts);
    code    -- the code from the letter -> POST /auth/email/register/complete
               -> the account and a session in it -> a fresh page at the
               destination (stores/auth.ts, _finishOnFreshPage).

  - The start answers the same for an address that already has an account
    (BE-271: that one gets a letter "you already have an account"), so the
    code step reads the same either way: the screen never tells.
  - The password rules (10 to 256 characters, counted as the backend counts
    them; no composition rules) are on screen BEFORE the submit; "too common"
    only the server knows, and its answer lands under the password field.
  - The password lives in this form's state only, while the code step may
    still need it to send the code again: into the request body and nowhere
    else. The code field asks the browser not to fill it in.
  - Consents (the offer, personal data) are not here yet: the backend has no
    field for them until BE-225. They join the details step then -- a
    required checkbox above the submit and its field in register/start.

  No mockup (DSGN has none for the email sign-up): kit fields and button in
  the login screen's column, as EmailLoginForm.
-->

<template>
  <form
    v-if="step === 'details'"
    class="email-register"
    method="post"
    novalidate
    data-testid="email-register"
    @submit.prevent="onStart"
  >
    <VInput
      ref="firstField"
      v-model="firstName"
      name="given-name"
      autocomplete="given-name"
      :maxlength="FIRST_NAME_MAX_CHARS"
      :label="t('auth.email.firstName')"
      :disabled="pending"
    />
    <VInput
      v-model="address"
      name="email"
      type="email"
      kind="email"
      autocomplete="email"
      :maxlength="ADDRESS_MAX_CHARS"
      :label="t('auth.email.address')"
      :error="notice === 'address_invalid' ? emailNoticePhrase(notice) : ''"
      :disabled="pending"
    />
    <div class="email-register__password">
      <VInput
        v-model="password"
        name="new-password"
        type="password"
        autocomplete="new-password"
        :label="t('auth.email.password')"
        :error="passwordError"
        v-bind="passwordError ? {} : { 'aria-describedby': ruleId }"
        :disabled="pending"
      />
      <p :id="ruleId" class="email-register__rule">
        {{ t('auth.email.passwordRule', { min: PASSWORD_MIN_CHARS, max: PASSWORD_MAX_CHARS }) }}
      </p>
    </div>
    <VButton type="submit" block :loading="pending" :disabled="!detailsReady">
      {{ t('auth.email.getCode') }}
    </VButton>
    <p v-if="formNotice" class="email-register__notice" role="alert">{{ formNotice }}</p>
  </form>

  <form
    v-else
    class="email-register"
    method="post"
    novalidate
    data-testid="email-register-code"
    @submit.prevent="onComplete"
  >
    <p class="email-register__sent" role="status">
      {{ t('auth.email.codeSent', { address: sentTo }) }}
    </p>
    <VInput
      ref="codeField"
      :model-value="code"
      name="one-time-code"
      inputmode="numeric"
      autocomplete="off"
      enterkeyhint="go"
      :maxlength="CODE_DIGITS"
      :label="t('auth.email.code')"
      :error="notice === 'code_wrong' ? emailNoticePhrase(notice, refusal) : ''"
      :disabled="pending"
      @update:model-value="onCodeInput"
    />
    <VButton type="submit" block :loading="pending" :disabled="code.length !== CODE_DIGITS">
      {{ t('auth.email.confirm') }}
    </VButton>
    <p v-if="formNotice" class="email-register__notice" role="alert">{{ formNotice }}</p>
    <p v-else-if="resent" class="email-register__notice" role="status">
      {{ t('auth.email.codeResent') }}
    </p>
    <div class="email-register__actions">
      <button type="button" class="email-register__action" :disabled="pending" @click="onResend">
        {{ t('auth.email.resend') }}
      </button>
      <button type="button" class="email-register__action" :disabled="pending" @click="onEdit">
        {{ t('auth.email.edit') }}
      </button>
    </div>
  </form>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, ref, useId } from 'vue'
import { getLocale, t } from '@/locales'
import { VButton, VInput } from '@/components/ui'
import { useAuthStore } from '@/stores/auth'
import { loginDestination } from '@/composables/useAuth'
import { ApiResponseError } from '@/api/client'
import { detectDeviceTimezone } from '@/utils/deviceTimezone'
import type { EmailRegisterStartRequest } from '@/api/types'
import {
  ADDRESS_MAX_CHARS,
  CODE_DIGITS,
  FIRST_NAME_MAX_CHARS,
  PASSWORD_MAX_CHARS,
  PASSWORD_MIN_CHARS,
  emailNoticePhrase,
  emailSignUpNoticeFor,
  passwordFit,
  type EmailSignUpNotice,
} from './emailAuth'

/** Notices worded under a field, not in the form's alert line. */
const FIELD_NOTICES: ReadonlySet<EmailSignUpNotice> = new Set([
  'address_invalid',
  'password_too_short',
  'password_too_long',
  'password_too_common',
  'code_wrong',
])

const authStore = useAuthStore()
const ruleId = useId()

const step = ref<'details' | 'code'>('details')
const firstName = ref('')
const address = ref('')
const password = ref('')
const code = ref('')
const pending = ref(false)
const notice = ref<EmailSignUpNotice | null>(null)
// The refusal behind the notice: the wait of a 429 and the tries left after
// a wrong code are worded from it.
const refusal = ref<unknown>(null)
const resent = ref(false)
// The flow's handle from the start, and the address it went to (as sent).
const attempt = ref('')
const sentTo = ref('')
const firstField = ref<{ focus: () => void } | null>(null)
const codeField = ref<{ focus: () => void } | null>(null)

const fit = computed(() => passwordFit(password.value))
const detailsReady = computed(
  () => firstName.value.trim() !== '' && address.value.trim() !== '' && fit.value === 'ok',
)

/** The password field's error: the server's verdict, else a too-long entry. */
const passwordError = computed((): string => {
  if (notice.value?.startsWith('password_')) return emailNoticePhrase(notice.value, refusal.value)
  return fit.value === 'long' ? emailNoticePhrase('password_too_long') : ''
})

/** The form-level line: every notice not worded under a field. */
const formNotice = computed((): string | null =>
  notice.value && !FIELD_NOTICES.has(notice.value)
    ? emailNoticePhrase(notice.value, refusal.value)
    : null,
)

onMounted(() => firstField.value?.focus())

function refuse(error: unknown): void {
  notice.value = emailSignUpNoticeFor(error)
  refusal.value = error
}

function details(timezone: string | null): EmailRegisterStartRequest {
  return {
    address: address.value.trim(),
    password: password.value,
    first_name: firstName.value.trim(),
    language: getLocale(),
    timezone,
  }
}

/**
 * Send the details. A zone the server does not know is not the person's
 * problem: the start goes again without one (the account starts on UTC and
 * the onboarding sets the zone).
 */
async function sendDetails(): Promise<void> {
  try {
    const started = await authStore.startEmailRegistration(details(detectDeviceTimezone()))
    attempt.value = started.attempt
  } catch (error) {
    if (!(error instanceof ApiResponseError) || error.code !== 'timezone_invalid') throw error
    const started = await authStore.startEmailRegistration(details(null))
    attempt.value = started.attempt
  }
  sentTo.value = address.value.trim()
  code.value = ''
}

async function onStart(): Promise<void> {
  if (pending.value || !detailsReady.value) return
  notice.value = null
  pending.value = true
  try {
    await sendDetails()
  } catch (error) {
    refuse(error)
    return
  } finally {
    pending.value = false
  }
  resent.value = false
  step.value = 'code'
  await focusCode()
}

/** Focus the code field once it is on screen and enabled again. */
async function focusCode(): Promise<void> {
  await nextTick()
  codeField.value?.focus()
}

function onCodeInput(value: string): void {
  code.value = value.replace(/\D/g, '').slice(0, CODE_DIGITS)
}

async function onComplete(): Promise<void> {
  if (pending.value || code.value.length !== CODE_DIGITS) return
  notice.value = null
  resent.value = false
  pending.value = true
  try {
    await authStore.completeEmailRegistration(
      { attempt: attempt.value, code: code.value },
      loginDestination.value,
    )
    // The page is leaving for the destination: the button holds until then.
  } catch (error) {
    refuse(error)
    pending.value = false
  }
}

/** A new code: the same details start a new flow (the old one is over). */
async function onResend(): Promise<void> {
  if (pending.value) return
  notice.value = null
  resent.value = false
  pending.value = true
  try {
    await sendDetails()
  } catch (error) {
    refuse(error)
    return
  } finally {
    pending.value = false
  }
  resent.value = true
  await focusCode()
}

/**
 * Back to the details, as they were: a typo in the address is fixed there.
 * The typed code needs no clearing: the code step comes back only through a
 * new start, and sendDetails() clears it.
 */
async function onEdit(): Promise<void> {
  notice.value = null
  resent.value = false
  step.value = 'details'
  await nextTick()
  firstField.value?.focus()
}
</script>

<style scoped>
.email-register {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  width: 100%;
  max-width: var(--velo-content-width);
  text-align: left;
}

.email-register__rule {
  font-family: var(--font-body);
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
  margin: var(--space-1) 0 0 0;
  line-height: 1.4;
}

.email-register__sent,
.email-register__notice {
  font-family: var(--font-body);
  font-size: var(--velo-fs-16);
  color: var(--velo-text-primary);
  margin: 0;
  line-height: 1.4;
  text-align: center;
  overflow-wrap: anywhere;
}

.email-register__actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: var(--space-2) var(--space-4);
}

.email-register__action {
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

.email-register__action:disabled {
  opacity: 0.6;
  cursor: default;
}
</style>
