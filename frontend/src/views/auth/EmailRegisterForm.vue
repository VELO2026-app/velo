<!--
  VELO Frontend -- Sign-up by email (FE-282)

  The email way to a new account, on the login screen (TelegramLoginView),
  while the instance option login_email is on. Three steps in one place, so the
  address the person came from (loginDestination) is never lost:

    details -- name, address, password;
    documents -- the legal documents, accepted before anything is sent (FE-195,
               LegalSignUpStep) -> POST /auth/email/register/start; the
               language is the interface's (signed out: the browser's,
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
  - The consent is recorded right after the code: before it there is no
    account to record it on (BE-225). It names the versions and the language
    the person saw. If that request fails, the onboarding asks again.
  - The documents step is a whole screen: `documents` tells the login screen to
    take its logo and its other ways in off (TelegramLoginView).
  - What the server refuses about a field (the address, the password) comes
    after the documents: the person is taken back to that field, and the
    documents stay accepted.

  No mockup for the details and the code (the documents have one, DSGN-30): kit
  fields and button in the login screen's column, as EmailLoginForm.
-->

<template>
  <form
    v-if="step === 'details'"
    class="email-register"
    method="post"
    novalidate
    data-testid="email-register"
    @submit.prevent="onDetails"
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
      ref="addressField"
      v-model="address"
      name="email"
      type="email"
      kind="email"
      autocomplete="email"
      :maxlength="ADDRESS_MAX_CHARS"
      :label="t('auth.email.address')"
      :error="formatError || (notice === 'address_invalid' ? emailNoticePhrase(notice) : '')"
      :disabled="pending"
      @blur="onAddressBlur"
    />
    <NewPasswordField
      v-model="password"
      :label="t('auth.email.password')"
      :error="serverPasswordError"
      :disabled="pending"
    />
    <VButton type="submit" block :disabled="!detailsReady">
      {{ t('legal.signUp.continue') }}
    </VButton>
  </form>

  <LegalSignUpStep
    v-else-if="step === 'documents'"
    v-model="acceptedDocuments"
    by-email
    :saving="pending"
    :error="formNotice ?? ''"
    @back="onEdit"
    @submit="onStart"
  />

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
import { computed, nextTick, onActivated, onMounted, ref, watch } from 'vue'
import { getLocale, t } from '@/locales'
import { VButton, VInput } from '@/components/ui'
import { useAuthStore } from '@/stores/auth'
import { loginDestination } from '@/composables/useAuth'
import { useEmailCheck } from '@/composables/useEmailCheck'
import { ApiResponseError } from '@/api/client'
import { detectDeviceTimezone } from '@/utils/deviceTimezone'
import NewPasswordField from './NewPasswordField.vue'
import EmailCodeField from './EmailCodeField.vue'
import EmailCodeActions from './EmailCodeActions.vue'
import EmailFormNote from './EmailFormNote.vue'
import { useEmailCodeFlow, type StartedFlow } from './useEmailCodeFlow'
import LegalSignUpStep from '@/components/onboarding/LegalSignUpStep.vue'
import type { AcceptedDocument, LegalConsentsRequest } from '@/api/legal'
import type { EmailRegisterStartRequest } from '@/api/types'
import {
  ADDRESS_MAX_CHARS,
  CODE_DIGITS,
  FIRST_NAME_MAX_CHARS,
  emailNoticePhrase,
  passwordFit,
} from './emailAuth'

const authStore = useAuthStore()

const emit = defineEmits<{
  /** The documents step has opened (true) or closed: it takes the whole screen. */
  documents: [open: boolean]
}>()

const step = ref<'details' | 'documents' | 'code'>('details')
watch(step, (now) => emit('documents', now === 'documents'))
const firstName = ref('')
const address = ref('')
const password = ref('')
const acceptedDocuments = ref<AcceptedDocument[] | null>(null)
/** The consent as it was given: the versions and the language on screen then. */
let consent: LegalConsentsRequest | null = null
const firstField = ref<{ focus: () => void } | null>(null)
const addressField = ref<{ focus: () => void } | null>(null)
const { formatError, checkFormat, onAddressBlur } = useEmailCheck(address)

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

function onDetails(): void {
  if (!detailsReady.value) return
  if (!checkFormat()) {
    addressField.value?.focus()
    return
  }
  step.value = 'documents'
}

/** The button of the documents: the consent is kept for the account, the letter goes. */
async function onStart(): Promise<void> {
  if (pending.value || !acceptedDocuments.value) return
  consent = { language: getLocale(), documents: acceptedDocuments.value }
  if (await sendCode()) {
    step.value = 'code'
    await focusCode()
  } else if (!formNotice.value) {
    // Refused for a field: it is said there.
    await toDetails()
  }
}

async function onComplete(): Promise<void> {
  if (pending.value || code.value.length !== CODE_DIGITS) return
  clearNotices()
  pending.value = true
  try {
    await authStore.completeEmailRegistration(
      { attempt: attempt.value, code: code.value },
      loginDestination.value,
      consent,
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
  await toDetails()
}

async function toDetails(): Promise<void> {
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
