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
  - The code step -- its state, its refusals, the new code behind a wait -- is
    shared with the password reset (useEmailCodeFlow.ts); the actions under
    the code are EmailCodeActions.
  - The password lives in this form's state only, while the code step may
    still need it to send the code again: into the request body and nowhere
    else. The code field asks the browser not to fill it in.
  - Consents are not here: there is no account to record them on before the
    code. They are accepted right after it, before the end of the onboarding
    (POST /users/me/legal-consents, BE-225; the screen is FE-195).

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
    <NewPasswordField
      v-model="password"
      :label="t('auth.email.password')"
      :error="serverPasswordError"
      :disabled="pending"
    />
    <VButton type="submit" block :loading="pending" :disabled="!detailsReady">
      {{ t('auth.email.getCode') }}
    </VButton>
    <EmailFormNote v-if="formNotice" role="alert">{{ formNotice }}</EmailFormNote>
  </form>

  <form
    v-else
    class="email-register"
    method="post"
    novalidate
    data-testid="email-register-code"
    @submit.prevent="onComplete"
  >
    <EmailFormNote role="status">
      {{ t('auth.email.codeSent', { address: sentTo }) }}
    </EmailFormNote>
    <EmailCodeField
      :ref="setCodeField"
      v-model="code"
      enterkeyhint="go"
      :error="codeError"
      :disabled="pending"
    />
    <VButton type="submit" block :loading="pending" :disabled="code.length !== CODE_DIGITS">
      {{ t('auth.email.confirm') }}
    </VButton>
    <EmailFormNote v-if="formNotice" role="alert">{{ formNotice }}</EmailFormNote>
    <EmailFormNote v-else-if="resent" role="status">
      {{ t('auth.email.codeResent') }}
    </EmailFormNote>
    <EmailCodeActions
      :pending="pending"
      :resend-left="resendLeft"
      :edit-label="t('auth.email.edit')"
      @resend="resend"
      @edit="onEdit"
    />
  </form>
</template>

<script setup lang="ts">
import { computed, nextTick, onActivated, onMounted, ref } from 'vue'
import { getLocale, t } from '@/locales'
import { VButton, VInput } from '@/components/ui'
import { useAuthStore } from '@/stores/auth'
import { loginDestination } from '@/composables/useAuth'
import { ApiResponseError } from '@/api/client'
import { detectDeviceTimezone } from '@/utils/deviceTimezone'
import NewPasswordField from './NewPasswordField.vue'
import EmailCodeField from './EmailCodeField.vue'
import EmailCodeActions from './EmailCodeActions.vue'
import EmailFormNote from './EmailFormNote.vue'
import { useEmailCodeFlow, type StartedFlow } from './useEmailCodeFlow'
import type { EmailRegisterStartRequest } from '@/api/types'
import {
  ADDRESS_MAX_CHARS,
  CODE_DIGITS,
  FIRST_NAME_MAX_CHARS,
  emailNoticePhrase,
  passwordFit,
} from './emailAuth'

const authStore = useAuthStore()

const step = ref<'details' | 'code'>('details')
const firstName = ref('')
const address = ref('')
const password = ref('')
const firstField = ref<{ focus: () => void } | null>(null)

const {
  pending,
  notice,
  resent,
  attempt,
  sentTo,
  code,
  setCodeField,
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

const fit = computed(() => passwordFit(password.value))
const detailsReady = computed(
  () => firstName.value.trim() !== '' && address.value.trim() !== '' && fit.value === 'ok',
)

onMounted(() => firstField.value?.focus())
// Back from another way in (the login screen keeps a started sign-up, FE-289):
// the focus goes where the person left off.
onActivated(() => {
  if (step.value === 'code') void focusCode()
  else firstField.value?.focus()
})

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
 * Start the flow with the details. A zone the server does not know is not the
 * person's problem: the start goes again without one (the account starts on
 * UTC and the onboarding sets the zone).
 */
async function begin(): Promise<StartedFlow> {
  let started
  try {
    started = await authStore.startEmailRegistration(details(detectDeviceTimezone()))
  } catch (error) {
    if (!(error instanceof ApiResponseError) || error.code !== 'timezone_invalid') throw error
    started = await authStore.startEmailRegistration(details(null))
  }
  return { attempt: started.attempt, sentTo: address.value.trim() }
}

async function onStart(): Promise<void> {
  if (!detailsReady.value) return
  if (!(await sendCode())) return
  step.value = 'code'
  await focusCode()
}

async function onComplete(): Promise<void> {
  if (pending.value || code.value.length !== CODE_DIGITS) return
  clearNotices()
  pending.value = true
  try {
    await authStore.completeEmailRegistration(
      { attempt: attempt.value, code: code.value },
      loginDestination.value,
    )
    // The page is leaving for the destination: the button holds until then.
  } catch (error) {
    refuse(error, 'complete')
    pending.value = false
  }
}

/**
 * Back to the details, as they were: a typo in the address is fixed there.
 * The typed code needs no clearing: the code step comes back only through a
 * new start, and sendCode() clears it.
 */
async function onEdit(): Promise<void> {
  clearNotices()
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
</style>
