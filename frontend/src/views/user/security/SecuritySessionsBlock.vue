<!--
  VELO Frontend -- The sessions block of the sign-in and security screen (FE-286)

  "Where you are logged in" (backend BE-275): the person's live sessions, one
  row each -- the device (read from the User-Agent the server kept), how it
  was opened (Telegram in the app or a browser, email and password), when it
  was last active and when it logged in. The session this screen is open in is
  marked, and has no "Log out" of its own: leaving this device is the profile
  menu's logout, and one stray tap here would end the screen the person is
  reading. Every other row logs out on its own; one button logs out on all of
  them at once, after a confirmation (it cannot be taken back, and the person
  may be about to cut off the device they came to check).

    loading   -- no list yet and a request running: the loader;
    failed    -- no list and the request failed: the phrase and a retry;
    empty     -- an answered, empty list (the current session is always
                 there, so this is a state the server should not produce);
    list      -- rows, and the "everywhere else" button while there are other
                 rows. A refresh that failed over a held list keeps the rows
                 and says they may be out of date (useSessions).

  - ONE MUTATION AT A TIME. While a close runs every close button is disabled
    and the one pressed shows its spinner; the flag drops in `finally`, after
    the list is refetched, so the next press sees the list as it is.
  - REFUSALS are worded by securityNotice (a 404 session_not_found is "that
    login is already gone": the query layer has already reloaded the list).
  - The list is Colada's (queries/sessions.ts): nothing is fetched by the
    screen, and the block reads the account's time zone from the auth store.
-->

<template>
  <SecurityBlock :title="t('user.screens.security.sessions.title')" data-testid="security-sessions">
    <p class="security-sessions__text">{{ t('user.screens.security.sessions.hint') }}</p>

    <VLoader v-if="loading" />
    <template v-else-if="failed">
      <p class="security-sessions__text" role="alert">
        {{ t('user.screens.security.sessions.loadFailed') }}
      </p>
      <div class="security-sessions__actions">
        <VButton size="sm" data-testid="sessions-retry" @click="retry">
          {{ t('common.retry') }}
        </VButton>
      </div>
    </template>
    <template v-else-if="loaded">
      <div v-if="refreshFailed" class="security-sessions__stale" data-testid="sessions-stale">
        <p class="security-sessions__text" role="status">
          {{ t('user.screens.security.sessions.refreshFailed') }}
        </p>
        <VButton size="sm" variant="ghost" @click="retry">{{ t('common.retry') }}</VButton>
      </div>
      <p v-if="sessions.length === 0" class="security-sessions__text" data-testid="sessions-empty">
        {{ t('user.screens.security.sessions.empty') }}
      </p>
      <ul v-else class="security-sessions__list">
        <li
          v-for="session in sessions"
          :key="session.id"
          class="security-sessions__item"
          data-testid="session-row"
        >
          <div class="security-sessions__main">
            <div class="security-sessions__name">
              <span>{{ deviceLabel(session.client) }}</span>
              <span
                v-if="session.current"
                class="security-sessions__current"
                data-testid="session-current"
              >
                {{ t('user.screens.security.sessions.current') }}
              </span>
            </div>
            <div v-if="methodLabel(session.method)" class="security-sessions__meta">
              {{ methodLabel(session.method) }}
            </div>
            <div class="security-sessions__meta">
              {{
                t('user.screens.security.sessions.lastSeen', {
                  at: formatDate(session.last_seen_at, timezone),
                })
              }}
            </div>
            <div class="security-sessions__meta">
              {{
                t('user.screens.security.sessions.signedIn', {
                  at: formatDate(session.created_at, timezone),
                })
              }}
            </div>
          </div>
          <VButton
            v-if="!session.current"
            size="sm"
            variant="outline"
            data-testid="session-close"
            :aria-label="
              t('user.screens.security.sessions.closeAria', {
                device: deviceLabel(session.client),
                at: formatDate(session.last_seen_at, timezone),
                since: formatDate(session.created_at, timezone),
              })
            "
            :loading="closing === session.id"
            :disabled="busy"
            @click="onClose(session.id)"
          >
            {{ t('user.screens.security.sessions.close') }}
          </VButton>
        </li>
      </ul>
      <div v-if="hasOthers" class="security-sessions__actions">
        <VButton
          class="security-sessions__wide"
          variant="outline"
          block
          data-testid="sessions-close-others"
          :disabled="busy"
          @click="confirmOpen = true"
        >
          {{ t('user.screens.security.sessions.closeOthers') }}
        </VButton>
      </div>
    </template>

    <p v-if="statusText" class="security-sessions__text" role="status">{{ statusText }}</p>
    <p v-if="notice" class="security-sessions__text" role="alert">{{ notice }}</p>

    <VConfirmDialog
      :open="confirmOpen"
      :title="t('user.screens.security.sessions.closeOthersTitle')"
      :message="t('user.screens.security.sessions.closeOthersMessage')"
      :confirm-label="t('user.screens.security.sessions.close')"
      danger
      :loading="closing === OTHERS"
      @confirm="onCloseOthers"
      @cancel="confirmOpen = false"
    />
  </SecurityBlock>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { t } from '@/locales'
import { VButton, VConfirmDialog, VLoader } from '@/components/ui'
import { useAuthStore } from '@/stores/auth'
import { useCloseOtherSessions, useCloseSession, useSessions } from '@/composables/queries/sessions'
import { formatDate } from '@/utils/format'
import SecurityBlock from './SecurityBlock.vue'
import { securityNoticeFor, securityNoticePhrase } from './securityNotice'
import { deviceLabel, methodLabel } from './sessionClient'

/** The `closing` value while "log out everywhere else" runs (no session id looks like this). */
const OTHERS = 'others'

const authStore = useAuthStore()
const { sessions, loaded, loading, failed, refreshFailed, retry } = useSessions()
const closeOne = useCloseSession()
const closeOthers = useCloseOtherSessions()

const timezone = computed(() => authStore.user?.timezone ?? 'UTC')
const hasOthers = computed(() => sessions.value.some((session) => !session.current))

// The close that is running: a session id, OTHERS, or nothing.
const closing = ref<string | null>(null)
const busy = computed(() => closing.value !== null)
const confirmOpen = ref(false)
const status = ref<'doneClosed' | 'doneOthers' | 'noOthers' | null>(null)
const notice = ref('')

const statusText = computed(() =>
  status.value === null ? '' : t(`user.screens.security.sessions.${status.value}`),
)

function reset(): void {
  status.value = null
  notice.value = ''
}

async function onClose(sessionId: string): Promise<void> {
  if (busy.value) return
  reset()
  closing.value = sessionId
  try {
    await closeOne.mutateAsync(sessionId)
    status.value = 'doneClosed'
  } catch (error) {
    notice.value = securityNoticePhrase(securityNoticeFor(error), error)
  } finally {
    closing.value = null
  }
}

async function onCloseOthers(): Promise<void> {
  if (busy.value) return
  reset()
  closing.value = OTHERS
  try {
    const closed = await closeOthers.mutateAsync()
    status.value = closed > 0 ? 'doneOthers' : 'noOthers'
  } catch (error) {
    notice.value = securityNoticePhrase(securityNoticeFor(error), error)
  } finally {
    closing.value = null
    confirmOpen.value = false
  }
}
</script>

<style scoped>
.security-sessions__text {
  font-family: var(--font-body);
  font-size: var(--velo-fs-16);
  color: var(--velo-text-secondary);
  margin: 0;
  line-height: 1.4;
  overflow-wrap: anywhere;
}

.security-sessions__list {
  display: flex;
  flex-direction: column;
  margin: 0;
  padding: 0;
  list-style: none;
}

/* Rows sit on the card itself, parted by a line: a tinted row would put the
   muted text on a surface the skins' declared contrast pair does not cover. */
.security-sessions__item {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-3);
  align-items: flex-start;
  justify-content: space-between;
  padding: var(--space-3) 0;
  border-top: 1px solid var(--velo-border-light);
}

.security-sessions__main {
  display: flex;
  /* Wide enough that the button of the row falls under the text on a phone
     instead of squeezing the lines to a few words each. */
  flex: 1 1 14rem;
  flex-direction: column;
  gap: var(--space-1);
  min-width: 0;
}

.security-sessions__name {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
  font-family: var(--font-body);
  font-size: var(--velo-fs-16);
  font-weight: var(--velo-fw-medium);
  color: var(--velo-text-primary);
  overflow-wrap: anywhere;
}

.security-sessions__current {
  padding: 0 var(--space-2);
  border: 1px solid var(--velo-border-light);
  border-radius: var(--radius-full);
  font-size: var(--velo-fs-12);
  font-weight: var(--velo-fw-medium);
  color: var(--velo-text-primary);
}

.security-sessions__meta {
  font-family: var(--font-body);
  font-size: var(--velo-fs-12);
  color: var(--velo-text-secondary);
  overflow-wrap: anywhere;
}

/* The label is a whole sentence: it wraps inside the pill, not out of the card. */
.security-sessions__wide {
  white-space: normal;
  text-align: center;
}

.security-sessions__actions,
.security-sessions__stale {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
}
</style>
