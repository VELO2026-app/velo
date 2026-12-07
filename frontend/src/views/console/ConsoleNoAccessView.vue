<!--
  VELO Frontend -- ConsoleNoAccessView (FE-270)

  Where a link into a module the role may not open lands (router/
  consolePermissions.ts, demo builds): it names the module and the role and
  offers the first module that is open. The menu beside it already lists only
  those. When the levels change so that the module opens, the screen goes
  there by itself.
-->

<template>
  <ConsolePage :title="t('console.noAccess.title')" testid="console-no-access">
    <ConsoleCard class="no-access">
      <p class="no-access__text">{{ message }}</p>
      <p class="no-access__hint">{{ t('console.noAccess.ask') }}</p>
      <div v-if="first">
        <VButton size="sm" variant="primary" @click="openFirst">
          {{ t('console.noAccess.open', { module: t(`console.modules.${first.key}`) }) }}
        </VButton>
      </div>
    </ConsoleCard>
  </ConsolePage>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { VButton } from '@/components/ui'
import ConsoleCard from '@/components/console/ConsoleCard.vue'
import ConsolePage from '@/components/console/ConsolePage.vue'
import { useConsoleAccess } from '@/composables/console/useConsoleAccess'
import { isOptionEnabled } from '@/platform/instance'
import {
  CONSOLE_MODULES,
  consoleAllows,
  consoleModuleVisible,
  consoleRouteName,
} from '@/utils/console/modules'

const route = useRoute()
const router = useRouter()
const { access, roleName } = useConsoleAccess()

/** The module that was asked for, when the link named one. */
const asked = computed(() => CONSOLE_MODULES.find((m) => m.key === route.query.module))

const message = computed(() =>
  asked.value && roleName.value
    ? t('console.noAccess.module', {
        role: roleName.value,
        module: t(`console.modules.${asked.value.key}`),
      })
    : t('console.noAccess.generic'),
)

const first = computed(() =>
  CONSOLE_MODULES.find((m) => consoleModuleVisible(m, isOptionEnabled, access.value)),
)

function openFirst(): void {
  if (first.value) void router.push({ name: consoleRouteName(first.value.key) })
}

// The levels are unknown while they load: that is no reason to leave.
watch(
  () => !!asked.value && access.value !== null && consoleAllows(access.value, asked.value.key),
  (open) => {
    if (open && asked.value) void router.replace({ name: consoleRouteName(asked.value.key) })
  },
  { immediate: true },
)
</script>

<style scoped>
.no-access {
  max-width: 560px;
}

.no-access__text,
.no-access__hint {
  margin: 0;
  font-size: var(--velo-fs-14);
  color: var(--velo-text-primary);
}

.no-access__hint {
  color: var(--velo-text-secondary);
}
</style>
