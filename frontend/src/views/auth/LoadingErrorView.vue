<!--
  VELO Frontend -- LoadingErrorView (WARNING-3)

  Shown when waitUntilReady() times out before auth.role is set.
  This happens when the network stalls or the Telegram SDK freezes
  during initAuth() -- typically on a bad mobile connection.

  The user sees a recoverable error with a retry button (full reload)
  instead of landing on /user/dashboard with null role and broken state.

  App.vue shows it too when the start got no answer (saved session, Mini App
  sign-in, FE-474) and when the first screen's code did not load (FE-362) or
  does not come (FE-474).

  Route: /auth-error (name: 'auth-error')
  No auth guard -- must be reachable before auth completes.
-->

<template>
  <div class="auth-error velo-kbd-scroll" data-testid="screen-error">
    <div class="auth-error__card">
      <div class="auth-error__icon">⏱️</div>

      <h1 class="auth-error__title">{{ t('common.loadFailed') }}</h1>

      <p class="auth-error__body">
        {{ t('auth.loadFailedText') }}
      </p>

      <VButton variant="primary" size="lg" block :loading="retrying" @click="onRetry">
        {{ t('common.retry') }}
      </VButton>
    </div>
  </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, ref } from 'vue'
import { t } from '@/locales'
import { reloadFresh, serverAnswersWithin } from '@/platform/chunk-reload'
import { host } from '@/platform/host'
import { useToast } from '@/composables/useToast'
import { VButton } from '@/components/ui'

/** The address of this screen as a route: where a start that took too long was sent. */
const AUTH_ERROR_PATH = '/auth-error'

const retrying = ref(false)
const toast = useToast()

// The screen can go by itself (a first route that hung arrives, FE-474). A
// retry still on its way must not reload the app the screen gave way to.
let shown = true
onBeforeUnmount(() => {
  shown = false
})

/**
 * Full page reload re-runs initAuth() from scratch.
 * This is intentional -- we don't call initAuth() directly here
 * because the platform SDK state may be partially initialized.
 * The build's files are asked for again first (FE-362): WebKit would
 * otherwise answer the new page with the failure it remembers.
 *
 * FE-474: only towards a server that answers -- a reload without network
 * trades this button for the engine's error page. And never of this screen's
 * own address: the new page would open it again, signed in or not.
 */
async function onRetry(): Promise<void> {
  retrying.value = true
  const answers = await serverAnswersWithin(host.location.href)
  if (!shown) return
  if (!answers) {
    retrying.value = false
    toast.error(t('common.connProblem'))
    return
  }
  if (host.location.pathname === AUTH_ERROR_PATH) host.history.replaceState(null, '', '/')
  void reloadFresh(() => shown)
}
</script>

<style scoped>
.auth-error {
  /* Fill AppFrame's content area (it owns viewport height + safe-area once,
     app-wide). A fresh 100dvh here double-applies and makes content jump. */
  min-height: 100%;
  /* ROOT-LOCK: own the scroll (html/body/#app no longer absorb overflow). */
  overflow-y: auto;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: var(--space-5);
  background: transparent;
}

.auth-error__card {
  width: 100%;
  max-width: 320px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-5);
  padding: var(--space-8);
  background: var(--velo-glass-blue-15);
  border: 1px solid var(--velo-glass-border);
  border-radius: var(--radius-md);
  backdrop-filter: blur(2px);
  -webkit-backdrop-filter: blur(2px);
  text-align: center;
}

.auth-error__icon {
  font-size: var(--velo-fs-48);
}

.auth-error__title {
  font-family: var(--font-body);
  font-size: var(--velo-fs-32);
  font-weight: 400;
  color: var(--velo-text-primary);
  margin: 0;
}

.auth-error__body {
  font-family: var(--font-body);
  font-size: var(--velo-fs-16);
  color: var(--velo-text-secondary);
  line-height: 1.5;
  margin: 0;
}
</style>
