<!--
  VELO Frontend -- The Telegram block of the sign-in and security screen (FE-281)

  Link Telegram to the account and unlink it (backend BE-270, open while the
  instance option login_email is on).

    linked     -- "Telegram is linked"; "Unlink Telegram" while the account
                  has a confirmed address AND a password (the backend refuses
                  the last way in, 409 last_sign_in_method; without them the
                  button is not offered and the line says why).
    not linked -- "Link Telegram", outside Telegram only: a Mini App account
                  always has its Telegram. The button starts Telegram's sign-in
                  for THIS account (authStore.startAccountTelegramLink) and leaves for
                  Telegram's page.

  - THE RETURN. Telegram sends the browser back to the sign-in's return
    address; the page that loads finishes the link before the app starts
    (composables/useAuth.ts, finishLink) and leaves the outcome in
    telegramLinkResult. This block reads it once on open: "linked" is a
    status line, every other outcome a phrase (linkResultPhrase) -- among them
    the refusal "this Telegram is another account's" (telegram_taken), which
    says nothing about whose account it is.
  - UNLINK warns that signing in with this Telegram -- the Mini App included --
    no longer opens this account (the dialog; BE-272 / FE-283 own what the
    Mini App then shows).
  - Every change ends with a reload of the account (useAccountRefresh) or
    takes the account the server answered with (the store), so the block
    reads Telegram from the auth store, never from its own copy.
-->

<template>
  <SecurityBlock :title="t('user.screens.security.telegram.title')" data-testid="security-telegram">
    <p class="security-telegram__text">
      {{
        linked
          ? t('user.screens.security.telegram.linked')
          : t('user.screens.security.telegram.none')
      }}
    </p>
    <p v-if="status" class="security-telegram__text" role="status">{{ status }}</p>
    <p v-if="notice" class="security-telegram__text" role="alert">{{ notice }}</p>
    <div v-if="showLink || canUnlink" class="security-telegram__actions">
      <VButton v-if="showLink" :loading="pending" @click="onLink">
        {{
          pending
            ? t('user.screens.security.telegram.opening')
            : t('user.screens.security.telegram.link')
        }}
      </VButton>
      <VButton v-if="canUnlink" variant="ghost" :disabled="pending" @click="unlinkOpen = true">
        {{ t('user.screens.security.telegram.unlink') }}
      </VButton>
    </div>
    <p v-if="linked && !canUnlink" class="security-telegram__text">
      {{ t('user.screens.security.telegram.needEmailPassword') }}
    </p>
    <p v-if="inBrowserHint" class="security-telegram__text">
      {{ t('user.screens.security.telegram.inBrowser') }}
    </p>

    <VConfirmDialog
      :open="unlinkOpen"
      :title="t('user.screens.security.telegram.unlinkTitle')"
      :message="t('user.screens.security.telegram.unlinkMessage')"
      :confirm-label="t('user.screens.security.telegram.unlink')"
      danger
      :loading="pending"
      @confirm="onUnlink"
      @cancel="unlinkOpen = false"
    />
  </SecurityBlock>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRoute } from 'vue-router'
import { t } from '@/locales'
import { VButton, VConfirmDialog } from '@/components/ui'
import { platform } from '@/platform'
import { useAuthStore } from '@/stores/auth'
import { takeTelegramLinkResult } from '@/composables/useAuth'
import { usePageRestored } from '@/composables/usePageRestored'
import SecurityBlock from './SecurityBlock.vue'
import { useAccountRefresh } from './useAccountRefresh'
import {
  isStaleState,
  linkResultPhrase,
  securityNoticeFor,
  securityNoticePhrase,
  type SecurityNotice,
} from './securityNotice'

const authStore = useAuthStore()
const route = useRoute()
const { refresh } = useAccountRefresh()

// How a link this page finished ended (the return of Telegram's page): read
// once, here -- the screen the person lands on after the return.
const returned = takeTelegramLinkResult()

const pending = ref(false)
// The browser's Back from Telegram restores this page as it was left, the link
// button still waiting for a page that did not go: it is pressable again.
usePageRestored(() => {
  pending.value = false
})
const unlinkOpen = ref(false)
const done = ref<'doneLinked' | 'doneUnlinked' | null>(returned === 'linked' ? 'doneLinked' : null)
const notice = ref<string>(
  returned !== null && returned !== 'linked' ? linkResultPhrase(returned) : '',
)

const linked = computed(() => authStore.user?.telegram_id != null)
// Telegram can be linked from a browser: a Mini App account has its Telegram.
const showLink = computed(() => !linked.value && platform.name === 'standalone')
// Inside Telegram, after an unlink: nothing to press here, and the person is told where.
const inBrowserHint = computed(() => !linked.value && !showLink.value)
// The last way in stays: Telegram goes only beside an address AND a password.
const canUnlink = computed(
  () => linked.value && authStore.user?.email != null && authStore.user.has_password === true,
)

const status = computed((): string =>
  done.value === null ? '' : t(`user.screens.security.telegram.${done.value}`),
)

/** Word a refusal of the start or the unlink; reload the account when it was out of date. */
async function refuse(error: unknown): Promise<void> {
  const kind: SecurityNotice = securityNoticeFor(error)
  notice.value = securityNoticePhrase(kind, error)
  if (isStaleState(kind)) await refresh()
}

async function onLink(): Promise<void> {
  notice.value = ''
  done.value = null
  pending.value = true
  try {
    // Leaves the page for Telegram on success; the button (loading, so
    // disabled) holds until the browser navigates away, as the login screen's
    // does -- no second start can be pressed meanwhile.
    await authStore.startAccountTelegramLink(route.fullPath)
  } catch (error) {
    pending.value = false
    await refuse(error)
  }
}

async function onUnlink(): Promise<void> {
  notice.value = ''
  done.value = null
  pending.value = true
  try {
    await authStore.unlinkTelegram()
    done.value = 'doneUnlinked'
  } catch (error) {
    await refuse(error)
  } finally {
    pending.value = false
    unlinkOpen.value = false
  }
}
</script>

<style scoped>
.security-telegram__text {
  font-family: var(--font-body);
  font-size: var(--velo-fs-16);
  color: var(--velo-text-secondary);
  margin: 0;
  line-height: 1.4;
  overflow-wrap: anywhere;
}

.security-telegram__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}
</style>
