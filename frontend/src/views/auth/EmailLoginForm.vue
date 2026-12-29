<!--
  VELO Frontend -- Sign-in by email and password (FE-282)

  The email way into the app beside Telegram, on the login screen
  (TelegramLoginView), while the instance option login_email is on. The
  backend door is POST /api/v1/auth/email/login (BE-271).

  - One answer for every miss: an unknown address and a wrong password read
    the same (emailAuth.ts), so the screen never tells whether an account
    exists.
  - The password lives in this form's state only: into the request body and
    nowhere else -- no storage, no address bar, no log. The form posts
    nothing by itself (method="post", the submit handler prevents it), so
    even a broken handler cannot put the password into a query string.
  - A sign-in ends on a fresh page load at the address the person was on
    (loginDestination; stores/auth.ts, _finishOnFreshPage): the button holds
    until the page leaves.

  No mockup (DSGN has none for the email sign-in): kit fields and button in
  the login screen's column.
-->

<template>
  <form
    class="email-login"
    method="post"
    novalidate
    data-testid="email-login"
    @submit.prevent="onSubmit"
  >
    <VInput
      ref="addressField"
      v-model="address"
      class="email-login__field"
      name="email"
      type="email"
      kind="email"
      autocomplete="username"
      :maxlength="ADDRESS_MAX_CHARS"
      :label="t('auth.email.address')"
      :error="formatError || (notice === 'address_invalid' ? emailNoticePhrase(notice) : '')"
      :disabled="pending"
      @blur="onAddressBlur"
    />
    <VInput
      ref="passwordField"
      v-model="password"
      class="email-login__field"
      name="password"
      type="password"
      autocomplete="current-password"
      enterkeyhint="go"
      :maxlength="PASSWORD_BODY_MAX_CHARS"
      :label="t('auth.email.password')"
      :disabled="pending"
    />
    <VButton type="submit" block :loading="pending" :disabled="!filled">
      {{ t('auth.email.signIn') }}
    </VButton>
    <p v-if="notice && notice !== 'address_invalid'" class="email-login__notice" role="alert">
      {{ emailNoticePhrase(notice, refusal) }}
    </p>
  </form>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { t } from '@/locales'
import { VButton, VInput } from '@/components/ui'
import { useAuthStore } from '@/stores/auth'
import { loginDestination } from '@/composables/useAuth'
import { useEmailCheck } from '@/composables/useEmailCheck'
import {
  ADDRESS_MAX_CHARS,
  PASSWORD_BODY_MAX_CHARS,
  emailLoginNoticeFor,
  emailNoticePhrase,
  type EmailLoginNotice,
} from './emailAuth'

const authStore = useAuthStore()
const props = withDefaults(
  defineProps<{
    /** An address to start with (after a password reset, FE-282). */
    initialAddress?: string
  }>(),
  { initialAddress: '' },
)

const address = ref(props.initialAddress)
const password = ref('')
const pending = ref(false)
const notice = ref<EmailLoginNotice | null>(null)
// The refusal behind the notice: the wait of a 429 is worded from it.
const refusal = ref<unknown>(null)
const addressField = ref<{ focus: () => void } | null>(null)
const passwordField = ref<{ focus: () => void } | null>(null)
const { formatError, checkFormat, onAddressBlur } = useEmailCheck(address)

const filled = computed(() => address.value.trim() !== '' && password.value !== '')

// With the address known, the password is what is left to type.
onMounted(() => (props.initialAddress ? passwordField : addressField).value?.focus())

async function onSubmit(): Promise<void> {
  if (pending.value || !filled.value) return
  notice.value = null
  if (!checkFormat()) {
    addressField.value?.focus()
    return
  }
  pending.value = true
  try {
    await authStore.loginViaEmail(
      { address: address.value.trim(), password: password.value },
      loginDestination.value,
    )
    // The page is leaving for the destination: the button holds until then.
  } catch (error) {
    notice.value = emailLoginNoticeFor(error)
    refusal.value = error
    pending.value = false
  }
}
</script>

<style scoped>
.email-login {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  width: 100%;
  max-width: var(--velo-content-width);
  text-align: left;
}

.email-login__notice {
  font-family: var(--font-body);
  font-size: var(--velo-fs-16);
  color: var(--velo-text-primary);
  margin: 0;
  line-height: 1.4;
  text-align: center;
}
</style>
