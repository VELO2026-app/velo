<!--
  VELO Frontend -- PracticeVenueBadges (FE-370)

  Where a practice is held and whose it is: the format (Zoom or offline) and a
  "B2B" mark on a company's session. An instance without the zoom option holds
  its online practices elsewhere, so there the format reads "online".

  Only a demo build has the facts (api/adminPracticeExtras.ts).
-->

<template>
  <span class="practice-badges" data-demo="demo-practice:badges">
    <ConsoleBadge :tone="venue === 'online' ? 'info' : 'muted'">{{ label }}</ConsoleBadge>
    <span v-if="segment === 'b2b'" class="practice-badges__b2b" data-testid="practice-b2b"
      >B2B</span
    >
  </span>
</template>

<script setup lang="ts">
import { t } from '@/locales'
import { computed } from 'vue'
import ConsoleBadge from '@/components/console/ConsoleBadge.vue'
import type { PracticeExtras } from '@/api/adminPracticeExtras'
import { isOptionEnabled } from '@/platform/instance'

const props = defineProps<{
  venue: PracticeExtras['venue']
  segment: PracticeExtras['segment']
}>()

const label = computed(() => {
  if (props.venue === 'offline') return t('console.practices.venue.offline')
  return isOptionEnabled('zoom')
    ? t('console.practices.venue.zoom')
    : t('console.practices.venue.online')
})
</script>

<style scoped>
.practice-badges {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-1);
  min-width: 0;
}

/* A filled mark: it says whose the session is, not what state it is in. */
.practice-badges__b2b {
  padding: var(--space-1) var(--space-2);
  border-radius: var(--velo-radius-badge);
  background: var(--velo-primary);
  font-size: var(--velo-fs-12);
  color: var(--velo-on-accent);
  white-space: nowrap;
}
</style>
