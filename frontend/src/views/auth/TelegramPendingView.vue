<!--
  VELO Frontend -- A Telegram the instance does not know yet (FE-283)

  Shown by App.vue, inside Telegram and outside it, while the store holds a
  Telegram its door refused with 409 telegram_unknown (stores/auth.ts,
  heldTelegram; backend BE-272) -- only while the instance option login_email
  is on. Before this screen such a Telegram got a second, empty account
  without a word, even for a person who had signed up by email.

    choose -- "I am new" -> POST /auth/telegram/pending/new: the account is
              made from the held Telegram, as the door would have made it.
              "I have an account by email" -> the address and the code from
              the letter (TelegramLinkForm): the Telegram is linked to that
              account and the person is in it.
    ended  -- the held Telegram is gone (410 login_expired, 10 minutes), or
              the account is deactivated: nothing here can go on. The button
              starts again -- outside Telegram the login screen, inside it
              closes the Mini App (initData is too old to sign in with once
              the held Telegram has expired; the next open brings fresh).

  Every sign-in ends on a fresh page load at loginDestination
  (_finishOnFreshPage), so the stage, the router guards and the language are
  decided for the account the person is in. The button holds until the page
  leaves.

  After telegram_set (the address's account has another Telegram) or
  telegram_taken (this Telegram got an account meanwhile) nothing was written
  and the held Telegram is still good: the choice comes back with the phrase,
  "I am new" one tap away.

  Same look as TelegramLoginView: logo, title, kit buttons in the column.
  No mockup (DSGN has none).
-->

<template>
  <div class="pending velo-kbd-scroll" data-testid="telegram-pending">
    <div class="pending__logo">
      <VeloLogo :size="72" />
    </div>
    <h1 class="pending__title">{{ ended ? t('common.brandName') : t('auth.pending.title') }}</h1>

    <template v-if="ended">
      <p class="pending__text" role="alert">{{ endedPhrase }}</p>
      <VButton ref="restartButton" block @click="onRestart">
        {{ t('auth.pending.restart') }}
      </VButton>
    </template>

    <template v-else-if="step === 'choose'">
      <p class="pending__text">{{ t('auth.pending.intro') }}</p>
      <p v-if="who" class="pending__who">{{ t('auth.pending.account', { who }) }}</p>
      <VButton ref="newButton" block :loading="working" @click="onNew">
        {{ t('auth.pending.iAmNew') }}
      </VButton>
      <VButton variant="secondary" block :disabled="working" @click="onHaveAccount">
        {{ t('auth.pending.haveAccount') }}
      </VButton>
      <p v-if="notice" class="pending__text" role="alert">
        {{ pendingNoticePhrase(notice, refusal) }}
      </p>
      <button
        v-if="outsideTelegram"
        type="button"
        class="pending__action"
        :disabled="working"
        @click="onCancel"
      >
        {{ t('auth.pending.cancel') }}
      </button>
    </template>

    <TelegramLinkForm
      v-else
      :pending="held.token"
      @back="onBack"
      @expired="endChoice('expired')"
      @refused="onLinkRefused"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, type Ref } from 'vue'
import { t } from '@/locales'
import { VButton, VeloLogo } from '@/components/ui'
import { platform } from '@/platform'
import type { HeldTelegram } from '@/api/telegramPending'
import { useAuthStore } from '@/stores/auth'
import { loginDestination } from '@/composables/useAuth'
import TelegramLinkForm from './TelegramLinkForm.vue'
import {
  pendingNoticeFor,
  pendingNoticePhrase,
  telegramLabel,
  type PendingNotice,
} from './telegramPending'

const props = defineProps<{
  /** The Telegram the door held (authStore.heldTelegram). */
  held: HeldTelegram
}>()

const authStore = useAuthStore()

const step = ref<'choose' | 'link'>('choose')
// Set when nothing here can go on: the held Telegram is gone, or the account
// is deactivated (the server spent the held Telegram before it refused).
const ended = ref<'expired' | 'deactivated' | null>(null)
const working = ref(false)
const notice = ref<PendingNotice | null>(null)
// The refusal behind the notice: the wait of a 429 is worded from it.
const refusal = ref<unknown>(null)
// The buttons focus goes to when the screen changes under it.
const newButton = ref<{ $el: HTMLElement } | null>(null)
const restartButton = ref<{ $el: HTMLElement } | null>(null)

const who = computed(() => telegramLabel(props.held))
const outsideTelegram = platform.name !== 'telegram'
const endedPhrase = computed(() =>
  ended.value === 'expired' ? pendingNoticePhrase('expired') : pendingNoticePhrase('deactivated'),
)

/** Put focus on a button of the screen that has just replaced the one the person was on. */
async function focusOn(button: Ref<{ $el: HTMLElement } | null>): Promise<void> {
  await nextTick()
  button.value?.$el.focus()
}

/** Nothing here can go on: only starting again is left. */
function endChoice(reason: 'expired' | 'deactivated'): void {
  ended.value = reason
  void focusOn(restartButton)
}

async function onNew(): Promise<void> {
  if (working.value) return
  notice.value = null
  working.value = true
  try {
    await authStore.signInAsNewTelegram({ pending: props.held.token }, loginDestination.value)
    // The page is leaving for the destination: the button holds until then.
  } catch (error) {
    working.value = false
    // The sign-in of the choice sends no letter: its 429 is the plain one.
    const refused = pendingNoticeFor(error, 'complete')
    if (refused === 'expired' || refused === 'deactivated') {
      endChoice(refused)
      return
    }
    notice.value = refused
    refusal.value = error
  }
}

function onHaveAccount(): void {
  notice.value = null
  step.value = 'link'
}

function onBack(): void {
  notice.value = null
  step.value = 'choose'
  void focusOn(newButton)
}

/** The link cannot be made; "I am new" is still on offer. */
function onLinkRefused(refused: PendingNotice): void {
  notice.value = refused
  refusal.value = null
  step.value = 'choose'
  void focusOn(newButton)
}

/** Outside Telegram: not this Telegram after all -- the login screen. */
function onCancel(): void {
  authStore.dropHeldTelegram()
}

/**
 * Start again from the end of the choice. Outside Telegram the login screen
 * comes up; inside it the Mini App closes, and the next open signs in with
 * fresh initData.
 */
function onRestart(): void {
  if (outsideTelegram) {
    authStore.dropHeldTelegram()
    return
  }
  platform.close()
}
</script>

<style scoped>
.pending {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--space-3);
  /* Fill AppFrame's content area (it owns viewport height + safe-area once,
     app-wide). A fresh 100dvh here double-applies and makes content jump. */
  min-height: 100%;
  /* ROOT-LOCK: own the scroll (html/body/#app no longer absorb overflow). */
  overflow-y: auto;
  padding: var(--space-5);
  background: transparent;
  text-align: center;
}

.pending > :deep(.v-btn) {
  width: 100%;
  max-width: var(--velo-content-width);
}

.pending__logo {
  margin-bottom: var(--space-2);
}

.pending__title {
  font-family: var(--font-body);
  font-size: var(--velo-fs-32);
  font-weight: 400;
  color: var(--velo-text-primary);
  letter-spacing: 0.02em;
  margin: 0;
}

.pending__text {
  font-family: var(--font-body);
  font-size: var(--velo-fs-16);
  color: var(--velo-text-primary);
  margin: 0;
  max-width: var(--velo-content-width);
  line-height: 1.4;
  overflow-wrap: anywhere;
}

.pending__who {
  font-family: var(--font-body);
  font-size: var(--velo-fs-16);
  /* Text straight on the page background: the on-bg token, which a skin with
     a gradient page sets to a contrast-safe grey. */
  color: var(--velo-text-on-bg-muted);
  margin: 0;
  max-width: var(--velo-content-width);
  line-height: 1.4;
  overflow-wrap: anywhere;
}

.pending__action {
  padding: var(--space-2) var(--space-3);
  border: none;
  background: none;
  font-family: var(--font-body);
  font-size: var(--velo-fs-16);
  color: var(--velo-text-secondary);
  text-decoration: underline;
  text-underline-offset: 3px;
  cursor: pointer;
}
</style>
