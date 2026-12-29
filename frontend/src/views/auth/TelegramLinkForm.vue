<!--
  VELO Frontend -- "I have an account by email": the address and the code
  (FE-283)

  The second way of the choice after an unknown Telegram
  (TelegramPendingView), while the instance option login_email is on:

    address -- the account's address -> POST /auth/telegram/pending/link/start
               (202, the same for any address);
    code    -- the code from the letter -> POST
               /auth/telegram/pending/link/complete: the held Telegram is
               written into the account of the address, and the sign-in ends
               on a fresh page load at loginDestination (stores/auth.ts,
               _finishOnFreshPage -- the way of the email sign-in).

  - The start answers the same for any address (only an active account's gets
    a letter), so the code step says "if there is an account at this address":
    the screen never tells whether there is one. The letter names the Telegram
    that would be linked.
  - Refusals worded here (telegramPending.ts): the address and the code under
    their fields, the rest in the form's alert line. What changes the screen
    goes up as an event: the held Telegram is gone (`expired`: 410 on the
    start), or the link cannot be made but the person may still be new
    (`refused`: telegram_set, telegram_taken, deactivated, and the code's flow
    over -- 410 login_expired on the code, which does not say the held
    Telegram is gone). A code with no tries left keeps the person here --
    "send the code again" is one tap.
  - The code field is the sign-up's and the reset's (EmailCodeField).

  No mockup (DSGN has none): the kit fields and the look of the email reset.
-->

<template>
  <form
    v-if="step === 'address'"
    class="telegram-link"
    method="post"
    novalidate
    data-testid="telegram-link"
    @submit.prevent="onStart"
  >
    <p class="telegram-link__text">{{ t('auth.pending.linkIntro') }}</p>
    <VInput
      ref="addressField"
      v-model="address"
      name="email"
      type="email"
      kind="email"
      autocomplete="username"
      :maxlength="ADDRESS_MAX_CHARS"
      :label="t('auth.email.address')"
      :error="formatError || (notice === 'address_invalid' ? pendingNoticePhrase(notice) : '')"
      :disabled="working"
      @blur="onAddressBlur"
    />
    <VButton type="submit" block :loading="working" :disabled="address.trim() === ''">
      {{ t('auth.email.getCode') }}
    </VButton>
    <p v-if="formNotice" class="telegram-link__text" role="alert">{{ formNotice }}</p>
    <div class="telegram-link__actions">
      <button type="button" class="telegram-link__action" :disabled="working" @click="emit('back')">
        {{ t('auth.pending.back') }}
      </button>
    </div>
  </form>

  <form
    v-else
    class="telegram-link"
    method="post"
    novalidate
    data-testid="telegram-link-code"
    @submit.prevent="onComplete"
  >
    <p class="telegram-link__text" role="status">
      {{ t('auth.pending.linkSent', { address: sentTo }) }}
    </p>
    <EmailCodeField
      ref="codeField"
      v-model="code"
      enterkeyhint="go"
      :error="notice === 'code_wrong' ? pendingNoticePhrase(notice, refusal) : ''"
      :disabled="working"
    />
    <VButton type="submit" block :loading="working" :disabled="code.length !== CODE_DIGITS">
      {{ t('auth.email.confirm') }}
    </VButton>
    <p v-if="formNotice" class="telegram-link__text" role="alert">{{ formNotice }}</p>
    <p v-else-if="resent" class="telegram-link__text" role="status">
      {{ t('auth.email.codeResent') }}
    </p>
    <div class="telegram-link__actions">
      <button type="button" class="telegram-link__action" :disabled="working" @click="onResend">
        {{ t('auth.email.resend') }}
      </button>
      <button type="button" class="telegram-link__action" :disabled="working" @click="onEdit">
        {{ t('auth.email.editAddress') }}
      </button>
    </div>
  </form>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue'
import { t } from '@/locales'
import { VButton, VInput } from '@/components/ui'
import { useAuthStore } from '@/stores/auth'
import { loginDestination } from '@/composables/useAuth'
import { useEmailCheck } from '@/composables/useEmailCheck'
import EmailCodeField from './EmailCodeField.vue'
import { ADDRESS_MAX_CHARS, CODE_DIGITS } from './emailAuth'
import { pendingNoticeFor, pendingNoticePhrase, type PendingNotice } from './telegramPending'

const props = defineProps<{
  /** The held Telegram's token (HeldTelegram.token). */
  pending: string
}>()

const emit = defineEmits<{
  /** The person changed their mind: back to the choice. */
  back: []
  /** The held Telegram is gone (410 login_expired on the start): only a new sign-in helps. */
  expired: []
  /** The link cannot be made; the held Telegram may still be "I am new". */
  refused: [notice: PendingNotice]
}>()

/** Notices worded under a field, not in the form's alert line. */
const FIELD_NOTICES: ReadonlySet<PendingNotice> = new Set(['address_invalid', 'code_wrong'])

/** Refusals that end the link and hand the person back to the choice. */
const LINK_REFUSALS: ReadonlySet<PendingNotice> = new Set([
  'telegram_set',
  'telegram_taken',
  'deactivated',
])

const authStore = useAuthStore()

const step = ref<'address' | 'code'>('address')
const address = ref('')
const code = ref('')
const working = ref(false)
const notice = ref<PendingNotice | null>(null)
// The refusal behind the notice: the wait of a 429 and the tries left after
// a wrong code are worded from it.
const refusal = ref<unknown>(null)
const resent = ref(false)
// The flow's handle from the start, and the address it went to (as sent).
const attempt = ref('')
const sentTo = ref('')
const addressField = ref<{ focus: () => void } | null>(null)
const codeField = ref<{ focus: () => void } | null>(null)
const { formatError, checkFormat, onAddressBlur } = useEmailCheck(address)

/** The form-level line: every notice not worded under a field. */
const formNotice = computed((): string | null =>
  notice.value && !FIELD_NOTICES.has(notice.value)
    ? pendingNoticePhrase(notice.value, refusal.value)
    : null,
)

onMounted(() => addressField.value?.focus())

/**
 * Word a refusal here, or pass it up when it changes the screen.
 *
 * @param onCode - The refusal is of the code's step: a 410 login_expired there
 *   is the code's flow being over, not proof that the held Telegram is gone.
 */
function refuse(error: unknown, onCode: boolean = false): void {
  const refused = pendingNoticeFor(error, onCode ? 'complete' : 'start')
  if (refused === 'expired') {
    if (onCode) emit('refused', 'link_expired')
    else emit('expired')
  } else if (LINK_REFUSALS.has(refused)) {
    emit('refused', refused)
  } else {
    notice.value = refused
    refusal.value = error
  }
}

/** Ask for a code; a new one starts a new flow (the old one is over). */
async function sendCode(): Promise<void> {
  const to = address.value.trim()
  const started = await authStore.startTelegramLink({ pending: props.pending, address: to })
  attempt.value = started.attempt
  sentTo.value = to
  code.value = ''
}

async function onStart(): Promise<void> {
  if (working.value || address.value.trim() === '') return
  notice.value = null
  if (!checkFormat()) {
    addressField.value?.focus()
    return
  }
  working.value = true
  try {
    await sendCode()
  } catch (error) {
    refuse(error)
    return
  } finally {
    working.value = false
  }
  resent.value = false
  step.value = 'code'
  await nextTick()
  codeField.value?.focus()
}

async function onComplete(): Promise<void> {
  if (working.value || code.value.length !== CODE_DIGITS) return
  notice.value = null
  resent.value = false
  working.value = true
  try {
    await authStore.completeTelegramLink(
      { attempt: attempt.value, code: code.value },
      loginDestination.value,
    )
    // The page is leaving for the destination: the button holds until then.
  } catch (error) {
    working.value = false
    refuse(error, true)
  }
}

async function onResend(): Promise<void> {
  if (working.value) return
  notice.value = null
  resent.value = false
  working.value = true
  try {
    await sendCode()
  } catch (error) {
    refuse(error)
    return
  } finally {
    working.value = false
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
.telegram-link {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  width: 100%;
  max-width: var(--velo-content-width);
  text-align: left;
}

.telegram-link__text {
  font-family: var(--font-body);
  font-size: var(--velo-fs-16);
  color: var(--velo-text-primary);
  margin: 0;
  line-height: 1.4;
  text-align: center;
  overflow-wrap: anywhere;
}

.telegram-link__actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: var(--space-2) var(--space-4);
}

.telegram-link__action {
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

.telegram-link__action:disabled {
  opacity: 0.6;
  cursor: default;
}
</style>
