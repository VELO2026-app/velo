<!--
  VELO Frontend -- The email block of the sign-in and security screen (FE-281)

  The account's address: add, change and remove it (backend BE-270, open while
  the instance option login_email is on). Three steps in one place:

    idle    -- the address (or "no email yet") and its buttons;
    address -- the address to confirm -> POST /users/me/email/start;
    code    -- the code from the letter -> POST /users/me/email/complete.

  - Adding and changing are ONE path: the same two steps, the same doors. Only
    the words differ (i18n:user.screens.security.email.add / .change) and the
    status after it. The old address stays the account's until the code of the
    new one is right.
  - The code step is the sign-up's (views/auth/EmailCodeField.vue, the same
    refusals worded in views/auth/emailAuth.ts): wrong code with the tries
    left, expired, tries used up, too many attempts. A refusal that ends the
    flow (expired, used up) leaves the step on screen: "send the code again"
    starts a new flow for the same address.
  - Remove: only while Telegram stays (the backend refuses the last way in,
    409 last_sign_in_method, so the button is not offered without Telegram;
    i18n:user.screens.security.email.lastWay says why). The password goes with
    the address; the dialog says so. A company's student keeps the address too
    (409 company_requires_email, BE-316): the account does not say beforehand,
    so the button stays and the refusal explains the way out.
  - The block reads the address from the auth store, never from its own copy.
    A change takes the account the server answers with into the store (the
    store's confirmEmail and removeEmail), no second read; only a refusal that
    says the screen was out of date reloads the account (useAccountRefresh).
-->

<template>
  <SecurityBlock :title="t('user.screens.security.email.title')" data-testid="security-email">
    <template v-if="step === 'idle'">
      <p v-if="email" class="security-email__value" data-testid="security-email-value">
        {{ email }}
      </p>
      <p v-else class="security-email__text">{{ t('user.screens.security.email.none') }}</p>
      <p v-if="status" class="security-email__text" role="status">{{ status }}</p>
      <p v-if="formNotice" class="security-email__text" role="alert">{{ formNotice }}</p>
      <div class="security-email__actions">
        <VButton :disabled="pending" @click="onOpen">
          {{
            email ? t('user.screens.security.email.change') : t('user.screens.security.email.add')
          }}
        </VButton>
        <VButton v-if="canRemove" variant="ghost" :disabled="pending" @click="removeOpen = true">
          {{ t('user.screens.security.email.remove') }}
        </VButton>
      </div>
      <p v-if="email && !hasTelegram" class="security-email__text">
        {{ t('user.screens.security.email.lastWay') }}
      </p>
    </template>

    <form
      v-else-if="step === 'address'"
      class="security-email__form"
      method="post"
      novalidate
      data-testid="security-email-address"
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
        :label="email ? t('user.screens.security.email.newAddress') : t('auth.email.address')"
        :error="formatError || addressError"
        :disabled="pending"
        @blur="onAddressBlur"
      />
      <VButton type="submit" block :loading="pending" :disabled="address.trim() === ''">
        {{ t('auth.email.getCode') }}
      </VButton>
      <p v-if="formNotice" class="security-email__text" role="alert">{{ formNotice }}</p>
      <div class="security-email__links">
        <button type="button" class="security-email__link" :disabled="pending" @click="onCancel">
          {{ t('ui.cancel') }}
        </button>
      </div>
    </form>

    <form
      v-else
      class="security-email__form"
      method="post"
      novalidate
      data-testid="security-email-code"
      @submit.prevent="onComplete"
    >
      <p class="security-email__text" role="status">
        {{ t('auth.email.codeSent', { address: sentTo }) }}
      </p>
      <EmailCodeField
        ref="codeField"
        v-model="code"
        enterkeyhint="go"
        :error="notice === 'code_wrong' ? securityNoticePhrase(notice, refusal) : ''"
        :disabled="pending"
      />
      <VButton type="submit" block :loading="pending" :disabled="!codeReady">
        {{ t('auth.email.confirm') }}
      </VButton>
      <p v-if="formNotice" class="security-email__text" role="alert">{{ formNotice }}</p>
      <p v-else-if="resent" class="security-email__text" role="status">
        {{ t('auth.email.codeResent') }}
      </p>
      <div class="security-email__links">
        <button type="button" class="security-email__link" :disabled="pending" @click="onResend">
          {{ t('auth.email.resend') }}
        </button>
        <button type="button" class="security-email__link" :disabled="pending" @click="onEdit">
          {{ t('auth.email.editAddress') }}
        </button>
        <button type="button" class="security-email__link" :disabled="pending" @click="onCancel">
          {{ t('ui.cancel') }}
        </button>
      </div>
    </form>

    <VConfirmDialog
      :open="removeOpen"
      :title="t('user.screens.security.email.removeTitle')"
      :message="removeMessage"
      :confirm-label="t('user.screens.security.email.remove')"
      danger
      :loading="pending"
      @confirm="onRemove"
      @cancel="removeOpen = false"
    />
  </SecurityBlock>
</template>

<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import { t } from '@/locales'
import { VButton, VConfirmDialog, VInput } from '@/components/ui'
import { useAuthStore } from '@/stores/auth'
import { startEmail } from '@/api/users'
import EmailCodeField from '@/views/auth/EmailCodeField.vue'
import { useEmailCheck } from '@/composables/useEmailCheck'
import { ADDRESS_MAX_CHARS, CODE_DIGITS } from '@/views/auth/emailAuth'
import SecurityBlock from './SecurityBlock.vue'
import { useAccountRefresh } from './useAccountRefresh'
import {
  isStaleState,
  securityNoticeFor,
  securityNoticePhrase,
  type SecurityNotice,
} from './securityNotice'

/** Notices worded under a field, not in the block's alert line. */
const FIELD_NOTICES: ReadonlySet<SecurityNotice> = new Set(['address_invalid', 'code_wrong'])

const authStore = useAuthStore()
const { refresh } = useAccountRefresh()

const step = ref<'idle' | 'address' | 'code'>('idle')
const address = ref('')
const code = ref('')
const pending = ref(false)
const notice = ref<SecurityNotice | null>(null)
// The refusal behind the notice: the wait of a 429 and the tries left after
// a wrong code are worded from it.
const refusal = ref<unknown>(null)
const resent = ref(false)
// The flow's handle from the start, and the address it went to (as sent).
const attempt = ref('')
const sentTo = ref('')
// What the last finished change says on the idle step.
const done = ref<'added' | 'changed' | 'removed' | null>(null)
// Whether the flow in progress replaces an address (else it adds the first).
const changing = ref(false)
const removeOpen = ref(false)
const addressField = ref<{ focus: () => void } | null>(null)
const codeField = ref<{ focus: () => void } | null>(null)
const { formatError, checkFormat, onAddressBlur } = useEmailCheck(address)

const email = computed(() => authStore.user?.email ?? null)
const hasTelegram = computed(() => authStore.user?.telegram_id != null)
const hasPassword = computed(() => authStore.user?.has_password === true)
// The last way in stays: the address goes only while Telegram stays.
const canRemove = computed(() => email.value !== null && hasTelegram.value)

const status = computed((): string =>
  done.value === null ? '' : t(`user.screens.security.email.${done.value}`),
)

// A code that ran out of time or tries is over with its flow: sending it again
// only earns the same refusal, so confirm waits for "send the code again".
const flowOver = computed(() => notice.value === 'expired' || notice.value === 'code_exhausted')
const codeReady = computed(() => code.value.length === CODE_DIGITS && !flowOver.value)

const addressError = computed((): string =>
  notice.value === 'address_invalid' ? securityNoticePhrase(notice.value) : '',
)

/** The block's alert line: every notice not worded under a field. */
const formNotice = computed((): string | null =>
  notice.value && !FIELD_NOTICES.has(notice.value)
    ? securityNoticePhrase(notice.value, refusal.value)
    : null,
)

const removeMessage = computed((): string =>
  t(
    hasPassword.value
      ? 'user.screens.security.email.removeMessageWithPassword'
      : 'user.screens.security.email.removeMessage',
    { email: email.value ?? '' },
  ),
)

function refuse(error: unknown): void {
  notice.value = securityNoticeFor(error)
  refusal.value = error
}

/** Focus a field once its step is on screen and enabled (read after the render). */
async function focusLater(field: () => { focus: () => void } | null): Promise<void> {
  await nextTick()
  field()?.focus()
}

function onOpen(): void {
  notice.value = null
  done.value = null
  changing.value = email.value !== null
  address.value = ''
  step.value = 'address'
  void nextTick(() => addressField.value?.focus())
}

function onCancel(): void {
  notice.value = null
  resent.value = false
  address.value = ''
  code.value = ''
  attempt.value = ''
  step.value = 'idle'
}

/** Send a code to the typed address; a new one starts a new flow (the old one is over). */
async function sendCode(): Promise<void> {
  const to = address.value.trim()
  const started = await startEmail({ address: to })
  attempt.value = started.attempt
  sentTo.value = to
  code.value = ''
}

async function onStart(): Promise<void> {
  if (pending.value || address.value.trim() === '') return
  notice.value = null
  if (!checkFormat()) {
    addressField.value?.focus()
    return
  }
  pending.value = true
  try {
    await sendCode()
  } catch (error) {
    refuse(error)
    return
  } finally {
    pending.value = false
  }
  resent.value = false
  step.value = 'code'
  await focusLater(() => codeField.value)
}

async function onComplete(): Promise<void> {
  if (pending.value || !codeReady.value) return
  notice.value = null
  resent.value = false
  pending.value = true
  try {
    let completed = false
    try {
      await authStore.confirmEmail({ attempt: attempt.value, code: code.value })
      completed = true
    } catch (error) {
      refuse(error)
      // The address got another account meanwhile: the flow is over, and the
      // address is what to change. Not awaited: the finally below lifts
      // `pending` first, so the address field is enabled when it takes focus.
      if (notice.value === 'email_taken') void backToAddress(notice.value)
    }
    if (!completed) return
    done.value = changing.value ? 'changed' : 'added'
    onCancel()
  } finally {
    pending.value = false
  }
}

/** A new code for the same address: a new flow (the old one is over). */
async function onResend(): Promise<void> {
  if (pending.value) return
  notice.value = null
  resent.value = false
  pending.value = true
  try {
    await sendCode()
  } catch (error) {
    refuse(error)
    return
  } finally {
    pending.value = false
  }
  resent.value = true
  await focusLater(() => codeField.value)
}

/**
 * Back to the address, as typed: a typo is fixed there. `keep` is the notice
 * the address step shows, when something sent the person back.
 */
async function backToAddress(keep: SecurityNotice | null): Promise<void> {
  notice.value = keep
  resent.value = false
  code.value = ''
  step.value = 'address'
  await focusLater(() => addressField.value)
}

/** The "change the address" link of the code step. */
function onEdit(): Promise<void> {
  return backToAddress(null)
}

async function onRemove(): Promise<void> {
  if (pending.value) return
  notice.value = null
  done.value = null
  pending.value = true
  try {
    try {
      await authStore.removeEmail()
    } catch (error) {
      refuse(error)
      // The account is not what the screen showed (another tab removed it, or
      // Telegram went): reload it and let the screen follow.
      if (notice.value !== null && isStaleState(notice.value)) await refresh()
      return
    }
    done.value = 'removed'
  } finally {
    pending.value = false
    removeOpen.value = false
  }
}
</script>

<style scoped>
.security-email__value,
.security-email__text {
  font-family: var(--font-body);
  font-size: var(--velo-fs-16);
  color: var(--velo-text-primary);
  margin: 0;
  line-height: 1.4;
  overflow-wrap: anywhere;
}

.security-email__text {
  color: var(--velo-text-secondary);
}

.security-email__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}

.security-email__form {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.security-email__links {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: var(--space-2) var(--space-4);
}

.security-email__link {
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

.security-email__link:disabled {
  opacity: 0.6;
  cursor: default;
}
</style>
