<!--
  VELO Frontend -- ConsoleShell (FE-262)

  Layout of every /admin/* route (the console, FE-272). In a large enough
  browser window it is the web console: the menu (ConsoleSidebar) plus the
  current screen. Inside Telegram or in a small window it is the admin on a
  phone instead (FE-450, views/console/phone; utils/console/access.ts
  decides). Each of the two mounts alone, and the phone's code loads only
  where it shows.
-->

<template>
  <PhoneAdmin v-if="block" />
  <div v-else class="console-shell" data-testid="console-shell">
    <ConsoleSidebar />
    <main class="console-shell__main" :class="{ 'console-shell__main--banner': roleBanner }">
      <RouterView />
      <!-- Demo builds only: the strip naming the role the console is seen as. -->
      <component :is="roleBanner" v-if="roleBanner" />
    </main>
  </div>
</template>

<script setup lang="ts">
import { computed, defineAsyncComponent } from 'vue'
import ConsoleSidebar from '@/components/console/ConsoleSidebar.vue'
import { demoRoleBanner } from '@/composables/console/useConsoleAccess'
import { useMediaQuery } from '@/composables/useMediaQuery'
import { platform } from '@/platform'
import { CONSOLE_WIDE_QUERY, consoleBlock } from '@/utils/console/access'

const PhoneAdmin = defineAsyncComponent(() => import('@/views/console/phone/PhoneAdmin.vue'))
const roleBanner = demoRoleBanner()
const large = useMediaQuery(CONSOLE_WIDE_QUERY)
const block = computed(() => consoleBlock(platform.name, large.value))
</script>

<style scoped>
.console-shell {
  display: flex;
  height: 100%;
  min-height: 0;
}

.console-shell__main {
  flex: 1 1 auto;
  min-width: 0;
  height: 100%;
  background: var(--velo-glass-white-35);
}

/* A demo build: the screen gives up the height of the strip under it. */
.console-shell__main--banner {
  display: flex;
  flex-direction: column;
}
</style>
