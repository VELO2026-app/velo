<!--
  VELO Frontend -- The "confirm your email" step of joining a company (FE-384)

  A company (a closed school) admits a new person only with a confirmed
  address on the account, ANY address (BE-316; there are no company mail
  domains). SchoolJoinView shows this step under the invitation card instead
  of the join button while the preview answers reason=email_required.

    address -- the address to confirm -> POST /users/me/email/start;
    code    -- the code from the letter -> POST /users/me/email/complete.

  Done = `confirmed`: the account has the address, the screen joins.

  - The two doors, the fields and the actions under the code are the email
    sign-up's (views/auth: useEmailCodeFlow, EmailCodeField,
    EmailCodeActions); the account the server answers with goes into the auth
    store (confirmEmail), as on the sign-in and security screen.
  - The refusals read as the sign-up's, except the two the signed-in person's
    doors word differently (user.screens.security.notice.*): an address that
    belongs to another account, and a door that is switched off.
  - No autofocus on the first field: the invitation is read first, and the
    keyboard would cover it.
-->

<template>
  <section class="join-email" data-testid="join-email">
    <h3 class="join-email__title">{{ t('user.screens.schoolJoin.email.title') }}</h3>
    <EmailFormNote>{{ t('user.screens.schoolJoin.email.text') }}</EmailFormNote>

    <form
      v-if="step === 'address'"
      class="join-email__form"
      method="post"
      novalidate
      data-testid="join-email-address"
      @submit.prevent="onStart"
    >
      <VInput
        ref="addressField"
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
      <VButton type="submit" block :loading="pending" :disabled="address.trim() === ''">
        {{ t('auth.email.getCode') }}
      </VButton>
      <EmailFormNote v-if="alert" role="alert">{{ alert }}</EmailFormNote>
    </form>

    <form
      v-else
      class="join-email__form"
      method="post"
      novalidate
      data-testid="join-email-code"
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
      <VButton type="submit" block :loading="pending" :disabled="!codeReady">
        {{ t('user.screens.schoolJoin.email.confirm') }}
      </VButton>
      <EmailFormNote v-if="alert" role="alert">{{ alert }}</EmailFormNote>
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
  </section>
</template>

<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import { t } from '@/locales'
import { VButton, VInput } from '@/components/ui'
import { useAuthStore } from '@/stores/auth'
import { startEmail } from '@/api/users'
import EmailCodeField from '@/views/auth/EmailCodeField.vue'
import EmailCodeActions from '@/views/auth/EmailCodeActions.vue'
import EmailFormNote from '@/views/auth/EmailFormNote.vue'
import { useEmailCodeFlow, type StartedFlow } from '@/views/auth/useEmailCodeFlow'
import { ADDRESS_MAX_CHARS, CODE_DIGITS, emailNoticePhrase } from '@/views/auth/emailAuth'

const emit = defineEmits<{
  /** The code proved the mailbox: the address is the account's. */
  confirmed: []
}>()

const authStore = useAuthStore()

const step = ref<'address' | 'code'>('address')
const address = ref('')
const addressField = ref<{ focus: () => void } | null>(null)

const {
  pending,
  notice,
  resent,
  attempt,
  sentTo,
  code,
  setCodeField,
  resendLeft,
  codeError,
  formNotice,
  refuse,
  clearNotices,
  focusCode,
  sendCode,
  resend,
} = useEmailCodeFlow(begin)

/** The form's alert line, with the signed-in doors' own words. */
const alert = computed((): string | null => {
  if (notice.value === 'email_taken' || notice.value === 'closed') {
    return t(`user.screens.security.notice.${notice.value}`)
  }
  return formNotice.value
})

// A code that ran out of time or tries is over with its flow: confirm waits
// for "send the code again".
const codeReady = computed(
  () =>
    code.value.length === CODE_DIGITS &&
    notice.value !== 'expired' &&
    notice.value !== 'code_exhausted',
)

async function begin(): Promise<StartedFlow> {
  const to = address.value.trim()
  const started = await startEmail({ address: to })
  return { attempt: started.attempt, sentTo: to }
}

async function onStart(): Promise<void> {
  if (address.value.trim() === '') return
  if (!(await sendCode())) return
  step.value = 'code'
  await focusCode()
}

/** Back to the address, as typed; the notice on screen is the caller's to keep or drop. */
async function backToAddress(): Promise<void> {
  step.value = 'address'
  await nextTick()
  addressField.value?.focus()
}

function onEdit(): Promise<void> {
  clearNotices()
  return backToAddress()
}

async function onComplete(): Promise<void> {
  if (pending.value || !codeReady.value) return
  clearNotices()
  pending.value = true
  try {
    await authStore.confirmEmail({ attempt: attempt.value, code: code.value })
  } catch (error) {
    refuse(error, 'complete')
    pending.value = false
    // Another account got the address: the flow is over, and the address is
    // what to change. The notice stays; the field is enabled again by now.
    if (notice.value === 'email_taken') await backToAddress()
    return
  }
  // The button holds: the screen takes the step off and joins.
  emit('confirmed')
}
</script>

<style scoped>
.join-email {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.join-email__title {
  margin: 0;
  font-family: var(--font-body);
  font-size: var(--velo-fs-20);
  color: var(--velo-text-primary);
  text-align: center;
}

.join-email__form {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}
</style>
