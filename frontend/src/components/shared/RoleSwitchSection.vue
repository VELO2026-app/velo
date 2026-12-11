<!--
  VELO Frontend -- RoleSwitchSection (production self role-switch)

  Settings section that lets an account switch its own role — a production
  feature since №256/№260 (operator ruling: theme A). The allowed set is
  CAPABILITY-DERIVED by the backend (verified master -> user/master; admin ->
  all three incl. the home_role round-trip; plain user -> empty, so no
  section renders). Renders one VMenuRow per allowed role EXCEPT the current
  one.

  Used in the user and master profile screens (an admin's switch to the
  user mode is in the console sidebar, FE-272). The switch
  rewrites the role server-side; we reset uiMode and navigate to the target
  role's dashboard so the whole shell (tabs, guards) re-resolves.
-->

<template>
  <div v-if="targets.length > 0" class="role-switch">
    <div class="role-switch__title">{{ t('roleSwitch.title') }}</div>
    <div class="role-switch__list">
      <VMenuRow
        v-for="target in targets"
        :key="target"
        variant="primary"
        :label="ROLE_LABEL[target]"
        @click="onSwitch(target)"
      />
    </div>
  </div>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed } from 'vue'
import { VMenuRow } from '@/components/ui'
import { useAuthStore } from '@/stores/auth'
import { useRoleSwitch } from '@/composables/useRoleSwitch'
import { userZoneClosed } from '@/utils/masterWeb'
import type { UserRole } from '@/api/types'

const authStore = useAuthStore()

const ROLE_LABEL: Record<UserRole, string> = {
  get user(): string {
    return t('roleSwitch.user')
  },
  get master(): string {
    return t('roleSwitch.master')
  },
  get admin(): string {
    return t('roleSwitch.admin')
  },
}

// Allowed roles minus the current one -- the set of switch targets. FE-411: at
// a computer there is no user mode to switch to.
const targets = computed<UserRole[]>(() =>
  authStore.allowedRoles.filter((r) => r !== authStore.role && !(r === 'user' && userZoneClosed())),
)

const { switchTo: onSwitch } = useRoleSwitch()
</script>

<style scoped>
.role-switch {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.role-switch__title {
  font-family: var(--font-body);
  font-size: var(--velo-fs-18);
  color: var(--velo-text-primary);
  letter-spacing: 0.02em;
}

.role-switch__list {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}
</style>
