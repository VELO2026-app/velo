<!--
  VELO Frontend -- ConsoleDeviceStub (FE-262)

  What the web console shows where it does not open (views/console/
  utils/console/access.ts): inside Telegram, or in a browser window smaller
  than a tablet. It names the reason, gives the console link with a button
  to copy it, and the way back to the user mode. A computer of a build with
  the master workplace (FE-411) has no user mode, so there the second button
  is sign-out.
  Same look as the sign-in stubs: logo, title, pill buttons.
-->

<template>
  <div class="console-stub velo-kbd-scroll" data-testid="console-stub" :data-reason="reason">
    <div class="console-stub__card">
      <VeloLogo :size="64" />
      <h1 class="console-stub__title">{{ t('console.stub.title') }}</h1>
      <p class="console-stub__text">
        {{ reason === 'telegram' ? t('console.stub.telegram') : t('console.stub.narrow') }}
      </p>
      <p class="console-stub__link" data-testid="console-stub-link">{{ consoleUrl }}</p>
      <VButton block data-testid="console-stub-copy" @click="copy">
        {{ copyLabel }}
      </VButton>
      <VButton
        v-if="noUserZone"
        variant="secondary"
        block
        data-testid="console-stub-sign-out"
        @click="signOutAsked = true"
      >
        {{ t('auth.web.signOut') }}
      </VButton>
      <VButton
        v-else
        variant="secondary"
        block
        data-testid="console-stub-user-mode"
        @click="toUserMode"
      >
        {{ t('console.stub.userMode') }}
      </VButton>
    </div>
    <VConfirmDialog
      v-if="noUserZone"
      :open="signOutAsked"
      :message="t('auth.web.signOutConfirm')"
      :confirm-label="t('auth.web.signOut')"
      :loading="signingOut"
      @confirm="signOut"
      @cancel="signOutAsked = false"
    />
  </div>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed, onScopeDispose, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { VButton, VConfirmDialog, VeloLogo } from '@/components/ui'
import { useSignOut } from '@/composables/useStaffMenu'
import { userZoneClosed } from '@/utils/masterWeb'
import { host } from '@/platform/host'
import { useUiStore } from '@/stores/ui'
import type { ConsoleBlock } from '@/utils/console/access'
import { CONSOLE_BASE } from '@/utils/console/modules'

defineProps<{
  /** Why the console does not open here. */
  reason: ConsoleBlock
}>()

const router = useRouter()
const uiStore = useUiStore()
const route = useRoute()
// The address asked for (a bot's ticket link, say), so the browser opens
// the same screen; the console's home when it is not a console address.
// Path and query only: a hash may carry Telegram's signed launch data.
const consoleUrl = computed(() => {
  const asked = route.path.startsWith(`${CONSOLE_BASE}/`)
    ? router.resolve({ path: route.path, query: route.query }).fullPath
    : CONSOLE_BASE
  return new URL(asked, host.location.origin).toString()
})

/** How long the copy button says what happened before it reads «Copy» again. */
const COPY_FEEDBACK_MS = 2500
const copyState = ref<'idle' | 'copied' | 'failed'>('idle')
const copyLabel = computed(() => {
  if (copyState.value === 'copied') return t('console.stub.copied')
  if (copyState.value === 'failed') return t('console.stub.copyFailed')
  return t('console.stub.copy')
})
let resetTimer: ReturnType<typeof setTimeout> | undefined
onScopeDispose(() => clearTimeout(resetTimer))

async function copy(): Promise<void> {
  try {
    await host.navigator.clipboard.writeText(consoleUrl.value)
    copyState.value = 'copied'
  } catch {
    // No clipboard (an old WebView, a denied permission): say so; the link
    // stays on screen to copy by hand.
    copyState.value = 'failed'
  }
  clearTimeout(resetTimer)
  resetTimer = setTimeout(() => (copyState.value = 'idle'), COPY_FEEDBACK_MS)
}

// FE-411: a narrowed window of a computer has no user mode to offer, and
// no menu to sign out from.
const noUserZone = userZoneClosed()
const { asked: signOutAsked, leaving: signingOut, signOut } = useSignOut()

// The router sends an admin on a user screen back to the admin zone unless
// the UI mode is «user» (zoneHomeGuard).
function toUserMode(): void {
  uiStore.setUiMode('user')
  void router.push({ name: 'user-dashboard' })
}
</script>

<style scoped>
.console-stub {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 100%;
  box-sizing: border-box;
  padding: var(--space-5);
  overflow-y: auto;
}

.console-stub__card {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-3);
  width: 100%;
  max-width: 360px;
  box-sizing: border-box;
  padding: var(--space-6) var(--space-5);
  border-radius: var(--velo-radius-22);
  background: var(--velo-bg-card-solid);
  box-shadow: var(--velo-shadow-glass);
  text-align: center;
}

.console-stub__title {
  margin: 0;
  font-size: var(--velo-fs-22);
  font-weight: inherit;
  color: var(--velo-text-primary);
  -webkit-text-stroke: var(--velo-text-stroke-strong);
}

.console-stub__text {
  margin: 0;
  font-size: var(--velo-fs-14);
  color: var(--velo-text-secondary);
}

.console-stub__link {
  width: 100%;
  box-sizing: border-box;
  margin: 0;
  padding: var(--space-2) var(--space-3);
  overflow-wrap: anywhere;
  border-radius: var(--velo-radius-12);
  background: var(--velo-bg-subtle);
  font-size: var(--velo-fs-14);
  color: var(--velo-text-primary);
}
</style>
