<!--
  VELO -- WebStubAccount (FE-411)

  What a signed-in visitor of the web stub can still do on a computer, where the
  app is for the master and the admin roles (composables/useMastersOnlyStub.ts):
  see which account it is, switch to one of those roles if the account has it
  (a press, never by itself: the role is the account's, Telegram included), look
  at their master application, and sign out. Nothing for a guest. A build
  with VITE_MASTER_WEB=false has none of it (views/auth/webStubParts.ts).
-->

<template>
  <div v-if="auth.isAuthenticated" class="web-stub-account" data-testid="web-stub-account">
    <p v-if="name" class="web-stub-account__line">{{ t('auth.web.signedInAs', { name }) }}</p>
    <p class="web-stub-account__line">{{ t('auth.web.mastersOnly') }}</p>
    <div class="web-stub-account__actions">
      <VButton
        v-if="auth.allowedRoles.includes('master')"
        variant="outline"
        :loading="switching"
        data-testid="web-stub-cabinet"
        @click="switchTo('master')"
      >
        {{ t('auth.web.cabinet') }}
      </VButton>
      <VButton
        v-if="auth.allowedRoles.includes('admin')"
        variant="outline"
        :loading="switching"
        data-testid="web-stub-console"
        @click="switchTo('admin')"
      >
        {{ t('auth.web.console') }}
      </VButton>
      <VButton
        v-if="hasApplication"
        variant="outline"
        data-testid="web-stub-application"
        @click="openApplication"
      >
        {{ t('auth.web.application') }}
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
import { useRoleSwitch } from '@/composables/useRoleSwitch'
import { t } from '@/locales'
import { useAuthStore } from '@/stores/auth'

const auth = useAuthStore()
const router = useRouter()
const { switching, switchTo } = useRoleSwitch()

const name = computed(() => [auth.user?.first_name, auth.user?.last_name].filter(Boolean).join(' '))
/** An application that still has something to say: under review or refused. */
const hasApplication = computed(() => {
  const status = auth.masterApplication?.status
  return status === 'pending' || status === 'rejected'
})

function openApplication(): void {
  void router.push({ name: 'master-pending' })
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
