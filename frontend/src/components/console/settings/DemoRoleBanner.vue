<!--
  VELO Frontend -- DemoRoleBanner (FE-270, demo only)

  A pill at the bottom of the console while it is looked at as a role that is
  not the owner's: it names the role and gives the way back. The levels may
  close the settings, so this is the one place the way back is certain. It
  takes its own strip under the screen (ConsoleShell), so it covers nothing:
  no pager or last row hides behind it.
-->

<template>
  <div v-if="role && !role.is_owner" class="demo-role" role="status" data-testid="demo-role-banner">
    <span class="demo-role__text">
      <span>{{ t('console.settings.demo.viewing', { role: role.name }) }}</span>
      <span class="demo-role__note">{{ t('console.settings.demo.viewOnly') }}</span>
    </span>
    <VButton size="sm" variant="outline" :loading="busy" @click="viewAs(null)">
      {{ t('console.settings.demo.back') }}
    </VButton>
  </div>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed } from 'vue'
import { useQuery } from '@pinia/colada'
import { VButton } from '@/components/ui'
import { useRolePreview } from '@/components/console/settings/useRolePreview'
import { adminMyAccessQuery } from '@/composables/queries/admin'

const query = useQuery(adminMyAccessQuery)
const role = computed(() => query.data.value?.role)
const { viewAs, busy } = useRolePreview()
</script>

<style scoped>
.demo-role {
  display: flex;
  flex: none;
  align-self: center;
  align-items: center;
  gap: var(--space-3);
  max-width: calc(100% - var(--space-8));
  box-sizing: border-box;
  margin: var(--space-2) 0 var(--space-3);
  padding: var(--space-2) var(--space-2) var(--space-2) var(--space-4);
  border: var(--velo-border-width) solid var(--velo-border-light);
  border-radius: var(--velo-radius-pill);
  background: var(--velo-bg-card-solid);
  box-shadow: var(--velo-shadow-glass);
  font-size: var(--velo-fs-14);
  color: var(--velo-text-primary);
}

.demo-role__text {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.demo-role__note {
  font-size: var(--velo-fs-12);
}
</style>
