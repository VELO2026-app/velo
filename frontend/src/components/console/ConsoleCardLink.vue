<!--
  VELO Frontend -- ConsoleCardLink (FE-356)

  The link in a console card's header to the screen with the whole list: a
  text and an arrow.

  Slots: default (the text).
-->

<template>
  <RouterLink class="console-card-link" :to="to">
    <slot />
    <IconArrowRight :size="16" aria-hidden="true" />
  </RouterLink>
</template>

<script setup lang="ts">
import { RouterLink, type RouteLocationRaw } from 'vue-router'
import { IconArrowRight } from '@/components/icons'

defineProps<{
  /** Where the link leads. */
  to: RouteLocationRaw
}>()
</script>

<style scoped>
.console-card-link {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  font-size: var(--velo-fs-14);
  color: var(--velo-text-primary);
  text-decoration: none;
}

.console-card-link:hover {
  text-decoration: underline;
}
</style>
