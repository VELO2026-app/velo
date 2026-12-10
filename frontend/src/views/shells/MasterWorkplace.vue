<!--
  VELO Frontend -- MasterWorkplace (FE-411)

  The /master record of a build with VITE_MASTER_WEB (router/routes/master.ts).
  In a browser window large enough (the web console's rule,
  utils/console/access.ts) it is the computer workplace: the menu
  (MasterWebSidebar) beside MasterShell with its tab bar off, the frame
  full width. Inside Telegram or in a small window it is MasterShell as every
  other build mounts it. The screens, their queries and stores are the
  phone's; only the shell differs. Crossing the window rule remounts the
  screen.

  The live meeting is a focus screen: no menu to leave it by accident.
-->

<template>
  <div v-if="web" class="master-web" data-testid="master-web-shell">
    <MasterWebSidebar v-if="route.name !== 'master-practice-live'" />
    <div class="master-web__main">
      <MasterShell web />
    </div>
  </div>
  <MasterShell v-else />
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, watch } from 'vue'
import { useRoute } from 'vue-router'
import MasterShell from '@/views/shells/MasterShell.vue'
import MasterWebSidebar from '@/components/masterWeb/MasterWebSidebar.vue'
import { useMediaQuery } from '@/composables/useMediaQuery'
import { platform } from '@/platform'
import { toggleRootClass } from '@/platform/dom'
import { CONSOLE_WIDE_QUERY, consoleBlock } from '@/utils/console/access'
import { masterWebFrame } from '@/utils/masterWeb'
import './masterWorkplace.css'

const route = useRoute()
const large = useMediaQuery(CONSOLE_WIDE_QUERY)
const web = computed(() => consoleBlock(platform.name, large.value) === null)

/** The root class gates masterWorkplace.css; the flag widens the frame. */
function apply(open: boolean): void {
  masterWebFrame.value = open
  toggleRootClass('velo-master-web', open)
}

watch(web, apply, { immediate: true })
onBeforeUnmount(() => apply(false))
</script>
