<!--
  VELO Frontend -- MasterWorkplace (FE-411)

  The /master record (router/routes/master.ts; a build with
  VITE_MASTER_WEB=false mounts MasterShell instead). In a browser window large
  enough (the web console's rule, utils/console/access.ts) it is the computer
  workplace: the menu (MasterWebSidebar) beside MasterShell with its tab bar
  off, the frame full width. Inside Telegram or in a small window it is
  MasterShell alone. The screens, their queries and stores are the phone's;
  only the shell differs, and crossing the window rule keeps the screen that
  is open.

  The live meeting is a focus screen: no menu to leave it by accident. An
  account in the admin role has no menu either (FE-549, MasterShell).
-->

<template>
  <!-- One MasterShell in one place at every size: crossing the threshold keeps
       the screen and what is typed in it. In a phone window the two wrappers
       only pass the frame's box down. -->
  <div
    :class="web ? 'master-web' : 'master-web-phone'"
    :data-testid="web ? 'master-web-shell' : undefined"
  >
    <MasterWebSidebar v-if="web && !adminHere && route.name !== 'master-practice-live'" />
    <div :class="web ? 'master-web__main' : 'master-web-phone'">
      <MasterShell :web="web" />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, watch } from 'vue'
import { useRoute } from 'vue-router'
import MasterShell from '@/views/shells/MasterShell.vue'
import MasterWebSidebar from '@/components/masterWeb/MasterWebSidebar.vue'
import { useMediaQuery } from '@/composables/useMediaQuery'
import { useAdminInCabinet } from '@/composables/useAdminInCabinet'
import { platform } from '@/platform'
import { toggleRootClass } from '@/platform/dom'
import { CONSOLE_WIDE_QUERY, consoleBlock } from '@/utils/console/access'
import { masterWebFrame } from '@/utils/masterWeb'
import './masterWorkplace.css'

const route = useRoute()
const large = useMediaQuery(CONSOLE_WIDE_QUERY)
const adminHere = useAdminInCabinet()
const web = computed(() => consoleBlock(platform.name, large.value) === null)

/** The root class gates masterWorkplace.css; the flag widens the frame. */
function apply(open: boolean): void {
  masterWebFrame.value = open
  toggleRootClass('velo-master-web', open)
}

watch(web, apply, { immediate: true })
onBeforeUnmount(() => apply(false))
</script>
