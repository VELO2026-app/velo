<!--
  VELO Frontend -- PhoneActions (FE-415, FE-450)

  The ways on from the admin on a phone, under its console link: the master
  mode (an account with a master profile of its own), the user mode, a button
  to copy the link. A computer of a build with the master workplace (FE-411)
  has no user mode: there the order is the master mode, copy, sign-out. None
  is primary: the screen's own operations are.
-->

<template>
  <div class="phone-actions">
    <p class="phone-actions__link" data-testid="phone-console-link">{{ consoleUrl }}</p>
    <VButton
      v-if="hasMasterRole"
      variant="secondary"
      block
      data-testid="phone-master-mode"
      :loading="switching"
      @click="switchTo('master')"
    >
      {{ t('console.phone.masterMode') }}
    </VButton>
    <VButton
      v-if="!noUserZone"
      variant="secondary"
      block
      data-testid="phone-user-mode"
      :disabled="switching"
      @click="toUserMode"
    >
      {{ t('console.phone.userMode') }}
    </VButton>
    <VButton variant="secondary" block data-testid="phone-copy-link" @click="copy">
      {{ copyLabel }}
    </VButton>
    <VButton
      v-if="noUserZone"
      variant="ghost"
      block
      data-testid="phone-sign-out"
      :disabled="switching"
      @click="signOutAsked = true"
    >
      {{ t('auth.web.signOut') }}
    </VButton>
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
import { VButton, VConfirmDialog } from '@/components/ui'
import { useRoleSwitch } from '@/composables/useRoleSwitch'
import { useSignOut } from '@/composables/useStaffMenu'
import { host } from '@/platform/host'
import { useAuthStore } from '@/stores/auth'
import { useUiStore } from '@/stores/ui'
import { CONSOLE_BASE } from '@/utils/console/modules'
import { userZoneClosed } from '@/utils/masterWeb'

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
  if (copyState.value === 'copied') return t('console.phone.copied')
  if (copyState.value === 'failed') return t('console.phone.copyFailed')
  return t('console.phone.copy')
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

// A master role of its own is a verified master profile, the backend's own
// test of the capability. Not `allowedRoles`: for an admin it lists «master»
// with or without a profile (derive_allowed_roles, backend users/schemas.py).
// The user a Telegram sign-in returns carries no master_application yet: the
// button shows once GET /users/me lands (useRoleFreshness).
const authStore = useAuthStore()
const hasMasterRole = computed(() => authStore.masterApplication?.status === 'verified')
const { switching, switchTo } = useRoleSwitch()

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
.phone-actions {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.phone-actions__link {
  box-sizing: border-box;
  margin: 0;
  padding: var(--space-2) var(--space-3);
  overflow-wrap: anywhere;
  border-radius: var(--velo-radius-12);
  background: var(--velo-bg-subtle);
  font-size: var(--velo-fs-14);
  color: var(--velo-text-primary);
}

/* The mode labels are long on a narrow phone: a block button needs little
   side padding, and what still does not fit wraps. */
.phone-actions button {
  padding-inline: var(--space-1);
  white-space: normal;
}
</style>
