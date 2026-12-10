<!--
  VELO -- WebStubAccount (FE-411)

  What a signed-in visitor of the web stub can still do on a computer, where the
  app is for masters (composables/useMastersOnlyStub.ts): see which account it
  is, sign out, look at their master application, and -- an admin -- go back to
  the web console. Nothing for a guest. Only in a build with VITE_MASTER_WEB
  (views/auth/webStub.ts).
-->

<template>
  <div v-if="auth.isAuthenticated" class="web-stub-account" data-testid="web-stub-account">
    <p v-if="name" class="web-stub-account__line">{{ t('auth.web.signedInAs', { name }) }}</p>
    <p class="web-stub-account__line">{{ t('auth.web.mastersOnly') }}</p>
    <div class="web-stub-account__actions">
      <VButton
        v-if="hasApplication"
        variant="outline"
        data-testid="web-stub-application"
        @click="openApplication"
      >
        {{ t('auth.web.application') }}
      </VButton>
      <VButton
        v-if="auth.role === 'admin'"
        variant="outline"
        data-testid="web-stub-console"
        @click="openConsole"
      >
        {{ t('auth.web.console') }}
      </VButton>
      <VButton variant="ghost" :loading="leaving" data-testid="web-stub-sign-out" @click="signOut">
        {{ t('auth.web.signOut') }}
      </VButton>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import { VButton } from '@/components/ui'
import { t } from '@/locales'
import { useAuthStore } from '@/stores/auth'
import { useUiStore } from '@/stores/ui'

const auth = useAuthStore()
const uiStore = useUiStore()
const router = useRouter()

const name = computed(() => [auth.user?.first_name, auth.user?.last_name].filter(Boolean).join(' '))
/** An application that still has something to say: under review or refused. */
const hasApplication = computed(() => {
  const status = auth.masterApplication?.status
  return status === 'pending' || status === 'rejected'
})

function openApplication(): void {
  void router.push({ name: 'master-pending' })
}

function openConsole(): void {
  uiStore.setUiMode('default')
  void router.push({ name: 'console-dashboard' })
}

const leaving = ref(false)

/** The same two steps as the profile screens' sign-out. */
async function signOut(): Promise<void> {
  if (leaving.value) return
  leaving.value = true
  try {
    await auth.logout()
    await router.replace({ path: '/' })
  } finally {
    leaving.value = false
  }
}
</script>

<style scoped>
.web-stub-account {
  /* Under both columns of the stub's grid. */
  grid-column: 1 / -1;
  justify-self: center;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-2);
  margin-top: var(--space-8);
  text-align: center;
}

.web-stub-account__line {
  margin: 0;
  color: var(--velo-text-secondary);
}

.web-stub-account__actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: var(--space-3);
}
</style>
