<!--
  VELO Frontend -- One block of the sign-in and security screen (FE-281)

  The frame every block of SecurityView shares: a card with a heading, a
  line of explanation and the block's own content in the default slot. The
  card is a named group, so a screen reader reads the heading with every
  control inside it.

  FE-286 (sessions, notification channels) adds its blocks to SecurityView
  in this frame.
-->

<template>
  <VCard class="security-block" role="group" :aria-labelledby="titleId">
    <h2 :id="titleId" class="security-block__title">{{ title }}</h2>
    <slot />
  </VCard>
</template>

<script setup lang="ts">
import { useId } from 'vue'
import { VCard } from '@/components/ui'

defineProps<{
  /** The block's heading. */
  title: string
}>()

const titleId = useId()
</script>

<style scoped>
.security-block {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.security-block__title {
  font-family: var(--font-body);
  font-size: var(--velo-fs-18);
  font-weight: 400;
  color: var(--velo-text-primary);
  letter-spacing: 0.02em;
  margin: 0;
  /* Matches the section headers of the other settings screens. */
  -webkit-text-stroke: var(--velo-text-stroke-strong) currentColor;
}
</style>
