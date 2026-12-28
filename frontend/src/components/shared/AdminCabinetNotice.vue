<!--
  VELO -- AdminCabinetNotice (FE-549)

  What an account in the admin role gets in place of the master cabinet: the
  server answers every master request to role=master only, so the cabinet's
  screens could show nothing but refusals. Two ways on, each a press, never by
  itself (the role is the account's, Telegram included): the master role, for an
  account with a verified master profile of its own, and the console.
-->

<template>
  <div class="admin-cabinet velo-kbd-scroll" data-testid="admin-cabinet">
    <VEmptyState :title="t('roleSwitch.admin')">
      <template #icon><IconUserMode :size="48" /></template>
      <template #action>
        <div class="admin-cabinet__actions">
          <VButton
            v-if="hasMasterProfile"
            variant="primary"
            :loading="switching"
            data-testid="admin-cabinet-master"
            @click="switchTo('master')"
          >
            {{ t('roleSwitch.master') }}
          </VButton>
          <VButton
            variant="outline"
            :disabled="switching"
            data-testid="admin-cabinet-console"
            @click="switchTo('admin')"
          >
            {{ t('auth.web.console') }}
          </VButton>
        </div>
      </template>
    </VEmptyState>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { IconUserMode } from '@/components/icons'
import { VButton, VEmptyState } from '@/components/ui'
import { useRoleSwitch } from '@/composables/useRoleSwitch'
import { t } from '@/locales'
import { useAuthStore } from '@/stores/auth'

const authStore = useAuthStore()
// The same test as the admin on a phone (PhoneActions.vue), not `allowedRoles`:
// for an admin that lists «master» with or without a profile. A sign-in answers
// without master_application; the button shows once GET /users/me lands.
const hasMasterProfile = computed(() => authStore.masterApplication?.status === 'verified')
const { switching, switchTo } = useRoleSwitch()
</script>

<style scoped>
.admin-cabinet {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  min-height: 100%;
  /* Its own scroll: html/body/#app do not absorb overflow. */
  overflow-y: auto;
  padding: var(--space-5);
}

.admin-cabinet__actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: var(--space-3);
}
</style>
